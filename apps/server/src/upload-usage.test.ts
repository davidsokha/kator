import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listUploads, recordUploadUse, removeUploads } from './upload-usage.js';

let root: string;
let uploads: string;
const id = (char: string) => char.repeat(64);

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kator-usage-')));
  uploads = path.join(root, 'uploads');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function store(char: string, bytes = 4): string {
  const file = path.join(uploads, id(char), `${char}.mp4`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x'.repeat(bytes), { mode: 0o444 });
  return file;
}

function project(name: string, locators: readonly string[]) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'project.json'),
    JSON.stringify({ assets: locators.map((locator) => ({ locator })) }),
  );
  return { path: dir, name };
}

describe('upload usage', () => {
  it('lists sizes and users, and removes only unused read-only copies', async () => {
    const a = store('a', 10);
    const b = store('b', 5);
    const one = project('One', [a.toUpperCase()]);
    expect(await listUploads(uploads, [one])).toEqual({
      totalBytes: 15,
      uploads: [
        { id: id('a'), name: 'a.mp4', sizeBytes: 10, usedBy: ['One'], missingProjects: [] },
        { id: id('b'), name: 'b.mp4', sizeBytes: 5, usedBy: [], missingProjects: [] },
      ],
    });
    // One used copy in the request means nothing is removed.
    await expect(removeUploads(uploads, [one], [id('a'), id('b')])).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(fs.existsSync(b)).toBe(true);
    expect((await removeUploads(uploads, [one], [id('b')])).totalBytes).toBe(10);
    expect(fs.existsSync(path.dirname(b))).toBe(false);
    expect(fs.existsSync(a)).toBe(true);
  });

  it('remembers projects that left the recent list and notices use added since listing', async () => {
    const a = store('a');
    const one = project('One', [a]);
    recordUploadUse(uploads, one);
    await expect(removeUploads(uploads, [], [id('a')])).rejects.toMatchObject({ statusCode: 409 });

    const b = store('b');
    const two = project('Two', []);
    expect((await listUploads(uploads, [two])).uploads[1]).toMatchObject({ usedBy: [] });
    project('Two', [b]);
    await expect(removeUploads(uploads, [two], [id('b')])).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('names a missing project, and allows removal', async () => {
    const one = project('One', [store('a')]);
    recordUploadUse(uploads, one);
    fs.rmSync(one.path, { recursive: true });
    expect((await listUploads(uploads, [one])).uploads[0]).toMatchObject({
      usedBy: [],
      missingProjects: ['One'],
    });
    expect(await removeUploads(uploads, [one], [id('a')])).toEqual({ uploads: [], totalBytes: 0 });
  });

  it('removes nothing when a project or the record cannot be read', async () => {
    const a = store('a');
    const broken = project('Broken', []);
    fs.writeFileSync(path.join(broken.path, 'project.json'), '{');
    await expect(removeUploads(uploads, [broken], [id('a')])).rejects.toMatchObject({
      statusCode: 409,
    });
    fs.writeFileSync(path.join(uploads, 'usage.json'), '{"schema":2}');
    await expect(listUploads(uploads, [])).rejects.toThrow();
    await expect(removeUploads(uploads, [], [id('a')])).rejects.toThrow();
    expect(fs.existsSync(a)).toBe(true);
  });

  it('refuses ids that are not uploads and leaves files Kator did not store', async () => {
    for (const ids of [[], ['..'], ['.incoming'], [id('A')]]) {
      await expect(removeUploads(uploads, [], ids)).rejects.toMatchObject({ statusCode: 400 });
    }
    const a = store('a');
    const note = path.join(path.dirname(a), 'note.txt');
    fs.writeFileSync(note, 'mine');
    await removeUploads(uploads, [], [id('a')]);
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.existsSync(note)).toBe(true);
  });
});
