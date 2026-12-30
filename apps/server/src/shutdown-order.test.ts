import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockProviderAdapter } from './agent/mock-adapter.js';
import { DiagnosticsStore } from './diagnostics/diagnostics-store.js';
import {
  SessionManager,
  createDefaultServerConfig,
  startLocalServer,
  type LocalServerHandle,
} from './index.js';
import { LocalTaskSupervisor } from './local-tasks.js';
import { ProjectLibrary } from './project-library.js';
import { ProjectLock } from './project-lock.js';

const TOKEN = 'shutdown-order-token-0123456789ab';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function readDiagnosticTypes(diagDir: string): string[] {
  const file = path.join(diagDir, 'events.ndjson');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { type: string }).type);
}

function listLockRecords(stateDir: string): string[] {
  const dir = path.join(stateDir, 'open-projects');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
}

async function api<T = Record<string, unknown>>(
  handle: LocalServerHandle,
  route: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${handle.url}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as T };
}

function createBlockingMockAdapter(onStarted: () => void): MockProviderAdapter {
  const mock = new MockProviderAdapter(() => ({ mode: 'propose_trim', commands: [] }));
  mock.runTurn = async (ctx) => {
    onStarted();
    await new Promise<void>((resolve) => {
      ctx.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    throw new Error('aborted');
  };
  return mock;
}

function createPausableLocalTasks(stateDir: string) {
  const localTasks = new LocalTaskSupervisor({
    taskDir: path.join(stateDir, 'local-tasks'),
    whisperRuntimeRoots: [],
    voxpocketRuntimeRoots: [],
  });
  let pausedResolve!: () => void;
  const paused = new Promise<void>((resolve) => {
    pausedResolve = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const realClose = localTasks.close.bind(localTasks);
  localTasks.close = async () => {
    pausedResolve();
    await gate;
    return realClose();
  };
  return { localTasks, paused, release };
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('shutdown ordering and project ownership', () => {
  it('cancels the active turn and flushes turn.cancelled before handle.close() resolves, closing active projectManager once', async () => {
    const root = makeTempDir('kator-shutdown-cancel-');
    const stateDir = path.join(root, 'state');
    const diagDir = path.join(stateDir, 'diagnostics');
    const appDiagnostics = new DiagnosticsStore({ diagnosticsDir: diagDir });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    let turnStartedResolve!: () => void;
    const turnStarted = new Promise<void>((resolve) => {
      turnStartedResolve = resolve;
    });

    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      createSessionManager: (manager) =>
        new SessionManager(manager, {
          adapters: [createBlockingMockAdapter(turnStartedResolve)],
          diagnostics: appDiagnostics,
        }),
      onProjectOpened: (opened) => {
        opened.lock?.publish({
          serverUrl: 'http://127.0.0.1:0',
          projectId: opened.metadata.projectId,
          commandKey: 'cmd',
        });
      },
    });

    const created = await api<{ projectId: string }>(handle, '/api/library/create', {
      name: 'CancelFlush',
    });
    expect(created.status).toBe(200);
    const { projectPath } = (await api<{ projectPath: string }>(handle, '/api/library')).body;
    const active = handle.currentRuntime()!;
    const closeSpy = vi.spyOn(active.projectManager, 'close');

    const started = await api<{ sessionId: string }>(
      handle,
      `/api/projects/${created.body.projectId}/sessions`,
      {
        provider: 'mock',
        model: 'mock-default',
        prompt: 'block until shutdown',
        consentGranted: true,
      },
    );
    expect(started.status).toBe(201);
    await turnStarted;

    // Closing twice concurrently shares one shutdown and never double-closes active projectManager.
    await Promise.all([handle.close(), handle.close()]);

    expect(readDiagnosticTypes(diagDir)).toContain('turn.cancelled');
    // Caller retains ownership of the active projectManager until it closes it once after handle.close().
    expect(closeSpy).toHaveBeenCalledTimes(0);
    handle.currentRuntime()?.projectManager.close();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(listLockRecords(stateDir)).toEqual([]);

    const reopened = ProjectLock.acquire(stateDir, projectPath, 0);
    reopened.release();
  });

  it('rejects new project switches and new turns with 503 during handle.close() drain without leaking locks', async () => {
    const root = makeTempDir('kator-shutdown-reject-');
    const stateDir = path.join(root, 'state');
    const appDiagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const { localTasks, paused, release } = createPausableLocalTasks(stateDir);
    let turnStartedResolve!: () => void;
    const turnStarted = new Promise<void>((resolve) => {
      turnStartedResolve = resolve;
    });

    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      localTasks,
      createSessionManager: (manager) =>
        new SessionManager(manager, {
          adapters: [createBlockingMockAdapter(turnStartedResolve)],
          diagnostics: appDiagnostics,
        }),
      onProjectOpened: (opened) => {
        opened.lock?.publish({
          serverUrl: 'http://127.0.0.1:0',
          projectId: opened.metadata.projectId,
          commandKey: 'cmd',
        });
      },
    });

    let closePromise: Promise<void> | undefined;
    try {
      const projA = await api<{ projectId: string }>(handle, '/api/library/create', { name: 'A' });
      const pathA = (await api<{ projectPath: string }>(handle, '/api/library')).body.projectPath;
      const projB = await api<{ projectId: string }>(handle, '/api/library/create', { name: 'B' });
      const pathB = (await api<{ projectPath: string }>(handle, '/api/library')).body.projectPath;
      expect(projB.status).toBe(200);
      await api(handle, '/api/library/open', { path: pathA });

      const firstSession = await api<{ sessionId: string }>(
        handle,
        `/api/projects/${projA.body.projectId}/sessions`,
        {
          provider: 'mock',
          model: 'mock-default',
          prompt: 'seed session',
          consentGranted: true,
        },
      );
      expect(firstSession.status).toBe(201);
      await turnStarted;

      const activeBeforeClose = handle.currentRuntime()!;
      const closeSpy = vi.spyOn(activeBeforeClose.projectManager, 'close');

      closePromise = handle.close();
      await paused;

      const [openRes, createRes, startTurnRes, resumeTurnRes] = await Promise.all([
        api(handle, '/api/library/open', { path: pathB }),
        api(handle, '/api/library/create', { name: 'C' }),
        api(handle, `/api/projects/${projA.body.projectId}/sessions`, {
          provider: 'mock',
          model: 'mock-default',
          prompt: 'late turn',
          consentGranted: true,
        }),
        api(
          handle,
          `/api/projects/${projA.body.projectId}/sessions/${firstSession.body.sessionId}/resume`,
          {
            prompt: 'late resume',
            consentGranted: true,
          },
        ),
      ]);

      expect(openRes.status).toBe(503);
      expect(createRes.status).toBe(503);
      expect(startTurnRes.status).toBe(503);
      expect(resumeTurnRes.status).toBe(503);
      expect(handle.currentRuntime()).toBe(activeBeforeClose);

      release();
      await closePromise;

      expect(closeSpy).toHaveBeenCalledTimes(0);
      handle.currentRuntime()?.projectManager.close();
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(listLockRecords(stateDir)).toEqual([]);

      const lockA = ProjectLock.acquire(stateDir, pathA, 0);
      lockA.release();
      const lockB = ProjectLock.acquire(stateDir, pathB, 0);
      lockB.release();
    } finally {
      release();
      await closePromise?.catch(() => undefined);
      try {
        handle.currentRuntime()?.projectManager.close();
      } catch {
        // Already closed above.
      }
    }
  });

  it('closes an already-opened manager and returns 503 if handle.close() wins the race before activate()', async () => {
    const root = makeTempDir('kator-shutdown-activate-race-');
    const stateDir = path.join(root, 'state');
    const appDiagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      createSessionManager: (manager) =>
        new SessionManager(manager, {
          adapters: [new MockProviderAdapter()],
          diagnostics: appDiagnostics,
        }),
      onProjectOpened: (opened) => {
        opened.lock?.publish({
          serverUrl: 'http://127.0.0.1:0',
          projectId: opened.metadata.projectId,
          commandKey: 'cmd',
        });
      },
    });

    let closePromise: Promise<void> | undefined;
    try {
      await api(handle, '/api/library/create', { name: 'A' });
      const pathA = (await api<{ projectPath: string }>(handle, '/api/library')).body.projectPath;
      await api(handle, '/api/library/create', { name: 'B' });
      const pathB = (await api<{ projectPath: string }>(handle, '/api/library')).body.projectPath;
      await api(handle, '/api/library/open', { path: pathA });

      const activeA = handle.currentRuntime()!;
      let openedBCloseSpy: ReturnType<typeof vi.spyOn> | undefined;
      const realOpen = library.open.bind(library);
      vi.spyOn(library, 'open').mockImplementationOnce((projectDir: string) => {
        const opened = realOpen(projectDir);
        openedBCloseSpy = vi.spyOn(opened.manager, 'close');
        // Flip shutdown synchronously right after library.open() acquired B's lock, before activate().
        closePromise = handle.close();
        return opened;
      });

      const res = await api(handle, '/api/library/open', { path: pathB });
      await closePromise;

      expect(res.status).toBe(503);
      expect(openedBCloseSpy).toHaveBeenCalledTimes(1);
      expect(handle.currentRuntime()).toBe(activeA);

      handle.currentRuntime()?.projectManager.close();
      expect(listLockRecords(stateDir)).toEqual([]);
      const lockA = ProjectLock.acquire(stateDir, pathA, 0);
      lockA.release();
      const lockB = ProjectLock.acquire(stateDir, pathB, 0);
      lockB.release();
    } finally {
      await closePromise?.catch(() => undefined);
      try {
        handle.currentRuntime()?.projectManager.close();
      } catch {
        // Already closed above.
      }
    }
  });

  it('rejects a pending resume awaiting ending() with 503 instead of falling through to library.open()', async () => {
    const root = makeTempDir('kator-shutdown-resume-race-');
    const stateDir = path.join(root, 'state');
    const appDiagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    let releaseEnding!: () => void;
    const endingGate = new Promise<void>((resolve) => {
      releaseEnding = resolve;
    });
    let endingPausedResolve!: () => void;
    const endingPaused = new Promise<void>((resolve) => {
      endingPausedResolve = resolve;
    });
    let pauseNextAppend = false;
    let finishTurn!: () => void;

    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      createSessionManager: (manager) => {
        const runtimeStore = new DiagnosticsStore({
          diagnosticsDir: path.join(manager.runtimeDir, 'diagnostics'),
          onBeforeIo: async (phase) => {
            if (phase === 'append' && pauseNextAppend) {
              pauseNextAppend = false;
              endingPausedResolve();
              await endingGate;
            }
          },
        });
        const mock = new MockProviderAdapter(() => ({ mode: 'propose_trim', commands: [] }));
        mock.runTurn = async (ctx) => {
          await new Promise<void>((resolve) => {
            finishTurn = resolve;
            ctx.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return {
            message: 'done',
            threadId: ctx.threadId,
            usage: {
              available: false,
              inputTokens: null,
              outputTokens: null,
              estimatedCostUsd: null,
              latencyMs: 1,
            },
          };
        };
        return new SessionManager(manager, { adapters: [mock], diagnostics: runtimeStore });
      },
      onProjectOpened: (opened) => {
        opened.lock?.publish({
          serverUrl: 'http://127.0.0.1:0',
          projectId: opened.metadata.projectId,
          commandKey: 'cmd',
        });
      },
    });

    let closePromise: Promise<void> | undefined;
    try {
      const a = await api<{ projectId: string }>(handle, '/api/library/create', { name: 'A' });
      const pathA = (await api<{ projectPath: string }>(handle, '/api/library')).body.projectPath;
      const runtimeA = handle.currentRuntime()!;
      const closeASpy = vi.spyOn(runtimeA.projectManager, 'close');

      const started = await api(handle, `/api/projects/${a.body.projectId}/sessions`, {
        provider: 'mock',
        model: 'mock-default',
        prompt: 'background turn',
        consentGranted: true,
      });
      expect(started.status).toBe(201);

      // Switch to B while A runs so A moves into background.
      await api(handle, '/api/library/create', { name: 'B' });
      const runtimeB = handle.currentRuntime()!;
      const pathB = (await api<{ projectPath: string }>(handle, '/api/library')).body.projectPath;
      const closeBSpy = vi.spyOn(runtimeB.projectManager, 'close');

      // Pause endBackground(A) while closing A so A sits in `ending`.
      pauseNextAppend = true;
      finishTurn();
      await endingPaused;

      const openSpy = vi.spyOn(library, 'open');
      const realExistsSync = fs.existsSync.bind(fs);
      let closeStartedResolve!: () => void;
      const closeStarted = new Promise<void>((resolve) => {
        closeStartedResolve = resolve;
      });
      let armed = true;
      vi.spyOn(fs, 'existsSync').mockImplementation((p) => {
        if (armed && String(p) === pathA) {
          armed = false;
          // Run handle.close() in a microtask so switcher.resume() enters `await ending.get(pathA)` first.
          queueMicrotask(() => {
            closePromise = handle.close();
            closeStartedResolve();
          });
        }
        return realExistsSync(p);
      });

      const resumeReq = api(handle, '/api/library/open', { path: pathA });
      await closeStarted;
      releaseEnding();

      const res = await resumeReq;
      await closePromise;

      expect(res.status).toBe(503);
      expect(openSpy).not.toHaveBeenCalled();
      expect(closeASpy).toHaveBeenCalledTimes(1);
      expect(handle.currentRuntime()).toBe(runtimeB);
      expect(closeBSpy).toHaveBeenCalledTimes(0);

      handle.currentRuntime()?.projectManager.close();
      expect(closeBSpy).toHaveBeenCalledTimes(1);
      expect(listLockRecords(stateDir)).toEqual([]);
      const lockA = ProjectLock.acquire(stateDir, pathA, 0);
      lockA.release();
      const lockB = ProjectLock.acquire(stateDir, pathB, 0);
      lockB.release();
    } finally {
      releaseEnding();
      await closePromise?.catch(() => undefined);
      try {
        handle.currentRuntime()?.projectManager.close();
      } catch {
        // Already closed above.
      }
    }
  });

  it('ends held UI long-polls before HTTP drain so handle.close() finishes without deadlock', async () => {
    const root = makeTempDir('kator-shutdown-poll-');
    const stateDir = path.join(root, 'state');
    const appDiagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      createSessionManager: (manager) =>
        new SessionManager(manager, {
          adapters: [new MockProviderAdapter()],
          diagnostics: appDiagnostics,
        }),
    });

    try {
      const created = await api<{ projectId: string }>(handle, '/api/library/create', {
        name: 'PollProject',
      });
      const prefix = `/api/projects/${created.body.projectId}`;
      const reg = await api(handle, `${prefix}/ui-clients`, { clientId: 'ui-win-1' });
      expect(reg.status).toBe(200);

      const uiClients = handle.currentRuntime()!.sessionManager.uiClients;
      const realPoll = uiClients.poll.bind(uiClients);
      let pollEnteredResolve!: () => void;
      const pollEntered = new Promise<void>((resolve) => {
        pollEnteredResolve = resolve;
      });
      vi.spyOn(uiClients, 'poll').mockImplementationOnce((target, signal) => {
        pollEnteredResolve();
        return realPoll(target, signal);
      });

      const heldPoll = fetch(`${handle.url}${prefix}/ui-clients/ui-win-1/commands`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      }).then((r) => r.status);
      await pollEntered;

      const result = await Promise.race([
        handle.close().then(() => 'closed' as const),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 3000)),
      ]);
      expect(result).toBe('closed');
      await expect(heldPoll).resolves.toBe(200);
    } finally {
      await handle.close().catch(() => undefined);
      try {
        handle.currentRuntime()?.projectManager.close();
      } catch {
        // Already closed above.
      }
    }
  });

  it('preserves background project switching outside shutdown', async () => {
    const root = makeTempDir('kator-shutdown-bg-normal-');
    const stateDir = path.join(root, 'state');
    const appDiagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    let finishTurn!: () => void;
    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      createSessionManager: (manager) => {
        const mock = new MockProviderAdapter(() => ({ mode: 'propose_trim', commands: [] }));
        mock.runTurn = async (ctx) => {
          await new Promise<void>((resolve) => {
            finishTurn = resolve;
            ctx.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return {
            message: 'ok',
            threadId: ctx.threadId,
            usage: {
              available: false,
              inputTokens: null,
              outputTokens: null,
              estimatedCostUsd: null,
              latencyMs: 1,
            },
          };
        };
        return new SessionManager(manager, { adapters: [mock], diagnostics: appDiagnostics });
      },
    });

    try {
      const a = await api<{ projectId: string }>(handle, '/api/library/create', { name: 'A' });
      const pathA = (await api<{ projectPath: string }>(handle, '/api/library')).body.projectPath;
      const started = await api(handle, `/api/projects/${a.body.projectId}/sessions`, {
        provider: 'mock',
        model: 'mock-default',
        prompt: 'work',
        consentGranted: true,
      });
      expect(started.status).toBe(201);

      const b = await api<{ projectId: string }>(handle, '/api/library/create', { name: 'B' });
      expect(b.status).toBe(200);
      const lib = await api<{ backgroundAgents: Array<{ projectId: string }> }>(
        handle,
        '/api/library',
      );
      expect(lib.body.backgroundAgents).toEqual([
        { path: pathA, projectId: a.body.projectId, state: 'working' },
      ]);

      const resumed = await api<{ projectId: string }>(handle, '/api/library/open', {
        path: pathA,
      });
      expect(resumed.status).toBe(200);
      expect(resumed.body.projectId).toBe(a.body.projectId);
      finishTurn();
    } finally {
      finishTurn?.();
      await handle.close().catch(() => undefined);
      try {
        handle.currentRuntime()?.projectManager.close();
      } catch {
        // Already closed above.
      }
    }
  });

  function openStalledPost(
    handle: LocalServerHandle,
    route: string,
  ): {
    readonly req: http.ClientRequest;
    readonly enteredRead: Promise<http.IncomingMessage>;
    readonly response: Promise<{ status: number | null; connection: string | null }>;
  } {
    let enteredResolve!: (incoming: http.IncomingMessage) => void;
    const enteredRead = new Promise<http.IncomingMessage>((resolve) => {
      enteredResolve = resolve;
    });
    const realOn = http.IncomingMessage.prototype.on;
    const spy = vi.spyOn(http.IncomingMessage.prototype, 'on').mockImplementation(function (
      this: http.IncomingMessage,
      event: string | symbol,
      listener: (...args: unknown[]) => void,
    ) {
      if (event === 'data' && this.url === route) {
        spy.mockRestore();
        enteredResolve(this);
      }
      return realOn.call(this, event, listener);
    });

    let resolveResponse!: (value: { status: number | null; connection: string | null }) => void;
    const response = new Promise<{ status: number | null; connection: string | null }>(
      (resolve) => {
        resolveResponse = resolve;
      },
    );
    const req = http.request(
      `${handle.url}${route}`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'content-type': 'application/json',
          'content-length': '100',
        },
      },
      (res) => {
        res.resume();
        resolveResponse({
          status: res.statusCode ?? null,
          connection:
            typeof res.headers.connection === 'string'
              ? res.headers.connection.toLowerCase()
              : null,
        });
      },
    );
    req.on('error', () => {
      resolveResponse({ status: null, connection: null });
    });
    req.write('{');
    req.flushHeaders();
    return { req, enteredRead, response };
  }

  it('settles a stalled switch POST body promptly on shutdown without side effects or leaked listeners', async () => {
    const root = makeTempDir('kator-shutdown-stalled-switch-');
    const stateDir = path.join(root, 'state');
    const appDiagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      createSessionManager: (manager) =>
        new SessionManager(manager, {
          adapters: [new MockProviderAdapter()],
          diagnostics: appDiagnostics,
        }),
      onProjectOpened: (opened) => {
        opened.lock?.publish({
          serverUrl: 'http://127.0.0.1:0',
          projectId: opened.metadata.projectId,
          commandKey: 'cmd',
        });
      },
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    process.on('uncaughtException', onUnhandled);

    let stalledReq: http.ClientRequest | undefined;
    let closePromise: Promise<void> | undefined;
    try {
      // Normal switch request works prior to shutdown.
      const created = await api<{ projectId: string }>(handle, '/api/library/create', {
        name: 'NormalBeforeShutdown',
      });
      expect(created.status).toBe(200);
      const { projectPath } = (await api<{ projectPath: string }>(handle, '/api/library')).body;

      const openSpy = vi.spyOn(library, 'open');
      const stalled = openStalledPost(handle, '/api/library/open');
      stalledReq = stalled.req;
      const serverReq = await stalled.enteredRead;

      closePromise = handle.close();
      const outcome = await Promise.race([
        closePromise.then(() => 'closed' as const),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 2000)),
      ]);
      expect(outcome).toBe('closed');

      const res = await stalled.response;
      expect(res.status).toBe(503);
      expect(res.connection).toBe('close');
      expect(openSpy).not.toHaveBeenCalled();
      expect(serverReq.listenerCount('data')).toBe(0);
      expect(serverReq.listeners('end').filter((fn) => fn.name !== 'clearIncoming')).toEqual([]);
      expect(serverReq.listenerCount('error')).toBe(0);
      expect(serverReq.listenerCount('aborted')).toBe(0);
      expect(unhandled).toEqual([]);

      handle.currentRuntime()?.projectManager.close();
      expect(listLockRecords(stateDir)).toEqual([]);
      const reopened = ProjectLock.acquire(stateDir, projectPath, 0);
      reopened.release();
    } finally {
      stalledReq?.destroy();
      await closePromise?.catch(() => undefined);
      try {
        handle.currentRuntime()?.projectManager.close();
      } catch {
        // Already closed above.
      }
      process.off('unhandledRejection', onUnhandled);
      process.off('uncaughtException', onUnhandled);
    }
  });

  it('settles a stalled turn-start POST body promptly on shutdown without starting a session', async () => {
    const root = makeTempDir('kator-shutdown-stalled-turn-');
    const stateDir = path.join(root, 'state');
    const appDiagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      createSessionManager: (manager) =>
        new SessionManager(manager, {
          adapters: [new MockProviderAdapter()],
          diagnostics: appDiagnostics,
        }),
      onProjectOpened: (opened) => {
        opened.lock?.publish({
          serverUrl: 'http://127.0.0.1:0',
          projectId: opened.metadata.projectId,
          commandKey: 'cmd',
        });
      },
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    process.on('uncaughtException', onUnhandled);

    let stalledReq: http.ClientRequest | undefined;
    let closePromise: Promise<void> | undefined;
    try {
      const created = await api<{ projectId: string }>(handle, '/api/library/create', {
        name: 'StalledTurn',
      });
      expect(created.status).toBe(200);
      const { projectPath } = (await api<{ projectPath: string }>(handle, '/api/library')).body;
      const active = handle.currentRuntime()!;
      const startSpy = vi.spyOn(active.sessionManager, 'startSession');

      const route = `/api/projects/${created.body.projectId}/sessions`;
      const stalled = openStalledPost(handle, route);
      stalledReq = stalled.req;
      const serverReq = await stalled.enteredRead;

      closePromise = handle.close();
      const outcome = await Promise.race([
        closePromise.then(() => 'closed' as const),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 2000)),
      ]);
      expect(outcome).toBe('closed');

      const res = await stalled.response;
      expect(res.status).toBe(503);
      expect(res.connection).toBe('close');
      expect(startSpy).not.toHaveBeenCalled();
      expect(serverReq.listenerCount('data')).toBe(0);
      expect(serverReq.listeners('end').filter((fn) => fn.name !== 'clearIncoming')).toEqual([]);
      expect(serverReq.listenerCount('error')).toBe(0);
      expect(serverReq.listenerCount('aborted')).toBe(0);
      expect(unhandled).toEqual([]);

      handle.currentRuntime()?.projectManager.close();
      expect(listLockRecords(stateDir)).toEqual([]);
      const reopened = ProjectLock.acquire(stateDir, projectPath, 0);
      reopened.release();
    } finally {
      stalledReq?.destroy();
      await closePromise?.catch(() => undefined);
      try {
        handle.currentRuntime()?.projectManager.close();
      } catch {
        // Already closed above.
      }
      process.off('unhandledRejection', onUnhandled);
      process.off('uncaughtException', onUnhandled);
    }
  });

  it('cleans up listeners on client abort mid-body without affecting subsequent requests', async () => {
    const root = makeTempDir('kator-shutdown-abort-client-');
    const stateDir = path.join(root, 'state');
    const appDiagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      createSessionManager: (manager) =>
        new SessionManager(manager, {
          adapters: [new MockProviderAdapter()],
          diagnostics: appDiagnostics,
        }),
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    process.on('uncaughtException', onUnhandled);

    try {
      const createSpy = vi.spyOn(library, 'create');
      const stalled = openStalledPost(handle, '/api/library/create');
      const serverReq = await stalled.enteredRead;
      const closedOnServer = new Promise<void>((resolve) => {
        serverReq.once('close', () => resolve());
      });

      stalled.req.destroy();
      await closedOnServer;
      await stalled.response;
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(createSpy).not.toHaveBeenCalled();
      expect(serverReq.listenerCount('data')).toBe(0);
      expect(serverReq.listenerCount('end')).toBe(0);
      expect(serverReq.listenerCount('error')).toBe(0);
      expect(serverReq.listenerCount('aborted')).toBe(0);
      expect(unhandled).toEqual([]);

      // Subsequent normal request succeeds cleanly.
      const ok = await api<{ projectId: string }>(handle, '/api/library/create', {
        name: 'AfterAbort',
      });
      expect(ok.status).toBe(200);
    } finally {
      await handle.close().catch(() => undefined);
      try {
        handle.currentRuntime()?.projectManager.close();
      } catch {
        // Already closed above.
      }
      process.off('unhandledRejection', onUnhandled);
      process.off('uncaughtException', onUnhandled);
    }
  });

  it('settles a stalled turn-resume POST body promptly on shutdown without resuming a session', async () => {
    const root = makeTempDir('kator-shutdown-stalled-resume-');
    const stateDir = path.join(root, 'state');
    const appDiagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      createSessionManager: (manager) =>
        new SessionManager(manager, {
          adapters: [new MockProviderAdapter()],
          diagnostics: appDiagnostics,
        }),
      onProjectOpened: (opened) => {
        opened.lock?.publish({
          serverUrl: 'http://127.0.0.1:0',
          projectId: opened.metadata.projectId,
          commandKey: 'cmd',
        });
      },
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    process.on('uncaughtException', onUnhandled);

    let stalledReq: http.ClientRequest | undefined;
    let closePromise: Promise<void> | undefined;
    try {
      const created = await api<{ projectId: string }>(handle, '/api/library/create', {
        name: 'StalledResume',
      });
      expect(created.status).toBe(200);
      const { projectPath } = (await api<{ projectPath: string }>(handle, '/api/library')).body;
      const started = await api<{ sessionId: string }>(
        handle,
        `/api/projects/${created.body.projectId}/sessions`,
        {
          provider: 'mock',
          model: 'mock-default',
          prompt: 'initial',
          consentGranted: true,
        },
      );
      expect(started.status).toBe(201);
      const active = handle.currentRuntime()!;
      await active.sessionManager.cancelSession(started.body.sessionId);
      await active.sessionManager.waitForSessionSettled(started.body.sessionId);
      const resumeSpy = vi.spyOn(active.sessionManager, 'resumeSession');

      const route = `/api/projects/${created.body.projectId}/sessions/${started.body.sessionId}/resume`;
      const stalled = openStalledPost(handle, route);
      stalledReq = stalled.req;
      const serverReq = await stalled.enteredRead;

      closePromise = handle.close();
      const outcome = await Promise.race([
        closePromise.then(() => 'closed' as const),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 2000)),
      ]);
      expect(outcome).toBe('closed');

      const res = await stalled.response;
      expect(res.status).toBe(503);
      expect(res.connection).toBe('close');
      expect(resumeSpy).not.toHaveBeenCalled();
      expect(serverReq.listenerCount('data')).toBe(0);
      expect(serverReq.listeners('end').filter((fn) => fn.name !== 'clearIncoming')).toEqual([]);
      expect(serverReq.listenerCount('error')).toBe(0);
      expect(serverReq.listenerCount('aborted')).toBe(0);
      expect(unhandled).toEqual([]);

      handle.currentRuntime()?.projectManager.close();
      expect(listLockRecords(stateDir)).toEqual([]);
      const reopened = ProjectLock.acquire(stateDir, projectPath, 0);
      reopened.release();
    } finally {
      stalledReq?.destroy();
      await closePromise?.catch(() => undefined);
      try {
        handle.currentRuntime()?.projectManager.close();
      } catch {
        // Already closed above.
      }
      process.off('unhandledRejection', onUnhandled);
      process.off('uncaughtException', onUnhandled);
    }
  });

  it('rejects malformed (400) and oversized (413) JSON bodies, cleans up listeners, and serves subsequent valid requests', async () => {
    const root = makeTempDir('kator-shutdown-json-errors-');
    const stateDir = path.join(root, 'state');
    const appDiagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    const library = new ProjectLibrary({
      stateDir,
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      diagnostics: appDiagnostics,
      createSessionManager: (manager) =>
        new SessionManager(manager, {
          adapters: [new MockProviderAdapter()],
          diagnostics: appDiagnostics,
        }),
    });

    const captureNextReq = (route: string) => {
      let resolveReq!: (incoming: http.IncomingMessage) => void;
      const captured = new Promise<http.IncomingMessage>((resolve) => {
        resolveReq = resolve;
      });
      const realOn = http.IncomingMessage.prototype.on;
      const spy = vi.spyOn(http.IncomingMessage.prototype, 'on').mockImplementation(function (
        this: http.IncomingMessage,
        event: string | symbol,
        listener: (...args: unknown[]) => void,
      ) {
        if (event === 'data' && this.url === route) {
          spy.mockRestore();
          resolveReq(this);
        }
        return realOn.call(this, event, listener);
      });
      return captured;
    };

    const sendRaw = async (route: string, rawBody: string) => {
      const res = await fetch(`${handle.url}${route}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: rawBody,
      });
      return res.status;
    };

    try {
      const malformedCap = captureNextReq('/api/library/create');
      const malformedStatus = await sendRaw('/api/library/create', '{not-json');
      const malformedReq = await malformedCap;
      expect(malformedStatus).toBe(400);
      expect(malformedReq.listenerCount('data')).toBe(0);
      expect(malformedReq.listeners('end').filter((fn) => fn.name !== 'clearIncoming')).toEqual([]);
      expect(malformedReq.listenerCount('error')).toBe(0);
      expect(malformedReq.listenerCount('aborted')).toBe(0);

      const oversizedCap = captureNextReq('/api/library/create');
      const oversizedPayload = JSON.stringify({ name: 'x'.repeat(1024 * 1024 + 64) });
      const oversizedStatus = await sendRaw('/api/library/create', oversizedPayload);
      const oversizedReq = await oversizedCap;
      expect(oversizedStatus).toBe(413);
      expect(oversizedReq.listenerCount('data')).toBe(0);
      expect(oversizedReq.listeners('end').filter((fn) => fn.name !== 'clearIncoming')).toEqual([]);
      expect(oversizedReq.listenerCount('error')).toBe(0);
      expect(oversizedReq.listenerCount('aborted')).toBe(0);

      const valid = await api<{ projectId: string }>(handle, '/api/library/create', {
        name: 'ValidAfterErrors',
      });
      expect(valid.status).toBe(200);
      expect(valid.body.projectId).toBeTruthy();
    } finally {
      await handle.close().catch(() => undefined);
      try {
        handle.currentRuntime()?.projectManager.close();
      } catch {
        // Already closed above.
      }
    }
  });
});
