import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata, UiCommandEnvelope, UiCommandResult } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { UiClientHub, parseUiToolCall } from './agent/ui-client-hub.js';
import type { MockScenario } from './agent/mock-adapter.js';
import {
  MockProviderAdapter,
  ProjectManager,
  ServerOperationError,
  SessionManager,
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
} from './index.js';

const WIN_A = 'window-aaaaaaaa';
const WIN_B = 'window-bbbbbbbb';
const PROJECT = 'proj-ui';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function hub(options: ConstructorParameters<typeof UiClientHub>[0] = {}): UiClientHub {
  const created = new UiClientHub({ sweepIntervalMs: 60_000, ...options });
  cleanups.push(() => created.close());
  return created;
}

function rejectionCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof ServerOperationError ? err.code : 'OTHER';
  }
}

describe('UiClientHub', () => {
  it('gives a longer deadline only to a window that collected the command', async () => {
    const h = hub({ commandTimeoutMs: 40 });
    const target = { projectId: PROJECT, clientId: WIN_A };
    const notice = { tool: 'proposal_staged', proposalId: 'prop-1' } as const;
    h.register(target);
    expect(await h.dispatch(target, notice, 60_000)).toMatchObject({ ok: false });

    const slow = h.dispatch(target, notice, 60_000);
    const [envelope] = await h.poll(target);
    await new Promise((resolve) => setTimeout(resolve, 80));
    h.submitResult(target, envelope!.commandId, { ok: true, state: {} });
    expect(await slow).toMatchObject({ ok: true });

    const never = h.dispatch(target, notice, 80);
    await h.poll(target);
    expect(await never).toMatchObject({ ok: false });
  });

  it('delivers a command only to its window and returns that window’s answer', async () => {
    const h = hub();
    h.register({ projectId: PROJECT, clientId: WIN_A });
    h.register({ projectId: PROJECT, clientId: WIN_B });
    const pollA = h.poll({ projectId: PROJECT, clientId: WIN_A });
    const pollB = h.poll({ projectId: PROJECT, clientId: WIN_B });

    const result = h.dispatch(
      { projectId: PROJECT, clientId: WIN_A },
      { tool: 'seek', seconds: 2 },
    );
    const delivered = await pollA;
    expect(delivered).toHaveLength(1);
    const envelope = delivered[0]!;
    expect(envelope).toMatchObject({
      clientId: WIN_A,
      projectId: PROJECT,
      command: { tool: 'seek', seconds: 2 },
    });

    // Window B never sees it and cannot answer for A.
    expect(
      rejectionCode(() =>
        h.submitResult({ projectId: PROJECT, clientId: WIN_B }, envelope.commandId, {
          ok: true,
          state: {},
        }),
      ),
    ).toBe('UI_COMMAND_REJECTED');

    h.submitResult({ projectId: PROJECT, clientId: WIN_A }, envelope.commandId, {
      ok: true,
      state: { seconds: 2 },
    });
    await expect(result).resolves.toEqual({ ok: true, state: { seconds: 2 } });

    // A duplicate answer is refused.
    expect(
      rejectionCode(() =>
        h.submitResult({ projectId: PROJECT, clientId: WIN_A }, envelope.commandId, {
          ok: true,
          state: {},
        }),
      ),
    ).toBe('UI_COMMAND_REJECTED');

    h.disconnect({ projectId: PROJECT, clientId: WIN_B });
    await expect(pollB).resolves.toEqual([]);
  });

  it('returns UNAVAILABLE for unknown, wrong-project and disconnected windows', async () => {
    const h = hub();
    await expect(
      h.dispatch({ projectId: PROJECT, clientId: WIN_A }, { tool: 'seek', seconds: 1 }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });

    h.register({ projectId: PROJECT, clientId: WIN_A });
    await expect(
      h.dispatch({ projectId: 'other-project', clientId: WIN_A }, { tool: 'seek', seconds: 1 }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });

    h.disconnect({ projectId: PROJECT, clientId: WIN_A });
    await expect(
      h.dispatch({ projectId: PROJECT, clientId: WIN_A }, { tool: 'seek', seconds: 1 }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
  });

  it('times out unanswered commands and refuses their late results', async () => {
    const h = hub({ commandTimeoutMs: 30 });
    h.register({ projectId: PROJECT, clientId: WIN_A });
    const poll = h.poll({ projectId: PROJECT, clientId: WIN_A });
    const result = h.dispatch(
      { projectId: PROJECT, clientId: WIN_A },
      { tool: 'seek', seconds: 1 },
    );
    const [envelope] = await poll;
    await expect(result).resolves.toMatchObject({
      ok: false,
      error: { code: 'UNAVAILABLE', message: expect.stringContaining('in time') },
    });
    expect(
      rejectionCode(() =>
        h.submitResult({ projectId: PROJECT, clientId: WIN_A }, envelope!.commandId, {
          ok: true,
          state: {},
        }),
      ),
    ).toBe('UI_COMMAND_REJECTED');
  });

  it('bounds the commands outstanding per window', async () => {
    const h = hub({ maxPendingPerClient: 2, commandTimeoutMs: 1_000 });
    h.register({ projectId: PROJECT, clientId: WIN_A });
    const target = { projectId: PROJECT, clientId: WIN_A };
    void h.dispatch(target, { tool: 'seek', seconds: 1 });
    void h.dispatch(target, { tool: 'seek', seconds: 2 });
    await expect(h.dispatch(target, { tool: 'seek', seconds: 3 })).resolves.toMatchObject({
      ok: false,
      error: { code: 'UNAVAILABLE', message: expect.stringContaining('too many') },
    });
  });

  it('invalidates pending commands when a window switches project', async () => {
    const h = hub({ commandTimeoutMs: 5_000 });
    h.register({ projectId: PROJECT, clientId: WIN_A });
    const pending = h.dispatch(
      { projectId: PROJECT, clientId: WIN_A },
      { tool: 'seek', seconds: 1 },
    );
    h.register({ projectId: 'proj-next', clientId: WIN_A });
    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: 'UNAVAILABLE', message: expect.stringContaining('another project') },
    });
    // The new registration starts empty: nothing from the old project is replayed.
    const delivered = await Promise.race([
      h.poll({ projectId: 'proj-next', clientId: WIN_A }),
      new Promise<'held'>((resolve) => setTimeout(() => resolve('held'), 20)),
    ]);
    expect(delivered).toBe('held');
  });

  it('expires windows that stop polling and never replays their commands', async () => {
    let now = 1_000;
    const h = hub({ staleAfterMs: 100, commandTimeoutMs: 10_000, now: () => now });
    const target = { projectId: PROJECT, clientId: WIN_A };
    h.register(target);
    const queued = h.dispatch(target, { tool: 'seek', seconds: 4 });
    now += 500;
    h.sweep();
    await expect(queued).resolves.toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
    expect(rejectionCode(() => h.poll(target))).toBe('UI_CLIENT_UNAVAILABLE');

    h.register(target);
    const delivered = await Promise.race([
      h.poll(target),
      new Promise<'held'>((resolve) => setTimeout(() => resolve('held'), 20)),
    ]);
    expect(delivered).toBe('held');
  });

  it('a newer poll from the same window replaces the older one', async () => {
    const h = hub();
    const target = { projectId: PROJECT, clientId: WIN_A };
    h.register(target);
    const first = h.poll(target);
    const second = h.poll(target);
    await expect(first).resolves.toEqual([]);
    const result = h.dispatch(target, { tool: 'open_tab', tab: 'inspector' });
    const [envelope] = await second;
    h.submitResult(target, envelope!.commandId, { ok: true, state: { activeTab: 'inspector' } });
    await expect(result).resolves.toMatchObject({ ok: true });
  });

  it('close ends held polls, resolves pending commands and refuses new work', async () => {
    const h = new UiClientHub({ sweepIntervalMs: 60_000, commandTimeoutMs: 10_000 });
    const a = { projectId: PROJECT, clientId: WIN_A };
    const b = { projectId: PROJECT, clientId: WIN_B };
    h.register(a);
    h.register(b);
    const held = h.poll(a);
    const pending = h.dispatch(b, { tool: 'seek', seconds: 1 });
    h.close();
    await expect(held).resolves.toEqual([]);
    await expect(pending).resolves.toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
    expect(rejectionCode(() => h.register(a))).toBe('UI_CLIENT_UNAVAILABLE');
    await expect(h.dispatch(a, { tool: 'seek', seconds: 1 })).resolves.toMatchObject({
      ok: false,
    });
  });

  it('normalizes window results to the documented shape', async () => {
    const h = hub();
    const target = { projectId: PROJECT, clientId: WIN_A };
    h.register(target);
    const poll = h.poll(target);
    const result = h.dispatch(target, { tool: 'select_clip', clipId: 'clip-01' });
    const [envelope] = await poll;
    h.submitResult(target, envelope!.commandId, {
      ok: false,
      error: { code: 'SOMETHING_ELSE', message: 'x'.repeat(1000) },
      extra: '<script>',
    });
    const settled = (await result) as Extract<UiCommandResult, { ok: false }>;
    expect(settled.error.code).toBe('UNAVAILABLE');
    expect(settled.error.message.length).toBeLessThanOrEqual(300);
    expect(settled).not.toHaveProperty('extra');
  });

  it('refuses malformed window ids', () => {
    const h = hub();
    expect(rejectionCode(() => h.register({ projectId: PROJECT, clientId: 'short' }))).toBe(
      'UNSUPPORTED_MUTATION',
    );
    expect(rejectionCode(() => h.register({ projectId: PROJECT, clientId: '../../etc' }))).toBe(
      'UNSUPPORTED_MUTATION',
    );
  });
});

describe('parseUiToolCall', () => {
  it('accepts exactly the typed allowlist', () => {
    expect(parseUiToolCall('ui_seek', { seconds: 1.5 })).toEqual({ tool: 'seek', seconds: 1.5 });
    expect(parseUiToolCall('ui_select_clip', { clipId: null })).toEqual({
      tool: 'select_clip',
      clipId: null,
    });
    expect(parseUiToolCall('ui_open_tab', { tab: 'review' })).toEqual({
      tool: 'open_tab',
      tab: 'review',
    });
  });

  it.each([
    ['ui_seek', { seconds: Number.NaN }],
    ['ui_seek', { seconds: -1 }],
    ['ui_seek', { seconds: '3' }],
    ['ui_seek', { seconds: 1, clientId: WIN_B }],
    ['ui_seek', {}],
    ['ui_select_clip', { clipId: 'button.primary > a' }],
    ['ui_select_clip', { clipId: 'clip-01', projectId: 'other' }],
    ['ui_select_media', { mediaId: 42 }],
    ['ui_open_tab', { tab: 'settings' }],
    ['ui_open_tab', null],
  ] as const)('refuses %s %j', (name, args) => {
    expect(rejectionCode(() => parseUiToolCall(name, args))).toBe('UNSUPPORTED_MUTATION');
  });
});

// --- End-to-end over HTTP: a real server, a mock agent and two simulated windows. -------------

function createProject(): ProjectManager {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-ui-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const originals = path.join(root, 'originals');
  fs.mkdirSync(originals, { recursive: true });
  const mediaPath = path.join(originals, 'clip-01.mp4');
  const bytes = Buffer.from('synthetic-readonly-media-ui');
  fs.writeFileSync(mediaPath, bytes);
  fs.chmodSync(mediaPath, 0o444);
  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: PROJECT,
    name: 'UI transport',
    defaultTimebase: { rateNumerator: 30000, rateDenominator: 1001 },
    activeRevision: 'rev-0001',
    locks: [],
    assets: [
      {
        assetId: 'asset-01',
        aliasPath: 'assets/originals/clip-01.mp4',
        locator: mediaPath,
        sha256: sha256Hex(bytes),
        duration: createRationalTime('150', 30000, 1001),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
    ],
  };
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="track-main">
  <video id="clip-01" src="assets/originals/clip-01.mp4#t=0,1.001" at="0"></video>
  <video id="clip-02" src="assets/originals/clip-01.mp4#t=1.001,2.002" at="1.001"></video>
</section>
</body>
</html>
`;
  return ProjectManager.initialize({
    projectDir: path.join(root, 'Ui.kator'),
    runtimeDir: path.join(root, 'runtime'),
    metadata,
    initialFilmHtml: html,
  });
}

const SCENARIOS: Record<string, MockScenario> = {
  navigate: {
    mode: 'ui_navigate',
    uiCalls: [
      { tool: 'ui_seek', args: { seconds: 1.5 } },
      { tool: 'ui_select_clip', args: { clipId: 'clip-02' } },
      { tool: 'ui_open_tab', args: { tab: 'inspector' } },
    ],
  },
  missing: { mode: 'ui_navigate', uiCalls: [{ tool: 'ui_select_clip', args: { clipId: 'nope' } }] },
  retarget: {
    mode: 'ui_navigate',
    uiCalls: [{ tool: 'ui_seek', args: { seconds: 1, clientId: WIN_B } }],
  },
};

async function startRuntime() {
  const projectManager = createProject();
  const sessionManager = new SessionManager(projectManager, {
    adapters: [new MockProviderAdapter((ctx) => SCENARIOS[ctx.prompt] ?? { mode: 'propose_trim' })],
    autoApprovePermissions: true,
    uiClients: new UiClientHub({ commandTimeoutMs: 1_500, sweepIntervalMs: 60_000 }),
  });
  const token = 'ui-transport-test-token-0123456789';
  const handle = await startLocalServer(createDefaultServerConfig(0, token, []), {
    projectManager,
    sessionManager,
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await handle.close();
    projectManager.close();
  };
  cleanups.push(close);
  const api = async (method: string, pathname: string, body?: unknown, auth = token) => {
    const res = await fetch(`${handle.url}/api/projects/${PROJECT}${pathname}`, {
      method,
      headers: {
        authorization: `Bearer ${auth}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { projectManager, sessionManager, api, close };
}

type Api = Awaited<ReturnType<typeof startRuntime>>['api'];

/** A stand-in for one browser window: registers, long-polls and answers every command. */
function simulateWindow(api: Api, clientId: string) {
  const received: UiCommandEnvelope[] = [];
  let running = true;
  const loop = (async () => {
    await api('POST', '/ui-clients', { clientId });
    while (running) {
      const polled = await api('GET', `/ui-clients/${clientId}/commands`).catch(() => null);
      if (!polled || polled.status !== 200) break;
      for (const envelope of polled.body['commands'] as UiCommandEnvelope[]) {
        received.push(envelope);
        await api('POST', `/ui-clients/${clientId}/commands/${envelope.commandId}/result`, {
          result: { ok: true, state: { handledBy: clientId, tool: envelope.command.tool } },
        });
      }
    }
  })();
  return {
    received,
    async stop() {
      running = false;
      await api('POST', `/ui-clients/${clientId}/disconnect`, {});
      await loop;
    },
  };
}

async function runSession(
  runtime: Awaited<ReturnType<typeof startRuntime>>,
  prompt: string,
  uiClientId?: string,
) {
  const started = await runtime.api('POST', '/sessions', {
    provider: 'mock',
    model: 'mock-v1',
    prompt,
    consentGranted: true,
    ...(uiClientId ? { uiClientId } : {}),
  });
  expect(started.status).toBe(201);
  const sessionId = started.body['sessionId'] as string;
  const settled = await runtime.sessionManager.waitForSessionSettled(sessionId);
  const snap = runtime.sessionManager.getSessionSnapshot(sessionId);
  const completed = snap.events.find((e) => e.type === 'session.completed');
  return { settled, message: String(completed?.payload['message'] ?? '') };
}

describe('agent UI transport over HTTP', () => {
  it('drives only the window that started the session and never creates a revision', async () => {
    const runtime = await startRuntime();
    const before = runtime.projectManager.readState();
    const checkpointsBefore = runtime.projectManager.store.listCheckpoints().length;
    const winA = simulateWindow(runtime.api, WIN_A);
    const winB = simulateWindow(runtime.api, WIN_B);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const { settled, message } = await runSession(runtime, 'navigate', WIN_A);
    expect(settled.status).toBe('completed');
    expect(winA.received.map((e) => e.command)).toEqual([
      { tool: 'seek', seconds: 1.5 },
      { tool: 'select_clip', clipId: 'clip-02' },
      { tool: 'open_tab', tab: 'inspector' },
    ]);
    expect(winA.received.every((e) => e.clientId === WIN_A && e.projectId === PROJECT)).toBe(true);
    expect(winB.received).toEqual([]);
    expect(message).toContain(`"handledBy":"${WIN_A}"`);
    expect(message).not.toContain(WIN_B);

    const after = runtime.projectManager.readState();
    expect(after.metadata.activeRevision).toBe(before.metadata.activeRevision);
    expect(runtime.projectManager.store.listCheckpoints()).toHaveLength(checkpointsBefore);
    expect(runtime.projectManager.store.listProposals(PROJECT)).toEqual([]);

    await winA.stop();
    await winB.stop();
  });

  it('returns UNAVAILABLE once the bound window disconnects, without retargeting', async () => {
    const runtime = await startRuntime();
    const winA = simulateWindow(runtime.api, WIN_A);
    const winB = simulateWindow(runtime.api, WIN_B);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await winA.stop();

    const { settled, message } = await runSession(runtime, 'navigate', WIN_A);
    expect(settled.status).toBe('completed');
    expect(message).toContain('UNAVAILABLE');
    expect(winB.received).toEqual([]);
    await winB.stop();
  });

  it('returns UNAVAILABLE for a session started without a window', async () => {
    const runtime = await startRuntime();
    const winA = simulateWindow(runtime.api, WIN_A);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const { message } = await runSession(runtime, 'navigate');
    expect(message).toContain('UNAVAILABLE');
    expect(winA.received).toEqual([]);
    await winA.stop();
  });

  it('refuses agent attempts to name another window and unknown clips before delivery', async () => {
    const runtime = await startRuntime();
    const winA = simulateWindow(runtime.api, WIN_A);
    const winB = simulateWindow(runtime.api, WIN_B);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const retarget = await runSession(runtime, 'retarget', WIN_A);
    expect(retarget.settled.status).toBe('failed');
    expect(retarget.settled.errorCode).toBe('UNSUPPORTED_MUTATION');

    const missing = await runSession(runtime, 'missing', WIN_A);
    expect(missing.message).toContain('NOT_FOUND');
    expect(winA.received).toEqual([]);
    expect(winB.received).toEqual([]);
    await winA.stop();
    await winB.stop();
  });

  it('keeps the capability token mandatory for every UI route', async () => {
    const runtime = await startRuntime();
    const wrong = 'not-the-token-000000000000000000';
    expect((await runtime.api('POST', '/ui-clients', { clientId: WIN_A }, wrong)).status).toBe(401);
    expect(
      (await runtime.api('GET', `/ui-clients/${WIN_A}/commands`, undefined, wrong)).status,
    ).toBe(401);
    expect(
      (
        await runtime.api(
          'POST',
          `/ui-clients/${WIN_A}/commands/uic-x/result`,
          { result: { ok: true } },
          wrong,
        )
      ).status,
    ).toBe(401);
    // An unregistered window cannot poll; a stray result is refused.
    expect((await runtime.api('GET', `/ui-clients/${WIN_A}/commands`)).status).toBe(404);
    expect(
      (await runtime.api('POST', `/ui-clients/${WIN_A}/commands/uic-x/result`, { result: {} }))
        .status,
    ).toBe(409);
    // A session cannot bind to a malformed window id.
    expect(
      (
        await runtime.api('POST', '/sessions', {
          provider: 'mock',
          model: 'mock-v1',
          prompt: 'navigate',
          consentGranted: true,
          uiClientId: '<script>',
        })
      ).status,
    ).toBe(400);
  });

  it('shuts down promptly while a window holds a poll open', async () => {
    const runtime = await startRuntime();
    await runtime.api('POST', '/ui-clients', { clientId: WIN_A });
    const held = runtime.api('GET', `/ui-clients/${WIN_A}/commands`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const started = Date.now();
    await runtime.close();
    expect(Date.now() - started).toBeLessThan(2_000);
    const answered = await held.catch(() => null);
    if (answered) expect(answered.body['commands']).toEqual([]);
  });
});
