import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  DiagnosticBundle,
  DiagnosticClearResponse,
  DiagnosticSettingsResponse,
} from '@kator/contracts';
import { useI18n } from '../i18n/index.js';
import { Button, InlineError, Modal, Notice, SwitchField } from '../ui/primitives.js';

export interface DiagnosticsApi {
  readonly read: () => Promise<DiagnosticBundle>;
  readonly setEnabled: (enabled: boolean) => Promise<DiagnosticSettingsResponse>;
  readonly clear: () => Promise<DiagnosticClearResponse>;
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

export function DiagnosticsSettings({ api }: { readonly api: DiagnosticsApi }) {
  const { t, tPlural, formatBytes } = useI18n();
  const [bundle, setBundle] = useState<DiagnosticBundle | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    api.read().then(
      (next) => active && setBundle(next),
      (err: unknown) => active && setError(errorMessage(err)),
    );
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

  return (
    <div className="kator-settings__group">
      <h4 className="kator-settings__group-title">{t('settings.diagnostics.title')}</h4>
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
          <span className="kator-settings__row-label">{t('settings.diagnostics.reportLabel')}</span>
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
  );
}
