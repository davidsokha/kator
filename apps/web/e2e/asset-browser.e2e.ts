import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  expect,
  newProject,
  openEditor,
  revisionNumber,
  test,
  waitForMediaSettled,
} from './harness.js';

const SCREENSHOT_DIR = process.env['KATOR_ASSET_BROWSER_SHOTS'] ?? '';

function shotPath(name: string): string {
  return SCREENSHOT_DIR ? `${SCREENSHOT_DIR}/${name}` : test.info().outputPath(name);
}

/** Calm muted neutral synthetic clips with subtle architectural shapes (no SMPTE bars). */
function makeCalmMedia(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const specs: { name: string; args: string[] }[] = [
    {
      name: 'scene_a.mp4',
      args: [
        '-f',
        'lavfi',
        '-i',
        'color=c=#252a2e:s=640x360:r=30:d=4,drawbox=x=0:y=220:w=640:h=140:color=#1d2124@1:t=fill,drawbox=x=44:y=46:w=552:h=214:color=#2f363c@1:t=fill,drawbox=x=96:y=92:w=196:h=168:color=#404950@1:t=fill,drawbox=x=326:y=118:w=220:h=142:color=#384046@1:t=fill,drawbox=x=358:y=148:w=156:h=82:color=#4c565e@1:t=fill',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=4',
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '64k',
        '-shortest',
      ],
    },
    {
      name: 'scene_b.mp4',
      args: [
        '-f',
        'lavfi',
        '-i',
        'color=c=#262925:s=640x360:r=30:d=3,drawbox=x=0:y=228:w=640:h=132:color=#1e201d@1:t=fill,drawbox=x=58:y=56:w=524:h=204:color=#333832@1:t=fill,drawbox=x=168:y=96:w=304:h=164:color=#454b43@1:t=fill',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
      ],
    },
  ];
  for (const { name, args } of specs) {
    execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args, path.join(dir, name)], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  }
}

interface LayoutMetrics {
  readonly label: string;
  readonly viewport: { width: number; height: number };
  readonly leftWidth: number;
  readonly rightWidth: number;
  readonly stage: { width: number; height: number } | null;
  readonly totalDurationVisible: boolean;
  readonly playVisible: boolean;
  readonly selectedCardInView: boolean | null;
  readonly cardColumns: number;
  readonly previewScrollHeight: number | null;
  readonly previewClientHeight: number | null;
  readonly previewClipped: boolean | null;
  readonly favoriteOverlapsThumb: number;
  readonly loadedFonts: readonly string[];
}

async function measureLayout(page: Page, label: string): Promise<LayoutMetrics> {
  return page.evaluate((name) => {
    const rect = (sel: string) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
    const left = rect('.kator-workspace-sidebar');
    const right = rect('.kator-side-panel--right');
    const stage = rect('.kator-preview-stage__clip') ?? rect('.kator-preview-stage');
    const duration = document.querySelector('.kator-preview-transport__side > .kator-muted');
    const durStyle = duration ? window.getComputedStyle(duration) : null;
    const play = document.querySelector('.kator-preview-play');
    const selected = document.querySelector('.kator-asset-card[aria-selected="true"]');
    const scroller = document.querySelector('.kator-asset-browser__scroll');
    let selectedCardInView: boolean | null = null;
    if (selected && scroller) {
      const s = selected.getBoundingClientRect();
      const c = scroller.getBoundingClientRect();
      selectedCardInView = s.top >= c.top - 2 && s.bottom <= c.bottom + 2;
    }
    const previewBody = document.querySelector('.kator-asset-preview__body');
    const previewScrollHeight = previewBody ? Math.round(previewBody.scrollHeight) : null;
    const previewClientHeight = previewBody ? Math.round(previewBody.clientHeight) : null;
    const previewClipped =
      previewBody !== null ? previewBody.scrollHeight > previewBody.clientHeight + 1 : null;
    let favoriteOverlapsThumb = 0;
    for (const wrap of document.querySelectorAll('.kator-asset-card-wrap')) {
      const fav = wrap.querySelector('.kator-asset-card__favorite');
      const thumb = wrap.querySelector('.kator-asset-thumb');
      if (!fav || !thumb) continue;
      const f = fav.getBoundingClientRect();
      const t = thumb.getBoundingClientRect();
      if (f.width === 0 || f.height === 0 || t.width === 0 || t.height === 0) continue;
      const overlapX = Math.min(f.right, t.right) - Math.max(f.left, t.left);
      const overlapY = Math.min(f.bottom, t.bottom) - Math.max(f.top, t.top);
      if (overlapX > 0.5 && overlapY > 0.5) favoriteOverlapsThumb += 1;
    }
    const cards = [...document.querySelectorAll('.kator-asset-card')].slice(0, 4);
    const tops = cards.map((el) => Math.round(el.getBoundingClientRect().top));
    const cardColumns =
      tops.length >= 2 ? tops.filter((top) => Math.abs(top - tops[0]!) <= 4).length : tops.length;
    const loadedFonts = [...document.fonts]
      .filter((font) => font.status === 'loaded')
      .map((font) => font.family.replace(/["']/g, ''));
    return {
      label: name,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      leftWidth: Math.round(left?.width ?? 0),
      rightWidth: Math.round(right?.width ?? 0),
      stage: stage ? { width: Math.round(stage.width), height: Math.round(stage.height) } : null,
      totalDurationVisible: Boolean(
        duration && durStyle && durStyle.display !== 'none' && durStyle.visibility !== 'hidden',
      ),
      playVisible: Boolean(play && play.getBoundingClientRect().height > 0),
      selectedCardInView,
      cardColumns,
      previewScrollHeight,
      previewClientHeight,
      previewClipped,
      favoriteOverlapsThumb,
      loadedFonts: [...new Set(loadedFonts)].sort(),
    };
  }, label);
}

test('captures matched EN/KM matrix, focus, list, empty, voices, sounds, and real edit', async ({
  page,
}, testInfo) => {
  const calmDir = testInfo.outputPath('calm-media');
  makeCalmMedia(calmDir);
  const project = newProject(calmDir);
  await project.start();
  const metrics: LayoutMetrics[] = [];

  try {
    // --- DESKTOP 1280x800 EN ---
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page, { expectProject: false });
    await expect(page.getByRole('button', { name: /^scene a on /i })).toBeVisible();
    await waitForMediaSettled(page);

    const categories = page.getByRole('group', { name: 'Asset categories' });
    const menu = page.locator('[data-slot="select-content"]');

    // Unselected EN 1280x800
    await categories.getByRole('button', { name: 'Built-in', exact: true }).click();
    await expect(page.getByRole('option')).toHaveCount(49);
    metrics.push(await measureLayout(page, '1280x800-en-unselected'));
    await page.screenshot({ path: shotPath('01-1280-en-unselected.png') });

    // Selected EN 1280x800 (Glow hook) + visible keyboard focus ring on card
    const glowEn = page.getByRole('option', { name: /Glow hook/ });
    await glowEn.focus();
    await glowEn.click();
    await expect(page.getByRole('region', { name: 'Preview Glow hook' })).toBeVisible();
    const m1280EnSel = await measureLayout(page, '1280x800-en-selected');
    metrics.push(m1280EnSel);
    expect(m1280EnSel.favoriteOverlapsThumb).toBe(0);
    await page.screenshot({ path: shotPath('02-1280-en-selected-focus.png') });

    // Titles legible specimens
    await page.getByRole('combobox', { name: 'Built-in asset filters' }).click();
    await menu.getByRole('option', { name: /Titles/ }).click();
    await page.getByRole('option', { name: /Lower third/ }).click();
    await expect(page.getByRole('region', { name: 'Preview Lower third' })).toBeVisible();
    await page.screenshot({ path: shotPath('03-1280-titles.png') });

    // Shapes preview (verifies no "Latin only" on non-language assets)
    await page.getByRole('combobox', { name: 'Built-in asset filters' }).click();
    await menu.getByRole('option', { name: /Shapes/ }).click();
    await page.getByRole('option', { name: /Arrow/ }).click();
    const shapesPreview = page.getByRole('region', { name: 'Preview Arrow' });
    await expect(shapesPreview).toBeVisible();
    await expect(shapesPreview).not.toContainText('Latin only');
    expect((await measureLayout(page, '1280x800-shapes')).favoriteOverlapsThumb).toBe(0);
    await page.screenshot({ path: shotPath('04-1280-shapes.png') });

    // Real shape insertion -> rev-0002
    const revBefore = revisionNumber(await project.revision());
    await page.getByRole('button', { name: 'Add shape' }).click();
    await expect.poll(async () => revisionNumber(await project.revision())).toBe(revBefore + 1);

    // Transitions with cut selected + shorter warning (with Fade through black guidance)
    await page
      .getByRole('button', { name: /scene b/i })
      .first()
      .click();
    await page.getByRole('combobox', { name: 'Built-in asset filters' }).click();
    await menu.getByRole('option', { name: /Transitions/ }).click();
    await page.getByRole('option', { name: /Circle/ }).click();
    const transitionPreview1280 = page.getByRole('region', { name: 'Preview Circle' });
    await expect(transitionPreview1280).toBeVisible();
    await expect(transitionPreview1280).toContainText('Fade through black');
    expect((await measureLayout(page, '1280x800-transitions')).favoriteOverlapsThumb).toBe(0);
    await page.screenshot({ path: shotPath('05-1280-transitions.png') });

    // Sounds list view
    await page.getByRole('button', { name: 'List view' }).click();
    await page.getByRole('combobox', { name: 'Built-in asset filters' }).click();
    await menu.getByRole('option', { name: /Sounds/ }).click();
    await page.getByRole('option', { name: 'Whoosh', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Preview Whoosh' })).toBeVisible();
    await page.screenshot({ path: shotPath('06-1280-sounds-list.png') });

    // Voices grid view with concise distinct names
    await page.getByRole('button', { name: 'Grid view' }).click();
    await page.getByRole('combobox', { name: 'Built-in asset filters' }).click();
    await menu.getByRole('option', { name: /Voices/ }).click();
    await page.getByRole('option', { name: /Warm Narrator/ }).click();
    await expect(page.getByRole('region', { name: /Preview Warm Narrator/ })).toBeVisible();
    await page.screenshot({ path: shotPath('07-1280-voices.png') });

    // Empty search results inside scoped category (with Clear search & Search all)
    await page.getByRole('searchbox', { name: 'Search assets' }).fill('no-such-asset-xyz');
    await expect(page.getByText('No matching assets')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Search all' })).toBeVisible();
    await page.screenshot({ path: shotPath('08-1280-empty.png') });
    await page.getByRole('button', { name: 'Clear search' }).first().click();

    // Verify Built-in toolbar favorites toggle replaces the dead scope row
    const favToggleEn = page.getByRole('button', { name: 'Show favorite assets' });
    await expect(favToggleEn).toBeVisible();
    await expect(page.locator('.kator-asset-scope')).toHaveCount(0);
    await favToggleEn.click();
    await expect(favToggleEn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('No favorite assets yet')).toBeVisible();
    await favToggleEn.click();
    await expect(favToggleEn).toHaveAttribute('aria-pressed', 'false');

    // --- TIGHT 900x670 EN (identical unselected & selected) ---
    await page.evaluate(() => {
      window.localStorage.setItem('kator.settings.locale', 'en');
    });
    await page.setViewportSize({ width: 900, height: 670 });
    await page.reload();
    await expect(page.getByRole('button', { name: /^scene a /i }).first()).toBeVisible();
    await waitForMediaSettled(page);
    await page.evaluate(() => document.fonts.ready);
    await page
      .getByRole('group', { name: 'Asset categories' })
      .getByRole('button', { name: 'Built-in', exact: true })
      .click();
    await expect(page.getByRole('option')).toHaveCount(49);
    const m900EnUnsel = await measureLayout(page, '900x670-en-unselected');
    metrics.push(m900EnUnsel);
    expect(m900EnUnsel.favoriteOverlapsThumb).toBe(0);
    await page.screenshot({ path: shotPath('09-900-en-unselected.png') });

    await page.getByRole('option', { name: /Glow hook/ }).click();
    await expect(page.getByRole('region', { name: 'Preview Glow hook' })).toBeVisible();
    const m900EnSel = await measureLayout(page, '900x670-en-selected');
    metrics.push(m900EnSel);
    expect(m900EnSel.previewClipped).toBe(false);
    expect(m900EnSel.favoriteOverlapsThumb).toBe(0);
    expect(m900EnSel.selectedCardInView).toBe(true);
    await page.screenshot({ path: shotPath('10-900-en-selected.png') });

    // Tight 900x670 EN: taller transition tray + actual timeline clip selected in narrow inspector
    await page
      .getByRole('button', { name: /scene b/i })
      .first()
      .click();
    await expect(page.locator('.kator-side-panel--right')).toContainText(/scene b/i);
    await page.getByRole('combobox', { name: 'Built-in asset filters' }).click();
    await menu.getByRole('option', { name: /Transitions/ }).click();
    await page.getByRole('option', { name: /Circle/ }).click();
    const transitionPreview900En = page.getByRole('region', { name: 'Preview Circle' });
    await expect(transitionPreview900En).toBeVisible();
    await expect(transitionPreview900En).toContainText('Fade through black');
    const m900EnTrans = await measureLayout(page, '900x670-en-transition-tray');
    metrics.push(m900EnTrans);
    expect(m900EnTrans.previewClipped).toBe(false);
    expect(m900EnTrans.favoriteOverlapsThumb).toBe(0);
    await page.screenshot({ path: shotPath('16-900-en-transition-tray.png') });

    // Tight 900x670 EN: taller voice tray
    await page.getByRole('combobox', { name: 'Built-in asset filters' }).click();
    await menu.getByRole('option', { name: /Voices/ }).click();
    await page.getByRole('option', { name: /Warm Narrator/ }).click();
    await expect(page.getByRole('region', { name: /Preview Warm Narrator/ })).toBeVisible();
    const m900EnVoice = await measureLayout(page, '900x670-en-voice-tray');
    metrics.push(m900EnVoice);
    expect(m900EnVoice.previewClipped).toBe(false);
    expect(m900EnVoice.favoriteOverlapsThumb).toBe(0);
    const enVoiceCheck = await page.evaluate(() => {
      const cards = [
        ...document.querySelectorAll('.kator-asset-card-wrap[data-category="voices"]'),
      ];
      return cards.map((card) => {
        const sub = card.querySelector('.kator-asset-thumb__voice-meta') as HTMLElement | null;
        const name = card.querySelector('.kator-asset-card__name') as HTMLElement | null;
        const subHidden = !sub || window.getComputedStyle(sub).display === 'none';
        const nameFits = Boolean(name && name.scrollWidth <= name.clientWidth + 1);
        return { text: name?.textContent ?? '', subHidden, nameFits };
      });
    });
    expect(enVoiceCheck.length).toBeGreaterThan(0);
    expect(enVoiceCheck.every((row) => row.subHidden && row.nameFits)).toBe(true);
    await page.screenshot({ path: shotPath('17-900-en-voice-tray.png') });

    // Narrow inspector with actual timeline clip selected (EN)
    await page.getByRole('button', { name: 'Close preview' }).click();
    await page
      .getByRole('button', { name: /scene b/i })
      .first()
      .click();
    await expect(page.locator('.kator-side-panel--right')).toContainText(/scene b/i);
    await page.screenshot({ path: shotPath('18-900-en-clip-inspector.png') });

    // --- DESKTOP 1280x800 KM (identical unselected & selected) ---
    await page.evaluate(() => {
      window.localStorage.setItem('kator.settings.locale', 'km');
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await expect(page.getByRole('button', { name: /^scene a /i }).first()).toBeVisible();
    await waitForMediaSettled(page);
    await page.evaluate(() => document.fonts.ready);
    await page
      .getByRole('group', { name: 'ប្រភេទធនធាន' })
      .getByRole('button', { name: 'ស្រាប់', exact: true })
      .click();
    await expect(page.getByRole('option')).toHaveCount(49);
    metrics.push(await measureLayout(page, '1280x800-km-unselected'));
    await page.screenshot({ path: shotPath('11-1280-km-unselected.png') });

    await page.getByRole('option', { name: /ពន្លឺដិត/ }).click();
    await expect(page.getByRole('region', { name: 'មើលជាមុន ពន្លឺដិត' })).toBeVisible();
    metrics.push(await measureLayout(page, '1280x800-km-selected'));
    await page.screenshot({ path: shotPath('12-1280-km-selected.png') });

    // --- TIGHT 900x670 KM (identical unselected & selected + Khmer filter check) ---
    await page.setViewportSize({ width: 900, height: 670 });
    await page.reload();
    await expect(page.getByRole('button', { name: /^scene a /i }).first()).toBeVisible();
    await waitForMediaSettled(page);
    await page.evaluate(() => document.fonts.ready);
    await page
      .getByRole('group', { name: 'ប្រភេទធនធាន' })
      .getByRole('button', { name: 'ស្រាប់', exact: true })
      .click();
    await expect(page.getByRole('option')).toHaveCount(49);
    metrics.push(await measureLayout(page, '900x670-km-unselected'));
    await page.screenshot({ path: shotPath('13-900-km-unselected.png') });

    // Identical state to 10-900-en-selected.png (Built-in All, Glow hook / ពន្លឺដិត selected)
    await page.getByRole('option', { name: /ពន្លឺដិត/ }).click();
    await expect(page.getByRole('region', { name: 'មើលជាមុន ពន្លឺដិត' })).toBeVisible();
    const m900KmSel = await measureLayout(page, '900x670-km-selected');
    metrics.push(m900KmSel);
    expect(m900KmSel.previewClipped).toBe(false);
    expect(m900KmSel.favoriteOverlapsThumb).toBe(0);
    expect(m900KmSel.selectedCardInView).toBe(true);
    await page.screenshot({ path: shotPath('14-900-km-selected.png') });

    // Separate Khmer filter check verifying consistent dropdown counts (15 total, not 49)
    const khmerFilterBtn = page.getByRole('button', { name: 'ខ្មែរ', exact: true });
    await khmerFilterBtn.click();
    await expect(page.getByRole('combobox', { name: 'តម្រងធនធានស្រាប់' })).toContainText('ទាំងអស់ (15)');
    await page.screenshot({ path: shotPath('15-900-km-khmer-filter.png') });

    // Turn off Khmer filter and test taller transition/voice trays + narrow clip inspector (KM)
    await khmerFilterBtn.click();
    await expect(page.getByRole('combobox', { name: 'តម្រងធនធានស្រាប់' })).toContainText('ទាំងអស់ (49)');
    await page
      .getByRole('button', { name: /scene b/i })
      .first()
      .click();
    await expect(page.locator('.kator-side-panel--right')).toContainText(/scene b/i);
    await page.getByRole('combobox', { name: 'តម្រងធនធានស្រាប់' }).click();
    await menu.getByRole('option', { name: /អន្តរកាល/ }).click();
    await page.getByRole('option', { name: /រង្វង់/ }).click();
    const transitionPreview900Km = page.getByRole('region', { name: 'មើលជាមុន រង្វង់' });
    await expect(transitionPreview900Km).toBeVisible();
    await expect(transitionPreview900Km).toContainText('រសាត់តាមខ្មៅ');
    const m900KmTrans = await measureLayout(page, '900x670-km-transition-tray');
    metrics.push(m900KmTrans);
    expect(m900KmTrans.previewClipped).toBe(false);
    expect(m900KmTrans.favoriteOverlapsThumb).toBe(0);
    await page.screenshot({ path: shotPath('19-900-km-transition-tray.png') });

    await page.getByRole('combobox', { name: 'តម្រងធនធានស្រាប់' }).click();
    await menu.getByRole('option', { name: /សំឡេងនិយាយ/ }).click();
    await page.getByRole('option', { name: /Warm Narrator/ }).click();
    await expect(page.getByRole('region', { name: /មើលជាមុន Warm Narrator/ })).toBeVisible();
    const m900KmVoice = await measureLayout(page, '900x670-km-voice-tray');
    metrics.push(m900KmVoice);
    expect(m900KmVoice.previewClipped).toBe(false);
    expect(m900KmVoice.favoriteOverlapsThumb).toBe(0);
    const kmVoiceCheck = await page.evaluate(() => {
      const cards = [
        ...document.querySelectorAll('.kator-asset-card-wrap[data-category="voices"]'),
      ];
      return cards.map((card) => {
        const sub = card.querySelector('.kator-asset-thumb__voice-meta') as HTMLElement | null;
        const name = card.querySelector('.kator-asset-card__name') as HTMLElement | null;
        const subHidden = !sub || window.getComputedStyle(sub).display === 'none';
        const nameFits = Boolean(name && name.scrollWidth <= name.clientWidth + 1);
        return { text: name?.textContent ?? '', subHidden, nameFits };
      });
    });
    expect(kmVoiceCheck.length).toBeGreaterThan(0);
    expect(kmVoiceCheck.every((row) => row.subHidden && row.nameFits)).toBe(true);
    await page.screenshot({ path: shotPath('20-900-km-voice-tray.png') });

    await page.getByRole('button', { name: 'បិទការមើលជាមុន' }).click();
    await page
      .getByRole('button', { name: /scene b/i })
      .first()
      .click();
    await expect(page.locator('.kator-side-panel--right')).toContainText(/scene b/i);
    await page.screenshot({ path: shotPath('21-900-km-clip-inspector.png') });

    if (SCREENSHOT_DIR) {
      fs.writeFileSync(path.join(SCREENSHOT_DIR, 'metrics.json'), JSON.stringify(metrics, null, 2));
    }
    console.log('OPUS_METRICS=' + JSON.stringify(metrics));
  } finally {
    if (SCREENSHOT_DIR && metrics.length > 0) {
      fs.writeFileSync(path.join(SCREENSHOT_DIR, 'metrics.json'), JSON.stringify(metrics, null, 2));
    }
    await project.stop();
  }
});
