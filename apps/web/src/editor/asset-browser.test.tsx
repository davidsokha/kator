// @vitest-environment jsdom
import { BUILTIN_KHMER_VOICE_PRESETS } from '@kator/contracts';
import { ASSET_REGISTRY, DEFAULT_CAPTION_STYLE, createRationalTime } from '@kator/core';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/index.js';
import { AssetBrowser } from './AssetBrowser.js';
import {
  ASSET_REGISTRY_FAVORITES_ID,
  defaultTitleInput,
  describeAssetApply,
  planCaptionPresetApply,
  queryAssetBrowser,
} from './asset-browser.js';
import { SOUND_FAVORITES_ID, loadFavoriteMediaIds } from './asset-library.js';
import { Film } from './film-fixture.test-support.js';
import type { WorkspaceProjectView } from './workspace-store.js';

let approveConfirms = false;
const agent = createAgent({ allow: (step) => !step.confirm || approveConfirms });

beforeAll(() => {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
});

afterEach(() => {
  approveConfirms = false;
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function projectWithCaptions(
  preset: typeof DEFAULT_CAPTION_STYLE.preset = 'outline',
  color = 'FFFFFF',
  locked = false,
): WorkspaceProjectView {
  return {
    projectId: 'proj-captions',
    projectName: 'Caption test',
    revision: 'rev-0001',
    fpsNumerator: 30,
    fpsDenominator: 1,
    media: [],
    tracks: [
      {
        id: 'cap-1',
        label: 'Subtitles',
        kind: 'captions',
        locked,
        muted: false,
        captionStyle: { ...DEFAULT_CAPTION_STYLE, preset, color },
      },
    ],
    clips: [
      {
        id: 'c-cap-1',
        mediaId: 'kator:caption',
        trackId: 'cap-1',
        label: 'Hello',
        startTime: createRationalTime('0', 30, 1),
        durationTime: createRationalTime('60', 30, 1),
        locked: false,
        missing: false,
        caption: { text: 'សួស្តី', startMs: 0, endMs: 2000 },
      },
    ],
  };
}

function renderBrowser(
  overrides: Partial<Parameters<typeof AssetBrowser>[0]> = {},
  locale: 'en' | 'km' = 'en',
) {
  const film = new Film();
  return {
    film,
    ...render(
      <I18nProvider locale={locale}>
        <AssetBrowser
          project={film.view}
          query=""
          viewMode="grid"
          favoritesOnly={false}
          timelineSelection={[]}
          playheadFrame={0}
          canEdit
          onApplyCaptionPreset={vi.fn()}
          onAddTitle={vi.fn()}
          onAddShape={vi.fn()}
          onAddSound={vi.fn(async () => undefined)}
          onSubmitEdit={vi.fn(async () => undefined)}
          onOpenVoice={vi.fn()}
          onOpenSubtitles={vi.fn()}
          soundLibrary={{
            load: vi.fn(async () => new Blob(['wav'])),
            add: vi.fn(async () => undefined),
          }}
          {...overrides}
        />
      </I18nProvider>,
    ),
  };
}

describe('asset browser derived discovery helpers', () => {
  it('derives every entry directly from ASSET_REGISTRY with zero duplicates', () => {
    const all = queryAssetBrowser({});
    expect(all).toHaveLength(ASSET_REGISTRY.length);
    expect(all.map((entry) => entry.id)).toEqual(ASSET_REGISTRY.map((entry) => entry.id));

    expect(queryAssetBrowser({ filter: 'captions' })).toHaveLength(8);
    expect(queryAssetBrowser({ filter: 'titles' })).toHaveLength(4);
    expect(queryAssetBrowser({ filter: 'shapes' })).toHaveLength(4);
    expect(queryAssetBrowser({ filter: 'transitions' })).toHaveLength(7);
    expect(queryAssetBrowser({ filter: 'sounds' })).toHaveLength(20);
    expect(queryAssetBrowser({ filter: 'voices' })).toHaveLength(
      BUILTIN_KHMER_VOICE_PRESETS.length,
    );
  });

  it('filters by multi-term keyword, Khmer support, and localized label text', () => {
    expect(queryAssetBrowser({ query: 'cream pill' }).map((e) => e.id)).toEqual([
      'captions:cream_pill',
    ]);
    expect(
      queryAssetBrowser({
        query: 'កាតក្រែម',
        textOf: (e) => (e.id === 'captions:cream_pill' ? 'កាតក្រែម' : e.label),
      }).map((e) => e.id),
    ).toEqual(['captions:cream_pill']);
    expect(queryAssetBrowser({ khmerOnly: true, filter: 'titles' }).map((e) => e.id)).toEqual([
      'titles:free_text',
    ]);
    expect(queryAssetBrowser({ khmerOnly: true, filter: 'shapes' })).toEqual([]);
  });

  it('keeps default title inputs safe for both English and Khmer UI locales', () => {
    expect(defaultTitleInput('editorial_title', 'km').text).toBe('Title');
    expect(defaultTitleInput('lower_third', 'km').text).toBe('Name');
    expect(defaultTitleInput('callout', 'km').text).toBe('Note');
    expect(defaultTitleInput('free_text', 'km').text).toBe('ចំណងជើង');
  });

  it('checks caption contrast and lock state honestly before applying a preset', () => {
    const lowContrastProject = projectWithCaptions('outline', '171916');
    const refused = planCaptionPresetApply(lowContrastProject, 'noir_strip');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toContain('low contrast');

    const entry = ASSET_REGISTRY.find((e) => e.id === 'captions:noir_strip')!;
    expect(
      describeAssetApply(entry, {
        project: lowContrastProject,
        timelineSelection: [],
        playheadFrame: 0,
        locale: 'en',
        canEdit: true,
        hasSoundLibrary: true,
        hasOpenVoice: true,
      }),
    ).toMatchObject({
      kind: 'caption',
      ready: false,
      reasonKey: 'assetBrowser.reason.lowContrast',
    });

    expect(
      describeAssetApply(entry, {
        project: projectWithCaptions('outline', 'FFFFFF', true),
        timelineSelection: [],
        playheadFrame: 0,
        locale: 'en',
        canEdit: true,
        hasSoundLibrary: true,
        hasOpenVoice: true,
      }),
    ).toMatchObject({
      kind: 'caption',
      ready: false,
      reasonKey: 'assetBrowser.reason.trackLocked',
    });
  });
});

describe('AssetBrowser UI, previews, keyboard navigation, and apply paths', () => {
  it('renders accurate thumbnails for captions, titles, shapes, transitions, sounds, and voices', () => {
    const { container } = renderBrowser();
    expect(screen.getAllByRole('option')).toHaveLength(ASSET_REGISTRY.length);
    expect(
      container.querySelectorAll('.kator-asset-thumb__caption-pill[data-preset]'),
    ).toHaveLength(8);
    expect(
      container.querySelectorAll('.kator-asset-thumb--titles .kator-asset-thumb__svg rect').length,
    ).toBeGreaterThanOrEqual(3);
    expect(
      container.querySelectorAll('.kator-asset-thumb--shapes .kator-asset-thumb__svg path').length,
    ).toBeGreaterThanOrEqual(4);
    expect(container.querySelectorAll('.kator-asset-thumb__transition')).toHaveLength(7);
    expect(container.querySelectorAll('.kator-asset-thumb__sound-icon')).toHaveLength(20);
    expect(container.querySelectorAll('.kator-asset-thumb__voice-glyph')).toHaveLength(
      BUILTIN_KHMER_VOICE_PRESETS.length,
    );
    expect(screen.getByText('Warm Narrator')).toBeTruthy();
    expect(screen.getByText('Young Female Lead')).toBeTruthy();
    expect(screen.queryByText(/Warm Narrator \(/)).toBeNull();
    expect(container.querySelectorAll('.kator-asset-thumb__sound-group')).toHaveLength(20);
  });

  it('filters by category via the accessible Select menu, supports Khmer labels, and reduces repetitive tile metadata', () => {
    renderBrowser({}, 'km');
    expect(screen.getByRole('combobox', { name: 'តម្រងធនធានស្រាប់' }).textContent).toContain(
      'ទាំងអស់ (49)',
    );

    // Captions appear without redundant "ខ្មែរ" badge on every card; accessible labels keep it.
    expect(document.querySelectorAll('.kator-asset-card__khmer')).toHaveLength(0);

    fireEvent.click(screen.getByRole('combobox', { name: 'តម្រងធនធានស្រាប់' }));
    const menu = () => document.querySelector<HTMLElement>('[data-slot="select-content"]')!;
    expect(within(menu()).getByRole('option', { hidden: true, name: 'អន្តរកាល (7)' })).toBeTruthy();
    fireEvent.click(within(menu()).getByRole('option', { hidden: true, name: 'ចំណងជើងរង (8)' }));
    expect(screen.getAllByRole('option')).toHaveLength(8);
    expect(screen.getByRole('option', { name: /កាតក្រែម.*គាំទ្រភាសាខ្មែរ/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('combobox', { name: 'តម្រងធនធានស្រាប់' }));
    fireEvent.click(within(menu()).getByRole('option', { hidden: true, name: 'ទាំងអស់ (49)' }));
    fireEvent.click(screen.getByRole('button', { name: 'ខ្មែរ' }));
    const expectedKhmerCount = ASSET_REGISTRY.filter((e) => e.khmerSupport).length;
    expect(screen.getAllByRole('option')).toHaveLength(expectedKhmerCount);
    expect(screen.getByRole('combobox', { name: 'តម្រងធនធានស្រាប់' }).textContent).toContain(
      `ទាំងអស់ (${String(expectedKhmerCount)})`,
    );
  });

  it('shows category-specific empty results with Clear search and Search all actions', () => {
    const onClearSearch = vi.fn();
    renderBrowser({ query: 'zzz-no-match', viewMode: 'list', onClearSearch });
    expect(screen.getByText('No matching assets')).toBeTruthy();
    expect(screen.getByText(/No built-in assets match/)).toBeTruthy();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(onClearSearch).toHaveBeenCalledTimes(1);

    cleanup();
    renderBrowser({ allowedCategories: ['sounds'], query: 'pop', viewMode: 'list' });
    expect(document.querySelector('.kator-asset-browser__items--list')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Pop' })).toBeTruthy();
  });

  it('navigates cards with arrow keys, opens preview, and closes preview on Escape', () => {
    renderBrowser({ allowedCategories: ['shapes'] });
    const options = screen.getAllByRole('option');
    options[0]!.focus();
    fireEvent.keyDown(options[0]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(options[1]);
    fireEvent.keyDown(options[1]!, { key: 'End' });
    expect(document.activeElement).toBe(options[3]);
    fireEvent.keyDown(options[3]!, { key: 'Home' });
    expect(document.activeElement).toBe(options[0]);

    fireEvent.click(options[0]!);
    expect(screen.getByRole('region', { name: /Preview/ })).toBeTruthy();
    fireEvent.keyDown(options[0]!, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: /Preview/ })).toBeNull();
    expect(document.activeElement).toBe(options[0]);
  });

  it('persists asset favorites and shares sound favorites with SoundLibrary', () => {
    renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: 'Add Box (Shapes) to favorites' }));
    expect([...loadFavoriteMediaIds(ASSET_REGISTRY_FAVORITES_ID)]).toEqual(['shapes:rectangle']);

    fireEvent.click(screen.getByRole('button', { name: 'Add Pop to favorites' }));
    expect([...loadFavoriteMediaIds(SOUND_FAVORITES_ID)]).toEqual(['pop']);
  });

  it('applies caption presets, titles, shapes, transitions, and voice handoff through real handlers', async () => {
    const onApplyCaptionPreset = vi.fn();
    const onAddTitle = vi.fn();
    const onAddShape = vi.fn();
    const onOpenVoice = vi.fn();
    const onSubmitEdit = vi.fn(async () => undefined);

    const { rerender, film } = renderBrowser({
      project: projectWithCaptions('outline'),
      onApplyCaptionPreset,
      onAddTitle,
      onAddShape,
      onOpenVoice,
      onSubmitEdit,
    });

    fireEvent.click(screen.getByRole('option', { name: /Cream pill/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply style' }));
    expect(onApplyCaptionPreset).toHaveBeenCalledWith('cream_pill');

    fireEvent.click(screen.getByRole('option', { name: /Free text/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add title' }));
    expect(onAddTitle).toHaveBeenCalledWith('free_text');

    fireEvent.click(screen.getByRole('option', { name: 'Arrow' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add shape' }));
    expect(onAddShape).toHaveBeenCalledWith('arrow');

    fireEvent.click(screen.getByRole('option', { name: /Warm Narrator/ }));
    expect(screen.getByText(/Opens Speak with this voice/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use in Speak' }));
    expect(onOpenVoice).toHaveBeenCalledExactlyOnceWith('km-narrator-warm');

    // Transition disabled without a selected cut, enabled when a valid cut is selected.
    fireEvent.click(screen.getByRole('option', { name: 'Dissolve' }));
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Apply transition' }).disabled,
    ).toBe(true);

    rerender(
      <I18nProvider locale="en">
        <AssetBrowser
          project={film.view}
          allowedCategories={['transitions']}
          query=""
          viewMode="grid"
          favoritesOnly={false}
          timelineSelection={['p2']}
          playheadFrame={0}
          canEdit
          onSubmitEdit={onSubmitEdit}
        />
      </I18nProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply transition' }));
    });
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
  });

  it('plays and stops sound previews cleanly through soundLibrary.load', async () => {
    const play = vi.fn(() => Promise.resolve());
    const pause = vi.fn();
    vi.stubGlobal(
      'Audio',
      class {
        onended: (() => void) | null = null;
        play = play;
        pause = pause;
      },
    );
    URL.createObjectURL = vi.fn(() => 'blob:preview');
    URL.revokeObjectURL = vi.fn();
    const load = vi.fn(async () => new Blob(['wav']));

    renderBrowser({ allowedCategories: ['sounds'], soundLibrary: { load, add: vi.fn() } });
    fireEvent.click(screen.getByRole('option', { name: 'Pop' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Play Pop' }));
    });
    expect(load).toHaveBeenCalledWith('pop');
    expect(play).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Stop Pop' }));
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('exposes named ui-sdk controls and gates persistent apply behind data-agent-confirm', async () => {
    const onAddShape = vi.fn();
    renderBrowser({ allowedCategories: ['shapes'], onAddShape });
    fireEvent.click(screen.getByRole('option', { name: 'Box' }));

    const components = agent
      .snapshot()
      .filter((entry) => !entry.offPage && entry.component !== 'more');
    for (const entry of components) {
      expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy();
    }
    const labels = components.map((entry) => entry.label);
    for (const label of ['Close preview', 'Add shape']) {
      expect(labels, `${label} is missing from snapshot`).toContain(label);
    }

    // Verify category Select menu is exposed with every registry category for agents too.
    cleanup();
    renderBrowser();
    const allLabels = agent
      .snapshot()
      .filter((entry) => !entry.offPage && entry.component !== 'more')
      .map((entry) => entry.label);
    expect(allLabels).toContain('Built-in asset filters');
    cleanup();
    renderBrowser({ allowedCategories: ['shapes'], onAddShape });
    fireEvent.click(screen.getByRole('option', { name: 'Box' }));

    const addStep = { steps: [{ ref: 'Add shape', action: 'press' as const }] };
    const refused = await agent.act(addStep);
    expect(refused.ok).toBe(false);
    expect(onAddShape).not.toHaveBeenCalled();

    approveConfirms = true;
    const accepted = await agent.act(addStep);
    expect(accepted.ok, accepted.error?.message).toBe(true);
    expect(onAddShape).toHaveBeenCalledWith('rectangle');

    const preview = screen.getByRole('region', { name: 'Preview Box' });
    expect(within(preview).queryByText('Latin only')).toBeNull();
    expect(within(preview).getByText('Shapes')).toBeTruthy();
  });
});
