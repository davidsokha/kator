import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SUPPORTED_MEDIA, subtitleFormatForExtension, toStageSide } from '@kator/core';
import type { ProjectMetadata } from '@kator/contracts';
import type { MediaKind } from './media-import.js';
import {
  isExistingProject,
  openExistingProject,
  openLocked,
  openProjectFolder,
  resolveStateDir,
  runtimeDirFor,
} from './project-launch.js';
import {
  ProjectManager,
  ServerOperationError,
  type AppliedMutationResult,
} from './project/project-manager.js';
import { MADE_MEDIA_DIR } from './project/locate-media.js';
import { ProjectLock } from './project-lock.js';
import { recordUploadUse } from './upload-usage.js';

/**
 * Creating, finding and opening projects from the editor, and browsing for media to import.
 *
 * Only the person at the editor reaches this, through the authenticated loopback API; it is not
 * a tool agents or generated content can call. Browsing is limited to the folders below, shows
 * only folders and supported media, and never reads or changes file contents.
 */

const MAX_RECENT = 20;
const MAX_LISTED_ENTRIES = 2000;
/** Retries, because Windows briefly refuses files that another program is still reading. */
const REMOVE = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;

/** False for a link, whose target is not part of the project. */
function isRealFolder(dir: string): boolean {
  return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function removeIfEmpty(dir: string): void {
  if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
}

function existingRealPaths(candidates: readonly string[]): string[] {
  const out = new Set<string>();
  for (const candidate of candidates) {
    try {
      const real = fs.realpathSync(candidate);
      if (fs.statSync(real).isDirectory()) out.add(real);
    } catch {
      // Not present on this machine.
    }
  }
  return [...out];
}

/** Folders a person can browse: their home folder and mounted drives. */
export function browseRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = env['KATOR_MEDIA_ROOTS']?.trim();
  if (configured) return existingRealPaths(configured.split(path.delimiter));
  const user = os.userInfo().username;
  return existingRealPaths([
    os.homedir(),
    `/media/${user}`,
    `/run/media/${user}`,
    '/mnt',
    '/Volumes',
  ]);
}

const DRIVE_CHECK_MS = 1500;

/**
 * Windows drives other than the system drive, which is reached through the home folder: the same
 * reach as the mounted drives listed above. A disconnected network drive can take many seconds to
 * answer, so each drive is checked on its own and left out when it is slow.
 */
export async function windowsDrives(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFolder: (drive: string) => Promise<boolean> = async (drive) =>
    (await fs.promises.stat(drive)).isDirectory(),
  limitMs = DRIVE_CHECK_MS,
): Promise<string[]> {
  if (platform !== 'win32' || env['KATOR_MEDIA_ROOTS']?.trim()) return [];
  const system = (env['SystemDrive']?.trim() || 'C:').toUpperCase();
  const drives = [...'DEFGHIJKLMNOPQRSTUVWXYZABC']
    .map((letter) => `${letter}:`)
    .filter((drive) => drive !== system)
    .map((drive) => `${drive}\\`);
  const present = await Promise.all(
    drives.map((drive) => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), limitMs);
      });
      return Promise.race([isFolder(drive).catch(() => false), late]).finally(() =>
        clearTimeout(timer),
      );
    }),
  );
  return drives.filter((_, index) => present[index]);
}

/** Folders Windows keeps at the top of every drive; they never hold a person's media. */
const SYSTEM_FOLDERS = new Set(['$recycle.bin', 'system volume information']);

function within(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Resolves links and refuses anything outside the browsable folders or inside hidden ones. */
export function resolveBrowsable(target: string, roots: readonly string[]): string {
  if (!path.isAbsolute(target) || target.includes('\0')) {
    throw new ServerOperationError('PERMISSION_DENIED', 'Choose a file from the list', 403);
  }
  let real: string;
  try {
    real = fs.realpathSync(target);
  } catch {
    throw new ServerOperationError('MISSING_ASSET', 'That file or folder no longer exists', 404);
  }
  const root = roots.find((candidate) => within(candidate, real));
  if (
    !root ||
    path
      .relative(root, real)
      .split(path.sep)
      .some((part) => part.startsWith('.'))
  ) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Kator can only browse your home folder and mounted drives',
      403,
    );
  }
  return real;
}

/** A file whose path the person typed in a `kator` command. Links are resolved; any folder works. */
export function resolveTypedFile(target: string): string {
  if (!path.isAbsolute(target) || target.includes('\0')) {
    throw new ServerOperationError('PERMISSION_DENIED', 'The file needs a full path', 403);
  }
  try {
    return fs.realpathSync(target);
  } catch {
    throw new ServerOperationError('MISSING_ASSET', `There is no file at ${target}`, 404);
  }
}

export interface FolderEntry {
  readonly name: string;
  readonly path: string;
  readonly type: 'folder' | 'project' | 'media';
  readonly kind?: MediaKind | 'subtitle';
  readonly sizeBytes?: number;
}

export interface FolderListing {
  readonly path: string;
  readonly name: string;
  /** Null at the top of a browsable folder. */
  readonly parent: string | null;
  readonly entries: readonly FolderEntry[];
  readonly truncated: boolean;
  readonly roots: readonly { readonly name: string; readonly path: string }[];
}

/**
 * Lists a folder the server allows browsing. `files` picks which files appear next to the
 * folders: supported media (the default) or subtitle files (`.srt`, `.vtt`, `.ass`, `.ssa`),
 * so choosing a subtitle file uses the same authorized browser as import.
 */
export function listFolder(
  requested: string | null,
  roots: readonly string[] = browseRoots(),
  files: 'media' | 'subtitle' = 'media',
): FolderListing {
  if (!roots.length) {
    throw new ServerOperationError('MISSING_ASSET', 'No folder is available to browse', 404);
  }
  const dir = resolveBrowsable(requested ?? roots[0]!, roots);
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    throw new ServerOperationError('PERMISSION_DENIED', 'That folder cannot be opened', 403);
  }
  const entries: FolderEntry[] = [];
  for (const dirent of dirents) {
    if (dirent.name.startsWith('.') || SYSTEM_FOLDERS.has(dirent.name.toLowerCase())) continue;
    const full = path.join(dir, dirent.name);
    if (dirent.isDirectory()) {
      entries.push({
        name: dirent.name,
        path: full,
        type: isExistingProject(full) ? 'project' : 'folder',
      });
      continue;
    }
    const extension = path.extname(dirent.name).toLowerCase();
    const isSubtitle = files === 'subtitle' && subtitleFormatForExtension(extension) !== null;
    if (!dirent.isFile()) continue;
    if (files === 'subtitle' ? !isSubtitle : !Object.hasOwn(SUPPORTED_MEDIA, extension)) continue;
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(full).size;
    } catch {
      continue;
    }
    entries.push({
      name: dirent.name,
      path: full,
      type: 'media',
      kind: isSubtitle
        ? 'subtitle'
        : SUPPORTED_MEDIA[extension as keyof typeof SUPPORTED_MEDIA].kind,
      sizeBytes,
    });
  }
  const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  entries.sort(
    (a, b) =>
      Number(a.type === 'media') - Number(b.type === 'media') || byName.compare(a.name, b.name),
  );
  const atRoot = roots.includes(dir);
  return {
    path: dir,
    name: path.basename(dir) || dir,
    parent: atRoot ? null : path.dirname(dir),
    entries: entries.slice(0, MAX_LISTED_ENTRIES),
    truncated: entries.length > MAX_LISTED_ENTRIES,
    roots: roots.map((root) => ({ name: path.basename(root) || root, path: root })),
  };
}

export interface RecentProject {
  readonly name: string;
  readonly path: string;
  readonly openedAt: string;
  /** False when the folder has been moved or deleted; the entry is kept, not removed. */
  readonly available: boolean;
}

/** One line of 1 to 80 characters. */
function projectName(input: string): string {
  const name = input.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (!name || [...name].length > 80) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'A project name needs 1 to 80 characters',
      400,
    );
  }
  return name;
}

export interface OpenedLibraryProject {
  readonly manager: ProjectManager;
  readonly lock: ProjectLock;
  readonly metadata: ProjectMetadata;
  readonly runtimeDir: string;
}

/** The projects folder, with finished videos beside the projects, where a person can find them. */
export function defaultProjectLibrary(stateDir: string): ProjectLibrary {
  const projectsDir = path.resolve(
    process.env['KATOR_PROJECTS_DIR']?.trim() || path.join(os.homedir(), 'Kator Projects'),
  );
  return new ProjectLibrary({
    stateDir,
    projectsDir,
    exportsDir: path.join(projectsDir, 'Exports'),
  });
}

export class ProjectLibrary {
  readonly #stateDir: string;
  readonly #projectsDir: string;
  readonly #roots: string[];
  readonly #exportsDir: string | undefined;
  readonly #findDrives: () => Promise<readonly string[]>;
  #drives: readonly string[] = [];

  constructor(
    options: {
      readonly stateDir?: string;
      readonly projectsDir?: string;
      readonly roots?: readonly string[];
      /** Where exports go unless the person picks a folder; each project's own state if absent. */
      readonly exportsDir?: string;
      readonly findDrives?: () => Promise<readonly string[]>;
    } = {},
  ) {
    this.#stateDir = options.stateDir ?? resolveStateDir();
    this.#projectsDir =
      options.projectsDir ??
      path.resolve(
        process.env['KATOR_PROJECTS_DIR']?.trim() || path.join(os.homedir(), 'Kator Projects'),
      );
    this.#roots = [...(options.roots ?? browseRoots())];
    this.#exportsDir = options.exportsDir;
    this.#findDrives =
      options.findDrives ?? (options.roots ? () => Promise.resolve([]) : () => windowsDrives());
  }

  get exportsDir(): string | undefined {
    return this.#exportsDir;
  }

  /** Finds drives again, so one plugged in while Kator runs can be browsed. */
  async refreshDrives(): Promise<void> {
    this.#drives = await this.#findDrives();
  }

  get projectsDir(): string {
    return this.#projectsDir;
  }

  /** Frames shown for recent projects. Disposable; see media-frames.ts. */
  get coversDir(): string {
    return path.join(this.#stateDir, 'derived', 'project-covers');
  }

  /** Whether a path is in the recent list, so reading that project was already allowed. */
  isRecent(projectDir: string): boolean {
    return this.#readRecent().projects.some((entry) => entry.path === projectDir);
  }

  get roots(): readonly string[] {
    return [...this.#roots, ...this.#drives.filter((drive) => !this.#roots.includes(drive))];
  }

  /**
   * Adds explicitly user-selected native dialog/drop paths to this process's browse grants.
   * The native shell calls the authenticated, secret-protected grant route after the OS dialog;
   * agent tools cannot request this route. Exact files are granted as exact roots.
   */
  grantPaths(paths: readonly string[]): string[] {
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 200) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'Choose between 1 and 200 native paths',
        403,
      );
    }
    const added: string[] = [];
    for (const item of paths) {
      if (typeof item !== 'string' || !path.isAbsolute(item) || item.includes('\0')) {
        throw new ServerOperationError('PERMISSION_DENIED', 'Native paths must be absolute', 403);
      }
      let real: string;
      try {
        real = fs.realpathSync(item);
      } catch {
        throw new ServerOperationError(
          'MISSING_ASSET',
          'That file or folder no longer exists',
          404,
        );
      }
      const stat = fs.statSync(real);
      if (!stat.isFile() && !stat.isDirectory()) {
        throw new ServerOperationError('PERMISSION_DENIED', 'Unsupported native path', 403);
      }
      if (!this.#roots.includes(real)) {
        this.#roots.push(real);
        added.push(real);
      }
    }
    return added;
  }

  get #recentFile(): string {
    return path.join(this.#stateDir, 'recent-projects.json');
  }

  /**
   * damaged: some or all of the file is not a list of projects; unreadable: it could not be opened
   * now, so nothing may replace it.
   */
  #readRecent(): {
    readonly state: 'ok' | 'damaged' | 'unreadable';
    readonly projects: Omit<RecentProject, 'available'>[];
  } {
    let raw: string;
    try {
      raw = fs.readFileSync(this.#recentFile, 'utf8');
    } catch (err) {
      const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
      return { state: missing ? 'ok' : 'unreadable', projects: [] };
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return { state: 'damaged', projects: [] };
      const projects = parsed.filter(
        (entry): entry is Omit<RecentProject, 'available'> =>
          Boolean(entry) &&
          typeof (entry as RecentProject).name === 'string' &&
          typeof (entry as RecentProject).path === 'string' &&
          typeof (entry as RecentProject).openedAt === 'string',
      );
      return { state: projects.length === parsed.length ? 'ok' : 'damaged', projects };
    } catch {
      return { state: 'damaged', projects: [] };
    }
  }

  /** Whether projects are missing from the list because Kator could not read it. */
  recentDamaged(): boolean {
    return this.#readRecent().state !== 'ok';
  }

  recent(): RecentProject[] {
    return this.#readRecent().projects.map(({ name, path: projectPath, openedAt }) => ({
      name,
      path: projectPath,
      openedAt,
      available: isExistingProject(projectPath),
    }));
  }

  /** Copies a damaged list aside, so its projects can still be found. False when it could not. */
  #keepDamagedList(): boolean {
    const name = `recent-projects.damaged-${String(Date.now())}-${crypto.randomBytes(4).toString('hex')}.json`;
    try {
      fs.copyFileSync(
        this.#recentFile,
        path.join(this.#stateDir, name),
        fs.constants.COPYFILE_EXCL,
      );
      return true;
    } catch {
      return false;
    }
  }

  /** Remembers an opened project. A pointer only: the project folder stays the record. */
  remember(projectDir: string, name: string): void {
    const real = fs.realpathSync(projectDir);
    this.#updateRecent((projects) =>
      [
        { name, path: real, openedAt: new Date().toISOString() },
        ...projects.filter((entry) => entry.path !== real),
      ].slice(0, MAX_RECENT),
    );
    this.#recordUploads({ path: real, name });
  }

  /** False when the list could not be read or kept, so it was left as it is. */
  #updateRecent(
    change: (
      projects: readonly Omit<RecentProject, 'available'>[],
    ) => readonly Omit<RecentProject, 'available'>[],
  ): boolean {
    const { state, projects } = this.#readRecent();
    if (state === 'unreadable' || (state === 'damaged' && !this.#keepDamagedList())) return false;
    fs.mkdirSync(this.#stateDir, { recursive: true });
    const temp = `${this.#recentFile}.${String(process.pid)}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(change(projects), null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, this.#recentFile);
    return true;
  }

  #recordUploads(project: { readonly path: string; readonly name: string }): void {
    try {
      recordUploadUse(path.join(this.#stateDir, 'uploads'), project);
    } catch {
      // Never blocks opening a project; a damaged record blocks removing uploads instead.
    }
  }

  /** Takes a project off the recent list. Its folder is not changed. */
  forget(projectDir: string): void {
    const project = this.#readRecent().projects.find((entry) => entry.path === projectDir);
    if (!project) return;
    // Its uploaded media stays in use although the list no longer leads to it.
    this.#recordUploads(project);
    if (!this.#updateRecent((projects) => projects.filter((entry) => entry.path !== projectDir))) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'Kator could not change the project list. Try again.',
        403,
      );
    }
  }

  /**
   * Permanently deletes a project: only the files Kator made. Footage, exports or anything else a
   * person keeps in the folder stays, and so does the folder then. Refused while it is open.
   */
  delete(projectDir: string): void {
    if (!isExistingProject(projectDir)) {
      throw new ServerOperationError('MISSING_ASSET', 'No Kator project is in that folder', 404);
    }
    const lock = ProjectLock.acquire(this.#stateDir, projectDir);
    try {
      const realDir = fs.realpathSync(projectDir);
      if (!this.#madeMediaIsShared(realDir)) {
        const media = path.join(realDir, 'media');
        if (isRealFolder(media)) {
          const made = path.join(realDir, MADE_MEDIA_DIR);
          fs.rmSync(made, REMOVE);
          removeIfEmpty(media);
        }
      }
      const shots = path.join(realDir, 'shots');
      if (isRealFolder(shots)) {
        for (const name of fs.readdirSync(shots)) {
          if (name.endsWith('.html')) fs.rmSync(path.join(shots, name), REMOVE);
        }
        removeIfEmpty(shots);
      }
      // project.json goes last, so a deletion that fails halfway can be tried again.
      for (const name of ['.git', '.gitignore', 'film.html', 'project.json']) {
        fs.rmSync(path.join(realDir, name), REMOVE);
      }
      removeIfEmpty(realDir);
    } finally {
      lock.release();
    }
    if (!this.#updateRecent((projects) => projects.filter((entry) => entry.path !== projectDir))) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'Kator deleted the project, but could not update the project list.',
        403,
      );
    }
  }

  /**
   * A copied project keeps using the sounds and clips Kator made for the first one. True when a
   * listed project does, or when that cannot be ruled out.
   */
  #madeMediaIsShared(realDir: string): boolean {
    const { state, projects } = this.#readRecent();
    if (state !== 'ok') return true;
    const made = path.join(realDir, MADE_MEDIA_DIR);
    return projects.some((entry) => {
      if (entry.path === realDir) return false;
      try {
        const metadata = JSON.parse(
          fs.readFileSync(path.join(entry.path, 'project.json'), 'utf8'),
        ) as ProjectMetadata;
        return metadata.assets.some((asset) => {
          const relative = path.relative(made, asset.locator);
          return !relative.startsWith('..') && !path.isAbsolute(relative);
        });
      } catch {
        return true;
      }
    });
  }

  /** Runs `action` on a listed project: the open one, or one opened only for this. */
  async #withProject<T>(
    projectDir: string,
    open: ProjectManager | undefined,
    action: (manager: ProjectManager) => T | Promise<T>,
  ): Promise<T> {
    if (open) return action(open);
    if (!isExistingProject(projectDir)) {
      throw new ServerOperationError('MISSING_ASSET', 'No Kator project is in that folder', 404);
    }
    const { manager } = openProjectFolder({ projectDir, stateDir: this.#stateDir });
    try {
      return await action(manager);
    } finally {
      manager.close();
    }
  }

  /** Renames a project, not its folder. */
  async rename(input: {
    readonly projectDir: string;
    readonly name: string;
    readonly open?: ProjectManager | undefined;
    readonly baseRevision?: string | undefined;
  }): Promise<AppliedMutationResult | null> {
    const name = projectName(input.name);
    const result = await this.#withProject(input.projectDir, input.open, (manager) =>
      manager.rename({ requestId: crypto.randomUUID(), baseRevision: input.baseRevision, name }),
    );
    this.#updateRecent((projects) =>
      projects.map((entry) => (entry.path === input.projectDir ? { ...entry, name } : entry)),
    );
    return result;
  }

  /**
   * Copies a project into its own new folder, with its own identity and a history that starts at
   * the copied state. Originals are linked from the same place, not copied.
   */
  async duplicate(input: {
    readonly projectDir: string;
    readonly name: string;
    readonly open?: ProjectManager | undefined;
  }): Promise<{ readonly path: string; readonly name: string }> {
    const wanted = projectName(input.name);
    return this.#withProject(input.projectDir, input.open, (source) => {
      const { metadata, filmHtml } = source.readState();
      source.assertReconciled(metadata.projectId);
      const copy = this.#initialize(wanted, (name) => ({
        metadata: { ...metadata, name },
        initialFilmHtml: filmHtml,
        shotsFrom: path.join(source.projectDir, 'shots'),
      }));
      copy.manager.close();
      return { path: copy.manager.projectDir, name: copy.metadata.name };
    });
  }

  /**
   * Creates an empty project in its own new folder; an existing folder is never reused. When the
   * folder needs a number, so does the name, so two projects can be told apart.
   */
  create(input: {
    readonly name: string;
    readonly width: number;
    readonly height: number;
  }): OpenedLibraryProject {
    const wanted = projectName(input.name);
    for (const side of [input.width, input.height]) {
      if (!Number.isInteger(side) || toStageSide(side) !== side) {
        throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Unsupported video size', 400);
      }
    }
    return this.#initialize(wanted, (name) => ({
      metadata: {
        schemaVersion: 1,
        name,
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        locks: [],
        assets: [],
      },
      initialFilmHtml: `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${String(input.width)}, height=${String(input.height)}">
</head>
<body>
<section id="v1">
</section>
<section id="a1">
</section>
</body>
</html>
`,
    }));
  }

  /** Writes a project into a new folder with its own identity, at its first revision. */
  #initialize(
    wanted: string,
    content: (name: string) => {
      readonly metadata: Omit<ProjectMetadata, 'projectId' | 'activeRevision'>;
      readonly initialFilmHtml: string;
      readonly shotsFrom?: string;
    },
  ): OpenedLibraryProject {
    let name = wanted;
    // Keep letters of any script; replace only what file systems reject or treat specially.
    const folder =
      name
        .replace(/[\\/:*?"<>|\p{Cc}]/gu, '-')
        .replace(/^[.\s-]+|[.\s]+$/g, '')
        .slice(0, 80) || 'Project';
    fs.mkdirSync(this.#projectsDir, { recursive: true });
    let projectDir = '';
    for (let n = 1; ; n += 1) {
      projectDir = path.join(this.#projectsDir, n === 1 ? folder : `${folder} ${String(n)}`);
      try {
        fs.mkdirSync(projectDir);
        if (n > 1) name = `${name} ${String(n)}`;
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 999) throw err;
      }
    }

    const { metadata: details, initialFilmHtml, shotsFrom } = content(name);
    const metadata: ProjectMetadata = {
      ...details,
      projectId: `proj-${crypto.randomBytes(6).toString('hex')}`,
      activeRevision: 'rev-0001',
    };
    const runtimeDir = runtimeDirFor(this.#stateDir, metadata.projectId, projectDir);
    let opened: { readonly manager: ProjectManager; readonly lock: ProjectLock };
    try {
      opened = openLocked({ stateDir: this.#stateDir, projectDir }, () => ({
        manager: ProjectManager.initialize({
          projectDir,
          runtimeDir,
          metadata,
          initialFilmHtml,
          shotsFrom,
        }),
      }));
    } catch (err) {
      // Made above and holding only what Kator just wrote, such as when the disk is full.
      fs.rmSync(projectDir, { recursive: true, force: true });
      throw err;
    }
    const { manager, lock } = opened;
    this.remember(projectDir, name);
    return { manager, lock, metadata, runtimeDir };
  }

  /** Opens a project folder chosen from the recent list or the browser. */
  open(requested: string): OpenedLibraryProject {
    const projectDir = this.isRecent(requested)
      ? requested
      : resolveBrowsable(requested, this.roots);
    if (!isExistingProject(projectDir)) {
      throw new ServerOperationError('MISSING_ASSET', 'No Kator project is in that folder', 404);
    }
    const { manager, lock, metadata, runtimeDir } = openExistingProject({
      projectDir,
      stateDir: this.#stateDir,
    });
    this.remember(projectDir, metadata.name);
    return { manager, lock, metadata, runtimeDir };
  }
}
