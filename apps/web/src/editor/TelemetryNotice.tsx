import { useEffect, useState } from 'react';
import {
  DEFAULT_TELEMETRY_LEVEL,
  type TelemetryLevel,
  type TelemetryNoticeResponse,
} from '@kator/contracts';
import { useI18n } from '../i18n/index.js';
import { Button, InlineError } from '../ui/primitives.js';

export interface TelemetryNoticeApi {
  readonly read: () => Promise<TelemetryNoticeResponse>;
  /** Kator sends nothing by default until this was called. */
  readonly markShown: () => Promise<unknown>;
  readonly setLevel: (level: TelemetryLevel) => Promise<unknown>;
}

export const TELEMETRY_NOTICE_TIMEOUT_MS = 8_000;

/** Tells the user once that usage stats are on by default, with the choice to turn them off. */
export function TelemetryNotice({ api }: { readonly api: TelemetryNoticeApi }) {
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible');

  useEffect(() => {
    let active = true;
    api.read().then(
      (notice) => active && setPending(notice.pending),
      // Without an answer nothing was shown, so Kator sends nothing.
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [api]);

  // A window in the background has not shown anything yet.
  useEffect(() => {
    const sync = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  useEffect(() => {
    if (!pending || !pageVisible) return;
    api.markShown().catch(() => undefined);
  }, [api, pending, pageVisible]);

  // Hide on its own, keeping the notice unanswered so it returns next time. Paused while the
  // user is reading or interacting with it, and kept open after a failed save so it can retry.
  useEffect(() => {
    if (!pending || !pageVisible || busy || failed || paused) return;
    const timer = setTimeout(() => setPending(false), TELEMETRY_NOTICE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pending, pageVisible, busy, failed, paused]);

  if (!pending) return null;

  async function choose(level: TelemetryLevel) {
    setBusy(true);
    setFailed(false);
    try {
      // Another window may have saved a choice since; OK must not replace it.
      if (level === 'off' || (await api.read()).pending) await api.setLevel(level);
      setPending(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="kator-telemetry-notice"
      aria-label={t('telemetryNotice.title')}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <strong>{t('telemetryNotice.title')}</strong>
      <p>{t('telemetryNotice.body')}</p>
      {failed ? <InlineError>{t('telemetryNotice.failed')}</InlineError> : null}
      <div className="kator-telemetry-notice__actions">
        <Button variant="secondary" disabled={busy} onClick={() => void choose('off')}>
          {t('telemetryNotice.turnOff')}
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => void choose(DEFAULT_TELEMETRY_LEVEL)}
        >
          {t('telemetryNotice.ok')}
        </Button>
      </div>
    </section>
  );
}
