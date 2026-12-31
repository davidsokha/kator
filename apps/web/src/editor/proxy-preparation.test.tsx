// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProxyPreparationStatus } from '../agent-client.js';
import { PreviewMonitor, type PreviewMonitorProps } from './PreviewMonitor.js';
import {
  parseProxyUrl,
  proxyFailureText,
  proxyPhaseText,
  type ProxyPreparationApi,
  useProxyPreparation,
} from './proxy-preparation.js';
import type { WorkspaceProjectView } from './workspace-store.js';

beforeAll(() => {
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: () => Promise.resolve(),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const PROXY = 'http://127.0.0.1:4173/api/projects/proj/media/m1/proxy?grant=g&audio=2';
const PROJECT: WorkspaceProjectView = {
  projectId: 'proj',
  projectName: 'Long source',
  revision: 'rev-0001',
  fpsNumerator: 24,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'episode.mkv',
      kind: 'video',
      container: 'matroska',
      audioStreamIndex: 2,
      durationSeconds: 3906,
      timebaseNumerator: 24,
      timebaseDenominator: 1,
      status: 'ready',
      previewUrl: PROXY,
    },
  ],
  tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'episode',
      startTime: createRationalTime('0', 24, 1),
      durationTime: createRationalTime('192', 24, 1),
      locked: false,
      missing: false,
    },
  ],
};

const status = (
  state: ProxyPreparationStatus['state'],
  extra: Partial<ProxyPreparationStatus> = {},
): ProxyPreparationStatus => ({
  state,
  progress: null,
  cacheProfile: 'standard',
  ...extra,
});

function propsWith(
  api: ProxyPreparationApi,
  overrides: Partial<PreviewMonitorProps> = {},
): PreviewMonitorProps {
  return {
    proxyPreparation: api,
    project: PROJECT,
    playhead: createRationalTime('0', 24, 1),
    projectDuration: createRationalTime('480', 24, 1),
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
}

function renderWith(api: ProxyPreparationApi) {
  const props: PreviewMonitorProps = {
    proxyPreparation: api,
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
  };
  return render(<PreviewMonitor {...props} />);
}

/** Lets pending promises and one polling timer settle. */
async function tick(ms = 1000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('proxy URLs', () => {
  it('names the asset and the audio choice, and ignores every other address', () => {
    expect(parseProxyUrl(PROXY)).toEqual({ key: 'm1|2', assetId: 'm1', audio: '2' });
    expect(parseProxyUrl(PROXY.replace('&audio=2', ''))).toEqual({
      key: 'm1|unset',
      assetId: 'm1',
      audio: 'unset',
    });
    expect(parseProxyUrl('http://127.0.0.1:4173/api/projects/proj/media/m1?grant=g')).toBeNull();
    expect(parseProxyUrl(undefined)).toBeNull();
  });

  it('explains each failure in words that name a next step and no paths', () => {
    expect(
      proxyFailureText(status('failed', { error: 'PROXY_ESTIMATE_EXCEEDS_CAPACITY' })),
    ).toContain('Choose 2 GB in Settings');
    expect(
      proxyFailureText(
        status('failed', {
          error: 'DERIVED_ARTIFACT_TOO_LARGE',
          cacheProfile: 'standard',
          cacheFallbackReason: 'RAM_BACKED_LOCATION',
        }),
      ),
    ).toContain('in memory');
    expect(
      proxyFailureText(
        status('failed', { error: 'DERIVED_ARTIFACT_TOO_LARGE', cacheProfile: 'extended' }),
      ),
    ).toContain('Free some space');
    expect(proxyFailureText(status('failed', { error: 'AUDIO_CHOICE_REQUIRED' }))).toContain(
      'Choose one in the inspector',
    );
    expect(proxyFailureText(status('failed', { error: 'PROXY_UNAVAILABLE' }))).toContain(
      'could not prepare',
    );
  });
});

describe('changing preview storage', () => {
  it('offers the setting for a too long video and asks again once it changed', async () => {
    vi.useFakeTimers();
    const api = (first: ProxyPreparationStatus): ProxyPreparationApi => ({
      prepare: vi.fn().mockResolvedValue(first),
      status: vi.fn().mockResolvedValue(first),
      cancel: vi.fn(),
    });
    const small = api(status('failed', { error: 'PROXY_ESTIMATE_EXCEEDS_CAPACITY' }));
    const large = api(status('generating', { progress: 0.4, cacheProfile: 'extended' }));
    const onOpenPreviewStorage = vi.fn();
    const view = render(<PreviewMonitor {...propsWith(small, { onOpenPreviewStorage })} />);
    await tick();
    fireEvent.click(screen.getByRole('button', { name: 'Change preview storage' }));
    expect(onOpenPreviewStorage).toHaveBeenCalledOnce();
    expect(small.prepare).toHaveBeenCalledOnce();

    view.rerender(<PreviewMonitor {...propsWith(large, { onOpenPreviewStorage })} />);
    await tick();
    expect(large.prepare).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Change preview storage' })).toBeNull();
    expect(screen.getByRole('progressbar')).toBeTruthy();
  });
});

describe('what a queued preview waits behind', () => {
  it('names the job holding the slot, and stays general when the server does not say', () => {
    expect(proxyPhaseText(status('queued', { waitingFor: 'contact-sheet' }))).toBe(
      'Waiting for scrubbing thumbnails to finish',
    );
    expect(proxyPhaseText(status('queued', { waitingFor: 'waveform' }))).toBe(
      'Waiting for an audio waveform to finish',
    );
    expect(proxyPhaseText(status('queued', { waitingFor: 'preview' }))).toBe(
      'Waiting for another preview to finish',
    );
    expect(proxyPhaseText(status('queued'))).toBe('Waiting for other media work to finish');
    // An unknown kind is never shown raw.
    expect(proxyPhaseText(status('queued', { waitingFor: 'something-new' }))).toBe(
      'Waiting for other media work to finish',
    );
    // Only a queued preview reports what it waits behind.
    expect(proxyPhaseText(status('generating', { waitingFor: 'waveform' }))).toBe(
      'Making the preview',
    );
  });
});

describe('preview first, scrubbing thumbnails after', () => {
  it('asks for the contact sheet only once the preview proxy is ready', async () => {
    vi.useFakeTimers();
    const requested: string[] = [];
    const fetchStub = vi.fn((input: RequestInfo | URL) => {
      requested.push(String(input));
      return Promise.resolve(new Response('{}', { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchStub);
    try {
      let current = status('queued', { waitingFor: 'waveform' });
      const api: ProxyPreparationApi = {
        prepare: vi.fn(() => Promise.resolve(current)),
        status: vi.fn(() => Promise.resolve(current)),
        cancel: vi.fn(),
      };
      renderWith(api);
      await tick(0);
      await tick();
      expect(api.prepare).toHaveBeenCalledWith('m1');
      expect(requested.filter((url) => url.includes('/contact-sheet'))).toEqual([]);
      current = status('generating', { progress: 0.5 });
      await tick();
      expect(requested.filter((url) => url.includes('/contact-sheet'))).toEqual([]);
      current = status('ready');
      await tick();
      await tick(0);
      expect(requested.filter((url) => url.includes('/contact-sheet')).length).toBe(1);
      // The clip plays from its proxy, so the sheet is the one read from that proxy.
      expect(requested.find((url) => url.includes('/contact-sheet'))).toContain('source=proxy');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('preview while a proxy is prepared', () => {
  it('stays blank for a quick first answer, and says it is waiting only when the answer is late', async () => {
    vi.useFakeTimers();
    let answer: ((value: ProxyPreparationStatus) => void) | undefined;
    const api: ProxyPreparationApi = {
      prepare: vi.fn(
        () =>
          new Promise<ProxyPreparationStatus>((resolve) => {
            answer = resolve;
          }),
      ),
      status: vi.fn(() => Promise.resolve(status('ready'))),
      cancel: vi.fn(),
    };
    const view = renderWith(api);
    await tick(0);
    // A ready proxy answers in milliseconds: no waiting panel flashes over the picture meanwhile.
    expect(screen.queryByText(/Starting the preview/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    await tick(400);
    expect(screen.getByText(/Starting the preview/)).not.toBeNull();
    answer?.(status('ready'));
    await tick(0);
    expect(view.container.querySelector('video.kator-preview-video')).not.toBeNull();
  });

  it('shows real progress, mounts no video until ready, then plays the proxy', async () => {
    vi.useFakeTimers();
    const states = [
      status('queued', { waitingFor: 'contact-sheet' }),
      status('preparing'),
      status('generating', { progress: 0.42 }),
      status('verifying'),
      status('ready'),
    ];
    let polled = 0;
    const api: ProxyPreparationApi = {
      prepare: vi.fn(() => Promise.resolve(states[0]!)),
      status: vi.fn(() => Promise.resolve(states[Math.min(++polled, states.length - 1)]!)),
      cancel: vi.fn(),
    };
    const view = renderWith(api);
    await tick(0);
    expect(api.prepare).toHaveBeenCalledWith('m1');
    // The queued line names the job actually holding the slot, not a guess.
    expect(screen.getByText(/Waiting for scrubbing thumbnails to finish/)).not.toBeNull();
    expect(view.container.querySelector('video')).toBeNull();
    // Asked again soon at first, as a short clip is ready in a moment, then less and less often.
    await tick(100);
    expect(screen.getByText(/Checking the original/)).not.toBeNull();
    await tick(200);
    expect(screen.getByText(/Making the preview/)).not.toBeNull();
    // The bar shows FFmpeg's own number, not a guess.
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42');
    expect(view.container.querySelector('video')).toBeNull();
    await tick(400);
    expect(view.container.querySelector('video')).toBeNull();
    await tick(800);
    const video = view.container.querySelector('video.kator-preview-video');
    expect(video).not.toBeNull();
    expect(video?.getAttribute('src')).toBe(PROXY);
    // One request to prepare; the rest only asked how it was going.
    expect(api.prepare).toHaveBeenCalledTimes(1);
  });

  it('stops a build on request and starts again on request', async () => {
    vi.useFakeTimers();
    let current = status('generating', { progress: 0.1 });
    const api: ProxyPreparationApi = {
      prepare: vi.fn(() => Promise.resolve(current)),
      status: vi.fn(() => Promise.resolve(current)),
      cancel: vi.fn(() => {
        current = status('cancelled');
        return Promise.resolve(current);
      }),
    };
    renderWith(api);
    await tick(0);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await tick(0);
    expect(api.cancel).toHaveBeenCalledWith('m1');
    expect(screen.getByText('Preview preparation was stopped.')).not.toBeNull();
    // A person's stop is not undone by the next poll.
    await tick(3000);
    expect(api.prepare).toHaveBeenCalledTimes(1);
    current = status('queued');
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    await tick(0);
    expect(api.prepare).toHaveBeenCalledTimes(2);
  });

  it('reports a failure and retries on request', async () => {
    vi.useFakeTimers();
    let current = status('failed', { error: 'DERIVED_ARTIFACT_TOO_LARGE' });
    const api: ProxyPreparationApi = {
      prepare: vi.fn(() => Promise.resolve(current)),
      status: vi.fn(() => Promise.resolve(current)),
      cancel: vi.fn(),
    };
    const view = renderWith(api);
    await tick(0);
    expect(screen.getByRole('alert').textContent).toContain('too long for 512 MB');
    expect(view.container.querySelector('video')).toBeNull();
    current = status('ready');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await tick(0);
    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector('video.kator-preview-video')?.getAttribute('src')).toBe(
      PROXY,
    );
  });

  it('says the audio track must be chosen when the server refuses to build without one', async () => {
    vi.useFakeTimers();
    const api: ProxyPreparationApi = {
      prepare: vi.fn(() =>
        Promise.reject(
          Object.assign(new Error('AUDIO_CHOICE_REQUIRED'), { code: 'AUDIO_CHOICE_REQUIRED' }),
        ),
      ),
      status: vi.fn(),
      cancel: vi.fn(),
    };
    const view = renderWith(api);
    await tick(0);
    expect(screen.getByRole('alert').textContent).toContain('Choose one in the inspector');
    expect(view.container.querySelector('video')).toBeNull();
  });

  it('shows a clip that comes back at once and asks again, so an evicted proxy is rebuilt', async () => {
    vi.useFakeTimers();
    let current = status('ready', { audio: '2' });
    const api: ProxyPreparationApi = {
      prepare: vi.fn(() => Promise.resolve(current)),
      status: vi.fn(() => Promise.resolve(current)),
      cancel: vi.fn(),
    };
    const view = render(<PreviewMonitor {...propsWith(api)} />);
    await tick(0);
    expect(view.container.querySelector('video.kator-preview-video')).not.toBeNull();
    // The playhead leaves the clip (a gap after it); meanwhile the cache evicts the proxy.
    view.rerender(
      <PreviewMonitor {...propsWith(api, { playhead: createRationalTime('300', 24, 1) })} />,
    );
    await tick(0);
    current = status('generating', { progress: 0.2, audio: '2' });
    view.rerender(<PreviewMonitor {...propsWith(api)} />);
    // The picture is not blanked while the server answers.
    expect(view.container.querySelector('video.kator-preview-video')).not.toBeNull();
    await tick(0);
    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector('video.kator-preview-video')).toBeNull();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('20');
  });

  it('prepares later previews one at a time, after the one on screen, and asks for each once', async () => {
    vi.useFakeTimers();
    const url = (id: string) => `/api/projects/p/media/${id}/proxy?audio=unset`;
    const states = new Map([
      ['now', 'generating'],
      ['b', 'generating'],
      ['c', 'ready'],
    ]);
    const answer = (id: string) =>
      Promise.resolve(status(states.get(id) as 'ready', { audio: 'unset' }));
    const api: ProxyPreparationApi = {
      prepare: vi.fn(answer),
      status: vi.fn(answer),
      cancel: vi.fn(),
    };
    const asked = () => vi.mocked(api.prepare).mock.calls.map(([id]) => id);
    const { result } = renderHook(() =>
      useProxyPreparation([url('now')], api, [url('now'), url('b'), url('c')]),
    );
    await tick();
    expect(asked()).toEqual(['now']);
    states.set('now', 'ready');
    await tick();
    await tick(0);
    expect(asked()).toEqual(['now', 'b']);
    states.set('b', 'failed');
    await tick();
    await tick();
    expect(asked()).toEqual(['now', 'b', 'c']);
    expect(result.current.isReady(url('c'))).toBe(true);
    // A failure is not shown until the clip is on screen and asks for itself.
    expect(result.current.statusOf(url('b'))).toBeUndefined();
  });

  it('asks again once when the video cannot load a proxy it had as ready', async () => {
    vi.useFakeTimers();
    let current = status('ready', { audio: '2' });
    const api: ProxyPreparationApi = {
      prepare: vi.fn(() => Promise.resolve(current)),
      status: vi.fn(() => Promise.resolve(current)),
      cancel: vi.fn(),
    };
    const view = render(<PreviewMonitor {...propsWith(api)} />);
    await tick(0);
    // Evicted while on screen: the request fails, and the monitor asks instead of failing.
    current = status('generating', { progress: 0.5, audio: '2' });
    fireEvent.error(view.container.querySelector('video.kator-preview-video')!);
    await tick(0);
    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector('video.kator-preview-video')).toBeNull();
    expect(screen.queryByText('Media unavailable')).toBeNull();
    current = status('ready', { audio: '2' });
    await tick();
    expect(view.container.querySelector('video.kator-preview-video')).not.toBeNull();
    // The rebuild proved the eviction, so a later eviction is handled the same way.
    fireEvent.error(view.container.querySelector('video.kator-preview-video')!);
    await tick(0);
    expect(api.prepare).toHaveBeenCalledTimes(3);
    // The server says ready again, yet the video still fails: a real failure, not a loop.
    fireEvent.error(view.container.querySelector('video.kator-preview-video')!);
    await tick(0);
    expect(api.prepare).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Media unavailable')).not.toBeNull();
  });

  it('never takes a status for another audio choice as this one', async () => {
    vi.useFakeTimers();
    // The server already has the new choice (stream 1); this URL still carries stream 2.
    const api: ProxyPreparationApi = {
      prepare: vi.fn(() => Promise.resolve(status('ready', { audio: '1' }))),
      status: vi.fn(() => Promise.resolve(status('ready', { audio: '1' }))),
      cancel: vi.fn(),
    };
    const view = render(<PreviewMonitor {...propsWith(api)} />);
    await tick(0);
    await tick();
    expect(view.container.querySelector('video.kator-preview-video')).toBeNull();
    // The project view catches up with the new choice: its URL is ready and plays.
    const chosen = PROXY.replace('audio=2', 'audio=1');
    const project: WorkspaceProjectView = {
      ...PROJECT,
      media: [{ ...PROJECT.media[0]!, audioStreamIndex: 1, previewUrl: chosen }],
    };
    view.rerender(<PreviewMonitor {...propsWith(api, { project })} />);
    await tick(0);
    expect(view.container.querySelector('video.kator-preview-video')?.getAttribute('src')).toBe(
      chosen,
    );
  });

  it('plays without waiting when there is no preparation API, as in fixtures', () => {
    const view = render(
      <PreviewMonitor
        project={PROJECT}
        playhead={createRationalTime('0', 24, 1)}
        projectDuration={createRationalTime('192', 24, 1)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={vi.fn()}
        onStepFrames={vi.fn()}
        onSeekTime={vi.fn()}
        onJumpStart={vi.fn()}
        onJumpEnd={vi.fn()}
        onZoomChange={vi.fn()}
        onPlaybackStop={vi.fn()}
      />,
    );
    expect(view.container.querySelector('video.kator-preview-video')?.getAttribute('src')).toBe(
      PROXY,
    );
  });
});

describe('project isolation for pending proxy panel and held frame', () => {
  const PROXY_A = 'http://127.0.0.1:4173/api/projects/proj-a/media/ma/proxy?grant=g&audio=1';
  const PROXY_B = 'http://127.0.0.1:4173/api/projects/proj-b/media/mb/proxy?grant=g&audio=1';
  const READY_B = 'http://127.0.0.1:4173/api/projects/proj-b/media/mb/file?grant=g';

  const projectA: WorkspaceProjectView = {
    ...PROJECT,
    projectId: 'proj-a',
    projectName: 'Project A',
    media: [{ ...PROJECT.media[0]!, id: 'ma', name: 'project-a.mkv', previewUrl: PROXY_A }],
    clips: [{ ...PROJECT.clips[0]!, id: 'ca', mediaId: 'ma', label: 'Project A Episode' }],
  };

  const projectBReady: WorkspaceProjectView = {
    ...PROJECT,
    projectId: 'proj-b',
    projectName: 'Project B',
    media: [
      {
        ...PROJECT.media[0]!,
        id: 'mb',
        name: 'project-b.mp4',
        container: undefined,
        audioStreamIndex: undefined,
        previewUrl: READY_B,
      },
    ],
    clips: [{ ...PROJECT.clips[0]!, id: 'cb', mediaId: 'mb', label: 'Project B Ready Clip' }],
  };

  const projectBPending: WorkspaceProjectView = {
    ...projectBReady,
    media: [{ ...PROJECT.media[0]!, id: 'mb', name: 'project-b.mkv', previewUrl: PROXY_B }],
    clips: [{ ...PROJECT.clips[0]!, id: 'cb', mediaId: 'mb', label: 'Project B Episode' }],
  };

  it('clears project A pending proxy panel immediately when switching to project B ready video (and on A -> B -> A)', async () => {
    vi.useFakeTimers();
    const frameCallbacks: VideoFrameRequestCallback[] = [];
    Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
      configurable: true,
      value: (cb: VideoFrameRequestCallback) => {
        frameCallbacks.push(cb);
        return frameCallbacks.length;
      },
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback', {
      configurable: true,
      value: () => undefined,
    });
    try {
      const api: ProxyPreparationApi = {
        prepare: vi.fn((assetId: string) =>
          Promise.resolve(
            assetId === 'ma'
              ? status('preparing', { progress: 0.42, audio: '1' })
              : status('ready', { audio: '1' }),
          ),
        ),
        status: vi.fn((assetId: string) =>
          Promise.resolve(
            assetId === 'ma'
              ? status('preparing', { progress: 0.42, audio: '1' })
              : status('ready', { audio: '1' }),
          ),
        ),
        cancel: vi.fn(),
      };

      const view = render(<PreviewMonitor {...propsWith(api, { project: projectA })} />);
      await tick(0);
      expect(view.container.querySelector('.kator-preview-proxy')?.textContent).toContain(
        'Project A Episode',
      );

      // Switch to Project B (ready MP4, before first video frame paints): A's panel must NOT stay up.
      view.rerender(<PreviewMonitor {...propsWith(api, { project: projectBReady })} />);
      expect(view.container.querySelector('.kator-preview-proxy')).toBeNull();
      expect(view.container.querySelector('video.kator-preview-video')?.getAttribute('src')).toBe(
        READY_B,
      );

      // Return to Project A when A's proxy is now ready: no stale panel flash before first frame.
      const readyA = 'http://127.0.0.1:4173/api/projects/proj-a/media/ma/file?grant=g';
      const projectAReady: WorkspaceProjectView = {
        ...projectA,
        media: [
          {
            ...PROJECT.media[0]!,
            id: 'ma',
            name: 'project-a.mp4',
            container: undefined,
            audioStreamIndex: undefined,
            previewUrl: readyA,
          },
        ],
      };
      view.rerender(<PreviewMonitor {...propsWith(api, { project: projectAReady })} />);
      expect(view.container.querySelector('.kator-preview-proxy')).toBeNull();
      expect(view.container.querySelector('video.kator-preview-video')?.getAttribute('src')).toBe(
        readyA,
      );
      view.unmount();
    } finally {
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
    }
  });

  it('shows project B pending panel (never project A panel) when switching directly between pending projects', async () => {
    vi.useFakeTimers();
    const api: ProxyPreparationApi = {
      prepare: vi.fn((assetId: string) =>
        assetId === 'ma'
          ? Promise.resolve(status('preparing', { progress: 0.25, audio: '1' }))
          : new Promise<ProxyPreparationStatus>(() => undefined),
      ),
      status: vi.fn(() => new Promise<ProxyPreparationStatus>(() => undefined)),
      cancel: vi.fn(),
    };

    const view = render(<PreviewMonitor {...propsWith(api, { project: projectA })} />);
    await tick(0);
    expect(view.container.querySelector('.kator-preview-proxy')?.textContent).toContain(
      'Project A Episode',
    );

    // Switch to Project B (also pending proxy, unanswered): must show Project B's panel, never Project A's.
    view.rerender(<PreviewMonitor {...propsWith(api, { project: projectBPending })} />);
    const panel = view.container.querySelector('.kator-preview-proxy');
    expect(panel?.textContent ?? '').not.toContain('Project A Episode');
    expect(panel?.getAttribute('data-proxy-state')).toBe('pending');
    expect(view.container.querySelector('canvas[data-held]')).toBeNull();

    // Once grace period passes, Project B's own label appears (still never Project A's).
    await tick(1000);
    const panelAfterGrace = view.container.querySelector('.kator-preview-proxy');
    expect(panelAfterGrace?.textContent).toContain('Project B Episode');
    expect(panelAfterGrace?.textContent).not.toContain('Project A Episode');
  });

  it('keeps the pending panel up within the same project until the first video frame arrives', async () => {
    vi.useFakeTimers();
    Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
      configurable: true,
      value: () => 1,
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback', {
      configurable: true,
      value: () => undefined,
    });
    try {
      let resolveStatus!: (value: ProxyPreparationStatus) => void;
      const api: ProxyPreparationApi = {
        prepare: vi.fn(() => Promise.resolve(status('preparing', { progress: 0.5, audio: '1' }))),
        status: vi.fn(
          () =>
            new Promise<ProxyPreparationStatus>((resolve) => {
              resolveStatus = resolve;
            }),
        ),
        cancel: vi.fn(),
      };

      const view = render(<PreviewMonitor {...propsWith(api, { project: projectA })} />);
      await tick(0);
      expect(view.container.querySelector('.kator-preview-proxy')?.textContent).toContain(
        'Project A Episode',
      );
      await tick(100);
      expect(resolveStatus).toBeTypeOf('function');

      // Same project transitions pending -> ready before first video frame paints: panel stays up.
      await act(async () => {
        resolveStatus(status('ready', { audio: '1' }));
        await Promise.resolve();
      });
      expect(view.container.querySelector('video.kator-preview-video')?.getAttribute('src')).toBe(
        PROXY_A,
      );
      expect(view.container.querySelector('.kator-preview-proxy')?.textContent).toContain(
        'Project A Episode',
      );
      view.unmount();
    } finally {
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
    }
  });

  it('ignores a queued video frame callback from project A after switching to project B with a reused video node/source', async () => {
    vi.useFakeTimers();
    const frameCallbacks: VideoFrameRequestCallback[] = [];
    const cancelled: number[] = [];
    Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
      configurable: true,
      value: (cb: VideoFrameRequestCallback) => {
        frameCallbacks.push(cb);
        return frameCallbacks.length;
      },
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback', {
      configurable: true,
      value: (id: number) => {
        cancelled.push(id);
      },
    });
    try {
      const SHARED_READY = 'http://127.0.0.1:4173/shared-ready.mp4';
      let resolveB!: (value: ProxyPreparationStatus) => void;
      const api: ProxyPreparationApi = {
        prepare: vi.fn((assetId: string) =>
          assetId === 'ma'
            ? Promise.resolve(status('ready', { audio: '1' }))
            : new Promise<ProxyPreparationStatus>((resolve) => {
                resolveB = resolve;
              }),
        ),
        status: vi.fn(() => Promise.resolve(status('ready', { audio: '1' }))),
        cancel: vi.fn(),
      };
      const projAReadyShared: WorkspaceProjectView = {
        ...projectA,
        media: [
          {
            ...PROJECT.media[0]!,
            id: 'ma',
            container: undefined,
            audioStreamIndex: undefined,
            previewUrl: SHARED_READY,
          },
        ],
      };
      const projBPendingThenReady: WorkspaceProjectView = {
        ...projectBReady,
        media: [
          {
            ...PROJECT.media[0]!,
            id: 'mb',
            container: undefined,
            audioStreamIndex: undefined,
            previewUrl: SHARED_READY,
          },
        ],
      };
      const projBPendingProxy: WorkspaceProjectView = {
        ...projectBPending,
        media: [{ ...PROJECT.media[0]!, id: 'mb', name: 'project-b.mkv', previewUrl: PROXY_B }],
      };

      const view = render(<PreviewMonitor {...propsWith(api, { project: projAReadyShared })} />);
      await tick(0);
      const videoA = view.container.querySelector('video.kator-preview-video')!;
      expect(videoA).toBeTruthy();
      expect(frameCallbacks.length).toBeGreaterThan(0);
      const staleCallbackFromA = frameCallbacks[0]!;

      // Switch to Project B reusing the same video element/URL.
      view.rerender(<PreviewMonitor {...propsWith(api, { project: projBPendingThenReady })} />);
      expect(cancelled.length).toBeGreaterThan(0);

      // Now switch Project B to a pending proxy so B's panel is active, then fire A's stale callback.
      view.rerender(<PreviewMonitor {...propsWith(api, { project: projBPendingProxy })} />);
      await tick(1000);
      expect(view.container.querySelector('.kator-preview-proxy')?.textContent).toContain(
        'Project B Episode',
      );
      await act(async () => {
        resolveB(status('ready', { audio: '1' }));
        await Promise.resolve();
      });
      // B is now transitioning pending -> ready; A's stale callback must NOT clear B's panel!
      await act(async () => {
        staleCallbackFromA(0, {
          presentationTime: 0,
          expectedDisplayTime: 0,
          width: 1920,
          height: 1080,
          mediaTime: 0,
          presentedFrames: 1,
          processingDuration: 0,
        });
        await Promise.resolve();
      });
      expect(view.container.querySelector('.kator-preview-proxy')?.textContent).toContain(
        'Project B Episode',
      );
      view.unmount();
    } finally {
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
    }
  });
});
