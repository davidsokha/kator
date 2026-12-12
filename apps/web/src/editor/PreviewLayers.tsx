import { useEffect, useRef, type CSSProperties } from 'react';
import { resumeSharedAudioContext } from './AudioLevelMeter.js';
import {
  PreviewSeekScheduler,
  teardownMediaElement,
  type SeekIntent,
} from './preview-seek-scheduler.js';
import type { MediaItemView, TimelineClipView } from './workspace-store.js';

export interface ActivePreviewClip {
  readonly clip: TimelineClipView;
  readonly media: MediaItemView | undefined;
  readonly offsetSeconds: number;
  readonly startSeconds: number;
  readonly durationSeconds: number;
  /** Where the clip starts inside its media file; split and trimmed clips start part way in. */
  readonly sourceInSeconds: number;
  readonly trackHidden: boolean;
  readonly trackMuted: boolean;
}

export function clampMediaOffset(mediaEl: HTMLMediaElement, offsetSeconds: number): number {
  const clamped = Math.max(0, offsetSeconds);
  if (Number.isFinite(mediaEl.duration) && mediaEl.duration > 0) {
    return Math.min(clamped, Math.max(0, mediaEl.duration - 0.05));
  }
  return clamped;
}

export function playMediaWithAutoplayFallback(
  mediaEl: HTMLMediaElement,
  onAutoplayMuted?: () => void,
) {
  resumeSharedAudioContext();
  void mediaEl.play()?.catch((err: unknown) => {
    if (err instanceof DOMException && err.name === 'NotAllowedError' && !mediaEl.muted) {
      mediaEl.muted = true;
      onAutoplayMuted?.();
      void mediaEl.play().catch(() => {});
    }
  });
}

export const PLAYBACK_DRIFT_RESYNC_SEC = 0.04;
export const PLAYBACK_RESYNC_COOLDOWN_MS = 400;
const AUDIO_DRIFT_SETTLE_SEC = 0.015;
const AUDIO_DRIFT_HARD_SEEK_SEC = 0.25;

/**
 * Corrects playback drift on a playing `<audio>` follower without flushing its
 * audio buffer for moderate drift (`<= 250 ms`), reserving hard `currentTime`
 * seeks for large jumps (`> 250 ms`).
 */
export function syncPlayingAudioDrift(
  audio: HTMLAudioElement,
  targetOffset: number,
  nowMs: number,
  lastResyncMsRef: { current: number },
): void {
  const drift = audio.currentTime - targetOffset;
  const absDrift = Math.abs(drift);
  if (absDrift <= AUDIO_DRIFT_SETTLE_SEC) {
    if (audio.playbackRate !== 1) {
      audio.playbackRate = 1;
    }
    return;
  }
  if (absDrift <= PLAYBACK_DRIFT_RESYNC_SEC) {
    return;
  }
  if (absDrift <= AUDIO_DRIFT_HARD_SEEK_SEC) {
    const desiredRate = drift < 0 ? 1.25 : 0.8;
    if (audio.playbackRate !== desiredRate) {
      audio.playbackRate = desiredRate;
    }
    return;
  }
  if (audio.playbackRate !== 1) {
    audio.playbackRate = 1;
  }
  if (nowMs - lastResyncMsRef.current >= PLAYBACK_RESYNC_COOLDOWN_MS) {
    lastResyncMsRef.current = nowMs;
    try {
      audio.currentTime = targetOffset;
    } catch {
      // Ignore drift-correction seek error.
    }
  }
}

/**
 * Shared lifecycle hook for secondary <video> and <audio> composition layers:
 * - Reuses PreviewSeekScheduler for bounded, frame-accurate <video> seeking (no 50 ms skip)
 * - Synchronizes play/pause and ongoing playback drift against the authoritative timeline clock
 * - Tears down media buffers via teardownMediaElement on unmount or source change
 */
function useSecondaryMediaSync<T extends HTMLMediaElement>(options: {
  readonly enabled: boolean;
  readonly isVideo: boolean;
  readonly previewUrl: string;
  readonly mediaOffset: number;
  readonly isPlaying: boolean;
  readonly seekVersion: number;
  readonly seekIntent: SeekIntent;
  readonly onMediaError?: ((previewUrl: string) => void) | undefined;
}) {
  const {
    enabled,
    isVideo,
    previewUrl,
    mediaOffset,
    isPlaying,
    seekVersion,
    seekIntent,
    onMediaError,
  } = options;
  const mediaRef = useRef<T | null>(null);
  const lastSeekVersionRef = useRef(seekVersion);
  const lastResyncMsRef = useRef(-Infinity);
  const offsetRef = useRef(mediaOffset);
  offsetRef.current = mediaOffset;

  const seekSchedulerRef = useRef<PreviewSeekScheduler | null>(null);
  if (seekSchedulerRef.current === null && isVideo) {
    seekSchedulerRef.current = new PreviewSeekScheduler();
  }
  const seekScheduler = seekSchedulerRef.current;

  // Bind source generation and tear down media buffers on source replacement or unmount.
  useEffect(() => {
    if (!enabled) return undefined;
    const el = mediaRef.current;
    if (el && el.getAttribute('src') !== previewUrl) {
      el.src = previewUrl;
    }
    seekScheduler?.setSource(previewUrl);
    return () => {
      seekScheduler?.invalidate();
      teardownMediaElement(el);
    };
  }, [enabled, previewUrl, seekScheduler]);

  // Play/Pause synchronization.
  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !enabled) return;
    const target = clampMediaOffset(el, offsetRef.current);
    if (isPlaying) {
      if (el.readyState >= 1 && Math.abs(el.currentTime - target) > PLAYBACK_DRIFT_RESYNC_SEC) {
        if (isVideo && seekScheduler) {
          seekScheduler.requestSeek(el as unknown as HTMLVideoElement, target, {
            intent: 'commit',
          });
        } else {
          try {
            el.currentTime = target;
          } catch {
            // Ignore seek before metadata loads.
          }
        }
      }
      if (el.paused) {
        playMediaWithAutoplayFallback(el);
      }
    } else {
      if (!isVideo && el.playbackRate !== 1) {
        el.playbackRate = 1;
      }
      el.pause();
    }
  }, [enabled, isVideo, previewUrl, isPlaying, seekScheduler]);

  // Frame-accurate paused/explicit seek + ongoing playback drift correction.
  useEffect(() => {
    const isExplicitSeek = seekVersion !== lastSeekVersionRef.current;
    lastSeekVersionRef.current = seekVersion;
    const el = mediaRef.current;
    if (!el || !enabled) return;

    if (isPlaying && !isExplicitSeek) {
      if (!el.paused && el.readyState >= 2) {
        const target = clampMediaOffset(el, mediaOffset);
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (isVideo && seekScheduler) {
          if (
            Math.abs(el.currentTime - target) > PLAYBACK_DRIFT_RESYNC_SEC &&
            nowMs - lastResyncMsRef.current >= PLAYBACK_RESYNC_COOLDOWN_MS
          ) {
            lastResyncMsRef.current = nowMs;
            seekScheduler.requestSeek(el as unknown as HTMLVideoElement, target, {
              intent: 'commit',
            });
          }
        } else {
          syncPlayingAudioDrift(el, target, nowMs, lastResyncMsRef);
        }
      }
      return;
    }

    const target = isExplicitSeek ? offsetRef.current : mediaOffset;
    if (isVideo && seekScheduler) {
      const intent: SeekIntent = isExplicitSeek ? seekIntent : 'scrub';
      seekScheduler.requestSeek(el as unknown as HTMLVideoElement, target, { intent });
      return;
    }

    if (seekIntent === 'scrub' && !isExplicitSeek) return;
    if (el.readyState >= 1) {
      const clamped = clampMediaOffset(el, target);
      if (Math.abs(el.currentTime - clamped) > 0.001) {
        try {
          el.currentTime = clamped;
        } catch {
          // Ignore seek error.
        }
      }
    }
  }, [
    enabled,
    isVideo,
    isPlaying,
    mediaOffset,
    seekVersion,
    seekIntent,
    previewUrl,
    seekScheduler,
  ]);

  return {
    mediaRef,
    onLoadedMetadata(el: T) {
      const target = offsetRef.current;
      if (isVideo && seekScheduler) {
        seekScheduler.onLoadedMetadata(
          el as unknown as HTMLVideoElement,
          target,
          seekScheduler.generation,
        );
      } else {
        const clamped = clampMediaOffset(el, target);
        if (Math.abs(el.currentTime - clamped) > 0.001) {
          try {
            el.currentTime = clamped;
          } catch {
            // Ignore seek error.
          }
        }
      }
      if (isPlaying && el.paused) {
        playMediaWithAutoplayFallback(el);
      }
    },
    onSeeked(el: T) {
      if (isVideo && seekScheduler) {
        seekScheduler.onSeeked(el as unknown as HTMLVideoElement, seekScheduler.generation);
      }
    },
    onError() {
      seekScheduler?.onError();
      onMediaError?.(previewUrl);
    },
  };
}

export interface OverlayVisualLayerProps {
  readonly item: ActivePreviewClip;
  readonly previewUrl: string;
  readonly isPlaying: boolean;
  readonly muted: boolean;
  readonly lowSpecProfile: boolean;
  readonly seekVersion: number;
  readonly seekIntent: SeekIntent;
  readonly zIndex: number;
  readonly onMediaError: (previewUrl: string) => void;
}

/**
 * Secondary visual layer (video or transparent image) composited above the primary track
 * in composition order. Mounted only when multiple active visual clips overlap at the playhead.
 */
export function OverlayVisualLayer({
  item,
  previewUrl,
  isPlaying,
  muted,
  lowSpecProfile,
  seekVersion,
  seekIntent,
  zIndex,
  onMediaError,
}: OverlayVisualLayerProps) {
  const isVideo = item.media?.kind === 'video';
  const sync = useSecondaryMediaSync<HTMLVideoElement>({
    enabled: isVideo,
    isVideo: true,
    previewUrl,
    mediaOffset: item.sourceInSeconds + item.offsetSeconds,
    isPlaying,
    seekVersion,
    seekIntent,
    onMediaError,
  });

  const layerStyle: CSSProperties = { zIndex };

  if (item.media?.kind === 'image') {
    return (
      <img
        data-preview-layer="overlay"
        data-clip-id={item.clip.id}
        data-hidden={item.trackHidden ? 'true' : undefined}
        src={previewUrl}
        alt={item.clip.label}
        className="kator-preview-layer kator-preview-layer--image"
        style={layerStyle}
        onError={() => onMediaError(previewUrl)}
      />
    );
  }

  return (
    <video
      key={previewUrl}
      ref={sync.mediaRef}
      data-preview-layer="overlay"
      data-clip-id={item.clip.id}
      data-hidden={item.trackHidden ? 'true' : undefined}
      src={previewUrl}
      crossOrigin="anonymous"
      muted={muted || item.trackMuted}
      playsInline
      preload={lowSpecProfile ? 'metadata' : 'auto'}
      className="kator-preview-layer kator-preview-layer--video"
      style={layerStyle}
      onPlay={resumeSharedAudioContext}
      onLoadedMetadata={(event) => sync.onLoadedMetadata(event.currentTarget)}
      onSeeked={(event) => sync.onSeeked(event.currentTarget)}
      onError={() => sync.onError()}
    />
  );
}

export interface ExtraAudioLayerProps {
  readonly item: ActivePreviewClip;
  readonly previewUrl: string;
  readonly isPlaying: boolean;
  readonly muted: boolean;
  readonly lowSpecProfile: boolean;
  readonly seekVersion: number;
  readonly seekIntent: SeekIntent;
}

/**
 * Secondary audio-track element mixed alongside the primary audio/video tracks.
 * Mounted only when multiple audio-track clips overlap at the playhead.
 */
export function ExtraAudioLayer({
  item,
  previewUrl,
  isPlaying,
  muted,
  lowSpecProfile,
  seekVersion,
  seekIntent,
}: ExtraAudioLayerProps) {
  const sync = useSecondaryMediaSync<HTMLAudioElement>({
    enabled: true,
    isVideo: false,
    previewUrl,
    mediaOffset: item.sourceInSeconds + item.offsetSeconds,
    isPlaying,
    seekVersion,
    seekIntent,
  });

  return (
    <audio
      key={previewUrl}
      ref={sync.mediaRef}
      data-preview-audio-layer="extra"
      data-clip-id={item.clip.id}
      src={previewUrl}
      crossOrigin="anonymous"
      muted={muted || item.trackMuted}
      preload={lowSpecProfile ? 'metadata' : 'auto'}
      onPlay={resumeSharedAudioContext}
      onLoadedMetadata={(event) => sync.onLoadedMetadata(event.currentTarget)}
      onError={() => sync.onError()}
    />
  );
}
