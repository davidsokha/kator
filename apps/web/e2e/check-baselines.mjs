#!/usr/bin/env node
// Baseline approval policy for the browser regression screenshots (docs/09-ux-ui-guidelines.md §8).
//
// Every PNG under e2e/__screenshots__ must be listed in e2e/baselines.json with its SHA-256.
// - Default: fails on an unlisted baseline, a listed baseline that is missing, or a hash that
//   differs from the manifest. Pending (unapproved) baselines are reported, not failed.
// - --require-approved: also fails while any baseline is still pending owner review.
// - --record-pending: after regenerating candidates, records new or changed files as
//   "pending-owner-review" (never as approved) and drops entries whose file is gone.
// Approval is a manual edit by the owner: set "status": "approved", "approvedBy" and "approvedAt".
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shotsDir = path.join(here, '__screenshots__');
const manifestPath = path.join(here, 'baselines.json');
const args = new Set(process.argv.slice(2));

function listPngs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.png'))
    .map((entry) =>
      path.relative(here, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .sort();
}

const sha256 = (rel) =>
  crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(here, rel)))
    .digest('hex');

const manifest = fs.existsSync(manifestPath)
  ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  : { policy: '', baselines: {} };
const files = listPngs(shotsDir);

if (args.has('--record-pending')) {
  const next = {};
  for (const rel of files) {
    const hash = sha256(rel);
    const prior = manifest.baselines[rel];
    next[rel] =
      prior && prior.sha256 === hash ? prior : { sha256: hash, status: 'pending-owner-review' };
  }
  manifest.baselines = next;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

const problems = [];
const pending = [];
for (const rel of files) {
  const entry = manifest.baselines[rel];
  if (!entry) problems.push(`${rel}: not listed in e2e/baselines.json`);
  else if (entry.sha256 !== sha256(rel)) problems.push(`${rel}: changed since it was recorded`);
  else if (entry.status !== 'approved') pending.push(rel);
}
for (const rel of Object.keys(manifest.baselines)) {
  if (!files.includes(rel)) problems.push(`${rel}: listed but the file is missing`);
}
if (args.has('--require-approved')) {
  for (const rel of pending) problems.push(`${rel}: pending owner review`);
}

if (pending.length > 0 && !args.has('--require-approved')) {
  process.stdout.write(
    `${String(pending.length)} of ${String(files.length)} screenshot baselines are pending owner review (not approved).\n`,
  );
}
if (problems.length > 0) {
  process.stderr.write(`Baseline policy check failed:\n  ${problems.join('\n  ')}\n`);
  process.exit(1);
}
process.stdout.write(`Baseline manifest matches ${String(files.length)} screenshot file(s).\n`);
