import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { launcherProviderOptions } from './agent/launcher-providers.js';
import { SessionManager } from './agent/session-manager.js';
import {
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
} from './index.js';
import {
  createProjectFromMedia,
  isExistingProject,
  openExistingProject,
  resolveStateDir,
  writeConnectionFile,
} from './project-launch.js';

const USAGE = `Usage:
  kator <project-folder> --media <media-folder>   Create a project from the media in a folder
  kator <project-folder>                          Open an existing project

Options:
  --media <folder>     Media to import into a new project. Files are linked, never copied or changed.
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
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || positionals.length !== 1) {
    process.stdout.write(USAGE);
    process.exit(values.help ? 0 : 2);
  }
  const projectDir = path.resolve(positionals[0] ?? '');
  const port = parsePort(values.port, 4173);
  const webPort = parsePort(values['web-port'], 5173);
  const stateDir = resolveStateDir();
  const providers = launcherProviderOptions();

  let manager;
  let runtimeDir: string;
  let projectId: string;
  if (isExistingProject(projectDir)) {
    if (values.media) {
      throw new Error(
        'This folder already holds a project. Importing into an existing project is not supported yet; open it without --media.',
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
        'No project in this folder. To create one, pass the media to import with --media <folder>.',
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

  const sessionManager = new SessionManager(manager, providers);
  const token = createLoopbackCapabilityToken();
  const handle = await startLocalServer(createDefaultServerConfig(port, token, [port, webPort]), {
    projectManager: manager,
    sessionManager,
  });
  const connectionFile = writeConnectionFile(runtimeDir, {
    serverUrl: handle.url,
    projectId,
    token,
  });

  process.stdout.write(
    [
      `Kator server listening on ${handle.url}`,
      '',
      'Start the editor in another terminal:',
      `  KATOR_CONNECTION_FILE='${connectionFile}' pnpm --filter @kator/web dev --port ${String(webPort)} --strictPort`,
      '',
    ].join('\n'),
  );

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      fs.rmSync(connectionFile, { force: true });
    } catch {
      // The file is recreated on the next start.
    }
    void handle
      .close()
      .finally(() => sessionManager.cancelActiveSessions())
      .then(
        () => {
          manager.close();
          process.exit(0);
        },
        () => {
          manager.close();
          process.exit(1);
        },
      );
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  process.stderr.write(`kator: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
