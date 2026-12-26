import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { commandMayCall } from './command-access.js';
import { openExistingProject } from './project-launch.js';
import { ProjectLibrary } from './project-library.js';
import { ProjectInUseError, ProjectLock, readOpenProject } from './project-lock.js';

let root: string;
let stateDir: string;
let projectDir: string;
const record = { serverUrl: 'http://127.0.0.1:4173', projectId: 'proj-1', commandKey: 'key' };
const files = () => fs.readdirSync(path.join(stateDir, 'open-projects'));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-lock-'));
  stateDir = path.join(root, 'state');
  projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it('keeps a project to one holder, and lets the next one in after release', () => {
  const lock = ProjectLock.acquire(stateDir, projectDir);
  expect(() => ProjectLock.acquire(stateDir, projectDir)).toThrow(ProjectInUseError);
  const other = path.join(root, 'other');
  fs.mkdirSync(other);
  ProjectLock.acquire(stateDir, other).release();
  lock.release();
  lock.release();
  ProjectLock.acquire(stateDir, projectDir).release();
});

it('sees through a link to the same folder', () => {
  const link = path.join(root, 'link');
  fs.symlinkSync(projectDir, link, 'junction');
  const lock = ProjectLock.acquire(stateDir, projectDir);
  expect(() => ProjectLock.acquire(stateDir, link)).toThrow(ProjectInUseError);
  lock.release();
});

it('publishes where the project is open, only while it is open', () => {
  const lock = ProjectLock.acquire(stateDir, projectDir);
  expect(readOpenProject(stateDir, projectDir)).toBeNull();
  lock.publish(record);
  expect(readOpenProject(stateDir, projectDir)).toMatchObject({ ...record, pid: process.pid });
  if (process.platform !== 'win32') {
    const file = files().find((name) => name.endsWith('.json'))!;
    expect(fs.statSync(path.join(stateDir, 'open-projects', file)).mode & 0o777).toBe(0o600);
  }
  lock.release();
  expect(readOpenProject(stateDir, projectDir)).toBeNull();
  lock.publish(record);
  expect(readOpenProject(stateDir, projectDir)).toBeNull();
});

it('never sends the key to an address outside this computer', () => {
  const lock = ProjectLock.acquire(stateDir, projectDir);
  for (const serverUrl of ['http://example.com:80', 'http://127.0.0.1:80@example.com:80', 'x']) {
    lock.publish({ ...record, serverUrl });
    expect(readOpenProject(stateDir, projectDir)).toBeNull();
  }
  lock.release();
});

it('recovers when the process holding the project is killed', async () => {
  // Creates the lock file, whose name this test does not need to know.
  ProjectLock.acquire(stateDir, projectDir).release();
  const lockFile = path.join(stateDir, 'open-projects', files()[0]!);
  const holder = spawn(
    process.execPath,
    [
      '-e',
      `const { DatabaseSync } = require('node:sqlite');
       globalThis.db = new DatabaseSync(process.argv[1]);
       db.exec('BEGIN EXCLUSIVE');
       console.log('locked');
       setInterval(() => {}, 1000);`,
      lockFile,
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  try {
    await once(holder.stdout, 'data');
    fs.writeFileSync(
      lockFile.replace('.sqlite', '.json'),
      JSON.stringify({ version: 1, ...record }),
    );
    expect(() => ProjectLock.acquire(stateDir, projectDir)).toThrow(ProjectInUseError);
    expect(readOpenProject(stateDir, projectDir)).toMatchObject(record);
  } finally {
    holder.kill('SIGKILL');
    await once(holder, 'exit');
  }
  const lock = ProjectLock.acquire(stateDir, projectDir, 2000);
  expect(readOpenProject(stateDir, projectDir)).toBeNull();
  lock.release();
});

it('refuses to open a project twice until the first one is closed', () => {
  const library = new ProjectLibrary({ stateDir, projectsDir: root, roots: [root] });
  const first = library.create({ name: 'Film', width: 1080, height: 1920 });
  const dir = first.manager.projectDir;
  expect(() => library.open(dir)).toThrow(ProjectInUseError);
  first.manager.close();
  const second = openExistingProject({ projectDir: dir, stateDir });
  expect(() => library.open(dir)).toThrow(ProjectInUseError);
  second.manager.close();
  // A project that fails to open must not stay locked.
  const json = path.join(dir, 'project.json');
  const saved = fs.readFileSync(json, 'utf8');
  fs.writeFileSync(json, saved.replace('"schemaVersion": 1', '"schemaVersion": 99'));
  expect(() => library.open(dir)).toThrow(/schemaVersion/);
  fs.writeFileSync(json, saved);
  library.open(dir).manager.close();
});

it('numbers the name of a new project like its folder', () => {
  const library = new ProjectLibrary({ stateDir, projectsDir: root, roots: [root] });
  const made = ['Reel', 'Reel'].map((name) => library.create({ name, width: 1080, height: 1920 }));
  for (const { manager } of made) manager.close();
  expect(made.map(({ metadata }) => metadata.name)).toEqual(['Reel', 'Reel 2']);
  expect(library.recent().map((item) => [item.name, path.basename(item.path)])).toEqual([
    ['Reel 2', 'Reel 2'],
    ['Reel', 'Reel'],
  ]);
});

it('lets the command key reach only what the commands need', () => {
  const on = (method: string, route: string) => commandMayCall(method, `/api/projects/p-1${route}`);
  expect(on('GET', '/info')).toBe(true);
  expect(on('POST', '/media')).toBe(true);
  expect(on('POST', '/export')).toBe(true);
  expect(on('GET', '/export/exp-1')).toBe(true);
  expect(on('POST', '/export/exp-1/cancel')).toBe(true);
  for (const route of ['', '/commands', '/proposals/x/approve', '/checkpoints/x/restore']) {
    expect(on('POST', route)).toBe(false);
  }
  expect(on('GET', '')).toBe(false);
  expect(on('GET', '/export')).toBe(false);
  for (const action of ['open', 'rename', 'duplicate', 'remove']) {
    expect(commandMayCall('POST', `/api/library/${action}`)).toBe(false);
  }
  expect(commandMayCall('GET', '/api/library/files')).toBe(false);
  expect(commandMayCall('GET', '/health')).toBe(false);
});
