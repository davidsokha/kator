import { useEffect, useState } from 'react';
import type { PreviewStorageResponse, PreviewStorageSize } from '@kator/contracts';
import { useI18n } from '../i18n/index.js';
import { InlineError, Segmented } from '../ui/primitives.js';

export interface PreviewStorageApi {
  readonly read: () => Promise<PreviewStorageResponse>;
  readonly write: (size: PreviewStorageSize) => Promise<PreviewStorageResponse>;
}

const message = (err: unknown) =>
  err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err);

/** Settings row: how much space a project's previews may use, which limits how long a video can be. */
export function PreviewStorageSettings({ api }: { readonly api: PreviewStorageApi }) {
  const { t } = useI18n();
  const [size, setSize] = useState<PreviewStorageSize | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api.read().then(
      (next) => active && setSize(next.size),
      (err: unknown) => active && setError(message(err)),
    );
    return () => {
      active = false;
    };
  }, [api]);

  async function choose(next: PreviewStorageSize) {
    if (next === size || saving) return;
    setSaving(true);
    setError(null);
    try {
      setSize((await api.write(next)).size);
    } catch (err) {
      setError(message(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="kator-settings__row">
        <div className="kator-settings__row-copy">
          <span className="kator-settings__row-label">{t('settings.previewStorage')}</span>
          <span className="kator-muted">
            {t(
              size === 'extended'
                ? 'settings.previewStorage.extendedHint'
                : 'settings.previewStorage.standardHint',
            )}
          </span>
        </div>
        <Segmented
          ariaLabel={t('settings.previewStorage')}
          size="lg"
          fit="content"
          value={size}
          disabled={size === null}
          options={[
            { value: 'standard' as const, label: '512 MB' },
            { value: 'extended' as const, label: '2 GB' },
          ]}
          onChange={(next) => void choose(next)}
        />
      </div>
      {error !== null ? <InlineError>{error}</InlineError> : null}
    </>
  );
}
