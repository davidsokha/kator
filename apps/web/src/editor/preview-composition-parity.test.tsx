// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRationalTime } from '@kator/core';
import { PreviewMonitor } from './PreviewMonitor.js';
import { syncPlayingAudioDrift, syncPlayingFollowerDrift } from './PreviewLayers.js';
import type {
  MediaItemView,
  MediaKind,
  TimelineClipView,
  TimelineTrackView,
  WorkspaceProjectView,
} from './workspace-store.js';

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const t = (frames: number) => createRationalTime(String(frames), 30, 1);

function makeMedia(id: string, name: string, kind: MediaKind, previewUrl: string): MediaItemView {
  return {
    id,
    name,
    kind,
    durationSeconds: 2,
    timebaseNumerator: 30,
    timebaseDenominator: 1,
    status: 'ready',
    previewUrl,
  };
}

function makeTrack(
  id: string,
  label: string,
  kind: 'video' | 'audio',
  muted = false,
  hidden = false,
): TimelineTrackView {
  return { id, label, kind, locked: false, muted, hidden };
}

function makeClip(
  id: string,
  trackId: string,
  mediaId: string,
  label: string,
  startFrames: number,
  durationFrames: number,
): TimelineClipView {
  return {
    id,
    trackId,
    mediaId,
    label,
    startTime: t(startFrames),
    durationTime: t(durationFrames),
    sourceIn: t(0),
    sourceOut: t(durationFrames),
    locked: false,
    missing: false,
  };
}

function baseProject(overrides: Partial<WorkspaceProjectView> = {}): WorkspaceProjectView {
  return {
    projectId: 'proj-parity',
    projectName: 'Parity',
    revision: 'rev-1',
    fpsNumerator: 30,
    fpsDenominator: 1,
    stage: { width: 640, height: 360 },
    media: [
      makeMedia('m-v1', 'v1.mp4', 'video', '/media/v1.mp4'),
      makeMedia('m-v2', 'v2.mp4', 'video', '/media/v2.mp4'),
      makeMedia('m-img', 'overlay.png', 'image', '/media/overlay.png'),
      makeMedia('m-a1', 'a1.wav', 'audio', '/media/a1.wav'),
      makeMedia('m-a2', 'a2.wav', 'audio', '/media/a2.wav'),
    ],
    tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('a1', 'A1', 'audio')],
    clips: [
      makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
      makeClip('c-a1', 'a1', 'm-a1', 'a1', 0, 60),
    ],
    ...overrides,
  };
}

function renderMonitor(project: WorkspaceProjectView, playhead = t(15)) {
  return render(
    <PreviewMonitor
      project={project}
      playhead={playhead}
      projectDuration={t(60)}
      isPlaying={false}
      zoom="fit"
      onTogglePlay={() => undefined}
      onStepFrames={() => undefined}
      onSeekTime={() => undefined}
      onJumpStart={() => undefined}
      onJumpEnd={() => undefined}
      onZoomChange={() => undefined}
    />,
  );
}

describe('G6-C PreviewMonitor composition parity', () => {
  it('preserves the single-track fast path with zero extra overlay or audio elements', () => {
    const { container } = renderMonitor(baseProject());
    expect(container.querySelectorAll('video')).toHaveLength(1);
    expect(container.querySelectorAll('audio')).toHaveLength(1);
    expect(container.querySelectorAll('[data-preview-layer="overlay"]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-preview-audio-layer="extra"]')).toHaveLength(0);
  });

  it('preloads the next clip in a standby slot while playing and swaps it in at the cut', () => {
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video')],
      clips: [
        {
          ...makeClip('c1', 'v1', 'm-v1', 'one', 0, 30),
          sourceIn: t(0),
          sourceOut: t(30),
        },
        {
          ...makeClip('c2', 'v1', 'm-v1', 'two', 30, 30),
          sourceIn: t(60),
          sourceOut: t(90),
        },
      ],
    });
    const renderPlaying = (playhead: ReturnType<typeof t>) =>
      render(
        <PreviewMonitor
          project={project}
          playhead={playhead}
          projectDuration={t(60)}
          isPlaying
          zoom="fit"
          onTogglePlay={() => undefined}
          onStepFrames={() => undefined}
          onSeekTime={() => undefined}
          onJumpStart={() => undefined}
          onJumpEnd={() => undefined}
          onZoomChange={() => undefined}
        />,
      );
    const { container, rerender } = renderPlaying(t(10));
    const standby = container.querySelector<HTMLVideoElement>('video[data-preview-standby="c2"]');
    expect(container.querySelectorAll('video')).toHaveLength(2);
    expect(standby).not.toBeNull();
    expect(standby!.className).toContain('kator-preview-video--standby');
    const active = container.querySelector<HTMLVideoElement>(
      'video:not(.kator-preview-video--standby)',
    );
    expect(active?.getAttribute('src')).toBe('/media/v1.mp4');

    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(35)}
        projectDuration={t(60)}
        isPlaying
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    // The pre-seeked standby becomes the active element instead of seeking the old one.
    const nowActive = container.querySelector<HTMLVideoElement>(
      'video:not(.kator-preview-video--standby)',
    );
    expect(nowActive).toBe(standby);
    expect(container.querySelectorAll('video')).toHaveLength(1);
  });

  it('keeps both playback slots in DOM order across a cut and waits the standby at its preroll start', () => {
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video')],
      clips: [
        { ...makeClip('c1', 'v1', 'm-v1', 'one', 0, 30), sourceIn: t(0), sourceOut: t(30) },
        { ...makeClip('c2', 'v1', 'm-v1', 'two', 30, 30), sourceIn: t(60), sourceOut: t(90) },
        { ...makeClip('c3', 'v1', 'm-v1', 'three', 60, 30), sourceIn: t(120), sourceOut: t(150) },
      ],
    });
    const monitor = (playhead: ReturnType<typeof t>) => (
      <PreviewMonitor
        project={project}
        playhead={playhead}
        projectDuration={t(90)}
        isPlaying
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />
    );
    const { container, rerender } = render(monitor(t(10)));
    const [first, second] = Array.from(container.querySelectorAll('video'));
    expect(second?.dataset.previewStandby).toBe('c2');
    // The hidden standby waits ahead of the in point (2 s) so it can run up to it before the cut.
    Object.defineProperty(second!, 'readyState', { configurable: true, value: 1 });
    second!.dispatchEvent(new Event('loadedmetadata'));
    rerender(monitor(t(11)));
    expect(second!.currentTime).toBeCloseTo(1.4, 5);

    rerender(monitor(t(35)));
    // Same two elements in the same order: a playing <video> is never moved in the DOM.
    const after = Array.from(container.querySelectorAll('video'));
    expect(after).toEqual([first, second]);
    expect(second!.className).not.toContain('kator-preview-video--standby');
    expect(first!.dataset.previewStandby).toBe('c3');
  });

  it('stacks overlapping video and transparent image layers in track order and mixes independent audio tracks', () => {
    const project = baseProject({
      tracks: [
        makeTrack('v1', 'V1', 'video'),
        makeTrack('v2', 'V2', 'video'),
        makeTrack('v3', 'V3', 'video'),
        makeTrack('a1', 'A1', 'audio', true),
        makeTrack('a2', 'A2', 'audio', false),
      ],
      clips: [
        // Intentionally out of track order to verify composition-order sorting.
        makeClip('c-img', 'v3', 'm-img', 'overlay', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 15, 30),
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-a1', 'a1', 'm-a1', 'a1', 0, 60),
        makeClip('c-a2', 'a2', 'm-a2', 'a2', 15, 30),
      ],
    });

    const { container, rerender } = renderMonitor(project, t(20));

    // Visual layers in track order: primary v1 (<video>), then overlay v2 (<video>, zIndex=1), then v3 (<img>, zIndex=2).
    const videos = Array.from(container.querySelectorAll('video'));
    const overlays = Array.from(container.querySelectorAll('[data-preview-layer="overlay"]'));
    expect(videos).toHaveLength(2);
    expect(overlays).toHaveLength(2);
    expect(overlays[0]!.getAttribute('data-clip-id')).toBe('c-v2');
    expect(overlays[0]!.tagName).toBe('VIDEO');
    expect((overlays[0] as HTMLElement).style.zIndex).toBe('1');
    expect(overlays[1]!.getAttribute('data-clip-id')).toBe('c-img');
    expect(overlays[1]!.tagName).toBe('IMG');
    expect(overlays[1]!.classList.contains('kator-preview-layer--image')).toBe(true);
    expect((overlays[1] as HTMLElement).style.zIndex).toBe('2');

    // Audio tracks: a1 is muted, a2 is active and unmuted.
    const audios = Array.from(container.querySelectorAll('audio'));
    expect(audios).toHaveLength(2);
    expect(audios[0]!.muted).toBe(true);
    expect(audios[1]!.getAttribute('data-clip-id')).toBe('c-a2');
    expect(audios[1]!.muted).toBe(false);

    // At half-open end boundary t(45) of c-v2 and c-a2: overlays/extra audio drop back to 1 video + 1 audio.
    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(45)}
        projectDuration={t(60)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(container.querySelectorAll('video')).toHaveLength(1);
    expect(container.querySelectorAll('[data-preview-layer="overlay"]')).toHaveLength(1);
    expect(
      container.querySelectorAll('[data-preview-layer="overlay"]')[0]!.getAttribute('data-clip-id'),
    ).toBe('c-img');
    expect(container.querySelectorAll('audio')).toHaveLength(1);
  });

  it('applies hidden track semantics per layer so a visible upper track shows above a hidden lower track', () => {
    const project = baseProject({
      tracks: [
        makeTrack('v1', 'V1', 'video', false, true),
        makeTrack('v2', 'V2', 'video', true, false),
      ],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
      ],
    });

    const { container } = renderMonitor(project, t(10));
    const videos = Array.from(container.querySelectorAll('video'));
    expect(videos).toHaveLength(2);
    expect(videos[0]!.getAttribute('data-hidden')).toBe('true');
    expect(videos[0]!.muted).toBe(false);
    expect(videos[1]!.getAttribute('data-hidden')).toBeNull();
    expect(videos[1]!.muted).toBe(true);
  });

  it('orders templates above video overlays and preserves templates beneath transparent images', () => {
    const project = baseProject({
      tracks: [
        makeTrack('v1', 'V1', 'video'),
        makeTrack('v2', 'V2', 'video'),
        makeTrack('v3', 'V3', 'video'),
      ],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        {
          id: 'tpl-under-img',
          trackId: 'v2',
          mediaId: '',
          label: 'title',
          startTime: t(0),
          durationTime: t(60),
          sourceIn: t(0),
          sourceOut: t(60),
          locked: false,
          missing: false,
          template: { templateId: 'lower_third' },
        },
        makeClip('c-img', 'v3', 'm-img', 'overlay', 0, 60),
      ],
    });

    const loadTemplateImage = vi.fn(
      async () =>
        ({
          image: new Blob(['png'], { type: 'image/png' }),
          durationSeconds: 2,
        }) as const,
    );
    const prevCreateObjectUrl = URL.createObjectURL;
    const prevRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:tpl-1');
    URL.revokeObjectURL = vi.fn();

    try {
      const { container } = render(
        <PreviewMonitor
          project={project}
          playhead={t(15)}
          projectDuration={t(60)}
          isPlaying={false}
          zoom="fit"
          loadTemplateImage={loadTemplateImage}
          onTogglePlay={() => undefined}
          onStepFrames={() => undefined}
          onSeekTime={() => undefined}
          onJumpStart={() => undefined}
          onJumpEnd={() => undefined}
          onZoomChange={() => undefined}
        />,
      );
      const imgOverlay = container.querySelector(
        '[data-preview-layer="overlay"][data-clip-id="c-img"]',
      ) as HTMLElement;
      expect(imgOverlay).toBeTruthy();
      // c-v1 (0) -> tpl-under-img (1) -> c-img (2); transparent image does not suppress tpl-under-img.
      expect(imgOverlay.style.zIndex).toBe('2');
      expect(loadTemplateImage).toHaveBeenCalled();
    } finally {
      URL.createObjectURL = prevCreateObjectUrl;
      URL.revokeObjectURL = prevRevokeObjectUrl;
    }
  });

  it('seeks secondary video on a single 30fps frame step (<50ms) and tears down media on unmount', () => {
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
      ],
    });

    const { container, rerender, unmount } = renderMonitor(project, t(15));
    const secondaryVideo = container.querySelector(
      'video[data-preview-layer="overlay"][data-clip-id="c-v2"]',
    ) as HTMLVideoElement;
    expect(secondaryVideo).toBeTruthy();

    let secTime = 0.5;
    let secWrites = 0;
    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(secondaryVideo, 'duration', { configurable: true, value: 2 });
    Object.defineProperty(secondaryVideo, 'currentTime', {
      configurable: true,
      get: () => secTime,
      set: (next: number) => {
        secWrites += 1;
        secTime = next;
      },
    });
    const removeAttrSpy = vi.spyOn(secondaryVideo, 'removeAttribute');

    // Step by 1 frame at 30 fps (33.33ms < 50ms): secondary video must still seek.
    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(16)}
        projectDuration={t(60)}
        isPlaying={false}
        zoom="fit"
        seekVersion={1}
        seekIntent="commit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(secWrites).toBe(1);
    expect(Math.abs(secTime - (16 / 30 + 0.001))).toBeLessThan(0.0005);

    // Unmount (or layer removal) must run teardownMediaElement.
    unmount();
    expect(removeAttrSpy).toHaveBeenCalledWith('src');
  });

  it('applies unified composition z-order to a primary transparent image above a template', () => {
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        {
          id: 'tpl-below',
          trackId: 'v1',
          mediaId: '',
          label: 'title',
          startTime: t(0),
          durationTime: t(60),
          sourceIn: t(0),
          sourceOut: t(60),
          locked: false,
          missing: false,
          template: { templateId: 'lower_third' },
        },
        makeClip('c-img-primary', 'v2', 'm-img', 'primary-png', 0, 60),
      ],
    });

    const loadTemplateImage = vi.fn(
      async () =>
        ({
          image: new Blob(['png'], { type: 'image/png' }),
          durationSeconds: 2,
        }) as const,
    );
    const prevCreateObjectUrl = URL.createObjectURL;
    const prevRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:tpl-primary');
    URL.revokeObjectURL = vi.fn();
    try {
      const { container } = render(
        <PreviewMonitor
          project={project}
          playhead={t(15)}
          projectDuration={t(60)}
          isPlaying={false}
          zoom="fit"
          loadTemplateImage={loadTemplateImage}
          onTogglePlay={() => undefined}
          onStepFrames={() => undefined}
          onSeekTime={() => undefined}
          onJumpStart={() => undefined}
          onJumpEnd={() => undefined}
          onZoomChange={() => undefined}
        />,
      );
      const primaryImg = container.querySelector('img.kator-preview-video--image') as HTMLElement;
      expect(primaryImg).toBeTruthy();
      expect(primaryImg.style.zIndex).toBe('1');
    } finally {
      URL.createObjectURL = prevCreateObjectUrl;
      URL.revokeObjectURL = prevRevokeObjectUrl;
    }
  });

  it('pauses secondary followers when the primary video clock is buffering', () => {
    const project = baseProject({
      tracks: [
        makeTrack('v1', 'V1', 'video'),
        makeTrack('v2', 'V2', 'video'),
        makeTrack('a1', 'A1', 'audio'),
      ],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
        makeClip('c-a1', 'a1', 'm-a1', 'a1', 0, 60),
      ],
    });

    const { container } = render(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const primaryVideo = container.querySelector('video.kator-preview-video') as HTMLVideoElement;
    const secondaryVideo = container.querySelector(
      'video[data-preview-layer="overlay"]',
    ) as HTMLVideoElement;
    const primaryAudio = container.querySelector('audio') as HTMLAudioElement;
    Object.defineProperty(primaryVideo, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(primaryAudio, 'readyState', { configurable: true, value: 4 });
    fireEvent(primaryVideo, new Event('canplay'));
    const pauseSpy = vi.spyOn(secondaryVideo, 'pause');
    const secPlaySpy = vi.spyOn(secondaryVideo, 'play').mockResolvedValue();
    const audioPlaySpy = vi.spyOn(primaryAudio, 'play').mockResolvedValue();

    fireEvent.waiting(primaryVideo);
    expect(pauseSpy).toHaveBeenCalled();

    // Primary audio metadata arriving while primary video is buffering must NOT start audio.
    audioPlaySpy.mockClear();
    fireEvent.loadedMetadata(primaryAudio);
    expect(audioPlaySpy).not.toHaveBeenCalled();

    // While primary video still has seeking=true, canPlay must NOT resume followers prematurely.
    secPlaySpy.mockClear();
    Object.defineProperty(primaryVideo, 'seeking', { configurable: true, value: true });
    fireEvent.canPlay(primaryVideo);
    expect(secPlaySpy).not.toHaveBeenCalled();
    expect(audioPlaySpy).not.toHaveBeenCalled();

    // Once seeking completes and seeked fires, followers resume cleanly.
    Object.defineProperty(primaryVideo, 'seeking', { configurable: true, value: false });
    fireEvent.seeked(primaryVideo);
    expect(secPlaySpy).toHaveBeenCalled();
    expect(audioPlaySpy).toHaveBeenCalled();
  });

  it('nudges playbackRate for moderate audio drift, settles to 1.0x, hard-seeks large jumps, and resets on pause', () => {
    const fakeAudio = {
      currentTime: 0.9,
      playbackRate: 1,
    } as unknown as HTMLAudioElement;
    const lastResyncMsRef = { current: -Infinity };

    // Behind by 100 ms (> 40 ms, <= 250 ms) -> speeds up to 1.25x without hard seek.
    syncPlayingAudioDrift(fakeAudio, 1.0, 1000, lastResyncMsRef);
    expect(fakeAudio.playbackRate).toBe(1.25);
    expect(fakeAudio.currentTime).toBe(0.9);

    // Within hysteresis band (25 ms) -> retains 1.25x until <= 15 ms.
    fakeAudio.currentTime = 0.975;
    syncPlayingAudioDrift(fakeAudio, 1.0, 1100, lastResyncMsRef);
    expect(fakeAudio.playbackRate).toBe(1.25);

    // Settled (<= 15 ms) -> returns to 1.0x.
    fakeAudio.currentTime = 0.99;
    syncPlayingAudioDrift(fakeAudio, 1.0, 1200, lastResyncMsRef);
    expect(fakeAudio.playbackRate).toBe(1);

    // Ahead by 100 ms -> slows down to 0.8x without hard seek.
    fakeAudio.currentTime = 1.1;
    syncPlayingAudioDrift(fakeAudio, 1.0, 1300, lastResyncMsRef);
    expect(fakeAudio.playbackRate).toBe(0.8);

    // Large jump (> 250 ms) -> resets playbackRate to 1 and hard-seeks once per 400 ms cooldown.
    fakeAudio.currentTime = 0.5;
    syncPlayingAudioDrift(fakeAudio, 1.0, 1400, lastResyncMsRef);
    expect(fakeAudio.playbackRate).toBe(1);
    expect(fakeAudio.currentTime).toBe(1.0);

    // Cooldown suppresses immediate repeat hard-seek.
    fakeAudio.currentTime = 0.5;
    syncPlayingAudioDrift(fakeAudio, 1.0, 1600, lastResyncMsRef);
    expect(fakeAudio.currentTime).toBe(0.5);

    // Pause resets playbackRate to 1 and explicit seek aligns audio target.
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('a1', 'A1', 'audio')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-a1', 'a1', 'm-a1', 'a1', 0, 60),
      ],
    });
    const { container, rerender } = render(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const audio = container.querySelector('audio') as HTMLAudioElement;
    Object.defineProperty(audio, 'readyState', { configurable: true, value: 4 });
    audio.playbackRate = 1.25;

    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(30)}
        projectDuration={t(60)}
        isPlaying={false}
        seekVersion={1}
        seekIntent="commit"
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(audio.playbackRate).toBe(1);
    expect(audio.currentTime).toBeCloseTo(1.0, 3);
  });

  it('nudges secondary video playbackRate for moderate drift, uses hard-seek fallback > 250 ms, and resets on pause/buffering/seek/unmount', () => {
    const fakeVideo = { currentTime: 0.92, playbackRate: 1 } as unknown as HTMLVideoElement;
    const lastResyncMsRef = { current: -Infinity };
    const hardSeeks: number[] = [];

    // Behind by 80 ms -> 1.25x, no hard seek.
    syncPlayingFollowerDrift(fakeVideo, 1.0, 1000, lastResyncMsRef, (target) =>
      hardSeeks.push(target),
    );
    expect(fakeVideo.playbackRate).toBe(1.25);
    expect(hardSeeks).toEqual([]);

    // Ahead by 80 ms -> 0.8x, no hard seek.
    fakeVideo.currentTime = 1.08;
    syncPlayingFollowerDrift(fakeVideo, 1.0, 1100, lastResyncMsRef, (target) =>
      hardSeeks.push(target),
    );
    expect(fakeVideo.playbackRate).toBe(0.8);
    expect(hardSeeks).toEqual([]);

    // Settled (<= 15 ms) -> 1.0x.
    fakeVideo.currentTime = 0.99;
    syncPlayingFollowerDrift(fakeVideo, 1.0, 1200, lastResyncMsRef, (target) =>
      hardSeeks.push(target),
    );
    expect(fakeVideo.playbackRate).toBe(1);

    // Large discontinuity (> 250 ms) -> resets playbackRate to 1 and invokes onHardSeek with cooldown.
    fakeVideo.playbackRate = 1.25;
    fakeVideo.currentTime = 0.5;
    syncPlayingFollowerDrift(fakeVideo, 1.0, 1300, lastResyncMsRef, (target) =>
      hardSeeks.push(target),
    );
    expect(fakeVideo.playbackRate).toBe(1);
    expect(hardSeeks).toEqual([1.0]);

    // Mounted secondary <video> resets playbackRate on buffering (waiting) and explicit seek.
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
      ],
    });
    const { container, rerender, unmount } = render(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const primaryVideo = container.querySelector('video.kator-preview-video') as HTMLVideoElement;
    const secondaryVideo = container.querySelector(
      'video[data-preview-layer="overlay"]',
    ) as HTMLVideoElement;
    Object.defineProperty(primaryVideo, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 4 });
    fireEvent(primaryVideo, new Event('canplay'));
    secondaryVideo.playbackRate = 1.25;

    // Buffering on primary pauses followers and resets secondary video playbackRate to 1.
    fireEvent.waiting(primaryVideo);
    expect(secondaryVideo.playbackRate).toBe(1);

    // Explicit seek resets playbackRate to 1.
    secondaryVideo.playbackRate = 0.8;
    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(30)}
        projectDuration={t(60)}
        isPlaying={false}
        seekVersion={1}
        seekIntent="commit"
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(secondaryVideo.playbackRate).toBe(1);

    // Unmount resets playbackRate to 1 during teardown.
    secondaryVideo.playbackRate = 1.25;
    unmount();
    expect(secondaryVideo.playbackRate).toBe(1);
  });

  it('starts single-track video immediately without waiting for absent followers', () => {
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video')],
      clips: [makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60)],
    });
    const { container, rerender } = render(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const primaryVideo = container.querySelector('video.kator-preview-video') as HTMLVideoElement;
    const playSpy = vi.spyOn(primaryVideo, 'play').mockResolvedValue(undefined);
    Object.defineProperty(primaryVideo, 'readyState', { configurable: true, value: 1 });

    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(playSpy).toHaveBeenCalledTimes(1);
  });

  it('holds primary and follower play until delayed follower becomes ready, then starts together', () => {
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
      ],
    });
    const { container, rerender } = render(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const primaryVideo = container.querySelector('video.kator-preview-video') as HTMLVideoElement;
    const secondaryVideo = container.querySelector(
      'video[data-preview-layer="overlay"]',
    ) as HTMLVideoElement;
    Object.defineProperty(primaryVideo, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 1 });
    const primaryPlay = vi.spyOn(primaryVideo, 'play').mockResolvedValue(undefined);
    const secondaryPlay = vi.spyOn(secondaryVideo, 'play').mockResolvedValue(undefined);

    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(primaryPlay).not.toHaveBeenCalled();
    expect(secondaryPlay).not.toHaveBeenCalled();

    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 4 });
    fireEvent(secondaryVideo, new Event('canplay'));
    expect(primaryPlay).toHaveBeenCalledTimes(1);
    expect(secondaryPlay).toHaveBeenCalledTimes(1);
  });

  describe('clips that start or end while playing', () => {
    const monitor = (project: WorkspaceProjectView, frame: number, isPlaying = true) => (
      <PreviewMonitor
        project={project}
        playhead={t(frame)}
        projectDuration={t(300)}
        isPlaying={isPlaying}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />
    );
    /** Makes every element report real play/pause state, and records the calls. */
    const trackMedia = () => {
      const running = new WeakSet<HTMLMediaElement>();
      const pauses: HTMLMediaElement[] = [];
      vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (
        this: HTMLMediaElement,
      ) {
        return !running.has(this);
      });
      vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4);
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
        this: HTMLMediaElement,
      ) {
        running.add(this);
        return Promise.resolve();
      });
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
        this: HTMLMediaElement,
      ) {
        if (running.delete(this)) pauses.push(this);
      });
      return pauses;
    };
    afterEach(() => vi.restoreAllMocks());

    it('keeps the picture and sound running while an upper clip starts and ends', () => {
      const pauses = trackMedia();
      const project = baseProject({
        tracks: [
          makeTrack('v1', 'V1', 'video'),
          makeTrack('v2', 'V2', 'video'),
          makeTrack('a1', 'A1', 'audio'),
        ],
        clips: [
          makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 300),
          makeClip('c-v2', 'v2', 'm-v2', 'v2', 120, 30),
          makeClip('c-a1', 'a1', 'm-a1', 'a1', 0, 290),
        ],
      });
      const { container, rerender } = render(monitor(project, 0, false));
      rerender(monitor(project, 0));
      const picture = container.querySelector<HTMLVideoElement>('video.kator-preview-video')!;
      const sound = container.querySelector('audio')!;
      const upper = () =>
        container.querySelector<HTMLVideoElement>('video[data-preview-layer="overlay"]');
      expect(picture.paused).toBe(false);
      expect(sound.paused).toBe(false);
      expect(upper()).toBeNull();

      // Loaded ahead of its start: unseen, silent and waiting.
      rerender(monitor(project, 90));
      const waiting = upper()!;
      expect(waiting.dataset['previewUpcoming']).toBe('true');
      expect(waiting.muted).toBe(true);
      expect(waiting.paused).toBe(true);
      expect(waiting.parentElement!.style.opacity).toBe('0');

      rerender(monitor(project, 121));
      expect(upper()).toBe(waiting);
      expect(waiting.dataset['previewUpcoming']).toBeUndefined();
      expect(waiting.muted).toBe(false);
      expect(waiting.paused).toBe(false);
      expect(waiting.parentElement!.style.opacity).toBe('1');

      rerender(monitor(project, 151));
      expect(upper()).toBeNull();
      expect(pauses).not.toContain(picture);
      expect(pauses).not.toContain(sound);
      expect(picture.paused).toBe(false);
      expect(sound.paused).toBe(false);
    });

    it('does not move a running layer when a clip starts on a track below it', () => {
      trackMedia();
      const project = baseProject({
        tracks: [
          makeTrack('v1', 'V1', 'video'),
          makeTrack('v2', 'V2', 'video'),
          makeTrack('v3', 'V3', 'video'),
        ],
        clips: [
          makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 300),
          makeClip('c-v2', 'v2', 'm-v2', 'v2', 60, 100),
          makeClip('c-v3', 'v3', 'm-v2', 'v3', 0, 300),
        ],
      });
      const { container, rerender } = render(monitor(project, 30));
      const order = () =>
        Array.from(container.querySelectorAll<HTMLElement>('[data-preview-layer]')).map(
          (el) => el.dataset['clipId'],
        );
      expect(order()).toEqual(['c-v2', 'c-v3']);
      rerender(monitor(project, 61));
      expect(order()).toEqual(['c-v2', 'c-v3']);
    });

    it('loads the next sound ahead and plays it from the same element', () => {
      const pauses = trackMedia();
      const project = baseProject({
        clips: [
          makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 300),
          makeClip('c-a1', 'a1', 'm-a1', 'a1', 0, 60),
          { ...makeClip('c-a2', 'a1', 'm-a2', 'a2', 60, 60), sourceIn: t(30), sourceOut: t(90) },
        ],
      });
      const { container, rerender } = render(monitor(project, 30));
      const picture = container.querySelector<HTMLVideoElement>('video.kator-preview-video')!;
      const next = container.querySelector<HTMLAudioElement>('audio[src="/media/a2.wav"]')!;
      expect(next.paused).toBe(true);
      expect(next.muted).toBe(true);
      expect(next.currentTime).toBeCloseTo(1);

      rerender(monitor(project, 61));
      expect(container.querySelectorAll('audio')).toHaveLength(1);
      expect(container.querySelector('audio')).toBe(next);
      expect(next.getAttribute('src')).toBe('/media/a2.wav');
      expect(next.muted).toBe(false);
      expect(next.paused).toBe(false);
      expect(pauses).not.toContain(picture);
    });
  });

  it('cancels pending coordinated start on pause and resumes cleanly once ready', () => {
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
      ],
    });
    const { container, rerender } = render(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const primaryVideo = container.querySelector('video.kator-preview-video') as HTMLVideoElement;
    const secondaryVideo = container.querySelector(
      'video[data-preview-layer="overlay"]',
    ) as HTMLVideoElement;
    Object.defineProperty(primaryVideo, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 1 });
    const primaryPlay = vi.spyOn(primaryVideo, 'play').mockResolvedValue(undefined);
    const secondaryPlay = vi.spyOn(secondaryVideo, 'play').mockResolvedValue(undefined);

    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(primaryPlay).not.toHaveBeenCalled();

    // Pause before follower becomes ready.
    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );

    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 4 });
    fireEvent(secondaryVideo, new Event('canplay'));
    expect(primaryPlay).not.toHaveBeenCalled();
    expect(secondaryPlay).not.toHaveBeenCalled();

    // Resume now that both are ready.
    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(primaryPlay).toHaveBeenCalledTimes(1);
    expect(secondaryPlay).toHaveBeenCalledTimes(1);
  });

  it('unblocks coordinated start on follower error or bounded timeout', () => {
    vi.useFakeTimers();
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
      ],
    });
    const { container, rerender } = render(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const primaryVideo = container.querySelector('video.kator-preview-video') as HTMLVideoElement;
    const secondaryVideo = container.querySelector(
      'video[data-preview-layer="overlay"]',
    ) as HTMLVideoElement;
    Object.defineProperty(primaryVideo, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 1 });
    const primaryPlay = vi.spyOn(primaryVideo, 'play').mockResolvedValue(undefined);

    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(primaryPlay).not.toHaveBeenCalled();

    // Bounded timeout unblocks playback even if follower never fires canplay.
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(primaryPlay).toHaveBeenCalledTimes(1);

    // Pause, then verify error event on follower also unblocks immediately.
    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(primaryPlay).toHaveBeenCalledTimes(1);
    Object.defineProperty(secondaryVideo, 'error', {
      configurable: true,
      value: { code: 4 } as MediaError,
    });
    fireEvent(secondaryVideo, new Event('error'));
    expect(primaryPlay).toHaveBeenCalledTimes(2);
  });

  it('invalidates pending preparation on explicit seek and waits for the new seek to settle', () => {
    const project = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
      ],
    });
    const { container, rerender } = render(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={false}
        seekVersion={0}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const primaryVideo = container.querySelector('video.kator-preview-video') as HTMLVideoElement;
    const secondaryVideo = container.querySelector(
      'video[data-preview-layer="overlay"]',
    ) as HTMLVideoElement;
    Object.defineProperty(primaryVideo, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 1 });
    const primaryPlay = vi.spyOn(primaryVideo, 'play').mockResolvedValue(undefined);
    const secondaryPlay = vi.spyOn(secondaryVideo, 'play').mockResolvedValue(undefined);

    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        seekVersion={0}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(primaryPlay).not.toHaveBeenCalled();

    // Explicit seek arrives while preparing; secondary becomes seeking.
    Object.defineProperty(secondaryVideo, 'seeking', { configurable: true, value: true });
    rerender(
      <PreviewMonitor
        project={project}
        playhead={t(30)}
        projectDuration={t(60)}
        isPlaying={true}
        seekVersion={1}
        seekIntent="commit"
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 4 });
    fireEvent(secondaryVideo, new Event('canplay'));
    // Still seeking after explicit seek, so must wait for seeked.
    expect(primaryPlay).not.toHaveBeenCalled();

    Object.defineProperty(secondaryVideo, 'seeking', { configurable: true, value: false });
    fireEvent(secondaryVideo, new Event('seeked'));
    expect(primaryPlay).toHaveBeenCalledTimes(1);
    expect(secondaryPlay).toHaveBeenCalledTimes(1);
  });

  it('rebinds preparation when a follower source is replaced while primary stays unchanged', () => {
    const projectA = baseProject({
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
      ],
    });
    const projectB = baseProject({
      media: [
        makeMedia('m-v1', 'v1.mp4', 'video', '/media/v1.mp4'),
        makeMedia('m-v2b', 'v2b.mp4', 'video', '/media/v2b.mp4'),
      ],
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2b', 'v2', 'm-v2b', 'v2b', 0, 60),
      ],
    });
    const { container, rerender } = render(
      <PreviewMonitor
        project={projectA}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const primaryVideo = container.querySelector('video.kator-preview-video') as HTMLVideoElement;
    const oldSecondary = container.querySelector(
      'video[data-preview-layer="overlay"]',
    ) as HTMLVideoElement;
    Object.defineProperty(primaryVideo, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(oldSecondary, 'readyState', { configurable: true, value: 1 });
    const primaryPlay = vi.spyOn(primaryVideo, 'play').mockResolvedValue(undefined);

    rerender(
      <PreviewMonitor
        project={projectA}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(primaryPlay).not.toHaveBeenCalled();

    // Replace follower source while primary source and follower presence remain unchanged.
    rerender(
      <PreviewMonitor
        project={projectB}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const newSecondary = container.querySelector(
      'video[data-preview-layer="overlay"]',
    ) as HTMLVideoElement;
    expect(newSecondary).not.toBe(oldSecondary);
    Object.defineProperty(newSecondary, 'readyState', { configurable: true, value: 1 });
    const newSecondaryPlay = vi.spyOn(newSecondary, 'play').mockResolvedValue(undefined);

    // Late event on the replaced follower must not start playback.
    Object.defineProperty(oldSecondary, 'readyState', { configurable: true, value: 4 });
    fireEvent(oldSecondary, new Event('canplay'));
    expect(primaryPlay).not.toHaveBeenCalled();

    // Readiness on the new follower starts primary and new follower together.
    Object.defineProperty(newSecondary, 'readyState', { configurable: true, value: 4 });
    fireEvent(newSecondary, new Event('canplay'));
    expect(primaryPlay).toHaveBeenCalledTimes(1);
    expect(newSecondaryPlay).toHaveBeenCalledTimes(1);
  });

  it('restarts preparation cleanly when switching projects during preparation', () => {
    const projectA = baseProject({
      projectId: 'proj-a',
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
      ],
    });
    const projectB = baseProject({
      projectId: 'proj-b',
      tracks: [makeTrack('v1', 'V1', 'video'), makeTrack('v2', 'V2', 'video')],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
      ],
    });
    const { container, rerender } = render(
      <PreviewMonitor
        project={projectA}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const primaryVideo = container.querySelector('video.kator-preview-video') as HTMLVideoElement;
    const secondaryVideo = container.querySelector(
      'video[data-preview-layer="overlay"]',
    ) as HTMLVideoElement;
    Object.defineProperty(primaryVideo, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 1 });
    const primaryPlay = vi.spyOn(primaryVideo, 'play').mockResolvedValue(undefined);
    const secondaryPlay = vi.spyOn(secondaryVideo, 'play').mockResolvedValue(undefined);

    rerender(
      <PreviewMonitor
        project={projectA}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(primaryPlay).not.toHaveBeenCalled();

    // Switch project while preparing with the same primary and follower URLs.
    rerender(
      <PreviewMonitor
        project={projectB}
        playhead={t(15)}
        projectDuration={t(60)}
        isPlaying={true}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    expect(primaryPlay).not.toHaveBeenCalled();

    // Preparation in the new project must still be active and complete on canplay.
    Object.defineProperty(secondaryVideo, 'readyState', { configurable: true, value: 4 });
    fireEvent(secondaryVideo, new Event('canplay'));
    expect(primaryPlay).toHaveBeenCalledTimes(1);
    expect(secondaryPlay).toHaveBeenCalledTimes(1);
  });

  it('keeps the exact decoded frame when pausing without an explicit seek', () => {
    const project = baseProject({
      tracks: [
        makeTrack('v1', 'V1', 'video'),
        makeTrack('v2', 'V2', 'video'),
        makeTrack('a1', 'A1', 'audio'),
      ],
      clips: [
        makeClip('c-v1', 'v1', 'm-v1', 'v1', 0, 60),
        makeClip('c-v2', 'v2', 'm-v2', 'v2', 0, 60),
        makeClip('c-a1', 'a1', 'm-a1', 'a1', 0, 60),
      ],
    });
    const monitor = (isPlaying: boolean, playhead: ReturnType<typeof t>) => (
      <PreviewMonitor
        project={project}
        playhead={playhead}
        projectDuration={t(60)}
        isPlaying={isPlaying}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />
    );
    const { container, rerender } = render(monitor(true, t(15)));
    const primaryVideo = container.querySelector('video.kator-preview-video') as HTMLVideoElement;
    const secondaryVideo = container.querySelector(
      'video[data-preview-layer="overlay"]',
    ) as HTMLVideoElement;
    const audio = container.querySelector('audio') as HTMLAudioElement;
    const elements = [primaryVideo, secondaryVideo, audio] as const;
    for (const element of elements) {
      Object.defineProperty(element, 'readyState', { configurable: true, value: 4 });
      Object.defineProperty(element, 'duration', { configurable: true, value: 2 });
    }
    // Followers start in step once every media element is ready and playing.
    fireEvent(primaryVideo, new Event('canplay'));

    let primaryWrites = 0;
    let secondaryWrites = 0;
    let audioWrites = 0;
    for (const [element, onWrite] of [
      [primaryVideo, () => (primaryWrites += 1)],
      [secondaryVideo, () => (secondaryWrites += 1)],
      [audio, () => (audioWrites += 1)],
    ] as const) {
      let time = 1.01;
      Object.defineProperty(element, 'currentTime', {
        configurable: true,
        get: () => time,
        set: (next: number) => {
          onWrite();
          time = next;
        },
      });
    }

    // Pausing can land between the live decoder time and the rounded frame playhead. That must
    // not dispatch a seek that visibly snaps the paused picture to another frame.
    rerender(monitor(false, t(16)));
    expect(primaryWrites).toBe(0);
    expect(secondaryWrites).toBe(0);
    expect(audioWrites).toBe(0);
  });
});
