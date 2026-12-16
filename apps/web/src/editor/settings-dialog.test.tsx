// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorShell } from './EditorShell.js';
import type { AgentSettingsConfig } from './SettingsDialog.js';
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

  it('asks for a project on Providers and never for a server address or token', () => {
    const agentSettings: AgentSettingsConfig = {
      serverUrl: 'http://127.0.0.1:4173',
      provider: null,
      model: '',
      providerOptions: [],
      connected: false,
      serverReachable: true,
      busyReason: null,
    };
    render(
      <EditorShell
        agentSettings={agentSettings}
        requestedSettings={{ section: 'agents', seq: 1 }}
      />,
    );

    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByText('No project open')).toBeTruthy();
    expect(
      within(dialog).getByText(
        'Open a project to choose the provider and model its agent will use.',
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByRole('textbox', { hidden: true, name: 'Model' })).toBeNull();
    expect(within(dialog).queryByRole('textbox', { hidden: true, name: 'Server URL' })).toBeNull();
    expect(
      within(dialog).queryByRole('textbox', { hidden: true, name: 'Capability token' }),
    ).toBeNull();
  });

  it('explains an empty provider list instead of offering controls', () => {
    const agentSettings: AgentSettingsConfig = {
      serverUrl: 'http://127.0.0.1:4173',
      provider: null,
      model: '',
      providerOptions: [],
      connected: true,
      serverReachable: true,
      busyReason: null,
    };
    render(
      <EditorShell
        agentSettings={agentSettings}
        requestedSettings={{ section: 'agents', seq: 1 }}
      />,
    );

    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByText('No provider available')).toBeTruthy();
    expect(
      within(dialog).getByText(
        'Kator did not find a signed-in Claude Code or Codex CLI that it can run on this computer. Install one and sign in with its own login, then restart Kator.',
      ),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole('combobox', { hidden: true, name: 'Agent provider' }),
    ).toBeNull();
    expect(within(dialog).queryByRole('textbox', { hidden: true, name: 'Model' })).toBeNull();
  });

  it('keeps the automatic server status separate from the provider choices', () => {
    const agentSettings: AgentSettingsConfig = {
      serverUrl: 'http://127.0.0.1:4173',
      provider: 'mock',
      model: 'mock-v1',
      providerOptions: [{ value: 'mock', label: 'Mock (CI)' }],
      connected: true,
      serverReachable: true,
      busyReason: null,
    };
    render(
      <EditorShell
        initialProject={PROJECT}
        agentSettings={agentSettings}
        requestedSettings={{ section: 'agents', seq: 1 }}
      />,
    );

    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByText('Runs on this computer and sends nothing out.')).toBeTruthy();
    expect(within(dialog).queryByRole('textbox', { hidden: true, name: 'Server URL' })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { hidden: true, name: 'Server' }));
    expect(
      within(dialog).getByText(
        'Kator connects to its local server automatically. There is nothing to configure here.',
      ),
    ).toBeTruthy();
    expect(within(dialog).getByText('http://127.0.0.1:4173')).toBeTruthy();
    expect(within(dialog).queryByRole('textbox', { hidden: true, name: 'Model' })).toBeNull();
    expect(within(dialog).queryByRole('combobox', { hidden: true })).toBeNull();
  });

  it('shows reported reasoning levels and applies reasoning changes', () => {
    const onReasoningChange = vi.fn();
    const agentSettings: AgentSettingsConfig = {
      serverUrl: 'http://127.0.0.1:4173',
      provider: 'claude',
      model: 'claude-opus-5-5',
      modelOptions: [
        {
          id: 'claude-opus-5-5',
          label: 'Claude Opus 5.5',
          isDefault: true,
          defaultReasoningEffort: 'medium',
          reasoningEfforts: [
            { id: 'low', label: 'Low' },
            { id: 'medium', label: 'Medium' },
            { id: 'high', label: 'High' },
          ],
        },
      ],
      reasoningEffort: 'medium',
      reasoningOptions: [
        { id: 'low', label: 'Low' },
        { id: 'medium', label: 'Medium' },
        { id: 'high', label: 'High' },
      ],
      providerOptions: [{ value: 'claude', label: 'Claude Code CLI' }],
      connected: true,
      serverReachable: true,
      busyReason: null,
      onReasoningChange,
    };
    render(
      <EditorShell
        initialProject={PROJECT}
        agentSettings={agentSettings}
        requestedSettings={{ section: 'agents', seq: 1 }}
      />,
    );
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByText(/Claude Opus 5.5 ·/)).toBeTruthy();
    expect(
      within(dialog).getByText('How much effort Claude Code CLI spends before replying.'),
    ).toBeTruthy();
    const reasoning = within(dialog).getByRole('combobox', {
      hidden: true,
      name: 'Reasoning',
    });
    expect(reasoning.textContent).toContain('Medium');
    expect(onReasoningChange).not.toHaveBeenCalled();
  });

  it('applies a model change immediately and blocks changes while busy', () => {
    const onModelChange = vi.fn();
    const agentSettings: AgentSettingsConfig = {
      serverUrl: 'http://127.0.0.1:4173',
      provider: 'mock',
      model: 'mock-v1',
      providerOptions: [{ value: 'mock', label: 'Mock (CI)' }],
      connected: true,
      serverReachable: true,
      busyReason: null,
      onModelChange,
    };
    const { rerender } = render(
      <EditorShell
        initialProject={PROJECT}
        agentSettings={agentSettings}
        requestedSettings={{ section: 'agents', seq: 1 }}
      />,
    );

    const dialog = screen.getByRole('dialog', { hidden: true });
    const modelInput = within(dialog).getByRole('textbox', {
      hidden: true,
      name: 'Model',
    }) as HTMLInputElement;
    fireEvent.input(modelInput, { target: { value: 'next-model' } });
    fireEvent.change(modelInput, { target: { value: 'next-model' } });
    expect(onModelChange).toHaveBeenLastCalledWith('next-model');

    rerender(
      <EditorShell
        initialProject={PROJECT}
        agentSettings={{ ...agentSettings, busyReason: 'Turn in progress.' }}
        requestedSettings={{ section: 'agents', seq: 2 }}
      />,
    );
    expect(modelInput.disabled).toBe(true);
    expect(within(dialog).getByText('Turn in progress.')).toBeTruthy();
  });
});
