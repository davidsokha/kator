import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionManager } from './agent/session-manager.js';
import { execute, parseRange, type CommandName } from './commands.js';
import { createDefaultServerConfig, startLocalServer, type LocalServerHandle } from './index.js';
import { createProjectFromMedia, openProjectFolder } from './project-launch.js';
import { ProjectLibrary } from './project-library.js';
import { readOpenProject } from './project-lock.js';

let base: string;
let root: string;
let stateDir: string;
let project: string;
const savedEnv = { ...process.env };

const hash = (file: string) =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function run(command: CommandName, args: string[], signal = new AbortController().signal) {
  let out = '';
  let err = '';
  const code = await execute(
    command,
    args,
    { out: (text) => (out += text), err: (text) => (err += text), interactive: false },
    signal,
    stateDir,
  );
  return { code, out, err };
}

async function json(command: CommandName, args: string[]) {
  const result = await run(command, [...args, '--json']);
  // One object and nothing else, or a script cannot read it.
  return { ...result, body: JSON.parse(result.out) as Record<string, never> };
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-commands-'));
  const media = path.join(base, 'media');
  const extra = path.join(base, '.extra');
  fs.mkdirSync(media);
  fs.mkdirSync(extra);
  const clip = (color: string, seconds: number, file: string) =>
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=30:d=${seconds}`],
      ...['-pix_fmt', 'yuv420p', file],
    ]);
  clip('red', 2, path.join(media, 'red.mp4'));
  clip('blue', 1, path.join(extra, 'blue.mp4'));
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(base, 'case-'));
  stateDir = path.join(root, 'state');
  project = path.join(root, 'Film');
  fs.cpSync(path.join(base, 'media'), path.join(root, 'media'), { recursive: true });
  process.env['KATOR_PROJECTS_DIR'] = path.join(root, 'Kator Projects');
  createProjectFromMedia({
    projectDir: project,
    mediaDir: path.join(root, 'media'),
    stateDir,
  }).manager.close();
});
afterEach(() => {
  process.env = { ...savedEnv };
});

/** The project open in an editor's server, as `kator.ts` does it. */
async function openInKator(): Promise<LocalServerHandle & { stop: () => Promise<void> }> {
  const { manager, lock, metadata } = openProjectFolder({ projectDir: project, stateDir });
  const createSessionManager = () => new SessionManager(manager, { adapters: [] });
  const commandKey = 'command-key-for-this-test';
  const handle = await startLocalServer(
    { ...createDefaultServerConfig(0, 'editor-token-for-this-test', []), commandKey },
    { projectManager: manager, sessionManager: createSessionManager() },
    {
      library: new ProjectLibrary({
        stateDir,
        projectsDir: root,
        // Nothing on this machine may be browsed: typed paths must work anyway.
        roots: [],
        exportsDir: path.join(root, 'Kator Projects', 'Exports'),
      }),
      createSessionManager,
    },
  );
  lock.publish({ serverUrl: handle.url, projectId: metadata.projectId, commandKey });
  return {
    ...handle,
    stop: async () => {
      await handle.close();
      manager.close();
    },
  };
}

it('reads times as seconds, minutes or hours', () => {
  expect(parseRange('5-12.5')).toEqual({ startSec: 5, endSec: 12.5 });
  expect(parseRange('1:00-1:02:03.5')).toEqual({ startSec: 60, endSec: 3723.5 });
  for (const bad of ['5', '5-', '-5', '9-3', '3-3', '1-2-3', '0:75-2:00', 'a-b']) {
    expect(() => parseRange(bad)).toThrow();
  }
});

describe.each(['closed', 'open'] as const)('with the project %s in Kator', (state) => {
  let kator: Awaited<ReturnType<typeof openInKator>> | undefined;
  beforeEach(async () => {
    kator = state === 'open' ? await openInKator() : undefined;
  });
  afterEach(() => kator?.stop());

  it('shows the project and imports a file only once', async () => {
    const info = await json('info', [project]);
    expect(info).toMatchObject({ code: 0, err: '' });
    expect(info.body).toMatchObject({
      version: 1,
      command: 'info',
      ok: true,
      name: 'Film',
      revision: 'rev-0001',
      durationSeconds: 2,
      mediaCount: 1,
      missingMedia: [],
      waitingProposals: 0,
    });
    expect(info.out).not.toContain(root);

    const blue = path.join(base, '.extra', 'blue.mp4');
    const imported = await json('import', [project, blue]);
    expect(imported.body).toMatchObject({ ok: true, imported: 1, revision: 'rev-0002' });
    const again = await json('import', [project, blue]);
    expect(again.body).toMatchObject({ ok: true, imported: 0, alreadyThere: 1 });
  });

  it('imports a logo as a picture, and says why it leaves another out', async () => {
    const save = (name: string, inside: string) => {
      const target = path.join(root, name);
      const open = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10">';
      fs.writeFileSync(target, `${open}<rect width="9" height="9"/>${inside}</svg>`);
      return target;
    };
    const logo = save('Our logo.svg', '<text y="9">Kator</text>');
    const linked = save('linked.svg', '<image href="photo.png"/>');
    const before = hash(logo);
    const imported = await run('import', [project, logo, linked]);
    expect(imported.code).toBe(1);
    expect(imported.out).toContain('Imported 1 file ');
    expect(imported.err).toContain('Not imported: linked.svg uses pictures, fonts or styles');
    expect(imported.err).toContain("this computer's fonts: Our logo.svg");
    expect(hash(logo)).toBe(before);
    const again = await json('import', [project, logo]);
    expect(again.body).toMatchObject({ ok: true, imported: 0, alreadyThere: 1, refusedLogos: [] });
    const { assets } = JSON.parse(fs.readFileSync(path.join(project, 'project.json'), 'utf8')) as {
      assets: { aliasPath: string; width: number; height: number }[];
    };
    expect(assets.at(-1)).toMatchObject({
      ...{ aliasPath: 'assets/originals/Our logo.png', width: 2828, height: 1414 },
    });
  });

  // Several real exports, so more time than one test usually needs.
  it('exports to a new file, and never replaces an original', { timeout: 30_000 }, async () => {
    const original = path.join(root, 'media', 'red.mp4');
    const before = hash(original);
    const first = await run('export', [project]);
    expect(first).toMatchObject({ code: 0, err: '' });
    expect(first.out).toBe(`${path.join(root, 'Kator Projects', 'Exports', 'Film.mp4')}\n`);
    // Without --output a free name is found, as in the editor.
    expect((await run('export', [project])).out).toContain('Film 2.mp4');

    const output = path.join(root, 'clip (1).mp4');
    const part = await json('export', [project, '--output', output, '--range', '0.5-1.5']);
    expect(part.body).toMatchObject({ ok: true, file: output, revision: 'rev-0001' });
    const seconds = execFileSync('ffprobe', [
      ...['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', output],
    ]);
    expect(Number(seconds)).toBeCloseTo(1, 1);

    const kept = hash(output);
    const refused = await json('export', [project, '--output', output]);
    expect(refused).toMatchObject({ code: 1, body: { error: { code: 'EXPORT_FILE_EXISTS' } } });
    expect(hash(output)).toBe(kept);
    const replaced = await run('export', [project, '--output', output, '--overwrite']);
    expect(replaced.code).toBe(0);
    expect(hash(output)).not.toBe(kept);

    const danger = await json('export', [project, '--output', original, '--overwrite']);
    expect(danger.body).toMatchObject({ error: { code: 'EXPORT_WOULD_REPLACE_ORIGINAL' } });
    expect(hash(original)).toBe(before);
    expect(readOpenProject(stateDir, project) !== null).toBe(state === 'open');
  });

  it('explains missing media, unreadable files and a missing folder', async () => {
    fs.renameSync(path.join(root, 'media', 'red.mp4'), path.join(root, 'moved.mp4'));
    expect((await json('info', [project])).body).toMatchObject({ missingMedia: ['red.mp4'] });
    const failed = await run('export', [project]);
    expect(failed).toMatchObject({ code: 1, out: '' });
    expect(failed.err).toContain('Original files are missing: red.mp4');

    const notes = path.join(root, 'notes.txt');
    fs.writeFileSync(notes, 'text');
    const unreadable = await json('import', [project, notes]);
    expect(unreadable).toMatchObject({ code: 1, body: { ok: false, unreadable: ['notes.txt'] } });
    const absent = await run('import', [project, path.join(root, 'none.mp4')]);
    expect(absent.code).toBe(1);
    expect(absent.err).toContain('none.mp4');

    const nowhere = path.join(root, 'none', 'x.mp4');
    const folder = await json('export', [project, '--output', nowhere]);
    expect(folder.body).toMatchObject({ error: { code: 'EXPORT_DIRECTORY_INVALID' } });
  });

  it('stops when interrupted and leaves no partial file', async () => {
    const controller = new AbortController();
    controller.abort();
    const output = path.join(root, 'stopped.mp4');
    const args = [project, '--output', output];
    expect((await run('export', args, controller.signal)).code).toBe(130);
    const stopped = new AbortController();
    const running = run('export', args, stopped.signal);
    // Kator writes beside the output while it works.
    await expect
      .poll(() => fs.readdirSync(root).some((name) => name.startsWith('stopped.mp4.tmp')), {
        interval: 2,
        timeout: 10_000,
      })
      .toBe(true);
    stopped.abort();
    expect((await running).code).toBe(130);
    expect(fs.readdirSync(root).filter((name) => name.startsWith('stopped'))).toEqual([]);
    expect((await run('info', [project])).code).toBe(0);
  });
});

async function waitForExportJob(
  fetchStatus: () => Promise<{ status: string; error?: string }>,
  options: { readonly maxAttempts?: number; readonly intervalMs?: number } = {},
): Promise<{ status: string; error?: string }> {
  const maxAttempts = options.maxAttempts ?? 200;
  const intervalMs = options.intervalMs ?? 100;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const job = await fetchStatus();
    if (job.status !== 'running') return job;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`EXPORT_JOB_WAIT_TIMEOUT after ${String(maxAttempts * intervalMs)}ms`);
}

it('gives the command key no way to edit, and typed paths no use from the editor', async () => {
  const kator = await openInKator();
  try {
    const { projectId, commandKey } = readOpenProject(stateDir, project)!;
    const call = (key: string, route: string, body: unknown) =>
      fetch(`${kator.url}/api/projects/${projectId}${route}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await call(commandKey, '/commands', {})).status).toBe(403);
    expect((await call(commandKey, '/proposals/x/approve', {})).status).toBe(403);
    expect((await call('wrong', '/export', {})).status).toBe(401);
    // The editor keeps to folders it may browse, also with the fields the commands use.
    const media = { requestId: 'r', baseRevision: 'rev-0001', paths: [path.join(root, 'media')] };
    expect((await call('editor-token-for-this-test', '/media', media)).status).toBe(403);
    const target = path.join(root, 'editor.mp4');
    const reply = await call('editor-token-for-this-test', '/export', {
      baseRevision: 'rev-0001',
      outputFile: target,
    });
    expect(reply.status).toBe(202);
    const { jobId } = (await reply.json()) as { jobId: string };
    const done = await waitForExportJob(async () => {
      const job = await fetch(`${kator.url}/api/projects/${projectId}/export/${jobId}`, {
        headers: { authorization: 'Bearer editor-token-for-this-test' },
      });
      expect(job.status).toBe(200);
      return (await job.json()) as { status: string; error?: string };
    });
    expect(done.status, done.error).toBe('completed');
    expect(fs.existsSync(target)).toBe(false);
  } finally {
    await kator.stop();
  }
});

it('waits past 1s for running exports and surfaces terminal failures immediately', async () => {
  vi.useFakeTimers();
  try {
    let slowCalls = 0;
    const slowPromise = waitForExportJob(async () => {
      slowCalls += 1;
      return { status: slowCalls >= 13 ? 'completed' : 'running' };
    });
    await vi.advanceTimersByTimeAsync(1200);
    await expect(slowPromise).resolves.toEqual({ status: 'completed' });
    expect(slowCalls).toBe(13);

    let failCalls = 0;
    const failed = await waitForExportJob(async () => {
      failCalls += 1;
      return { status: 'failed', error: 'SYNTHETIC_EXPORT_FAILURE' };
    });
    expect(failed).toEqual({ status: 'failed', error: 'SYNTHETIC_EXPORT_FAILURE' });
    expect(failCalls).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it('waits for a holder that cannot be reached, then says the project is in use', async () => {
  const { manager } = openProjectFolder({ projectDir: project, stateDir });
  setTimeout(() => manager.close(), 500);
  expect((await run('info', [project])).code).toBe(0);
  const held = openProjectFolder({ projectDir: project, stateDir });
  const refused = await json('info', [project]);
  held.manager.close();
  expect(refused).toMatchObject({ code: 1, body: { error: { code: 'PROJECT_IN_USE' } } });
}, 20_000);

it('tells wrong usage apart from failure', async () => {
  const wrong: [CommandName, string[]][] = [
    ['export', []],
    ['export', [project, 'extra']],
    ['export', [project, '--nope']],
    ['export', [project, '--output', 'film.mov']],
    ['export', [project, '--overwrite']],
    ['export', [project, '--range', '9-1']],
    ['import', [project]],
    ['info', []],
    ['list', ['extra']],
  ];
  for (const [command, args] of wrong) {
    expect([args, (await run(command, args)).code]).toEqual([args, 2]);
  }
  expect((await run('info', [path.join(root, 'nothing')])).code).toBe(1);
  expect(await run('export', ['--help'])).toMatchObject({ code: 0, err: '' });
});

it('lists recent projects, including one that has moved', async () => {
  expect(await run('list', [])).toMatchObject({ code: 0, out: '' });
  const library = new ProjectLibrary({ stateDir, projectsDir: root, roots: [root] });
  library.remember(project, 'Film');
  expect((await json('list', [])).body).toMatchObject({
    projects: [{ name: 'Film', path: fs.realpathSync(project), available: true }],
  });
  fs.renameSync(project, `${project}-moved`);
  expect((await run('list', [])).out).toContain('Film (not found)');
});

it('creates, remembers and unlocks a named project with a custom stage', async () => {
  const folder = path.join(root, 'New.kator');
  for (const flags of [
    ['--width', '100'],
    ['--width', '101', '--height', '1080'],
  ])
    expect((await json('create', [folder, ...flags])).body.ok).toBe(false);
  expect(
    (await json('create', [folder, '--name', 'Film', '--width', '1080', '--height', '1920'])).body,
  ).toMatchObject({ version: 1, ok: true, name: 'Film', width: 1080, height: 1920, assets: 0 });
  expect((await json('list', [])).body.projects).toContainEqual(
    expect.objectContaining({ name: 'Film' }),
  );
  expect((await json('create', [folder])).body.ok).toBe(false);
  openProjectFolder({ projectDir: folder, stateDir }).manager.close();
});
it('creates a project from media and overrides the stage', async () => {
  const result = await json('create', [
    path.join(root, 'WithMedia'),
    '--media',
    path.join(base, 'media'),
    '--width',
    '1080',
    '--height',
    '1920',
  ]);
  expect(result.body).toMatchObject({ ok: true, width: 1080, height: 1920 });
  expect(result.body.assets).toBeGreaterThan(0);
});

it('reads live providers before a project is open', async () => {
  const token = 'library-providers-test-0123456789abcdef';
  let enabled = false;
  const handle = await startLocalServer(createDefaultServerConfig(0, token), undefined, {
    library: new ProjectLibrary({
      stateDir,
      projectsDir: root,
      roots: [],
      exportsDir: path.join(root, 'Exports'),
    }),
    providers: () => ({ availableProviders: enabled ? ['mock'] : [], providerCatalog: [] }),
    createSessionManager: () => {
      throw new Error('No project');
    },
  });
  try {
    const read = async () =>
      (
        await fetch(handle.url + '/api/library', { headers: { authorization: 'Bearer ' + token } })
      ).json();
    expect(await read()).toMatchObject({
      projectId: null,
      availableProviders: [],
      providerCatalog: [],
    });
    enabled = true;
    expect(await read()).toMatchObject({
      projectId: null,
      availableProviders: ['mock'],
      providerCatalog: [],
    });
  } finally {
    await handle.close();
  }
});
