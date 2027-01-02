import { useEffect, useRef, type CSSProperties } from 'react';
import { resumeSharedAudioContext, setMediaGain } from './AudioLevelMeter.js';
import { hideUntilFrame } from './first-frame.js';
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
  /** Playback speed; 1 is normal. Source time runs this much faster than the timeline. */
  readonly speed: number;
  readonly trackHidden: boolean;
  readonly trackMuted: boolean;
  /** The track whose sound this is, which decides what ducks it. */
  readonly soundTrackId: string;
}

/** The media time an active clip shows at the playhead. */
export function mediaOffsetOf(item: ActivePreviewClip): number {
  return item.sourceInSeconds + item.offsetSeconds * item.speed;
}

/** Browsers refuse rates outside this range. A clip that would need more plays as fast as it can. */
const limitRate = (rate: number) => Math.min(16, Math.max(0.0625, rate));

/** Sets a media element's rate so that loading another source keeps it. Pitch is preserved. */
export function setPlaybackRate(el: HTMLMediaElement, wanted: number): void {
  const rate = limitRate(wanted);
  if (el.defaultPlaybackRate !== rate) el.defaultPlaybackRate = rate;
  if (el.playbackRate !== rate) el.playbackRate = rate;
}

export function clampMediaOffset(mediaEl: HTMLMediaElement, offsetSeconds: number): number {
  const clamped = Math.max(0, offsetSeconds);
  if (Number.isFinite(mediaEl.duration) && mediaEl.duration > 0) {
    return Math.min(clamped, Math.max(0, mediaEl.duration - 0.05));
  }
  return clamped;
}

export interface PlaybackTargetInput {
  /** Clip-relative offset captured from the playhead of the render that scheduled the correction. */
  readonly capturedOffsetSeconds: number;
  /** Timeline position read from the live master clock at decision time, or null when no clock is available. */
  readonly liveTimelineSeconds: number | null;
  readonly clipStartSeconds: number;
  readonly clipDurationSeconds: number;
  readonly sourceInSeconds: number;
  /** The clip's playback speed; 1 when absent. */
  readonly speed?: number | undefined;
}

/**
 * Resolves a follower's clip-relative target when the correction decision runs.
 *
 * The render that schedules a drift correction captures the target from that render's
 * playhead. A long frame or a delayed task separates that capture from the decision, so
 * the master clock has advanced in the meantime. Comparing the follower against the
 * captured offset then makes a follower that is actually behind the master look ahead
 * (or the reverse), and the correction runs in the wrong direction. Reading the master
 * timeline at decision time keeps the comparison against the clock the drift budget is
 * measured on, while falling back to the captured offset whenever no live clock is
 * available (no video master, paused/seeking master, or a position outside this clip).
 */
export function resolvePlaybackTarget(input: PlaybackTargetInput): number {
  const { liveTimelineSeconds } = input;
  if (liveTimelineSeconds === null || !Number.isFinite(liveTimelineSeconds)) {
    return input.capturedOffsetSeconds;
  }
  const clipStart = input.clipStartSeconds;
  const clipDuration = Math.max(0, input.clipDurationSeconds);
  if (liveTimelineSeconds < clipStart) {
    return input.capturedOffsetSeconds;
  }
  const elapsedIntoClip = Math.min(liveTimelineSeconds - clipStart, clipDuration);
  return input.sourceInSeconds + elapsedIntoClip * (input.speed ?? 1);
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
const DRIFT_SETTLE_SEC = 0.015;
const DRIFT_HARD_SEEK_SEC = 0.25;

/**
 * Corrects playback drift on a playing follower (`<video>` or `<audio>`) without
 * flushing media buffers for moderate drift (`<= 250 ms`), reserving hard seeks
 * (`onHardSeek` or `currentTime`) for large discontinuities (`> 250 ms`).
 */
export function syncPlayingFollowerDrift(
  el: HTMLMediaElement,
  targetOffset: number,
  nowMs: number,
  lastResyncMsRef: { current: number },
  onHardSeek?: ((target: number) => void) | undefined,
  wantedRate = 1,
): void {
  const baseRate = limitRate(wantedRate);
  // Measured in seconds of watching, so the limits mean the same at every speed.
  const drift = (el.currentTime - targetOffset) / baseRate;
  const absDrift = Math.abs(drift);
  if (absDrift <= DRIFT_SETTLE_SEC) {
    if (el.playbackRate !== baseRate) {
      el.playbackRate = baseRate;
    }
    return;
  }
  if (absDrift <= PLAYBACK_DRIFT_RESYNC_SEC) {
    return;
  }
  if (absDrift <= DRIFT_HARD_SEEK_SEC) {
    const desiredRate = limitRate(baseRate * (drift < 0 ? 1.25 : 0.8));
    if (el.playbackRate !== desiredRate) {
      el.playbackRate = desiredRate;
    }
    return;
  }
  if (el.playbackRate !== baseRate) {
    el.playbackRate = baseRate;
  }
  if (nowMs - lastResyncMsRef.current >= PLAYBACK_RESYNC_COOLDOWN_MS) {
    lastResyncMsRef.current = nowMs;
    if (onHardSeek) {
      onHardSeek(targetOffset);
    } else {
      try {
        el.currentTime = targetOffset;
      } catch {
        // Ignore drift-correction seek error.
      }
    }
  }
}

export const syncPlayingAudioDrift = syncPlayingFollowerDrift;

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
  readonly clipStartSeconds: number;
  readonly clipDurationSeconds: number;
  readonly sourceInSeconds: number;
  readonly speed: number;
  readonly playbackRate: number;
  readonly frameIntervalSeconds?: number | undefined;
  readonly isPlaying: boolean;
  readonly upcoming: boolean;
  readonly seekVersion: number;
  readonly seekIntent: SeekIntent;
  readonly readLiveTimelineSeconds?: (() => number | null) | undefined;
  readonly onMediaError?: ((previewUrl: string) => void) | undefined;
}) {
  const {
    enabled,
    isVideo,
    previewUrl,
    mediaOffset,
    clipStartSeconds,
    clipDurationSeconds,
    sourceInSeconds,
    speed,
    playbackRate,
    frameIntervalSeconds,
    isPlaying,
    upcoming,
    seekVersion,
    seekIntent,
    readLiveTimelineSeconds,
    onMediaError,
  } = options;
  const mediaRef = useRef<T | null>(null);
  const lastSeekVersionRef = useRef(seekVersion);
  const lastPlayingRef = useRef(isPlaying);
  const lastResyncMsRef = useRef(-Infinity);
  const offsetRef = useRef(mediaOffset);
  offsetRef.current = mediaOffset;
  const frameSecondsRef = useRef(frameIntervalSeconds);
  frameSecondsRef.current = frameIntervalSeconds;
  const scrubbingRef = useRef(seekIntent === 'scrub');
  scrubbingRef.current = seekIntent === 'scrub';
  const rate = speed * playbackRate;
  const rateRef = useRef(rate);
  rateRef.current = rate;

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
    if (el) setPlaybackRate(el, rateRef.current);
    seekScheduler?.setSource(previewUrl);
    const show =
      el instanceof HTMLVideoElement
        ? hideUntilFrame(
            el,
            () => offsetRef.current,
            () => frameSecondsRef.current,
            () => scrubbingRef.current,
          )
        : undefined;
    return () => {
      show?.();
      seekScheduler?.invalidate();
      if (el) setPlaybackRate(el, 1);
      teardownMediaElement(el);
    };
  }, [enabled, previewUrl, seekScheduler]);

  useEffect(() => {
    if (mediaRef.current) setPlaybackRate(mediaRef.current, rate);
  }, [rate]);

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
            frameIntervalSeconds,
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
      setPlaybackRate(el, rateRef.current);
      el.pause();
    }
  }, [enabled, isVideo, previewUrl, isPlaying, seekScheduler]);

  // Frame-accurate paused/explicit seek + ongoing playback drift correction.
  useEffect(() => {
    const isExplicitSeek = seekVersion !== lastSeekVersionRef.current;
    lastSeekVersionRef.current = seekVersion;
    const wasPlaying = lastPlayingRef.current;
    lastPlayingRef.current = isPlaying;
    const el = mediaRef.current;
    if (!el || !enabled) return;

    if (isPlaying && !isExplicitSeek) {
      // An upcoming clip is only getting its decoder running; there is no position to hold yet.
      if (!upcoming && !el.paused && el.readyState >= 2) {
        const target = clampMediaOffset(
          el,
          resolvePlaybackTarget({
            capturedOffsetSeconds: mediaOffset,
            liveTimelineSeconds: readLiveTimelineSeconds?.() ?? null,
            clipStartSeconds,
            clipDurationSeconds,
            sourceInSeconds,
            speed,
          }),
        );
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (isVideo && seekScheduler) {
          syncPlayingFollowerDrift(
            el,
            target,
            nowMs,
            lastResyncMsRef,
            (seekTarget) => {
              seekScheduler.requestSeek(el as unknown as HTMLVideoElement, seekTarget, {
                intent: 'commit',
                frameIntervalSeconds,
              });
            },
            rate,
          );
        } else {
          syncPlayingFollowerDrift(el, target, nowMs, lastResyncMsRef, undefined, rate);
        }
      }
      return;
    }

    // Pausing keeps the exact decoded frame; do not re-seek to a rounded clock position.
    if (!isPlaying && !isExplicitSeek && wasPlaying) return;

    setPlaybackRate(el, rateRef.current);

    const target = isExplicitSeek ? offsetRef.current : mediaOffset;
    if (isVideo && seekScheduler) {
      const intent: SeekIntent = isExplicitSeek ? seekIntent : 'scrub';
      seekScheduler.requestSeek(el as unknown as HTMLVideoElement, target, {
        intent,
        frameIntervalSeconds,
      });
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
    upcoming,
    mediaOffset,
    clipStartSeconds,
    clipDurationSeconds,
    sourceInSeconds,
    speed,
    rate,
    readLiveTimelineSeconds,
    seekVersion,
    seekIntent,
    previewUrl,
    seekScheduler,
  ]);

  return {
    mediaRef,
    onLoadedMetadata(el: T) {
      setPlaybackRate(el, rateRef.current);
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
  /** The clip starts soon: loaded and waiting at its first frame, unseen and silent. */
  readonly upcoming?: boolean | undefined;
  /** How fast the whole timeline plays (J/K/L); 1 when absent. */
  readonly playbackRate?: number | undefined;
  readonly muted: boolean;
  readonly lowSpecProfile: boolean;
  readonly seekVersion: number;
  readonly seekIntent: SeekIntent;
  readonly zIndex: number;
  /** 0-1, from the clip's volume and any track that lowers it. */
  readonly volume?: number | undefined;
  /** Set for a reframed picture: its place and size on the stage. */
  readonly pictureStyle?: CSSProperties | null | undefined;
  /** Reads the live master timeline position at drift-decision time; null when no media clock is available. */
  readonly readLiveTimelineSeconds?: (() => number | null) | undefined;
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
  upcoming = false,
  playbackRate = 1,
  muted,
  lowSpecProfile,
  seekVersion,
  seekIntent,
  zIndex,
  volume = 1,
  pictureStyle,
  readLiveTimelineSeconds,
  onMediaError,
}: OverlayVisualLayerProps) {
  const isVideo = item.media?.kind === 'video';
  const frameIntervalSeconds =
    isVideo && item.media && item.media.timebaseNumerator > 0 && item.media.timebaseDenominator > 0
      ? item.media.timebaseDenominator / item.media.timebaseNumerator
      : undefined;
  const sync = useSecondaryMediaSync<HTMLVideoElement>({
    enabled: isVideo,
    isVideo: true,
    previewUrl,
    mediaOffset: mediaOffsetOf(item),
    clipStartSeconds: item.startSeconds,
    clipDurationSeconds: item.durationSeconds,
    sourceInSeconds: item.sourceInSeconds,
    speed: item.speed,
    playbackRate,
    frameIntervalSeconds,
    isPlaying,
    upcoming,
    seekVersion,
    seekIntent,
    readLiveTimelineSeconds,
    onMediaError,
  });

  useEffect(() => {
    setMediaGain(sync.mediaRef.current, volume);
  }, [volume, previewUrl]);

  const layerStyle: CSSProperties = { ...pictureStyle, zIndex };

  if (item.media?.kind === 'image') {
    return (
      <img
        decoding="sync"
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
      data-preview-upcoming={upcoming ? 'true' : undefined}
      data-hidden={item.trackHidden ? 'true' : undefined}
      data-transparent={item.media?.transparent ? 'true' : undefined}
      src={previewUrl}
      crossOrigin="anonymous"
      muted={muted || item.trackMuted || upcoming}
      playsInline
      preload={lowSpecProfile && !upcoming ? 'metadata' : 'auto'}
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
  /** The clip starts soon: loaded and waiting at its first frame, unseen and silent. */
  readonly upcoming?: boolean | undefined;
  /** How fast the whole timeline plays (J/K/L); 1 when absent. */
  readonly playbackRate?: number | undefined;
  readonly muted: boolean;
  readonly lowSpecProfile: boolean;
  readonly seekVersion: number;
  readonly seekIntent: SeekIntent;
  readonly volume?: number | undefined;
  /** Reads the live master timeline position at drift-decision time; null when no media clock is available. */
  readonly readLiveTimelineSeconds?: (() => number | null) | undefined;
  readonly onMediaError?: ((previewUrl: string) => void) | undefined;
}

/**
 * Secondary audio-track element mixed alongside the primary audio/video tracks.
 * Mounted only when multiple audio-track clips overlap at the playhead.
 */
export function ExtraAudioLayer({
  item,
  previewUrl,
  isPlaying,
  upcoming = false,
  playbackRate = 1,
  muted,
  lowSpecProfile,
  seekVersion,
  seekIntent,
  volume = 1,
  readLiveTimelineSeconds,
  onMediaError,
}: ExtraAudioLayerProps) {
  const sync = useSecondaryMediaSync<HTMLAudioElement>({
    enabled: true,
    isVideo: false,
    previewUrl,
    mediaOffset: mediaOffsetOf(item),
    clipStartSeconds: item.startSeconds,
    clipDurationSeconds: item.durationSeconds,
    sourceInSeconds: item.sourceInSeconds,
    speed: item.speed,
    playbackRate,
    isPlaying,
    upcoming,
    seekVersion,
    seekIntent,
    readLiveTimelineSeconds,
    onMediaError,
  });

  useEffect(() => {
    setMediaGain(sync.mediaRef.current, volume);
  }, [volume, previewUrl]);

  return (
    <audio
      key={previewUrl}
      ref={sync.mediaRef}
      data-preview-audio-layer="extra"
      data-clip-id={item.clip.id}
      data-preview-upcoming={upcoming ? 'true' : undefined}
      src={previewUrl}
      crossOrigin="anonymous"
      muted={muted || item.trackMuted || upcoming}
      preload={lowSpecProfile && !upcoming ? 'metadata' : 'auto'}
      onPlay={resumeSharedAudioContext}
      onLoadedMetadata={(event) => sync.onLoadedMetadata(event.currentTarget)}
      onError={() => sync.onError()}
    />
  );
}
