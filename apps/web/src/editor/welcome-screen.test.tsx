// @vitest-environment jsdom
import { useState } from 'react';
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

function Harness({ onComplete }: { readonly onComplete: () => void }) {
  const [pref, setPref] = useState<LocalePreference>('en');
  const locale: SupportedLocale = pref === 'km' ? 'km' : 'en';
  return (
    <I18nProvider locale={locale} preference={pref} setPreference={setPref}>
      <WelcomeScreen onComplete={onComplete} />
    </I18nProvider>
  );
}

describe('WelcomeScreen', () => {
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
