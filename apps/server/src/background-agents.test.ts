import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { BackgroundAgent } from '@kator/contracts';
import { MockProviderAdapter } from './agent/mock-adapter.js';
import {
  SessionManager,
  createDefaultServerConfig,
  startLocalServer,
  type LocalServerHandle,
} from './index.js';
import { ProjectLibrary } from './project-library.js';

const TOKEN = 'background-agents-token-0123456789abcdef';

let root: string;
let handle: LocalServerHandle;
/** Lets a turn go on; until then it works. */
let finishWork: () => void;

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kator-background-')));
  const working = new Promise<void>((resolve) => (finishWork = resolve));
  const track = { kind: 'addTrack', trackId: 'a9', trackKind: 'audio' } as const;
  handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
    library: new ProjectLibrary({
      stateDir: path.join(root, 'state'),
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    }),
    createSessionManager: (manager) => {
      const mock = new MockProviderAdapter(() => ({ mode: 'propose_trim', commands: [track] }));
      const runTurn = mock.runTurn.bind(mock);
      mock.runTurn = async (ctx) => {
        await Promise.race([
          working,
          new Promise((resolve) => ctx.signal.addEventListener('abort', resolve, { once: true })),
        ]);
        return runTurn(ctx);
      };
      return new SessionManager(manager, { adapters: [mock] });
    },
  });
});

afterEach(async () => {
  finishWork();
  // One test closes it itself.
  await handle.close().catch(() => undefined);
  handle.currentRuntime()?.projectManager.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function api<T>(route: string, body?: unknown): Promise<{ status: number; body: T }> {
  const response = await fetch(`${handle.url}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as T };
}

interface Library {
  readonly projectId: string;
  readonly projectPath: string;
  readonly backgroundAgents: readonly BackgroundAgent[];
}
interface Snapshot {
  readonly session: { readonly status: string };
  readonly events: readonly { readonly type: string; readonly payload: Record<string, unknown> }[];
}

const library = async () => (await api<Library>('/api/library')).body;

/** Starts a turn in a new project, then opens another one. */
async function leaveWorkingProject() {
  const { projectId } = (await api<Library>('/api/library/create', { name: 'One' })).body;
  const { projectPath } = await library();
  const started = await api<{ sessionId: string }>(`/api/projects/${projectId}/sessions`, {
    provider: 'mock',
    model: 'mock-default',
    prompt: 'work',
    consentGranted: true,
  });
  expect(started.status).toBe(201);
  const other = await api<Library>('/api/library/create', { name: 'Two' });
  expect(other.status).toBe(200);
  const session = `/api/projects/${projectId}/sessions/${started.body.sessionId}`;
  return { projectId, projectPath, otherId: other.body.projectId, session };
}

it('lets the agent finish in the background and keeps its edit', async () => {
  const { projectId, projectPath, otherId, session } = await leaveWorkingProject();
  expect(await library()).toMatchObject({
    projectId: otherId,
    backgroundAgents: [{ path: projectPath, projectId, state: 'working' }],
  });

  finishWork();
  await expect
    .poll(async () => (await library()).backgroundAgents)
    .toEqual([{ path: projectPath, projectId, state: 'waiting' }]);
  // Its question can be read and answered while the other project is open.
  const { events } = (await api<Snapshot>(session)).body;
  const asked = events.find(({ type }) => type === 'permission.requested')!;
  const permission = `/api/projects/${projectId}/permissions/${String(asked.payload['permissionId'])}`;
  expect((await api(permission, { approved: true })).status).toBe(200);
  await expect.poll(async () => (await library()).backgroundAgents).toEqual([]);

  // Closed by now, so it opens like any other project.
  expect((await api('/api/library/open', { path: projectPath })).status).toBe(200);
  expect((await api<Snapshot>(session)).body.session).toMatchObject({ status: 'completed' });
  const { proposals } = (
    await api<{ proposals: { status: string }[] }>(`/api/projects/${projectId}`)
  ).body;
  expect(proposals).toHaveLength(1);
  expect((await library()).backgroundAgents).toEqual([]);
});

it('opens a project again while its agent works', async () => {
  const { projectId, projectPath, session } = await leaveWorkingProject();
  const reopened = await api<Library>('/api/library/open', { path: projectPath });
  expect(reopened).toEqual({ status: 200, body: { projectId } });
  expect(await library()).toMatchObject({ projectId, projectPath, backgroundAgents: [] });
  expect((await api<Snapshot>(session)).body.session.status).toBe('running');
  // The end of the turn no longer closes the project.
  await api(`${session}/cancel`, {});
  expect((await api(`/api/projects/${projectId}`)).status).toBe(200);
});

it('does not rename, remove or delete a project whose agent works', async () => {
  const { projectPath } = await leaveWorkingProject();
  for (const [change, more] of [
    ['rename', { name: 'New' }],
    ['remove', {}],
    ['delete', {}],
  ] as const) {
    const refused = await api<{ error: string; message: string }>(`/api/library/${change}`, {
      path: projectPath,
      ...more,
    });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/still working/);
  }
  expect((await library()).backgroundAgents).toHaveLength(1);
  expect(fs.existsSync(projectPath)).toBe(true);
});

it('stops background agents when Kator closes, and frees their projects', async () => {
  const { projectPath } = await leaveWorkingProject();
  const left = handle.runtimes()[1]!;
  await handle.close();
  expect(left.sessionManager.hasActiveTurn()).toBe(false);
  expect(handle.runtimes()).toHaveLength(1);
  const again = new ProjectLibrary({
    stateDir: path.join(root, 'state'),
    projectsDir: path.join(root, 'projects'),
    roots: [root],
  }).open(projectPath);
  again.manager.close();
});
