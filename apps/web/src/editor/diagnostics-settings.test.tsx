// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createAgent } from '@ui-sdk/react/agent';
import {
  DEFAULT_TELEMETRY_ENDPOINT,
  DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
  TELEMETRY_SCHEMA_VERSION,
  type DiagnosticBundle,
  type TelemetryLevel,
  type TelemetryStatusResponse,
} from '@kator/contracts';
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
      localAiTasksCompleted: 0,
      localAiTasksFailed: 0,
      localAiTasksCancelled: 0,
      localAiTasksByKind: {},
      localAiTasksByBackend: {},
      exportsByEncoder: {},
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

function makeTelemetryStatus(
  level: TelemetryLevel = 'off',
  overrides: Partial<TelemetryStatusResponse> = {},
): TelemetryStatusResponse {
  const effectiveLevel = overrides.lockedByEnv ? 'off' : level;
  return {
    level,
    effectiveLevel,
    lockedByEnv: false,
    envReason: null,
    endpoint: DEFAULT_TELEMETRY_ENDPOINT,
    lastSentUtcDay: null,
    preview: {
      schemaVersion: TELEMETRY_SCHEMA_VERSION,
      utcDay: '2026-12-29',
      dailyId: 'b'.repeat(32),
      level: effectiveLevel === 'full' ? 'full' : 'basic',
      env: {
        appVersion: '0.1.0-alpha.9',
        channel: 'stable',
        os: 'win11',
        arch: 'x64',
        locale: 'en',
        ramBucket: '16gb',
        gpuVendor: 'nvidia',
        vramBucket: '6-8gb',
        cudaInstalled: true,
      },
      counts: {
        exports: { completed: 1, failed: 0, cancelled: 0 },
        modelDownloads: { completed: 0, failed: 0, cancelled: 0, byModel: {} },
        agentTurns: { total: 1, byProvider: { claude: 1 }, byOrigin: { builtin: 1, mcp: 0 } },
        proposals: { staged: 0, applied: 0, rejected: 0, stale: 0 },
        toolCalls: { total: 1, failed: 0 },
        errorsByCode: {},
      },
    },
    ...overrides,
  };
}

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

  it('switches telemetry between Off, Basic, and Full, previews payload, and respects env lock', async () => {
    let level: TelemetryLevel = 'off';
    const api: DiagnosticsApi = {
      read: vi.fn(async () => makeBundle()),
      setEnabled: vi.fn(async (enabled) => ({ enabled, persisted: true })),
      clear: vi.fn(async () => ({
        cleared: true,
        bundle: makeBundle({ events: [], diskStorageBytes: 0 }),
      })),
      readTelemetry: vi.fn(async () => makeTelemetryStatus(level)),
      setTelemetryLevel: vi.fn(async (next) => {
        level = next;
        return { level, effectiveLevel: level, lockedByEnv: false, persisted: true };
      }),
    };

    render(<DiagnosticsSettings api={api} />);
    await screen.findByText('Telemetry');
    expect(screen.getByText(/^Sends nothing, not even an opt-out signal\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Learn more' }).getAttribute('href')).toContain(
      'PRIVACY.md#optional-usage-and-reliability-telemetry',
    );

    const components = agent
      .snapshot()
      .filter((entry) => !entry.offPage && entry.component !== 'more');
    for (const entry of components) {
      expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy();
    }
    const labels = components.map((entry) => entry.label);
    expect(labels).toContain('Preview sent data');

    // Preview while still Off shows the notice that nothing is currently sent.
    fireEvent.click(screen.getByRole('button', { name: 'Preview sent data' }));
    const previewModal = await screen.findByRole('dialog', { hidden: true });
    expect(previewModal.textContent).toContain('Telemetry is currently Off');
    expect(previewModal.textContent).toContain('"kator.telemetry.v1"');
    fireEvent.click(within(previewModal).getByRole('button', { name: 'Close', hidden: true }));

    // Opt in to Basic via the compact Select.
    const telemetrySelect = screen.getByRole('combobox', { name: 'Telemetry' });
    expect(telemetrySelect.textContent).toContain('Off');
    fireEvent.click(telemetrySelect);
    const menu = () => document.querySelector<HTMLElement>('[data-slot="select-content"]')!;
    fireEvent.click(within(menu()).getByRole('option', { hidden: true, name: 'Basic' }));
    await waitFor(() => expect(api.setTelemetryLevel).toHaveBeenCalledWith('basic'));
    await waitFor(() =>
      expect(
        screen.getByText(/^Sends basic usage data, such as the providers and models/),
      ).toBeTruthy(),
    );
    expect(screen.getByRole('combobox', { name: 'Telemetry' }).textContent).toContain('Basic');
    expect(screen.queryByText(/Sends nothing/)).toBeNull();

    cleanup();

    // Locked by DO_NOT_TRACK disables the Select and shows the env reason.
    const lockedApi: DiagnosticsApi = {
      ...api,
      readTelemetry: vi.fn(async () =>
        makeTelemetryStatus('full', { lockedByEnv: true, envReason: 'DO_NOT_TRACK' }),
      ),
    };
    render(<DiagnosticsSettings api={lockedApi} />);
    await screen.findByText('Disabled by environment variable (DO_NOT_TRACK).');
    expect(
      (screen.getByRole('combobox', { name: 'Telemetry' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
