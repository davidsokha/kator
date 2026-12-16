// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LocalAiPrototype } from './LocalAiPrototype.js';
import {
  completeVoiceTask,
  INITIAL_CHARACTERS,
  INITIAL_LINES,
  referenceGateReason,
  voiceModelGateReason,
  INITIAL_MODELS,
} from './data.js';
import { isDevLocalAiPrototypeRequested, prototypeSceneFromSearch } from './route.js';

beforeAll(() => {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.checkVisibility ??= () => true;
  document.head.append(
    Object.assign(document.createElement('style'), {
      textContent: '[popover] { display: block !important }',
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('Local AI prototype route gating', () => {
  it('only enables ?local-ai=1 in development and defaults to the first scene', () => {
    expect(isDevLocalAiPrototypeRequested('?local-ai=1', false)).toBe(false);
    expect(isDevLocalAiPrototypeRequested('?local-ai=1', true)).toBe(true);
    expect(isDevLocalAiPrototypeRequested('?local-ai=0', true)).toBe(false);
    expect(prototypeSceneFromSearch('')).toBe('media');
    expect(prototypeSceneFromSearch('?scene=voices')).toBe('voices');
    expect(prototypeSceneFromSearch('?scene=unknown')).toBe('media');
  });
});

describe('Local AI prototype interaction flows', () => {
  it('shows OCR source selection, keeps model names under Details, and tests a sample', () => {
    vi.useFakeTimers();
    render(<LocalAiPrototype initialScene="media" />);

    expect(screen.getByRole('heading', { name: 'Create transcript' })).toBeTruthy();
    expect(screen.getAllByText('Burned-in subtitles').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Recommended').length).toBeGreaterThan(0);
    const detailsToggle = screen.getByRole('button', { name: /Details/ });
    expect(detailsToggle.getAttribute('aria-expanded')).toBe('false');

    const region = screen.getByRole('group', { name: /Subtitle recognition area/ });
    const before = region.getAttribute('style');
    fireEvent.keyDown(region, { key: 'ArrowRight' });
    expect(region.getAttribute('style')).not.toBe(before);

    fireEvent.click(screen.getByRole('button', { name: 'Test sample' }));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('Text recognized')).toBeTruthy();

    expect(detailsToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(detailsToggle);
    expect(detailsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/PP-OCRv6 Small/)).toBeTruthy();
  });

  it('runs, cancels and restarts a background task without publishing partial results', () => {
    vi.useFakeTimers();
    render(<LocalAiPrototype initialScene="media" />);

    fireEvent.click(screen.getByRole('button', { name: 'Extract subtitles' }));
    expect(screen.getByRole('button', { name: /Background tasks, 1 active/ })).toBeTruthy();
    expect(screen.getByText('Processing · 1 task')).toBeTruthy();

    advance(300);
    fireEvent.click(screen.getByRole('button', { name: /Background tasks, 1 active/ }));
    const popover = screen.getByRole('dialog', { name: 'Background tasks' });
    expect(within(popover).getByText(/Scanning frames|Reading frame/)).toBeTruthy();
    fireEvent.click(within(popover).getByRole('button', { name: 'Cancel Reading subtitles' }));
    expect(screen.queryByText(/Processing ·/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Extract subtitles' }));
    advance(5000);
    expect(screen.queryByText(/Processing ·/)).toBeNull();
    expect(screen.getByText(/8 lines added from burned-in subtitles/)).toBeTruthy();
  });

  it('asks for installation with exact size, license and storage, then queues the request', () => {
    vi.useFakeTimers();
    render(<LocalAiPrototype initialScene="media" />);

    fireEvent.click(screen.getByText('Speech recognition'));
    fireEvent.click(screen.getByRole('button', { name: /Create draft transcript/ }));
    const dialog = screen.getByRole('dialog', { name: 'Install fast transcription?' });
    const text = dialog.textContent ?? '';
    expect(text).toContain('228.45 MiB');
    expect(text).toContain('FunASR Model License v1.1');
    expect(text).toContain('42.1 GiB available');
    expect(text).toContain('App data / Kator / models');
    expect(text).toContain('SHA-256');

    fireEvent.click(within(dialog).getByRole('button', { name: /Download and continue/ }));
    expect(screen.getByText('Processing · 2 tasks')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Background tasks, 2 active/ }));
    const tasks = screen.getByRole('dialog', { name: 'Background tasks' });
    expect(within(tasks).getByText(/Installing SenseVoiceSmall/)).toBeTruthy();
    expect(within(tasks).getByText(/Creating fast draft transcript/)).toBeTruthy();
    expect(within(tasks).getByText(/Queued/)).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });

    advance(10000);
    expect(screen.queryByText(/Processing ·/)).toBeNull();
    expect(screen.getByText(/Draft transcript ready/)).toBeTruthy();
  });

  it('edits only the affected dialogue line and seeks the preview when a row is selected', () => {
    render(<LocalAiPrototype initialScene="dialogue" />);

    expect(screen.getAllByText('Ready').length).toBeGreaterThan(0);
    const khmer = screen.getByLabelText('Khmer text at 00:21');
    fireEvent.change(khmer, { target: { value: 'កុំបែរក្រោយឥឡូវ។' } });
    const line4 = document.querySelector('[data-line-id="line-4"]');
    expect(line4?.textContent).toContain('Changed');
    const line1 = document.querySelector('[data-line-id="line-1"]');
    expect(line1?.textContent).toContain('Ready');

    fireEvent.click(document.querySelector('[data-line-id="line-3"]')!);
    expect(
      screen.getByRole('complementary', { name: 'Character inspector' }).textContent,
    ).toContain('Speaker 3');
    expect(document.querySelector('.kator-la-preview__time')?.textContent).toContain(
      '00:18.60 / 00:38.00',
    );
  });

  it('keeps translation review independent from audio generation and preserves accepted audio', () => {
    render(<LocalAiPrototype initialScene="dialogue" />);
    const line4 = document.querySelector('[data-line-id="line-4"]')!;
    expect(line4.getAttribute('data-generation')).toBe('ready');
    expect(line4.getAttribute('data-review')).toBe('current');
    expect(document.querySelectorAll('.kator-la-clip--a3')).toHaveLength(5);

    fireEvent.change(screen.getByLabelText('Original text at 00:21'), {
      target: { value: '不要回头。' },
    });
    expect(line4.textContent).toContain('Needs review');
    expect(line4.getAttribute('data-generation')).toBe('ready');
    expect(line4.getAttribute('data-review')).toBe('needs-review');
    expect(document.querySelectorAll('.kator-la-clip--a3')).toHaveLength(5);

    fireEvent.click(line4);
    fireEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }));
    expect(line4.textContent).toContain('Ready');
    expect(line4.getAttribute('data-generation')).toBe('ready');
    expect(line4.getAttribute('data-review')).toBe('current');

    // A completed generation task never overwrites translation review or newer manual text.
    const base = [{ ...INITIAL_LINES[3]!, review: 'needs-review' as const }];
    const generated = completeVoiceTask(
      base,
      [{ lineId: 'line-4', text: base[0]!.translated, voiceId: 'dara', status: 'ready' }],
      INITIAL_CHARACTERS,
    );
    expect(generated[0]!.review).toBe('needs-review');
    expect(generated[0]!.generation).toBe('ready');

    const corrected = [{ ...base[0]!, translated: 'កុំបែរ!' }];
    const stale = completeVoiceTask(
      corrected,
      [{ lineId: 'line-4', text: base[0]!.translated, voiceId: 'dara', status: 'ready' }],
      INITIAL_CHARACTERS,
    );
    expect(stale[0]!.translated).toBe('កុំបែរ!');
    expect(stale[0]!.generation).toBe('changed');
    expect(stale[0]!.generated?.text).toBe(base[0]!.translated);
  });

  it('enforces voice generation prerequisites and exposes reference authorization', () => {
    render(<LocalAiPrototype initialScene="voices" />);

    expect(screen.getByText(/Khmer voice generation isn't available yet/)).toBeTruthy();
    expect(screen.getByText(/still assign voices and review dialogue/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Generate selected/ })).toHaveProperty(
      'disabled',
      true,
    );
    expect(screen.getByRole('button', { name: /Regenerate changed/ })).toHaveProperty(
      'disabled',
      true,
    );
    expect(screen.getByRole('button', { name: /Generate lines/ })).toHaveProperty('disabled', true);
    expect(voiceModelGateReason(INITIAL_MODELS)).toBe(
      "Khmer voice generation isn't available yet. You can still assign voices and review dialogue.",
    );

    // Selecting a character with an authorized reference shows the model gate; revoking the
    // authorization replaces it with the specific reference action.
    fireEvent.click(document.querySelector('[data-line-id="line-1"]')!);
    const authorized = screen.getByRole('checkbox', { name: 'Authorized for this project' });
    expect(authorized).toHaveProperty('checked', true);
    fireEvent.click(authorized);
    expect(authorized).toHaveProperty('checked', false);
    expect(
      screen.getByText(/Authorize the reference audio for Mei before generating/),
    ).toBeTruthy();
    expect(referenceGateReason(INITIAL_CHARACTERS[0]!)).toBeNull();
    expect(
      referenceGateReason({
        ...INITIAL_CHARACTERS[0]!,
        reference: { ...INITIAL_CHARACTERS[0]!.reference!, authorized: false },
      }),
    ).toMatch(/Authorize the reference audio for Mei/);
  });

  it('applies the Identify speakers preference to simulated transcription', () => {
    vi.useFakeTimers();
    render(<LocalAiPrototype initialScene="media" />);

    fireEvent.click(screen.getByText('Speech recognition'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Identify speakers' }));
    fireEvent.click(screen.getByRole('button', { name: /Create draft transcript/ }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Install fast transcription?' })).getByRole(
        'button',
        { name: /Download and continue/ },
      ),
    );
    advance(10000);
    expect(screen.getByText(/speakers not identified/)).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Subtitles/ }));
    expect(document.querySelectorAll('[data-line-id]')).toHaveLength(8);
    expect(document.querySelector('[data-line-id="line-1"]')?.textContent).toContain('Unassigned');
    expect(document.querySelector('[data-line-id="line-1"]')?.textContent).not.toContain('Mei');
  });

  it('restores the original soundtrack and unlocks its controls', () => {
    render(<LocalAiPrototype initialScene="audio" />);
    expect(document.querySelectorAll('.kator-la-clip--a2')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /Add separated audio to timeline/ }));
    expect(document.querySelectorAll('.kator-la-clip--a2')).toHaveLength(1);
    const timeline = screen.getByRole('region', { name: 'Timeline' });
    expect(timeline.textContent).toContain('Original soundtrack · muted');
    expect(
      within(timeline).getByRole('button', {
        name: /Original soundtrack muted while separated audio is in use/,
      }),
    ).toHaveProperty('disabled', true);

    fireEvent.click(screen.getByRole('button', { name: /Restore original soundtrack/ }));
    expect(document.querySelectorAll('.kator-la-clip--a2')).toHaveLength(0);
    expect(timeline.textContent).not.toContain('Original soundtrack · muted');
    const mute = within(timeline).getByRole('button', { name: 'Mute Original soundtrack' });
    expect(mute).toHaveProperty('disabled', false);
    expect(mute.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: /Add separated audio to timeline/ })).toBeTruthy();
  });

  it('toggles the character rail and collapses it when the layout is narrow', () => {
    const originalMatchMedia = window.matchMedia;
    try {
      render(<LocalAiPrototype initialScene="dialogue" />);
      expect(screen.getByRole('complementary', { name: 'Character inspector' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /Collapse character/ }));
      expect(screen.queryByRole('complementary', { name: 'Character inspector' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Character · Mei/ }));
      expect(screen.getByRole('complementary', { name: 'Character inspector' })).toBeTruthy();
      cleanup();

      window.matchMedia = ((query: string) => ({
        matches: query.includes('max-width: 1200px') || query.includes('max-width: 1400px'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
      render(<LocalAiPrototype initialScene="dialogue" />);
      expect(screen.queryByRole('complementary', { name: 'Character inspector' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Character · Mei/ }));
      expect(screen.getByRole('complementary', { name: 'Character inspector' })).toBeTruthy();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('explains the translation gap and requires explicit consent before using an agent', () => {
    render(<LocalAiPrototype initialScene="dialogue" />);
    fireEvent.click(screen.getByRole('button', { name: /Translate…/ }));
    const dialog = screen.getByRole('dialog', { name: 'Translate dialogue' });
    expect(dialog.textContent).toContain('Local models are not used for this step');
    fireEvent.click(within(dialog).getByRole('button', { name: /Ask agent…/ }));
    const start = within(dialog).getByRole('button', { name: 'Start agent translation' });
    expect(start).toHaveProperty('disabled', true);
    fireEvent.click(within(dialog).getByRole('checkbox'));
    expect(start).toHaveProperty('disabled', false);
    fireEvent.click(start);
    expect(dialog.textContent).toContain('Consent recorded');
  });

  it('lists the model inventory in Settings → Local AI and installs an available model', () => {
    vi.useFakeTimers();
    render(<LocalAiPrototype initialScene="settings" />);

    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    const text = dialog.textContent ?? '';
    expect(text).toContain('Local AI');
    expect(text).toContain('PP-OCRv6 Small');
    expect(text).toContain('SenseVoiceSmall INT8');
    expect(text).toContain('Whisper Large v3 Turbo');
    expect(text).toContain('Pyannote 3 + CAM++');
    expect(text).toContain('HTDemucs');
    expect(text).toContain('VoxPocket v6.3');
    expect(text).toContain('VoxCPM2');
    expect(text).toContain('4.544 GiB');
    expect(text).toContain('2.087 GiB');

    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Download' })[0]!);
    const install = screen.getByRole('dialog', { name: 'Install fast transcription?' });
    expect(install.textContent).toContain('228.45 MiB');
    fireEvent.click(within(install).getByRole('button', { name: /Download and continue/ }));
    expect(within(dialog).getByText('Installing…')).toBeTruthy();

    advance(4000);
    expect(within(dialog).queryByText('Installing…')).toBeNull();
    expect(within(dialog).getAllByText('Installed').length).toBeGreaterThanOrEqual(4);
  });
});
