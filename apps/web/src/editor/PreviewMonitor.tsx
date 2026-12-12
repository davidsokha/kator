import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds, secondsToRationalTime } from '@kator/core';
import {
  AlertTriangleIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  StepBackIcon,
  StepForwardIcon,
  VolumeIcon,
  VolumeXIcon,
} from '../ui/icons.js';
import { Button, Select, StatusBadge, type SelectOption } from '../ui/primitives.js';
import { resumeSharedAudioContext } from './AudioLevelMeter.js';
import {
  ExtraAudioLayer,
  OverlayVisualLayer,
  PLAYBACK_DRIFT_RESYNC_SEC,
  clampMediaOffset,
  playMediaWithAutoplayFallback,
  syncPlayingAudioDrift,
  type ActivePreviewClip,
} from './PreviewLayers.js';
import {
  TemplateOverlays,
  activeTemplates,
  compositionZOrder,
  type TemplateImageLoader,
} from './template-overlay.js';
import {
  ContactSheetCache,
  deriveContactSheetUrl,
  deriveProxyUrl,
  resolveContactSheetTile,
  type ContactSheetDescriptor,
} from './contact-sheet.js';
import {
  PreviewSeekScheduler,
  teardownMediaElement,
  type SeekIntent,
} from './preview-seek-scheduler.js';
import {
  formatTimebaseLabel,
  formatTimecode,
  type MediaItemView,
  type PreviewZoomMode,
  type TimelineClipView,
  type WorkspaceProjectView,
  clipCoversTime,
  stageOf,
} from './workspace-store.js';

export interface PreviewMonitorProps {
  readonly project: WorkspaceProjectView | null;
  readonly playhead: RationalTime;
  readonly projectDuration: RationalTime;
  readonly isPlaying: boolean;
  readonly zoom: PreviewZoomMode;
  readonly seekVersion?: number | undefined;
  readonly seekIntent?: SeekIntent | undefined;
  /** Low-spec profile (default true in Phase 0): disables speculative preload and uses metadata preload. */
  readonly lowSpecProfile?: boolean | undefined;
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (frames: number) => void;
  readonly onSeekTime: (time: RationalTime) => void;
  readonly onJumpStart: () => void;
  readonly onJumpEnd: () => void;
  readonly onZoomChange: (zoom: PreviewZoomMode) => void;
  readonly onPlaybackTick?: ((time: RationalTime) => void) | undefined;
  readonly onPlaybackStop?: (() => void) | undefined;
  readonly onVideoElementChange?: ((element: HTMLVideoElement | null) => void) | undefined;
  readonly onAudioElementChange?: ((element: HTMLAudioElement | null) => void) | undefined;
  readonly onMutedChange?: ((muted: boolean) => void) | undefined;
  /** Fetches template PNGs; without it templates show as pending. */
  readonly loadTemplateImage?: TemplateImageLoader | undefined;
}

const COORDINATED_START_TIMEOUT_MS = 500;

function isMediaElementReadyForStart(el: HTMLMediaElement): boolean {
  if (Boolean(el.error)) return true;
  return el.readyState >= 2 && !el.seeking;
}

function getStageMediaElements(stage: HTMLElement | null): HTMLMediaElement[] {
  if (!stage) return [];
  return Array.from(stage.querySelectorAll<HTMLMediaElement>('video, audio'));
}

const ZOOM_OPTIONS: readonly SelectOption<PreviewZoomMode>[] = [
  { value: 'fit', label: 'Fit' },
  { value: '25%', label: '25%' },
  { value: '50%', label: '50%' },
  { value: '100%', label: '100% (actual size)' },
  { value: '200%', label: '200%' },
];

/** Stage pixels per screen pixel for each fixed zoom; Fit sizes to the monitor instead. */
const ZOOM_SCALE: Record<Exclude<PreviewZoomMode, 'fit'>, number> = {
  '25%': 0.25,
  '50%': 0.5,
  '100%': 1,
  '200%': 2,
};

function findActiveClipsOnTrackKind(
  project: WorkspaceProjectView | null,
  playhead: RationalTime,
  playheadSeconds: number,
  trackKind: 'video' | 'audio',
): ActivePreviewClip[] {
  if (!project) return [];
  const mediaById = new Map(project.media.map((item) => [item.id, item]));
  const trackOrder = new Map<string, number>();
  const trackById = new Map<string, (typeof project.tracks)[number]>();
  project.tracks.forEach((track, index) => {
    if (track.kind === trackKind) {
      trackOrder.set(track.id, index);
      trackById.set(track.id, track);
    }
  });
  // Template clips are drawn by the template layer, never played as media.
  const matchingClips = project.clips
    .map((clip, clipIndex) => ({ clip, clipIndex, trackIdx: trackOrder.get(clip.trackId) }))
    .filter(
      (entry): entry is { clip: TimelineClipView; clipIndex: number; trackIdx: number } =>
        entry.trackIdx !== undefined && !entry.clip.template,
    )
    .sort((a, b) => a.trackIdx - b.trackIdx || a.clipIndex - b.clipIndex);

  const active: ActivePreviewClip[] = [];
  for (const { clip } of matchingClips) {
    if (!clipCoversTime(clip, playhead)) continue;
    const startSec = rationalTimeToSeconds(clip.startTime);
    const durSec = rationalTimeToSeconds(clip.durationTime);
    const track = trackById.get(clip.trackId);
    active.push({
      clip,
      media: mediaById.get(clip.mediaId),
      offsetSeconds: Math.max(0, playheadSeconds - startSec),
      startSeconds: startSec,
      durationSeconds: durSec,
      sourceInSeconds: clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0,
      trackHidden: Boolean(track?.hidden),
      trackMuted: Boolean(track?.muted),
    });
  }
  return active;
}

function resolveClipPreviewUrl(
  media: MediaItemView | undefined,
  missing: boolean | undefined,
  lowSpecProfile: boolean,
  failedProxyUrls: ReadonlySet<string>,
): {
  originalUrl: string | undefined;
  candidateProxyUrl: string | undefined;
  previewUrl: string | undefined;
  usingProxy: boolean;
} {
  const originalUrl = !missing ? media?.previewUrl : undefined;
  const candidateProxyUrl =
    lowSpecProfile && media?.kind === 'video' ? deriveProxyUrl(originalUrl) : undefined;
  const usingProxy = Boolean(candidateProxyUrl && !failedProxyUrls.has(candidateProxyUrl));
  return {
    originalUrl,
    candidateProxyUrl,
    previewUrl: usingProxy ? candidateProxyUrl : originalUrl,
    usingProxy,
  };
}

/** Neutral-surround preview monitor with playable video, scrub bar, transport controls, and rational timecode. */
export function PreviewMonitor({
  project,
  playhead,
  projectDuration,
  isPlaying,
  zoom,
  seekVersion = 0,
  seekIntent = 'commit',
  lowSpecProfile = true,
  onTogglePlay,
  onStepFrames,
  onSeekTime,
  onJumpStart,
  onJumpEnd,
  onZoomChange,
  onPlaybackTick,
  onPlaybackStop,
  onVideoElementChange,
  onAudioElementChange,
  onMutedChange,
  loadTemplateImage,
}: PreviewMonitorProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const startGenerationRef = useRef(0);
  const lastSeekVersionRef = useRef(seekVersion);
  const lastAudioSeekVersionRef = useRef(seekVersion);
  const seekSchedulerRef = useRef<PreviewSeekScheduler | null>(null);
  if (seekSchedulerRef.current === null) {
    seekSchedulerRef.current = new PreviewSeekScheduler();
  }
  const seekScheduler = seekSchedulerRef.current;
  const contactSheetCacheRef = useRef<ContactSheetCache | null>(null);
  if (contactSheetCacheRef.current === null) {
    contactSheetCacheRef.current = new ContactSheetCache(8);
  }
  const contactSheetCache = contactSheetCacheRef.current;
  const [muted, setMuted] = useState(false);
  // The source URL that last failed to load. A new URL (for example a fresh grant) clears it.
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  // Track proxy URLs that failed (e.g. unsupported VFR or 503) so we fall back cleanly to original.
  const [failedProxyUrls, setFailedProxyUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [activeContactSheet, setActiveContactSheet] = useState<ContactSheetDescriptor | null>(null);
  const [loadedSheetUrls, setLoadedSheetUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [awaitingCommittedFrame, setAwaitingCommittedFrame] = useState(false);
  const [primaryBuffering, setPrimaryBuffering] = useState(false);
  const [coordinatedStartReady, setCoordinatedStartReady] = useState(false);
  const lastAudioResyncMsRef = useRef(-Infinity);
  const latestSeekVersionRef = useRef(seekVersion);
  latestSeekVersionRef.current = seekVersion;
  const lastScrubOverlayRef = useRef<{
    readonly tile: ReturnType<typeof resolveContactSheetTile>;
    readonly sheet: ContactSheetDescriptor;
  } | null>(null);
  const stableVideoUrlRef = useRef<string | undefined>(undefined);
  const commitClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset bounded failed-proxy cache and contact-sheet cache when switching projects.
  const currentProjectId = project?.projectId ?? null;
  useEffect(() => {
    setFailedProxyUrls(new Set());
    setLoadedSheetUrls(new Set());
    contactSheetCache.clear();
    setActiveContactSheet(null);
    setAwaitingCommittedFrame(false);
    lastScrubOverlayRef.current = null;
    stableVideoUrlRef.current = undefined;
  }, [currentProjectId, contactSheetCache]);
  const timecode = formatTimecode(playhead);
  // Export draws only the template over an empty stage, so the monitor's placeholder text
  // is left out while one is on screen; it would show through translucent plates.
  const templateOnScreen = project ? activeTemplates(project, playhead).length > 0 : false;
  const durationTimecode = formatTimecode(projectDuration);
  const playheadSeconds = Math.max(0, rationalTimeToSeconds(playhead));
  const durationSeconds = Math.max(0, rationalTimeToSeconds(projectDuration));
  const stage = stageOf(project);
  const fpsNumerator = project?.fpsNumerator ?? 30000;
  const fpsDenominator = project?.fpsDenominator ?? 1001;
  const frameStep = fpsDenominator / fpsNumerator;
  const fpsLabel = project
    ? formatTimebaseLabel(project.fpsNumerator, project.fpsDenominator)
    : 'No timebase';

  const activeVisualClips = findActiveClipsOnTrackKind(project, playhead, playheadSeconds, 'video');
  const zOrder = project ? compositionZOrder(project, playhead) : undefined;
  const active = activeVisualClips[0] ?? null;
  const primaryZIndex = active ? (zOrder?.get(active.clip.id) ?? 0) : 0;
  const extraVisualClips = activeVisualClips.slice(1);
  const {
    originalUrl: activeOriginalUrl,
    candidateProxyUrl,
    previewUrl: activePreviewUrl,
    usingProxy,
  } = resolveClipPreviewUrl(active?.media, active?.clip.missing, lowSpecProfile, failedProxyUrls);
  const mediaFailed = Boolean(activePreviewUrl && failedPreviewUrl === activePreviewUrl);
  const isVideoClip = Boolean(activePreviewUrl && !mediaFailed && active?.media?.kind === 'video');
  const activeClipStartSec = active?.startSeconds ?? 0;
  const activeClipDurSec = active?.durationSeconds ?? 0;
  const activeSourceInSec = active?.sourceInSeconds ?? 0;
  // Position inside the media file, not inside the clip: the media time the video element uses.
  const activeOffset = activeSourceInSec + (active?.offsetSeconds ?? 0);
  const activeClipId = active?.clip.id ?? null;
  // Warm only the next video when not on the low-spec profile, using the same scoped media grant.
  // On the low-spec profile (Gate 6 / PERF-02), speculative next-clip preloading is disabled.
  const nextVideoUrl = lowSpecProfile
    ? undefined
    : project?.clips
        .filter((clip) => {
          const track = project.tracks.find((item) => item.id === clip.trackId);
          return (
            track?.kind === 'video' &&
            !clip.missing &&
            rationalTimeToSeconds(clip.startTime) > activeClipStartSec
          );
        })
        .sort((a, b) => rationalTimeToSeconds(a.startTime) - rationalTimeToSeconds(b.startTime))
        .map((clip) => project.media.find((media) => media.id === clip.mediaId))
        .find((media) => media?.kind === 'video' && media.previewUrl !== activePreviewUrl)
        ?.previewUrl;

  const pictureHidden = Boolean(active?.trackHidden);
  const videoMuted = muted || Boolean(active?.trackMuted);

  const activeAudioClips = findActiveClipsOnTrackKind(project, playhead, playheadSeconds, 'audio');
  const activeAudio = activeAudioClips[0] ?? null;
  const extraAudioClips = activeAudioClips.slice(1);
  const audioMuted = muted || Boolean(activeAudio?.trackMuted);
  const activeAudioUrl =
    activeAudio && !activeAudio.clip.missing ? activeAudio.media?.previewUrl : undefined;
  const isAudioClip = Boolean(
    activeAudioUrl && failedPreviewUrl !== activeAudioUrl && activeAudio?.media?.kind === 'audio',
  );
  const activeAudioOffset = (activeAudio?.sourceInSeconds ?? 0) + (activeAudio?.offsetSeconds ?? 0);
  const activeAudioId = activeAudio?.clip.id ?? null;
  const transportDisabled = !project || durationSeconds <= 0;

  const offsetRef = useRef(activeOffset);
  offsetRef.current = activeOffset;
  const audioOffsetRef = useRef(activeAudioOffset);
  audioOffsetRef.current = activeAudioOffset;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const onPlaybackTickRef = useRef(onPlaybackTick);
  onPlaybackTickRef.current = onPlaybackTick;
  const onPlaybackStopRef = useRef(onPlaybackStop);
  onPlaybackStopRef.current = onPlaybackStop;

  useEffect(() => {
    onVideoElementChange?.(isVideoClip ? videoRef.current : null);
    return () => {
      onVideoElementChange?.(null);
    };
  }, [activePreviewUrl, isVideoClip, onVideoElementChange]);

  useEffect(() => {
    onAudioElementChange?.(isAudioClip ? audioRef.current : null);
    return () => {
      onAudioElementChange?.(null);
    };
  }, [activeAudioUrl, isAudioClip, onAudioElementChange]);

  useEffect(() => {
    onMutedChange?.(muted);
  }, [muted, onMutedChange]);

  // Nothing can drive the playhead while the active clip's media is unavailable, so stop
  // playback rather than leave the transport showing "playing" with a frozen clock.
  useEffect(() => {
    if (isPlaying && mediaFailed) onPlaybackStopRef.current?.();
  }, [isPlaying, mediaFailed]);

  function handleMediaError() {
    seekScheduler.onError();
    if (usingProxy && candidateProxyUrl) {
      // Controlled fallback to original media when proxy is unavailable or refused (e.g. VFR).
      setFailedProxyUrls((prev) => {
        if (prev.has(candidateProxyUrl)) return prev;
        const next = new Set(prev);
        if (next.size >= 64) {
          const oldest = next.values().next().value;
          if (oldest !== undefined) next.delete(oldest);
        }
        next.add(candidateProxyUrl);
        return next;
      });
      return;
    }
    setAwaitingCommittedFrame(false);
    if (activePreviewUrl) setFailedPreviewUrl(activePreviewUrl);
  }

  function playMediaElement(mediaEl: HTMLMediaElement) {
    playMediaWithAutoplayFallback(mediaEl, () => setMuted(true));
  }

  function advanceToNextClipOrStop() {
    const nextSec = Math.min(durationSeconds, activeClipStartSec + activeClipDurSec + 0.001);
    if (nextSec >= durationSeconds) {
      onPlaybackTickRef.current?.(projectDuration);
      onPlaybackStopRef.current?.();
      return;
    }
    onPlaybackTickRef.current?.(
      secondsToRationalTime(nextSec, fpsNumerator, fpsDenominator, 'round'),
    );
  }

  const activeVideoFrameIntervalSeconds =
    active?.media?.kind === 'video' &&
    active.media.timebaseNumerator > 0 &&
    active.media.timebaseDenominator > 0
      ? active.media.timebaseDenominator / active.media.timebaseNumerator
      : undefined;

  function requestVideoSeek(
    video: HTMLVideoElement,
    rawOffset: number,
    intent: SeekIntent = 'commit',
  ) {
    seekScheduler.requestSeek(video, rawOffset, {
      intent,
      frameIntervalSeconds: activeVideoFrameIntervalSeconds,
    });
  }

  // Lazily load bounded contact-sheet metadata for the active video asset on low profile.
  // Keyed by activeOriginalUrl (includes projectId, assetId, and grant) and aborted on cleanup.
  const activeMediaId = active?.media?.id;
  useEffect(() => {
    if (
      !lowSpecProfile ||
      !activeMediaId ||
      !activeOriginalUrl ||
      active?.media?.kind !== 'video'
    ) {
      setActiveContactSheet(null);
      return undefined;
    }
    const cached = contactSheetCache.get(activeOriginalUrl);
    if (cached) {
      setActiveContactSheet(cached);
      return undefined;
    }
    const metaUrl = deriveContactSheetUrl(activeOriginalUrl, true);
    const imageUrl = deriveContactSheetUrl(activeOriginalUrl, false);
    if (!metaUrl || !imageUrl || typeof fetch !== 'function') {
      setActiveContactSheet(null);
      return undefined;
    }
    const ac = new AbortController();
    void fetch(metaUrl, { signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as {
          intervalSeconds?: number;
          cols?: number;
          rows?: number;
          tileWidth?: number;
          tileHeight?: number;
          frameCount?: number;
        };
      })
      .then((meta) => {
        if (
          ac.signal.aborted ||
          !meta ||
          !meta.cols ||
          !meta.rows ||
          !meta.tileWidth ||
          !meta.tileHeight
        ) {
          return;
        }
        const descriptor: ContactSheetDescriptor = {
          assetId: activeOriginalUrl,
          imageUrl,
          intervalSeconds: meta.intervalSeconds ?? 1,
          cols: meta.cols,
          rows: meta.rows,
          tileWidth: meta.tileWidth,
          tileHeight: meta.tileHeight,
          frameCount: meta.frameCount ?? meta.cols * meta.rows,
        };
        contactSheetCache.set(descriptor);
        setActiveContactSheet(descriptor);
      })
      .catch(() => {});
    return () => {
      ac.abort();
    };
  }, [lowSpecProfile, activeMediaId, activeOriginalUrl, active?.media?.kind, contactSheetCache]);

  // Preload contact-sheet image so video decoding is only suppressed once the sheet is actually ready.
  useEffect(() => {
    const imageUrl = activeContactSheet?.imageUrl;
    if (!imageUrl || loadedSheetUrls.has(imageUrl) || typeof Image === 'undefined')
      return undefined;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setLoadedSheetUrls((prev) => {
        if (prev.has(imageUrl)) return prev;
        const next = new Set(prev);
        if (next.size >= 16) {
          const oldest = next.values().next().value;
          if (oldest !== undefined) next.delete(oldest);
        }
        next.add(imageUrl);
        return next;
      });
    };
    img.src = imageUrl;
    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
    };
  }, [activeContactSheet?.imageUrl, loadedSheetUrls]);

  const activeScrubTile =
    lowSpecProfile &&
    seekIntent === 'scrub' &&
    !isPlaying &&
    activeContactSheet &&
    activeContactSheet.assetId === activeOriginalUrl &&
    loadedSheetUrls.has(activeContactSheet.imageUrl)
      ? resolveContactSheetTile(activeContactSheet, activeOffset)
      : null;

  if (activeScrubTile && activeContactSheet) {
    lastScrubOverlayRef.current = { tile: activeScrubTile, sheet: activeContactSheet };
  }

  // Keep the mounted video source URL stable while scrubbing with an active contact-sheet tile
  // so cross-asset dragging does not remount <video> across every clip boundary.
  if (!activeScrubTile || !stableVideoUrlRef.current) {
    stableVideoUrlRef.current = activePreviewUrl;
  }
  const mountedVideoUrl = activeScrubTile ? stableVideoUrlRef.current : activePreviewUrl;

  // Keep the approximate overlay visible across the scrub->commit transition until the
  // committed frame is presented (or a 1.5 s safety timeout expires).
  useEffect(() => {
    if (activeScrubTile) {
      if (commitClearTimerRef.current !== null) {
        clearTimeout(commitClearTimerRef.current);
        commitClearTimerRef.current = null;
      }
      setAwaitingCommittedFrame(true);
      return undefined;
    }
    if (awaitingCommittedFrame) {
      commitClearTimerRef.current = setTimeout(() => {
        commitClearTimerRef.current = null;
        setAwaitingCommittedFrame(false);
      }, 1500);
      return () => {
        if (commitClearTimerRef.current !== null) {
          clearTimeout(commitClearTimerRef.current);
          commitClearTimerRef.current = null;
        }
      };
    }
    return undefined;
  }, [activeScrubTile, awaitingCommittedFrame]);

  const displayedScrubOverlay =
    activeScrubTile && activeContactSheet
      ? { tile: activeScrubTile, sheet: activeContactSheet }
      : awaitingCommittedFrame
        ? lastScrubOverlayRef.current
        : null;

  // Coordinate source generation and explicit media teardown strictly on the actual mountedVideoUrl
  // so cross-asset scrubbing with a ready contact sheet never tears down the still-mounted video.
  useEffect(() => {
    seekScheduler.setSource(mountedVideoUrl);
    const video = videoRef.current;
    if (video && mountedVideoUrl && video.getAttribute('src') !== mountedVideoUrl) {
      video.src = mountedVideoUrl;
    }
    return () => {
      seekScheduler.invalidate();
      teardownMediaElement(video);
    };
  }, [mountedVideoUrl, seekScheduler]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio && activeAudioUrl && audio.getAttribute('src') !== activeAudioUrl) {
      audio.src = activeAudioUrl;
    }
    return () => {
      teardownMediaElement(audio);
    };
  }, [activeAudioUrl]);

  const activeFollowerUrls: string[] = [];
  for (const layer of extraVisualClips) {
    if (layer.clip.missing || layer.media?.kind !== 'video') continue;
    const url = resolveClipPreviewUrl(
      layer.media,
      layer.clip.missing,
      lowSpecProfile,
      failedProxyUrls,
    ).previewUrl;
    if (url) {
      activeFollowerUrls.push(`v:${layer.clip.id}:${url}`);
    }
  }
  if (isAudioClip && activeAudioUrl) {
    activeFollowerUrls.push(`a0:${activeAudioId ?? ''}:${activeAudioUrl}`);
  }
  for (const audioItem of extraAudioClips) {
    if (audioItem.clip.missing || audioItem.media?.kind !== 'audio') continue;
    const url = audioItem.media?.previewUrl;
    if (url) {
      activeFollowerUrls.push(`a:${audioItem.clip.id}:${url}`);
    }
  }
  const hasActiveFollowerMedia = activeFollowerUrls.length > 0;
  const activeFollowerMembershipKey = activeFollowerUrls.join('|');
  const requiresCoordinatedStart = isPlaying && isVideoClip && hasActiveFollowerMedia;
  const masterPlaying = isPlaying && (!requiresCoordinatedStart || coordinatedStartReady);

  useEffect(() => {
    startGenerationRef.current += 1;
    setCoordinatedStartReady(false);
  }, [
    isPlaying,
    requiresCoordinatedStart,
    activePreviewUrl,
    activeFollowerMembershipKey,
    currentProjectId,
  ]);

  useEffect(() => {
    if (!requiresCoordinatedStart || coordinatedStartReady) return;
    const gen = ++startGenerationRef.current;
    const elements = getStageMediaElements(stageRef.current);
    const pending = elements.filter((el) => !isMediaElementReadyForStart(el));
    if (pending.length === 0) {
      setCoordinatedStartReady(true);
      return;
    }

    let settled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      for (const el of pending) {
        el.removeEventListener('canplay', onMediaEvent);
        el.removeEventListener('loadeddata', onMediaEvent);
        el.removeEventListener('seeked', onMediaEvent);
        el.removeEventListener('error', onMediaEvent);
      }
    };

    const complete = () => {
      if (settled || startGenerationRef.current !== gen) return;
      settled = true;
      cleanup();
      setCoordinatedStartReady(true);
    };

    function onMediaEvent() {
      if (settled || startGenerationRef.current !== gen) return;
      if (pending.every(isMediaElementReadyForStart)) {
        complete();
      }
    }

    for (const el of pending) {
      el.addEventListener('canplay', onMediaEvent);
      el.addEventListener('loadeddata', onMediaEvent);
      el.addEventListener('seeked', onMediaEvent);
      el.addEventListener('error', onMediaEvent);
    }

    timerId = setTimeout(complete, COORDINATED_START_TIMEOUT_MS);

    return () => {
      settled = true;
      startGenerationRef.current += 1;
      cleanup();
    };
  }, [
    requiresCoordinatedStart,
    coordinatedStartReady,
    activePreviewUrl,
    activeFollowerMembershipKey,
    currentProjectId,
    seekVersion,
  ]);

  // 1. Mount / Play-Pause effect: never depends on activeOffset so playback never micro-seeks.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip) return;
    const targetOffset = clampMediaOffset(video, offsetRef.current);
    if (masterPlaying) {
      if (video.readyState >= 1 && Math.abs(video.currentTime - targetOffset) > 0.1) {
        requestVideoSeek(video, targetOffset);
      }
      if (video.paused) {
        playMediaElement(video);
      }
    } else {
      video.pause();
    }
  }, [activePreviewUrl, isVideoClip, masterPlaying]);

  // 1b. Moving to another clip of the same file keeps the same video element. If that clip does
  // not continue exactly where the last one stopped (after a trim, or out of order), seek to it.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip || !masterPlaying) return;
    if (video.readyState >= 1 && Math.abs(video.currentTime - offsetRef.current) > 0.1) {
      requestVideoSeek(video, offsetRef.current);
    }
  }, [activeClipId]);

  const followersPlaying = masterPlaying && !(isVideoClip && primaryBuffering);

  useEffect(() => {
    if (!isPlaying || !isVideoClip) {
      setPrimaryBuffering(false);
    }
  }, [isPlaying, isVideoClip]);

  // 1c. Sync active audio-track clip (<audio>) Play/Pause without depending on activeAudioOffset.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !activeAudioUrl || !isAudioClip) return;
    const targetOffset = clampMediaOffset(audio, audioOffsetRef.current);
    if (followersPlaying) {
      if (audio.readyState >= 1 && Math.abs(audio.currentTime - targetOffset) > 0.15) {
        try {
          audio.currentTime = targetOffset;
        } catch {
          // Ignore seek before metadata loads.
        }
      }
      if (audio.paused) {
        playMediaElement(audio);
      }
    } else {
      if (audio.playbackRate !== 1) {
        audio.playbackRate = 1;
      }
      audio.pause();
    }
  }, [activeAudioUrl, isAudioClip, followersPlaying]);

  // 1d. Re-align <audio> when moving between trimmed clips referencing the same audio asset.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !activeAudioUrl || !isAudioClip || !followersPlaying) return;
    const targetOffset = clampMediaOffset(audio, audioOffsetRef.current);
    if (audio.readyState >= 1 && Math.abs(audio.currentTime - targetOffset) > 0.15) {
      try {
        audio.currentTime = targetOffset;
      } catch {
        // Ignore seek error.
      }
    }
  }, [activeAudioId]);

  // 2. Unified video seek effect (explicit user seeks + paused scrub sync).
  // Uses explicit SeekIntent ('scrub' vs 'commit') rather than inferring from seekVersion:
  // - While playing, only explicit seekVersion changes seek (never playback-clock ticks).
  // - While paused with an active contact-sheet scrub overlay, suppress video decoding completely;
  //   on 'commit' (pointer release), flush the exact target immediately.
  useEffect(() => {
    const isExplicitSeek = seekVersion !== lastSeekVersionRef.current;
    lastSeekVersionRef.current = seekVersion;
    const video = videoRef.current;
    if (!video || !activePreviewUrl || !isVideoClip) return;
    if (isPlaying && !isExplicitSeek) return;
    if (activeScrubTile !== null) return;
    const intent: SeekIntent = isExplicitSeek ? seekIntent : 'scrub';
    requestVideoSeek(video, isExplicitSeek ? offsetRef.current : activeOffset, intent);
  }, [
    isPlaying,
    activeOffset,
    seekVersion,
    seekIntent,
    activePreviewUrl,
    isVideoClip,
    activeScrubTile,
  ]);

  // 2b. Unified audio seek effect: skips direct currentTime writes during 'scrub' drag;
  // during playback, re-aligns only when a real playing element drifts > 60 ms (with 400 ms cooldown).
  useEffect(() => {
    const isExplicitSeek = seekVersion !== lastAudioSeekVersionRef.current;
    lastAudioSeekVersionRef.current = seekVersion;
    const audio = audioRef.current;
    if (!audio || !activeAudioUrl || !isAudioClip) return;
    if (isPlaying && !isExplicitSeek) {
      if (!audio.paused && audio.readyState >= 2) {
        const targetOffset = clampMediaOffset(audio, activeAudioOffset);
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        syncPlayingAudioDrift(audio, targetOffset, nowMs, lastAudioResyncMsRef);
      }
      return;
    }
    if (seekIntent === 'scrub' && !isExplicitSeek) return;
    if (audio.playbackRate !== 1) {
      audio.playbackRate = 1;
    }
    if (audio.readyState >= 1) {
      const targetOffset = clampMediaOffset(
        audio,
        isExplicitSeek ? audioOffsetRef.current : activeAudioOffset,
      );
      if (Math.abs(audio.currentTime - targetOffset) > 0.001) {
        try {
          audio.currentTime = targetOffset;
        } catch {
          // Ignore seek error.
        }
      }
    }
  }, [isPlaying, activeAudioOffset, seekVersion, seekIntent, activeAudioUrl, isAudioClip]);

  // 4. Master-clock rAF loop: while playing a video clip, drive timeline playhead from video.currentTime.
  // (Wall-clock playback when no primary <video> is active is owned solely by EditorShell.)
  useEffect(() => {
    if (!isPlaying || !activePreviewUrl || !isVideoClip) return undefined;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return undefined;
    }

    let rafId = 0;

    function tick() {
      const video = videoRef.current;
      if (!video) return;

      if (
        video.ended ||
        (activeClipDurSec > 0 && video.currentTime >= activeSourceInSec + activeClipDurSec - 0.02)
      ) {
        advanceToNextClipOrStop();
        return;
      }

      if (!video.paused && !video.seeking && video.readyState >= 2) {
        const timelineSec = Math.min(
          durationSeconds,
          Math.max(0, activeClipStartSec + (video.currentTime - activeSourceInSec)),
        );
        const nextTime = secondsToRationalTime(timelineSec, fpsNumerator, fpsDenominator, 'round');
        onPlaybackTickRef.current?.(nextTime);
      }

      rafId = window.requestAnimationFrame(tick);
    }

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    isPlaying,
    activePreviewUrl,
    isVideoClip,
    activeClipStartSec,
    activeClipDurSec,
    activeSourceInSec,
    durationSeconds,
    fpsNumerator,
    fpsDenominator,
    projectDuration,
  ]);

  return (
    <section className="kator-preview-region" aria-label="Preview monitor">
      {nextVideoUrl ? (
        <video
          key={nextVideoUrl}
          data-preview-preload="next"
          src={nextVideoUrl}
          crossOrigin="anonymous"
          preload="auto"
          muted
          playsInline
          hidden
          aria-hidden="true"
        />
      ) : null}
      <div
        className={`kator-preview-viewport ${zoom === 'fit' ? '' : 'kator-preview-viewport--scrollable'}`.trim()}
        tabIndex={-1}
      >
        <div
          ref={stageRef}
          className={`kator-preview-stage ${zoom === 'fit' ? '' : 'kator-preview-stage--fixed'}`.trim()}
          style={
            {
              '--kator-stage-ratio': String(stage.width / stage.height),
              '--kator-stage-aspect': `${String(stage.width)} / ${String(stage.height)}`,
              '--kator-stage-px':
                zoom === 'fit' ? undefined : `${String(stage.width * ZOOM_SCALE[zoom])}px`,
            } as CSSProperties
          }
          data-stage={`${String(stage.width)}x${String(stage.height)}`}
        >
          {!project ? (
            <>
              <StatusBadge tone="neutral" label="Inactive" />
              <span className="kator-muted">Preview inactive — no project loaded.</span>
            </>
          ) : mediaFailed && active ? (
            <>
              <StatusBadge
                tone="danger"
                icon={<AlertTriangleIcon size={12} />}
                label="Media unavailable"
              />
              <strong>{active.clip.label}</strong>
              <span className="kator-muted" role="status">
                Kator could not load this clip's media. It retries automatically; if this persists,
                check that the original file is still available.
              </span>
              <span className="kator-mono">
                {timecode} · {fpsLabel}
              </span>
            </>
          ) : activePreviewUrl && active?.media?.kind === 'image' ? (
            <img
              src={activePreviewUrl}
              alt={active.clip.label}
              className="kator-preview-video kator-preview-video--image"
              style={{ zIndex: primaryZIndex }}
              data-hidden={pictureHidden ? 'true' : undefined}
              onError={handleMediaError}
            />
          ) : activePreviewUrl ? (
            <video
              key={mountedVideoUrl}
              ref={videoRef}
              src={mountedVideoUrl}
              crossOrigin="anonymous"
              // No thumbnail poster: browsers keep a poster up while a paused video sits on its
              // first frame, so the monitor would show a small sample of a later frame instead
              // of the frame at the playhead.
              muted={videoMuted}
              data-hidden={pictureHidden ? 'true' : undefined}
              playsInline
              preload={lowSpecProfile ? 'metadata' : 'auto'}
              className="kator-preview-video"
              style={{ zIndex: primaryZIndex }}
              onPlay={(event) => {
                const video = event.currentTarget;
                if (
                  !video.seeking &&
                  !seekScheduler.inFlight &&
                  seekScheduler.pendingTarget === null
                ) {
                  setPrimaryBuffering(false);
                }
                resumeSharedAudioContext();
              }}
              onWaiting={() => setPrimaryBuffering(true)}
              onSeeking={() => setPrimaryBuffering(true)}
              onCanPlay={(event) => {
                const video = event.currentTarget;
                if (
                  !video.seeking &&
                  !seekScheduler.inFlight &&
                  seekScheduler.pendingTarget === null
                ) {
                  setPrimaryBuffering(false);
                }
              }}
              onLoadedMetadata={(event) => {
                const video = event.currentTarget;
                if (video !== videoRef.current) return;
                seekScheduler.onLoadedMetadata(video, offsetRef.current, seekScheduler.generation);
                if (masterPlaying && video.paused) {
                  playMediaElement(video);
                }
              }}
              onSeeked={(event) => {
                const video = event.currentTarget;
                if (video !== videoRef.current) return;
                const gen = seekScheduler.generation;
                const expectedSeekVersion = latestSeekVersionRef.current;
                seekScheduler.onSeeked(video, gen);
                if (
                  !video.seeking &&
                  !seekScheduler.inFlight &&
                  seekScheduler.pendingTarget === null
                ) {
                  setPrimaryBuffering(false);
                }
                if (awaitingCommittedFrame && !activeScrubTile) {
                  const expectedTarget = clampMediaOffset(video, offsetRef.current);
                  const frameTolerance = Math.max(0.02, frameStep * 0.6);
                  const rvfc = (
                    video as HTMLVideoElement & {
                      requestVideoFrameCallback?: (
                        cb: (_now: number, meta?: { mediaTime?: number }) => void,
                      ) => number;
                    }
                  ).requestVideoFrameCallback;
                  if (typeof rvfc === 'function') {
                    rvfc.call(video, (_now, meta) => {
                      if (
                        seekScheduler.generation !== gen ||
                        latestSeekVersionRef.current !== expectedSeekVersion
                      ) {
                        return;
                      }
                      if (
                        meta?.mediaTime === undefined ||
                        Math.abs(meta.mediaTime - expectedTarget) <= frameTolerance
                      ) {
                        setAwaitingCommittedFrame(false);
                      }
                    });
                  } else {
                    setAwaitingCommittedFrame(false);
                  }
                }
              }}
              onEnded={() => {
                if (isPlaying) {
                  advanceToNextClipOrStop();
                }
              }}
              onError={handleMediaError}
            />
          ) : active?.clip.missing ? (
            <>
              <StatusBadge
                tone="danger"
                icon={<AlertTriangleIcon size={12} />}
                label="Missing media"
              />
              <strong>{active.clip.label}</strong>
              <span className="kator-mono">
                {timecode} · {fpsLabel}
              </span>
            </>
          ) : templateOnScreen ? null : (
            <>
              <StatusBadge
                tone={isPlaying ? 'success' : 'neutral'}
                label={isPlaying ? 'Playing (preview mock)' : 'Paused'}
              />
              <strong>{project.projectName}</strong>
              <span className="kator-mono">
                {timecode} · {fpsLabel}
              </span>
            </>
          )}
          {displayedScrubOverlay ? (
            <div
              data-contact-sheet-overlay="true"
              aria-label="Approximate scrub preview"
              style={{
                position: 'absolute',
                inset: 0,
                pointerEvents: 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'rgba(0, 0, 0, 0.85)',
              }}
            >
              <div
                style={{
                  width: `${String(displayedScrubOverlay.tile.tileWidth)}px`,
                  height: `${String(displayedScrubOverlay.tile.tileHeight)}px`,
                  backgroundImage: `url("${displayedScrubOverlay.sheet.imageUrl}")`,
                  backgroundPosition: `-${String(displayedScrubOverlay.tile.offsetX)}px -${String(displayedScrubOverlay.tile.offsetY)}px`,
                  backgroundSize: `${String(displayedScrubOverlay.tile.sheetWidth)}px ${String(displayedScrubOverlay.tile.sheetHeight)}px`,
                  backgroundRepeat: 'no-repeat',
                  transform: 'scale(2)',
                }}
              />
              <span
                style={{
                  position: 'absolute',
                  top: '8px',
                  right: '8px',
                  padding: '2px 6px',
                  fontSize: '11px',
                  borderRadius: '3px',
                  backgroundColor: 'rgba(0, 0, 0, 0.75)',
                  color: '#e5e7eb',
                }}
              >
                Scrub preview
              </span>
            </div>
          ) : null}
          {extraVisualClips.map((layer, index) => {
            const resolved = resolveClipPreviewUrl(
              layer.media,
              layer.clip.missing,
              lowSpecProfile,
              failedProxyUrls,
            );
            if (!resolved.previewUrl) return null;
            return (
              <OverlayVisualLayer
                key={layer.clip.id}
                item={layer}
                previewUrl={resolved.previewUrl}
                isPlaying={followersPlaying}
                muted={muted}
                lowSpecProfile={lowSpecProfile}
                seekVersion={seekVersion}
                seekIntent={seekIntent}
                zIndex={zOrder?.get(layer.clip.id) ?? index + 1}
                onMediaError={(failedUrl) => {
                  if (resolved.usingProxy && resolved.candidateProxyUrl === failedUrl) {
                    setFailedProxyUrls((prev) => {
                      if (prev.has(failedUrl)) return prev;
                      const next = new Set(prev);
                      if (next.size >= 64) {
                        const oldest = next.values().next().value;
                        if (oldest !== undefined) next.delete(oldest);
                      }
                      next.add(failedUrl);
                      return next;
                    });
                  }
                }}
              />
            );
          })}
          {project ? (
            <TemplateOverlays
              project={project}
              playhead={playhead}
              loadImage={loadTemplateImage}
              zIndexByClipId={zOrder}
            />
          ) : null}
          {activeAudioUrl && isAudioClip ? (
            <audio
              key={activeAudioUrl}
              ref={audioRef}
              src={activeAudioUrl}
              crossOrigin="anonymous"
              muted={audioMuted}
              preload={lowSpecProfile ? 'metadata' : 'auto'}
              onPlay={resumeSharedAudioContext}
              onLoadedMetadata={(event) => {
                const audio = event.currentTarget;
                const targetOffset = clampMediaOffset(audio, audioOffsetRef.current);
                if (Math.abs(audio.currentTime - targetOffset) > 0.001) {
                  try {
                    audio.currentTime = targetOffset;
                  } catch {
                    // Ignore seek error.
                  }
                }
                if (followersPlaying && audio.paused) {
                  playMediaElement(audio);
                }
              }}
            />
          ) : null}
          {extraAudioClips.map((audioItem) => {
            const url = !audioItem.clip.missing ? audioItem.media?.previewUrl : undefined;
            if (!url || audioItem.media?.kind !== 'audio') return null;
            return (
              <ExtraAudioLayer
                key={audioItem.clip.id}
                item={audioItem}
                previewUrl={url}
                isPlaying={followersPlaying}
                muted={muted}
                lowSpecProfile={lowSpecProfile}
                seekVersion={seekVersion}
                seekIntent={seekIntent}
              />
            );
          })}
        </div>
      </div>

      <div className="kator-preview-controls">
        <div className="kator-preview-scrub-row">
          <span className="kator-mono kator-preview-timecode" aria-label="Playhead timecode">
            {timecode}
          </span>

          <input
            type="range"
            className="kator-scrub-slider"
            aria-label="Scrub playhead"
            min={0}
            max={durationSeconds > 0 ? durationSeconds : 1}
            step={frameStep}
            value={durationSeconds > 0 ? Math.min(playheadSeconds, durationSeconds) : 0}
            disabled={!project || durationSeconds <= 0}
            style={
              {
                '--kator-slider-pct': `${durationSeconds > 0 ? Math.min(100, Math.max(0, (playheadSeconds / durationSeconds) * 100)) : 0}%`,
              } as CSSProperties
            }
            onChange={(event) => {
              const seconds = Number(event.target.value);
              if (!Number.isFinite(seconds)) return;
              onSeekTime(secondsToRationalTime(seconds, fpsNumerator, fpsDenominator, 'round'));
            }}
          />

          <span className="kator-mono kator-muted" aria-label="Sequence duration">
            {durationTimecode}
          </span>
        </div>

        <div className="kator-preview-transport" role="toolbar" aria-label="Preview transport">
          <div className="kator-preview-transport__spacer">
            <Select
              id="kator-preview-zoom"
              ariaLabel="Preview zoom"
              size="sm"
              placement="top"
              value={zoom}
              options={ZOOM_OPTIONS}
              onChange={onZoomChange}
            />
            <span className="kator-mono kator-muted kator-preview-transport__fps">{fpsLabel}</span>
          </div>

          <div className="kator-preview-transport__group">
            <Button
              size="sm"
              variant="ghost"
              disabled={transportDisabled}
              aria-label="Jump to start"
              title="Jump to start (Home)"
              onClick={onJumpStart}
            >
              <SkipBackIcon size={16} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={transportDisabled}
              aria-label="Step backward one frame"
              title="Step backward 1 frame (ArrowLeft)"
              onClick={() => onStepFrames(-1)}
            >
              <StepBackIcon size={16} />
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className="kator-preview-play"
              disabled={transportDisabled}
              aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
              aria-pressed={isPlaying}
              title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
              onClick={onTogglePlay}
            >
              {isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={transportDisabled}
              aria-label="Step forward one frame"
              title="Step forward 1 frame (ArrowRight)"
              onClick={() => onStepFrames(1)}
            >
              <StepForwardIcon size={16} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={transportDisabled}
              aria-label="Jump to end"
              title="Jump to end (End)"
              onClick={onJumpEnd}
            >
              <SkipForwardIcon size={16} />
            </Button>
          </div>

          <div className="kator-preview-transport__spacer kator-preview-transport__spacer--right">
            <Button
              size="sm"
              variant="ghost"
              disabled={transportDisabled}
              aria-label={muted ? 'Unmute preview audio' : 'Mute preview audio'}
              title={muted ? 'Unmute preview audio' : 'Mute preview audio'}
              onClick={() => setMuted((prev) => !prev)}
            >
              {muted ? <VolumeXIcon size={16} /> : <VolumeIcon size={16} />}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
