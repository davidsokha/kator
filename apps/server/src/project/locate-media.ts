import fs from 'node:fs';
import type { ProjectMetadata } from '@kator/contracts';
import { resolveContainedPath } from '../security.js';

/** Files Kator makes for a project, inside the folder that is kept out of its version history. */
export const MADE_MEDIA_DIR = 'media/kator';

const isFile = (file: string) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/**
 * Where a registered file is now. `project.json` has full paths, which stop being right when the
 * project folder is moved, renamed or opened on another computer. A file that is not at its path is
 * looked for at the same place inside the project folder: the last folders of its path, longest
 * first, and never by its name alone. Only the place is new. Checks of the file's contents still
 * use the recorded SHA-256, so another file at that place is reported as changed.
 */
export function locateMedia(projectDir: string, locator: string): string {
  if (isFile(locator)) return locator;
  const parts = locator.split(/[\\/]+/).filter(Boolean);
  for (let from = 1; from <= parts.length - 2; from += 1) {
    const inside = parts.slice(from);
    if (inside.includes('..')) continue;
    try {
      const file = resolveContainedPath(projectDir, inside.join('/'));
      if (isFile(file)) return file;
    } catch {
      // Leads out of the project folder.
    }
  }
  return locator;
}

/** The project's media with every file where it is now. The same object when nothing moved. */
export function withLocatedMedia(
  metadata: ProjectMetadata,
  locate: (locator: string) => string,
): ProjectMetadata {
  let moved = false;
  const assets = metadata.assets.map((asset) => {
    const locator = locate(asset.locator);
    if (locator === asset.locator) return asset;
    moved = true;
    return { ...asset, locator };
  });
  return moved ? { ...metadata, assets } : metadata;
}
