import { expect, test } from '@playwright/test';

test.describe('PR B dev component gallery', () => {
  test('renders all gallery pages, control sizes, themes, and keyboard interactions in Chromium', async ({
    page,
  }) => {
    const openPage = async (label: string, heading: string) => {
      await page.getByRole('button', { name: label, exact: true }).click();
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    };

    for (const vp of [
      { width: 1280, height: 800 },
      { width: 900, height: 670 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto('/?gallery=1');
      await page.getByRole('heading', { name: /Kator Design System Gallery/ }).waitFor();
      await expect(
        page.getByRole('heading', { name: 'Foundations & tokens', exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Tokens & Palette' })).toBeVisible();

      for (const theme of ['dark', 'light'] as const) {
        await page.getByRole('button', { name: theme === 'dark' ? 'Dark' : 'Light' }).click();
        await expect
          .poll(() => page.evaluate(() => document.documentElement.dataset['theme']))
          .toBe(theme);

        await openPage('Actions & Buttons', 'Actions & Buttons');
        const actionMetrics = await page.evaluate(() => {
          const btnSm = [...document.querySelectorAll('button')].find(
            (b) => b.textContent?.trim() === 'Primary sm',
          )!;
          const btnMd = [...document.querySelectorAll('button')].find(
            (b) => b.textContent?.trim() === 'Secondary md',
          )!;
          const btnLg = [...document.querySelectorAll('button')].find(
            (b) => b.textContent?.trim() === 'Prominent lg (40px)',
          )!;
          return {
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            smH: Math.round(btnSm.getBoundingClientRect().height),
            mdH: Math.round(btnMd.getBoundingClientRect().height),
            lgH: Math.round(btnLg.getBoundingClientRect().height),
            btnRadii: [btnSm, btnMd, btnLg].map((el) => getComputedStyle(el).borderTopLeftRadius),
          };
        });
        expect(actionMetrics.overflow).toBe(false);
        expect(actionMetrics.smH).toBeGreaterThanOrEqual(28);
        expect(actionMetrics.mdH).toBeGreaterThanOrEqual(32);
        expect(actionMetrics.lgH).toBeGreaterThanOrEqual(40);
        expect(new Set(actionMetrics.btnRadii).size).toBe(1);
        await expect(page.getByRole('link', { name: 'Link button md' })).toBeVisible();

        await openPage('Forms & Inputs', 'Forms & Inputs');
        const inputMetrics = await page.evaluate(() => {
          const searchSm = document.querySelector(
            'input[aria-label="Search Khmer and English sm"]',
          ) as HTMLInputElement;
          const searchMd = document.querySelector(
            'input[aria-label="Search Khmer and English md"]',
          ) as HTMLInputElement;
          const searchLg = document.querySelector(
            'input[aria-label="Search Khmer and English lg"]',
          ) as HTMLInputElement;
          const khmerSm = document.querySelector(
            'input[aria-label="Khmer text sm (28px min)"]',
          ) as HTMLInputElement;
          const khmerLg = document.querySelector(
            'input[aria-label="Khmer text lg (40px)"]',
          ) as HTMLInputElement;
          return {
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            searchSmH: Math.round(searchSm.getBoundingClientRect().height),
            searchMdH: Math.round(searchMd.getBoundingClientRect().height),
            searchLgH: Math.round(searchLg.getBoundingClientRect().height),
            searchSmClipped: searchSm.scrollHeight > searchSm.clientHeight + 2,
            searchMdClipped: searchMd.scrollHeight > searchMd.clientHeight + 2,
            searchLgClipped: searchLg.scrollHeight > searchLg.clientHeight + 2,
            khmerSmH: Math.round(khmerSm.getBoundingClientRect().height),
            khmerSmClipped: khmerSm.scrollHeight > khmerSm.clientHeight + 2,
            khmerLgH: Math.round(khmerLg.getBoundingClientRect().height),
            khmerLgClipped: khmerLg.scrollHeight > khmerLg.clientHeight + 2,
            inputRadii: [searchSm, searchMd, searchLg, khmerSm, khmerLg].map(
              (el) => getComputedStyle(el).borderTopLeftRadius,
            ),
          };
        });
        expect(inputMetrics.overflow).toBe(false);
        expect(inputMetrics.searchSmH).toBeGreaterThanOrEqual(28);
        expect(inputMetrics.searchSmH).toBeLessThan(32);
        expect(inputMetrics.searchMdH).toBeGreaterThanOrEqual(32);
        expect(inputMetrics.searchMdH).toBeLessThan(40);
        expect(inputMetrics.searchLgH).toBeGreaterThanOrEqual(40);
        expect(inputMetrics.searchSmClipped).toBe(false);
        expect(inputMetrics.searchMdClipped).toBe(false);
        expect(inputMetrics.searchLgClipped).toBe(false);
        expect(inputMetrics.khmerSmH).toBeGreaterThanOrEqual(28);
        expect(inputMetrics.khmerSmClipped).toBe(false);
        expect(inputMetrics.khmerLgH).toBeGreaterThanOrEqual(40);
        expect(inputMetrics.khmerLgClipped).toBe(false);
        expect(new Set(inputMetrics.inputRadii).size).toBe(1);

        await openPage('Chips & Badges', 'Chips & Badges');
        const chipRadii = await page
          .locator('.kator-chip')
          .evaluateAll((els) => els.map((el) => getComputedStyle(el).borderTopLeftRadius));
        expect(chipRadii.length).toBeGreaterThan(20);
        expect(new Set(chipRadii)).toEqual(new Set(['6px']));

        const videoChip = page.getByRole('button', { name: 'Video 3' });
        const allChip = page.getByRole('button', { name: 'All 5' });
        await expect(allChip).toHaveAttribute('aria-pressed', 'true');
        await expect(videoChip).toHaveAttribute('aria-pressed', 'false');
        await videoChip.click();
        await expect(videoChip).toHaveAttribute('aria-pressed', 'true');
        await expect(allChip).toHaveAttribute('aria-pressed', 'false');
        await allChip.click();
        await expect(allChip).toHaveAttribute('aria-pressed', 'true');
      }
    }

    // Overlays & Feedback: progress, empty state, modal and popover focus/Escape.
    await openPage('Overlays & Feedback', 'Overlays & Feedback');
    await page.getByRole('button', { name: 'Advance progress' }).click();
    await expect(page.getByText('Current: 76%')).toBeVisible();
    await page.getByRole('button', { name: 'Reset filter' }).click();
    await expect(page.getByText('Empty state cleared for this demo.')).toBeVisible();

    await page.getByRole('button', { name: 'Open Modal' }).click();
    const modalDialog = page.getByRole('dialog', { name: /Sample Dialog/ });
    await expect(modalDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modalDialog).toHaveCount(0);

    const popBtn = page.getByRole('button', { name: 'Open Popover' });
    await popBtn.click();
    const popDialog = page.getByRole('dialog', { name: 'Gallery popover' });
    await expect(popDialog).toBeVisible();
    expect(await popDialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await popDialog.getByRole('button', { name: 'Done' }).click();
    await expect(popDialog).toHaveCount(0);
    await expect(popBtn).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(popDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popDialog).toHaveCount(0);
    await expect(popBtn).toBeFocused();

    // Navigation & Layout: collapsible section, menu, resizable layout and legacy split handle.
    await openPage('Navigation & Layout', 'Navigation & Layout');
    const actionsMenu = page.getByRole('button', { name: 'Gallery actions menu', exact: true });
    await actionsMenu.click();
    await page.getByRole('menuitem', { name: 'Split at playhead' }).click();
    await expect(
      page.getByText('Right-click area (last menu action: Split at playhead)'),
    ).toBeVisible();

    const sectionBtn = page.getByRole('button', { name: /Collapsible section/ });
    const sectionBodyId = await sectionBtn.getAttribute('aria-controls');
    const sectionBody = page.locator(`#${sectionBodyId}`);
    const innerAction = page.getByRole('button', { name: 'Section inner action' });
    await expect(sectionBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(sectionBody).toBeVisible();
    await expect(innerAction).toBeVisible();

    await sectionBtn.focus();
    await page.keyboard.press('Enter');
    await expect(sectionBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(sectionBody).toBeHidden();
    expect(await sectionBody.evaluate((el) => getComputedStyle(el).display)).toBe('none');
    await expect(innerAction).toBeHidden();

    await sectionBtn.click();
    await expect(sectionBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(sectionBody).toBeVisible();

    const splitHandle = page.getByRole('separator', { name: 'Gallery split handle' });
    await splitHandle.focus();
    await page.keyboard.press('ArrowRight');
    await expect(splitHandle).toHaveAttribute('aria-valuenow', '196');
    await expect(page.getByText('196 px')).toBeVisible();
    await expect(page.getByRole('separator', { name: 'Resize gallery panes' })).toBeVisible();

    // Icons and Editor inventory pages complete the catalogue.
    await openPage('Icons', 'Icon inventory');
    expect(await page.locator('.kator-gallery__icon').count()).toBeGreaterThanOrEqual(60);
    await expect(page.getByText('KatorMark', { exact: true })).toBeVisible();

    await openPage('Editor Inventory', 'Editor UI inventory');
    expect(await page.locator('.kator-gallery__inventory-item').count()).toBeGreaterThanOrEqual(40);
    await expect(page.getByText('EditorShell', { exact: true })).toBeVisible();
    await expect(page.getByText('MediaPanel', { exact: true })).toBeVisible();
  });
});
