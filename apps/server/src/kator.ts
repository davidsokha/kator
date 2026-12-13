import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { launcherProviderOptions } from './agent/launcher-providers.js';
import { SessionManager } from './agent/session-manager.js';
import {
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
} from './index.js';
import { ProjectLibrary } from './project-library.js';
import type { ProjectManager } from './project/project-manager.js';
import {
  createProjectFromMedia,
  isExistingProject,
  openExistingProject,
  resolveStateDir,
  writeConnectionFile,
} from './project-launch.js';

const WEB_ROOT = fileURLToPath(new URL('../../web', import.meta.url));
const VITE_BIN = path.join(WEB_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');

const USAGE = `Usage:
  kator                                           Start, then create or open a project in the editor
  kator <project-folder> --media <media-folder>   Create a project from the media in a folder
  kator <project-folder>                          Open an existing project

Options:
  --media <folder>     Media to import into a new project. Files are linked, never copied or changed.
  --editor             Also start the editor page, so one terminal is enough
  --port <number>      Server port (default 4173)
  --web-port <number>  Port the editor page is served from (default 5173)
`;

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${value}`);
  }
  return port;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      media: { type: 'string' },
      port: { type: 'string' },
      'web-port': { type: 'string' },
      editor: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || positionals.length > 1) {
    process.stdout.write(USAGE);
    process.exit(values.help ? 0 : 2);
  }
  const projectDir = positionals[0] ? path.resolve(positionals[0]) : null;
  if (!projectDir && values.media) throw new Error('--media needs a project folder to create.');
  const port = parsePort(values.port, 4173);
  const webPort = parsePort(values['web-port'], 5173);
  const stateDir = resolveStateDir();
  const providers = launcherProviderOptions();

  const library = new ProjectLibrary({ stateDir });

  let manager: ProjectManager | undefined;
  // Without a project the connection file lives beside the project state, readable only by
  // this user; a project opened later from the editor is written to the same file.
  let runtimeDir = stateDir;
  let projectId = '';
  if (!projectDir) {
    fs.mkdirSync(stateDir, { recursive: true });
  } else if (isExistingProject(projectDir)) {
    if (values.media) {
      throw new Error(
        'This folder already holds a project. Open it without --media and use Import in the editor.',
      );
    }
    const opened = openExistingProject({ projectDir, stateDir });
    ({ manager, runtimeDir } = opened);
    projectId = opened.metadata.projectId;
    const { available, missing, changed } = opened.originals;
    process.stdout.write(
      `Opened "${opened.metadata.name}" at ${opened.metadata.activeRevision}: ${String(available)} original(s) verified`,
    );
    if (missing > 0) process.stdout.write(`, ${String(missing)} missing`);
    if (changed > 0) process.stdout.write(`, ${String(changed)} changed since import`);
    process.stdout.write('.\n');
    if (missing > 0 || changed > 0) {
      process.stdout.write(
        'Missing or changed media stays in the project and shows as unavailable in the editor.\n',
      );
    }
    if (opened.unreconciled > 0) {
      process.stdout.write(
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
    ({ manager, runtimeDir } = created);
    projectId = created.metadata.projectId;
    process.stdout.write(
      `Created "${created.metadata.name}" with ${String(created.metadata.assets.length)} linked original(s).\n`,
    );
    if (created.skipped > 0) {
      process.stdout.write(
        `Skipped ${String(created.skipped)} file(s) that ffprobe could not read; no metadata was invented for them.\n`,
      );
    }
  }

  if (manager && projectDir) library.remember(projectDir, manager.readState().metadata.name);

  const createSessionManager = (target: ProjectManager) => new SessionManager(target, providers);
  const token = createLoopbackCapabilityToken();
  let connectionFile = '';
  let serverUrl = '';
  const handle = await startLocalServer(
    createDefaultServerConfig(port, token, [port, webPort]),
    manager
      ? { projectManager: manager, sessionManager: createSessionManager(manager) }
      : undefined,
    {
      library,
      createSessionManager,
      onProjectOpened: (opened) => {
        connectionFile = writeConnectionFile(runtimeDir, {
          serverUrl,
          projectId: opened.metadata.projectId,
          token,
        });
      },
    },
  );
  serverUrl = handle.url;
  connectionFile = writeConnectionFile(runtimeDir, { serverUrl, projectId, token });

  process.stdout.write(
    [
      `Kator server listening on ${handle.url}`,
      '',
      ...(values.editor
        ? [`Open the editor at http://127.0.0.1:${String(webPort)}`]
        : [
            'Start the editor in another terminal:',
            `  KATOR_CONNECTION_FILE='${connectionFile}' pnpm --filter @kator/web dev --port ${String(webPort)} --strictPort`,
          ]),
      '',
    ].join('\n'),
  );

  const editor = values.editor
    ? // Vite itself, not `pnpm dev`: pnpm does not pass a stop signal on, which would leave the
      // page running and its port taken after Kator has stopped.
      spawn(process.execPath, [VITE_BIN, '--port', String(webPort), '--strictPort'], {
        cwd: WEB_ROOT,
        env: { ...process.env, KATOR_CONNECTION_FILE: connectionFile },
        stdio: ['ignore', 'ignore', 'inherit'],
      })
    : undefined;
  editor?.on('error', () => process.stderr.write('kator: the editor page could not start\n'));

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    editor?.kill('SIGTERM');
    const open = handle.currentRuntime();
    try {
      fs.rmSync(connectionFile, { force: true });
    } catch {
      // The file is recreated on the next start.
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
  editor?.on('exit', () => {
    if (shuttingDown) return;
    process.stderr.write('kator: the editor page stopped, so Kator is closing.\n');
    shutdown();
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  process.stderr.write(`kator: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
