import { memo, type ReactNode } from 'react';
import { EmptyState, PanelHeader, StatusBadge } from '../ui/primitives.js';

export interface AgentPanelProps {
  /** Actions for the conversation, such as New chat and connection settings. */
  readonly actions?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
}

/** The agent's own panel, full height in the left column, beside the inspector and review. */
export const AgentPanel = memo(function AgentPanel({ actions, children }: AgentPanelProps) {
  return (
    <aside className="kator-side-panel kator-agent-panel" aria-label="Agent panel">
      <PanelHeader title="Agent" actions={actions} />
      <div className="kator-agent-panel__body">
        {children ?? (
          <div className="kator-panel-body">
            <StatusBadge tone="neutral" label="Disconnected — awaiting server session" />
            <dl className="kator-kv-list">
              <dt>Provider</dt>
              <dd>Unavailable</dd>
              <dt>Usage</dt>
              <dd>Unavailable</dd>
            </dl>
            <EmptyState
              title="No active agent session"
              description="Connect to the local Kator server to start a provider-backed editing session."
            />
          </div>
        )}
      </div>
    </aside>
  );
});
