import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  DiagnosticBundle,
  DiagnosticClearResponse,
  DiagnosticSettingsResponse,
  TelemetryLevel,
  TelemetrySettingsResponse,
  TelemetryStatusResponse,
} from '@kator/contracts';
import { useI18n } from '../i18n/index.js';
import { Button, InlineError, Modal, Notice, Select, SwitchField } from '../ui/primitives.js';
import { RuntimeResourceMonitor, type RuntimeMonitorApi } from './RuntimeResourceMonitor.js';

export interface DiagnosticsApi {
  readonly read: () => Promise<DiagnosticBundle>;
  readonly setEnabled: (enabled: boolean) => Promise<DiagnosticSettingsResponse>;
  readonly clear: () => Promise<DiagnosticClearResponse>;
  readonly readTelemetry?: () => Promise<TelemetryStatusResponse>;
  readonly setTelemetryLevel?: (level: TelemetryLevel) => Promise<TelemetrySettingsResponse>;
}

const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err);

function downloadBundleJson(json: string) {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'kator-diagnostics.json';
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function DiagnosticsSettings({
  api,
  runtimeApi,
}: {
  readonly api: DiagnosticsApi;
  readonly runtimeApi?: RuntimeMonitorApi | null;
}) {
  const { t, tPlural, formatBytes } = useI18n();
  const [bundle, setBundle] = useState<DiagnosticBundle | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryStatusResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    api.read().then(
      (next) => active && setBundle(next),
      (err: unknown) => active && setError(errorMessage(err)),
    );
    if (api.readTelemetry) {
      api.readTelemetry().then(
        (next) => active && setTelemetry(next),
        () => {
          // Older servers without /api/telemetry keep local diagnostics working.
        },
      );
    }
    return () => {
      active = false;
    };
  }, [api]);

  async function toggleEnabled(enabled: boolean) {
    if (busy || bundle === null) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.setEnabled(enabled);
      setBundle((prev) => (prev ? { ...prev, enabled: updated.enabled } : prev));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function changeTelemetryLevel(nextLevel: TelemetryLevel) {
    if (busy || !api.setTelemetryLevel || !telemetry || telemetry.lockedByEnv) return;
    if (nextLevel === telemetry.level) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.setTelemetryLevel(nextLevel);
      if (api.readTelemetry) {
        setTelemetry(await api.readTelemetry());
      } else {
        setTelemetry((prev) =>
          prev
            ? {
                ...prev,
                level: updated.level,
                effectiveLevel: updated.effectiveLevel,
                lockedByEnv: updated.lockedByEnv,
              }
            : prev,
        );
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function openInspect() {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      setBundle(await api.read());
      setInspectOpen(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function openTelemetryPreview() {
    if (!api.readTelemetry) return;
    setBusy(true);
    setError(null);
    try {
      setTelemetry(await api.readTelemetry());
      setPreviewOpen(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirmClear() {
    setBusy(true);
    setError(null);
    try {
      const result = await api.clear();
      setBundle(result.bundle);
      setConfirmClearOpen(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const formattedJson = bundle ? JSON.stringify(bundle, null, 2) : '';
  const formattedTelemetryJson = telemetry ? JSON.stringify(telemetry.preview, null, 2) : '';

  async function copyReport() {
    if (!formattedJson || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(formattedJson);
      setCopied(true);
    } catch {
      setError(t('settings.diagnostics.copyFailed'));
    }
  }

  const storageSummary = bundle
    ? tPlural('settings.diagnostics.storage', bundle.events.length, {
        used: formatBytes(bundle.diskStorageBytes),
        max: formatBytes(bundle.retentionPolicy.maxBytes),
        days: bundle.retentionPolicy.maxDays,
      })
    : t('settings.diagnostics.hint');

  const telemetryDescription = telemetry
    ? telemetry.effectiveLevel === 'off'
      ? t('settings.diagnostics.telemetryOffHint')
      : telemetry.effectiveLevel === 'basic'
        ? t('settings.diagnostics.telemetryBasicHint')
        : t('settings.diagnostics.telemetryFullHint')
    : '';

  return (
    <>
      <RuntimeResourceMonitor api={runtimeApi} />
      <div className="kator-settings__group">
        <h4 className="kator-settings__group-title">{t('settings.diagnostics.title')}</h4>
        <div className="kator-settings__card">
          <div className="kator-settings__row">
            <SwitchField
              label={t('settings.diagnostics.localLabel')}
              description={t('settings.diagnostics.localDesc')}
              checked={bundle?.enabled ?? true}
              disabled={bundle === null || busy}
              onChange={(next) => void toggleEnabled(next)}
            />
          </div>
          <div className="kator-settings__row">
            <div className="kator-settings__row-copy">
              <span className="kator-settings__row-label">
                {t('settings.diagnostics.reportLabel')}
              </span>
              <span className="kator-muted">{storageSummary}</span>
            </div>
            <div className="kator-diagnostics__actions">
              <Button
                size="md"
                variant="secondary"
                disabled={bundle === null || busy}
                onClick={() => void openInspect()}
              >
                {t('settings.diagnostics.inspectBtn')}
              </Button>
              <Button
                size="md"
                variant="ghost"
                disabled={
                  bundle === null ||
                  busy ||
                  (bundle.events.length === 0 && bundle.diskStorageBytes === 0)
                }
                onClick={() => setConfirmClearOpen(true)}
              >
                {t('settings.diagnostics.clearBtn')}
              </Button>
            </div>
          </div>

          {telemetry && api.setTelemetryLevel ? (
            <div className="kator-settings__row">
              <div className="kator-settings__row-copy">
                <span className="kator-settings__row-label">
                  {t('settings.diagnostics.telemetryLabel')}
                </span>
                {telemetry.lockedByEnv ? (
                  <span className="kator-muted">
                    {t('settings.diagnostics.telemetryLocked', {
                      env: telemetry.envReason ?? 'DO_NOT_TRACK',
                    })}
                  </span>
                ) : (
                  <span className="kator-muted">
                    {telemetryDescription}{' '}
                    <a
                      className="kator-diagnostics__learn-more"
                      href="https://github.com/davidsokha/kator/blob/main/PRIVACY.md#optional-usage-and-reliability-telemetry"
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t('settings.diagnostics.telemetryLearnMore')}
                    </a>
                  </span>
                )}
              </div>
              <div className="kator-diagnostics__telemetry-controls">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void openTelemetryPreview()}
                >
                  {t('settings.diagnostics.telemetryPreviewBtn')}
                </Button>
                <Select
                  ariaLabel={t('settings.diagnostics.telemetryLabel')}
                  size="md"
                  value={telemetry.effectiveLevel}
                  disabled={busy || telemetry.lockedByEnv}
                  options={[
                    { value: 'off' as const, label: t('settings.diagnostics.telemetryOff') },
                    { value: 'basic' as const, label: t('settings.diagnostics.telemetryBasic') },
                    { value: 'full' as const, label: t('settings.diagnostics.telemetryFull') },
                  ]}
                  onChange={(next) => void changeTelemetryLevel(next)}
                />
              </div>
            </div>
          ) : null}
        </div>

        {error !== null ? <InlineError>{error}</InlineError> : null}

        {/* Outside the settings dialog, whose own layout rules would apply to this one. */}
        {inspectOpen && bundle
          ? createPortal(
              <Modal
                open
                onClose={() => setInspectOpen(false)}
                title={t('settings.diagnostics.inspectTitle')}
                description={t('settings.diagnostics.inspectDesc')}
                size="lg"
                footer={
                  <>
                    <Button variant="secondary" onClick={() => void copyReport()}>
                      {copied
                        ? t('settings.diagnostics.copiedBtn')
                        : t('settings.diagnostics.copyBtn')}
                    </Button>
                    <Button variant="primary" onClick={() => downloadBundleJson(formattedJson)}>
                      {t('settings.diagnostics.saveBtn')}
                    </Button>
                  </>
                }
              >
                <Notice tone="info">{t('settings.diagnostics.reviewNotice')}</Notice>
                <pre className="kator-diagnostics__preview">{formattedJson}</pre>
              </Modal>,
              document.body,
            )
          : null}

        {previewOpen && telemetry
          ? createPortal(
              <Modal
                open
                onClose={() => setPreviewOpen(false)}
                title={t('settings.diagnostics.telemetryPreviewTitle')}
                description={t('settings.diagnostics.telemetryPreviewDesc', {
                  endpoint: telemetry.endpoint,
                })}
                size="lg"
              >
                <Notice tone="info">
                  {telemetry.effectiveLevel === 'off'
                    ? t('settings.diagnostics.telemetryPreviewOffNotice')
                    : t('settings.diagnostics.telemetryPreviewOnNotice')}
                </Notice>
                <pre className="kator-diagnostics__preview">{formattedTelemetryJson}</pre>
              </Modal>,
              document.body,
            )
          : null}

        {confirmClearOpen
          ? createPortal(
              <Modal
                open
                onClose={() => {
                  if (!busy) setConfirmClearOpen(false);
                }}
                title={t('settings.diagnostics.clearTitle')}
                description={t('settings.diagnostics.clearDesc')}
                size="sm"
                footer={
                  <>
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setConfirmClearOpen(false)}
                    >
                      {t('common.cancel')}
                    </Button>
                    <Button
                      variant="danger"
                      disabled={busy}
                      data-agent-confirm="Clears local diagnostic logs from this computer"
                      onClick={() => void confirmClear()}
                    >
                      {t('settings.diagnostics.confirmClearBtn')}
                    </Button>
                  </>
                }
              >
                <p className="kator-settings__hint">{t('settings.diagnostics.clearKeepNotice')}</p>
              </Modal>,
              document.body,
            )
          : null}
      </div>
    </>
  );
}
