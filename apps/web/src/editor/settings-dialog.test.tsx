// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  LOCAL_MODEL_INVENTORY,
  type LocalModelPackage,
  type LocalModelsResponse,
} from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateLoopbackServerUrl } from '../agent-client.js';
import { EditorShell } from './EditorShell.js';
import { SettingsDialog, type AgentSettingsConfig, type LocalAiApi } from './SettingsDialog.js';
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
    fireEvent.click(languageBtn);
    fireEvent.click(screen.getByRole('option', { hidden: true, name: 'ខ្មែរ (Khmer)' }));

    expect(document.documentElement.lang).toBe('km');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('km');
    expect(within(dialog).getByText('ការកំណត់')).toBeTruthy();
    expect(within(dialog).getByText('ភាសា')).toBeTruthy();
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

const OCR_PACKAGE: LocalModelPackage = {
  id: 'pp-ocrv6-small',
  capability: 'Subtitle recognition',
  model: 'PP-OCRv6 Small',
  runtime: 'ONNX Runtime (CPU)',
  description: 'Read subtitles burned into a video.',
  artifacts: [
    {
      relativePath: 'v6_small_det/inference.onnx',
      bytes: 9_880_512,
      sha256: 'd73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e',
    },
  ],
  totalBytes: 9_880_512,
  license: 'Apache-2.0',
  distribution: 'cleared',
  acceptance: 'accepted',
  installable: true,
};

const UNAVAILABLE_PACKAGE: LocalModelPackage = {
  id: 'voxcpm2',
  capability: 'Advanced Khmer voice',
  model: 'VoxCPM2 Q8_0',
  runtime: 'VoxCPM.cpp',
  description: 'Generate higher-quality Khmer dialogue speech.',
  artifacts: [
    {
      relativePath: 'voxcpm2-Q8_0.gguf',
      bytes: 2_637_762_784,
      sha256: '20bd0220d9be0240ca7f723baf458e16ce8756c8012a7f19ae8f615d1a36c3e3',
    },
  ],
  totalBytes: 2_637_762_784,
  license: 'Upstream terms · distribution rights unresolved',
  distribution: 'unresolved',
  acceptance: 'pending',
  installable: false,
};

function modelsResponse(installed: boolean): LocalModelsResponse {
  return {
    models: [
      {
        package: OCR_PACKAGE,
        state: installed ? 'installed' : 'not-installed',
        owned: installed,
        installedBytes: installed ? OCR_PACKAGE.totalBytes : null,
        installedAt: installed ? '2026-12-16T00:00:00.000Z' : null,
        directory: 'C:/Kator/models/pp-ocrv6-small',
        problem: null,
      },
      {
        package: UNAVAILABLE_PACKAGE,
        state: 'not-installed',
        owned: false,
        installedBytes: null,
        installedAt: null,
        directory: 'C:/Kator/models/voxcpm2',
        problem: null,
      },
    ],
    storageDir: 'C:/Kator/models',
    diskFreeBytes: 42 * 1024 * 1024 * 1024,
  };
}

describe('SettingsDialog Local AI model management', () => {
  it('lists verified models, imports a chosen folder, verifies and removes with confirmation', async () => {
    const list = vi
      .fn<LocalAiApi['list']>()
      .mockResolvedValueOnce(modelsResponse(false))
      .mockResolvedValue(modelsResponse(false));
    const importPackage = vi
      .fn<LocalAiApi['importPackage']>()
      .mockResolvedValue(modelsResponse(true));
    const verify = vi.fn<LocalAiApi['verify']>().mockResolvedValue(modelsResponse(true));
    const remove = vi.fn<LocalAiApi['remove']>().mockResolvedValue(modelsResponse(false));
    const listFolder = vi.fn<LocalAiApi['listFolder']>().mockResolvedValue({
      path: 'C:/Users/Test/Downloads/ppocr-package',
      name: 'ppocr-package',
      parent: 'C:/Users/Test/Downloads',
      entries: [],
      truncated: false,
      roots: [{ name: 'Test', path: 'C:/Users/Test' }],
    });
    const api: LocalAiApi = {
      list,
      importPackage,
      verify,
      remove,
      listFolder,
      kramaReady: async () => true,
    };
    render(
      <SettingsDialog
        open
        initialSection="local-ai"
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
        localAiApi={api}
      />,
    );
    const dialog = screen.getAllByRole('dialog', { hidden: true }).at(-1)!;

    await waitFor(() => expect(within(dialog).getByText('PP-OCRv6 Small')).toBeTruthy());
    const preview = within(dialog).getByText('Khmer transcription').closest('.kator-local-model')!;
    expect(preview.textContent).toContain('Ready');
    expect(preview.textContent).toContain('Krama');
    expect(preview.querySelector('button')).toBeNull();
    expect(within(dialog).getByText('VoxCPM2 Q8_0')).toBeTruthy();
    expect(within(dialog).getByText(/C:\/Kator\/models/)).toBeTruthy();
    const unavailableRow = within(dialog).getByText('VoxCPM2 Q8_0').closest('.kator-local-model');
    expect(unavailableRow?.textContent).toContain('Unavailable');
    expect(unavailableRow?.textContent).toContain('Experimental');
    expect(
      within(unavailableRow as HTMLElement).queryByRole('button', {
        name: 'Install from folder…',
        hidden: true,
      }),
    ).toBeNull();

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Install from folder…', hidden: true }),
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByRole('dialog', { hidden: true })
          .some((item) => item.textContent?.includes('Install PP-OCRv6 Small')),
      ).toBe(true),
    );
    const importDialog = screen
      .getAllByRole('dialog', { hidden: true })
      .filter((item) => item.textContent?.includes('Install PP-OCRv6 Small'))
      .at(-1)!;
    await waitFor(() =>
      expect(
        within(importDialog).getByRole('button', { name: 'Install and verify', hidden: true }),
      ).toHaveProperty('disabled', false),
    );
    expect(importDialog.textContent).toContain('C:/Users/Test/Downloads/ppocr-package');
    fireEvent.click(
      within(importDialog).getByRole('button', { name: 'Install and verify', hidden: true }),
    );
    await waitFor(() =>
      expect(importPackage).toHaveBeenCalledWith(
        'pp-ocrv6-small',
        'C:/Users/Test/Downloads/ppocr-package',
      ),
    );
    await waitFor(() =>
      expect(within(dialog).getByText('PP-OCRv6 Small installed and verified.')).toBeTruthy(),
    );

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Verify', hidden: true }));
    await waitFor(() => expect(verify).toHaveBeenCalledWith('pp-ocrv6-small'));
    await waitFor(() => expect(within(dialog).getByText('PP-OCRv6 Small verified.')).toBeTruthy());

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove…', hidden: true }));
    await waitFor(() =>
      expect(
        screen
          .getAllByRole('dialog', { hidden: true })
          .some((item) => item.textContent?.includes('Remove PP-OCRv6 Small?')),
      ).toBe(true),
    );
    const removeDialog = screen
      .getAllByRole('dialog', { hidden: true })
      .filter((item) => item.textContent?.includes('Remove PP-OCRv6 Small?'))
      .at(-1)!;
    expect(
      within(removeDialog)
        .getByRole('button', { name: 'Remove model', hidden: true })
        .getAttribute('data-agent-confirm'),
    ).toBeTruthy();
    fireEvent.click(
      within(removeDialog).getByRole('button', { name: 'Remove model', hidden: true }),
    );
    await waitFor(() => expect(remove).toHaveBeenCalledWith('pp-ocrv6-small'));
    await waitFor(() =>
      expect(within(dialog).getByText('PP-OCRv6 Small removed from this computer.')).toBeTruthy(),
    );
  });

  it('offers one confirmed Krama download with both hosts and no duplicate preview', async () => {
    const response = (installed: boolean): LocalModelsResponse => {
      const base = modelsResponse(installed);
      const status = base.models[0]!;
      return {
        ...base,
        models: [
          {
            ...status,
            downloadable: true,
            package: {
              ...status.package,
              id: 'krama-km',
              model: 'Krama INT8',
              totalBytes: 378248773,
            },
          },
        ],
      };
    };
    const downloadModel = vi
      .fn<NonNullable<LocalAiApi['downloadModel']>>()
      .mockResolvedValue(response(true));
    const api: LocalAiApi = {
      list: async () => response(false),
      kramaReady: async () => downloadModel.mock.calls.length > 0,
      downloadModel,
      importPackage: vi.fn(),
      verify: vi.fn(),
      remove: vi.fn(),
      listFolder: vi.fn(),
    };
    render(
      <SettingsDialog
        open
        initialSection="local-ai"
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
        localAiApi={api}
      />,
    );
    const button = await screen.findByRole('button', {
      name: /Download from Hugging Face and GitHub/,
      hidden: true,
    });
    expect(screen.getAllByText('Khmer transcription')).toHaveLength(1);
    expect(button.getAttribute('data-agent-confirm')).toContain('GitHub');
    expect(downloadModel).not.toHaveBeenCalled();
    fireEvent.click(button);
    await screen.findByText('Installed');
    expect(downloadModel).toHaveBeenCalledWith('krama-km');
    expect(screen.queryByText(/Krama preview unavailable/)).toBeNull();
  });

  it('shows measured download progress, one size, cancel and checking steps', async () => {
    const MiB = 1024 * 1024;
    const response = (activity?: LocalModelsResponse['models'][number]['activity']) => {
      const base = modelsResponse(false);
      const status = base.models[0]!;
      return {
        ...base,
        models: [
          {
            ...status,
            downloadable: true,
            ...(activity ? { activity } : {}),
            package: {
              ...status.package,
              id: 'krama-km' as const,
              model: 'Krama INT8',
              totalBytes: 400 * MiB,
            },
          },
        ],
      };
    };
    let finish!: (value: LocalModelsResponse) => void;
    let fail!: (error: Error) => void;
    const downloadModel = vi.fn<NonNullable<LocalAiApi['downloadModel']>>(
      () =>
        new Promise<LocalModelsResponse>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    let current = response();
    const cancelDownload = vi
      .fn<NonNullable<LocalAiApi['cancelDownload']>>()
      .mockImplementation(async () => current);
    const api: LocalAiApi = {
      list: async () => current,
      downloadModel,
      cancelDownload,
      importPackage: vi.fn(),
      verify: vi.fn(),
      remove: vi.fn(),
      listFolder: vi.fn(),
    };
    render(
      <SettingsDialog
        open
        initialSection="local-ai"
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
        localAiApi={api}
      />,
    );
    const button = await screen.findByRole('button', {
      name: /Download from Hugging Face and GitHub \(400 MB\)/,
      hidden: true,
    });
    // The size appears once, on the button, in one unit.
    expect(screen.queryByText(/MiB/)).toBeNull();
    expect(screen.queryByText('400 MB')).toBeNull();
    fireEvent.click(button);
    expect(await screen.findByText('Starting download…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Download from/, hidden: true })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Install from folder…', hidden: true })).toBeNull();

    current = response({ phase: 'downloading', receivedBytes: 100 * MiB, totalBytes: 400 * MiB });
    expect(await screen.findByText('100 MB of 400 MB', {}, { timeout: 3000 })).toBeTruthy();
    const bar = screen.getByRole('progressbar', { name: 'Downloading Krama INT8', hidden: true });
    expect(bar.getAttribute('aria-valuenow')).toBe('25');

    // A cancel that fails says so and leaves Cancel usable.
    cancelDownload.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
    expect(await screen.findByRole('alert', { hidden: true })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
    await waitFor(() => expect(cancelDownload).toHaveBeenCalledWith('krama-km'));
    expect(screen.getByRole('button', { name: 'Cancelling…', hidden: true })).toBeTruthy();
    current = response();
    fail(
      new Error(
        'MODEL_CANCELLED: Download cancelled. Downloaded files are kept so the next download resumes.',
      ),
    );
    expect(await screen.findByText(/Downloaded files are kept/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('progressbar', { hidden: true })).toBeNull();

    // Second attempt: verification has no fake percentage and cannot be cancelled.
    fireEvent.click(
      await screen.findByRole('button', {
        name: /Download from Hugging Face and GitHub/,
        hidden: true,
      }),
    );
    current = response({ phase: 'verifying', receivedBytes: 400 * MiB, totalBytes: 400 * MiB });
    expect(
      await screen.findByText('Checking downloaded files…', {}, { timeout: 3000 }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole('progressbar', { name: 'Downloading Krama INT8', hidden: true })
        .getAttribute('aria-valuenow'),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel', hidden: true })).toBeNull();
    finish(modelsResponse(true));
    expect(await screen.findByText('Installed')).toBeTruthy();
  });

  it('uses the native desktop folder picker for model packages', async () => {
    const calls: unknown[] = [];
    let picked: string | null = 'E:/Kator/models/pp-ocrv6-small';
    Object.defineProperty(window, '__TAURI__', {
      configurable: true,
      value: {
        core: {
          invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
            calls.push([command, args]);
            return picked;
          }),
        },
        event: { listen: vi.fn(async () => () => {}) },
      },
    });
    try {
      const importPackage = vi
        .fn<LocalAiApi['importPackage']>()
        .mockResolvedValue(modelsResponse(true));
      const listFolder = vi.fn<LocalAiApi['listFolder']>();
      const api: LocalAiApi = {
        list: vi.fn<LocalAiApi['list']>().mockResolvedValue(modelsResponse(false)),
        importPackage,
        verify: vi.fn<LocalAiApi['verify']>(),
        remove: vi.fn<LocalAiApi['remove']>(),
        listFolder,
      };
      render(
        <SettingsDialog
          open
          initialSection="local-ai"
          onClose={() => {}}
          themePreference="dark"
          resolvedTheme="dark"
          onThemePreferenceChange={() => {}}
          localAiApi={api}
        />,
      );
      const dialog = screen.getAllByRole('dialog', { hidden: true }).at(-1)!;
      await waitFor(() => expect(within(dialog).getByText('PP-OCRv6 Small')).toBeTruthy());

      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Install from folder…', hidden: true }),
      );
      await waitFor(() =>
        expect(calls).toEqual([
          ['pick_project_folder', { title: 'Choose a local model package folder' }],
        ]),
      );
      const importDialog = await waitFor(() => {
        const item = screen
          .getAllByRole('dialog', { hidden: true })
          .filter((element) => element.textContent?.includes('Install PP-OCRv6 Small'))
          .at(-1);
        expect(item).toBeTruthy();
        return item!;
      });
      await waitFor(() =>
        expect(
          within(importDialog).getByRole('button', { name: 'Install and verify', hidden: true }),
        ).toHaveProperty('disabled', false),
      );
      expect(importDialog.textContent).toContain('E:/Kator/models/pp-ocrv6-small');
      expect(listFolder).not.toHaveBeenCalled();

      picked = 'E:/Kator/models/pp-ocrv6-second';
      fireEvent.click(
        within(importDialog).getByRole('button', { name: 'Choose another folder…', hidden: true }),
      );
      await waitFor(() =>
        expect(importDialog.textContent).toContain('E:/Kator/models/pp-ocrv6-second'),
      );
      fireEvent.click(
        within(importDialog).getByRole('button', { name: 'Install and verify', hidden: true }),
      );
      await waitFor(() =>
        expect(importPackage).toHaveBeenCalledWith(
          'pp-ocrv6-small',
          'E:/Kator/models/pp-ocrv6-second',
        ),
      );
    } finally {
      Reflect.deleteProperty(window, '__TAURI__');
    }
  });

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

  it('shows unmanaged folders without offering remove or install actions', async () => {
    const base = modelsResponse(false);
    const unmanaged: LocalModelsResponse = {
      ...base,
      models: [
        {
          ...base.models[0]!,
          state: 'unmanaged',
          owned: false,
          problem: 'This folder was not installed by Kator and is left untouched.',
        },
      ],
    };
    const api: LocalAiApi = {
      list: vi.fn<LocalAiApi['list']>().mockResolvedValue(unmanaged),
      importPackage: vi.fn<LocalAiApi['importPackage']>(),
      verify: vi.fn<LocalAiApi['verify']>(),
      remove: vi.fn<LocalAiApi['remove']>(),
      listFolder: vi.fn<LocalAiApi['listFolder']>(),
    };
    render(
      <SettingsDialog
        open
        initialSection="local-ai"
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
        localAiApi={api}
      />,
    );
    const dialog = screen.getAllByRole('dialog', { hidden: true }).at(-1)!;
    await waitFor(() => expect(within(dialog).getByText('Unmanaged folder')).toBeTruthy());
    const row = within(dialog).getByText('PP-OCRv6 Small').closest('.kator-local-model')!;
    expect(row.textContent).toContain('not installed by Kator');
    for (const name of ['Install from folder…', 'Verify', 'Remove…', 'Remove files…']) {
      expect(within(row as HTMLElement).queryByRole('button', { name, hidden: true })).toBeNull();
    }
  });

  it('reports load errors in the Local AI section', async () => {
    const failing: LocalAiApi = {
      list: vi.fn<LocalAiApi['list']>().mockRejectedValue(new Error('MODEL_INVALID: Bad package')),
      importPackage: vi.fn<LocalAiApi['importPackage']>(),
      verify: vi.fn<LocalAiApi['verify']>(),
      remove: vi.fn<LocalAiApi['remove']>(),
      listFolder: vi.fn<LocalAiApi['listFolder']>(),
    };
    render(
      <SettingsDialog
        open
        initialSection="local-ai"
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
        localAiApi={failing}
      />,
    );
    const dialog = screen.getAllByRole('dialog', { hidden: true }).at(-1)!;
    await waitFor(() =>
      expect(within(dialog).getByRole('alert', { hidden: true }).textContent).toContain(
        'Bad package',
      ),
    );
  });
});
it.each([
  'whisper-large-v3-turbo',
  'pp-ocrv6-small',
  'sensevoice-small',
  'voxpocket-v6.3',
  'voxpocket-cuda',
])('offers an explicit %s download alongside folder installation', async (id) => {
  const base = modelsResponse(false);
  const data = {
    ...base,
    models: [
      {
        ...base.models[0]!,
        package: LOCAL_MODEL_INVENTORY.find((pkg) => pkg.id === id)!,
        downloadable: true,
      },
      base.models[1]!,
    ],
  };
  const downloadModel = vi.fn().mockResolvedValue(data);
  const api: LocalAiApi = {
    list: async () => data,
    downloadModel,
    importPackage: vi.fn(),
    verify: vi.fn(),
    remove: vi.fn(),
    listFolder: vi.fn(),
  };
  render(
    <SettingsDialog
      open
      initialSection="local-ai"
      onClose={() => {}}
      themePreference="dark"
      resolvedTheme="dark"
      onThemePreferenceChange={() => {}}
      localAiApi={api}
    />,
  );
  const button = await screen.findByRole('button', {
    hidden: true,
    name:
      id === 'voxpocket-cuda'
        ? /Download from Hugging Face and NVIDIA .*\d/i
        : /Download from Hugging Face \(.*\d/i,
  });
  expect(button.getAttribute('data-agent-confirm')).toBeTruthy();
  if (id === 'voxpocket-v6.3') {
    const row = within(button.closest('.kator-local-model') as HTMLElement);
    expect(row.getByText(/VoxPocket, Ing Muyleang/)).toBeTruthy();
    expect(row.getByText('Experimental')).toBeTruthy();
  }
  if (id === 'voxpocket-cuda') expect(screen.getByText(/faster on this NVIDIA GPU/)).toBeTruthy();
  expect(downloadModel).not.toHaveBeenCalled();
  expect(
    within(button.closest('.kator-local-model') as HTMLElement).getByRole('button', {
      hidden: true,
      name: /Install from folder/,
    }),
  ).toBeTruthy();
  button.click();
  await waitFor(() => expect(downloadModel).toHaveBeenCalledWith(id));
});
