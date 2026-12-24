// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, KM_MESSAGES, LOCALE_STORAGE_KEY } from '../i18n/index.js';
import { AgentPanel } from './AgentPanel.js';
import { AudioLevelMeter } from './AudioLevelMeter.js';
import { CaptionsPanel } from './CaptionsPanel.js';
import { ProxyPreparationPanel } from './proxy-preparation.js';
import { TranscriptPanel, type TranscriptApi } from './TranscriptPanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const PROJECT: WorkspaceProjectView = {
  projectId: 'p1',
  projectName: 'Khmer Project',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'episode-01.mp4',
      kind: 'video',
      durationSeconds: 30,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: [
    { id: 'v1', label: 'V1', kind: 'video', locked: false, hidden: false, muted: false },
    { id: 't1', label: 'Subtitles', kind: 'captions', locked: false, hidden: false, muted: false },
  ],
  clips: [],
};

const TRANSCRIPT_API: TranscriptApi = {
  listFolder: async () => ({ path: '/', parent: null, roots: [], entries: [] }) as never,
  sources: async () => [],
  list: async () => [],
  get: async () => {
    throw new Error('unused');
  },
  acquire: async () => {
    throw new Error('unused');
  },
  getReview: async () => {
    throw new Error('unused');
  },
  saveReview: async () => {
    throw new Error('unused');
  },
  ocrSample: async () => {
    throw new Error('unused');
  },
};

describe('Remaining editor components localized in Khmer (km)', () => {
  beforeEach(() => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'km');
    document.documentElement.lang = 'km';
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    document.documentElement.lang = 'en';
  });

  it('renders AgentPanel and AudioLevelMeter in Khmer', () => {
    render(
      <I18nProvider locale="km" preference="km" setPreference={vi.fn()}>
        <AgentPanel />
        <AudioLevelMeter videoElement={null} isPlaying={false} muted={false} />
      </I18nProvider>,
    );

    expect(
      screen.getByRole('complementary', { name: KM_MESSAGES['agentPanel.aria'] }),
    ).toBeTruthy();
    expect(screen.getByText(KM_MESSAGES['agentPanel.emptyTitle'])).toBeTruthy();
    expect(screen.getByRole('complementary', { name: KM_MESSAGES['meter.aria'] })).toBeTruthy();
  });

  it('renders ProxyPreparationPanel phases and stop button in Khmer', () => {
    render(
      <I18nProvider locale="km" preference="km" setPreference={vi.fn()}>
        <ProxyPreparationPanel
          status={{
            state: 'generating',
            assetId: 'm1',
            progress: 0.4,
            cacheProfile: 'standard',
          }}
          label="episode-01.mp4"
          onCancel={vi.fn()}
          onRetry={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole('button', { name: KM_MESSAGES['proxy.stop'] })).toBeTruthy();
    expect(screen.getByText(/កំពុងបង្កើតការមើលជាមុន/)).toBeTruthy();
  });

  it('renders CaptionsPanel and TranscriptPanel sections and controls in Khmer', async () => {
    render(
      <I18nProvider locale="km" preference="km" setPreference={vi.fn()}>
        <CaptionsPanel
          project={PROJECT}
          playheadSeconds={0}
          mediaEndSeconds={30}
          selectedClipIds={[]}
          disabled={false}
          onSeekSeconds={vi.fn()}
          onSelectClip={vi.fn()}
          onPlayLine={vi.fn()}
          onDraft={vi.fn()}
          onSubmitEdit={vi.fn(async () => {})}
        />
        <TranscriptPanel
          project={PROJECT}
          api={TRANSCRIPT_API}
          disabled={false}
          onSubmitEdit={vi.fn(async () => {})}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole('button', { name: KM_MESSAGES['captions.addAtPlayhead'] }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: KM_MESSAGES['captions.importBtn'] })).toBeTruthy();
    expect(screen.getByRole('button', { name: KM_MESSAGES['captions.saveBtn'] })).toBeTruthy();
    expect(await screen.findByText(KM_MESSAGES['transcript.ocr.areaLabel'])).toBeTruthy();
    expect(await screen.findByText(KM_MESSAGES['transcript.emptyTitle'])).toBeTruthy();
  });
});
