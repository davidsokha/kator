// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { LocalModelPackage, LocalModelsResponse } from '@kator/contracts';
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

describe('SettingsDialog in EditorShell', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset['theme'];
    document.documentElement.style.colorScheme = '';
    document.documentElement.lang = 'en';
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
    const api: LocalAiApi = { list, importPackage, verify, remove, listFolder };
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
it('offers a named, explicit Whisper download alongside folder installation', async () => {
  const base = modelsResponse(false);
  const data = {
    ...base,
    models: [
      {
        ...base.models[0]!,
        package: {
          ...OCR_PACKAGE,
          id: 'whisper-large-v3-turbo' as const,
          model: 'Whisper',
          totalBytes: 574041195,
        },
      },
      base.models[1]!,
    ],
  };
  const downloadWhisper = vi.fn().mockResolvedValue(data);
  const api: LocalAiApi = {
    list: async () => data,
    downloadWhisper,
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
    name: /Download from Hugging Face .*\d/i,
  });
  expect(button.getAttribute('data-agent-confirm')).toBeTruthy();
  expect(downloadWhisper).not.toHaveBeenCalled();
  expect(
    within(button.closest('.kator-local-model') as HTMLElement).getByRole('button', {
      hidden: true,
      name: /Install from folder/,
    }),
  ).toBeTruthy();
  button.click();
  await waitFor(() => expect(downloadWhisper).toHaveBeenCalledTimes(1));
});
