import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ProjectLibrary } from './project-library.js';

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
  library = new ProjectLibrary({ stateDir: stateDir(), roots: [root] });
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
