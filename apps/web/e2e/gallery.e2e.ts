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
        expect(metrics.khmerSmH).toBeGreaterThanOrEqual(28);
        expect(metrics.khmerSmClipped).toBe(false);
        expect(metrics.khmerLgH).toBeGreaterThanOrEqual(40);
        expect(metrics.khmerLgClipped).toBe(false);
      }
    }

    // Interactive Popover + Modal keyboard close & focus return
    const popBtn = page.getByRole('button', { name: 'Open Popover' });
    await popBtn.click();
    await expect(page.getByRole('dialog', { name: 'Gallery popover' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Gallery popover' })).toHaveCount(0);
    await expect(popBtn).toBeFocused();
  });
});
