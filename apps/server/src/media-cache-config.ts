import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The default low-resource cache: unchanged, in the OS temporary directory. */
export const STANDARD_CACHE_BUDGET_BYTES = 512 * 1024 * 1024;
/**
 * The extended profile, for sources whose preview proxy does not fit the standard budget (a full
 * 65-minute 1080p episode needs about 990 MiB at the 540p short-GOP profile). Selected only on
 * purpose, and only on physical storage.
 */
export const EXTENDED_CACHE_BUDGET_BYTES = 2 * 1024 * 1024 * 1024;

export type MediaCacheProfile = 'standard' | 'extended';

/** Why a requested extended profile is running as the standard one. Closed set; no paths. */
export type MediaCacheFallbackReason =
  'RAM_BACKED_LOCATION' | 'INSIDE_PROJECT_FOLDER' | 'LOCATION_UNAVAILABLE';

export interface MediaCacheConfig {
  readonly requestedProfile: MediaCacheProfile;
  readonly profile: MediaCacheProfile;
  readonly cacheDir: string;
  /** One total budget for every derived file. A single artifact never bypasses it. */
  readonly maxBudgetBytes: number;
  readonly fallbackReason?: MediaCacheFallbackReason;
}

const TMPFS_MAGIC = 0x01021994;
const RAMFS_MAGIC = 0x858458f6;

/**
 * True when the directory (or its nearest existing parent) is a RAM-backed filesystem. Only Linux
 * reports the filesystem type, so elsewhere this is false: the extended profile is then allowed,
 * and the result is "unknown", not "verified physical".
 */
export function isRamBackedDirectory(dir: string): boolean {
  if (process.platform !== 'linux' || typeof fs.statfsSync !== 'function') return false;
  let current = path.resolve(dir);
  for (;;) {
    try {
      const { type } = fs.statfsSync(current);
      return type === TMPFS_MAGIC || type === RAMFS_MAGIC;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  }
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * The real location of a path that may not exist yet: the nearest existing ancestor with every
 * symbolic link resolved, plus the parts that do not exist yet.
 */
function realLocation(target: string): string {
  let current = path.resolve(target);
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** Inside the project folder lexically, or once symbolic links on either side are resolved. */
function isInsideProject(projectDir: string, cacheDir: string): boolean {
  return (
    isInside(projectDir, cacheDir) || isInside(realLocation(projectDir), realLocation(cacheDir))
  );
}

export function parseCacheProfile(value: string | undefined): MediaCacheProfile {
  return value?.trim().toLowerCase() === 'extended' ? 'extended' : 'standard';
}

/**
 * Chooses where derived proxies live and how much space they may use.
 *
 * - `standard` (default): the OS temporary directory and 512 MiB, exactly as before.
 * - `extended` (chosen in Settings, or `KATOR_MEDIA_CACHE_PROFILE=extended`): 2 GiB in `<runtimeDir>/derived/proxy`, or in
 *   `<KATOR_MEDIA_CACHE_DIR>/kator-proxy/<projectId>` when it is set. It is refused, and the standard profile used, when that
 *   location is RAM-backed, inside the project folder (a Git repository) or cannot be created.
 */
export function resolveMediaCacheConfig(input: {
  readonly projectId: string;
  readonly runtimeDir?: string | undefined;
  readonly projectDir?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly tmpDir?: string;
  /** The person's choice in Settings; it wins over the environment. */
  readonly profile?: MediaCacheProfile | undefined;
}): MediaCacheConfig {
  const env = input.env ?? process.env;
  const safeProjectId = input.projectId.replace(/[^A-Za-z0-9._-]/g, '_');
  const standard = {
    cacheDir: path.join(input.tmpDir ?? os.tmpdir(), 'kator-derived-cache', safeProjectId),
    maxBudgetBytes: STANDARD_CACHE_BUDGET_BYTES,
  };
  const requested = input.profile ?? parseCacheProfile(env['KATOR_MEDIA_CACHE_PROFILE']);
  if (requested === 'standard') {
    return { requestedProfile: 'standard', profile: 'standard', ...standard };
  }
  const fallback = (fallbackReason: MediaCacheFallbackReason): MediaCacheConfig => ({
    requestedProfile: 'extended',
    profile: 'standard',
    ...standard,
    fallbackReason,
  });
  const configured = env['KATOR_MEDIA_CACHE_DIR']?.trim();
  // A configured root may be shared by several projects; each gets its own folder under it, so
  // one project's lease-aware eviction never sees another project's files.
  const cacheDir = configured
    ? path.join(path.resolve(configured), 'kator-proxy', safeProjectId)
    : input.runtimeDir
      ? path.join(input.runtimeDir, 'derived', 'proxy')
      : undefined;
  if (!cacheDir) return fallback('LOCATION_UNAVAILABLE');
  if (input.projectDir && isInsideProject(input.projectDir, cacheDir)) {
    return fallback('INSIDE_PROJECT_FOLDER');
  }
  if (isRamBackedDirectory(cacheDir)) return fallback('RAM_BACKED_LOCATION');
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
  } catch {
    return fallback('LOCATION_UNAVAILABLE');
  }
  // Checked again on the created folder, whose every link is now resolvable.
  if (input.projectDir && isInsideProject(input.projectDir, cacheDir)) {
    return fallback('INSIDE_PROJECT_FOLDER');
  }
  return {
    requestedProfile: 'extended',
    profile: 'extended',
    cacheDir,
    maxBudgetBytes: EXTENDED_CACHE_BUDGET_BYTES,
  };
}
