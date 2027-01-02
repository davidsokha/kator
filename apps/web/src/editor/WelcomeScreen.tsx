import { useEffect, useState, useSyncExternalStore } from 'react';
import type {
  LocalModelId,
  ProviderAccount,
  ProviderKind,
  TelemetryLevel,
  TelemetryStatusResponse,
} from '@kator/contracts';
import { useI18n, type SupportedLocale } from '../i18n/index.js';
import {
  CheckIcon,
  KatorMark,
  LightningIcon,
  MicrophoneIcon,
  ProviderIcon,
  UserSoundIcon,
} from '../ui/icons.js';
import { Button, InlineError, Progress, Segmented } from '../ui/primitives.js';
import type { DiagnosticsApi } from './DiagnosticsSettings.js';
import { localModelsStore, type LocalAiApi } from './local-models-store.js';
import { useProviderAccounts, type ProviderAccountsApi } from './ProviderList.js';

export const WELCOME_COMPLETED_STORAGE_KEY = 'kator.welcomeCompleted';

export function isWelcomeCompleted(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' &&
      localStorage.getItem(WELCOME_COMPLETED_STORAGE_KEY) === '1'
    );
  } catch {
    return false;
  }
}

export function markWelcomeCompleted(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WELCOME_COMPLETED_STORAGE_KEY, '1');
    }
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export interface WelcomeScreenProps {
  readonly providerAccountsApi?: ProviderAccountsApi | undefined;
  readonly localAiApi?: LocalAiApi | undefined;
  readonly diagnosticsApi?: DiagnosticsApi | undefined;
  readonly onOpenProviders?: (() => void) | undefined;
  readonly onOpenLocalAi?: (() => void) | undefined;
  readonly onComplete: () => void;
}

const PROVIDER_LABELS: Record<ProviderKind, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  mock: 'Mock',
};

const QUICK_LOCAL_MODELS: readonly {
  readonly id: LocalModelId;
  readonly titleKey: 'welcome.subtitlesTitle' | 'welcome.voiceTitle' | 'welcome.cudaTitle';
  readonly descKey: 'welcome.subtitlesDesc' | 'welcome.voiceDesc' | 'welcome.cudaDesc';
  readonly icon: 'subtitles' | 'voice' | 'cuda';
}[] = [
  {
    id: 'whisper-large-v3-turbo',
    titleKey: 'welcome.subtitlesTitle',
    descKey: 'welcome.subtitlesDesc',
    icon: 'subtitles',
  },
  {
    id: 'voxpocket-v6.3',
    titleKey: 'welcome.voiceTitle',
    descKey: 'welcome.voiceDesc',
    icon: 'voice',
  },
  {
    id: 'voxpocket-cuda',
    titleKey: 'welcome.cudaTitle',
    descKey: 'welcome.cudaDesc',
    icon: 'cuda',
  },
];

function isAccountReady(account: ProviderAccount): boolean {
  return account.status === 'signed_in';
}

export function WelcomeScreen({
  providerAccountsApi,
  localAiApi,
  diagnosticsApi,
  onOpenProviders,
  onOpenLocalAi,
  onComplete,
}: WelcomeScreenProps) {
  const { t, locale, setPreference, formatBytes } = useI18n();
  const providerState = useProviderAccounts(providerAccountsApi, true);
  const [showMoreProviders, setShowMoreProviders] = useState(false);
  const [telemetry, setTelemetry] = useState<TelemetryStatusResponse | null>(null);
  const [telemetryBusy, setTelemetryBusy] = useState(false);

  const localStore = localAiApi ? localModelsStore(localAiApi) : null;
  const localSnapshot = useSyncExternalStore(
    (listener) => (localStore ? localStore.subscribe(listener) : () => {}),
    () => (localStore ? localStore.getSnapshot() : null),
    () => null,
  );

  useEffect(() => {
    if (localStore) void localStore.load();
  }, [localStore]);

  useEffect(() => {
    if (!diagnosticsApi?.readTelemetry) return;
    let active = true;
    diagnosticsApi.readTelemetry().then(
      (next) => {
        if (active) setTelemetry(next);
      },
      () => {
        // Older servers without /api/telemetry keep welcome screen working.
      },
    );
    return () => {
      active = false;
    };
  }, [diagnosticsApi]);

  const accounts = (providerState.accounts ?? []).filter((a) => a.provider !== 'mock');
  const readyAccounts = accounts.filter(isAccountReady);
  const primaryAccounts = accounts.filter(
    (a) => a.status !== 'not_installed' || a.provider === 'claude' || a.provider === 'codex',
  );
  const extraAccounts = accounts.filter(
    (a) => a.status === 'not_installed' && a.provider !== 'claude' && a.provider !== 'codex',
  );
  const visibleAccounts = showMoreProviders ? accounts : primaryAccounts;

  async function changeTelemetry(level: TelemetryLevel) {
    if (
      !diagnosticsApi?.setTelemetryLevel ||
      !telemetry ||
      telemetry.lockedByEnv ||
      telemetryBusy
    ) {
      return;
    }
    if (level === telemetry.effectiveLevel) return;
    setTelemetryBusy(true);
    try {
      const updated = await diagnosticsApi.setTelemetryLevel(level);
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
    } finally {
      setTelemetryBusy(false);
    }
  }

  const confirmDisclosure =
    telemetry?.effectiveLevel === 'basic' && diagnosticsApi?.setTelemetryLevel
      ? diagnosticsApi.markTelemetryDisclosureSeen
      : undefined;

  function finish() {
    void confirmDisclosure?.().catch(() => undefined);
    markWelcomeCompleted();
    onComplete();
  }

  const readySummary =
    readyAccounts.length > 0
      ? t('welcome.agentsReady', { count: readyAccounts.length })
      : t('welcome.subtitle');

  return (
    <div className="kator-welcome" role="region" aria-label={t('welcome.title')}>
      <div className="kator-welcome__inner">
        <header className="kator-welcome__header">
          <div className="kator-welcome__heading">
            <div className="kator-welcome__brand">
              <KatorMark size={24} />
              <span className="kator-welcome__brand-name">Kator</span>
            </div>
            <h1 className="kator-welcome__title">
              <span>{t('welcome.title')}</span>{' '}
              <span className="kator-welcome__title-muted">{readySummary}</span>
            </h1>
          </div>
          <Segmented<SupportedLocale>
            ariaLabel="Language"
            value={locale}
            onChange={setPreference}
            options={[
              { value: 'en', label: 'English' },
              { value: 'km', label: 'ខ្មែរ' },
            ]}
          />
        </header>

        <section className="kator-welcome__section" aria-labelledby="kator-welcome-agents">
          <h2 id="kator-welcome-agents" className="kator-welcome__section-label">
            {t('welcome.sectionAgents')}
          </h2>
          <div className="kator-welcome__rows">
            {providerState.error ? <InlineError>{providerState.error.message}</InlineError> : null}
            {visibleAccounts.length > 0 ? (
              visibleAccounts.map((account) => {
                const ready = isAccountReady(account);
                const busy = providerState.pending === account.provider;
                const subtitle = ready
                  ? (account.plan ?? account.email ?? t('welcome.agentReadySub'))
                  : account.status === 'not_installed'
                    ? t('welcome.agentNotInstalled')
                    : t('welcome.agentSignInSub');

                return (
                  <div key={account.provider} className="kator-welcome__row">
                    <div className="kator-welcome__row-left">
                      <span className="kator-welcome__icon-box" aria-hidden="true">
                        <ProviderIcon provider={account.provider} size={16} />
                      </span>
                      <div className="kator-welcome__row-copy">
                        <span className="kator-welcome__row-title">
                          {PROVIDER_LABELS[account.provider]}
                        </span>
                        <span className="kator-muted">{subtitle}</span>
                      </div>
                    </div>
                    {ready ? (
                      <span className="kator-welcome__ready">
                        <CheckIcon size={12} />
                        <span>{t('welcome.ready')}</span>
                      </span>
                    ) : account.status === 'not_installed' ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void providerState.run(
                            (api) => api.install(account.provider),
                            account.provider,
                          )
                        }
                      >
                        {t('welcome.install')}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void providerState.run(
                            (api) => api.signIn(account.provider),
                            account.provider,
                          )
                        }
                      >
                        {t('welcome.signIn')}
                      </Button>
                    )}
                  </div>
                );
              })
            ) : providerState.checking ? (
              <div className="kator-welcome__row">
                <span className="kator-muted">{t('welcome.checkingAgents')}</span>
              </div>
            ) : (
              <div className="kator-welcome__row">
                <div className="kator-welcome__row-copy">
                  <span className="kator-welcome__row-title">{t('welcome.noAgentsTitle')}</span>
                  <span className="kator-muted">{t('welcome.noAgentsDesc')}</span>
                </div>
                {onOpenProviders ? (
                  <Button size="sm" variant="secondary" onClick={onOpenProviders}>
                    {t('welcome.openProviders')}
                  </Button>
                ) : null}
              </div>
            )}

            {!showMoreProviders && extraAccounts.length > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                className="kator-welcome__more-btn"
                onClick={() => setShowMoreProviders(true)}
              >
                {t('welcome.moreProviders', { count: extraAccounts.length })}
              </Button>
            ) : null}
          </div>
        </section>

        <section className="kator-welcome__section" aria-labelledby="kator-welcome-local-ai">
          <h2 id="kator-welcome-local-ai" className="kator-welcome__section-label">
            {t('welcome.sectionLocalAi')}
          </h2>
          <div className="kator-welcome__rows">
            {QUICK_LOCAL_MODELS.map((item) => {
              const pkg = localSnapshot?.response?.models.find((m) => m.package.id === item.id);
              const op = localSnapshot?.operations.get(item.id);
              const installed = pkg?.state === 'installed';
              const busy = op !== undefined;
              const totalBytes = pkg?.package.totalBytes ?? 0;
              const progressPct =
                busy && pkg?.installedBytes && totalBytes > 0
                  ? Math.round((pkg.installedBytes / totalBytes) * 100)
                  : undefined;
              const icon =
                item.icon === 'subtitles' ? (
                  <MicrophoneIcon size={16} />
                ) : item.icon === 'voice' ? (
                  <UserSoundIcon size={16} />
                ) : (
                  <LightningIcon size={16} />
                );

              return (
                <div key={item.id} className="kator-welcome__row">
                  <div className="kator-welcome__row-left">
                    <span className="kator-welcome__icon-box" aria-hidden="true">
                      {icon}
                    </span>
                    <div className="kator-welcome__row-copy">
                      <span className="kator-welcome__row-title">{t(item.titleKey)}</span>
                      <span className="kator-muted">
                        {t(item.descKey)}
                        {totalBytes > 0 ? ` · ${formatBytes(totalBytes)}` : ''}
                      </span>
                    </div>
                  </div>
                  {installed ? (
                    <span className="kator-welcome__ready">
                      <CheckIcon size={12} />
                      <span>{t('welcome.ready')}</span>
                    </span>
                  ) : busy ? (
                    <div className="kator-welcome__progress">
                      <Progress
                        value={progressPct}
                        ariaLabel={t(item.titleKey)}
                        className="kator-welcome__progress-bar"
                      />
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        if (localStore && pkg && localAiApi?.downloadModel) {
                          const downloadModel = localAiApi.downloadModel;
                          void localStore.run(item.id, 'download', () => downloadModel(item.id));
                        } else if (onOpenLocalAi) {
                          onOpenLocalAi();
                        }
                      }}
                    >
                      {t('welcome.setup')}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {telemetry && diagnosticsApi?.setTelemetryLevel ? (
          <section className="kator-welcome__section" aria-labelledby="kator-welcome-diagnostics">
            <h2 id="kator-welcome-diagnostics" className="kator-welcome__section-label">
              {t('welcome.sectionDiagnostics')}
            </h2>
            <div className="kator-welcome__rows">
              <div className="kator-welcome__row">
                <div className="kator-welcome__row-copy">
                  <span className="kator-welcome__row-title">{t('welcome.telemetryTitle')}</span>
                  <span className="kator-muted">{t('welcome.telemetryDesc')}</span>
                </div>
                <Segmented<TelemetryLevel>
                  ariaLabel={t('welcome.telemetryTitle')}
                  value={telemetry.effectiveLevel}
                  disabled={telemetryBusy || telemetry.lockedByEnv}
                  onChange={(next) => void changeTelemetry(next)}
                  options={[
                    { value: 'off', label: t('settings.diagnostics.telemetryOff') },
                    { value: 'basic', label: t('settings.diagnostics.telemetryBasic') },
                    { value: 'full', label: t('settings.diagnostics.telemetryFull') },
                  ]}
                />
              </div>
            </div>
          </section>
        ) : null}

        <footer className="kator-welcome__footer">
          <span className="kator-muted">{t('welcome.footerHint')}</span>
          <div className="kator-welcome__footer-actions">
            <Button
              size="md"
              variant="ghost"
              disabled={telemetryBusy}
              data-agent-confirm={confirmDisclosure ? t('welcome.telemetryDesc') : undefined}
              onClick={finish}
            >
              {t('welcome.skip')}
            </Button>
            <Button
              size="md"
              variant="primary"
              disabled={telemetryBusy}
              data-agent-confirm={confirmDisclosure ? t('welcome.telemetryDesc') : undefined}
              onClick={finish}
            >
              {t('welcome.start')}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
