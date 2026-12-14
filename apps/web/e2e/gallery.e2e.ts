import { expect, test } from '@playwright/test';

test.describe('PR B dev component gallery', () => {
  test('renders variants, 28/32/40px controls, Khmer inputs, themes, and Escape focus in Chromium', async ({
    page,
  }) => {
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 900, height: 670 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto('/?gallery=1');
      await page.getByRole('heading', { name: /Kator Design System Gallery/ }).waitFor();

      for (const theme of ['dark', 'light'] as const) {
        await page.getByRole('button', { name: theme === 'dark' ? 'Dark' : 'Light' }).click();
        await expect
          .poll(() => page.evaluate(() => document.documentElement.dataset['theme']))
          .toBe(theme);

        const metrics = await page.evaluate(() => {
          const btnSm = [...document.querySelectorAll('button')].find(
            (b) => b.textContent?.trim() === 'Primary sm',
          )!;
          const btnMd = [...document.querySelectorAll('button')].find(
            (b) => b.textContent?.trim() === 'Secondary md',
          )!;
          const btnLg = [...document.querySelectorAll('button')].find(
            (b) => b.textContent?.trim() === 'Prominent lg (40px)',
          )!;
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
            smH: Math.round(btnSm.getBoundingClientRect().height),
            mdH: Math.round(btnMd.getBoundingClientRect().height),
            lgH: Math.round(btnLg.getBoundingClientRect().height),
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
          };
        });

        expect(metrics.overflow).toBe(false);
        expect(metrics.smH).toBeGreaterThanOrEqual(28);
        expect(metrics.mdH).toBeGreaterThanOrEqual(32);
        expect(metrics.lgH).toBeGreaterThanOrEqual(40);
        expect(metrics.searchSmH).toBeGreaterThanOrEqual(28);
        expect(metrics.searchSmH).toBeLessThan(32);
        expect(metrics.searchMdH).toBeGreaterThanOrEqual(32);
        expect(metrics.searchMdH).toBeLessThan(40);
        expect(metrics.searchLgH).toBeGreaterThanOrEqual(40);
        expect(metrics.searchSmClipped).toBe(false);
        expect(metrics.searchMdClipped).toBe(false);
        expect(metrics.searchLgClipped).toBe(false);
        expect(metrics.khmerSmH).toBeGreaterThanOrEqual(28);
        expect(metrics.khmerSmClipped).toBe(false);
        expect(metrics.khmerLgH).toBeGreaterThanOrEqual(40);
        expect(metrics.khmerLgClipped).toBe(false);
      }
    }

    // Collapsible Section: collapse hides body via display:none and excludes inner buttons from Tab order.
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
    // Tabbing from the collapsed Section header skips hidden innerAction (unavailable by role and focus)
    // and moves straight to the next visible control ("Open Popover").
    await expect(sectionBody.locator('button')).not.toBeVisible();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe(
      'Open Popover',
    );

    // Expand again restores visibility.
    await sectionBtn.click();
    await expect(sectionBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(sectionBody).toBeVisible();

    // Interactive Popover: opens with focus inside, Done restores focus, Escape restores focus.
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
  });
});
