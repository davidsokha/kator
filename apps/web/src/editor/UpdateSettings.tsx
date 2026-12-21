import { useState } from 'react';
import type { ServerActivityKind } from '@kator/contracts';
import type { DesktopUpdate, UpdateErrorCode } from '../desktop-update.js';
import { useI18n, type MessageKey } from '../i18n/index.js';
import {
  Button,
  InlineError,
  LinkButton,
  Notice,
  Progress,
  SwitchField,
} from '../ui/primitives.js';

const ERROR_KEYS: Record<UpdateErrorCode, MessageKey> = {
  network: 'settings.update.error.network',
  invalid: 'settings.update.error.invalid',
  disk: 'settings.update.error.disk',
  unavailable: 'settings.update.error.unavailable',
  rollback: 'settings.update.error.rollback',
  notOffered: 'settings.update.error.notOffered',
};

const ACTIVITY_KEYS: Record<ServerActivityKind, MessageKey> = {
  export: 'settings.update.activity.export',
  agent: 'settings.update.activity.agent',
  dubbing: 'settings.update.activity.dubbing',
  voice: 'settings.update.activity.voice',
  transcription: 'settings.update.activity.transcription',
  models: 'settings.update.activity.models',
};

/** Settings → About → Updates. Every step waits for the user; nothing downloads on its own. */
export function UpdateSettings({ update }: { readonly update: DesktopUpdate }) {
  const { t, formatBytes } = useI18n();
  const { status, blockedBy } = update;
  const [confirmGoBack, setConfirmGoBack] = useState(false);
  const { previous } = status;
  const busy = ['checking', 'downloading', 'installing'].includes(status.phase);
  const version = status.version ?? '';
  const size = formatBytes(status.totalBytes);

  const summary = !status.supported
    ? t('settings.update.unsupported')
    : {
        idle: t('settings.update.idle'),
        checking: t('settings.update.checking'),
        current: t('settings.update.current'),
        available: t('settings.update.available', { version, size }),
        downloading: t('settings.update.downloading', { version }),
        ready: t('settings.update.ready', { version }),
        installing: t('settings.update.installing'),
      }[status.phase];

  const action = {
    idle: (
      <Button size="sm" variant="secondary" onClick={update.check}>
        {t('settings.update.check')}
      </Button>
    ),
    checking: (
      <Button size="sm" variant="secondary" disabled>
        {t('settings.update.check')}
      </Button>
    ),
    current: (
      <Button size="sm" variant="secondary" onClick={update.check}>
        {t('settings.update.check')}
      </Button>
    ),
    available: (
      <Button
        size="sm"
        variant="primary"
        data-agent-confirm={`Downloads Kator ${version} (${size})`}
        onClick={update.download}
      >
        {t('settings.update.download')}
      </Button>
    ),
    downloading: (
      <Button size="sm" variant="secondary" onClick={update.cancel}>
        {t('settings.update.cancel')}
      </Button>
    ),
    ready: (
      <Button
        size="sm"
        variant="primary"
        data-agent-confirm={`Closes Kator, installs ${version} and restarts`}
        onClick={update.install}
      >
        {t('settings.update.restart')}
      </Button>
    ),
    installing: null,
  }[status.phase];

  return (
    <div className="kator-settings__group">
      <h4 className="kator-settings__group-title">{t('settings.update.group')}</h4>
      <div className="kator-settings__row">
        <div className="kator-settings__row-copy">
          <span className="kator-settings__row-label">
            {t('settings.update.installed', { version: status.currentVersion })}
          </span>
          <span className="kator-muted" role="status">
            {summary}
          </span>
        </div>
        {status.supported && status.version ? (
          <LinkButton
            href={`https://github.com/davidsokha/kator/releases/tag/v${version}`}
            target="_blank"
            rel="noreferrer"
            size="sm"
            variant="ghost"
          >
            {t('settings.update.notes')}
          </LinkButton>
        ) : null}
        {status.supported ? action : null}
      </div>
      {status.phase === 'downloading' ? (
        <Progress
          ariaLabel={t('settings.update.progress')}
          label={t('settings.update.progressBytes', {
            received: formatBytes(status.receivedBytes),
            total: size,
          })}
          value={status.totalBytes > 0 ? (status.receivedBytes / status.totalBytes) * 100 : null}
        />
      ) : null}
      {status.error ? <InlineError>{t(ERROR_KEYS[status.error])}</InlineError> : null}
      {blockedBy.length > 0 ? (
        <Notice tone="warning">
          {t('settings.update.blocked', {
            work: blockedBy.map((kind) => t(ACTIVITY_KEYS[kind])).join(', '),
          })}
        </Notice>
      ) : null}
      {status.replacesVoiceRuntime ? <Notice>{t('settings.update.voiceRuntime')}</Notice> : null}
      {previous ? (
        <div className="kator-settings__row">
          <div className="kator-settings__row-copy">
            <span className="kator-settings__row-label">
              {t('settings.update.previous', { version: previous.version })}
            </span>
            <span className="kator-muted">
              {!previous.canReadData
                ? t('settings.update.previousBlocked')
                : confirmGoBack
                  ? t('settings.update.goBackConfirm', { version: previous.version })
                  : t('settings.update.previousHint')}
              {confirmGoBack && previous.replacesVoiceRuntime
                ? ` ${t('settings.update.goBackVoiceRuntime')}`
                : null}
            </span>
          </div>
          {!previous.canReadData ? null : confirmGoBack ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setConfirmGoBack(false)}>
                {t('settings.update.cancel')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                data-agent-confirm={`Closes Kator, goes back to ${previous.version} and restarts`}
                onClick={update.goBack}
              >
                {t('settings.update.goBackRestart')}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => setConfirmGoBack(true)}
            >
              {t('settings.update.goBack')}
            </Button>
          )}
        </div>
      ) : null}
      {status.supported ? (
        <>
          <div className="kator-settings__row">
            <SwitchField
              label={t('settings.update.atStartup')}
              checked={update.checkAtStartup}
              onChange={update.setCheckAtStartup}
            />
          </div>
          <div className="kator-settings__row">
            <div className="kator-settings__row-copy">
              <SwitchField
                label={t('settings.update.testChannel')}
                checked={status.testChannel}
                disabled={['downloading', 'ready', 'installing'].includes(status.phase)}
                onChange={update.setTestChannel}
              />
              <span className="kator-muted">{t('settings.update.testChannelHint')}</span>
            </div>
          </div>
          <p className="kator-settings__hint">{t('settings.update.privacy')}</p>
        </>
      ) : null}
    </div>
  );
}
