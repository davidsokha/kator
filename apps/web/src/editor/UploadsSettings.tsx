import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { UploadedCopy, UploadsResponse } from '@kator/contracts';
import { useI18n } from '../i18n/index.js';
import { Button, InlineError, Modal } from '../ui/primitives.js';

export interface UploadsApi {
  readonly list: () => Promise<UploadsResponse>;
  readonly remove: (ids: readonly string[]) => Promise<UploadsResponse>;
}

const message = (err: unknown) =>
  err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err);

/** Uploaded copies on this computer: what each is used by, and removal of the ones nothing uses. */
export function UploadsSettings({ api }: { readonly api: UploadsApi }) {
  const { t, tPlural, formatBytes } = useI18n();
  const [data, setData] = useState<UploadsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [targets, setTargets] = useState<readonly UploadedCopy[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    api.list().then(
      (next) => active && setData(next),
      (err: unknown) => active && setError(message(err)),
    );
    return () => {
      active = false;
    };
  }, [api]);

  async function confirmRemove() {
    setBusy(true);
    setError(null);
    try {
      setData(await api.remove(targets.map((item) => item.id)));
    } catch (err) {
      setError(message(err));
      await api.list().then(setData, () => {});
    } finally {
      setTargets([]);
      setBusy(false);
    }
  }

  // Copies a missing project may still need are removed one at a time, never in bulk.
  const unused =
    data?.uploads.filter((item) => item.usedBy.length === 0 && item.missingProjects.length === 0) ??
    [];
  const size = (items: readonly UploadedCopy[]) =>
    formatBytes(items.reduce((sum, item) => sum + item.sizeBytes, 0));
  const missing = [...new Set(targets.flatMap((item) => item.missingProjects))];

  return (
    <div className="kator-settings__group">
      <h4 className="kator-settings__group-title">{t('settings.uploads.title')}</h4>
      <div className="kator-settings__card">
        <div className="kator-settings__row">
          <div className="kator-settings__row-copy">
            <span className="kator-settings__row-label">
              {data
                ? data.uploads.length === 0
                  ? t('settings.uploads.none')
                  : tPlural('settings.uploads.total', data.uploads.length, {
                      size: formatBytes(data.totalBytes),
                    })
                : t('settings.uploads.title')}
            </span>
            <span className="kator-muted">{t('settings.uploads.hint')}</span>
          </div>
          {unused.length > 1 ? (
            <Button
              size="md"
              variant="secondary"
              disabled={busy}
              onClick={() => setTargets(unused)}
            >
              {t('settings.uploads.removeUnused', { size: size(unused) })}
            </Button>
          ) : null}
        </div>
        {error ? <InlineError>{error}</InlineError> : null}
        {data && data.uploads.length > 0 ? (
          <div className="kator-local-models">
            {data.uploads.map((item) => (
              <div key={item.id} className="kator-local-model">
                <div className="kator-local-model__copy">
                  <span className="kator-settings__row-label">{item.name}</span>
                  <span className="kator-local-model__meta">
                    {item.usedBy.length > 0
                      ? t('settings.uploads.usedBy', { names: item.usedBy.join(', ') })
                      : item.missingProjects.length > 0
                        ? t('settings.uploads.projectMissing', {
                            names: item.missingProjects.join(', '),
                          })
                        : t('settings.uploads.unused')}
                  </span>
                </div>
                <div className="kator-local-model__actions">
                  <span className="kator-local-model__size kator-num">
                    {formatBytes(item.sizeBytes)}
                  </span>
                  {item.usedBy.length === 0 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      aria-label={t('settings.uploads.removeNamed', { name: item.name })}
                      onClick={() => setTargets([item])}
                    >
                      {t('settings.localAi.removeBtn')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {/* Outside the settings dialog, whose own layout rules would apply to this one. */}
      {targets.length > 0
        ? createPortal(
            <Modal
              open
              onClose={() => {
                if (!busy) setTargets([]);
              }}
              title={
                targets.length === 1
                  ? t('settings.localAi.removeModalTitle', { model: targets[0]!.name })
                  : tPlural('settings.uploads.confirmTitle', targets.length)
              }
              description={t('settings.uploads.confirmDesc', { size: size(targets) })}
              size="sm"
              footer={
                <>
                  <Button variant="ghost" disabled={busy} onClick={() => setTargets([])}>
                    {t('common.cancel')}
                  </Button>
                  <Button
                    variant="danger"
                    disabled={busy}
                    data-agent-confirm="Permanently deletes uploaded copies from this computer"
                    onClick={() => void confirmRemove()}
                  >
                    {t('settings.uploads.confirmBtn')}
                  </Button>
                </>
              }
            >
              {missing.length > 0 ? (
                <p className="kator-settings__hint">
                  {t('settings.uploads.confirmMissing', { names: missing.join(', ') })}
                </p>
              ) : null}
            </Modal>,
            document.body,
          )
        : null}
    </div>
  );
}
