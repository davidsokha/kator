import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseFilmComposition } from '@kator/core';
import { probeFileForImport, sha256FileContents } from './media-import.js';
import { locateMedia } from './project/locate-media.js';
import { keepSoundEffect } from './sound-effects.js';
import {
  ProjectLaunchError,
  assertNewProjectTarget,
  createEmptyProject,
  createProjectFromMedia,
  openExistingProject,
  resolveStateDir,
  runtimeDirFor,
  writeConnectionFile,
} from './project-launch.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

let scratch: string;
beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-launch-test-'));
});
afterEach(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('state folder', () => {
  it('honours an override, then the platform convention', () => {
    expect(resolveStateDir({ KATOR_STATE_DIR: '/x/state' }, 'linux', '/home/u')).toBe(
      path.resolve('/x/state'),
    );
    expect(resolveStateDir({ XDG_STATE_HOME: '/xdg' }, 'linux', '/home/u')).toBe(
      path.join('/xdg', 'kator'),
    );
    expect(resolveStateDir({}, 'linux', '/home/u')).toBe(
      path.join('/home/u', '.local', 'state', 'kator'),
    );
    expect(resolveStateDir({}, 'darwin', '/Users/u')).toBe(
      path.join('/Users/u', 'Library', 'Application Support', 'Kator'),
    );
    expect(resolveStateDir({ LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\U')).toBe(
      path.join('C:\\L', 'Kator'),
    );
  });

  it('keeps runtime state separate for copies of the same project', () => {
    const a = path.join(scratch, 'a');
    const b = path.join(scratch, 'b');
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    expect(runtimeDirFor('/s', 'proj-1', a)).toBe(runtimeDirFor('/s', 'proj-1', a));
    expect(runtimeDirFor('/s', 'proj-1', a)).not.toBe(runtimeDirFor('/s', 'proj-1', b));
  });
});

describe('new project target', () => {
  it('accepts a new or empty folder and refuses anything else', () => {
    expect(() => assertNewProjectTarget(path.join(scratch, 'new'))).not.toThrow();
    fs.mkdirSync(path.join(scratch, 'empty'));
    expect(() => assertNewProjectTarget(path.join(scratch, 'empty'))).not.toThrow();

    fs.mkdirSync(path.join(scratch, 'used'));
    fs.writeFileSync(path.join(scratch, 'used', 'notes.txt'), 'keep me');
    expect(() => assertNewProjectTarget(path.join(scratch, 'used'))).toThrow(ProjectLaunchError);
    expect(fs.readFileSync(path.join(scratch, 'used', 'notes.txt'), 'utf8')).toBe('keep me');

    fs.writeFileSync(path.join(scratch, 'file'), '');
    expect(() => assertNewProjectTarget(path.join(scratch, 'file'))).toThrow(ProjectLaunchError);
  });
});

describe('connection file', () => {
  it.skipIf(process.platform === 'win32')('is readable only by the owner', () => {
    const file = writeConnectionFile(scratch, {
      serverUrl: 'http://127.0.0.1:4173',
      projectId: 'proj-1',
      token: 'secret-token',
    });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
      serverUrl: 'http://127.0.0.1:4173',
      projectId: 'proj-1',
      token: 'secret-token',
    });
  });
});

describe.skipIf(!hasFfmpeg())('creating and reopening a project from real media', () => {
  let mediaDir: string;
  let stateDir: string;

  const ffmpeg = (args: string[]) =>
    execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'ignore' });

  beforeEach(() => {
    mediaDir = path.join(scratch, 'media files');
    stateDir = path.join(scratch, 'state');
    fs.mkdirSync(mediaDir);
    const color = (c: string, rate: string, seconds: string) => [
      '-f',
      'lavfi',
      '-i',
      `color=c=${c}:s=160x90:r=${rate}:d=${seconds}`,
      '-pix_fmt',
      'yuv420p',
    ];
    ffmpeg([...color('red', '30000/1001', '2'), path.join(mediaDir, 'a_first.mp4')]);
    ffmpeg([...color('blue', '24', '1'), path.join(mediaDir, 'b_second.mp4')]);
    ffmpeg([...color('green', '1', '1'), '-frames:v', '1', path.join(mediaDir, 'c still.png')]);
    ffmpeg(['-f', 'lavfi', '-i', 'sine=d=1', path.join(mediaDir, 'd_music.wav')]);
    fs.writeFileSync(path.join(mediaDir, 'e_broken.mp4'), 'not a video');
    fs.writeFileSync(path.join(mediaDir, 'notes.txt'), 'ignored');
  });

  it('links originals in place and lays visual media end to end at the first video rate', () => {
    const before = fs
      .readdirSync(mediaDir)
      .map((name) => [name, sha256FileContents(path.join(mediaDir, name))]);
    const projectDir = path.join(scratch, 'My Film.kator');
    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    try {
      expect(created.skipped).toBe(1);
      expect(created.metadata.name).toBe('My Film');
      expect(created.metadata.defaultTimebase).toEqual({
        rateNumerator: 30000,
        rateDenominator: 1001,
      });
      expect(created.metadata.assets.map((a) => path.basename(a.locator))).toEqual([
        'a_first.mp4',
        'b_second.mp4',
        'c still.png',
        'd_music.wav',
      ]);
      expect(created.metadata.assets.every((a) => a.readOnly)).toBe(true);

      const film = parseFilmComposition(
        fs.readFileSync(path.join(projectDir, 'film.html'), 'utf8'),
        created.metadata.defaultTimebase,
      );
      const clips = film.tracks.flatMap((track) => track.clips);
      // Two videos and the still; audio is registered but not placed yet.
      expect(clips.map((clip) => clip.id)).toEqual(['clip-01', 'clip-02', 'clip-03']);
      // 2 s at 29.97 is 59 whole frames (59.94 floored); 1 s at 24 fps is 29 frames at 29.97.
      expect(clips.map((clip) => clip.at.ticks)).toEqual(['0', '59', '88']);

      // No media was copied into the project folder, and originals are untouched.
      const projectFiles = execFileSync('git', ['ls-files'], { cwd: projectDir, encoding: 'utf8' });
      expect(projectFiles.trim().split('\n').sort()).toEqual([
        '.gitignore',
        'film.html',
        'project.json',
      ]);
      expect(
        fs
          .readdirSync(mediaDir)
          .map((name) => [name, sha256FileContents(path.join(mediaDir, name))]),
      ).toEqual(before);
      // Runtime state lives outside the project folder.
      expect(created.runtimeDir.startsWith(stateDir)).toBe(true);
      expect(fs.existsSync(path.join(projectDir, 'runtime.sqlite'))).toBe(false);
    } finally {
      created.manager.close();
    }

    const reopened = openExistingProject({ projectDir, stateDir });
    try {
      expect(reopened.metadata.projectId).toBe(created.metadata.projectId);
      expect(reopened.runtimeDir).toBe(created.runtimeDir);
      expect(reopened.originals).toEqual({ available: 4, missing: 0, changed: 0 });
      expect(reopened.unreconciled).toBe(0);
    } finally {
      reopened.manager.close();
    }

    // Media moved away or changed is reported, and the project still opens.
    fs.renameSync(path.join(mediaDir, 'b_second.mp4'), path.join(scratch, 'moved.mp4'));
    fs.appendFileSync(path.join(mediaDir, 'd_music.wav'), 'x');
    const afterChange = openExistingProject({ projectDir, stateDir });
    try {
      expect(afterChange.originals).toEqual({ available: 2, missing: 1, changed: 1 });
    } finally {
      afterChange.manager.close();
    }
  });

  it('finds media inside a project folder that was moved, and records where it is', async () => {
    const first = path.join(scratch, 'Before');
    const started = createProjectFromMedia({ projectDir: first, mediaDir, stateDir });
    // Two files kept in the project, one of them made by Kator, and two that stay outside.
    const inside = path.join(first, 'media', 'b_second.mp4');
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.copyFileSync(path.join(mediaDir, 'b_second.mp4'), inside);
    const sound = await keepSoundEffect('pop', started.manager.madeMediaDir);
    const probed = (await probeFileForImport(sound))!;
    await started.manager.importMedia({
      requestId: 'sound',
      assets: [{ ...probed, name: 'pop.wav' }],
    });
    started.manager.close();
    const json = path.join(first, 'project.json');
    const outside = path.join(mediaDir, 'b_second.mp4');
    const text = fs
      .readFileSync(json, 'utf8')
      .replace(JSON.stringify(outside), JSON.stringify(inside));
    fs.writeFileSync(json, text);

    const projectDir = path.join(scratch, 'Moved', 'រឿង After');
    fs.mkdirSync(path.dirname(projectDir));
    fs.renameSync(first, projectDir);
    const moved = openExistingProject({ projectDir, stateDir });
    try {
      expect(moved.originals).toEqual({ available: 5, missing: 0, changed: 0 });
      const { metadata } = moved.manager.readState();
      expect(metadata.assets.filter((a) => a.locator.startsWith(projectDir))).toHaveLength(2);
      // Opening writes nothing; the next saved change does.
      expect(fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8')).toBe(text);
      await moved.manager.applyHumanEdit({
        projectId: metadata.projectId,
        baseRevision: metadata.activeRevision,
        requestId: 'mark',
        actor: 'human',
        commands: [{ kind: 'setStage', width: 640, height: 360 }],
      });
      expect(fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8')).not.toContain(
        JSON.stringify(first).slice(1, -1) + path.sep,
      );
    } finally {
      moved.manager.close();
    }

    // Another file at the same place is reported, not taken for the original.
    fs.appendFileSync(path.join(projectDir, 'media', 'b_second.mp4'), 'x');
    const changed = openExistingProject({ projectDir, stateDir });
    changed.manager.close();
    expect(changed.originals).toEqual({ available: 4, missing: 0, changed: 1 });
  });

  it('looks for moved media only by its folders, and only inside the project', () => {
    const projectDir = path.join(scratch, 'Folder');
    fs.mkdirSync(path.join(projectDir, 'media', 'day 1'), { recursive: true });
    for (const name of ['clip.mp4', 'media/clip.mp4', 'media/day 1/clip.mp4'])
      fs.writeFileSync(path.join(projectDir, name), name);
    const inProject = (name: string) => path.join(projectDir, name);
    expect(locateMedia(projectDir, '/gone/Film/media/day 1/clip.mp4')).toBe(
      inProject('media/day 1/clip.mp4'),
    );
    expect(locateMedia(projectDir, 'D:\\Work\\Film\\media\\clip.mp4')).toBe(
      inProject('media/clip.mp4'),
    );
    // The same name alone proves nothing.
    expect(locateMedia(projectDir, '/gone/Videos/clip.mp4')).toBe('/gone/Videos/clip.mp4');
    fs.writeFileSync(path.join(scratch, 'secret.mp4'), 'x');
    fs.symlinkSync(scratch, inProject('out'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(locateMedia(projectDir, '/gone/out/secret.mp4')).toBe('/gone/out/secret.mp4');
    expect(locateMedia(projectDir, '/gone/x/../secret.mp4')).toBe('/gone/x/../secret.mp4');
    const present = path.join(mediaDir, 'b_second.mp4');
    expect(locateMedia(projectDir, present)).toBe(present);
  });

  it('refuses to create a project over an existing one or without visual media', () => {
    const projectDir = path.join(scratch, 'Film');
    createProjectFromMedia({ projectDir, mediaDir, stateDir }).manager.close();
    const projectJson = fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8');
    expect(() => createProjectFromMedia({ projectDir, mediaDir, stateDir })).toThrow(
      ProjectLaunchError,
    );
    expect(fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8')).toBe(projectJson);

    const audioOnly = path.join(scratch, 'audio only');
    fs.mkdirSync(audioOnly);
    fs.copyFileSync(path.join(mediaDir, 'd_music.wav'), path.join(audioOnly, 'music.wav'));
    expect(() =>
      createProjectFromMedia({
        projectDir: path.join(scratch, 'Other'),
        mediaDir: audioOnly,
        stateDir,
      }),
    ).toThrow(/No supported video or image/);
    expect(fs.existsSync(path.join(scratch, 'Other'))).toBe(false);
  });
});

it('creates an empty 1080p project at 30 fps', () => {
  const created = createEmptyProject({
    stateDir: path.join(scratch, 'state'),
    projectDir: path.join(scratch, 'Empty.kator'),
  });
  try {
    expect(created.manager.readState()).toMatchObject({
      metadata: {
        name: 'Empty',
        assets: [],
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
      },
      document: { width: 1920, height: 1080 },
    });
  } finally {
    created.manager.close();
  }
});
