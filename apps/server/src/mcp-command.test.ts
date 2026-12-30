import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { OutsideAgentsResponse, ProposalRecord } from '@kator/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { KATOR_NATIVE_TOOLS } from './agent/cli-runner.js';
import { agentDisplayName } from './agent/outside-agents.js';
import { SessionManager } from './agent/session-manager.js';
import { createDefaultServerConfig, startLocalServer, type LocalServerHandle } from './index.js';
import { serveMcp, type McpOptions } from './mcp-command.js';
import { createProjectFromMedia, openProjectFolder } from './project-launch.js';
import { ProjectLibrary } from './project-library.js';
import { latestOpenProject, readOpenProject } from './project-lock.js';

const EDITOR_TOKEN = 'editor-token-for-this-test';
const MCP_KEY = 'mcp-key-for-this-test';

let base: string;
let root: string;
let stateDir: string;
let project: string;
const cleanups: (() => Promise<void> | void)[] = [];

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-mcp-'));
  fs.mkdirSync(path.join(base, 'media'));
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2'],
    ...['-pix_fmt', 'yuv420p', path.join(base, 'media', 'red.mp4')],
  ]);
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

function createProject(name: string): string {
  const projectDir = path.join(root, name);
  createProjectFromMedia({
    projectDir,
    mediaDir: path.join(root, 'media'),
    stateDir,
  }).manager.close();
  return projectDir;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(base, 'case-'));
  stateDir = path.join(root, 'state');
  fs.cpSync(path.join(base, 'media'), path.join(root, 'media'), { recursive: true });
  project = createProject('Film');
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Kator = LocalServerHandle & {
  readonly projectId: string;
  readonly sessions: SessionManager;
  readonly stop: () => Promise<void>;
  readonly request: <T>(method: string, route: string, key?: string, body?: unknown) => Promise<T>;
  readonly agents: () => Promise<OutsideAgentsResponse>;
};

/** A project open in an editor's server, as `kator.ts` does it. */
async function openInKator(projectDir = project): Promise<Kator> {
  const { manager, lock, metadata } = openProjectFolder({ projectDir, stateDir });
  const createSessionManager = () => new SessionManager(manager, { adapters: [] });
  const sessions = createSessionManager();
  const handle = await startLocalServer(
    {
      ...createDefaultServerConfig(0, EDITOR_TOKEN, []),
      commandKey: 'command-key-for-this-test',
      mcpKey: MCP_KEY,
    },
    { projectManager: manager, sessionManager: sessions },
    {
      library: new ProjectLibrary({ stateDir, projectsDir: root, roots: [] }),
      createSessionManager,
    },
  );
  lock.publish({
    serverUrl: handle.url,
    projectId: metadata.projectId,
    commandKey: 'command-key-for-this-test',
    mcpKey: MCP_KEY,
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await handle.close();
    manager.close();
  };
  cleanups.push(stop);
  const request = async <T>(method: string, route: string, key = EDITOR_TOKEN, body?: unknown) => {
    const res = await fetch(`${handle.url}${route}`, {
      method,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, ...((await res.json()) as object) } as T;
  };
  return {
    ...handle,
    projectId: metadata.projectId,
    sessions,
    stop,
    request,
    agents: () => request<OutsideAgentsResponse>('GET', '/api/agents'),
  };
}

interface Reply {
  readonly id: number;
  readonly result: {
    readonly isError?: boolean;
    readonly content?: readonly { readonly type: string; readonly text?: string }[];
    readonly [key: string]: unknown;
  };
}

/** An agent on the other end of `kator mcp`'s stdin and stdout. */
function connectAgent(name: string, options: Partial<McpOptions> = {}) {
  const input = new PassThrough();
  const replies = new Map<number, (reply: Reply) => void>();
  let nextId = 0;
  const done = serveMcp({
    input,
    write: (text) => {
      const reply = JSON.parse(text) as Reply;
      replies.get(reply.id)?.(reply);
    },
    stateDir,
    ...options,
  });
  const leave = async () => {
    input.end();
    await done;
  };
  cleanups.push(leave);
  const send = (method: string, params: unknown = {}) => {
    const id = ++nextId;
    const reply = new Promise<Reply>((resolve) => replies.set(id, resolve));
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return reply;
  };
  const hello = send('initialize', { clientInfo: { name } });
  const call = async (tool: string, args: unknown = {}) => {
    const { result } = await send('tools/call', { name: tool, arguments: args });
    return { isError: result.isError === true, text: result.content?.[0]?.text ?? '', result };
  };
  return { hello, send, call, leave };
}

const volume = (clipId: string, value: number, summary = 'Quieter') => ({
  summary,
  commands: [{ kind: 'setClipAudio', clipId, volume: value, duckOthers: null }],
});

async function readClipId(agent: ReturnType<typeof connectAgent>): Promise<string> {
  const summary = await agent.call('get_project_summary');
  expect(summary.isError).toBe(false);
  return /"(?:clipId|id)":"(clip-[^"]+)"/.exec(summary.text)![1]!;
}

it('offers every tool, and opens nothing until the agent uses one', async () => {
  const startKator = vi.fn(() => false);
  const agent = connectAgent('Fake Agent', { startKator });
  expect((await agent.hello).result).toMatchObject({ serverInfo: { name: 'kator' } });
  expect(String((await agent.hello).result['instructions'])).toContain('get_project_summary');
  const { result } = await agent.send('tools/list');
  expect((result['tools'] as { name: string }[]).map((tool) => tool.name)).toEqual(
    KATOR_NATIVE_TOOLS.map((tool) => tool.name),
  );
  expect(startKator).not.toHaveBeenCalled();

  const refused = await agent.call('get_revision');
  expect(refused).toMatchObject({ isError: true });
  expect(refused.text).toContain('No project is open in Kator');
  expect(startKator).toHaveBeenCalledOnce();
});

it('stages edits under the name of each agent, without a limit, and changes nothing', async () => {
  const kator = await openInKator();
  const original = path.join(root, 'media', 'red.mp4');
  const hash = () => crypto.createHash('sha256').update(fs.readFileSync(original)).digest('hex');
  const before = hash();
  const first = connectAgent('First Agent');
  const second = connectAgent('Second\nAgent');
  const clipId = await readClipId(first);
  await readClipId(second);
  expect((await kator.agents()).agents.map((agent) => agent.name).sort()).toEqual([
    'First Agent',
    'Second Agent',
  ]);

  for (const step of [10, 20, 30]) {
    const staged = await first.call('propose_revision', volume(clipId, step));
    expect(staged.text).toContain('reviewable');
  }
  expect((await second.call('propose_revision', volume(clipId, 50))).isError).toBe(false);
  // Kator's own agent may call 32 tools in a turn; an outside agent has no turns.
  for (let i = 0; i < 40; i += 1) expect((await first.call('get_revision')).isError).toBe(false);

  const snapshot = await kator.request<{
    metadata: { activeRevision: string };
    proposals: ProposalRecord[];
  }>('GET', `/api/projects/${kator.projectId}`);
  expect(snapshot.metadata.activeRevision).toBe('rev-0001');
  expect(snapshot.proposals.map((proposal) => proposal.agentName).sort()).toEqual([
    'First Agent',
    'First Agent',
    'First Agent',
    'Second Agent',
  ]);
  expect((await kator.agents()).changes).toBe(4);
  expect(hash()).toBe(before);

  await second.leave();
  await vi.waitFor(async () => expect((await kator.agents()).agents).toHaveLength(1));
});

it('refuses an edit based on an older revision or on a locked track', async () => {
  const kator = await openInKator();
  const agent = connectAgent('Fake Agent');
  const unread = await agent.call('propose_revision', volume('clip-1', 50));
  expect(unread).toMatchObject({ isError: true });
  expect(unread.text).toContain('get_project_summary');

  const clipId = await readClipId(agent);
  const edit = (requestId: string, baseRevision: string, commands: unknown[]) =>
    kator.request<{ status: number }>(
      'POST',
      `/api/projects/${kator.projectId}/commands`,
      EDITOR_TOKEN,
      { projectId: kator.projectId, requestId, baseRevision, actor: 'human', commands },
    );
  expect(
    (
      await edit('user-1', 'rev-0001', [
        { kind: 'setClipAudio', clipId, volume: 90, duckOthers: null },
      ])
    ).status,
  ).toBe(200);
  const stale = await agent.call('propose_revision', volume(clipId, 50));
  expect(stale).toMatchObject({ isError: true });
  expect(stale.text).toContain('STALE_REVISION');
  // Knowing the new number is not the same as having read the project.
  await agent.call('get_revision');
  expect((await agent.call('propose_revision', volume(clipId, 50))).isError).toBe(true);
  await readClipId(agent);
  expect((await agent.call('propose_revision', volume(clipId, 50))).isError).toBe(false);

  const trackId = /"trackId":"([^"]+)"/.exec((await agent.call('get_project_summary')).text)?.[1];
  expect(
    (await edit('user-2', 'rev-0002', [{ kind: 'setTrack', trackId, locked: true }])).status,
  ).toBe(200);
  await readClipId(agent);
  const locked = await agent.call('propose_revision', volume(clipId, 40));
  expect(locked).toMatchObject({ isError: true });
  expect(locked.text).toContain('LOCK');
});

it('gives the key nothing but the tools', async () => {
  const kator = await openInKator();
  const agent = connectAgent('Fake Agent');
  const clipId = await readClipId(agent);
  const staged = await agent.call('propose_revision', volume(clipId, 50));
  const { proposalId } = JSON.parse(staged.text) as { proposalId: string };
  expect((await agent.call('export_sequence')).isError).toBe(true);
  const own = `/api/projects/${kator.projectId}`;
  for (const [method, route] of [
    ['GET', own],
    ['GET', `${own}/info`],
    ['POST', `${own}/commands`],
    ['POST', `${own}/media`],
    ['POST', `${own}/export`],
    ['POST', `${own}/proposals/${proposalId}/approve`],
    ['GET', '/api/agents'],
    ['POST', `/api/agents/${(await kator.agents()).agents[0]!.agentId}/disconnect`],
    ['GET', '/api/library'],
    ['GET', '/api/provider-accounts'],
  ] as const) {
    const refused = await kator.request<{ status: number }>(
      method,
      route,
      MCP_KEY,
      method === 'POST' ? {} : undefined,
    );
    expect([route, refused.status]).toEqual([route, 403]);
  }
  const shell = await kator.request<{ status: number }>(
    'POST',
    `${own}/agents/agent-unknown/tools/get_revision`,
    MCP_KEY,
    {},
  );
  expect(shell.status).toBe(404);
  expect((await agent.call('run_shell', { command: 'ls' })).text).toBe('Tool unavailable');
});

it('refuses an agent that the user disconnected, and leaves the others connected', async () => {
  const kator = await openInKator();
  const agent = connectAgent('Unwanted');
  const other = connectAgent('Wanted');
  await agent.call('get_revision');
  await other.call('get_revision');
  const { agentId } = (await kator.agents()).agents.find(({ name }) => name === 'Unwanted')!;
  const after = await kator.request<OutsideAgentsResponse>(
    'POST',
    `/api/agents/${agentId}/disconnect`,
  );
  expect(after.agents.map(({ name }) => name)).toEqual(['Wanted']);
  const refused = await agent.call('get_revision');
  expect(refused).toMatchObject({ isError: true });
  expect(refused.text).toContain('disconnected');
  expect((await kator.agents()).agents).toHaveLength(1);
  expect((await other.call('get_revision')).isError).toBe(false);
  const direct = await kator.request<{ status: number; error: string }>(
    'POST',
    `/api/projects/${kator.projectId}/agents/${agentId}/tools/get_revision`,
    MCP_KEY,
    {},
  );
  expect(direct).toMatchObject({ status: 403, error: 'AGENT_DISCONNECTED' });
});

it('shows no full path and keeps names out of diagnostics', async () => {
  const kator = await openInKator();
  const agent = connectAgent('Very Private Name');
  const clipId = await readClipId(agent);
  const replies = [
    await agent.call('get_project_summary'),
    await agent.call('get_capabilities'),
    await agent.call('list_checkpoints'),
    await agent.call('list_transcripts'),
    await agent.call('list_audio_tracks'),
    await agent.call('get_local_tasks'),
    await agent.call('find_shots'),
    await agent.call('get_contact_sheet'),
    await agent.call('ui_select_clip', { clipId }),
  ];
  for (const reply of replies) expect(JSON.stringify(reply.result)).not.toContain(root);
  expect(replies.at(-1)!.text).toContain('UNAVAILABLE');

  const bundle = JSON.stringify(await kator.sessions.diagnostics.exportBundle());
  expect(bundle).toContain('get_project_summary');
  expect(bundle).not.toContain('Private');
});

it('moves the view of the window that was active last', async () => {
  const kator = await openInKator();
  const { uiClients } = kator.sessions;
  const target = { projectId: kator.projectId, clientId: 'window-active-now-0001' };
  uiClients.register(target);
  const agent = connectAgent('Fake Agent');
  const seeking = agent.call('ui_seek', { seconds: 1 });
  const [command] = await uiClients.poll(target);
  uiClients.submitResult(target, command!.commandId, { ok: true, state: {} });
  expect((await seeking).isError).toBe(false);
});

/** An editor window that accepts staged edits the way Auto edit does, or leaves them. */
function openWindow(kator: Kator, applies: boolean) {
  const target = { projectId: kator.projectId, clientId: 'window-active-now-0001' };
  const { uiClients } = kator.sessions;
  uiClients.register(target);
  const notices: string[] = [];
  void (async () => {
    for (;;) {
      const commands = await Promise.resolve()
        .then(() => uiClients.poll(target))
        .catch(() => null);
      if (!commands) return;
      for (const { commandId, command } of commands) {
        if (command.tool !== 'proposal_staged') continue;
        notices.push(command.proposalId);
        if (applies) {
          await kator.request(
            'POST',
            `/api/projects/${kator.projectId}/proposals/${command.proposalId}/approve`,
            EDITOR_TOKEN,
            {},
          );
        }
        uiClients.submitResult(target, commandId, { ok: true, state: {} });
      }
    }
  })();
  return notices;
}

it('tells the agent whether its edit was applied, waits or came too late', async () => {
  const kator = await openInKator();
  const first = connectAgent('First Agent');
  const second = connectAgent('Second Agent');
  const clipId = await readClipId(first);
  await readClipId(second);

  // No editor window: it waits, and nothing holds the agent up.
  const waiting = await first.call('propose_revision', volume(clipId, 10));
  expect(waiting.text).toContain('"status":"reviewable"');
  expect(waiting.text).toContain('Not applied yet');

  const notices = openWindow(kator, true);
  const both = await Promise.all([
    first.call('propose_revision', volume(clipId, 20)),
    second.call('propose_revision', volume(clipId, 30)),
  ]);
  const texts = both.map((reply) => reply.text).sort();
  expect(texts.filter((text) => text.includes('"status":"applied"'))).toHaveLength(1);
  expect(texts.join()).toContain('now at rev-0002');
  // Staged on the same revision, or refused because the other was already applied.
  expect(texts.filter((text) => /"status":"stale"|STALE_REVISION/.test(text))).toHaveLength(1);
  // The edit that waited before the window opened is never offered to it.
  expect(notices).not.toContain((JSON.parse(waiting.text) as { proposalId: string }).proposalId);

  // The agent has to read what its edit changed before the next one.
  expect((await first.call('propose_revision', volume(clipId, 40))).text).toContain(
    'STALE_REVISION',
  );
  await readClipId(first);
  expect((await first.call('propose_revision', volume(clipId, 40))).text).toContain(
    'now at rev-0003',
  );
});

it('leaves the edit waiting when the window does not apply it', async () => {
  const kator = await openInKator();
  const notices = openWindow(kator, false);
  const agent = connectAgent('Fake Agent');
  const clipId = await readClipId(agent);
  const staged = await agent.call('propose_revision', volume(clipId, 10));
  expect(notices).toHaveLength(1);
  expect(staged.text).toContain('Not applied yet');
});

it('starts Kator once, waits for the project, and follows it when Kator is reopened', async () => {
  let kator: Kator | undefined;
  const startKator = vi.fn(() => {
    void openInKator().then((opened) => (kator = opened));
    return true;
  });
  const agent = connectAgent('Fake Agent', { projectDir: project, startKator });
  const [one, two] = await Promise.all([agent.call('get_revision'), agent.call('get_revision')]);
  expect([one.isError, two.isError]).toEqual([false, false]);
  expect(startKator).toHaveBeenCalledExactlyOnceWith(project);
  expect((await kator!.agents()).agents).toHaveLength(1);

  await kator!.stop();
  expect(latestOpenProject(stateDir)).toBeNull();
  kator = await openInKator();
  expect((await agent.call('get_revision')).text).toContain('rev-0001');
  expect(startKator).toHaveBeenCalledOnce();
});

it('does not replace the project the user is working on', async () => {
  const other = createProject('Other');
  await openInKator(other);
  const startKator = vi.fn(() => true);
  const agent = connectAgent('Fake Agent', { projectDir: project, startKator });
  const refused = await agent.call('get_revision');
  expect(refused).toMatchObject({ isError: true });
  expect(refused.text).toContain('open "Film" in Kator');
  expect(startKator).not.toHaveBeenCalled();
});

it('ignores the record of a Kator that crashed', async () => {
  const kator = await openInKator();
  const record = JSON.stringify(readOpenProject(stateDir, project));
  await kator.stop();
  const [lock] = fs.readdirSync(path.join(stateDir, 'open-projects'));
  const file = path.join(stateDir, 'open-projects', lock!.replace('.sqlite', '.json'));
  fs.writeFileSync(file, record);
  expect(readOpenProject(stateDir, project)).not.toBeNull();
  expect(latestOpenProject(stateDir)).toBeNull();
});

it('keeps an agent name short and on one line', () => {
  expect(agentDisplayName('  Claude\u0000\n Code ')).toBe('Claude Code');
  expect(agentDisplayName('x'.repeat(500))).toHaveLength(60);
  for (const nothing of [undefined, 7, '', '\n']) expect(agentDisplayName(nothing)).toBe('Agent');
});
