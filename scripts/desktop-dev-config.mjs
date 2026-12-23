import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

// Share intermediate artifacts only. Each checkout keeps its own target/debug executable.
export function cargoDevEnv(root, env = process.env) {
  if (env.CARGO_BUILD_BUILD_DIR || env.CARGO_TARGET_DIR || env.CARGO_BUILD_TARGET_DIR) return {};
  const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (git.status !== 0 || !git.stdout.trim()) return {};
  const id = createHash('sha256')
    .update(path.normalize(git.stdout.trim()))
    .digest('hex')
    .slice(0, 16);
  const cache = env.LOCALAPPDATA || env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return { CARGO_BUILD_BUILD_DIR: path.join(cache, 'kator', 'cargo-dev', id) };
}

export const devConfig = JSON.stringify({ bundle: { resources: null } });
