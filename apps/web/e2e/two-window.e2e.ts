import { expect, openEditor, test } from './harness.js';

/**
 * Two-window acceptance for scoped agent UI tools (docs/06-phase-0.md, Gate 4: "Test two client
 * windows: UI commands target the selected client and project; a disconnected client returns
 * unavailable").
 *
 * REQUIRES PR A. The server-side UI-client registry, authenticated long-polling and the agent
 * UI tools (`ui_seek`, `ui_select_clip`, `ui_select_media`, `ui_open_tab`) bound to the window
 * that started the session are being added on a separate branch. Until that lands this spec is
 * `fixme` and does not run. When PR A merges:
 *   1. Give the mock provider a scenario that calls `ui_seek` and `ui_select_clip` (and reports
 *      the tool result) so this test can drive it from the chat prompt.
 *   2. Replace the `uiToolResult` lookups below with however PR A surfaces tool results
 *      (session events over the loopback API are expected).
 *   3. Remove `test.fixme` and approve any screenshots it adds through e2e/baselines.json.
 */
/** Defined by PR A (see note 2). Throws so this spec can never pass on a placeholder. */
function readLastUiToolResult(): Promise<{ status: string }> {
  return Promise.reject(new Error('Requires PR A: agent UI tool results are not exposed yet'));
}

test.describe('agent UI tools across two windows', () => {
  test.fixme('UI tools act on the window that started the session only', async ({
    browser,
    project,
  }) => {
    const one = await browser.newContext();
    const two = await browser.newContext();
    const pageOne = await one.newPage();
    const pageTwo = await two.newPage();
    try {
      await openEditor(pageOne);
      await openEditor(pageTwo);
      const revisionBefore = await project.revision();
      const timecodeTwo = await pageTwo.getByLabel('Playhead timecode').textContent();

      // Window 1 starts a mock-agent session that seeks to 5 s and selects "pattern c".
      await pageOne.getByRole('tab', { name: 'Agent' }).click();
      const allow = pageOne.getByRole('group', { name: 'Agent permission' }).getByRole('button', {
        name: 'Allow',
      });
      if (await allow.isVisible()) await allow.click();
      await pageOne
        .getByRole('textbox', { name: 'Message the agent' })
        .fill('seek to 5s and select pattern c');
      await pageOne.getByRole('button', { name: 'Send' }).click();

      await expect(pageOne.getByLabel('Playhead timecode')).toHaveText('00:00:05.000');
      await expect(pageOne.getByRole('button', { name: /^pattern c on v1/i })).toHaveAttribute(
        'aria-selected',
        'true',
      );

      // Window 2 is unchanged.
      await expect(pageTwo.getByLabel('Playhead timecode')).toHaveText(timecodeTwo ?? '');
      await expect(pageTwo.getByRole('button', { name: /^pattern c on v1/i })).toHaveAttribute(
        'aria-selected',
        'false',
      );

      // UI tools are transient: no project revision.
      expect(await project.revision()).toBe(revisionBefore);

      // Closing window 1 leaves the session's UI tools with no client: they report UNAVAILABLE.
      await one.close();
      await pageTwo.bringToFront();
      const uiToolResult = await readLastUiToolResult();
      expect(uiToolResult.status).toBe('UNAVAILABLE');
      await expect(pageTwo.getByRole('button', { name: /^pattern c on v1/i })).toHaveAttribute(
        'aria-selected',
        'false',
      );
      expect(await project.revision()).toBe(revisionBefore);
    } finally {
      await one.close().catch(() => undefined);
      await two.close();
    }
  });
});
