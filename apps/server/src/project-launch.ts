import { toStageSide } from '@kator/core';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProjectMetadata } from '@kator/contracts';
import { ProjectManager } from './project/project-manager.js';
import { ProjectLock } from './project-lock.js';
import {
  buildInitialProject,
  checkOriginals,
  scanMediaFolder,
  type OriginalsReport,
} from './media-import.js';
import { MADE_MEDIA_DIR } from './project/locate-media.js';

/** A problem with the folders given to the start command, explained in plain terms. */
export class ProjectLaunchError extends Error {
  override readonly name = 'ProjectLaunchError';
}

/**
 * Machine-local state (runtime database, recovery journals, the connection file) lives outside
 * the project folder, so the folder stays portable and never carries machine-specific secrets.
 */
export function resolveStateDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): string {
  const override = env['KATOR_STATE_DIR']?.trim();
  if (override) return path.resolve(override);
  if (platform === 'win32') {
    return path.join(env['LOCALAPPDATA']?.trim() || path.join(home, 'AppData', 'Local'), 'Kator');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Kator');
  }
  return path.join(env['XDG_STATE_HOME']?.trim() || path.join(home, '.local', 'state'), 'kator');
}

/**
 * Runtime state is keyed by project identity and folder location together, so a copied project
 * folder never shares recovery state with the folder it was copied from.
 */
export function runtimeDirFor(stateDir: string, projectId: string, projectDir: string): string {
  const location = crypto
    .createHash('sha256')
    .update(fs.realpathSync(projectDir))
    .digest('hex')
    .slice(0, 12);
  return path.join(stateDir, 'projects', `${projectId}-${location}`);
}

export function isExistingProject(projectDir: string): boolean {
  return fs.existsSync(path.join(projectDir, 'project.json'));
}

/** A new project goes into a folder that does not exist yet or is empty; nothing is overwritten. */
export function assertNewProjectTarget(projectDir: string): void {
  if (!fs.existsSync(projectDir)) return;
  if (!fs.statSync(projectDir).isDirectory()) {
    throw new ProjectLaunchError('The project path is not a folder');
  }
  if (fs.readdirSync(projectDir).length > 0) {
    throw new ProjectLaunchError(
      'The project folder is not empty and has no project.json. Choose an empty or new folder.',
    );
  }
}

function projectNameFor(projectDir: string): string {
  const base = path.basename(path.resolve(projectDir)).replace(/\.kator$/i, '');
  return base || 'Untitled project';
}

/** Takes the project's lock, opens it, and gives the lock up when the project is closed. */
export function openLocked<T extends { readonly manager: ProjectManager }>(
  input: { readonly stateDir: string; readonly projectDir: string; readonly lockWaitMs?: number },
  open: () => T,
): T & { readonly lock: ProjectLock } {
  const lock = ProjectLock.acquire(input.stateDir, input.projectDir, input.lockWaitMs);
  try {
    const opened = open();
    opened.manager.onClosed(() => lock.release());
    return { ...opened, lock };
  } catch (err) {
    lock.release();
    throw err;
  }
}

export interface CreatedProject {
  readonly manager: ProjectManager;
  readonly lock: ProjectLock;
  readonly metadata: ProjectMetadata;
  readonly runtimeDir: string;
  readonly skipped: number;
}

interface CreationOptions {
  readonly projectDir: string;
  readonly stateDir: string;
  readonly name?: string;
  readonly stage?: { width: number; height: number };
}
export function createEmptyProject(input: CreationOptions): CreatedProject {
  return initializeProject(input, { assets: [], skipped: 0 });
}

/** Links originals from the top level of the media folder. */
export function createProjectFromMedia(
  input: CreationOptions & { readonly mediaDir: string },
): CreatedProject {
  assertNewProjectTarget(input.projectDir);
  if (!fs.existsSync(input.mediaDir) || !fs.statSync(input.mediaDir).isDirectory()) {
    throw new ProjectLaunchError('The media folder does not exist');
  }
  const scan = scanMediaFolder(input.mediaDir, path.join(input.projectDir, MADE_MEDIA_DIR));
  if (!scan.assets.some((asset) => asset.kind !== 'audio')) {
    throw new ProjectLaunchError(
      scan.skipped > 0
        ? `No readable video or image files were found; ${String(scan.skipped)} file(s) could not be read`
        : 'No supported video or image files were found in the media folder',
    );
  }

  return initializeProject(input, scan);
}
function initializeProject(
  input: CreationOptions,
  scan: Pick<ReturnType<typeof scanMediaFolder>, 'assets' | 'skipped'>,
): CreatedProject {
  assertNewProjectTarget(input.projectDir);
  if (
    input.stage &&
    [input.stage.width, input.stage.height].some(
      (n) => !Number.isInteger(n) || toStageSide(n) !== n,
    )
  )
    throw new ProjectLaunchError('Stage dimensions must be even integers from 16 to 7680');
  const name = input.name?.trim() ?? projectNameFor(input.projectDir);
  if (input.name !== undefined && (!name || [...name].length > 80))
    throw new ProjectLaunchError('A project name needs 1 to 80 characters');
  const projectId = `proj-${crypto.randomBytes(6).toString('hex')}`;
  const { metadata, filmHtml } = buildInitialProject({
    projectId,
    name,
    ...(input.stage ? { stage: input.stage } : {}),
    assets: scan.assets,
  });
  fs.mkdirSync(input.projectDir, { recursive: true });
  const runtimeDir = runtimeDirFor(input.stateDir, projectId, input.projectDir);
  const { manager, lock } = openLocked(input, () => {
    assertNewProjectTarget(input.projectDir);
    return {
      manager: ProjectManager.initialize({
        projectDir: input.projectDir,
        runtimeDir,
        metadata,
        initialFilmHtml: filmHtml,
      }),
    };
  });
  return { manager, lock, metadata, runtimeDir, skipped: scan.skipped };
}

export interface OpenedProject {
  readonly manager: ProjectManager;
  readonly lock: ProjectLock;
  readonly metadata: ProjectMetadata;
  readonly runtimeDir: string;
  readonly originals: OriginalsReport;
  readonly unreconciled: number;
}

/** Opens a project folder without reading its originals, which takes long for large media. */
export function openProjectFolder(input: {
  readonly projectDir: string;
  readonly stateDir: string;
  /** How long to wait for another process that is just closing the project. */
  readonly lockWaitMs?: number;
}): Omit<OpenedProject, 'originals'> {
  const projectJson = JSON.parse(
    fs.readFileSync(path.join(input.projectDir, 'project.json'), 'utf8'),
  ) as { projectId?: unknown };
  if (
    typeof projectJson.projectId !== 'string' ||
    !/^[A-Za-z0-9._-]{1,128}$/.test(projectJson.projectId)
  ) {
    throw new ProjectLaunchError('project.json has no valid projectId');
  }
  const runtimeDir = runtimeDirFor(input.stateDir, projectJson.projectId, input.projectDir);
  fs.mkdirSync(runtimeDir, { recursive: true });
  const opened = openLocked(input, () => ProjectManager.open(input.projectDir, runtimeDir));
  return {
    manager: opened.manager,
    lock: opened.lock,
    metadata: opened.metadata,
    runtimeDir,
    unreconciled: opened.unreconciledJournals.length,
  };
}

/** Reopens a project folder. Missing or changed originals are reported, never replaced. */
export function openExistingProject(input: Parameters<typeof openProjectFolder>[0]): OpenedProject {
  const opened = openProjectFolder(input);
  return { ...opened, originals: checkOriginals(opened.metadata.assets) };
}

export interface ConnectionInfo {
  readonly serverUrl: string;
  readonly projectId: string;
  readonly token: string;
}

/**
 * Hands the editor its server connection through a file only this user can read, so the
 * capability token is never printed to the terminal or passed on a command line.
 */
export function writeConnectionFile(runtimeDir: string, info: ConnectionInfo): string {
  const target = path.join(runtimeDir, 'connection.json');
  const temp = `${target}.${String(process.pid)}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(info)}\n`, { mode: 0o600 });
  fs.renameSync(temp, target);
  return target;
}
