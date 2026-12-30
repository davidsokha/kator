import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createRationalTime, renderTemplateShot, TEMPLATE_DURATION_ATTR } from '@kator/core';
import { FRAMES_CACHE_MARKER, MediaFrameService } from './media-frames.js';
import { projectCover, projectDetails } from './project-cover.js';

let root: string;
let project: string;
let frames: MediaFrameService;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-cover-'));
  // Red for two seconds, then blue; and a green picture.
  const color = (name: string, seconds: number) => [
    '-f',
    'lavfi',
    '-i',
    `color=c=${name}:s=320x180:r=10:d=${String(seconds)}`,
  ];
  const run = (args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
  const joined = ['-filter_complex', '[0][1]concat=n=2', '-pix_fmt', 'yuv420p'];
  run([...color('red', 2), ...color('blue', 2), ...joined, path.join(root, 'clip.mp4')]);
  run([...color('green', 1), '-frames:v', '1', path.join(root, 'logo.png')]);
  frames = new MediaFrameService({ cacheDir: path.join(root, 'covers') });
});
afterAll(() => {
  frames.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const asset = (name: string, seconds: number) => ({
  assetId: name.replace('.', '-'),
  aliasPath: `assets/originals/${name}`,
  locator: path.join(root, name),
  sha256: '0'.repeat(64),
  duration: createRationalTime(String(seconds * 10), 10, 1),
  codec: 'h264',
  readOnly: true,
});

const VIDEO = 'src="assets/originals/clip.mp4';
const LOGO = 'src="assets/originals/logo.png';

function write(
  tracks: string,
  assets = [asset('clip.mp4', 4), asset('logo.png', 1)],
  stage = [1080, 1920],
) {
  fs.writeFileSync(
    path.join(project, 'project.json'),
    JSON.stringify({ defaultTimebase: { rateNumerator: 10, rateDenominator: 1 }, assets }),
  );
  fs.writeFileSync(
    path.join(project, 'film.html'),
    `<html><head><meta name="viewport" content="width=${String(stage[0])}, height=${String(stage[1])}"></head><body>${tracks}</body></html>`,
  );
}

beforeEach(() => {
  project = fs.mkdtempSync(path.join(root, 'project-'));
});

/** The main colour of a cover, or null without a picture. */
async function coverColor(): Promise<string | null> {
  const cover = await projectCover(project, frames);
  expect(cover).not.toBeNull();
  if (!cover?.image) return null;
  const [r = 0, g = 0, b = 0] = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', 'pipe:0', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { input: Buffer.from(cover.image.split(',')[1]!, 'base64') },
  );
  return r > g && r > b ? 'red' : b > g ? 'blue' : 'green';
}

it('shows the part of the video that the first clip plays', async () => {
  write(`<section id="v1">
    <video id="late" ${VIDEO}#t=0,1" at="3"></video>
    <video id="first" ${VIDEO}#t=2.5,3.5" at="0"></video></section>
    <section id="v2"><img id="logo" ${LOGO}#t=0,1" at="0"></section>`);
  expect(await coverColor()).toBe('blue');
  expect(fs.existsSync(path.join(root, 'covers', FRAMES_CACHE_MARKER))).toBe(true);
  // Nothing is written into the project.
  expect(fs.readdirSync(project).sort()).toEqual(['film.html', 'project.json']);
});

it('looks for the first picture inside a group too', async () => {
  write(`<section id="v2"><iframe id="card" src="kator:group#t=0.5,1" at="0"></iframe></section>
    <section data-kator-group="card" data-kator-track="v3">
    <video id="first" ${VIDEO}#t=2,4" at="0"></video></section>`);
  expect(await coverColor()).toBe('blue');
});

it('skips hidden tracks and originals that are gone', async () => {
  const logo = `<section id="v2"><img id="logo" ${LOGO}#t=0,1" at="1"></section>`;
  const video = `<video id="a" ${VIDEO}#t=0,1" at="0"></video></section>${logo}`;
  write(`<section id="v1" hidden="true">${video}`);
  expect(await coverColor()).toBe('green');
  write(`<section id="v1">${video}`, [
    { ...asset('clip.mp4', 4), locator: path.join(root, 'gone.mp4') },
    asset('logo.png', 1),
  ]);
  expect(await coverColor()).toBe('green');
});

it('uses imported media before anything is placed, and has no picture without media', async () => {
  write('<section id="v1"></section>');
  expect(await coverColor()).toBe('red');
  write('<section id="v1"></section>', []);
  expect(await coverColor()).toBeNull();
});

it('gives the shape and length of a project, read again when they change', async () => {
  const clip = (at: number) => `<video id="a" ${VIDEO}#t=0,2" at="${String(at)}"></video>`;
  write(`<section id="v1">${clip(1)}</section>`);
  expect(await projectDetails(project)).toEqual({ width: 1080, height: 1920, durationSeconds: 3 });
  const tall = (await projectCover(project, frames))!.image;
  write(`<section id="v1">${clip(0)}</section>`, undefined, [1080, 1080]);
  expect(await projectDetails(project)).toEqual({ width: 1080, height: 1080, durationSeconds: 2 });
  expect((await projectCover(project, frames))!.image).not.toBe(tall);
});

it('gives nothing for a project it cannot read', async () => {
  expect(await projectCover(project, frames)).toBeNull();
  expect(await projectDetails(project)).toBeNull();
  write('');
  fs.writeFileSync(path.join(project, 'project.json'), '{');
  expect(await projectCover(project, frames)).toBeNull();
});

it('fills the shape of the project from a tall picture, mostly from its upper part', async () => {
  const tall = path.join(root, 'tall.png');
  // Red from a quarter to half of the height, blue elsewhere.
  const drawn = 'color=c=blue:s=180x320,drawbox=x=0:y=80:w=180:h=80:color=red:t=fill';
  const one = ['-frames:v', '1'];
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', drawn, ...one, tall]);
  write('<section id="v1"></section>', [asset('tall.png', 1)], [1920, 1080]);
  const cover = await projectCover(project, frames);
  const jpeg = path.join(project, 'cover.jpg');
  fs.writeFileSync(jpeg, Buffer.from(cover!.image!.split(',')[1]!, 'base64'));
  const size = ['-show_entries', 'stream=width,height', '-of', 'csv=p=0'];
  expect(execFileSync('ffprobe', ['-v', 'error', ...size, jpeg], { encoding: 'utf8' }).trim()).toBe(
    '480,270',
  );
  expect(await coverColor()).toBe('red');
});

it('renders a cover frame for projects built only from templates and shapes', async () => {
  fs.mkdirSync(path.join(project, 'shots'), { recursive: true });
  fs.writeFileSync(
    path.join(project, 'shots', 'bg.html'),
    renderTemplateShot('shape', 1, {
      shape: 'rectangle',
      x: 50,
      y: 50,
      width: 1000,
      height: 1000,
      color: 'FF0000',
      filled: true,
      outline: 0,
      outlineColor: 'FF0000',
      round: 0,
      shadow: false,
    }),
    'utf8',
  );
  write(
    `<section id="t1"><iframe id="bg" src="shots/bg.html#t=0,2" at="0" data-kator-template="shape" ${TEMPLATE_DURATION_ATTR}="2"></iframe></section>`,
    [],
    [1080, 1920],
  );
  const cover = await projectCover(project, frames);
  expect(cover?.image).toMatch(/^data:image\/jpeg;base64,/);
  expect(await coverColor()).toBe('red');
});
