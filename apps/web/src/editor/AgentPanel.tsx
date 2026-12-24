import { memo, type ReactNode } from 'react';
import { useI18n } from '../i18n/index.js';
import { EmptyState, PanelHeader, StatusBadge } from '../ui/primitives.js';

export interface AgentPanelProps {
  /** Actions for the conversation, such as starting a new chat. */
  readonly title?: string | undefined;
  readonly actions?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
}

/** The agent's own panel, full height in the left column, beside the inspector and review. */
export const AgentPanel = memo(function AgentPanel({ title, actions, children }: AgentPanelProps) {
  const { t } = useI18n();
  return (
    <aside className="kator-side-panel kator-agent-panel" aria-label={t('agentPanel.aria')}>
      <PanelHeader title={title || t('agentPanel.title')} actions={actions} />
      <div className="kator-agent-panel__body">
        {children ?? (
          <div className="kator-panel-body">
            <StatusBadge tone="neutral" label={t('agentPanel.disconnectedBadge')} />
            <dl className="kator-kv-list">
              <dt>{t('agentPanel.provider')}</dt>
              <dd>{t('agentPanel.unavailable')}</dd>
              <dt>{t('agentPanel.usage')}</dt>
              <dd>{t('agentPanel.unavailable')}</dd>
            </dl>
            <EmptyState
              title={t('agentPanel.emptyTitle')}
              description={t('agentPanel.emptyDesc')}
            />
          </div>
        )}
      </div>
    </aside>
  );
});
