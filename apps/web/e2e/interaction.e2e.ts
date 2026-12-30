import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, openEditor, revisionNumber, test, type KatorProject } from './harness.js';

/**
 * Editing behaviour against the real server. The server's active revision is read over the
 * loopback API, so each assertion checks what was committed, not what the page shows.
 *
 * Synthetic project layout at 30 fps (48 px/s default zoom):
 *   clip-01 "bars a"      0–4 s  (frames   0–120)
 *   clip-02 "bars b"      4–7 s  (frames 120–210)
 *   clip-03 "pattern c"   7–10 s (frames 210–300)
 *   clip-04 "still card" 10–13 s (frames 300–390)
 */
const PX_PER_SECOND = 48;
const LANE_LEAD_PX = 12;
/** Time for a stray second commit to arrive before asserting there was none. */
const SETTLE_MS = 750;

function clip(page: Page, label: string): Locator {
  return page.getByRole('button', { name: new RegExp(`^${label} on v1`, 'i') });
}

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Element is not visible');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Waits for the revision to move past `from`, then checks no further revision follows. */
async function expectExactlyOneRevision(project: KatorProject, from: string): Promise<string> {
  const start = revisionNumber(from);
  await expect.poll(async () => revisionNumber(await project.revision())).toBeGreaterThan(start);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const after = await project.revision();
  expect(revisionNumber(after)).toBe(start + 1);
  return after;
}

async function expectNoRevision(project: KatorProject, from: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  expect(await project.revision()).toBe(from);
}

/** Seeks by clicking the timeline ruler at `seconds`. The ruler has no role, so a class locator is used. */
async function seek(page: Page, seconds: number): Promise<void> {
  const ruler = page.locator('.kator-timeline-ruler__lane');
  const box = await ruler.boundingBox();
  if (!box) throw new Error('No ruler');
  await page.mouse.click(box.x + LANE_LEAD_PX + seconds * PX_PER_SECOND, box.y + box.height / 2);
}

test.describe('timeline gestures', () => {
  test('drag-move commits exactly one revision', async ({ page, project }) => {
    await openEditor(page);
    const before = await project.revision();
    const start = await center(clip(page, 'still card'));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    // Many pointer moves, one gesture: +2 s.
    await page.mouse.move(start.x + 2 * PX_PER_SECOND, start.y, { steps: 12 });
    await page.mouse.up();
    await expectExactlyOneRevision(project, before);
    expect((await project.clip('clip-04')).at.ticks).toBe('360');
  });

  test('trimming an edge commits exactly one revision', async ({ page, project }) => {
    await openEditor(page);
    const before = await project.revision();
    const handle = clip(page, 'still card').locator('[data-trim-edge="end"]');
    const start = await center(handle);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x - PX_PER_SECOND, start.y, { steps: 10 });
    await page.mouse.up();
    await expectExactlyOneRevision(project, before);
    const trimmed = await project.clip('clip-04');
    expect(Number(trimmed.sourceOut.ticks) - Number(trimmed.sourceIn.ticks)).toBe(60);
  });

  test('Escape during a drag cancels it without a revision', async ({ page, project }) => {
    await openEditor(page);
    const before = await project.revision();
    const target = clip(page, 'still card');
    const start = await center(target);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 2 * PX_PER_SECOND, start.y, { steps: 10 });
    await expect(target).toHaveAttribute('data-dragging', 'true');
    await page.keyboard.press('Escape');
    await expect(target).not.toHaveAttribute('data-dragging', 'true');
    await page.mouse.up();
    await expectNoRevision(project, before);
    expect((await project.clip('clip-04')).at.ticks).toBe('300');
    // The cancelled press does not count as a click either.
    await expect(target).toHaveAttribute('aria-selected', 'false');
  });
});

test.describe('keyboard editing', () => {
  test('split, nudge, undo and redo from the keyboard', async ({ page, project }) => {
    await openEditor(page);
    let revision = await project.revision();

    // Split "bars a" at 1 s.
    await clip(page, 'bars a').click();
    await seek(page, 1);
    await page.keyboard.press('s');
    revision = await expectExactlyOneRevision(project, revision);
    await expect(page.getByRole('button', { name: /on v1/i })).toHaveCount(5);
    expect((await project.snapshot()).document.tracks[0]?.clips).toHaveLength(5);

    // Nudge "still card" one frame later with the period key.
    await clip(page, 'still card').click();
    await page.keyboard.press('.');
    revision = await expectExactlyOneRevision(project, revision);
    expect((await project.clip('clip-04')).at.ticks).toBe('301');

    // Undo and redo are new revisions on the server, not a rewind of history.
    await page.keyboard.press('Control+z');
    revision = await expectExactlyOneRevision(project, revision);
    expect((await project.clip('clip-04')).at.ticks).toBe('300');

    await page.keyboard.press('Control+Shift+z');
    revision = await expectExactlyOneRevision(project, revision);
    expect((await project.clip('clip-04')).at.ticks).toBe('301');
  });

  test('editing shortcuts do not fire while typing in text fields', async ({ page, project }) => {
    await openEditor(page);
    const before = await project.revision();
    await clip(page, 'bars a').click();
    await seek(page, 1);

    const search = page.getByRole('searchbox', { name: 'Search assets' });
    await search.click();
    await page.keyboard.type('s.[]');
    await expect(search).toHaveValue('s.[]');
    // "[" and "]" would collapse the side panels; "s" would split; "." would nudge.
    await expect(page.getByRole('complementary', { name: 'Asset library' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Toggle inspector panel' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await search.fill('');

    await page.getByRole('tab', { name: /^Agent/ }).click();
    const chat = page.getByRole('textbox', { name: 'Message the agent' });
    await chat.click();
    await page.keyboard.type('split s, nudge .');
    await page.keyboard.press('Control+z');
    await expect(chat).toHaveValue('split s, nudge ');

    await expectNoRevision(project, before);
    await expect(page.getByRole('button', { name: /on v1/i })).toHaveCount(4);
  });
});

test.describe('focus', () => {
  test('Tab moves a visible focus through the header in reading order', async ({
    page,
    project,
  }) => {
    await openEditor(page);
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    const stops: { name: string; x: number; y: number; visible: boolean }[] = [];
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      stops.push(
        await page.evaluate(() => {
          const el = document.activeElement as HTMLElement;
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const ring =
            (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) ||
            style.boxShadow !== 'none';
          return {
            name: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName,
            x: rect.x,
            y: rect.y,
            visible: el.matches(':focus-visible') && ring,
          };
        }),
      );
    }
    for (const stop of stops) {
      expect(stop.visible, `focus ring on "${stop.name}"`).toBe(true);
    }
    // The first stops are the header, read left to right.
    const header = stops.filter((stop) => stop.y < 44);
    expect(header.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < header.length; i += 1) {
      expect(header[i]!.x, `${header[i]!.name} after ${header[i - 1]!.name}`).toBeGreaterThan(
        header[i - 1]!.x,
      );
    }
    // Projects and Home come first, then the sidebar trigger (Undo and Redo have nothing to do
    // yet) and the project menu.
    expect(header.slice(0, 3).map((stop) => stop.name)).toEqual([
      'Projects',
      'Home',
      'Toggle sidebar',
    ]);
    expect(header[3]!.name).toContain('rev-0001');
    // Moving focus is transient.
    expect(await project.revision()).toBe('rev-0001');
  });
});

test('collapses the sidebar without leaving space or remounting the preview', async ({
  page,
  project,
}) => {
  await openEditor(page, { stabilize: false });
  const before = await project.revision();
  const workspace = page.locator('.kator-editor-workspace');
  const columns = page.locator('.kator-editor-columns');
  const trigger = page.getByRole('button', { name: 'Toggle sidebar' });
  const divider = page.getByRole('separator', { name: 'Resize sidebar' });
  const headerOrder = [
    page.locator('.kator-header-brand'),
    trigger,
    page.getByRole('button', { name: 'Undo', exact: true }),
    page.getByRole('button', { name: 'Redo', exact: true }),
  ];
  const headerPositions = await Promise.all(
    headerOrder.map(async (item) => (await center(item)).x),
  );
  expect(headerPositions).toEqual([...headerPositions].sort((a, b) => a - b));
  await divider.focus();
  await divider.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Assets' })).toHaveAttribute('aria-selected', 'true');
  const openWidth = (await page.locator('.kator-workspace-sidebar').boundingBox())!.width;
  await page.getByRole('tab', { name: 'Agent' }).click();
  const preview = await page.locator('.kator-center-column').elementHandle();

  await trigger.press('Space');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  await expect(divider).toHaveCount(0);
  await expect(page.getByRole('tablist', { name: 'Sidebar views' })).toHaveCount(0);
  await expect
    .poll(async () => (await workspace.boundingBox())!.width)
    .toBe((await columns.boundingBox())!.width);
  expect(await preview?.evaluate((element) => element.isConnected)).toBe(true);
  const shots = process.env['KATOR_E2E_SHOTS'];
  if (shots) await page.screenshot({ path: path.join(shots, 'sidebar-collapsed.png') });

  await trigger.press('Enter');
  await expect(page.getByRole('tab', { name: 'Agent' })).toHaveAttribute('aria-selected', 'true');
  await expect
    .poll(async () => (await page.locator('.kator-workspace-sidebar').boundingBox())!.width)
    .toBeCloseTo(openWidth, 0);
  if (shots) await page.screenshot({ path: path.join(shots, 'sidebar-expanded.png') });

  const pane = page.locator('.kator-sidebar-pane');
  // The sidebar opens and closes in one step, so the preview and timeline never slide along.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const expanded of [false, true]) {
    const widths = await pane.evaluate(
      async (panel, triggerId) => {
        const measurements: number[] = [];
        const button = document.getElementById(triggerId!);
        const step = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        measurements.push(panel.getBoundingClientRect().width);
        button?.click();
        for (let frame = 0; frame < 20; frame += 1) {
          await step();
          measurements.push(panel.getBoundingClientRect().width);
        }
        return measurements;
      },
      await trigger.getAttribute('id'),
    );
    await expect(trigger).toHaveAttribute('aria-expanded', String(expanded));
    expect(
      widths.some((width) => width > 8 && width < openWidth - 8),
      widths.join(', '),
    ).toBe(false);
    expect(widths.at(-1)).toBeCloseTo(expanded ? openWidth : 0, 0);
  }
  expect(await project.revision()).toBe(before);
});

test.describe('locks', () => {
  test('a locked track refuses edits', async ({ page, project }) => {
    await openEditor(page);
    let revision = await project.revision();
    await page.getByRole('button', { name: 'Lock V1' }).click();
    revision = await expectExactlyOneRevision(project, revision);
    expect((await project.snapshot()).document.tracks[0]?.locked).toBe(true);

    const still = clip(page, 'still card');
    await expect(still).toHaveAccessibleName(/, locked$/);
    // No trim handles, and a drag does nothing.
    await expect(still.locator('[data-trim-edge]')).toHaveCount(0);
    const start = await center(still);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 2 * PX_PER_SECOND, start.y, { steps: 10 });
    await page.mouse.up();

    // Keyboard split and nudge are refused too.
    await clip(page, 'bars a').click();
    await seek(page, 1);
    await page.keyboard.press('s');
    await still.click();
    await page.keyboard.press('.');
    await expectNoRevision(project, revision);
    expect((await project.clip('clip-04')).at.ticks).toBe('300');
    expect((await project.snapshot()).document.tracks[0]?.clips).toHaveLength(4);

    // The server is the authority: a direct edit on the locked track is rejected.
    const status = await project.postEdit(revision, [
      {
        kind: 'move',
        clipId: 'clip-04',
        trackId: 'v1',
        at: { ticks: '330', rateNumerator: 30, rateDenominator: 1 },
      },
    ]);
    expect(status).toBeGreaterThanOrEqual(400);
    expect(await project.revision()).toBe(revision);
  });
});

test.describe('insert and remove', () => {
  test('Delete leaves a gap, undo restores, and media selection cannot delete timeline clips', async ({
    page,
    project,
  }) => {
    await openEditor(page);
    await clip(page, 'bars a').click();
    const before = await project.revision();
    await page.keyboard.press('Delete');
    await expectExactlyOneRevision(project, before);
    expect(
      (await project.snapshot()).document.tracks
        .flatMap((t) => t.clips)
        .some((c) => c.id === 'clip-01'),
    ).toBe(false);
    expect((await project.clip('clip-02')).at.ticks).toBe('120');
    const removed = await project.revision();
    await page.keyboard.press('Control+z');
    await expectExactlyOneRevision(project, removed);
    expect((await project.clip('clip-01')).at.ticks).toBe('0');
    await page.getByRole('option').first().click();
    const restored = await project.revision();
    await page.keyboard.press('Delete');
    await expectNoRevision(project, restored);
  });

  test('Delete undo preserves edits accepted by another client', async ({ page, project }) => {
    await openEditor(page);
    await clip(page, 'bars a').click();
    const before = await project.revision();
    await page.keyboard.press('Delete');
    const deletion = await expectExactlyOneRevision(project, before);
    expect(
      await project.postEdit(deletion, [
        {
          kind: 'move',
          clipId: 'clip-02',
          trackId: 'v1',
          at: { ticks: '150', rateNumerator: 30, rateDenominator: 1 },
        },
      ]),
    ).toBe(200);
    const newer = await project.revision();
    await page.keyboard.press('Control+z');
    await expect(
      page.getByRole('status').filter({ hasText: 'Later edits are protected' }),
    ).toBeVisible();
    expect(await project.revision()).toBe(newer);
    expect((await project.clip('clip-02')).at.ticks).toBe('150');
    expect(
      (await project.snapshot()).document.tracks
        .flatMap((t) => t.clips)
        .some((c) => c.id === 'clip-01'),
    ).toBe(false);
  });

  test('undo and redo cross deletion, move, and trim checkpoints', async ({ page, project }) => {
    await openEditor(page);
    let revision = await project.revision();
    const edit = async (key: string) => {
      await page.keyboard.press(key);
      revision = await expectExactlyOneRevision(project, revision);
    };
    await clip(page, 'bars a').click();
    await edit('Delete');
    await clip(page, 'bars b').click();
    await edit(',');
    await seek(page, 5);
    await edit('w');
    const edited = await project.clip('clip-02');
    expect(edited.at.ticks).toBe('119');
    expect(edited.sourceOut.ticks).toBe('31');

    await edit('Control+z');
    expect((await project.clip('clip-02')).sourceOut.ticks).toBe('90');
    await edit('Control+z');
    expect((await project.clip('clip-02')).at.ticks).toBe('120');
    await edit('Control+z');
    expect((await project.clip('clip-01')).at.ticks).toBe('0');

    await edit('Control+Shift+z');
    expect(
      (await project.snapshot()).document.tracks
        .flatMap((track) => track.clips)
        .some((clip) => clip.id === 'clip-01'),
    ).toBe(false);
    await edit('Control+Shift+z');
    await edit('Control+Shift+z');
    expect(await project.clip('clip-02')).toEqual(edited);
  });

  test('media drag and keyboard insertion each create one accepted revision', async ({
    page,
    project,
  }) => {
    await openEditor(page);
    const before = await project.revision();
    const source = page.getByRole('option').first();
    const lane = page.locator('.kator-timeline-track-lane').first();
    const sourceBox = (await source.boundingBox())!;
    const laneBox = (await lane.boundingBox())!;
    await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(laneBox.x + 540, laneBox.y + 20, { steps: 10 });
    const dropPreview = page.locator('.kator-media-drop-preview[data-active="true"]');
    await expect(dropPreview).toHaveCount(1);
    const previewBox = (await dropPreview.boundingBox())!;
    expect(previewBox.width).toBeGreaterThan(0);
    expect(previewBox.height).toBeGreaterThan(0);
    expect(previewBox.x).toBeGreaterThanOrEqual(laneBox.x);
    await page.mouse.up();
    await expectExactlyOneRevision(project, before);
    const afterDrop = await project.snapshot();
    // A video with sound lands as a linked picture and sound.
    expect(afterDrop.document.tracks.flatMap((t) => t.clips)).toHaveLength(6);
    for (const track of afterDrop.document.tracks) {
      const spans = track.clips
        .map((clip) => ({
          start: Number(clip.at.ticks),
          end: Number(clip.at.ticks) + Number(clip.sourceOut.ticks) - Number(clip.sourceIn.ticks),
        }))
        .sort((a, b) => a.start - b.start);
      for (let index = 1; index < spans.length; index += 1) {
        expect(spans[index]!.start).toBeGreaterThanOrEqual(spans[index - 1]!.end);
      }
    }
    await source.click();
    const dragged = await project.revision();
    await page.keyboard.press('i');
    await expectExactlyOneRevision(project, dragged);
    expect((await project.snapshot()).document.tracks.flatMap((t) => t.clips)).toHaveLength(8);
  });
});

test('foreign media drops and cancelled media drags create no revision', async ({
  page,
  project,
}) => {
  await openEditor(page);
  const before = await project.revision();
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.setData(
      'application/x-kator-media',
      JSON.stringify({ projectId: 'another-project', mediaId: 'asset-01' }),
    );
    return data;
  });
  await page
    .locator('.kator-timeline-track-lane')
    .first()
    .dispatchEvent('drop', { dataTransfer: transfer });
  await transfer.dispose();
  const source = page.getByRole('option').first();
  const point = await center(source);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 40, point.y + 40, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expectNoRevision(project, before);
});

test.describe('preview monitor', () => {
  for (const size of [
    { width: 900, height: 670 },
    { width: 1280, height: 800 },
    { width: 1920, height: 1080 },
  ]) {
    test(`the inspector toggle stays clear of the picture at ${String(size.width)}x${String(size.height)}`, async ({
      page,
      project,
    }) => {
      await page.setViewportSize(size);
      await openEditor(page);
      expect(await project.revision()).toBe('rev-0001');
      const toggle = await page
        .getByRole('button', { name: 'Toggle inspector panel' })
        .boundingBox();
      // The viewport, not the stage: a zoomed stage can scroll to any point inside it.
      const viewport = await page.locator('.kator-preview-viewport').boundingBox();
      if (!toggle || !viewport) throw new Error('Preview monitor is not laid out');
      expect(toggle.y + toggle.height).toBeLessThanOrEqual(viewport.y);
    });
  }
});
test('agent chat keeps long bilingual replies readable and restores drafts', async ({
  page,
  project,
}) => {
  const { metadata } = await project.snapshot();
  await page.addInitScript((projectId) => {
    const timestamp = new Date().toISOString();
    localStorage.setItem(
      'kator.chat.history.' + encodeURIComponent(projectId),
      JSON.stringify([
        {
          id: 'q',
          role: 'user',
          timestamp,
          text: 'Review captions',
          sharedHistory: { included: 4, omitted: 3, provider: 'antigravity' },
        },
        {
          id: 'r',
          role: 'assistant',
          timestamp,
          text: '**កាត់ត**\n\n' + '- **Cue 1** ការងារ (work)\n'.repeat(80),
        },
      ]),
    );
  }, metadata.projectId);
  await openEditor(page, { stabilize: false });
  const agent = page.getByRole('tab', { name: /^Agent/ });
  await agent.click();
  const log = page.getByRole('log', { name: 'Agent chat' });
  await expect(log.locator('strong').first()).toHaveText('កាត់ត');
  await expect(log.locator('.kator-chat-shared')).toHaveText(
    '4 of 7 earlier messages shared with Antigravity',
  );
  for (const width of [280, 320, 416]) {
    await page.locator('.kator-workspace-sidebar').evaluate((el, w) => {
      el.style.width = w + 'px';
    }, width);
    await expect
      .poll(() => log.evaluate((el) => Math.round(el.getBoundingClientRect().width)))
      .toBe(width);
    await expect.poll(() => log.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  await page.locator('.kator-workspace-sidebar').evaluate((el) => el.style.removeProperty('width'));
  await log.evaluate((el) => el.scrollTo({ top: 0 }));
  const jump = page.getByRole('button', { name: 'Jump to latest' });
  await expect(jump).toBeVisible();
  const chat = page.getByRole('textbox', { name: 'Message the agent' });
  await chat.fill('កាត់ត');
  await page.getByRole('tab', { name: /^Assets/ }).click();
  await agent.click();
  await expect(chat).toHaveValue('កាត់ត');
  await expect(jump).toBeVisible();
  await test.info().attach('Bilingual chat', {
    body: await page
      .locator('.kator-workspace-sidebar')
      .screenshot({ path: test.info().outputPath('chat.png') }),
    contentType: 'image/png',
  });
  await jump.click();
  await expect(jump).toBeHidden();
  await expect
    .poll(() => log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThan(2);
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(chat).toHaveValue('');
  await expect(log.locator('strong')).toHaveCount(0);
  await page.getByRole('button', { name: 'Chats' }).click();
  await page
    .getByRole('dialog', { name: 'Chats' })
    .getByRole('button', { name: /^Review captions/ })
    .click();
  await expect(chat).toHaveValue('កាត់ត');
  await expect(log.locator('strong').first()).toHaveText('កាត់ត');
  const chats = page.getByRole('dialog', { name: 'Chats' });
  const choose = async (item: string) => {
    await page.getByRole('button', { name: 'Chats' }).click();
    await chats.getByRole('button', { name: /^Options for/ }).click();
    await page.getByRole('menuitem', { name: item }).click();
  };
  await choose('Rename…');
  await page.getByRole('textbox', { name: 'Name' }).fill('Captions');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Chats' }).click();
  await expect(chats.getByRole('button', { name: /^Captions/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await choose('Delete');
  await expect(log.locator('strong').first()).toBeVisible();
  await page.locator('[data-agent-confirm="Deletes this chat"]').click();
  await expect(log.locator('strong')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Chats' })).toHaveCount(0);
  await expectNoRevision(project, metadata.activeRevision);
});

test('accepts a staged edit directly in chat with one revision', async ({ page, project }) => {
  await openEditor(page);
  const before = await project.revision();
  await page.getByRole('tab', { name: /^Agent/ }).click();
  await page.getByRole('textbox', { name: 'Message the agent' }).fill('Trim clip-04');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const accept = page.getByRole('button', { name: 'Accept', exact: true });
  const allow = page.getByRole('button', { name: 'Allow', exact: true });
  await expect(accept.or(allow).first()).toBeVisible();
  if (await allow.isVisible()) await allow.click();
  await expect(accept).toBeEnabled();
  expect(await project.revision()).toBe(before);
  await page
    .locator('.kator-workspace-sidebar')
    .screenshot({ path: test.info().outputPath('proposal.png') });
  await page.locator('.kator-chat-model').click();
  await page.getByRole('button', { name: /^Edit mode: / }).click();
  await page.getByRole('button', { name: 'Auto edit', exact: true }).click();
  await page.keyboard.press('Escape');
  await expectNoRevision(project, before);
  await accept.click();
  // Its receipt; the Accepted badge is only for Propose edits.
  await expect(
    page.getByRole('log', { name: 'Agent chat' }).locator('.chat-receipt'),
  ).toBeVisible();
  await expectExactlyOneRevision(project, before);
  await expect(page.getByRole('region', { name: 'Staged proposal review' })).toBeHidden();
});

test('auto edit applies only new turns and persists on reload', async ({ page, project }) => {
  await openEditor(page);
  const before = await project.revision();
  await page.getByRole('tab', { name: /^Agent/ }).click();
  const mode = page.getByRole('button', { name: /^Edit mode: / });
  await page.locator('.kator-chat-model').click();
  await mode.click();
  await expect(page.getByRole('button', { name: 'Propose edits', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Auto edit', exact: true }).click();
  await expect(mode).toContainText('Auto edit');
  await page.keyboard.press('Escape');
  await page.getByRole('textbox', { name: 'Message the agent' }).fill('Trim clip-04');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const accepted = page.getByRole('log', { name: 'Agent chat' }).locator('.chat-receipt');
  const allow = page.getByRole('button', { name: 'Allow', exact: true });
  await expect(accepted.or(allow).first()).toBeVisible();
  if (await allow.isVisible()) await allow.click();
  await expect(accepted).toBeVisible();
  await expectExactlyOneRevision(project, before);
  await page.reload();
  await page.getByRole('tab', { name: /^Agent/ }).click();
  await page.locator('.kator-chat-model').click();
  await mode.click();
  await expect(page.getByRole('button', { name: 'Auto edit', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('edit mode settings and chat share global permissions', async ({ page, project }) => {
  await openEditor(page);
  const before = await project.revision();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Edit mode', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Full access', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Full access', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await dialog.screenshot({ path: test.info().outputPath('edit-mode.png') });
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: /^Agent/ }).click();
  const mode = page.getByRole('button', { name: /^Edit mode: / });
  await page.locator('.kator-chat-model').click();
  await expect(mode).toContainText('Full access');
  const other = await page.context().newPage();
  await openEditor(other);
  await other.getByRole('tab', { name: /^Agent/ }).click();
  const otherMode = other.getByRole('button', { name: /^Edit mode: / });
  await other.locator('.kator-chat-model').click();
  await expect(otherMode).toContainText('Full access');
  await mode.click();
  await page.getByRole('button', { name: 'Propose edits', exact: true }).click();
  await expect(mode).not.toContainText('Full access');
  await expect(otherMode).not.toContainText('Full access');
  await other.close();
  await expectNoRevision(project, before);
});

test('compact Khmer edit mode keeps choices and active access visible', async ({
  page,
  project,
}) => {
  await project.revision();
  await page.setViewportSize({ width: 1024, height: 660 });
  await page.addInitScript(() => {
    localStorage.setItem('kator.settings.locale', 'km');
    localStorage.setItem('kator.settings.theme', 'light');
    localStorage.setItem('kator.agent.editMode', 'full');
  });
  await openEditor(page, { expectProject: false, stabilize: false });
  await page.locator('#tab-agent').click();
  await page.locator('.kator-chat-model').click();
  const trigger = page.locator('.kator-chat-mode--elevated');
  await trigger.click();
  const popup = page.locator('.kator-chat-mode-popover');
  await expect(popup).toBeVisible();
  await popup.screenshot({ path: test.info().outputPath('picker.png') });
  await page.keyboard.press('Escape');
  await page.screenshot({ path: test.info().outputPath('composer.png') });
  const badge = trigger.locator('span').last();
  expect.soft(await badge.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'ការកំណត់', exact: true }).click();
  await page.getByRole('button', { name: 'របៀបកែសម្រួល', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.screenshot({ path: test.info().outputPath('settings-km.png') });
  await expect(dialog.locator('.edit-mode-copy')).toHaveCount(3);
  for (const el of await dialog.locator('.edit-mode-copy').all())
    expect(await el.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
});

test('a message sent while the agent starts waits for its turn', async ({ page, project }) => {
  await project.revision();
  await openEditor(page);
  await page.getByRole('tab', { name: /^Agent/ }).click();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/projects/*/sessions', async (route) => {
    await wait;
    await route.continue();
  });
  const chat = page.getByRole('textbox', { name: 'Message the agent' });
  await chat.fill('Trim clip-04');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const request = page.waitForRequest(
    (req) => req.method() === 'POST' && req.url().endsWith('/sessions'),
  );
  await send.click();
  await request;
  try {
    await chat.fill('Trim clip-04 again');
    await chat.press('Enter');
    await expect(page.getByRole('group', { name: 'Sends next' })).toContainText(
      'Trim clip-04 again',
    );
    await expect(chat).toHaveValue('');
    await chat.fill('Next draft');
  } finally {
    release();
  }
  // The second message refines the waiting edit, so its edit replaces the first one.
  await expect(
    page.getByRole('log', { name: 'Agent chat' }).getByText('Replaced', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(1);
  await expect(page.locator('.kator-chat-bubble')).toHaveText([
    'Trim clip-04',
    'Trim clip-04 again',
  ]);
  await expect(chat).toHaveValue('Next draft');
});
