// Reuses slow build results between runs of release-windows.yml.
//   node scripts/release-cache.mjs restore
//   node scripts/release-cache.mjs save <directory>
//
// GitHub's shared cache would let any workflow on main decide what goes into a release. This uses
// artifacts instead, and accepts one only from a successful, manually started run of the release
// workflow on main in this repository. They expire after 90 days, so everything is then rebuilt.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { systemTar } from './native-build.mjs';
import { BUILD_CACHE_PATHS, buildCacheKey } from './windows-cache-keys.mjs';

const WORKFLOW = 'release-windows.yml';
const PREFIX = 'release-cache-';
const ARCHIVE = 'cache.tar.zst';
const RUNS_TO_SEARCH = 5;

/** The newest artifact with the wanted name, or else the newest of any key. */
export function chooseArtifact(artifacts, wanted) {
  const usable = artifacts.filter(({ name, expired }) => name.startsWith(PREFIX) && !expired);
  return usable.find(({ name }) => name === wanted) ?? usable[0] ?? null;
}

/** Only these runs may fill the cache. */
export function isTrustedRun(run, repository) {
  return (
    run.path === `.github/workflows/${WORKFLOW}` &&
    run.event === 'workflow_dispatch' &&
    run.head_branch === 'main' &&
    run.conclusion === 'success' &&
    run.head_repository?.full_name === repository
  );
}

function restore(repoRoot, repository, name) {
  const api = (route) =>
    JSON.parse(execFileSync('gh', ['api', `repos/${repository}/actions/${route}`]).toString());
  const query = `branch=main&event=workflow_dispatch&status=success&per_page=${RUNS_TO_SEARCH}`;
  const artifacts = api(`workflows/${WORKFLOW}/runs?${query}`)
    .workflow_runs.filter((run) => isTrustedRun(run, repository))
    .flatMap((run) =>
      api(`runs/${run.id}/artifacts`).artifacts.map((artifact) => ({ ...artifact, run: run.id })),
    );
  const found = chooseArtifact(artifacts, name);
  if (!found) {
    console.log('No earlier release build to reuse. Building everything.');
    return false;
  }
  const directory = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'release-cache-'));
  const download = ['run', 'download', String(found.run), '--name', found.name, '--dir', directory];
  execFileSync('gh', [...download, '--repo', repository], { stdio: 'inherit' });
  execFileSync(systemTar(), ['-xf', path.join(directory, ARCHIVE), '-C', repoRoot]);
  fs.rmSync(directory, { recursive: true, force: true });
  console.log(`Reusing build results from run ${found.run}.`);
  return found.name === name;
}

function save(repoRoot, directory) {
  fs.mkdirSync(directory, { recursive: true });
  const archives = path.join(repoRoot, 'build/tool-archives');
  const shipped = fs.readdirSync(path.join(repoRoot, 'build/desktop/kator-tools'));
  for (const file of fs.readdirSync(archives)) {
    if (!shipped.includes(file)) fs.rmSync(path.join(archives, file), { recursive: true });
  }
  const options = ['--format', 'pax', '--zstd', '--options', 'zstd:compression-level=3'];
  execFileSync(
    systemTar(),
    ['-cf', path.join(directory, ARCHIVE), ...options, '-C', repoRoot, ...BUILD_CACHE_PATHS],
    { stdio: 'inherit' },
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const name = `${PREFIX}${buildCacheKey()}`;
  const [command, directory] = process.argv.slice(2);
  if (command === 'restore') {
    const current = restore(repoRoot, process.env.GITHUB_REPOSITORY, name);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `name=${name}\ncurrent=${current}\n`);
  } else if (command === 'save' && directory) {
    save(repoRoot, path.resolve(directory));
  } else {
    throw new Error('Usage: release-cache.mjs restore | save <directory>');
  }
}
