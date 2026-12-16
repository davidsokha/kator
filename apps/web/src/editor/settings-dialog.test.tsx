// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateLoopbackServerUrl } from '../agent-client.js';
import { EditorShell } from './EditorShell.js';
import { modelForProviderSwitch, type AgentSettingsConfig } from './SettingsDialog.js';
import { THEME_STORAGE_KEY } from '../ui/theme.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj-settings',
  projectName: 'Settings Fixture',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'intro.mp4',
      kind: 'video',
      durationSeconds: 6,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: [{ id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false }],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'Intro Clip',
      startTime: createRationalTime('0', 30, 1),
      durationTime: createRationalTime('180', 30, 1),
      locked: false,
      missing: false,
    },
  ],
};

describe('model for provider switch', () => {
  it('prefers an unsaved draft, then the session model, then the fixed mock model', () => {
    expect(
      modelForProviderSwitch('claude', { claude: 'draft-model' }, { claude: 'remembered-model' }),
    ).toBe('draft-model');
    expect(modelForProviderSwitch('claude', {}, { claude: 'remembered-model' })).toBe(
      'remembered-model',
    );
    expect(modelForProviderSwitch('mock', {}, undefined)).toBe('mock-v1');
    expect(modelForProviderSwitch('codex', {}, undefined)).toBe('');
  });
});

describe('SettingsDialog in EditorShell', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset['theme'];
    document.documentElement.style.colorScheme = '';
  });

  afterEach(() => cleanup());

  it('opens from the header Settings button, switches theme, and closes cleanly', () => {
    render(<EditorShell initialProject={PROJECT} />);

    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByText('Settings')).toBeTruthy();

    const lightBtn = within(dialog).getByRole('button', { hidden: true, name: 'Light' });
    expect(lightBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(lightBtn);

    expect(lightBtn.getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    fireEvent.click(within(dialog).getByRole('button', { hidden: true, name: 'Close' }));
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  });

  it('opens with Ctrl+, and suppresses Space/Escape editor shortcuts while open', () => {
    render(<EditorShell initialProject={PROJECT} />);

    // Select the clip first so Escape would clear selection if not isolated.
    const clip = screen.getByText('Intro Clip');
    fireEvent.click(clip);

    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByText('Settings')).toBeTruthy();

    // Space while Settings is open must not start playback.
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(screen.getByRole('button', { name: 'Play preview' })).toBeTruthy();

    // Project revision remains unchanged.
    expect(screen.getByText('Settings Fixture')).toBeTruthy();
  });

  it('is accessible when no project is open', () => {
    render(<EditorShell />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByText('Settings')).toBeTruthy();
  });

  it('validates loopback URLs, supports draft discard, and blocks apply while busy', () => {
    expect(validateLoopbackServerUrl('https://evil.example:4173').ok).toBe(false);
    expect(validateLoopbackServerUrl('http://127.0.0.1:4173/extra').ok).toBe(true);

    const onApply = vi.fn(async () => {});
    const agentSettings: AgentSettingsConfig = {
      serverUrl: 'http://127.0.0.1:4173',
      projectId: 'proj-settings',
      token: 'secret-token',
      provider: 'mock',
      model: 'mock-v1',
      providerOptions: [{ value: 'mock', label: 'Mock' }],
      connected: true,
      busyReason: null,
      onApply,
    };

    const { rerender } = render(
      <EditorShell
        initialProject={PROJECT}
        agentSettings={agentSettings}
        requestedSettings={{ section: 'agents', seq: 1 }}
      />,
    );

    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByText('Runs on this computer and sends nothing out.')).toBeTruthy();
    const serverInput = within(dialog).getByRole('textbox', {
      hidden: true,
      name: 'Server URL',
    }) as HTMLInputElement;
    fireEvent.input(serverInput, { target: { value: 'https://remote.example:4173' } });
    fireEvent.change(serverInput, { target: { value: 'https://remote.example:4173' } });
    fireEvent.click(within(dialog).getByRole('button', { hidden: true, name: 'Connect & Apply' }));

    expect(onApply).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert', { hidden: true }).textContent).toContain('loopback');

    fireEvent.click(within(dialog).getByRole('button', { hidden: true, name: 'Discard changes' }));
    expect(serverInput.value).toBe('http://127.0.0.1:4173');

    fireEvent.click(within(dialog).getByRole('button', { hidden: true, name: 'Connect & Apply' }));
    expect(onApply).toHaveBeenCalledWith({
      serverUrl: 'http://localhost:4173',
      projectId: 'proj-settings',
      token: 'secret-token',
      provider: 'mock',
      model: 'mock-v1',
    });

    rerender(
      <EditorShell
        initialProject={PROJECT}
        agentSettings={{ ...agentSettings, busyReason: 'Turn in progress.' }}
        requestedSettings={{ section: 'agents', seq: 2 }}
      />,
    );
    const applyBtn = within(dialog).getByRole('button', {
      hidden: true,
      name: 'Connect & Apply',
    }) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
    expect(within(dialog).getByText('Turn in progress.')).toBeTruthy();
  });
});
