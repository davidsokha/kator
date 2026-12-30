import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ProjectLibrary, listFolder, resolveBrowsable, windowsDrives } from './project-library.js';

let root: string;
let library: ProjectLibrary;
const stateDir = () => path.join(root, 'state');
const listFile = () => path.join(stateDir(), 'recent-projects.json');
const names = () => library.recent().map((item) => item.name);
const kept = () => fs.readdirSync(stateDir()).filter((name) => name.includes('.damaged-'));
const remember = (name: string) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  library.remember(dir, name);
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-library-'));
  library = new ProjectLibrary({
    stateDir: stateDir(),
    projectsDir: path.join(root, 'projects'),
    roots: [root],
  });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it('lists recent projects without a warning, also before the first one', () => {
  expect(library.recentDamaged()).toBe(false);
  remember('A');
  remember('B');
  expect(names()).toEqual(['B', 'A']);
  expect(library.recentDamaged()).toBe(false);
  expect(kept()).toEqual([]);
});

it('keeps a copy of a damaged list before starting a new one', () => {
  remember('A');
  const damaged = fs.readFileSync(listFile(), 'utf8').slice(0, -5);
  fs.writeFileSync(listFile(), damaged);
  expect(names()).toEqual([]);
  expect(library.recentDamaged()).toBe(true);
  remember('B');
  expect(names()).toEqual(['B']);
  expect(kept()).toHaveLength(1);
  expect(fs.readFileSync(path.join(stateDir(), kept()[0]!), 'utf8')).toBe(damaged);
});

it('keeps the projects it can read when one entry is damaged', () => {
  remember('A');
  const list = JSON.parse(fs.readFileSync(listFile(), 'utf8')) as unknown[];
  fs.writeFileSync(listFile(), JSON.stringify([...list, { name: 'broken' }]));
  expect(library.recentDamaged()).toBe(true);
  remember('B');
  expect(names()).toEqual(['B', 'A']);
  expect(kept()).toHaveLength(1);
});

it('never replaces a list it cannot open, and still opens the project', () => {
  fs.mkdirSync(listFile(), { recursive: true });
  remember('A');
  expect(library.recentDamaged()).toBe(true);
  expect(fs.statSync(listFile()).isDirectory()).toBe(true);
});

it('finds the other Windows drives and skips one that does not answer', async () => {
  const isFolder = (drive: string) =>
    drive === 'Z:\\'
      ? new Promise<boolean>(() => {})
      : drive === 'E:\\'
        ? Promise.resolve(true)
        : Promise.reject(new Error('ENOENT'));
  const env = { SystemDrive: 'C:' };
  expect(await windowsDrives(env, 'win32', isFolder, 20)).toEqual(['E:\\']);
  // The system drive is reached through the home folder only.
  expect(await windowsDrives(env, 'win32', () => Promise.resolve(true), 20)).not.toContain('C:\\');
  expect(await windowsDrives(env, 'linux', isFolder, 20)).toEqual([]);
  expect(
    await windowsDrives({ ...env, KATOR_MEDIA_ROOTS: 'D:\\Only' }, 'win32', isFolder, 20),
  ).toEqual([]);
});

it('offers a drive plugged in later, and still refuses its hidden folders', async () => {
  const drive = path.join(root, 'drive');
  fs.mkdirSync(path.join(drive, '.secret'), { recursive: true });
  fs.mkdirSync(path.join(drive, '$RECYCLE.BIN'));
  fs.mkdirSync(path.join(drive, 'Footage'));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  let found: string[] = [];
  const browsing = new ProjectLibrary({
    stateDir: stateDir(),
    roots: [home],
    findDrives: () => Promise.resolve(found),
  });
  expect(() => resolveBrowsable(drive, browsing.roots)).toThrow();
  found = [fs.realpathSync(drive)];
  await browsing.refreshDrives();
  const listing = listFolder(drive, browsing.roots);
  expect(listing.entries.map((entry) => entry.name)).toEqual(['Footage']);
  expect(listing.roots).toHaveLength(2);
  expect(() => resolveBrowsable(path.join(drive, '.secret'), browsing.roots)).toThrow();
});

const makeProject = (name: string) => {
  const { manager } = library.create({ name, width: 1920, height: 1080 });
  library.remember(manager.projectDir, name);
  return manager;
};

it('deletes a project folder that holds only what Kator made', () => {
  const manager = makeProject('Mine');
  manager.close();
  const made = path.join(manager.projectDir, 'media', 'kator');
  fs.mkdirSync(made, { recursive: true });
  fs.writeFileSync(path.join(made, 'voice.wav'), 'made');
  library.delete(manager.projectDir);
  expect(fs.existsSync(manager.projectDir)).toBe(false);
  expect(names()).toEqual([]);
});

it('keeps every file a person put in a deleted project folder', () => {
  const manager = makeProject('Mine');
  manager.close();
  const dir = manager.projectDir;
  const own = ['original.mp4', 'media/holiday.mp4', 'shots/notes.txt', 'exports/final.mp4'];
  for (const file of own) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), file);
  }
  fs.writeFileSync(path.join(dir, 'shots', 'title.html'), 'made');
  library.delete(dir);
  for (const file of own) expect(fs.readFileSync(path.join(dir, file), 'utf8')).toBe(file);
  expect(fs.readdirSync(dir).sort()).toEqual(['exports', 'media', 'original.mp4', 'shots']);
  expect(fs.readdirSync(path.join(dir, 'shots'))).toEqual(['notes.txt']);
  expect(names()).toEqual([]);
});

it('refuses to delete a project that is open elsewhere', () => {
  const manager = makeProject('Mine');
  const before = fs.readdirSync(manager.projectDir);
  expect(() => library.delete(manager.projectDir)).toThrow(/already open/);
  expect(fs.readdirSync(manager.projectDir)).toEqual(before);
  expect(names()).toEqual(['Mine']);
  manager.close();
});

it('keeps the sounds and clips that a copy of the deleted project still uses', () => {
  const first = makeProject('First');
  const copy = makeProject('Copy');
  first.close();
  copy.close();
  const voice = path.join(first.projectDir, 'media', 'kator', 'voice.wav');
  fs.mkdirSync(path.dirname(voice), { recursive: true });
  fs.writeFileSync(voice, 'made');
  const file = path.join(copy.projectDir, 'project.json');
  const metadata = JSON.parse(fs.readFileSync(file, 'utf8')) as object;
  fs.writeFileSync(file, JSON.stringify({ ...metadata, assets: [{ locator: voice }] }));
  library.delete(first.projectDir);
  expect(fs.existsSync(voice)).toBe(true);
  expect(fs.existsSync(path.join(first.projectDir, 'project.json'))).toBe(false);
});

it.skipIf(process.platform === 'win32')('does not follow links when deleting a project', () => {
  const manager = makeProject('Mine');
  manager.close();
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(outside, 'kator'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'kator', 'mine.html'), 'mine');
  fs.rmSync(path.join(manager.projectDir, 'shots'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'kator'), path.join(manager.projectDir, 'shots'));
  fs.symlinkSync(outside, path.join(manager.projectDir, 'media'));
  library.delete(manager.projectDir);
  expect(fs.readFileSync(path.join(outside, 'kator', 'mine.html'), 'utf8')).toBe('mine');
});
