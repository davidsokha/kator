import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import { ProjectLibrary, type OpenedLibraryProject } from './project-library.js';
import { ProjectManager } from './project/project-manager.js';
import { ProjectInUseError } from './project-lock.js';
import { createLoopbackCapabilityToken } from './security.js';
import { listUploads, removeUploads } from './upload-usage.js';
import { SessionManager } from './agent/session-manager.js';

let root: string;
let stateDir: string;
let library: ProjectLibrary;
const film = { width: 1080, height: 1920 };

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kator-menu-')));
  stateDir = path.join(root, 'state');
  library = new ProjectLibrary({
    stateDir,
    projectsDir: path.join(root, 'Projects'),
    roots: [root],
  });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** A closed project in the list, with one original and one shot. */
function project(name: string, locator = path.join(root, 'original.mp4')) {
  const { manager } = library.create({ name, ...film });
  manager.close();
  const dir = manager.projectDir;
  fs.mkdirSync(path.dirname(locator), { recursive: true });
  fs.writeFileSync(locator, 'original');
  const file = path.join(dir, 'project.json');
  const metadata = JSON.parse(fs.readFileSync(file, 'utf8')) as ProjectMetadata;
  const asset = {
    assetId: 'asset-01',
    aliasPath: 'assets/originals/original.mp4',
    locator,
    sha256: createHash('sha256').update('original').digest('hex'),
    codec: 'h264',
    duration: { ticks: '30', rateNumerator: 30, rateDenominator: 1 },
    width: 1080,
    height: 1920,
    readOnly: true,
  };
  fs.writeFileSync(file, JSON.stringify({ ...metadata, assets: [asset] }));
  fs.writeFileSync(path.join(dir, 'shots', 'title.html'), '<p>Title</p>\n');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-m', 'media');
  return dir;
}
const read = (dir: string) =>
  JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')) as ProjectMetadata;
const listed = () => library.recent().map((item) => [item.name, path.basename(item.path)]);

/** Every file below a folder, except Git's own `.git` directories, with its contents. */
function contents(dir: string): Record<string, string> {
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' });
  return Object.fromEntries(
    files
      .filter((file) => !file.split(/[\\/]/).includes('.git'))
      .filter((file) => fs.statSync(path.join(dir, file)).isFile())
      .sort()
      .map((file) => [file, fs.readFileSync(path.join(dir, file), 'utf8')]),
  );
}

it('renames a project as one revision and leaves its folder and place in the list', async () => {
  const dir = project('First');
  project('Second');
  const before = read(dir);
  await library.rename({ projectDir: dir, name: '  វីដេអូ \n ថ្មី ' });
  expect(read(dir)).toEqual({ ...before, name: 'វីដេអូ ថ្មី', activeRevision: 'rev-0002' });
  expect(listed()).toEqual([
    ['Second', 'Second'],
    ['វីដេអូ ថ្មី', 'First'],
  ]);
  // The same name again is not another revision, and the project is free to open.
  await library.rename({ projectDir: dir, name: 'វីដេអូ ថ្មី' });
  const { manager } = library.open(dir);
  expect(manager.readState().metadata.activeRevision).toBe('rev-0002');
  manager.close();
  for (const name of ['', ' \n ', 'x'.repeat(81)]) {
    await expect(library.rename({ projectDir: dir, name })).rejects.toThrow(/1 to 80/);
  }
});

it('keeps the new name when an earlier version is restored', async () => {
  const { manager } = library.open(project('Before'));
  await manager.rename({ requestId: 'r-1', baseRevision: 'rev-0001', name: 'After' });
  await manager.restoreCheckpoint('rev-0001', 'r-2', 'rev-0002');
  expect(manager.readState().metadata).toMatchObject({ name: 'After', activeRevision: 'rev-0003' });
  manager.close();
});

it('does not rename from an old revision or make a proposed edit out of date', async () => {
  const { manager } = library.open(project('Film'));
  await expect(
    manager.rename({ requestId: 'r-1', baseRevision: 'rev-0000', name: 'Other' }),
  ).rejects.toMatchObject({ code: 'STALE_REVISION' });
  const { proposalId, status } = await manager.stageProposal({
    sessionId: null,
    summary: 'Add a track',
    request: {
      requestId: 'p-1',
      projectId: manager.readState().metadata.projectId,
      baseRevision: 'rev-0001',
      actor: 'agent',
      commands: [{ kind: 'addTrack', trackId: 'v2', trackKind: 'video' }],
    },
  });
  expect(status).toBe('reviewable');
  const rename = () =>
    manager.rename({ requestId: 'r-2', baseRevision: 'rev-0001', name: 'Other' });
  await expect(rename()).rejects.toThrow(/Accept or reject/);
  expect(manager.store.getProposal(proposalId)?.status).toBe('reviewable');
  await manager.rejectProposal(proposalId, 'no');
  expect((await rename())?.metadata.name).toBe('Other');
  manager.close();
});

it('duplicates a project with its own identity, and changes nothing in the first one', async () => {
  const dir = project('Film');
  const before = contents(dir);
  const copy = await library.duplicate({ projectDir: dir, name: 'Film copy' });
  const again = await library.duplicate({ projectDir: dir, name: 'Film copy' });
  expect([copy.name, again.name]).toEqual(['Film copy', 'Film copy 2']);
  expect(contents(dir)).toEqual(before);

  const { projectId, ...source } = read(dir);
  const { projectId: copiedId, ...copied } = read(copy.path);
  expect(copied).toEqual({ ...source, name: 'Film copy', activeRevision: 'rev-0001' });
  expect(new Set([projectId, copiedId, read(again.path).projectId]).size).toBe(3);
  expect(contents(copy.path)[path.join('shots', 'title.html')]).toBe('<p>Title</p>\n');
  // Originals are linked, not copied.
  expect(Object.keys(contents(copy.path))).not.toContain('original.mp4');

  // Edits to the copy stay in the copy, also after going back to its first version.
  const { manager } = library.open(copy.path);
  await manager.rename({ requestId: 'r-1', name: 'Changed' });
  await manager.restoreCheckpoint('rev-0001', 'r-2', 'rev-0002');
  expect(contents(copy.path)[path.join('shots', 'title.html')]?.trim()).toBe('<p>Title</p>');
  manager.close();
  expect(contents(dir)).toEqual(before);
});

it('leaves nothing behind when a copy cannot be made', async () => {
  const dir = project('Film');
  fs.writeFileSync(path.join(dir, 'film.html'), 'not a film');
  await expect(library.duplicate({ projectDir: dir, name: 'Film copy' })).rejects.toThrow();
  expect(fs.readdirSync(library.projectsDir)).toEqual(['Film']);
  expect(listed()).toEqual([['Film', 'Film']]);
});

it('does not touch a project that is open somewhere else', async () => {
  const dir = project('Film');
  const { manager } = library.open(dir);
  const before = contents(dir);
  await expect(library.rename({ projectDir: dir, name: 'Other' })).rejects.toThrow(
    ProjectInUseError,
  );
  await expect(library.duplicate({ projectDir: dir, name: 'Copy' })).rejects.toThrow(
    ProjectInUseError,
  );
  expect(contents(dir)).toEqual(before);
  expect(listed()).toEqual([['Film', 'Film']]);
  manager.close();
});

it('takes a project off the list without touching its files or its uploads', async () => {
  const uploads = path.join(stateDir, 'uploads');
  const id = 'a'.repeat(64);
  const upload = path.join(uploads, id, 'clip.mp4');
  const dir = project('Film', upload);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  const headBefore = git('rev-parse', 'HEAD').trim();
  const stagedBefore = git('diff', '--cached');
  const before = contents(root);
  library.forget(dir);
  expect(listed()).toEqual([]);
  const after = contents(root);
  for (const file of Object.keys(before).filter((name) => !name.endsWith('projects.json'))) {
    expect(after[file], file).toBe(before[file]);
  }
  expect(git('rev-parse', 'HEAD').trim()).toBe(headBefore);
  expect(git('diff', '--cached')).toBe(stagedBefore);
  // Kator still knows that the project uses the upload.
  expect((await listUploads(uploads, library.recent())).uploads[0]?.usedBy).toEqual(['Film']);
  await expect(removeUploads(uploads, library.recent(), [id])).rejects.toMatchObject({
    statusCode: 409,
  });
  library.open(dir).manager.close();
  expect(listed()).toEqual([['Film', 'Film']]);
});

it('ignores nested .git internals while keeping .gitignore, project files, uploads, and git state', () => {
  const uploads = path.join(stateDir, 'uploads');
  const id = 'b'.repeat(64);
  const upload = path.join(uploads, id, 'clip.mp4');
  const dir = project('Film', upload);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  const gitignorePath = path.join(dir, '.gitignore');
  const gitignoreBody = fs.existsSync(gitignorePath)
    ? `${fs.readFileSync(gitignorePath, 'utf8')}# keep\n`
    : 'node_modules/\n';
  fs.writeFileSync(gitignorePath, gitignoreBody);
  git('add', '.gitignore');
  git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-m', 'gitignore');

  const stagedPath = path.join(dir, 'shots', 'staged.html');
  fs.writeFileSync(stagedPath, '<p>Staged</p>\n');
  git('add', stagedPath);
  const headBefore = git('rev-parse', 'HEAD').trim();
  const stagedBefore = git('diff', '--cached');

  const transientLock = path.join(dir, '.git', 'objects', 'maintenance.lock');
  fs.mkdirSync(path.dirname(transientLock), { recursive: true });
  fs.writeFileSync(transientLock, 'lock');

  const before = contents(root);
  fs.rmSync(transientLock);
  library.forget(dir);
  const after = contents(root);

  const relGitignore = path.relative(root, gitignorePath);
  const relShot = path.relative(root, path.join(dir, 'shots', 'title.html'));
  const relUpload = path.relative(root, upload);
  const relLock = path.relative(root, transientLock);

  expect(Object.keys(before)).not.toContain(relLock);
  expect(Object.keys(before).some((file) => file.split(/[\\/]/).includes('.git'))).toBe(false);
  expect(before[relGitignore]).toBe(gitignoreBody);
  expect(before[relShot]).toBe('<p>Title</p>\n');
  expect(before[relUpload]).toBe('original');
  for (const file of Object.keys(before).filter((name) => !name.endsWith('projects.json'))) {
    expect(after[file], file).toBe(before[file]);
  }
  expect(git('rev-parse', 'HEAD').trim()).toBe(headBefore);
  expect(git('diff', '--cached')).toBe(stagedBefore);
});

it('takes a missing project off the list, and never replaces a list it cannot read', () => {
  const dir = project('Gone');
  fs.renameSync(dir, `${dir} moved`);
  library.forget(dir);
  expect(listed()).toEqual([]);
  expect(fs.existsSync(path.join(`${dir} moved`, 'film.html'))).toBe(true);

  const kept = project('Kept');
  const file = path.join(stateDir, 'recent-projects.json');
  const damaged = JSON.stringify([...JSON.parse(fs.readFileSync(file, 'utf8')), { name: 'x' }]);
  fs.writeFileSync(file, damaged);
  library.forget(kept);
  const aside = fs.readdirSync(stateDir).find((name) => name.includes('.damaged-'))!;
  expect(fs.readFileSync(path.join(stateDir, aside), 'utf8')).toBe(damaged);
});

it('changes only listed projects over HTTP, and keeps the open one in the list', async () => {
  const [dir, other] = [project('Film'), project('Other')];
  const hidden = path.join(root, 'hidden');
  fs.cpSync(dir, hidden, { recursive: true });
  const opened: OpenedLibraryProject = library.open(dir);
  const token = createLoopbackCapabilityToken();
  const createSessionManager = (manager: ProjectManager) =>
    new SessionManager(manager, { adapters: [] });
  const server = await startLocalServer(
    createDefaultServerConfig(0, token),
    { projectManager: opened.manager, sessionManager: createSessionManager(opened.manager) },
    { library, createSessionManager },
  );
  const post = async (action: string, body: unknown, key = token) => {
    const response = await fetch(`${server.url}/api/library/${action}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  try {
    for (const action of ['rename', 'duplicate', 'remove']) {
      expect((await post(action, { path: hidden, name: 'X' })).status).toBe(404);
      expect((await post(action, { path: other, name: 'X' }, 'wrong')).status).toBe(401);
    }
    expect(read(hidden).name).toBe('Film');
    expect((await post('remove', { path: dir })).status).toBe(409);
    // The open project needs the revision the person saw.
    expect((await post('rename', { path: dir, name: 'New' })).status).toBe(409);
    const renamed = await post('rename', { path: dir, name: 'New', baseRevision: 'rev-0001' });
    expect(renamed.body).toMatchObject({ result: { metadata: { name: 'New' } } });
    expect((await post('rename', { path: other, name: 'Else' })).body).toEqual({ result: null });
    expect((await post('duplicate', { path: dir, name: 'New copy' })).body).toMatchObject({
      name: 'New copy',
    });
    expect((await post('remove', { path: other })).status).toBe(200);
    expect(listed()).toEqual([
      ['New copy', 'New copy'],
      ['New', 'Film'],
    ]);
    expect(fs.existsSync(path.join(other, 'film.html'))).toBe(true);
  } finally {
    await server.close();
    opened.manager.close();
  }
});
