import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { HardwareInfo } from '@kator/contracts';
import { useI18n } from '../i18n/index.js';
import {
  AudioWaveformIcon,
  CpuIcon,
  GraphicsCardIcon,
  HardDriveIcon,
  InfoIcon,
  MemoryIcon,
  MicrophoneIcon,
} from '../ui/icons.js';
import { Button, InlineError } from '../ui/primitives.js';
import { ProviderCheck } from './ProviderList.js';

export interface HardwareApi {
  readonly read: () => Promise<HardwareInfo>;
}

/** The last answer per connection, so the page opens complete the next time. */
const known = new WeakMap<HardwareApi, { info: HardwareInfo; at: number }>();

/** Settings → Hardware: the computer that runs Kator, and which part of it local AI uses. */
export function HardwareSettings({
  api,
  onSpeedUpVoices,
}: {
  readonly api: HardwareApi;
  /** Opens NVIDIA acceleration in Local AI. */
  readonly onSpeedUpVoices?: (() => void) | undefined;
}) {
  const { t, formatBytes } = useI18n();
  const [shown, setShown] = useState(() => known.get(api) ?? null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    setChecking(true);
    setError(null);
    try {
      const next = { info: await api.read(), at: Date.now() };
      known.set(api, next);
      setShown(next);
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : '');
    } finally {
      setChecking(false);
    }
  }, [api]);
  useEffect(() => void read(), [read]);

  const info = shown?.info;
  const uses = info?.uses;
  const runsOn = (backend: 'gpu' | 'cuda' | 'vulkan' | 'cpu' | null) =>
    backend === null
      ? t('settings.localAi.status.unavailable')
      : backend === 'cpu'
        ? t('settings.hardware.processor')
        : `${uses?.gpu ?? t('settings.hardware.graphicsCard')}${backend === 'cuda' ? ' · CUDA' : ''}`;

  return (
    <section className="kator-settings__section" aria-labelledby="kator-settings-hardware">
      <div className="kator-settings__section-header">
        <h3 id="kator-settings-hardware" className="kator-settings__section-title">
          {t('settings.section.hardware')}
        </h3>
        <ProviderCheck
          state={{
            checking,
            checkedAt: shown?.at ?? null,
            checkAgain: () => void read(),
            error: error === null ? null : { provider: null },
          }}
        />
      </div>
      <p className="kator-settings__hint">{t('settings.hardware.hint')}</p>
      {error !== null ? (
        <InlineError>{error || t('settings.localAi.genericError')}</InlineError>
      ) : null}
      {info ? (
        <div className="kator-settings__group">
          <h4 className="kator-settings__group-title">{t('settings.hardware.computer')}</h4>
          <ul className="kator-provider-list" aria-label={t('settings.hardware.computer')}>
            <Row
              icon={<CpuIcon size={18} />}
              value={info.processor.name ?? t('settings.hardware.unknown')}
              label={t('settings.hardware.processor')}
              detail={t('settings.hardware.threads', { count: info.processor.threads })}
            />
            {info.graphics && info.graphics.length > 0 ? (
              info.graphics.map((item, index) => (
                <Row
                  key={index}
                  icon={<GraphicsCardIcon size={18} />}
                  value={item.name}
                  label={[
                    t(
                      item.kind === 'discrete'
                        ? 'settings.hardware.graphicsCard'
                        : item.kind === 'integrated'
                          ? 'settings.hardware.builtInGraphics'
                          : 'settings.hardware.graphics',
                    ),
                    item.driver ? t('settings.hardware.driver', { version: item.driver }) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  detail={item.memoryBytes === null ? null : formatBytes(item.memoryBytes)}
                />
              ))
            ) : (
              <Row
                icon={<GraphicsCardIcon size={18} />}
                value={t(
                  info.graphics ? 'settings.hardware.noGraphics' : 'settings.hardware.unknown',
                )}
                label={t('settings.hardware.graphics')}
              />
            )}
            <Row
              icon={<MemoryIcon size={18} />}
              value={formatBytes(info.memory.totalBytes)}
              label={t('settings.hardware.memory')}
              detail={t('settings.localAi.free', { size: formatBytes(info.memory.freeBytes) })}
            />
            <Row
              icon={<HardDriveIcon size={18} />}
              value={
                info.storage ? formatBytes(info.storage.totalBytes) : t('settings.hardware.unknown')
              }
              label={t('settings.hardware.storage')}
              detail={
                info.storage
                  ? t('settings.localAi.free', { size: formatBytes(info.storage.freeBytes) })
                  : null
              }
            />
            <Row
              icon={<InfoIcon size={18} />}
              value={info.system}
              label={t('settings.hardware.system')}
            />
          </ul>
        </div>
      ) : null}
      {uses ? (
        <div className="kator-settings__group">
          <h4 className="kator-settings__group-title">{t('settings.hardware.uses')}</h4>
          <ul className="kator-provider-list" aria-label={t('settings.hardware.uses')}>
            <Row
              icon={<MicrophoneIcon size={18} />}
              value={runsOn(uses.transcription)}
              label={t('settings.hardware.transcription')}
              detail={uses.transcription ? null : t('settings.hardware.engineMissing')}
            />
            <Row
              icon={<AudioWaveformIcon size={18} />}
              value={runsOn(uses.voice)}
              label={t('settings.hardware.voices')}
              detail={uses.voice ? null : t('settings.hardware.engineMissing')}
              action={
                uses.canAddCuda && onSpeedUpVoices ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={t('settings.hardware.speedUpAria')}
                    onClick={onSpeedUpVoices}
                  >
                    {t('settings.hardware.speedUp')}
                  </Button>
                ) : null
              }
            />
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function Row({
  icon,
  value,
  label,
  detail = null,
  action = null,
}: {
  readonly icon: ReactNode;
  readonly value: string;
  readonly label: string;
  readonly detail?: string | null;
  readonly action?: ReactNode;
}) {
  return (
    <li className="kator-provider-item">
      <div className="kator-provider-row">
        <span className="kator-provider-row__icon" aria-hidden="true">
          {icon}
        </span>
        <div className="kator-provider-row__copy">
          <span className="kator-settings__row-label">{value}</span>
          <span className="kator-provider-row__summary">{label}</span>
        </div>
        {detail !== null ? (
          <span className="kator-local-row__state kator-num">{detail}</span>
        ) : null}
        {action}
      </div>
    </li>
  );
}
