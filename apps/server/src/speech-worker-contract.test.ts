import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The server builds kator-speech-worker command lines by hand, and the worker rejects any flag it
 * does not know. This reads both sources so a renamed flag fails here, not on a person's video.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
// Normalized so the lookups below hold for CRLF checkouts too.
const serverSource = fs
  .readFileSync(path.join(here, 'local-tasks.ts'), 'utf8')
  .replaceAll('\r\n', '\n');
const workerSource = fs.readFileSync(
  path.join(repoRoot, 'tools', 'benchmarks', 'speech', 'kator-speech-rs', 'src', 'main.rs'),
  'utf8',
);

/** Flags the server passes after `<args>.push('<subcommand>', ...)`. */
function serverFlags(subcommand: string): string[] {
  const start = serverSource.search(new RegExp(`\\.push\\(\\n\\s+'${subcommand}',`));
  expect(start, `server never invokes ${subcommand}`).toBeGreaterThanOrEqual(0);
  const block = serverSource.slice(start, serverSource.indexOf(');', start));
  return [...block.matchAll(/'(--[a-z0-9-]+)'/g)].map((match) => match[1]!);
}

/** Flags the worker's `run_<name>` parser accepts. */
function workerFlags(fn: string): Set<string> {
  const start = workerSource.indexOf(`fn ${fn}(`);
  expect(start, `worker has no ${fn}`).toBeGreaterThanOrEqual(0);
  const end = workerSource.indexOf('\nfn ', start + 1);
  const body = workerSource.slice(start, end === -1 ? undefined : end);
  return new Set([...body.matchAll(/"(--[a-z0-9-]+)" =>/g)].map((match) => match[1]!));
}

/** A prepared VoxPocket binary, when one has been built or prepared on this machine. */
function preparedVoxBinary(): string | undefined {
  const dir = path.join(
    repoRoot,
    'build',
    'runtime-deps',
    `${process.platform}-${process.arch}`,
    'tools',
    'voxpocket',
  );
  if (!fs.existsSync(dir)) return undefined;
  const exe = process.platform === 'win32' ? 'voxcpm_tts.exe' : 'voxcpm_tts';
  for (const entry of fs.readdirSync(dir)) {
    for (const candidate of [path.join(dir, entry, 'cpu', exe), path.join(dir, entry, exe)]) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

describe('voxcpm_tts command line contract', () => {
  const bin = preparedVoxBinary();
  it.skipIf(!bin)('every flag the server sends is one voxcpm_tts --help lists', () => {
    const start = serverSource.indexOf('async #executeTtsWorker(');
    expect(start).toBeGreaterThanOrEqual(0);
    const argsStart = serverSource.indexOf('const args = [', start);
    const block = serverSource.slice(argsStart, serverSource.indexOf('];', argsStart));
    const sent = [...block.matchAll(/'(--[a-z0-9-]+)'/g)].map((match) => match[1]!);
    expect(sent).toEqual(expect.arrayContaining(['--model-path', '--text', '--output']));
    const help = spawnSync(bin!, ['--help'], { encoding: 'utf8' });
    const accepted = new Set(
      [...`${help.stdout}${help.stderr}`.matchAll(/(--[a-z0-9-]+)/g)].map((match) => match[1]!),
    );
    expect(accepted.size).toBeGreaterThan(5);
    expect(sent.filter((flag) => !accepted.has(flag))).toEqual([]);
  });
});

describe('speech worker command line contract', () => {
  it.each([
    ['sensevoice', 'run_sensevoice'],
    ['cohere', 'run_cohere'],
    ['whisper', 'run_whisper'],
  ])('every flag the server sends to %s is one the worker accepts', (subcommand, fn) => {
    const sent = serverFlags(subcommand);
    expect(sent.length).toBeGreaterThan(0);
    const accepted = workerFlags(fn);
    expect(sent.filter((flag) => !accepted.has(flag))).toEqual([]);
    expect(workerSource).toContain(`"${subcommand}" => ${fn}(`);
  });

  it('the server probes GPUs with a subcommand the worker has', () => {
    expect(serverSource).toContain("'gpu-devices'");
    expect(workerSource).toContain('"gpu-devices" => {');
  });
});
