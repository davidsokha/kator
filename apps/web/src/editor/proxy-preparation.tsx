import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProxyPreparationStatus } from '../agent-client.js';
import { translate, useI18n, type MessageKey, type SupportedLocale } from '../i18n/index.js';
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
const FIRST_POLL_MS = 100;

/** A short clip is built in a moment, so the first questions come soon and later ones each second. */
const pollDelay = (asked: number) => Math.min(POLL_MS, FIRST_POLL_MS * 2 ** asked);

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

const NONE_AHEAD: readonly (string | undefined)[] = [];

/**
 * Starts and follows the builds for the given proxy URLs. `ahead` lists previews that will be
 * needed later: they are built one at a time, only while nothing on screen is waiting. Without an API (a development fixture,
 * a test) every URL counts as ready, which keeps the earlier behavior.
 */
export function useProxyPreparation(
  urls: readonly (string | undefined)[],
  api: ProxyPreparationApi | undefined,
  ahead: readonly (string | undefined)[] = NONE_AHEAD,
  scrubbing = false,
): ProxyPreparationView {
  const [statuses, setStatuses] = useState<ReadonlyMap<string, ProxyPreparationStatus>>(
    () => new Map(),
  );
  const running = useRef(new Map<string, { stop: boolean }>());
  const stoppedByPerson = useRef(new Set<string>());
  const revalidated = useRef(new Set<string>());
  /** Ready previews whose clip left the screen, to check again when it comes back. */
  const unconfirmed = useRef(new Set<string>());
  /** Clips further along the timeline that were already asked for once. */
  const askedAhead = useRef(new Set<string>());
  const apiRef = useRef(api);
  apiRef.current = api;
  const lastApi = useRef(api);
  const targets = new Map<string, ProxyTarget>();
  for (const url of urls) {
    const target = parseProxyUrl(url);
    if (target) targets.set(target.key, target);
  }
  const targetKeys = [...targets.keys()].sort().join(',');
  const later = new Map<string, ProxyTarget>();
  for (const url of ahead) {
    const target = parseProxyUrl(url);
    if (target && !targets.has(target.key)) later.set(target.key, target);
  }
  const laterKeys = [...later.keys()].join(',');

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
          for (let asked = 0; status && !handle.stop; asked += 1) {
            // A status for another audio choice (it changed meanwhile) is never taken for this
            // one; the editor moves to the new choice's URL instead.
            if (status.audio !== undefined && status.audio !== target.audio) break;
            record(target.key, status);
            if (TERMINAL.has(status.state)) break;
            await new Promise((resolve) => setTimeout(resolve, pollDelay(asked)));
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

  // Ready describes a file the server may evict later. A clip that comes back is shown at once and
  // the server is asked again meanwhile: a preview that is gone comes back as a build, or as a
  // video error that `revalidate` handles. Waiting for the answer first would blank the picture.
  useEffect(() => {
    const wanted = new Set(targetKeys.split(','));
    for (const key of revalidated.current) if (!wanted.has(key)) revalidated.current.delete(key);
    for (const [key, status] of statuses) {
      if (status.state === 'ready' && !wanted.has(key)) unconfirmed.current.add(key);
    }
  }, [targetKeys, statuses]);

  // Another API means other previews on the server (another project or preview storage), so what
  // was known no longer holds. Before the effect below, which then asks for them again.
  useEffect(() => {
    if (lastApi.current === api) return;
    lastApi.current = api;
    for (const handle of running.current.values()) handle.stop = true;
    running.current.clear();
    revalidated.current.clear();
    unconfirmed.current.clear();
    askedAhead.current.clear();
    setStatuses(new Map());
  }, [api]);

  useEffect(() => {
    if (!api) return;
    for (const target of targets.values()) {
      const known = statuses.get(target.key);
      if (known?.state === 'ready') {
        if (!scrubbing && unconfirmed.current.delete(target.key)) {
          follow(target, 'prepare');
        }
        continue;
      }
      if (stoppedByPerson.current.has(target.key)) continue;
      if (known && TERMINAL.has(known.state)) continue;
      follow(target, 'prepare');
    }
    // `statuses` is read to avoid restarting a finished build; `targetKeys` drives the effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, targetKeys, statuses, follow, scrubbing]);

  // One preview at a time, and only once everything on screen is settled, so work for later never
  // holds up the clip being watched. Each is asked for once: a preview the server evicted to make
  // room must not start the round again. A failure is left for when the clip is on screen.
  const waiting = [...targets.keys()].some((key) => {
    const state = statuses.get(key)?.state;
    return state === undefined || !TERMINAL.has(state);
  });
  const [aheadRound, setAheadRound] = useState(0);
  useEffect(() => {
    if (!api || waiting) return undefined;
    const next = [...later.values()].find(
      (target) => !askedAhead.current.has(target.key) && !statuses.has(target.key),
    );
    if (!next) return undefined;
    let stopped = false;
    void (async () => {
      try {
        let status = await api.prepare(next.assetId);
        for (let asked = 0; !stopped && !TERMINAL.has(status.state); asked += 1) {
          await new Promise((resolve) => setTimeout(resolve, pollDelay(asked)));
          if (stopped) return;
          status = await api.status(next.assetId);
        }
        if (stopped) return;
        if (status.state === 'ready' && (status.audio ?? next.audio) === next.audio) {
          record(next.key, status);
        }
      } catch {
        // Asked again, with its error shown, when the clip is on screen.
      }
      if (stopped) return;
      askedAhead.current.add(next.key);
      setAheadRound((round) => round + 1);
    })();
    return () => {
      stopped = true;
    };
    // `statuses` only skips previews already known; following it would restart the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, laterKeys, waiting, aheadRound, record]);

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

const PHASE_KEYS: Readonly<Record<string, MessageKey>> = {
  idle: 'proxy.phase.idle',
  queued: 'proxy.phase.queued',
  preparing: 'proxy.phase.preparing',
  generating: 'proxy.phase.generating',
  verifying: 'proxy.phase.verifying',
};

/** What a queued preview is waiting behind, by the server's closed set of job kinds. */
const WAITING_KEYS: Readonly<Record<string, MessageKey>> = {
  preview: 'proxy.wait.preview',
  'contact-sheet': 'proxy.wait.contactSheet',
  'frame-sheet': 'proxy.wait.frameSheet',
  'title-card': 'proxy.wait.titleCard',
  caption: 'proxy.wait.caption',
  waveform: 'proxy.wait.waveform',
  beats: 'proxy.wait.beats',
  'audio-extraction': 'proxy.wait.audioExtraction',
  subtitles: 'proxy.wait.subtitles',
  'local-ocr': 'proxy.wait.localOcr',
};

/** The line under the clip name while its preview is on its way. */
export function proxyPhaseText(
  status: ProxyPreparationStatus | undefined,
  locale: SupportedLocale = 'en',
): string {
  const state = status?.state ?? 'idle';
  if (state === 'queued' && status?.waitingFor) {
    const waitingKey = WAITING_KEYS[status.waitingFor];
    return translate(locale, waitingKey ?? 'proxy.phase.queued');
  }
  const phaseKey = PHASE_KEYS[state];
  return translate(locale, phaseKey ?? 'proxy.phase.idle');
}

/** The larger preview storage would allow this video, and is not already refused here. */
const largerStorageHelps = (status: ProxyPreparationStatus) =>
  status.cacheProfile === 'standard' &&
  !status.cacheFallbackReason &&
  (status.error === 'DERIVED_ARTIFACT_TOO_LARGE' ||
    status.error === 'PROXY_ESTIMATE_EXCEEDS_CAPACITY');

/** Plain wording for each closed failure code; no file names or paths. */
export function proxyFailureText(
  status: ProxyPreparationStatus,
  locale: SupportedLocale = 'en',
): string {
  const profileHint =
    status.cacheFallbackReason === 'RAM_BACKED_LOCATION'
      ? translate(locale, 'proxy.cacheHint.ram')
      : status.cacheFallbackReason === 'INSIDE_PROJECT_FOLDER'
        ? translate(locale, 'proxy.cacheHint.insideProject')
        : status.cacheFallbackReason === 'LOCATION_UNAVAILABLE'
          ? translate(locale, 'proxy.cacheHint.unavailable')
          : '';
  switch (status.error) {
    case 'DERIVED_ARTIFACT_TOO_LARGE':
    case 'PROXY_ESTIMATE_EXCEEDS_CAPACITY':
      return translate(
        locale,
        profileHint
          ? 'proxy.err.tooLargeRefused'
          : status.cacheProfile === 'standard'
            ? 'proxy.err.tooLargeStandard'
            : 'proxy.err.tooLargeExtended',
        { hint: profileHint },
      );
    case 'INSUFFICIENT_DISK_SPACE':
    case 'INSUFFICIENT_CACHE_BUDGET':
      return translate(locale, 'proxy.err.diskSpace');
    case 'MEDIA_JOB_QUEUE_FULL':
      return translate(locale, 'proxy.err.queueFull');
    case 'ORIGINAL_MEDIA_CHANGED':
      return translate(locale, 'proxy.err.originalChanged');
    case 'UNSUPPORTED_NONZERO_START_TIME':
    case 'UNSUPPORTED_AUDIO_START_OFFSET':
    case 'SOURCE_TIMING_UNAVAILABLE':
    case 'UNSUPPORTED_VFR_TIMING':
      return translate(locale, 'proxy.err.timingUnsupported');
    case 'AUDIO_CHOICE_REQUIRED':
    case 'AUDIO_SELECTION_INVALID':
      return translate(locale, 'proxy.err.audioChoice');
    default:
      return translate(locale, 'proxy.err.generic');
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
  onOpenStorage,
}: {
  readonly status: ProxyPreparationStatus | undefined;
  readonly label: string;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  /** Opens the preview storage setting. */
  readonly onOpenStorage?: (() => void) | undefined;
}) {
  const { locale, t } = useI18n();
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
          <InlineError>{proxyFailureText(status, locale)}</InlineError>
          {onOpenStorage && largerStorageHelps(status) ? (
            <Button size="sm" aria-haspopup="dialog" onClick={onOpenStorage}>
              {t('proxy.openStorage')}
            </Button>
          ) : (
            <Button size="sm" onClick={onRetry}>
              {t('proxy.tryAgain')}
            </Button>
          )}
        </>
      ) : state === 'cancelled' ? (
        <>
          <span className="kator-muted">{t('proxy.stopped')}</span>
          <Button size="sm" onClick={onRetry}>
            {t('proxy.startAgain')}
          </Button>
        </>
      ) : (
        <>
          <span className="kator-muted">
            {t('proxy.keepEditing', { phase: proxyPhaseText(status, locale) })}
          </span>
          <Progress
            ariaLabel={t('proxy.progressAria')}
            value={typeof progress === 'number' ? progress * 100 : null}
          />
          {waiting ? (
            <Button size="sm" variant="secondary" onClick={onCancel}>
              {t('proxy.stop')}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
