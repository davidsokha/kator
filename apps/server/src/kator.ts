import './quiet-sqlite.js';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  canUseLocalProviders,
  installedLocalProviders,
  launcherProviderOptions,
} from './agent/launcher-providers.js';
import { ProviderAccountManager } from './agent/provider-accounts.js';
import { loadProviderCatalog } from './agent/provider-catalog.js';
import { SessionManager } from './agent/session-manager.js';
import {
  DiagnosticsStore,
  TelemetryClient,
  readTelemetryChannel,
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
} from './index.js';
import { readHardware } from './hardware.js';
import { rememberHardware } from './telemetry/telemetry-hardware.js';
import { setMediaCacheProfile } from './media-proxy.js';
import { readPreviewStorage } from './preview-storage.js';
import { defaultProjectLibrary } from './project-library.js';
import { runMcpCommand } from './mcp-command.js';
import { OPEN_PROJECT_ENV } from './mcp-launch.js';
import { COMMAND_USAGE, commandNamed, runCommand } from './commands.js';
import { CUDA_VOICE_BINARY, CUDA_VOICE_ID, LocalModelManager } from './local-models.js';
import { LocalTaskSupervisor } from './local-tasks.js';
import type { ProjectManager } from './project/project-manager.js';
import type { ProjectLock } from './project-lock.js';
import {
  createProjectFromMedia,
  isExistingProject,
  openExistingProject,
  resolveStateDir,
  writeConnectionFile,
  type OpenedProject,
} from './project-launch.js';
import { appVersion, assertRuntimeReady, isPackagedRuntime } from './runtime-tools.js';
import { resolveWebAssetsRoot } from './web-assets.js';

const USAGE = `Usage:
  kator                                           Start and open the editor to create or open a project
  kator <project-folder> --media <media-folder>   Create a project from the media in a folder
  kator <project-folder>                          Open an existing project
${COMMAND_USAGE}
Options:
  --media <folder>             Media to import into a new project. Files are linked, never copied or changed.
  --editor                     Accepted for compatibility. The editor is always served by Kator.
  --port <number>              Server and editor port (default 4173)
  --web-port <number>          Deprecated compatibility option; the editor shares --port
  --no-connection-bootstrap    Serve the editor without the unauthenticated HTTP connection bootstrap
  --version                    Show the Kator version

A command name always means the command. For a project folder named "export", use "kator ./export".
`;

/** A restart can begin while the previous server is still closing the project. */
const LOCK_WAIT_MS = 3000;

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${value}`);
  }
  return port;
}

async function main(): Promise<void> {
  if (process.argv[2] === 'mcp') {
    process.exit(await runMcpCommand(process.argv.slice(3)));
  }
  const command = commandNamed(process.argv[2]);
  if (command) {
    process.exit(await runCommand(command, process.argv.slice(3)));
  }
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      media: { type: 'string' },
      port: { type: 'string' },
      'web-port': { type: 'string' },
      'no-connection-bootstrap': { type: 'boolean' },
      'desktop-control': { type: 'boolean' },
      editor: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
    },
  });
  if (values.version) {
    process.stdout.write(`${appVersion()}\n`);
    return;
  }
  if (process.env['KATOR_INSTALLED_COMMAND'] === '1') {
    // The app owns this state folder; a second full server would clear its running tasks.
    process.stdout.write(COMMAND_USAGE.trimStart());
    if (values.help) return;
    throw Object.assign(
      new Error('Open projects in the Kator app. Here, use one of the commands.'),
      {
        code: 'ERR_PARSE_ARGS_INSTALLED',
      },
    );
  }
  if (values.help || positionals.length > 1) {
    process.stdout.write(USAGE);
    process.exit(values.help ? 0 : 2);
  }
  const desktopControl = values['desktop-control'] === true;
  const status = (text: string) => {
    (desktopControl ? process.stderr : process.stdout).write(text);
  };
  let projectDir = positionals[0] ? path.resolve(positionals[0]) : null;
  if (!projectDir && values.media) throw new Error('--media needs a project folder to create.');
  const port = parsePort(values.port, 4173);
  // Deprecated: the packaged editor is same-origin, but the Vite dev server and the browser
  // regression harness still call the API from their own loopback port.
  const webPort =
    values['web-port'] !== undefined ? parsePort(values['web-port'], 5173) : undefined;
  const allowedOriginsPorts = webPort !== undefined && webPort !== port ? [port, webPort] : [port];
  const webRoot = resolveWebAssetsRoot();
  if (!webRoot && (values.editor || isPackagedRuntime())) {
    throw new Error(
      'Editor assets are missing. Build Kator with "pnpm build" before starting the local runtime.',
    );
  }
  assertRuntimeReady();
  const stateDir = resolveStateDir();
  setMediaCacheProfile(readPreviewStorage(stateDir));
  let providers = launcherProviderOptions();
  let providerCatalog: Awaited<ReturnType<typeof loadProviderCatalog>> = [];
  let catalogGeneration = 0;

  const library = defaultProjectLibrary(stateDir);
  void library.refreshDrives();

  let manager: ProjectManager | undefined;
  // Without a project the connection file lives beside the project state, readable only by
  // this user; a project opened later from the editor is written to the same file.
  let runtimeDir = stateDir;
  let projectId = '';
  let lock: ProjectLock | undefined;
  let askedFor: OpenedProject | undefined;
  const asked = desktopControl ? process.env[OPEN_PROJECT_ENV] : undefined;
  if (!projectDir && asked && isExistingProject(asked)) {
    try {
      askedFor = openExistingProject({ projectDir: asked, stateDir, lockWaitMs: LOCK_WAIT_MS });
      projectDir = asked;
    } catch {
      // The app must still start; it then shows its home screen.
      status('The project asked for could not be opened.\n');
    }
  }
  if (!projectDir) {
    fs.mkdirSync(stateDir, { recursive: true });
  } else if (isExistingProject(projectDir)) {
    if (values.media) {
      throw new Error(
        'This folder already holds a project. Open it without --media and use Import in the editor.',
      );
    }
    const opened =
      askedFor ?? openExistingProject({ projectDir, stateDir, lockWaitMs: LOCK_WAIT_MS });
    ({ manager, runtimeDir, lock } = opened);
    projectId = opened.metadata.projectId;
    const { available, missing, changed } = opened.originals;
    status(
      `Opened "${opened.metadata.name}" at ${opened.metadata.activeRevision}: ${String(available)} original(s) verified`,
    );
    if (missing > 0) status(`, ${String(missing)} missing`);
    if (changed > 0) status(`, ${String(changed)} changed since import`);
    status('.\n');
    if (missing > 0 || changed > 0) {
      status(
        'Missing or changed media stays in the project and shows as unavailable in the editor.\n',
      );
    }
    if (opened.unreconciled > 0) {
      status(
        `${String(opened.unreconciled)} interrupted operation(s) need reconciling before new edits are accepted.\n`,
      );
    }
  } else {
    if (!values.media) {
      throw new Error(
        'No project in this folder. Start kator without a folder to create one in the editor, or pass --media <folder>.',
      );
    }
    const created = createProjectFromMedia({
      projectDir,
      mediaDir: path.resolve(values.media),
      stateDir,
    });
    ({ manager, runtimeDir, lock } = created);
    projectId = created.metadata.projectId;
    status(
      `Created "${created.metadata.name}" with ${String(created.metadata.assets.length)} linked original(s).\n`,
    );
    if (created.skipped > 0) {
      status(
        `Skipped ${String(created.skipped)} file(s) that ffprobe could not read; no metadata was invented for them.\n`,
      );
    }
  }

  if (manager && projectDir) library.remember(projectDir, manager.readState().metadata.name);

  const diagnostics = new DiagnosticsStore({
    diagnosticsDir: path.join(stateDir, 'diagnostics'),
  });
  const createSessionManager = (target: ProjectManager) =>
    new SessionManager(target, {
      ...providers,
      providerCatalog,
      diagnostics,
      // Local signed-in runs stage edits directly: the proposal review card is the approval step.
      // The controlled Docker gateway keeps its explicit per-tool permission prompt.
      ...(providers.policy.localProfiles ? { autoApprovePermissions: true } : {}),
    });
  const token = createLoopbackCapabilityToken();
  const commandKey = createLoopbackCapabilityToken();
  const mcpKey = createLoopbackCapabilityToken();
  let connectionFile = '';
  let serverUrl = '';
  const nativeGrantSecret = desktopControl ? randomBytes(32).toString('base64url') : undefined;
  const serverConfig = {
    ...createDefaultServerConfig(
      port,
      token,
      allowedOriginsPorts,
      webRoot ?? undefined,
      Boolean(webRoot) && !desktopControl && !values['no-connection-bootstrap'],
    ),
    ...(nativeGrantSecret ? { nativeGrantSecret } : {}),
    commandKey,
    mcpKey,
  };
  const localModels = new LocalModelManager({
    modelsDir: path.join(stateDir, 'models'),
    onDiagnostic: (event) => {
      diagnostics.record(event);
    },
  });
  const localTasks = new LocalTaskSupervisor({
    taskDir: path.join(stateDir, 'local-tasks'),
    kramaRoot: localModels.directoryFor('krama-km'),
    onDiagnostic: (event) => {
      diagnostics.record(event);
    },
    ...(process.platform === 'win32' && process.arch === 'x64'
      ? {
          installedCudaVoice: () => localModels.installedFile(CUDA_VOICE_ID, CUDA_VOICE_BINARY),
        }
      : {}),
  });
  const readComputer = rememberHardware(async () =>
    readHardware({ storageDir: localModels.modelsDir, localAi: await localTasks.hardware() }),
  );
  const telemetry = new TelemetryClient({
    diagnosticsDir: path.join(stateDir, 'diagnostics'),
    diagnostics,
    channel: () => readTelemetryChannel(stateDir),
    readHardware: async () => ({
      computer: await readComputer(),
      cudaInstalled:
        process.platform === 'win32' &&
        process.arch === 'x64' &&
        Boolean(localModels.installedFile(CUDA_VOICE_ID, CUDA_VOICE_BINARY)),
    }),
  });
  const providerAccounts = new ProviderAccountManager({
    executables: installedLocalProviders,
    canInstall: canUseLocalProviders,
    hasModels: (kind) => providerCatalog.some((entry) => entry.provider === kind),
    isAvailable: (kind) => providers.adapters.some((adapter) => adapter.kind === kind),
    onChanged: async () => {
      const generation = ++catalogGeneration;
      providers = launcherProviderOptions();
      const loaded = await loadProviderCatalog(providers.policy);
      if (generation !== catalogGeneration) return;
      providerCatalog = loaded;
      for (const { sessionManager } of handle.runtimes())
        sessionManager.setProviders({ ...providers, providerCatalog });
    },
  });
  const handle = await startLocalServer(
    serverConfig,
    manager
      ? { projectManager: manager, sessionManager: createSessionManager(manager) }
      : undefined,
    {
      library,
      providers: () => ({
        availableProviders: providers.adapters.map((a) => a.kind),
        providerCatalog,
      }),
      localModels,
      diagnostics,
      telemetry,
      localTasks,
      createSessionManager,
      providerAccounts,
      onProjectOpened: (opened) => {
        opened.lock?.publish({
          serverUrl,
          projectId: opened.metadata.projectId,
          commandKey,
          mcpKey,
        });
        if (desktopControl) return;
        connectionFile = writeConnectionFile(runtimeDir, {
          serverUrl,
          projectId: opened.metadata.projectId,
          token,
        });
      },
    },
  );
  serverUrl = handle.url;
  lock?.publish({ serverUrl, projectId, commandKey, mcpKey });
  if (desktopControl) {
    process.stdout.write(
      `KATOR_DESKTOP_READY ${JSON.stringify({
        serverUrl,
        projectId,
        token,
        nativeGrantSecret,
      })}\n`,
    );
  } else {
    connectionFile = writeConnectionFile(runtimeDir, { serverUrl, projectId, token });
    process.stdout.write(
      [
        `Kator server listening on ${handle.url}`,
        webRoot
          ? `Open the editor at ${handle.url}`
          : 'Editor assets are not built. Run "pnpm build" to serve the editor.',
        `Connection file: ${connectionFile}`,
        '',
      ].join('\n'),
    );
  }

  let shuttingDown = false;
  // Probe local provider CLIs in the background so the desktop window opens immediately.
  const initialCatalogGeneration = ++catalogGeneration;
  void loadProviderCatalog(providers.policy)
    .then((loaded) => {
      if (shuttingDown || initialCatalogGeneration !== catalogGeneration) return;
      providerCatalog = loaded;
      for (const { sessionManager } of handle.runtimes())
        sessionManager.setProviders({ ...providers, providerCatalog });
    })
    .catch(() => {
      // Keep the empty catalog if background probing fails.
    });
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const open = handle.currentRuntime();
    providerAccounts.dispose();
    if (connectionFile) {
      try {
        fs.rmSync(connectionFile, { force: true });
      } catch {
        // The file is recreated on the next start.
      }
    }
    void handle
      .close()
      .finally(() => open?.sessionManager.cancelActiveSessions())
      .then(
        () => {
          open?.projectManager.close();
          process.exit(0);
        },
        () => {
          open?.projectManager.close();
          process.exit(1);
        },
      );
  };
  // A stray background failure must not take the editor down. Only its type is logged.
  process.on('unhandledRejection', (reason) => {
    const { name, code } = (reason ?? {}) as { name?: unknown; code?: unknown };
    const label = [name, code].filter((part) => /^\w{1,64}$/.test(String(part ?? ''))).join(' ');
    process.stderr.write(`kator: unhandled background failure (${label || 'unknown'})\n`);
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  if (desktopControl) {
    process.stdin.setEncoding('utf8');
    let controlBuffer = '';
    process.stdin.on('data', (chunk: string) => {
      controlBuffer += chunk;
      let newline = controlBuffer.indexOf('\n');
      while (newline >= 0) {
        const command = controlBuffer.slice(0, newline).trim();
        controlBuffer = controlBuffer.slice(newline + 1);
        if (command === 'shutdown') shutdown();
        newline = controlBuffer.indexOf('\n');
      }
    });
    process.stdin.on('end', shutdown);
    process.stdin.on('error', shutdown);
    process.stdin.resume();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`kator: ${err instanceof Error ? err.message : String(err)}\n`);
  const usage = String((err as { code?: unknown } | null)?.code).startsWith('ERR_PARSE_ARGS');
  process.exit(usage ? 2 : 1);
});
