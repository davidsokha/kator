import type { AgentSceneProgress } from '@kator/contracts';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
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
import { canInsertPart, type MediaParts, type SourceRange } from './edit-planning.js';
import { resolveClipPreviewUrl, SceneRenderProgress } from './PreviewMonitor.js';
import {
  ProxyPreparationPanel,
  useProxyPreparation,
  type ProxyPreparationApi,
} from './proxy-preparation.js';
import { formatTimecode, type MediaItemView } from './workspace-store.js';

/** What the editor's playback keys do while a source is open. */
export interface SourceControls {
  readonly toggle: () => void;
  readonly play: (playing: boolean) => void;
  readonly step: (frames: number) => void;
  readonly seek: (edge: 'start' | 'end') => void;
  /** Marks the shown frame as the first or last one to add. */
  readonly mark: (edge: 'start' | 'end') => void;
  readonly insert: () => void;
}

export interface SourceMonitorProps {
  readonly media: MediaItemView;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  readonly lowSpecProfile: boolean;
  readonly autoPlay?: boolean | undefined;
  readonly loading?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly sceneProgress?: AgentSceneProgress | undefined;
  readonly onPlaybackError?: (() => void) | undefined;
  readonly proxyPreparation?: ProxyPreparationApi | undefined;
  readonly controlsRef: RefObject<SourceControls | null>;
  readonly onClose: () => void;
  /** Opens Subtitles, Transcript or Voice beside the preview. */
  readonly panelButtons?: ReactNode;
  /** The marked part, or null for the whole source. A viewer choice: it never edits the project. */
  readonly range: SourceRange | null;
  readonly onRangeChange: (range: SourceRange | null) => void;
  readonly onInsert?:
    ((mediaId: string, parts: MediaParts, range?: SourceRange) => void) | undefined;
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
  autoPlay = false,
  loading = false,
  readOnly = false,
  sceneProgress,
  onPlaybackError,
  proxyPreparation,
  controlsRef,
  onClose,
  panelButtons,
  range,
  onRangeChange,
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
  const totalFrames = Math.floor((media.durationSeconds * fpsNumerator) / fpsDenominator + 1e-6);
  // The frame on screen; the small allowance is for times a decoder reports just short of it.
  const frameAt = (at: number) => Math.floor(at / frameSeconds + 0.01);
  /** Where playback stops: the marked end, when playback started before it. */
  const stopAtRef = useRef<number | null>(null);
  const armStop = (from: number) => {
    stopAtRef.current = range && frameAt(from) < range.end - 1 ? range.end : null;
  };
  const insert = (parts: MediaParts) => onInsert?.(media.id, parts, range ?? undefined);

  const seekTo = (next: number) => {
    if (!element) return;
    const clamped = Math.min(Math.max(0, next), duration);
    element.currentTime = clamped;
    armStop(clamped);
    setSeconds(clamped);
  };
  const controls: SourceControls = {
    toggle() {
      if (disabled) return;
      if (!element.paused) {
        element.pause();
        return;
      }
      if (range && frameAt(element.currentTime) === range.end - 1) {
        seekTo(range.start * frameSeconds);
      } else if (duration > 0 && element.currentTime >= duration - frameSeconds / 2) {
        seekTo(0);
      }
      armStop(element.currentTime);
      void element.play()?.catch(() => setIsPlaying(false));
    },
    play(playing) {
      if (!disabled && playing === element.paused) controls.toggle();
    },
    step(frames) {
      if (disabled) return;
      element.pause();
      seekTo(element.currentTime + frames * frameSeconds);
    },
    seek(edge) {
      if (!disabled) seekTo(edge === 'start' ? 0 : duration);
    },
    mark(edge) {
      if (readOnly || disabled || totalFrames < 1) return;
      const frame = Math.min(frameAt(element.currentTime), totalFrames - 1);
      const current = range ?? { start: 0, end: totalFrames };
      // A mark on the wrong side of the other one replaces it.
      const next =
        edge === 'start'
          ? { start: frame, end: current.end > frame ? current.end : totalFrames }
          : { start: current.start <= frame ? current.start : 0, end: frame + 1 };
      stopAtRef.current = null;
      onRangeChange(next.start === 0 && next.end === totalFrames ? null : next);
    },
    insert() {
      if (!missing) insert('both');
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

  // Restore focus before the focused monitor is removed from the DOM.
  useLayoutEffect(() => {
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
      const stopAt = stopAtRef.current;
      if (stopAt !== null && element.currentTime >= stopAt * frameSeconds) {
        stopAtRef.current = null;
        element.pause();
        element.currentTime = (stopAt - 1) * frameSeconds;
      }
      setSeconds(element.currentTime);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [isPlaying, element, frameSeconds]);

  const handleError = () => {
    if (previewUrl && proxies.revalidate(previewUrl)) return;
    if (usingProxy && previewUrl) {
      setFailedProxyUrls((prev) => new Set(prev).add(previewUrl));
      return;
    }
    setFailed(true);
    onPlaybackError?.();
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
      data-rendered-preview={readOnly ? 'true' : undefined}
      aria-label={t('source.regionAria', { name: media.name })}
      tabIndex={-1}
    >
      <header className="kator-source-monitor__header">
        <span className="kator-source-monitor__title" title={media.name}>
          <span className="kator-muted">
            {t(readOnly ? 'source.renderedClip' : 'source.title')}
          </span>{' '}
          {media.name}
        </span>
        {onInsert && !missing ? (
          <span className="kator-source-monitor__insert">
            <Button
              size="sm"
              variant="secondary"
              data-agent-confirm={`Adds ${media.name} to the timeline at the playhead`}
              title={range ? t('source.addRangeTitle') : t('source.addTitle')}
              onClick={() => insert('both')}
            >
              <PlusIcon size={16} />
              {t('source.add')}
            </Button>
            {media.kind === 'video' ? (
              <DropdownMenu
                ariaLabel={t('source.addPartAria')}
                title={t('source.addPartAria')}
                variant="secondary"
                align="end"
                triggerClassName="kator-btn--icon"
                triggerLabel={<ChevronDownIcon size={16} />}
                items={[
                  {
                    id: 'add-video-only',
                    label: t('media.insertVideoOnly'),
                    icon: <FilmIcon size={16} />,
                    onSelect: () => insert('video'),
                  },
                  {
                    id: 'add-audio-only',
                    label: t('media.insertAudioOnly'),
                    icon: <AudioWaveformIcon size={16} />,
                    disabled: !canInsertPart(media, 'audio'),
                    onSelect: () => insert('audio'),
                  },
                ]}
              />
            ) : null}
          </span>
        ) : null}
        {panelButtons}
        <IconButton
          size="sm"
          variant="ghost"
          aria-label={t('source.closeAria')}
          title={t('source.closeTitle')}
          onClick={onClose}
        >
          <CloseIcon size={16} />
        </IconButton>
      </header>

      <div className="kator-source-monitor__picture">
        {loading ? (
          <span role="status" className="kator-muted">
            {t('preview.preparingPreview')}
          </span>
        ) : pendingProxyUrl ? (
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
          <video
            key={previewUrl}
            ref={setElement}
            playsInline
            autoPlay={autoPlay}
            muted={autoPlay}
            {...mediaProps}
          />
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
          <div className="kator-source-monitor__range" aria-hidden="true">
            {range ? (
              <span
                style={{
                  left: `${String((range.start / totalFrames) * 100)}%`,
                  width: `${String(((range.end - range.start) / totalFrames) * 100)}%`,
                }}
              />
            ) : null}
          </div>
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
            {readOnly ? (
              <div className="kator-preview-transport__side kator-preview-transport__side--right">
                {sceneProgress ? <SceneRenderProgress progress={sceneProgress} /> : null}
              </div>
            ) : (
              <div
                className="kator-preview-transport__side kator-preview-transport__side--right"
                role="group"
                aria-label={t('source.rangeAria')}
              >
                {range ? (
                  <>
                    <span className="kator-num" title={t('source.rangeLengthTitle')}>
                      {timecode((range.end - range.start) * frameSeconds)}
                    </span>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-label={t('source.clearRange')}
                      title={t('source.clearRange')}
                      onClick={() => onRangeChange(null)}
                    >
                      <CloseIcon size={16} />
                    </IconButton>
                  </>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={t('source.markInAria')}
                  title={t('source.markInTitle')}
                  onClick={() => controls.mark('start')}
                >
                  {t('source.markIn')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={t('source.markOutAria')}
                  title={t('source.markOutTitle')}
                  onClick={() => controls.mark('end')}
                >
                  {t('source.markOut')}
                </Button>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
