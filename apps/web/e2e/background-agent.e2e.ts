import type { Page } from '@playwright/test';
import { expect, openEditor, test } from './harness.js';

const SCREEN = { width: 1600, height: 900 };

/** Two projects in the sidebar: E2E, which is open, and its copy. */
async function withCopy(page: Page) {
  await page.setViewportSize(SCREEN);
  await openEditor(page);
  const card = (name: string) =>
    page.locator('.kator-start__project').filter({ has: page.getByText(name, { exact: true }) });
  await card('E2E').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(card('E2E copy')).toBeVisible();
  return card;
}

async function send(page: Page, text: string) {
  await page.locator('#tab-agent').first().click();
  await page.getByRole('textbox', { name: 'Message the agent' }).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
}

test('the agent keeps working while another project is open', async ({ page, project }) => {
  await project.revision();
  const card = await withCopy(page);
  await send(page, 'hold here while I look');
  const stop = page.getByRole('button', { name: 'Stop the agent' });
  await expect(stop).toBeVisible();
  await expect(card('E2E')).toContainText('Working');
  await expect(card('E2E').getByText('Working')).toHaveCSS('color', 'rgb(125, 211, 252)');

  await card('E2E copy').click();
  await expect(card('E2E copy')).toHaveAttribute('aria-current', 'true');
  await expect(stop).toHaveCount(0);
  // Longer than two checks of the background agents.
  await page.waitForTimeout(4000);
  await expect(card('E2E')).toContainText('Working');

  // Its own agent can work at the same time.
  await send(page, 'shorten clip-04');
  await expect(page.getByRole('region', { name: 'Proposed edit' })).toBeVisible();
  await expect(card('E2E')).toContainText('Working');

  await card('E2E').click();
  await expect(card('E2E')).toHaveAttribute('aria-current', 'true');
  await expect(stop).toBeVisible();
  await expect(page.locator('.kator-chat-bubble', { hasText: 'hold here' })).toBeVisible();

  // It ends while the other project is open: Done stays until the project is looked at.
  await card('E2E copy').click();
  await expect(stop).toHaveCount(0);
  const { sessions } = (await project.api('GET', '')).body as {
    sessions: { sessionId: string; status: string }[];
  };
  const running = sessions.find(({ status }) => status === 'running')!;
  await project.api('POST', `/sessions/${running.sessionId}/cancel`, {});
  await expect(card('E2E').getByText('Done')).toHaveCSS('color', 'rgb(110, 231, 183)');
  await card('E2E').click();
  await expect(card('E2E')).toHaveAttribute('aria-current', 'true');
  await expect(card('E2E').getByText('Done')).toHaveCount(0);
});
