import type { Page } from '@playwright/test';
import { expect, openEditor, test } from './harness.js';

/**
 * Two-window acceptance for scoped agent UI tools (docs/06-phase-0.md, Gate 4: "Test two client
 * windows: UI commands target the selected client and project; a disconnected client returns
 * unavailable"). Transport: ADR-G4-02 (per-window id, authenticated long-poll, server-side
 * session binding).
 *
 * The e2e launcher's mock agent turns "seek to Ns" / "select clip-NN" prompts into `ui_seek`,
 * `ui_select_clip` and `ui_open_tab` calls and reports their results in its completion message.
 */

/** Resolves with the window id a page polls UI commands under (memory only, never stored). */
function capturePollingClientId(page: Page): Promise<string> {
  return new Promise((resolve) => {
    const onRequest = (request: { url(): string }) => {
      const match = /\/ui-clients\/([^/]+)\/commands(?:\?|$)/.exec(request.url());
      if (match?.[1]) {
        page.off('request', onRequest);
        resolve(decodeURIComponent(match[1]));
      }
    };
    page.on('request', onRequest);
  });
}

const patternC = (page: Page) => page.getByRole('button', { name: /^pattern c on v1/i });

test.describe('agent UI tools across two windows', () => {
  test('UI tools act on the window that started the session only', async ({ browser, project }) => {
    const one = await browser.newContext();
    const two = await browser.newContext();
    const pageOne = await one.newPage();
    const pageTwo = await two.newPage();
    try {
      const idOne = capturePollingClientId(pageOne);
      const idTwo = capturePollingClientId(pageTwo);
      await openEditor(pageOne);
      await openEditor(pageTwo);
      const clientOne = await idOne;
      const clientTwo = await idTwo;
      expect(clientOne).not.toBe(clientTwo);

      const revisionBefore = await project.revision();
      const timecodeTwo = await pageTwo.getByLabel('Playhead timecode').textContent();
      await expect(patternC(pageOne)).toHaveAttribute('aria-selected', 'false');
      await expect(patternC(pageTwo)).toHaveAttribute('aria-selected', 'false');

      // Window 1 asks the agent to move its view.
      await pageOne.getByRole('tab', { name: /^Agent/ }).click();
      const allow = pageOne.getByRole('group', { name: 'Agent permission' }).getByRole('button', {
        name: 'Allow',
      });
      if (await allow.isVisible()) await allow.click();
      await pageOne
        .getByRole('textbox', { name: 'Message the agent' })
        .fill('seek to 2s and select clip-03');
      await pageOne.getByRole('button', { name: 'Send' }).click();

      await expect(pageOne.getByLabel('Playhead timecode')).toHaveText('00:00:02.000');
      await expect(patternC(pageOne)).toHaveAttribute('aria-selected', 'true');
      await expect(pageOne.getByRole('tab', { name: 'Inspector' })).toHaveAttribute(
        'aria-selected',
        'true',
      );

      // Window 2 is unchanged.
      await expect(pageTwo.getByLabel('Playhead timecode')).toHaveText(timecodeTwo ?? '');
      await expect(patternC(pageTwo)).toHaveAttribute('aria-selected', 'false');

      // UI tools are transient: no project revision.
      expect(await project.revision()).toBe(revisionBefore);

      // Window 1 goes away. A session bound to it gets UNAVAILABLE and is never retargeted.
      await pageOne.close();
      await one.close();
      const message = await project.runSession('seek to 1s and select clip-03', clientOne);
      const results = JSON.parse(message.replace(/^UI results: /, '')) as {
        ok: boolean;
        error?: { code: string; message: string };
      }[];
      expect(results.length).toBe(3);
      for (const result of results) {
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('UNAVAILABLE');
        expect(result.error?.message).toBe('The editor window for this session is not connected.');
      }
      await expect(pageTwo.getByLabel('Playhead timecode')).toHaveText(timecodeTwo ?? '');
      await expect(patternC(pageTwo)).toHaveAttribute('aria-selected', 'false');
      expect(await project.revision()).toBe(revisionBefore);
    } finally {
      await one.close().catch(() => undefined);
      await two.close();
    }
  });
});
