import type { Page } from '@playwright/test';
import { expect, openEditor, test } from './harness.js';

/** Opens the project again from Home and returns each distinct layout that was painted. */
async function layoutsOnReturn(page: Page, extra: string): Promise<string[]> {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.locator('.kator-home-back')).toBeVisible();
  return page.evaluate(async (panel) => {
    const parts = [
      '.kator-header-brand',
      '.kator-workspace-sidebar',
      '.kator-center-column',
      '.kator-preview-stage',
      '.kator-side-panel--right',
      '.kator-timeline-toolbar',
      '.kator-timeline-clip',
      panel,
    ];
    document.querySelector<HTMLElement>('.kator-home-back')!.click();
    const seen: string[] = [];
    const start = performance.now();
    while (performance.now() - start < 600) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const layout = parts
        .map((part) => {
          const rect = document.querySelector(part)?.getBoundingClientRect();
          return rect?.width
            ? `${part} ${[rect.x, rect.y, rect.width, rect.height].map(Math.round).join(',')}`
            : `${part} missing`;
        })
        .join(' | ');
      if (seen.at(-1) !== layout) seen.push(layout);
    }
    return seen;
  }, extra);
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`coming back from Home moves nothing (motion: ${reducedMotion})`, async ({
    page,
    project,
  }) => {
    await project.revision();
    await page.emulateMedia({ reducedMotion });
    // Not stabilized: that would turn off the motion this is about.
    await openEditor(page, { stabilize: false });
    // A saved width other than the default, which arrives after the panels appear.
    const divider = page.locator('.kator-sidebar-divider');
    const box = (await divider.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + 200, { steps: 4 });
    await page.mouse.up();
    const sidebar = page.locator('.kator-workspace-sidebar');
    const width = (await sidebar.boundingBox())!.width;
    expect(width).toBeGreaterThan(box.x + 50);

    for (const [tab, panel] of [
      ['#tab-media', '.kator-side-panel--left'],
      ['#tab-agent', '.kator-chat-model'],
    ] as const) {
      await page.locator(tab).click();
      const layouts = await layoutsOnReturn(page, panel);
      expect(layouts).toHaveLength(1);
      expect(layouts[0]).not.toContain('missing');
      expect((await sidebar.boundingBox())!.width).toBeCloseTo(width, 0);
    }

    await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    expect((await sidebar.boundingBox())?.width ?? 0).toBe(0);
    await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    expect((await sidebar.boundingBox())!.width).toBeCloseTo(width, 0);
  });
}

test('in a small window the side panels start narrow and can still be resized', async ({
  page,
  project,
}) => {
  await project.revision();
  await page.setViewportSize({ width: 900, height: 670 });
  await openEditor(page);
  const width = async (selector: string) => (await page.locator(selector).boundingBox())!.width;
  for (const [name, panel, toWider] of [
    ['Resize sidebar', '.kator-workspace-sidebar', 1],
    ['Resize inspector panel', '.kator-side-panel--right', -1],
  ] as const) {
    const before = await width(panel);
    expect(before).toBeGreaterThan(210);
    expect(before).toBeLessThan(235);
    const box = (await page.getByRole('separator', { name }).boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 50 * toWider, y, { steps: 5 });
    await page.mouse.up();
    expect(await width(panel)).toBeCloseTo(before + 50, -1);
  }
  // The preview keeps a usable share.
  expect(await width('.kator-center-column')).toBeGreaterThan(200);
});

test('Projects leaves the editor its room, and the choice to open it is remembered', async ({
  page,
  project,
}) => {
  await project.revision();
  await openEditor(page);
  const toggle = page.getByRole('button', { name: 'Projects', exact: true });
  const projects = page.locator('.kator-start__sidebar');
  const inspector = page.locator('.kator-side-panel--right');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(projects).toHaveCount(0);
  expect((await inspector.boundingBox())!.width).toBeCloseTo(320, -1);

  // Home always lists them, and that is not the choice for the editor.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(projects).toBeVisible();
  await page.locator('.kator-home-back').click();
  await expect(projects).toHaveCount(0);

  await toggle.click();
  await expect(projects).toBeVisible();
  await page.reload();
  await expect(projects).toBeVisible();
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  // With enough room it starts open, and nothing is squeezed.
  await page.evaluate(() => localStorage.removeItem('kator.projects.sidebar.open.v1'));
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.reload();
  await expect(projects).toBeVisible();
  expect((await inspector.boundingBox())!.width).toBeCloseTo(320, -1);
});
