import fs from 'node:fs';
import path from 'node:path';

export const STAGING_MARKER_FILE = '.kator-runtime-staging.json';

function samePath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function assertNoSymlinkComponents(targetPath) {
  const resolved = path.resolve(targetPath);
  const root = path.parse(resolved).root;
  const segments = resolved.slice(root.length).split(path.sep).filter(Boolean);
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return;
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to stage through a symbolic link: ${current}`);
    }
  }
}

function hasValidMarker(directory) {
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(directory, STAGING_MARKER_FILE), 'utf8'));
    return marker?.schemaVersion === 1 && marker?.product === 'Kator';
  } catch {
    return false;
  }
}

function hasLegacyKatorManifest(directory) {
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(directory, 'runtime-manifest.json'), 'utf8'),
    );
    return (
      manifest?.product === 'Kator' &&
      manifest?.serverEntry === 'apps/server/dist/kator.js' &&
      manifest?.webRoot === 'apps/web/dist'
    );
  } catch {
    return false;
  }
}

function assertOwnedStagingDirectory(directory) {
  if (!fs.lstatSync(directory).isDirectory()) {
    throw new Error(`Refusing to replace a non-directory staging path: ${directory}`);
  }
  if (!hasValidMarker(directory) && !hasLegacyKatorManifest(directory)) {
    throw new Error(
      `Refusing to delete an existing directory that is not a verified Kator staging output: ${directory}`,
    );
  }
}

/**
 * Validates a staging target before any build input is touched. Existing directories are replaced
 * only when they carry this script's marker (or the earlier PR A manifest), and no component of
 * the path may be a symbolic link. This is side-effect free so callers can refuse before deleting.
 */
export function validateStagingTarget(outDir, repoRoot) {
  const resolved = path.resolve(outDir);
  const resolvedRepo = path.resolve(repoRoot);
  const root = path.parse(resolved).root;
  const repoRelativeToTarget = path.relative(resolved, resolvedRepo);
  if (
    samePath(resolved, root) ||
    samePath(resolved, resolvedRepo) ||
    (repoRelativeToTarget !== '' &&
      !repoRelativeToTarget.startsWith('..') &&
      !path.isAbsolute(repoRelativeToTarget))
  ) {
    throw new Error(`Refusing to package into ${resolved}`);
  }
  assertNoSymlinkComponents(resolved);
  let exists = false;
  try {
    const stat = fs.lstatSync(resolved);
    exists = true;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Refusing to replace a non-directory or symlink staging path: ${resolved}`);
    }
    if (!samePath(fs.realpathSync.native(resolved), resolved)) {
      throw new Error(`Refusing to stage through a symbolic link: ${resolved}`);
    }
    assertOwnedStagingDirectory(resolved);
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }
  return { exists, outDir: resolved };
}

export function resetStagingDirectory(outDir, repoRoot, target) {
  const checked = validateStagingTarget(outDir, repoRoot);
  if (checked.exists) {
    fs.rmSync(checked.outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(checked.outDir, { recursive: true });
  fs.writeFileSync(
    path.join(checked.outDir, STAGING_MARKER_FILE),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        product: 'Kator',
        target,
        stagingMarker: STAGING_MARKER_FILE,
      },
      null,
      2,
    )}\n`,
  );
  return checked.outDir;
}
