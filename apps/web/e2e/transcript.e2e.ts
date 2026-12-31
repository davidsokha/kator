import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, newProject, openEditor, runDir, test, type KatorProject } from './harness.js';

/**
 * Transcript integration (M1-E) in a real browser against the real server: read a subtitle file,
 * review it, resolve an overlap, add subtitles, undo, and confirm the acquired transcript is
 * untouched. Everything the person does goes through the page; the server is read directly to
 * check what was committed.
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

let subsDir: string;
let previousRoots: string | undefined;

test.beforeAll(() => {
  // The file browser may only show folders the server was told about.
  previousRoots = process.env['KATOR_MEDIA_ROOTS'];
  subsDir = path.join(runDir(), 'subs');
  fs.mkdirSync(subsDir, { recursive: true });
  fs.writeFileSync(path.join(subsDir, 'ep1.srt'), SRT);
  process.env['KATOR_MEDIA_ROOTS'] = runDir();
});

test.afterAll(() => {
  if (previousRoots === undefined) delete process.env['KATOR_MEDIA_ROOTS'];
  else process.env['KATOR_MEDIA_ROOTS'] = previousRoots;
});

async function withProject(run: (project: KatorProject) => Promise<void>): Promise<void> {
  const project = newProject();
  await project.start();
  try {
    await run(project);
  } finally {
    await project.stop();
  }
}

interface Summary {
  readonly transcriptId: string;
  readonly status: string;
}

async function transcripts(project: KatorProject): Promise<readonly Summary[]> {
  const out = await project.api('GET', '/transcripts');
  expect(out.status).toBe(200);
  return (out.body as { transcripts: Summary[] }).transcripts;
}

async function openTranscriptTab(page: Page): Promise<void> {
  await openEditor(page);
  await page.getByRole('button', { name: 'Transcript', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Read subtitles' })).toBeVisible();
}

async function readSubtitleFile(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Subtitle file…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose a subtitle file' });
  await dialog.getByRole('button', { name: /^subs/ }).click();
  await dialog.getByRole('button', { name: /ep1\.srt/ }).click();
  await dialog.getByRole('button', { name: 'Read subtitles' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'Add to subtitles' })).toBeVisible();
}

async function openReview(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Review (optional)' });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
}

test.use({ viewport: { width: 1440, height: 900 } });

test('reads, reviews, resolves an overlap, adds subtitles, undoes, and keeps the transcript', async ({
  page,
}) => {
  await withProject(async (project) => {
    const base = await project.revision();
    await openTranscriptTab(page);
    await expect(page.getByText('No transcripts yet')).toBeVisible();
    await readSubtitleFile(page);

    // Reading and reviewing are not project edits.
    const [summary] = await transcripts(project);
    expect(await project.revision()).toBe(base);
    const acquired = (await project.api('GET', `/transcripts/${summary!.transcriptId}`)).body as {
      transcript: { contentHash: string; cues: { text: string }[] };
    };
    expect(acquired.transcript.cues.map((cue) => cue.text)).toEqual([
      'Hello and welcome',
      'សួស្តី អ្នកទាំងអស់គ្នា',
      '你好，世界',
      'ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា',
    ]);

    // Review is optional: every line is eligible by default; only an explicit skip is left out.
    const section = page.getByRole('region', { name: 'Add to subtitles' });
    await expect(section.getByText(/3 subtitles would be added/)).toBeVisible();
    await expect(section.getByText(/1 line can’t be shown as subtitles/)).toBeVisible();
    await expect(section.getByRole('button', { name: 'Add 3 subtitles' })).toBeEnabled();

    // Review may still be opened to correct one line or mark lines reviewed.
    await openReview(page);
    const first = page.getByLabel('Text at 0:00.50');
    await first.fill('Hello, and welcome');
    await first.blur();
    await expect(page.getByLabel('Text at 0:00.50')).toHaveValue('Hello, and welcome');
    await expect(page.getByText('As read')).toBeVisible();
    for (const time of ['0:00.50', '0:01.00', '0:02.60']) {
      const row = page.getByLabel(`Text at ${time}`).locator('xpath=ancestor::li[1]');
      await row.getByRole('button', { name: 'Reviewed' }).click();
    }
    await expect(page.getByText('3 of 4 reviewed')).toBeVisible();
    expect(await project.revision()).toBe(base);

    // Overlaps are fitted automatically; the person is not asked per pair.
    await expect(section.getByText(/1 overlap will be fitted automatically/)).toBeVisible();
    // The Chinese line cannot be drawn, so it is reported rather than changed.
    await expect(section.getByText(/1 line can’t be shown as subtitles/)).toBeVisible();
    const add = section.getByRole('button', { name: 'Add 3 subtitles' });
    await expect(add).toBeEnabled();
    await add.click();
    await expect(section.getByText(/3 subtitles added/)).toBeVisible();
    await expect(section.getByText(/1 overlap fitted/)).toBeVisible();

    // One accepted revision holding the corrected text and the fitted overlap.
    const added = await project.revision();
    expect(added).not.toBe(base);
    const captions = JSON.stringify((await project.snapshot()).document);
    expect(captions).toContain('Hello, and welcome');
    expect(captions).toContain('សួស្តី អ្នកទាំងអស់គ្នា');
    // The Chinese line cannot be drawn, so it is reported rather than changed.
    expect(captions).not.toContain('你好，世界');
    // Unreviewed lines are added as read; only explicitly skipped lines are left out.
    expect(captions).toContain('ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា');

    // Adding again is not offered: the confirmation replaces the add button.
    await expect(section.getByRole('button', { name: /^Add \d+ subtitles?$/ })).toHaveCount(0);

    // Undo in the confirmation takes them back, as a new revision.
    await section.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => project.revision()).not.toBe(added);
    const undone = JSON.stringify((await project.snapshot()).document);
    expect(undone).not.toContain('Hello, and welcome');
    expect(undone).not.toContain('សួស្តី អ្នកទាំងអស់គ្នា');
    expect(undone).not.toContain('ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា');

    // The acquired transcript is exactly as it was read; the review is kept.
    const after = (await project.api('GET', `/transcripts/${summary!.transcriptId}`)).body as {
      transcript: { contentHash: string; cues: { text: string }[] };
    };
    expect(after.transcript.contentHash).toBe(acquired.transcript.contentHash);
    expect(after.transcript.cues).toEqual(acquired.transcript.cues);
    const review = (await project.api('GET', `/transcripts/${summary!.transcriptId}/review`))
      .body as { review: { version: number; cues: Record<string, { text?: string }> } };
    expect(review.review.cues['cue-00001']?.text).toBe('Hello, and welcome');
    expect(review.review.version).toBeGreaterThan(0);
  });
});

test('refuses a stale revision and a stale review without changing anything', async ({ page }) => {
  await withProject(async (project) => {
    await openTranscriptTab(page);
    await readSubtitleFile(page);
    await openReview(page);
    const [summary] = await transcripts(project);
    const id = summary!.transcriptId;

    // Another client moves the review on; the next save from this page is refused and reloaded.
    const stored = (await project.api('GET', `/transcripts/${id}/review`)).body as {
      review: { version: number };
    };
    const put = await project.api('PUT', `/transcripts/${id}/review`, {
      expectedVersion: stored.review.version,
      edits: [{ cueId: 'cue-00004', text: 'Changed elsewhere' }],
    });
    expect(put.status).toBe(200);
    const second = page.getByLabel('Text at 0:01.00').locator('xpath=ancestor::li[1]');
    await second.getByRole('button', { name: 'Skip' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'changed somewhere else' }),
    ).toBeVisible();
    // It shows what is stored now, so the change can be repeated.
    await expect(page.getByLabel('Text at 0:03.60')).toHaveValue('Changed elsewhere');
    const rejected = await project.api('PUT', `/transcripts/${id}/review`, {
      expectedVersion: stored.review.version,
      edits: [{ cueId: 'cue-00001', status: 'reviewed' }],
    });
    expect(rejected.status).toBe(409);
    expect(JSON.stringify(rejected.body)).not.toContain(subsDir);

    // A stale project revision is refused by the server's one edit path.
    const stale = await project.revision();
    expect(
      await project.postEdit(stale, [{ kind: 'setCaptions', trackId: 't-captions', cues: [] }]),
    ).toBeLessThan(500);
    const moved = await project.revision();
    const status = await project.postEdit('rev-0000', [
      {
        kind: 'setCaptions',
        trackId: 't-captions',
        cues: [{ clipId: 'x', startMs: 0, endMs: 1000, text: 'late' }],
      },
    ]);
    expect(status).toBeGreaterThanOrEqual(400);
    expect(await project.revision()).toBe(moved);
  });
});

test('a changed subtitle file makes the transcript read-only and keeps the review', async ({
  page,
}) => {
  await withProject(async (project) => {
    await openTranscriptTab(page);
    await readSubtitleFile(page);
    await openReview(page);
    const first = page.getByLabel('Text at 0:00.50');
    await first.fill('Kept');
    await first.blur();
    await expect(page.getByLabel('Text at 0:00.50')).toHaveValue('Kept');

    fs.writeFileSync(
      path.join(subsDir, 'ep1.srt'),
      `${SRT}\n5\n00:00:03,950 --> 00:00:04,000\nx\n`,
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
      await expect(
        page.getByRole('button', { name: /^ep1\.srt/ }).getByText('File changed'),
      ).toBeVisible();
      await openReview(page);
      await expect(page.getByText(/subtitle file changed or moved/)).toBeVisible();
      await expect(page.getByLabel('Text at 0:00.50')).toBeDisabled();
      await expect(page.getByLabel('Text at 0:00.50')).toHaveValue('Kept');
      await expect(page.getByRole('button', { name: /^Add \d/ })).toHaveCount(0);
      const base = await project.revision();
      expect(base).toBeTruthy();
    } finally {
      fs.writeFileSync(path.join(subsDir, 'ep1.srt'), SRT);
    }
  });
});

test('a reviewed transcript survives cache cleanup, a restart and a missing subtitle file', async ({
  page,
}) => {
  await withProject(async (project) => {
    await openTranscriptTab(page);
    await readSubtitleFile(page);
    await openReview(page);
    const first = page.getByLabel('Text at 0:00.50');
    await first.fill('Corrected line');
    await first.blur();
    await expect(page.getByText('As read')).toBeVisible();
    const row = page.getByLabel('Text at 0:00.50').locator('xpath=ancestor::li[1]');
    await row.getByRole('button', { name: 'Reviewed' }).click();
    await expect(page.getByText('1 of 4 reviewed')).toBeVisible();
    const [summary] = await transcripts(project);
    const id = summary!.transcriptId;

    // Everything derived is cleaned up, the server restarts, and the subtitle file is gone.
    const original = fs.readFileSync(path.join(subsDir, 'ep1.srt'), 'utf8');
    await project.stop();
    const runtime = project.runtimeDir();
    fs.rmSync(path.join(runtime, 'derived'), { recursive: true, force: true });
    fs.rmSync(path.join(subsDir, 'ep1.srt'));
    try {
      await project.start();
      const list = await transcripts(project);
      expect(list.map((item) => [item.transcriptId, item.status])).toEqual([
        [id, 'source-file-missing'],
      ]);
      const read = (await project.api('GET', `/transcripts/${id}`)).body as {
        transcript: { cues: { text: string }[] };
      };
      expect(read.transcript.cues[0]!.text).toBe('Hello and welcome');
      const review = (await project.api('GET', `/transcripts/${id}/review`)).body as {
        review: { cues: Record<string, { text?: string; status?: string }> };
        status: string;
      };
      expect(review.status).toBe('source-file-missing');
      expect(review.review.cues['cue-00001']).toMatchObject({
        text: 'Corrected line',
        status: 'reviewed',
      });

      // The page shows it the same way: readable, corrections kept, nothing editable or addable.
      await page.reload();
      // The open panel is remembered.
      await expect(page.getByRole('button', { name: 'Transcript', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const item = page.getByRole('button', { name: /^ep1\.srt/ });
      await expect(item.getByText('File missing')).toBeVisible();
      await item.click();
      await openReview(page);
      await expect(page.getByLabel('Text at 0:00.50')).toHaveValue('Corrected line');
      await expect(page.getByLabel('Text at 0:00.50')).toBeDisabled();
      await expect(page.getByText('Read the transcript again to add its lines.')).toBeVisible();
    } finally {
      fs.writeFileSync(path.join(subsDir, 'ep1.srt'), original);
    }
  });
});

test('filters cues to placed timeline clips by keyboard without creating a revision', async ({
  page,
}) => {
  await withProject(async (project) => {
    const snap = await project.snapshot();
    const firstVideoClip = snap.document.tracks
      .flatMap((track) => track.clips)
      .find((clip) => clip.tag === 'video');
    expect(firstVideoClip).toBeTruthy();

    const trimStatus = await project.postEdit(snap.metadata.activeRevision, [
      {
        kind: 'trim',
        clipId: firstVideoClip!.id,
        sourceIn: { ticks: '30', rateNumerator: 30, rateDenominator: 1 },
        sourceOut: { ticks: '90', rateNumerator: 30, rateDenominator: 1 },
      },
    ]);
    expect(trimStatus).toBe(200);
    const trimmedRevision = await project.revision();

    await page.setViewportSize({ width: 1280, height: 800 });
    await openTranscriptTab(page);
    await readSubtitleFile(page);
    await openReview(page);

    const toggle = page.getByRole('button', { name: 'In timeline 3' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByLabel('Text at 0:03.60')).toBeVisible();

    // Kator intentionally binds Space to play/pause even on buttons; Enter activates the toggle.
    await toggle.focus();
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('Text at 0:00.50')).toBeVisible();
    await expect(page.getByLabel('Text at 0:02.60')).toBeVisible();
    await expect(page.getByLabel('Text at 0:03.60')).toHaveCount(0);
    expect(await project.revision()).toBe(trimmedRevision);

    const shots = process.env['KATOR_E2E_SHOTS'];
    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: path.join(shots, 'transcript-in-timeline-1280x800.png') });
    }

    const overflowStandard = await page.evaluate(() => {
      const root = document.querySelector('#panel-transcript') as HTMLElement;
      return root.scrollWidth - root.clientWidth;
    });
    expect(overflowStandard).toBe(0);

    await page.setViewportSize({ width: 900, height: 670 });
    await expect(toggle).toBeVisible();
    const overflowCompact = await page.evaluate(() => {
      const root = document.querySelector('#panel-transcript') as HTMLElement;
      return root.scrollWidth - root.clientWidth;
    });
    expect(overflowCompact).toBe(0);
    if (shots) {
      await page.screenshot({ path: path.join(shots, 'transcript-in-timeline-900x670.png') });
    }

    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByLabel('Text at 0:03.60')).toBeVisible();
    expect(await project.revision()).toBe(trimmedRevision);
  });
});
