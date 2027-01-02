// @vitest-environment jsdom
import { useState } from 'react';
import { createAgent } from '@ui-sdk/react/agent';
import type { DiagnosticsApi } from './DiagnosticsSettings.js';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, type LocalePreference, type SupportedLocale } from '../i18n/index.js';
import {
  isWelcomeCompleted,
  WELCOME_COMPLETED_STORAGE_KEY,
  WelcomeScreen,
} from './WelcomeScreen.js';

afterEach(() => {
  cleanup();
  localStorage.removeItem(WELCOME_COMPLETED_STORAGE_KEY);
});

function Harness({
  onComplete,
  diagnosticsApi,
}: {
  readonly onComplete: () => void;
  readonly diagnosticsApi?: DiagnosticsApi;
}) {
  const [pref, setPref] = useState<LocalePreference>('en');
  const locale: SupportedLocale = pref === 'km' ? 'km' : 'en';
  return (
    <I18nProvider locale={locale} preference={pref} setPreference={setPref}>
      <WelcomeScreen onComplete={onComplete} diagnosticsApi={diagnosticsApi} />
    </I18nProvider>
  );
}

describe('WelcomeScreen', () => {
  it('shows Basic and saves the disclosure only when the user continues', async () => {
    const markTelemetryDisclosureSeen = vi.fn(async () => ({ persisted: true }));
    const diagnosticsApi: DiagnosticsApi = {
      read: vi.fn(),
      setEnabled: vi.fn(),
      clear: vi.fn(),
      setTelemetryLevel: vi.fn(),
      readTelemetry: async () => ({
        level: 'basic',
        effectiveLevel: 'basic',
        lockedByEnv: false,
        envReason: null,
        endpoint: 'https://telemetry.kator.app/v1/ingest',
        lastSentUtcDay: null,
        get preview(): never {
          throw new Error('The welcome screen does not need a payload preview.');
        },
      }),
      markTelemetryDisclosureSeen,
    };
    const onComplete = vi.fn();
    const agent = createAgent();
    render(<Harness onComplete={onComplete} diagnosticsApi={diagnosticsApi} />);

    expect(
      (await screen.findByRole('button', { name: 'Basic' })).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(markTelemetryDisclosureSeen).not.toHaveBeenCalled();

    const result = await agent.act({ steps: [{ ref: 'Start', action: 'press' }] });
    expect(result.ok).toBe(false);
    expect(result.error?.message).toMatch(/needs a person/i);
    expect(markTelemetryDisclosureSeen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(markTelemetryDisclosureSeen).toHaveBeenCalledOnce();
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it('renders sections, switches language, and marks onboarding completed on Start', async () => {
    const onComplete = vi.fn();
    render(<Harness onComplete={onComplete} />);

    expect(screen.getByText('Welcome to Kator.')).toBeTruthy();
    expect(screen.getByText('AI agents')).toBeTruthy();
    expect(screen.getByText('Local AI')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'ខ្មែរ' }));
    await waitFor(() => {
      expect(screen.getByText('សូមស្វាគមន៍មកកាន់ Kator។')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'ចាប់ផ្តើម' }));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(isWelcomeCompleted()).toBe(true);
  });
});
