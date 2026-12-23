import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { secondsToRationalTime } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import {
  AudioWaveformIcon,
  ChevronDownIcon,
  CloseIcon,
  FilmIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SkipBackIcon,
  SkipForwardIcon,
  StepBackIcon,
  StepForwardIcon,
} from '../ui/icons.js';
import { Button, DropdownMenu, EmptyState, IconButton } from '../ui/primitives.js';
import { canInsertPart, type MediaParts } from './edit-planning.js';
import { resolveClipPreviewUrl } from './PreviewMonitor.js';
import {
  ProxyPreparationPanel,
  useProxyPreparation,
  type ProxyPreparationApi,
} from './proxy-preparation.js';
import { formatTimecode, type MediaItemView } from './workspace-store.js';

/** What the editor's playback keys do while a source is open. */
export interface SourceControls {
  readonly toggle: () => void;
  readonly step: (frames: number) => void;
  readonly seek: (edge: 'start' | 'end') => void;
}

export interface SourceMonitorProps {
  readonly media: MediaItemView;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  readonly lowSpecProfile: boolean;
  readonly proxyPreparation?: ProxyPreparationApi | undefined;
  readonly controlsRef: RefObject<SourceControls | null>;
  readonly onClose: () => void;
  readonly onInsert?: ((mediaId: string, parts: MediaParts) => void) | undefined;
}

/**
 * Plays one media item from the asset library in the preview panel, without placing it on the
 * timeline. Nothing here changes the project except the Add buttons, which plan a normal edit.
 */
export function SourceMonitor({
  media,
  fpsNumerator,
  fpsDenominator,
  lowSpecProfile,
  proxyPreparation,
  controlsRef,
  onClose,
  onInsert,
}: SourceMonitorProps) {
  const { t } = useI18n();
  const regionRef = useRef<HTMLElement | null>(null);
  const [element, setElement] = useState<HTMLMediaElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [loadedDuration, setLoadedDuration] = useState<number | null>(null);
  const [failedProxyUrls, setFailedProxyUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState(false);

  const missing = media.status !== 'ready';
  const wanted = resolveClipPreviewUrl(media, missing, lowSpecProfile, failedProxyUrls, {
    isReady: () => true,
  });
  const proxies = useProxyPreparation([wanted.previewUrl], proxyPreparation);
  const { previewUrl, pendingProxyUrl, usingProxy } = resolveClipPreviewUrl(
    media,
    missing,
    lowSpecProfile,
    failedProxyUrls,
    proxies,
  );

  const timed = media.kind !== 'image';
  const duration = loadedDuration ?? media.durationSeconds;
  const frameSeconds = fpsDenominator / fpsNumerator;
  const disabled = !element || failed;

  const seekTo = (next: number) => {
    if (!element) return;
    const clamped = Math.min(Math.max(0, next), duration);
    element.currentTime = clamped;
    setSeconds(clamped);
  };
  const controls: SourceControls = {
    toggle() {
      if (disabled) return;
      if (!element.paused) {
        element.pause();
        return;
      }
      if (duration > 0 && element.currentTime >= duration - frameSeconds / 2) seekTo(0);
      void element.play()?.catch(() => setIsPlaying(false));
    },
    step(frames) {
      if (disabled) return;
      element.pause();
      seekTo(element.currentTime + frames * frameSeconds);
    },
    seek(edge) {
      if (!disabled) seekTo(edge === 'start' ? 0 : duration);
    },
  };
  useEffect(() => {
    controlsRef.current = controls;
  });
  useEffect(
    () => () => {
      controlsRef.current = null;
    },
    [controlsRef],
  );

  // The list keeps Space for selecting, so playback keys need the focus to be here.
  useEffect(() => {
    const before = document.activeElement;
    const region = regionRef.current;
    region?.focus({ preventScroll: true });
    return () => {
      const hadFocus = region?.contains(document.activeElement);
      if (hadFocus && before instanceof HTMLElement && before.isConnected) {
        before.focus({ preventScroll: true });
      }
    };
  }, []);

  // `timeupdate` arrives about four times a second, too seldom for a moving timecode.
  useEffect(() => {
    if (!isPlaying || !element) return undefined;
    let raf = 0;
    const tick = () => {
      setSeconds(element.currentTime);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [isPlaying, element]);

  const handleError = () => {
    if (previewUrl && proxies.revalidate(previewUrl)) return;
    if (usingProxy && previewUrl) {
      setFailedProxyUrls((prev) => new Set(prev).add(previewUrl));
      return;
    }
    setFailed(true);
  };
  const mediaProps = {
    src: previewUrl,
    crossOrigin: 'anonymous' as const,
    preload: 'auto',
    onPlay: () => setIsPlaying(true),
    onPause: () => setIsPlaying(false),
    onEnded: () => setIsPlaying(false),
    onSeeked: () => element && setSeconds(element.currentTime),
    onLoadedMetadata: (event: { readonly currentTarget: HTMLMediaElement }) => {
      const length = event.currentTarget.duration;
      if (Number.isFinite(length) && length > 0) setLoadedDuration(length);
    },
    onError: handleError,
  };
  const timecode = (value: number) =>
    formatTimecode(secondsToRationalTime(value, fpsNumerator, fpsDenominator, 'round'));

  return (
    <section
      ref={regionRef}
      className="kator-preview-region kator-source-monitor"
      aria-label={t('source.regionAria', { name: media.name })}
      tabIndex={-1}
    >
      <header className="kator-source-monitor__header">
        <span className="kator-source-monitor__title" title={media.name}>
          <span className="kator-muted">{t('source.title')}</span> {media.name}
        </span>
        {onInsert && !missing ? (
          <span className="kator-source-monitor__insert">
            <Button
              size="sm"
              variant="secondary"
              data-agent-confirm={`Adds ${media.name} to the timeline at the playhead`}
              onClick={() => onInsert(media.id, 'both')}
            >
              <PlusIcon size={14} />
              {t('source.add')}
            </Button>
            {media.kind === 'video' ? (
              <DropdownMenu
                ariaLabel={t('source.addPartAria')}
                title={t('source.addPartAria')}
                variant="secondary"
                align="end"
                triggerClassName="kator-btn--icon"
                triggerLabel={<ChevronDownIcon size={14} />}
                items={[
                  {
                    id: 'add-video-only',
                    label: t('media.insertVideoOnly'),
                    icon: <FilmIcon size={14} />,
                    onSelect: () => onInsert(media.id, 'video'),
                  },
                  {
                    id: 'add-audio-only',
                    label: t('media.insertAudioOnly'),
                    icon: <AudioWaveformIcon size={14} />,
                    disabled: !canInsertPart(media, 'audio'),
                    onSelect: () => onInsert(media.id, 'audio'),
                  },
                ]}
              />
            ) : null}
          </span>
        ) : null}
        <IconButton
          size="sm"
          variant="ghost"
          aria-label={t('source.closeAria')}
          title={t('source.closeTitle')}
          onClick={onClose}
        >
          <CloseIcon size={14} />
        </IconButton>
      </header>

      <div className="kator-source-monitor__picture">
        {pendingProxyUrl ? (
          <ProxyPreparationPanel
            status={proxies.statusOf(pendingProxyUrl)}
            label={media.name}
            onCancel={() => proxies.cancel(pendingProxyUrl)}
            onRetry={() => proxies.retry(pendingProxyUrl)}
          />
        ) : failed || !previewUrl ? (
          <EmptyState title={t('preview.mediaUnavailable')} description={t('source.unavailable')} />
        ) : media.kind === 'image' ? (
          <img src={previewUrl} alt={media.name} onError={handleError} />
        ) : media.kind === 'audio' ? (
          <>
            <AudioWaveformIcon size={48} className="kator-muted" />
            <audio key={previewUrl} ref={setElement} {...mediaProps} />
          </>
        ) : (
          <video key={previewUrl} ref={setElement} playsInline {...mediaProps} />
        )}
      </div>

      {timed ? (
        <div className="kator-preview-controls">
          <input
            type="range"
            className="kator-scrub-slider kator-source-monitor__seek"
            aria-label={t('source.scrubAria')}
            aria-valuetext={timecode(seconds)}
            min={0}
            max={duration > 0 ? duration : 1}
            step={frameSeconds}
            value={Math.min(seconds, duration)}
            disabled={disabled}
            style={
              {
                '--kator-slider-pct': `${String(duration > 0 ? Math.min(100, (seconds / duration) * 100) : 0)}%`,
              } as CSSProperties
            }
            onChange={(event) => seekTo(Number(event.target.value))}
          />
          <div
            className="kator-preview-transport"
            role="toolbar"
            aria-label={t('source.transportAria')}
          >
            <div className="kator-preview-transport__side">
              <span className="kator-num">{timecode(seconds)}</span>
              <span className="kator-muted" aria-hidden="true">
                /
              </span>
              <span className="kator-num kator-muted">{timecode(duration)}</span>
            </div>
            <div className="kator-preview-transport__group">
              <IconButton
                variant="ghost"
                disabled={disabled}
                aria-label={t('preview.jumpStartAria')}
                title={t('preview.jumpStartTitle')}
                onClick={() => controls.seek('start')}
              >
                <SkipBackIcon size={16} />
              </IconButton>
              <IconButton
                variant="ghost"
                disabled={disabled}
                aria-label={t('preview.stepBackAria')}
                title={t('preview.stepBackTitle')}
                onClick={() => controls.step(-1)}
              >
                <StepBackIcon size={16} />
              </IconButton>
              <IconButton
                variant="ghost"
                className="kator-preview-play"
                disabled={disabled}
                aria-label={isPlaying ? t('source.pauseAria') : t('source.playAria')}
                title={isPlaying ? t('preview.pauseTitle') : t('preview.playTitle')}
                onClick={controls.toggle}
              >
                {isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
              </IconButton>
              <IconButton
                variant="ghost"
                disabled={disabled}
                aria-label={t('preview.stepForwardAria')}
                title={t('preview.stepForwardTitle')}
                onClick={() => controls.step(1)}
              >
                <StepForwardIcon size={16} />
              </IconButton>
              <IconButton
                variant="ghost"
                disabled={disabled}
                aria-label={t('preview.jumpEndAria')}
                title={t('preview.jumpEndTitle')}
                onClick={() => controls.seek('end')}
              >
                <SkipForwardIcon size={16} />
              </IconButton>
            </div>
            <div className="kator-preview-transport__side" />
          </div>
        </div>
      ) : null}
    </section>
  );
}
