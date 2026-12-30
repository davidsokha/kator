import type { Page } from '@playwright/test';
import { expect, openEditor, revisionNumber, test, waitForMediaSettled } from './harness.js';

async function blur(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

test.describe('proposal review', () => {
  test('inspects before/after preview, blocks stale approval after human edit, and commits on approve', async ({
    page,
    project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    // History offers Restore only for earlier revisions, so there has to be one.
    expect(
      await project.postEdit(await project.revision(), [
        {
          kind: 'trim',
          clipId: 'clip-04',
          sourceIn: { ticks: '0', rateNumerator: 30, rateDenominator: 1 },
          sourceOut: { ticks: '75', rateNumerator: 30, rateDenominator: 1 },
        },
      ]),
    ).toBe(200);
    const initialRev = await project.revision();

    await project.runSession('Trim clip-01', 'e2e-review');

    // Reload so the editor picks up the newly staged proposal immediately, then open version history.
    await page.reload();
    await waitForMediaSettled(page);
    await page.getByRole('button', { name: 'Version history', exact: true }).click();

    const reviewRegion = page.getByRole('region', { name: 'Staged proposal review' });
    const comparison = page.getByRole('group', { name: 'Preview comparison' });
    await expect(reviewRegion).toBeVisible();
    await expect(reviewRegion.getByText('Ready to review')).toBeVisible();
    await expect(reviewRegion.getByText('Changes', { exact: true })).toBeVisible();

    // Non-destructive Before/After toggle creates no revision and disables canonical actions.
    await comparison.getByRole('button', { name: 'After' }).click();
    await expect(comparison.getByRole('button', { name: 'After' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Export' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Restore' }).first()).toBeDisabled();
    expect(await project.revision()).toBe(initialRev);

    await blur(page);
    await expect(page).toHaveScreenshot('proposal-review-standard.png', {
      maxDiffPixelRatio: 0.005,
    });

    // Switch back to Before, then commit a human edit while reviewing -> proposal becomes stale.
    await comparison.getByRole('button', { name: 'Before' }).click();
    const editStatus = await project.postEdit(initialRev, [
      {
        kind: 'trim',
        clipId: 'clip-01',
        sourceIn: { ticks: '0', rateNumerator: 30, rateDenominator: 1 },
        sourceOut: { ticks: '90', rateNumerator: 30, rateDenominator: 1 },
      },
    ]);
    expect(editStatus).toBe(200);
    const humanRev = await project.revision();
    expect(revisionNumber(humanRev)).toBeGreaterThan(revisionNumber(initialRev));

    await page.reload();
    await waitForMediaSettled(page);
    await page.getByRole('button', { name: 'Version history', exact: true }).click();

    await expect(reviewRegion.getByText('Out of date')).toBeVisible();
    await expect(reviewRegion.getByRole('button', { name: 'Approve changes' })).toBeDisabled();
    await reviewRegion.getByRole('button', { name: 'Reject' }).click();
    expect(await project.revision()).toBe(humanRev);

    // Stage a fresh proposal on the current revision and approve it cleanly.
    await project.runSession('Trim clip-01 again', 'e2e-review');
    await page.reload();
    await waitForMediaSettled(page);
    await page.getByRole('button', { name: 'Version history', exact: true }).click();
    await expect(reviewRegion.getByText('Ready to review')).toBeVisible();
    await reviewRegion.getByRole('button', { name: 'Approve changes' }).click();
    await expect
      .poll(async () => revisionNumber(await project.revision()))
      .toBeGreaterThan(revisionNumber(humanRev));
  });
});
