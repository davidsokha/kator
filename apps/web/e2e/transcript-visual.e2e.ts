import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  expect,
  newProject,
  openEditor,
  runDir,
  test,
  waitForMediaSettled,
  type KatorProject,
} from './harness.js';

/**
 * Screenshot fixtures for the Transcript tab (M1-E, docs/09-ux-ui-guidelines.md §8). Each
 * baseline is a candidate until the owner approves it in e2e/baselines.json; a default run never
 * writes or replaces one. The states are the ones the owner listed for acceptance.
 */
const SRT = `1
00:00:00,500 --> 00:00:01,500
Hello and welcome

2
00:00:01,000 --> 00:00:02,500
សួស្តី អ្នកទាំងអស់គ្នា

3
00:00:02,600 --> 00:00:03,500
你好，世界

4
00:00:03,600 --> 00:00:03,950
ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា
`;
const ENGLISH = '1\n00:00:00,500 --> 00:00:01,500\nHello\n';
const CHINESE = '1\n00:00:00,500 --> 00:00:01,500\n你好\n';

let subsDir: string;
let streamsDir: string;
let previousRoots: string | undefined;

test.beforeAll(() => {
  previousRoots = process.env['KATOR_MEDIA_ROOTS'];
  subsDir = path.join(runDir(), 'visual-subs');
  fs.mkdirSync(subsDir, { recursive: true });
  fs.writeFileSync(path.join(subsDir, 'ep1.srt'), SRT);
  fs.writeFileSync(path.join(subsDir, 'ep1.en.srt'), ENGLISH);
  fs.writeFileSync(path.join(subsDir, 'notes.txt'), 'not a subtitle file');

  // A video that carries two text subtitle tracks, for the track picker.
  streamsDir = path.join(runDir(), 'visual-streams');
  fs.mkdirSync(streamsDir, { recursive: true });
  const en = path.join(streamsDir, 'en.srt');
  const zh = path.join(streamsDir, 'zh.srt');
  fs.writeFileSync(en, ENGLISH);
  fs.writeFileSync(zh, CHINESE);
  execFileSync('ffmpeg', [
    ...['-hide_banner', '-v', 'error', '-y'],
    ...['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=4'],
    ...['-i', en, '-i', zh],
    ...['-map', '0:v', '-map', '1', '-map', '2'],
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-threads', '1'],
    ...['-c:s', 'mov_text'],
    ...['-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=zho'],
    ...['-fflags', '+bitexact', '-flags', '+bitexact', '-map_metadata', '-1'],
    path.join(streamsDir, 'Episode.mp4'),
  ]);
  process.env['KATOR_MEDIA_ROOTS'] = runDir();
});

test.afterAll(() => {
  if (previousRoots === undefined) delete process.env['KATOR_MEDIA_ROOTS'];
  else process.env['KATOR_MEDIA_ROOTS'] = previousRoots;
});

async function withProject(
  mediaDir: string | undefined,
  run: (project: KatorProject) => Promise<void>,
): Promise<void> {
  const project = newProject(mediaDir);
  await project.start();
  try {
    await run(project);
  } finally {
    await project.stop();
  }
}

async function blur(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(0, 0);
}

async function openTab(page: Page): Promise<void> {
  await openEditor(page);
  // The preview shows its picture only once the proxy is built (ADR-M1-03).
  await waitForMediaSettled(page);
  await page.getByRole('button', { name: 'Transcript', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Read subtitles' })).toBeVisible();
}

async function readFile(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Subtitle file…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose a subtitle file' });
  await dialog.getByRole('button', { name: /^visual-subs/ }).click();
  await dialog.getByRole('button', { name: /ep1\.srt/ }).click();
  await dialog.getByRole('button', { name: 'Read subtitles' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'Add to subtitles' })).toBeVisible();
}

async function openReview(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Review (optional)' });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
}

const panel = (page: Page) => page.locator('#panel-transcript');

test.describe('transcript tab', () => {
  // Tall enough that the panel shows its whole content instead of a scrolled slice.
  test.use({ viewport: { width: 1280, height: 1500 } });

  test('empty transcript state', async ({ page }) => {
    await withProject(undefined, async () => {
      await openTab(page);
      await expect(page.getByText('No transcripts yet')).toBeVisible();
      await expect(page.getByText('Read subtitles to get started.')).toBeVisible();
      await blur(page);
      await expect(panel(page)).toHaveScreenshot('transcript-empty.png');
    });
  });

  test('external subtitle file picker', async ({ page }) => {
    await withProject(undefined, async () => {
      await openTab(page);
      await page.getByRole('button', { name: 'File', exact: true }).click();
      await page.getByRole('button', { name: 'Subtitle file…' }).click();
      const dialog = page.getByRole('dialog', { name: 'Choose a subtitle file' });
      await dialog.getByRole('button', { name: /^visual-subs/ }).click();
      await expect(dialog.getByRole('button', { name: /ep1\.srt/ })).toBeVisible();
      // Only subtitle files are offered.
      await expect(dialog.getByText('notes.txt')).toHaveCount(0);
      await dialog.getByRole('button', { name: /ep1\.srt/ }).click();
      await blur(page);
      // The folder path holds the machine's temporary folder, which differs between machines.
      await expect(dialog).toHaveScreenshot('transcript-picker.png', {
        mask: [dialog.locator('.kator-browser__path')],
      });
    });
  });

  test('several embedded subtitle tracks', async ({ page }) => {
    await withProject(path.join(runDir(), 'visual-streams'), async () => {
      await openEditor(page, { expectProject: false });
      await page.getByRole('button', { name: 'Transcript', exact: true }).click();
      // Tracks inside the video are listed under the File method.
      await page.getByRole('button', { name: 'File', exact: true }).click();
      await expect(page.getByText('Track 1 · eng')).toBeVisible();
      await expect(page.getByText('Track 2 · zho')).toBeVisible();
      await blur(page);
      await expect(panel(page)).toHaveScreenshot('transcript-tracks.png');
    });
  });

  test('populated transcript with Chinese and Khmer text', async ({ page }) => {
    await withProject(undefined, async () => {
      await openTab(page);
      await readFile(page);
      await blur(page);
      await expect(panel(page)).toHaveScreenshot('transcript-populated.png');
    });
  });

  test('automatic overlap fitting summary', async ({ page }) => {
    await withProject(undefined, async () => {
      await openTab(page);
      await readFile(page);
      await openReview(page);
      // Three lines are checked and marked reviewed; the fourth is not.
      for (const time of ['0:00.50', '0:01.00', '0:02.60']) {
        const row = page.getByLabel(`Text at ${time}`).locator('xpath=ancestor::li[1]');
        await row.getByRole('button', { name: 'Reviewed' }).click();
      }
      await expect(page.getByText('3 of 4 reviewed')).toBeVisible();
      const section = page.getByRole('region', { name: 'Add to subtitles' });
      await expect(section.getByText(/1 overlap will be fitted automatically/)).toBeVisible();
      await section.scrollIntoViewIfNeeded();
      await blur(page);
      await expect(section).toHaveScreenshot('transcript-overlap.png');
    });
  });

  test('stale transcript with its review kept', async ({ page }) => {
    await withProject(undefined, async () => {
      await openTab(page);
      await readFile(page);
      await openReview(page);
      const first = page.getByLabel('Text at 0:00.50');
      await first.fill('Hello, and welcome');
      await first.blur();
      await expect(page.getByText('As read')).toBeVisible();
      const original = fs.readFileSync(path.join(subsDir, 'ep1.srt'), 'utf8');
      fs.writeFileSync(
        path.join(subsDir, 'ep1.srt'),
        `${original}\n5\n00:00:03,950 --> 00:00:04,000\nx\n`,
      );
      try {
        await page.reload();
        // The open panel is remembered.
        await expect(page.getByRole('button', { name: 'Transcript', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true',
        );
        // The list item, not its "Delete ep1.srt transcript" button.
        await page.getByRole('button', { name: /^ep1\.srt/ }).click();
        await openReview(page);
        await expect(page.getByText(/subtitle file changed or moved/)).toBeVisible();
        await expect(page.getByLabel('Text at 0:00.50')).toBeDisabled();
        await blur(page);
        await expect(panel(page)).toHaveScreenshot('transcript-stale.png');
      } finally {
        fs.writeFileSync(path.join(subsDir, 'ep1.srt'), original);
      }
    });
  });

  test('review version conflict', async ({ page }) => {
    await withProject(undefined, async (project) => {
      await openTab(page);
      await readFile(page);
      await openReview(page);
      const list = (await project.api('GET', '/transcripts')).body as {
        transcripts: { transcriptId: string }[];
      };
      const id = list.transcripts[0]!.transcriptId;
      const stored = (await project.api('GET', `/transcripts/${id}/review`)).body as {
        review: { version: number };
      };
      await project.api('PUT', `/transcripts/${id}/review`, {
        expectedVersion: stored.review.version,
        edits: [{ cueId: 'cue-00004', text: 'Changed elsewhere' }],
      });
      const row = page.getByLabel('Text at 0:01.00').locator('xpath=ancestor::li[1]');
      await row.getByRole('button', { name: 'Skip' }).click();
      await expect(
        page.getByRole('alert').filter({ hasText: 'changed somewhere else' }),
      ).toBeVisible();
      await expect(page.getByLabel('Text at 0:03.60')).toHaveValue('Changed elsewhere');
      await blur(page);
      await expect(panel(page)).toHaveScreenshot('transcript-conflict.png');
    });
  });
});

test.describe('transcript tab, compact window', () => {
  test.use({ viewport: { width: 900, height: 670 } });

  test('populated without clipping', async ({ page }) => {
    await withProject(undefined, async () => {
      await openTab(page);
      await readFile(page);
      // Nothing in the panel is wider than the panel, and no control is cut off at its edge.
      const overflow = await page.evaluate(() => {
        const root = document.querySelector('#panel-transcript') as HTMLElement;
        const box = root.getBoundingClientRect();
        const wide = [...root.querySelectorAll<HTMLElement>('*')].filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && (rect.right > box.right + 1 || rect.left < box.left - 1);
        });
        return {
          scrollOverflow: root.scrollWidth - root.clientWidth,
          wide: wide.map((el) => `${el.tagName}.${el.className}`).slice(0, 5),
        };
      });
      expect(overflow).toEqual({ scrollOverflow: 0, wide: [] });
      await blur(page);
      await expect(page).toHaveScreenshot('transcript-compact.png');
    });
  });

  test('panel buttons are not cut off, and the narrowest panel keeps its header', async ({
    page,
  }) => {
    await withProject(undefined, async () => {
      await openTab(page);
      const handle = await page
        .getByRole('separator', { name: 'Resize inspector panel' })
        .boundingBox();
      await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
      await page.mouse.down();
      await page.mouse.move(handle!.x + 400, handle!.y + handle!.height / 2, { steps: 8 });
      await page.mouse.up();
      const aside = (await page
        .getByRole('complementary', { name: 'Inspector panel' })
        .boundingBox())!;
      expect(aside.width).toBeLessThanOrEqual(241);
      // The buttons show only icons and keep their names.
      for (const [bar, name] of [
        ['.kator-preview-panel-buttons', 'Subtitles'],
        ['.kator-preview-panel-buttons', 'Transcript'],
        ['.kator-timeline-toolbar', 'Zoom in timeline'],
      ] as const) {
        const toolbar = (await page.locator(bar).boundingBox())!;
        const button = page.locator(bar).getByRole('button', { name });
        await expect(button).toBeVisible();
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(toolbar.x);
        expect(box.x + box.width).toBeLessThanOrEqual(toolbar.x + toolbar.width);
      }
      const close = (await page.getByRole('button', { name: 'Close panel' }).boundingBox())!;
      expect(close.x + close.width).toBeLessThanOrEqual(aside.x + aside.width);
    });
  });
});
