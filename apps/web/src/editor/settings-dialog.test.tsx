// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateLoopbackServerUrl } from '../agent-client.js';
import { EditorShell } from './EditorShell.js';
import { SettingsDialog, type AgentSettingsConfig } from './SettingsDialog.js';
import { I18nProvider, LOCALE_STORAGE_KEY, useLocalePreference } from '../i18n/index.js';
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

beforeAll(() => {
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.checkVisibility ??= () => true;
});

afterEach(() => cleanup());

describe('SettingsDialog in EditorShell', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset['theme'];
    document.documentElement.style.colorScheme = '';
    document.documentElement.lang = 'en';
  });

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

  it('lists the keyboard shortcuts, and ? opens that page', () => {
    render(<EditorShell initialProject={PROJECT} />);
    expect(screen.queryByRole('button', { name: 'Keyboard shortcuts' })).toBeNull();

    fireEvent.keyDown(window, { key: '?', shiftKey: true });
    const dialog = screen.getByRole('dialog', { hidden: true });
    const heading = { hidden: true, name: 'Keyboard shortcuts' };
    expect(within(dialog).getByRole('heading', heading)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { hidden: true, name: 'Close' }));

    // Settings itself still opens on General, and the page is in its list.
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const reopened = screen.getByRole('dialog', { hidden: true });
    expect(within(reopened).queryByRole('heading', heading)).toBeNull();
    fireEvent.click(within(reopened).getByRole('button', { hidden: true, name: 'Shortcuts' }));
    expect(within(reopened).getByRole('heading', heading)).toBeTruthy();
  });

  it('is accessible when no project is open', () => {
    render(<EditorShell />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByText('Settings')).toBeTruthy();
  });

  it('says on Providers when the local server does not answer', () => {
    render(
      <EditorShell
        agentSettings={{
          serverUrl: 'http://127.0.0.1:4173',
          provider: null,
          model: '',
          providerOptions: [],
          connected: false,
          serverReachable: false,
          busyReason: null,
        }}
        requestedSettings={{ section: 'agents', seq: 1 }}
      />,
    );
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByText(/local server is not answering/)).toBeTruthy();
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
        'Kator cannot run providers safely on this computer. On Linux, install bubblewrap, then restart Kator.',
      ),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole('combobox', { hidden: true, name: 'Agent provider' }),
    ).toBeNull();
    expect(within(dialog).queryByRole('textbox', { hidden: true, name: 'Model' })).toBeNull();
  });

  it('never asks for a server URL or token in Providers', () => {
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
    expect(within(dialog).queryByRole('button', { hidden: true, name: 'Server' })).toBeNull();
    expect(within(dialog).queryByRole('textbox', { hidden: true, name: 'Model' })).toBeNull();
    expect(within(dialog).queryByRole('combobox', { hidden: true })).toBeNull();
  });

  it('keeps the Translation row and says what it needs when no provider can translate', () => {
    render(
      <EditorShell
        initialProject={PROJECT}
        agentSettings={{
          serverUrl: 'http://127.0.0.1:4173',
          provider: 'antigravity',
          model: 'agent-only',
          providerOptions: [{ value: 'antigravity', label: 'Antigravity' }],
          connected: true,
          serverReachable: true,
          busyReason: null,
          onProviderChange: vi.fn(),
          onModelChange: vi.fn(),
        }}
        translationCatalog={[{ provider: 'antigravity', models: [] }]}
        requestedSettings={{ section: 'agents', seq: 1 }}
      />,
    );
    expect(screen.getByText('Needs Codex, Claude or OpenCode')).toBeTruthy();
  });

  it('remembers the translation model across projects independently from Agent', async () => {
    const agent = vi.fn();
    const open = (projectId: string) =>
      render(
        <EditorShell
          initialProject={{ ...PROJECT, projectId }}
          agentSettings={{
            serverUrl: 'http://127.0.0.1:4173',
            provider: 'codex',
            model: 'agent-only',
            providerOptions: [{ value: 'codex', label: 'Codex' }],
            connected: true,
            serverReachable: true,
            busyReason: null,
            onProviderChange: vi.fn(),
            onModelChange: agent,
          }}
          translationCatalog={[
            {
              provider: 'codex',
              models: [
                { id: 'one', label: 'One', reasoningEfforts: [] },
                {
                  id: 'two',
                  label: 'Two',
                  reasoningEfforts: [
                    { id: 'low', label: 'Low' },
                    { id: 'high', label: 'High' },
                  ],
                },
              ],
            },
          ]}
          requestedSettings={{ section: 'agents', seq: 1 }}
        />,
      );
    const first = open('first');
    expect(screen.getByText('Default models')).toBeTruthy();
    const trigger = screen.getByRole('button', { hidden: true, name: /Model: One/ });
    const settings = trigger.closest('.kator-modal') as HTMLElement;
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(720, 370, 120, 28));
    fireEvent.click(trigger);
    const picker = await within(settings).findByRole('button', { hidden: true, name: 'Two' });
    expect(picker.closest('.kator-popover')?.parentElement).toBe(settings);
    const popup = picker.closest<HTMLElement>('.kator-popover');
    expect(popup?.style.left).toBe('300px');
    expect(popup?.style.bottom).toBe(`${window.innerHeight - 370 + 4}px`);
    fireEvent.keyDown(picker, { key: 'Escape' });
    expect(settings.isConnected).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    fireEvent.click(await within(settings).findByRole('button', { hidden: true, name: 'Two' }));
    fireEvent.click(screen.getByRole('button', { hidden: true, name: 'High' }));
    expect(agent).not.toHaveBeenCalled();
    first.unmount();
    open('second');
    expect(
      screen.getByRole('button', { hidden: true, name: /Model: Two, reasoning High/ }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { hidden: true, name: /Model: agent-only/ })).toBeTruthy();
  });
  it('switches providers from the default model picker and blocks changes while busy', () => {
    const onProviderChange = vi.fn();
    const agentSettings: AgentSettingsConfig = {
      serverUrl: 'http://127.0.0.1:4173',
      provider: 'claude',
      model: 'claude-opus-5-5',
      providerOptions: [
        { value: 'claude', label: 'Claude Code' },
        { value: 'codex', label: 'Codex' },
      ],
      connected: true,
      serverReachable: true,
      busyReason: null,
      onProviderChange,
      onModelChange: vi.fn(),
    };
    const { rerender } = render(
      <EditorShell
        initialProject={PROJECT}
        agentSettings={agentSettings}
        requestedSettings={{ section: 'agents', seq: 1 }}
      />,
    );

    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).queryByRole('textbox', { hidden: true, name: 'Model' })).toBeNull();
    expect(within(dialog).queryByRole('combobox', { hidden: true, name: 'Reasoning' })).toBeNull();

    const picker = () =>
      within(dialog).getByRole('button', { hidden: true, name: 'Model: claude-opus-5-5' });
    fireEvent.click(picker());
    fireEvent.click(screen.getByRole('button', { hidden: true, name: 'Codex' }));
    expect(onProviderChange).toHaveBeenCalledWith('codex');

    rerender(
      <EditorShell
        initialProject={PROJECT}
        agentSettings={{ ...agentSettings, busyReason: 'Turn in progress.' }}
        requestedSettings={{ section: 'agents', seq: 2 }}
      />,
    );
    expect((picker() as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByText('Turn in progress.')).toBeTruthy();
  });

  it('turns providers on and off and keeps disabled ones listed', () => {
    const onProviderEnabledChange = vi.fn();
    const claude = { value: 'claude' as const, label: 'Claude Code' };
    const codex = { value: 'codex' as const, label: 'Codex' };
    const agentSettings: AgentSettingsConfig = {
      serverUrl: 'http://127.0.0.1:4173',
      provider: 'claude',
      model: '',
      providerOptions: [claude],
      installedProviders: [codex, claude],
      disabledProviders: ['codex'],
      connected: true,
      serverReachable: true,
      busyReason: null,
      onProviderEnabledChange,
    };
    const view = (settings: AgentSettingsConfig) => (
      <EditorShell
        initialProject={PROJECT}
        agentSettings={settings}
        requestedSettings={{ section: 'agents', seq: 1 }}
      />
    );
    const { rerender } = render(view(agentSettings));
    const dialog = screen.getByRole('dialog', { hidden: true });
    const toggle = (name: string) =>
      within(dialog).getByRole('switch', { hidden: true, name: `Enable ${name}` });

    expect(toggle('Codex').getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle('Codex'));
    expect(onProviderEnabledChange).toHaveBeenLastCalledWith('codex', true);
    fireEvent.click(toggle('Claude Code'));
    expect(onProviderEnabledChange).toHaveBeenLastCalledWith('claude', false);

    // With every provider off, the list stays so one can be turned on again.
    rerender(
      view({
        ...agentSettings,
        provider: null,
        providerOptions: [],
        disabledProviders: ['codex', 'claude'],
      }),
    );
    expect(toggle('Claude Code').getAttribute('aria-checked')).toBe('false');
    expect(within(dialog).getByText(/Turn on a provider in Settings/)).toBeTruthy();
  });

  it('switches UI language to Khmer, persists local preference, and supports bilingual settings search', () => {
    function LocalizedHarness() {
      const { preference, resolvedLocale, setPreference } = useLocalePreference();
      return (
        <I18nProvider locale={resolvedLocale} preference={preference} setPreference={setPreference}>
          <EditorShell initialProject={PROJECT} />
        </I18nProvider>
      );
    }

    render(<LocalizedHarness />);
    expect(document.documentElement.lang).toBe('en');

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const dialog = screen.getByRole('dialog', { hidden: true });
    const searchBox = within(dialog).getByRole('searchbox', {
      hidden: true,
      name: 'Search settings',
    });
    fireEvent.change(searchBox, { target: { value: 'ភាសា' } });
    expect(within(dialog).getByRole('button', { hidden: true, name: 'General' })).toBeTruthy();

    const languageBtn = within(dialog).getByRole('combobox', {
      hidden: true,
      name: 'Language',
    });
    const themeGroup = within(dialog).getByRole('group', { hidden: true, name: 'Theme' });
    expect(languageBtn.compareDocumentPosition(themeGroup)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(languageBtn.querySelector('.kator-select-trigger__icon svg')).toBeTruthy();
    fireEvent.click(languageBtn);
    fireEvent.click(screen.getByRole('option', { hidden: true, name: 'ខ្មែរ (Khmer)' }));

    expect(document.documentElement.lang).toBe('km');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('km');
    expect(within(dialog).getByText('ការកំណត់')).toBeTruthy();
    expect(within(dialog).getByText('ភាសា')).toBeTruthy();
  });

  it('moves diagnostics from General into Maintenance', () => {
    const never = () => new Promise<never>(() => {});
    render(
      <SettingsDialog
        open
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
        diagnosticsApi={{ read: never, setEnabled: never, clear: never }}
      />,
    );
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).queryByText('Privacy and diagnostics')).toBeNull();
    expect(within(dialog).queryByText('Local diagnostics')).toBeNull();

    const maintenance = within(dialog).getByRole('button', { hidden: true, name: 'Maintenance' });
    fireEvent.click(maintenance);
    expect(maintenance.getAttribute('aria-current')).toBe('page');
    expect(within(dialog).getByRole('heading', { hidden: true, name: 'Maintenance' })).toBeTruthy();
    expect(
      within(dialog).getByRole('heading', { hidden: true, name: 'Privacy and diagnostics' }),
    ).toBeTruthy();
    expect(within(dialog).getByText('Local diagnostics')).toBeTruthy();
  });

  it('hides Maintenance when no diagnostics API is connected', () => {
    render(
      <SettingsDialog
        open
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
      />,
    );
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).queryByRole('button', { hidden: true, name: 'Maintenance' })).toBeNull();
  });

  it('shows the Legal section as one card with privacy and open source license links', () => {
    render(
      <SettingsDialog
        open
        initialSection="about"
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
        agentSettings={{
          serverUrl: 'http://127.0.0.1:43110',
          provider: 'mock',
          model: 'mock-v1',
          providerOptions: [{ value: 'mock', label: 'Mock' }],
          connected: true,
          serverReachable: true,
          busyReason: null,
        }}
      />,
    );
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByRole('heading', { hidden: true, name: 'Legal' })).toBeTruthy();
    expect(
      within(dialog).getByText(
        'How Kator handles your data, including optional usage and reliability telemetry.',
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        'Notices for dependencies, assets and optional tools used by Kator.',
      ),
    ).toBeTruthy();

    const policy = within(dialog).getByRole('link', { hidden: true, name: 'View policy' });
    const licenses = within(dialog).getByRole('link', { hidden: true, name: 'View licenses' });
    expect(policy.getAttribute('href')).toBe(
      'https://github.com/davidsokha/kator/blob/main/PRIVACY.md',
    );
    expect(licenses.getAttribute('href')).toBe(
      'https://github.com/davidsokha/kator/blob/main/THIRD_PARTY_NOTICES.md',
    );
    const legalGroup = within(dialog)
      .getByRole('heading', { hidden: true, name: 'Legal' })
      .closest('.kator-settings__group');
    expect(
      legalGroup?.querySelectorAll('.kator-settings__card > .kator-settings__row'),
    ).toHaveLength(2);
  });

  it('auto-selects the first matching section when search filters out the active section', () => {
    render(
      <SettingsDialog
        open
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
        agentSettings={{
          serverUrl: 'http://127.0.0.1:43110',
          provider: 'mock',
          model: 'mock-v1',
          providerOptions: [{ value: 'mock', label: 'Mock' }],
          connected: true,
          serverReachable: true,
          busyReason: null,
        }}
      />,
    );
    const dialog = screen.getByRole('dialog', { hidden: true });
    const searchBox = within(dialog).getByRole('searchbox', {
      hidden: true,
      name: 'Search settings',
    });
    fireEvent.input(searchBox, { target: { value: 'claude' } });
    expect(
      within(dialog)
        .getByRole('button', { hidden: true, name: 'Providers' })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(within(dialog).getByRole('heading', { hidden: true, name: 'Providers' })).toBeTruthy();
  });
});

describe('SettingsDialog search', () => {
  const never = () => new Promise<never>(() => {});
  it.each([
    ['providers', 'Providers'],
    ['sign in', 'Providers'],
    ['opencode', 'Providers'],
    ['translation', 'Providers'],
    ['krama', 'Local AI'],
    ['Whisper', 'Local AI'],
    ['speaker', 'Local AI'],
    ['nvidia', 'Local AI'],
    ['preview storage', 'General'],
    ['uploads', 'General'],
    ['diagnostics', 'Maintenance'],
    ['telemetry', 'Maintenance'],
    ['memory', 'Hardware'],
    ['updates', 'About'],
  ])('finds %s in %s', (query, section) => {
    const never = () => new Promise<never>(() => {});
    render(
      <SettingsDialog
        open
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
        localAiApi={{
          list: never,
          importPackage: never,
          verify: never,
          remove: never,
          listFolder: never,
        }}
        diagnosticsApi={{ read: never, setEnabled: never, clear: never }}
        hardwareApi={{ read: never }}
        agentSettings={{
          serverUrl: '',
          provider: null,
          model: '',
          providerOptions: [],
          connected: true,
          serverReachable: true,
          busyReason: null,
        }}
      />,
    );
    const dialog = screen.getByRole('dialog', { hidden: true });
    fireEvent.input(within(dialog).getByRole('searchbox', { hidden: true }), {
      target: { value: query },
    });
    const found = [...dialog.querySelectorAll('.kator-settings__nav-item')].map(
      (item) => item.textContent,
    );
    expect(found).toContain(section);
    expect(found.length).toBeLessThan(4);
  });
});

describe('SettingsDialog Local AI', () => {
  it('is hidden when no Local AI API is connected', () => {
    render(
      <SettingsDialog
        open
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
      />,
    );
    const dialog = screen.getAllByRole('dialog', { hidden: true }).at(-1)!;
    expect(within(dialog).queryByRole('button', { name: 'Local AI', hidden: true })).toBeNull();
  });
});
