import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { connectionFile, openEditor, runDir } from './harness.js';

/**
 * A short drama becomes a Khmer Reel using only the editor: the real `kator` launcher starts with
 * no project, and every step below is a click, a drag or typing. The footage is synthetic; it has
 * a widescreen picture with text burned in near the bottom, like a subtitled episode.
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SRT = `1
00:00:00,500 --> 00:00:02,000
សួស្តី អ្នកទាំងអស់គ្នា

2
00:00:02,200 --> 00:00:04,000
ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា
`;

let child: ChildProcess;
let root: string;

function ffmpeg(args: readonly string[]): Buffer {
  return execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { maxBuffer: 1 << 28 });
}

function makeFootage(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const burned =
    "drawtext=font='DejaVu Sans':text='BURNED IN SUBTITLE':fontsize=48:fontcolor=white:x=(w-tw)/2:y=h*0.86";
  for (const [name, source, tone] of [
    ['Episode 1.mp4', 'smptebars=size=1280x720:rate=30:duration=4', 440],
    ['Episode 2.mp4', 'testsrc2=size=1280x720:rate=30:duration=3', 440],
  ] as const) {
    ffmpeg([
      ...['-f', 'lavfi', '-i', source],
      ...['-f', 'lavfi', '-i', `sine=frequency=${String(tone)}:sample_rate=48000`],
      ...['-vf', burned, '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast'],
      ...['-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', path.join(dir, name)],
    ]);
  }
  ffmpeg([
    ...['-f', 'lavfi', '-i', 'sine=frequency=1500:sample_rate=48000:duration=2'],
    ...['-c:a', 'pcm_s16le', path.join(dir, 'Voiceover.wav')],
  ]);
  fs.writeFileSync(path.join(dir, 'khmer.srt'), SRT);
}

/** RMS level of one tone over a part of the file, in dB. */
function toneLevel(file: string, hz: number, start: number, end: number): number {
  const out = spawnSync(
    'ffmpeg',
    [
      ...['-v', 'info', '-ss', String(start), '-to', String(end), '-i', file],
      ...[
        '-af',
        `bandpass=f=${String(hz)}:width_type=h:w=60,volumedetect`,
        '-vn',
        '-f',
        'null',
        '-',
      ],
    ],
    { encoding: 'utf8' },
  ).stderr;
  return Number(/mean_volume: (-?[\d.]+) dB/.exec(out)?.[1] ?? Number.NaN);
}

/** One exported frame as RGB bytes. */
function frame(file: string, seconds: number): (x: number, y: number) => number[] {
  const rgb = ffmpeg([
    ...['-ss', String(seconds), '-i', file, '-frames:v', '1'],
    ...['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
  ]);
  return (x, y) => [...rgb.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3)];
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['KATOR_E2E_SHOTS'];
  if (!dir) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

async function saved(page: Page): Promise<void> {
  await expect(page.locator('.kator-project-status__state--saved')).toBeVisible();
}

async function drag(page: Page, target: Locator, dx: number, dy: number): Promise<void> {
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await page.mouse.up();
}

test.beforeEach(async () => {
  root = fs.mkdtempSync(path.join(runDir(), 'reel-'));
  const state = path.join(root, 'state');
  makeFootage(path.join(root, 'media', 'Drama'));
  fs.rmSync(connectionFile(), { force: true });
  fs.symlinkSync(path.join(state, 'connection.json'), connectionFile());
  child = spawn(
    process.execPath,
    [
      path.join(REPO_ROOT, 'apps/server/dist/kator.js'),
      ...['--port', process.env['KATOR_E2E_SERVER_PORT'] ?? '47173'],
      ...['--web-port', process.env['KATOR_E2E_WEB_PORT'] ?? '47174'],
    ],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        ...process.env,
        KATOR_STATE_DIR: state,
        KATOR_PROJECTS_DIR: path.join(root, 'media', 'Projects'),
        KATOR_MEDIA_ROOTS: path.join(root, 'media'),
      },
    },
  );
  await new Promise<void>((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`kator exited with ${String(code)}`)));
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('listening')) resolve();
    });
  });
});

test.afterEach(async () => {
  fs.rmSync(connectionFile(), { force: true });
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const force = setTimeout(() => child.kill('SIGKILL'), 3000);
    child.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    child.kill('SIGTERM');
  });
});

test('makes a Khmer Reel from a widescreen episode without leaving the editor', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const problems: string[] = [];
  page.on('pageerror', (err) => problems.push(err.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEditor(page, { expectProject: false });

  // Create.
  await shot(page, '01-start');
  await page.getByRole('button', { name: 'Choose a blank video shape' }).click();
  await page.getByRole('menuitem', { name: /^Vertical/ }).click();
  await expect(page.getByText('Timeline is empty')).toBeVisible();
  await shot(page, '02-empty');

  const settingsTrigger = page.getByRole('button', { name: 'Settings', exact: true });
  await settingsTrigger.click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const settingsSearch = settings.getByRole('searchbox', { name: 'Search settings' });
  await expect(settingsSearch).toHaveAttribute('placeholder', 'Search');
  const preferences = settings.getByRole('navigation', { name: 'Settings sections' });
  await expect(preferences.getByRole('button', { name: 'General' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(preferences.getByText('Preferences')).toBeVisible();
  await expect(preferences.getByText('Agents')).toBeVisible();
  await expect(
    settings.getByRole('navigation', { name: 'Resources' }).getByRole('link', { name: 'GitHub' }),
  ).toBeVisible();
  const dialogTop = (await settings.boundingBox())!.y;
  expect((await settingsSearch.boundingBox())!.y - dialogTop).toBeLessThan(28);
  expect(
    (await settings.getByRole('heading', { name: 'General', exact: true }).boundingBox())!.y -
      dialogTop,
  ).toBeLessThan(36);
  await expect(settings).toHaveCSS('border-radius', '16px');
  const settingsClose = settings.getByRole('button', { name: 'Close' });
  await expect(settingsClose).toHaveCSS('width', '32px');
  await expect(settingsClose).toHaveCSS('height', '32px');
  await expect(settingsClose).toHaveCSS('border-radius', '50%');
  await expect(settingsSearch).toHaveCSS('height', '28px');
  // The field has its own fill, so it reads as a field on the rail.
  await expect(settingsSearch).not.toHaveCSS(
    'background-color',
    await settings
      .locator('.kator-settings__sidebar')
      .evaluate((rail) => getComputedStyle(rail).backgroundColor),
  );
  await shot(page, '02a-settings-dark');
  await settings.getByRole('button', { name: 'Light', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Light', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(settings.getByRole('button', { name: 'Light', exact: true })).toHaveCSS(
    'font-size',
    '14px',
  );
  const settingsBounds = await settings.boundingBox();
  await settingsSearch.fill('missing preference');
  await expect(settings.getByText('No settings match.')).toBeVisible();
  await settingsSearch.fill('provider');
  await expect(settings.getByRole('button', { name: 'Providers', exact: true })).toBeVisible();
  await expect(settings.getByRole('button', { name: 'General', exact: true })).toHaveCount(0);
  await settingsSearch.press('Enter');
  await expect(settings.getByRole('heading', { name: 'Providers', exact: true })).toBeVisible();
  await expect(settings.getByRole('textbox', { name: 'Server URL' })).toHaveCount(0);
  expect(await settings.boundingBox()).toEqual(settingsBounds);
  await settings.getByRole('button', { name: 'General', exact: true }).click();
  await shot(page, '02b-settings');
  if (process.env['KATOR_E2E_SHOTS']) {
    await page.setViewportSize({ width: 900, height: 670 });
    await shot(page, '02c-settings-compact');
    const compactBounds = await settings.boundingBox();
    await settings.getByRole('button', { name: 'Providers', exact: true }).click();
    expect(await settings.boundingBox()).toEqual(compactBounds);
    await shot(page, '02d-agents-compact');
    await page.setViewportSize({ width: 520, height: 670 });
    await shot(page, '02e-agents-narrow');
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await page.keyboard.press('Escape');
  await expect(settingsTrigger).toBeFocused();

  // Import in place, onto the timeline.
  await page.getByRole('main').getByRole('button', { name: 'Import media' }).click();
  const importer = page.getByRole('dialog', { name: 'Import media' });
  await expect(importer).toHaveCSS('border-radius', '16px');
  await importer.getByRole('button', { name: 'Drama' }).click();
  await importer.getByRole('button', { name: /Episode 1/ }).click();
  await importer.getByRole('button', { name: /Episode 2/ }).click();
  await shot(page, '03-import');
  if (process.env['KATOR_E2E_SHOTS']) {
    await page.setViewportSize({ width: 900, height: 670 });
    await shot(page, '03b-import-compact');
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await importer.getByRole('button', { name: 'Import 2 files' }).click();
  await expect(importer).toBeHidden();
  // Each picture has its sound beside it on a track of its own.
  await expect(page.getByRole('button', { name: /^Episode 1 on a/ })).toBeVisible();
  const first = page.getByRole('button', { name: /^Episode 1 on v1/ });
  await expect(first).toBeVisible();
  await expect(page.getByRole('button', { name: /^Episode 2 on v1/ })).toBeVisible();
  await saved(page);

  // Reframe to 9:16, on both clips, then nudge the picture by dragging it.
  await first.click();
  await page.getByRole('button', { name: 'Fill frame' }).click();
  await saved(page);
  await page.getByRole('button', { name: 'Use on the other clip on this track' }).click();
  await saved(page);
  const transform = page.locator('.kator-transform');
  const across = page.getByLabel('Left–right, exact value');
  const filled = await across.inputValue();
  await drag(page, transform, 40, 0);
  await saved(page);
  await expect(across).not.toHaveValue(filled);

  // Cover the burned-in subtitles.
  const coveredAreas = page.getByRole('button', { name: 'Covered areas' });
  if ((await coveredAreas.getAttribute('aria-expanded')) === 'false') await coveredAreas.click();
  await page.getByRole('button', { name: 'Cover subtitles' }).click();
  await saved(page);
  await page.getByRole('button', { name: 'Black', exact: true }).click();
  await saved(page);
  await expect(page.locator('.kator-transform__mask')).toBeVisible();
  await shot(page, '04-framed');
  await page.getByRole('button', { name: 'Cover the other clip the same way' }).click();
  await saved(page);

  // Khmer subtitles: import, correct one, write another.
  // Every control uses the interface font, numbers included.
  const fonts = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll('input, button, textarea, select, .kator-num')].map(
        (el) => getComputedStyle(el).fontFamily,
      ),
    ),
  ]);
  expect(fonts).toHaveLength(1);
  await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
  await page.getByLabel('Subtitle file').setInputFiles(path.join(root, 'media/Drama/khmer.srt'));
  await expect(page.getByLabel('Subtitle 2 text')).toHaveValue('ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា');
  await saved(page);
  await page.getByRole('button', { name: 'Go to subtitle 2' }).click();
  await expect(page.locator('.kator-preview-caption')).toBeVisible();
  await expect(page.getByText('Exact subtitle preview unavailable')).toHaveCount(0);
  // The editor uses the same local Khmer font as the exact preview and export.
  await expect(
    page.getByLabel('Subtitle 2 text').evaluate(async (input: HTMLTextAreaElement) => {
      const faces = await document.fonts.load('700 16px "Kator Caption Khmer"', input.value);
      return (
        faces.some((face) => face.status === 'loaded') &&
        getComputedStyle(input).fontFamily.includes('Kator Caption Khmer')
      );
    }),
  ).resolves.toBe(true);
  await shot(page, '05-subtitles');
  await page.getByLabel('Subtitle 2 end').fill('0:03.50');
  await page.getByLabel('Subtitle 2 end').press('Enter');
  await saved(page);

  // The same subtitles as a wide table: name the speaker, then hear one line on its own.
  // The button is in the panel's header.
  const tableButton = await page.getByRole('button', { name: 'Table' }).boundingBox();
  const subtitlesTitle = await page
    .getByRole('heading', { name: 'Subtitles', exact: true })
    .boundingBox();
  expect(tableButton!.y).toBeLessThan(subtitlesTitle!.y + subtitlesTitle!.height);
  await page.getByRole('button', { name: 'Table' }).click();
  const stylePanel = page.locator('.kator-captions__style');
  await page.getByRole('button', { name: 'Style', exact: true }).click();
  const [styleBounds, tableBounds] = await Promise.all([
    stylePanel.boundingBox(),
    page.locator('.kator-captions').boundingBox(),
  ]);
  expect(styleBounds!.width).toBeLessThanOrEqual(tableBounds!.width);
  await page.getByLabel('Subtitle 1 speaker').fill('Yan');
  await page.getByLabel('Subtitle 1 speaker').press('Enter');
  await expect(page.getByLabel('Subtitle 2 speaker')).toBeFocused();
  await saved(page);
  await shot(page, '05b-script-table');
  const playhead = page.getByLabel('Playhead timecode');
  await page.getByRole('button', { name: 'Play subtitle 1' }).click();
  await expect(page.getByRole('button', { name: 'Stop subtitle 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play subtitle 1' })).toBeVisible();
  await expect(playhead).toHaveText('00:00:00.500');
  await page.getByRole('button', { name: 'Table' }).click();

  // Voiceover that lowers the episode's own sound.
  await page.getByRole('button', { name: 'Import media' }).first().click();
  await importer.getByRole('button', { name: /Voiceover/ }).click();
  await importer.getByRole('checkbox').check();
  await importer.getByRole('button', { name: 'Import 1 file' }).click();
  const voice = page.getByRole('button', { name: /^Voiceover on / });
  await expect(voice).toBeVisible();
  await saved(page);
  await voice.click();
  await page.getByLabel('Lower other tracks while this plays').check();
  await saved(page);
  await shot(page, '06-voiceover');

  // Everything is undoable, including across the import.
  await page.keyboard.press('Control+z');
  await expect(page.getByLabel('Lower other tracks while this plays')).not.toBeChecked();
  await saved(page);
  await page.keyboard.press('Control+Shift+z');
  await expect(page.getByLabel('Lower other tracks while this plays')).toBeChecked();
  await saved(page);

  // Export and check the file itself.
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const exporter = page.getByRole('dialog', { name: 'Export MP4' });
  await expect(exporter).toHaveCSS('border-radius', '16px');
  await shot(page, '07-preflight');
  if (process.env['KATOR_E2E_SHOTS']) {
    await page.setViewportSize({ width: 900, height: 670 });
    await shot(page, '07b-preflight-compact');
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await exporter.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(exporter.getByRole('button', { name: 'Open folder' })).toBeVisible({
    timeout: 90_000,
  });
  await shot(page, '07-exported');
  const output = (await exporter.locator('.kator-export__path').textContent())!
    .replace(/^Also saved at\s*/, '')
    .trim();
  expect(fs.existsSync(output)).toBe(true);
  expect(path.basename(output)).toBe('Reel.mp4');
  if (process.env['KATOR_E2E_SHOTS']) {
    ffmpeg([
      '-ss',
      '2.5',
      '-i',
      output,
      '-frames:v',
      '1',
      path.join(process.env['KATOR_E2E_SHOTS'], '08-frame.png'),
    ]);
  }

  const probe = JSON.parse(
    execFileSync(
      'ffprobe',
      ['-v', 'error', '-of', 'json', '-show_streams', '-show_format', output],
      {
        encoding: 'utf8',
      },
    ),
  ) as {
    format: { duration: string };
    streams: { codec_type: string; width?: number; height?: number }[];
  };
  expect(Number(probe.format.duration)).toBeCloseTo(7, 0);
  expect(probe.streams.find((s) => s.codec_type === 'video')).toMatchObject({
    width: 1080,
    height: 1920,
  });
  // The picture fills the frame, and the burned-in text is under black.
  const at = frame(output, 2.5);
  expect(Math.max(...at(540, 60))).toBeGreaterThan(40);
  expect(Math.max(...at(60, 1700))).toBeLessThan(24);
  // The episode is quieter while the voiceover plays, and comes back after it.
  expect(toneLevel(output, 1500, 0.5, 1.5)).toBeGreaterThan(-45);
  expect(toneLevel(output, 440, 3, 4) - toneLevel(output, 440, 0.5, 1.5)).toBeGreaterThan(5);

  // Start another project, then come back to this one from the recent list; a reload keeps it.
  await exporter.getByRole('button', { name: 'Close' }).click();
  const switchProject = async () => {
    await page.locator('.kator-project-status__button').click();
    await page.getByRole('button', { name: 'New or open project' }).click();
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  };
  await switchProject();
  await page.getByRole('button', { name: 'Choose a blank video shape' }).click();
  await page.getByRole('menuitem', { name: /^Square/ }).click();
  await expect(page.getByText('Timeline is empty')).toBeVisible();
  await expect(page.locator('.kator-preview-timecode')).toHaveText('00:00:00.000');
  await switchProject();
  const projects = page.getByRole('complementary', { name: 'Recent projects' });
  await expect(projects.getByRole('button', { name: /^Reel/ })).toBeVisible();
  await shot(page, '09-projects');
  await projects.getByRole('button', { name: 'Open a project…' }).click();
  const folderBrowser = page.getByRole('dialog', { name: 'Open a project folder' });
  await expect(folderBrowser.getByRole('list')).toHaveAttribute('aria-busy', 'false');
  await expect(folderBrowser).toHaveCSS('border-radius', '16px');
  await shot(page, '09b-open-folder');
  await folderBrowser.getByRole('button', { name: 'Close' }).click();
  await expect(projects.getByRole('button', { name: 'Open a project…' })).toBeFocused();
  await projects.getByRole('button', { name: /^Reel/ }).click();
  await expect(voice).toBeVisible();
  await page.reload();
  await expect(voice).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });
  await first.click();
  await shot(page, '10-compact');

  expect(problems).toEqual([]);
});
