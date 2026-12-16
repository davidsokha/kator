import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProxyPreparationStatus } from '../agent-client.js';
import { Button, InlineError, Progress } from '../ui/primitives.js';

/**
 * Preview proxies are built in the background (see the server's proxy preparation). The monitor
 * asks for a build, shows its real state, and mounts the video only when the proxy is ready, so a
 * long source never leaves the editor waiting on a request. The editor stays usable meanwhile.
 */
export interface ProxyPreparationApi {
  prepare(assetId: string): Promise<ProxyPreparationStatus>;
  status(assetId: string): Promise<ProxyPreparationStatus>;
  cancel(assetId: string): Promise<ProxyPreparationStatus>;
}

const PROXY_URL =
  /\/api\/projects\/[A-Za-z0-9._-]+\/media\/([A-Za-z0-9._-]+)\/proxy(?:\?([^#]*))?$/;
const POLL_MS = 1000;

export interface ProxyTarget {
  /** One build per asset and audio choice, so a new audio track is a new build. */
  readonly key: string;
  readonly assetId: string;
  /** The audio choice in the URL: a stream index, or `unset`. */
  readonly audio: string;
}

/** The asset and audio choice behind a proxy URL, or null for any other URL. */
export function parseProxyUrl(url: string | undefined): ProxyTarget | null {
  if (!url) return null;
  const match = PROXY_URL.exec(url);
  if (!match?.[1]) return null;
  const audio = new URLSearchParams(match[2] ?? '').get('audio') ?? 'unset';
  return { key: `${match[1]}|${audio}`, assetId: match[1], audio };
}

function failed(error: unknown): ProxyPreparationStatus {
  const code =
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : 'PROXY_UNAVAILABLE';
  return { state: 'failed', progress: null, error: code, cacheProfile: 'standard' };
}

const TERMINAL = new Set(['ready', 'failed', 'cancelled']);

export interface ProxyPreparationView {
  /** True when this URL needs no waiting: not a proxy, no API, or the proxy is ready. */
  isReady(url: string | undefined): boolean;
  statusOf(url: string | undefined): ProxyPreparationStatus | undefined;
  retry(url: string | undefined): void;
  cancel(url: string | undefined): void;
  /**
   * The video could not load a proxy this view had as ready, for example because the cache
   * evicted it. Asks the server again, once per ready report; false when it already did, so the
   * caller handles the error as a real failure.
   */
  revalidate(url: string | undefined): boolean;
}

/**
 * Starts and follows the builds for the given proxy URLs. Without an API (a development fixture,
 * a test) every URL counts as ready, which keeps the earlier behavior.
 */
export function useProxyPreparation(
  urls: readonly (string | undefined)[],
  api: ProxyPreparationApi | undefined,
): ProxyPreparationView {
  const [statuses, setStatuses] = useState<ReadonlyMap<string, ProxyPreparationStatus>>(
    () => new Map(),
  );
  const running = useRef(new Map<string, { stop: boolean }>());
  const stoppedByPerson = useRef(new Set<string>());
  const revalidated = useRef(new Set<string>());
  const apiRef = useRef(api);
  apiRef.current = api;
  const targets = new Map<string, ProxyTarget>();
  for (const url of urls) {
    const target = parseProxyUrl(url);
    if (target) targets.set(target.key, target);
  }
  const targetKeys = [...targets.keys()].sort().join(',');

  const record = useCallback((key: string, status: ProxyPreparationStatus) => {
    // A build that is actually running again shows the eviction was real: allow another re-check.
    if (status.state !== 'ready') revalidated.current.delete(key);
    setStatuses((prev) => {
      const current = prev.get(key);
      if (
        current &&
        current.state === status.state &&
        current.progress === status.progress &&
        current.error === status.error &&
        current.waitingFor === status.waitingFor
      ) {
        return prev;
      }
      const next = new Map(prev);
      next.set(key, status);
      return next;
    });
  }, []);

  const follow = useCallback(
    (target: ProxyTarget, first: 'prepare' | 'status') => {
      if (!apiRef.current || running.current.has(target.key)) return;
      const handle = { stop: false };
      running.current.set(target.key, handle);
      void (async () => {
        try {
          let status = await (first === 'prepare'
            ? apiRef.current?.prepare(target.assetId)
            : apiRef.current?.status(target.assetId));
          while (status && !handle.stop) {
            // A status for another audio choice (it changed meanwhile) is never taken for this
            // one; the editor moves to the new choice's URL instead.
            if (status.audio !== undefined && status.audio !== target.audio) break;
            record(target.key, status);
            if (TERMINAL.has(status.state)) break;
            await new Promise((resolve) => setTimeout(resolve, POLL_MS));
            if (handle.stop) break;
            status = await apiRef.current?.status(target.assetId);
          }
        } catch (error) {
          if (!handle.stop) record(target.key, failed(error));
        } finally {
          if (running.current.get(target.key) === handle) running.current.delete(target.key);
        }
      })();
    },
    [record],
  );

  // Ready describes a file the server may evict later, so it is not remembered for a clip that
  // leaves the screen: coming back asks the server again.
  useEffect(() => {
    const wanted = new Set(targetKeys.split(','));
    for (const key of revalidated.current) if (!wanted.has(key)) revalidated.current.delete(key);
    setStatuses((prev) => {
      let next: Map<string, ProxyPreparationStatus> | undefined;
      for (const [key, status] of prev) {
        if (status.state === 'ready' && !wanted.has(key)) {
          next ??= new Map(prev);
          next.delete(key);
        }
      }
      return next ?? prev;
    });
  }, [targetKeys]);

  useEffect(() => {
    if (!api) return;
    for (const target of targets.values()) {
      const known = statuses.get(target.key);
      if (known?.state === 'ready' || stoppedByPerson.current.has(target.key)) continue;
      if (known && TERMINAL.has(known.state)) continue;
      follow(target, 'prepare');
    }
    // `statuses` is read to avoid restarting a finished build; `targetKeys` drives the effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, targetKeys, statuses, follow]);

  useEffect(
    () => () => {
      for (const handle of running.current.values()) handle.stop = true;
      running.current.clear();
    },
    [],
  );

  return {
    isReady(url) {
      const target = parseProxyUrl(url);
      if (!target || !apiRef.current) return true;
      return statuses.get(target.key)?.state === 'ready';
    },
    statusOf(url) {
      const target = parseProxyUrl(url);
      return target ? statuses.get(target.key) : undefined;
    },
    retry(url) {
      const target = parseProxyUrl(url);
      if (!target) return;
      stoppedByPerson.current.delete(target.key);
      setStatuses((prev) => {
        const next = new Map(prev);
        next.delete(target.key);
        return next;
      });
    },
    revalidate(url) {
      const target = parseProxyUrl(url);
      if (!target || !apiRef.current) return false;
      if (statuses.get(target.key)?.state !== 'ready') return false;
      if (revalidated.current.has(target.key)) return false;
      revalidated.current.add(target.key);
      setStatuses((prev) => {
        const next = new Map(prev);
        next.delete(target.key);
        return next;
      });
      return true;
    },
    cancel(url) {
      const target = parseProxyUrl(url);
      if (!target || !apiRef.current) return;
      stoppedByPerson.current.add(target.key);
      void apiRef.current.cancel(target.assetId).then(
        (status) => record(target.key, status),
        (error: unknown) => record(target.key, failed(error)),
      );
    },
  };
}

const PHASE_TEXT: Readonly<Record<string, string>> = {
  idle: 'Starting the preview',
  queued: 'Waiting for other media work to finish',
  preparing: 'Checking the original and the free space',
  generating: 'Making the preview',
  verifying: 'Checking the preview',
};

/** What a queued preview is waiting behind, by the server's closed set of job kinds. */
const WAITING_TEXT: Readonly<Record<string, string>> = {
  preview: 'Waiting for another preview to finish',
  'contact-sheet': 'Waiting for scrubbing thumbnails to finish',
  'frame-sheet': 'Waiting for frame thumbnails to finish',
  'title-card': 'Waiting for a title card to finish',
  caption: 'Waiting for a caption to finish',
  waveform: 'Waiting for an audio waveform to finish',
  'audio-extraction': 'Waiting for audio extraction to finish',
  subtitles: 'Waiting for subtitle extraction to finish',
};

/** The line under the clip name while its preview is on its way. */
export function proxyPhaseText(status: ProxyPreparationStatus | undefined): string {
  const state = status?.state ?? 'idle';
  if (state === 'queued' && status?.waitingFor) {
    return WAITING_TEXT[status.waitingFor] ?? PHASE_TEXT['queued']!;
  }
  return PHASE_TEXT[state] ?? PHASE_TEXT['idle']!;
}

/** Plain wording for each closed failure code; no file names or paths. */
export function proxyFailureText(status: ProxyPreparationStatus): string {
  const profileHint =
    status.cacheFallbackReason === 'RAM_BACKED_LOCATION'
      ? ' The extended cache was not used because its folder is in memory; choose a folder on disk with KATOR_MEDIA_CACHE_DIR.'
      : status.cacheFallbackReason === 'INSIDE_PROJECT_FOLDER'
        ? ' The extended cache was not used because its folder is inside the project; choose another with KATOR_MEDIA_CACHE_DIR.'
        : status.cacheFallbackReason === 'LOCATION_UNAVAILABLE'
          ? ' The extended cache was not used because its folder could not be created.'
          : '';
  switch (status.error) {
    case 'DERIVED_ARTIFACT_TOO_LARGE':
    case 'PROXY_ESTIMATE_EXCEEDS_CAPACITY':
      return `This source is too long for the preview cache.${
        status.cacheProfile === 'standard'
          ? ' Start Kator with KATOR_MEDIA_CACHE_PROFILE=extended to allow 2 GiB.'
          : ' Free some space or edit a shorter source.'
      }${profileHint}`;
    case 'INSUFFICIENT_DISK_SPACE':
    case 'INSUFFICIENT_CACHE_BUDGET':
      return 'There is not enough free disk space for the preview. Free some space and try again.';
    case 'MEDIA_JOB_QUEUE_FULL':
      return 'Too many previews are waiting. Try again in a moment.';
    case 'ORIGINAL_MEDIA_CHANGED':
      return 'The original file changed since it was imported, so Kator will not preview it.';
    case 'UNSUPPORTED_NONZERO_START_TIME':
    case 'UNSUPPORTED_AUDIO_START_OFFSET':
    case 'SOURCE_TIMING_UNAVAILABLE':
    case 'UNSUPPORTED_VFR_TIMING':
      return 'This file has timing Kator cannot reproduce exactly, so it is not previewed.';
    case 'AUDIO_CHOICE_REQUIRED':
    case 'AUDIO_SELECTION_INVALID':
      return 'This file has several audio tracks. Choose one in the inspector, and the preview starts.';
    default:
      return 'Kator could not prepare a preview of this file. The file may use a format Kator cannot decode, or may have moved.';
  }
}

/**
 * How long the monitor stays blank for the server's first answer before saying it is waiting. A
 * proxy that is already built answers in milliseconds (for example when playback starts again from
 * the beginning), and a panel shown for those few frames reads as the preview failing to start.
 */
const FIRST_ANSWER_GRACE_MS = 400;

/** What stands in for the picture while its proxy is not ready: real state, real progress. */
export function ProxyPreparationPanel({
  status,
  label,
  onCancel,
  onRetry,
}: {
  readonly status: ProxyPreparationStatus | undefined;
  readonly label: string;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
}) {
  const answered = status !== undefined;
  const [graceOver, setGraceOver] = useState(answered);
  useEffect(() => {
    if (answered) return undefined;
    const timer = setTimeout(() => setGraceOver(true), FIRST_ANSWER_GRACE_MS);
    return () => clearTimeout(timer);
  }, [answered]);
  const state = status?.state ?? 'idle';
  const progress = status?.progress;
  const waiting = !TERMINAL.has(state);
  if (!answered && !graceOver) {
    return (
      <div
        className="kator-preview-onboarding kator-preview-proxy"
        role="status"
        aria-busy="true"
        data-proxy-state="pending"
      />
    );
  }
  return (
    <div
      className="kator-preview-onboarding kator-preview-proxy"
      role="status"
      data-proxy-state={state}
    >
      <strong title={label}>{label}</strong>
      {state === 'failed' && status ? (
        <>
          <InlineError>{proxyFailureText(status)}</InlineError>
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        </>
      ) : state === 'cancelled' ? (
        <>
          <span className="kator-muted">Preview preparation was stopped.</span>
          <Button size="sm" onClick={onRetry}>
            Start again
          </Button>
        </>
      ) : (
        <>
          <span className="kator-muted">{proxyPhaseText(status)}. You can keep editing.</span>
          <Progress
            ariaLabel="Preview preparation"
            value={typeof progress === 'number' ? progress * 100 : null}
          />
          {waiting ? (
            <Button size="sm" variant="secondary" onClick={onCancel}>
              Stop
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
