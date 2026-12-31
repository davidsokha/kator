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

/**
 * Settings → About → Updates. One status row says what is happening and holds the next step.
 * Nothing downloads unless the user asks or turned on automatic updates; installing always waits
 * for the user.
 */
export function UpdateSettings({ update }: { readonly update: DesktopUpdate }) {
  const { t, formatBytes } = useI18n();
  const { status, blockedBy } = update;
  const [confirmGoBack, setConfirmGoBack] = useState(false);
  const { previous } = status;
  const busy = ['checking', 'downloading', 'installing'].includes(status.phase);
  const version = status.version ?? '';
  const size = formatBytes(status.totalBytes);
  const quietHint = previous
    ? t('settings.update.updatedFrom', { version: previous.version })
    : update.autoUpdate
      ? t('settings.update.idleAuto')
      : t('settings.update.idleHint');

  const [title, detail] = !status.supported
    ? [t('settings.update.unsupported'), null]
    : {
        idle: [t('settings.update.idle'), quietHint],
        checking: [t('settings.update.checking'), null],
        current: [t('settings.update.current'), previous ? quietHint : null],
        available: [
          t('settings.update.available', { version }),
          t('settings.update.availableHint', { size }),
        ],
        downloading: [t('settings.update.downloading', { version }), null],
        ready: [t('settings.update.ready', { version }), t('settings.update.readyHint')],
        installing: [t('settings.update.installing'), null],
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
        onClick={() => void update.install()}
      >
        {t('settings.update.restart')}
      </Button>
    ),
    installing: null,
  }[status.phase];

  return (
    <div className="kator-settings__group">
      <h4 className="kator-settings__group-title">{t('settings.update.group')}</h4>
      <div className="kator-settings__card">
        <div className="kator-settings__row kator-update__status">
          <div className="kator-settings__row-copy kator-update__copy">
            <div className="kator-settings__row-copy" role="status">
              <span className="kator-settings__row-label">{title}</span>
              {detail ? <span className="kator-muted">{detail}</span> : null}
            </div>
            {status.phase === 'downloading' ? (
              <Progress
                ariaLabel={t('settings.update.progress')}
                label={t('settings.update.progressBytes', {
                  received: formatBytes(status.receivedBytes),
                  total: size,
                })}
                value={
                  status.totalBytes > 0 ? (status.receivedBytes / status.totalBytes) * 100 : null
                }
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
            {status.replacesVoiceRuntime ? (
              <Notice>{t('settings.update.voiceRuntime')}</Notice>
            ) : null}
          </div>
          {status.supported ? (
            <div className="kator-update__actions">
              <LinkButton
                href={`https://github.com/davidsokha/kator/releases/tag/v${status.version ?? status.currentVersion}`}
                target="_blank"
                rel="noreferrer"
                size="sm"
                variant="ghost"
              >
                {t('settings.update.notes')}
              </LinkButton>
              {action}
            </div>
          ) : null}
        </div>
        {status.supported ? (
          <>
            <div className="kator-settings__row">
              <SwitchField
                label={t('settings.update.auto')}
                description={t('settings.update.autoHint')}
                checked={update.autoUpdate}
                onChange={update.setAutoUpdate}
              />
            </div>
            <div className="kator-settings__row">
              <SwitchField
                label={t('settings.update.testChannel')}
                description={t('settings.update.testChannelHint')}
                checked={status.testChannel}
                disabled={['downloading', 'ready', 'installing'].includes(status.phase)}
                onChange={update.setTestChannel}
              />
            </div>
          </>
        ) : null}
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
              <div className="kator-update__actions">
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
              </div>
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
      </div>
    </div>
  );
}
