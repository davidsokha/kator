import { useEffect, useRef, type CSSProperties } from 'react';
import { resumeSharedAudioContext } from './AudioLevelMeter.js';
import type { SeekIntent } from './preview-seek-scheduler.js';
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

function clampLayerOffset(mediaEl: HTMLMediaElement, offsetSeconds: number): number {
  const clamped = Math.max(0, offsetSeconds);
  if (Number.isFinite(mediaEl.duration) && mediaEl.duration > 0) {
    return Math.min(clamped, Math.max(0, mediaEl.duration - 0.05));
  }
  return clamped;
}

function playExtraMedia(mediaEl: HTMLMediaElement, onAutoplayMuted?: () => void) {
  resumeSharedAudioContext();
  void mediaEl.play().catch((err: unknown) => {
    if (err instanceof DOMException && err.name === 'NotAllowedError' && !mediaEl.muted) {
      mediaEl.muted = true;
      onAutoplayMuted?.();
      void mediaEl.play().catch(() => {});
    }
  });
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
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSeekVersionRef = useRef(seekVersion);
  const mediaOffset = item.sourceInSeconds + item.offsetSeconds;
  const offsetRef = useRef(mediaOffset);
  offsetRef.current = mediaOffset;

  const isVideo = item.media?.kind === 'video';

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !isVideo) return;
    const targetOffset = clampLayerOffset(video, offsetRef.current);
    if (isPlaying) {
      if (video.readyState >= 1 && Math.abs(video.currentTime - targetOffset) > 0.15) {
        try {
          video.currentTime = targetOffset;
        } catch {
          // Ignore seek before metadata loads.
        }
      }
      if (video.paused) {
        playExtraMedia(video);
      }
    } else {
      video.pause();
    }
  }, [previewUrl, isVideo, isPlaying]);

  useEffect(() => {
    const isExplicitSeek = seekVersion !== lastSeekVersionRef.current;
    lastSeekVersionRef.current = seekVersion;
    const video = videoRef.current;
    if (!video || !isVideo) return;
    if (isPlaying && !isExplicitSeek) return;
    if (seekIntent === 'scrub' && !isExplicitSeek) return;
    if (video.readyState >= 1) {
      const targetOffset = clampLayerOffset(
        video,
        isExplicitSeek ? offsetRef.current : mediaOffset,
      );
      if (Math.abs(video.currentTime - targetOffset) > 0.05) {
        try {
          video.currentTime = targetOffset;
        } catch {
          // Ignore seek error.
        }
      }
    }
  }, [isPlaying, mediaOffset, seekVersion, seekIntent, previewUrl, isVideo]);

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
      ref={videoRef}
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
      onLoadedMetadata={(event) => {
        const video = event.currentTarget;
        const targetOffset = clampLayerOffset(video, offsetRef.current);
        if (Math.abs(video.currentTime - targetOffset) > 0.05) {
          try {
            video.currentTime = targetOffset;
          } catch {
            // Ignore seek error.
          }
        }
        if (isPlaying && video.paused) {
          playExtraMedia(video);
        }
      }}
      onError={() => onMediaError(previewUrl)}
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
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastSeekVersionRef = useRef(seekVersion);
  const mediaOffset = item.sourceInSeconds + item.offsetSeconds;
  const offsetRef = useRef(mediaOffset);
  offsetRef.current = mediaOffset;

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const targetOffset = clampLayerOffset(audio, offsetRef.current);
    if (isPlaying) {
      if (audio.readyState >= 1 && Math.abs(audio.currentTime - targetOffset) > 0.15) {
        try {
          audio.currentTime = targetOffset;
        } catch {
          // Ignore seek before metadata loads.
        }
      }
      if (audio.paused) {
        playExtraMedia(audio);
      }
    } else {
      audio.pause();
    }
  }, [previewUrl, isPlaying]);

  useEffect(() => {
    const isExplicitSeek = seekVersion !== lastSeekVersionRef.current;
    lastSeekVersionRef.current = seekVersion;
    const audio = audioRef.current;
    if (!audio) return;
    if (seekIntent === 'scrub') return;
    if (isPlaying && !isExplicitSeek) return;
    if (audio.readyState >= 1) {
      const targetOffset = clampLayerOffset(
        audio,
        isExplicitSeek ? offsetRef.current : mediaOffset,
      );
      if (Math.abs(audio.currentTime - targetOffset) > 0.05) {
        try {
          audio.currentTime = targetOffset;
        } catch {
          // Ignore seek error.
        }
      }
    }
  }, [isPlaying, mediaOffset, seekVersion, seekIntent, previewUrl]);

  return (
    <audio
      key={previewUrl}
      ref={audioRef}
      data-preview-audio-layer="extra"
      data-clip-id={item.clip.id}
      src={previewUrl}
      crossOrigin="anonymous"
      muted={muted || item.trackMuted}
      preload={lowSpecProfile ? 'metadata' : 'auto'}
      onPlay={resumeSharedAudioContext}
      onLoadedMetadata={(event) => {
        const audio = event.currentTarget;
        const targetOffset = clampLayerOffset(audio, offsetRef.current);
        if (Math.abs(audio.currentTime - targetOffset) > 0.05) {
          try {
            audio.currentTime = targetOffset;
          } catch {
            // Ignore seek error.
          }
        }
        if (isPlaying && audio.paused) {
          playExtraMedia(audio);
        }
      }}
    />
  );
}
