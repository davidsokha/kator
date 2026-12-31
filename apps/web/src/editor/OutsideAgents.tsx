import { useCallback, useEffect, useRef, useState } from 'react';
import type { OutsideAgent, OutsideAgentsResponse } from '@kator/contracts';
import { useI18n } from '../i18n/index.js';
import { Button, InlineError } from '../ui/primitives.js';
import { CopyButton } from './ProviderList.js';

export interface OutsideAgentsApi {
  readonly list: () => Promise<OutsideAgentsResponse>;
  readonly disconnect: (agentId: string) => Promise<OutsideAgentsResponse>;
}

export interface OutsideAgentsState {
  readonly data: OutsideAgentsResponse | null;
  readonly disconnect: (agentId: string) => Promise<void>;
}

const POLL_MS = 3000;

/**
 * Agents connected through `kator mcp`. `onChange` runs when one staged an edit or changed the
 * project, and returns false to be asked again at the next check.
 */
export function useOutsideAgents(
  api: OutsideAgentsApi | undefined,
  projectId: string | null,
  onChange: () => boolean,
): OutsideAgentsState {
  const [data, setData] = useState<OutsideAgentsResponse | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;

  useEffect(() => {
    setData(null);
    if (!api) return undefined;
    let active = true;
    let busy = false;
    let seen = 0;
    const check = () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      api
        .list()
        .then(
          (next) => {
            if (!active) return;
            // Most checks find nothing new, and then the editor must not redraw.
            setData((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
            if (next.changes < seen) seen = 0;
            if (next.changes > seen && changed.current()) seen = next.changes;
          },
          // The editor already shows when its server does not answer.
          () => {},
        )
        .finally(() => {
          busy = false;
        });
    };
    check();
    const timer = window.setInterval(check, POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api, projectId]);

  const disconnect = useCallback(
    async (agentId: string) => {
      if (api) setData(await api.disconnect(agentId));
    },
    [api],
  );
  return { data, disconnect };
}

function DisconnectButton({
  agent,
  onDisconnect,
  onError,
}: {
  readonly agent: OutsideAgent;
  readonly onDisconnect: OutsideAgentsState['disconnect'];
  readonly onError: (message: string | null) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={busy}
      aria-label={t('settings.connect.disconnectAria', { name: agent.name })}
      data-agent-confirm={`Disconnects ${agent.name} from this project`}
      onClick={() => {
        setBusy(true);
        onError(null);
        onDisconnect(agent.agentId)
          .catch(() => onError(t('settings.connect.disconnectFailed')))
          .finally(() => setBusy(false));
      }}
    >
      {t('settings.connect.disconnect')}
    </Button>
  );
}

/** Names the connected agents above the chat. Shows nothing while there are none. */
export function ConnectedAgents({ state }: { readonly state: OutsideAgentsState }) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const agents = state.data?.agents ?? [];
  if (agents.length === 0) return null;
  return (
    <section className="kator-connected-agents" aria-label={t('settings.connect.connected')}>
      {agents.map((agent) => (
        <div key={agent.agentId} className="kator-connected-agents__row">
          <span className="kator-connected-agents__name" title={agent.name}>
            {t('settings.connect.isConnected', { name: agent.name })}
          </span>
          <DisconnectButton agent={agent} onDisconnect={state.disconnect} onError={setError} />
        </div>
      ))}
      {error ? <InlineError>{error}</InlineError> : null}
    </section>
  );
}

/** Settings → Connect an agent. */
export function ConnectAgentSettings({ state }: { readonly state: OutsideAgentsState }) {
  const { t, locale } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const agents = state.data?.agents ?? [];
  return (
    <section className="kator-settings__section" aria-labelledby="kator-settings-connect">
      <div className="kator-settings__group">
        <h3 id="kator-settings-connect" className="kator-settings__section-title">
          {t('settings.section.connect')}
        </h3>
        <p className="kator-settings__hint">{t('settings.connect.intro')}</p>
      </div>
      {state.data ? (
        <div className="kator-settings__card">
          <div className="kator-settings__row">
            <code className="kator-provider-panel__code">{state.data.command}</code>
            <CopyButton
              text={state.data.command}
              label={t('settings.connect.copy')}
              variant="secondary"
            />
          </div>
        </div>
      ) : (
        <p className="kator-settings__hint">{t('settings.server.notAnswering')}</p>
      )}
      <div className="kator-settings__group">
        <h4 className="kator-settings__group-title">{t('settings.connect.readsTitle')}</h4>
        <p className="kator-settings__hint">{t('settings.connect.reads')}</p>
        <p className="kator-settings__hint">{t('settings.connect.edits')}</p>
      </div>
      <div className="kator-settings__group">
        <h4 className="kator-settings__group-title">{t('settings.connect.connected')}</h4>
        {agents.length === 0 ? (
          <p className="kator-settings__hint">{t('settings.connect.none')}</p>
        ) : (
          <>
            <div className="kator-settings__card">
              {agents.map((agent) => (
                <div key={agent.agentId} className="kator-settings__row">
                  <div className="kator-settings__row-copy">
                    <span className="kator-settings__row-label">{agent.name}</span>
                    <span className="kator-muted">
                      {t('settings.connect.since', {
                        time: new Date(agent.connectedAt).toLocaleTimeString(
                          locale === 'en' ? undefined : locale,
                          { hour: 'numeric', minute: '2-digit' },
                        ),
                      })}
                    </span>
                  </div>
                  <DisconnectButton
                    agent={agent}
                    onDisconnect={state.disconnect}
                    onError={setError}
                  />
                </div>
              ))}
            </div>
            <p className="kator-settings__hint">{t('settings.connect.disconnectHint')}</p>
          </>
        )}
        {error ? <InlineError>{error}</InlineError> : null}
      </div>
    </section>
  );
}
