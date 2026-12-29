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

/** Tells the user once that usage stats are on by default, with the choice to turn them off. */
export function TelemetryNotice({ api }: { readonly api: TelemetryNoticeApi }) {
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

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
    if (!pending) return;
    const report = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', report);
      api.markShown().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', report);
    report();
    return () => document.removeEventListener('visibilitychange', report);
  }, [api, pending]);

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
    <section className="kator-telemetry-notice" aria-label={t('telemetryNotice.title')}>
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
