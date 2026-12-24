import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Only narrow the selection for known, app-local paths. Both apps consume
// contracts and core. Root tooling, manifests and new packages run everything.
export function suites(paths) {
  const jobs = [{ suite: 'shared' }];
  let web = !paths.length;
  let server = !paths.length;
  for (const path of paths) {
    if (path.startsWith('apps/web/src/')) web = true;
    else if (path.startsWith('apps/server/src/')) server = true;
    else if (!/^(docs\/.*\.md|[^/]+\.md)$/.test(path)) web = server = true;
  }
  if (web) jobs.push({ suite: 'web' });
  if (server) {
    const count = 4;
    for (let i = 1; i <= count; i++) jobs.push({ suite: 'server', shard: `${i}/${count}` });
  }
  return jobs;
}

export function changedPaths(base) {
  if (!base || !/^[0-9a-f]{40}$/.test(base)) return [];
  try {
    // Compare the tested merge tree with its exact base. Treat moves as
    // deletion + addition so that both sides of a rename are covered.
    return execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\0')
      .filter(Boolean);
  } catch {
    console.warn('Cannot resolve PR diff. Running every suite.');
    return [];
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const matrix = suites(changedPaths(process.env.PR_BASE));
  appendFileSync(process.env.GITHUB_OUTPUT, `suites=${JSON.stringify(matrix)}\n`);
}
