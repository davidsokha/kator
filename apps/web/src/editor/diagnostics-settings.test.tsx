// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createAgent } from '@ui-sdk/react/agent';
import { DIAGNOSTIC_BUNDLE_SCHEMA_VERSION, type DiagnosticBundle } from '@kator/contracts';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DiagnosticsSettings, type DiagnosticsApi } from './DiagnosticsSettings.js';

beforeAll(() => {
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.checkVisibility ??= () => true;
});

afterEach(cleanup);

function makeBundle(overrides: Partial<DiagnosticBundle> = {}): DiagnosticBundle {
  return {
    schemaVersion: DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
    generatedAt: '2026-12-29T10:00:00.000Z',
    enabled: true,
    retentionPolicy: { maxDays: 30, maxBytes: 50 * 1024 * 1024 },
    diskStorageBytes: 512,
    exportedBytes: 512,
    droppedMalformedCount: 0,
    droppedBackpressureCount: 0,
    writeErrorCount: 0,
    summary: {
      turnCount: 1,
      totalTurnElapsedMs: 250,
      toolAttempts: 1,
      toolSuccesses: 1,
      toolFailures: 0,
      repairAttempts: 0,
      repairSuccesses: 0,
      repairUnknownCount: 0,
      repairSuccessRate: null,
      proposalsStaged: 0,
      proposalsApplied: 0,
      proposalsRejected: 0,
      proposalsStale: 0,
      proposalAcceptanceRate: null,
      contactSheetCount: 0,
      contactSheetBytes: 0,
      providerTokensAvailable: false,
      inputTokens: null,
      outputTokens: null,
      estimatedCostUsd: null,
      costProvenance: 'unavailable',
      exportsCompleted: 1,
      exportsFailed: 0,
      exportsCancelled: 0,
      modelDownloadsCompleted: 0,
      modelDownloadsFailed: 0,
      modelDownloadsCancelled: 0,
    },
    events: [
      {
        seq: 1,
        timestamp: '2026-12-29T10:00:00.000Z',
        type: 'export.completed',
        outcome: 'success',
        durationMs: 1200,
      },
    ],
    ...overrides,
  };
}

let approveConfirm = false;
const agent = createAgent({ allow: (step) => !step.confirm || approveConfirm });

describe('DiagnosticsSettings', () => {
  it('toggles local diagnostics, inspects the sanitized report, and clears logs after confirmation', async () => {
    let current = makeBundle();
    const api: DiagnosticsApi = {
      read: vi.fn(async () => current),
      setEnabled: vi.fn(async (enabled) => {
        current = { ...current, enabled };
        return { enabled, persisted: true };
      }),
      clear: vi.fn(async () => {
        current = makeBundle({
          enabled: current.enabled,
          diskStorageBytes: 0,
          exportedBytes: 0,
          events: [],
        });
        return { cleared: true, bundle: current };
      }),
    };

    render(<DiagnosticsSettings api={api} />);
    await screen.findByText(/1 event/);

    const toggle = screen.getByRole('switch', { name: 'Local diagnostics' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    await waitFor(() => expect(api.setEnabled).toHaveBeenCalledWith(false));
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: 'Inspect report' }));
    const inspectDialog = await screen.findByRole('dialog', { hidden: true });
    expect(inspectDialog.textContent).toContain('Review this report before posting it publicly.');
    expect(inspectDialog.textContent).toContain('"export.completed"');
    fireEvent.click(within(inspectDialog).getByRole('button', { name: 'Close', hidden: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Clear diagnostics' }));
    const confirmDialog = screen.getByRole('dialog', { hidden: true });
    expect(confirmDialog.textContent).toContain(
      'Projects, media files, chats and recovery checkpoints',
    );
    const clearBtn = within(confirmDialog).getByRole('button', {
      name: 'Clear logs',
      hidden: true,
    });
    expect(clearBtn.hasAttribute('data-agent-confirm')).toBe(true);
    fireEvent.click(clearBtn);
    await waitFor(() => expect(api.clear).toHaveBeenCalledTimes(1));
    await screen.findByText(/0 events/);
  });

  it('exposes every control to the ui-sdk agent bridge and gates Clear logs behind confirmation', async () => {
    let current = makeBundle();
    const api: DiagnosticsApi = {
      read: vi.fn(async () => current),
      setEnabled: vi.fn(async (enabled) => {
        current = { ...current, enabled };
        return { enabled, persisted: true };
      }),
      clear: vi.fn(async () => {
        current = makeBundle({
          enabled: current.enabled,
          diskStorageBytes: 0,
          exportedBytes: 0,
          events: [],
        });
        return { cleared: true, bundle: current };
      }),
    };

    render(<DiagnosticsSettings api={api} />);
    await screen.findByText(/1 event/);

    const components = agent
      .snapshot()
      .filter((entry) => !entry.offPage && entry.component !== 'more');
    for (const entry of components) {
      expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy();
    }
    const labels = components.map((entry) => entry.label);
    for (const label of ['Local diagnostics', 'Inspect report', 'Clear diagnostics']) {
      expect(labels, `${label} is missing from the snapshot`).toContain(label);
    }

    const toggleResult = await agent.act({
      steps: [{ ref: 'Local diagnostics', action: 'setChecked', args: [false] }],
    });
    expect(toggleResult.ok, toggleResult.error?.message).toBe(true);
    await waitFor(() => expect(api.setEnabled).toHaveBeenCalledWith(false));

    // Open the clear confirmation modal, then confirm `Clear logs` requires person approval.
    const openClear = await agent.act({
      steps: [{ ref: 'Clear diagnostics', action: 'press' }],
    });
    expect(openClear.ok, openClear.error?.message).toBe(true);

    approveConfirm = false;
    const refused = await agent.act({
      steps: [{ ref: 'Clear logs', action: 'press' }],
    });
    expect(refused.ok).toBe(false);
    expect(api.clear).not.toHaveBeenCalled();

    approveConfirm = true;
    const approved = await agent.act({
      steps: [{ ref: 'Clear logs', action: 'press' }],
    });
    expect(approved.ok, approved.error?.message).toBe(true);
    await waitFor(() => expect(api.clear).toHaveBeenCalledTimes(1));
  });
});
