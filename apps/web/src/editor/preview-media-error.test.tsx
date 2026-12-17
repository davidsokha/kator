// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PreviewMonitor, type PreviewMonitorProps } from './PreviewMonitor.js';
import type { WorkspaceProjectView } from './workspace-store.js';

beforeAll(() => {
  // jsdom has no media playback.
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: () => Promise.resolve(),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => cleanup());

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj',
  projectName: 'Preview errors',
  revision: 'rev-0001',
  fpsNumerator: 24,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'clip-a.mp4',
      kind: 'video',
      durationSeconds: 8,
      timebaseNumerator: 24,
      timebaseDenominator: 1,
      status: 'ready',
      previewUrl: 'http://127.0.0.1:4173/api/projects/proj/media/m1?grant=old',
    },
  ],
  tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'clip-a',
      startTime: createRationalTime('0', 24, 1),
      durationTime: createRationalTime('192', 24, 1),
      locked: false,
      missing: false,
    },
  ],
};

function renderPreview(overrides: Partial<PreviewMonitorProps> = {}) {
  const props: PreviewMonitorProps = {
    project: PROJECT,
    playhead: createRationalTime('0', 24, 1),
    projectDuration: createRationalTime('192', 24, 1),
    isPlaying: false,
    zoom: 'fit',
    onTogglePlay: vi.fn(),
    onStepFrames: vi.fn(),
    onSeekTime: vi.fn(),
    onJumpStart: vi.fn(),
    onJumpEnd: vi.fn(),
    onZoomChange: vi.fn(),
    onPlaybackStop: vi.fn(),
    ...overrides,
  };
  const view = render(<PreviewMonitor {...props} />);
  return { props, view };
}

describe('preview media errors', () => {
  it('clears selection from empty preview space and switches the panel trigger icon', () => {
    const onClearSelection = vi.fn();
    const onToggleInspector = vi.fn();
    const { props, view } = renderPreview({
      inspectorOpen: true,
      onClearSelection,
      onToggleInspector,
    });
    const toggle = screen.getByRole('button', { name: 'Toggle inspector panel' });
    expect(
      toggle.querySelector('.kator-panel-toggle-icon')?.getAttribute('data-crossed'),
    ).toBeNull();

    fireEvent.click(view.container.querySelector('.kator-preview-viewport')!);
    expect(onClearSelection).toHaveBeenCalledTimes(1);

    fireEvent.click(toggle);
    expect(onToggleInspector).toHaveBeenCalledTimes(1);
    expect(onClearSelection).toHaveBeenCalledTimes(1);

    view.rerender(<PreviewMonitor {...props} inspectorOpen={false} />);
    expect(toggle.querySelector('.kator-panel-toggle-icon')?.getAttribute('data-crossed')).toBe(
      'true',
    );
  });

  it('shows the video frame at the playhead, never the media thumbnail as a poster', () => {
    const project: WorkspaceProjectView = {
      ...PROJECT,
      media: PROJECT.media.map((item) => ({
        ...item,
        thumbnailUrl: 'http://127.0.0.1:4173/api/projects/proj/media/m1/thumbnail?grant=old',
      })),
    };
    const { view } = renderPreview({ project });
    const video = view.container.querySelector('video.kator-preview-video');
    expect(video).not.toBeNull();
    expect(video?.getAttribute('poster')).toBeNull();
  });

  it('says a slow first preview is being prepared, and stops once a frame arrives', () => {
    vi.useFakeTimers();
    try {
      const { view } = renderPreview();
      const video = view.container.querySelector('video.kator-preview-video')!;
      expect(screen.queryByText('Preparing preview…')).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByText('Preparing preview…')).not.toBeNull();
      fireEvent.loadedData(video);
      expect(screen.queryByText('Preparing preview…')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('plays a Matroska file only through its proxy and never falls back to the file itself', () => {
    const grant = 'http://127.0.0.1:4173/api/projects/proj/media/m1?grant=old';
    const proxy = 'http://127.0.0.1:4173/api/projects/proj/media/m1/proxy?grant=old&audio=2';
    const project: WorkspaceProjectView = {
      ...PROJECT,
      media: PROJECT.media.map((item) => ({
        ...item,
        name: 'episode.mkv',
        container: 'matroska' as const,
        audioStreamIndex: 2,
        previewUrl: proxy,
      })),
    };
    const { view } = renderPreview({ project });
    const video = view.container.querySelector('video.kator-preview-video')!;
    expect(video.getAttribute('src')).toBe(proxy);
    // A failed proxy is reported; the original address is never tried, even after retries.
    fireEvent.error(video);
    fireEvent.error(video);
    const sources = [...view.container.querySelectorAll('video')].map((el) =>
      el.getAttribute('src'),
    );
    expect(sources).not.toContain(grant);
    expect(sources.every((src) => src === null || src === proxy)).toBe(true);
    expect(screen.getByText('Media unavailable')).not.toBeNull();
    expect(screen.getByText(/could not prepare a preview of this file/i)).not.toBeNull();
    expect(screen.getByText(/choose one in the inspector/i)).not.toBeNull();
  });

  it('preloads only the next available video without playing it', () => {
    const project: WorkspaceProjectView = {
      ...PROJECT,
      media: [
        ...PROJECT.media,
        { ...PROJECT.media[0]!, id: 'm2', previewUrl: '/next.mp4' },
        { ...PROJECT.media[0]!, id: 'm3', previewUrl: '/later.mp4' },
      ],
      clips: [
        ...PROJECT.clips,
        {
          ...PROJECT.clips[0]!,
          id: 'c2',
          mediaId: 'm2',
          startTime: createRationalTime('192', 24, 1),
        },
        {
          ...PROJECT.clips[0]!,
          id: 'c3',
          mediaId: 'm3',
          startTime: createRationalTime('384', 24, 1),
        },
      ],
    };
    const { view, props } = renderPreview({ project, lowSpecProfile: false });
    const preload = view.container.querySelector<HTMLVideoElement>('[data-preview-preload]');
    expect(preload?.getAttribute('src')).toBe('/next.mp4');
    expect(preload?.preload).toBe('auto');
    expect(preload?.muted).toBe(true);
    expect(preload?.autoplay).toBe(false);
    expect(view.container.querySelectorAll('[data-preview-preload]')).toHaveLength(1);
    fireEvent.error(preload!);
    expect(props.onPlaybackStop).not.toHaveBeenCalled();
    expect(screen.queryByText('Media unavailable')).toBeNull();
  });

  it('disables speculative next-video preload and uses metadata preload by default on low profile', () => {
    const project: WorkspaceProjectView = {
      ...PROJECT,
      media: [...PROJECT.media, { ...PROJECT.media[0]!, id: 'm2', previewUrl: '/next.mp4' }],
      clips: [
        ...PROJECT.clips,
        {
          ...PROJECT.clips[0]!,
          id: 'c2',
          mediaId: 'm2',
          startTime: createRationalTime('192', 24, 1),
        },
      ],
    };
    const { view } = renderPreview({ project });
    expect(view.container.querySelectorAll('[data-preview-preload]')).toHaveLength(0);
    const activeVideo = view.container.querySelector<HTMLVideoElement>('video');
    expect(activeVideo?.getAttribute('preload')).toBe('metadata');
  });

  it('falls back to original media on proxy error, then reports unavailable if original also fails', () => {
    const { props, view } = renderPreview({ isPlaying: true });
    const proxyVideo = view.container.querySelector('video');
    expect(proxyVideo?.getAttribute('src')).toContain('/proxy?grant=old');
    expect(screen.queryByText('Media unavailable')).toBeNull();

    // First error on /proxy falls back cleanly to original media without stopping playback.
    fireEvent.error(proxyVideo!);
    expect(screen.queryByText('Media unavailable')).toBeNull();
    const originalVideo = view.container.querySelector('video');
    expect(originalVideo?.getAttribute('src')).toBe(PROJECT.media[0]!.previewUrl);
    expect(props.onPlaybackStop).not.toHaveBeenCalled();

    // Second error on original media reports unavailable and stops playback.
    fireEvent.error(originalVideo!);
    expect(screen.getByText('Media unavailable')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('could not load');
    expect(view.container.querySelector('video')).toBeNull();
    expect(props.onPlaybackStop).toHaveBeenCalled();
  });

  it('plays the original when the server cannot build a proxy, but waits while it builds', async () => {
    const failing = {
      state: 'failed',
      progress: null,
      error: 'PROXY_PTS_DRIFT',
      cacheProfile: 'standard',
    } as const;
    const building = { state: 'generating', progress: 0.3, cacheProfile: 'standard' } as const;
    // While the proxy builds there is no video element and no request for the original.
    const pending = renderPreview({
      proxyPreparation: {
        prepare: () => Promise.resolve(building),
        status: () => Promise.resolve(building),
        cancel: () => Promise.resolve(building),
      },
    });
    await act(async () => undefined);
    expect(pending.view.container.querySelector('video')).toBeNull();
    expect(screen.getByRole('progressbar')).toBeTruthy();
    cleanup();
    // A proxy that cannot be built (for example variable frame rate) falls back to the original.
    const { view } = renderPreview({
      proxyPreparation: {
        prepare: () => Promise.resolve(failing),
        status: () => Promise.resolve(failing),
        cancel: () => Promise.resolve(failing),
      },
    });
    await act(async () => undefined);
    await act(async () => undefined);
    expect(view.container.querySelector('video')?.getAttribute('src')).toBe(
      PROJECT.media[0]!.previewUrl,
    );
    expect(screen.queryByText('Try again')).toBeNull();
  });

  it('tries again when the media URL changes, for example after a fresh grant', () => {
    const { props, view } = renderPreview();
    // Fail proxy then original
    fireEvent.error(view.container.querySelector('video')!);
    fireEvent.error(view.container.querySelector('video')!);
    expect(screen.getByText('Media unavailable')).toBeTruthy();

    const refreshed: WorkspaceProjectView = {
      ...PROJECT,
      media: [{ ...PROJECT.media[0]!, previewUrl: PROJECT.media[0]!.previewUrl + '-new' }],
    };
    view.rerender(<PreviewMonitor {...props} project={refreshed} />);

    expect(screen.queryByText('Media unavailable')).toBeNull();
    expect(view.container.querySelector('video')?.getAttribute('src')).toContain('grant=old-new');
  });
});
