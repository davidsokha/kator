import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { EditCommand } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { MockProviderAdapter } from './agent/mock-adapter.js';
import { planMockUiCalls } from './dev-mock-plan.js';
import { SessionManager } from './agent/session-manager.js';
import {
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
} from './index.js';
import { LocalTaskSupervisor } from './local-tasks.js';
import { ProjectLibrary } from './project-library.js';
import type { ProjectManager } from './project/project-manager.js';
import {
  createProjectFromMedia,
  isExistingProject,
  openExistingProject,
} from './project-launch.js';

/**
 * Test-only launcher for the browser regression suite (apps/web/e2e).
 *
 * It creates or reopens a project through the same functions as the `kator` start command
 * (`createProjectFromMedia` / `openExistingProject`), so media is imported by the real ffprobe
 * scan and missing originals are reported by the real reopen check. The only difference from
 * `kator` is that the deterministic mock agent provider is registered, so sessions run without
 * a model, network access or credentials. Live providers are never registered here.
 *
 * The connection (server URL, project id, capability token) is written to `--connection-file`
 * with mode 0600 for the Vite dev server to read; nothing secret is printed.
 */
/** Shortens the last clip of the shared media project to two seconds. */
const TRIM_LAST: EditCommand = {
  kind: 'trim',
  clipId: 'clip-04',
  sourceIn: createRationalTime('0', 30, 1),
  sourceOut: createRationalTime('60', 30, 1),
};

/** Builds a 3-second title card video from scratch for one-shot creation E2E tests. */
const CREATE_VIDEO_COMMANDS: readonly EditCommand[] = [
  { kind: 'addTrack', trackId: 't1', trackKind: 'overlay' },
  {
    kind: 'applyTemplate',
    clipId: 'bg-card',
    trackId: 't1',
    at: createRationalTime('0', 30, 1),
    duration: createRationalTime('90', 30, 1),
    templateId: 'shape',
    version: 1,
    props: {
      shape: 'rectangle',
      x: 50,
      y: 50,
      width: 1000,
      height: 1000,
      color: '171916',
      filled: true,
    },
  },
  { kind: 'addTrack', trackId: 't2', trackKind: 'overlay' },
  {
    kind: 'applyTemplate',
    clipId: 'title-main',
    trackId: 't2',
    at: createRationalTime('0', 30, 1),
    duration: createRationalTime('90', 30, 1),
    templateId: 'free_text',
    version: 1,
    props: {
      text: 'One-Shot Video',
      font: 'sans',
      weight: 'bold',
      size: 12,
      x: 50,
      y: 50,
      align: 'center',
      color: 'F0F2E9',
    },
  },
];

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      project: { type: 'string' },
      media: { type: 'string' },
      state: { type: 'string' },
      port: { type: 'string' },
      'web-port': { type: 'string' },
      'connection-file': { type: 'string' },
    },
  });
  const projectDir = values.project ? path.resolve(values.project) : '';
  const stateDir = values.state ? path.resolve(values.state) : '';
  const connectionFile = values['connection-file'] ? path.resolve(values['connection-file']) : '';
  const port = Number(values.port);
  const webPort = Number(values['web-port']);
  if (!projectDir || !stateDir || !connectionFile || !port || !webPort) {
    throw new Error(
      'Usage: e2e-server --project <dir> [--media <dir>] --state <dir> --port <n> --web-port <n> --connection-file <file>',
    );
  }

  const opened = isExistingProject(projectDir)
    ? openExistingProject({ projectDir, stateDir })
    : createProjectFromMedia({
        projectDir,
        mediaDir: path.resolve(values.media ?? ''),
        stateDir,
      });
  const { manager, metadata } = opened;

  const createSessionManager = (target: ProjectManager) =>
    new SessionManager(target, {
      // "seek to 5s" / "select clip-03" prompts drive the editor view through the scoped UI
      // tools (ADR-G4-02). For the Agent panel screenshots, a prompt containing "hold" keeps the
      // turn running for two minutes and one containing "unsafe" asks for a forbidden tool so the
      // turn fails. "clip-04" shortens the last clip, which leaves no gap and so no warning. Any
      // other prompt keeps the default staged trim of the first clip, which does.
      adapters: [
        new MockProviderAdapter((ctx) => {
          const uiCalls = planMockUiCalls(ctx.prompt);
          if (uiCalls.length > 0) return { mode: 'ui_navigate', uiCalls };
          if (/\bhold\b/i.test(ctx.prompt)) return { mode: 'slow_cancellable', delayMs: 120_000 };
          if (/\bunsafe\b/i.test(ctx.prompt)) return { mode: 'attempt_unsafe_write' };
          if (/\bcreate\b.*\bvideo\b/i.test(ctx.prompt)) {
            return {
              mode: 'propose_trim',
              commands: CREATE_VIDEO_COMMANDS,
              exportAfterStage: /\bexport\b/i.test(ctx.prompt),
            };
          }
          if (/\bclip-04\b/i.test(ctx.prompt))
            return { mode: 'propose_trim', commands: [TRIM_LAST] };
          return { mode: 'propose_trim' };
        }),
      ],
      autoApprovePermissions: true,
      policy: { allowLiveExecution: false },
    });
  const token = createLoopbackCapabilityToken();
  const library = new ProjectLibrary({
    stateDir,
    projectsDir: path.join(path.dirname(projectDir), 'projects'),
  });
  library.remember(projectDir, metadata.name);
  const handle = await startLocalServer(
    createDefaultServerConfig(port, token, [port, webPort]),
    { projectManager: manager, sessionManager: createSessionManager(manager) },
    {
      library,
      providers: () => ({ availableProviders: ['mock'], providerCatalog: [] }),
      createSessionManager,
      // `kator` always has this service, and the header says so when it is missing. The empty
      // folder lists keep local AI builds of this computer out of the tests.
      localTasks: new LocalTaskSupervisor({
        taskDir: path.join(stateDir, 'local-tasks'),
        whisperRuntimeRoots: [],
        voxpocketRuntimeRoots: [],
      }),
    },
  );

  const temp = `${connectionFile}.${String(process.pid)}.tmp`;
  fs.writeFileSync(
    temp,
    `${JSON.stringify({ serverUrl: handle.url, projectId: metadata.projectId, token })}\n`,
    { mode: 0o600 },
  );
  fs.renameSync(temp, connectionFile);
  process.stdout.write(
    `${JSON.stringify({ ready: true, projectId: metadata.projectId, assets: metadata.assets.length })}\n`,
  );

  const shutdown = () => {
    fs.rmSync(connectionFile, { force: true });
    void handle.close().finally(() => {
      handle.currentRuntime()?.projectManager.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  process.stderr.write(`e2e-server: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
