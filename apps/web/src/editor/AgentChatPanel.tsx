import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentEventRecord, ProposalRecord, ProviderKind } from '@kator/contracts';
import {
  canApproveProposal,
  formatSessionUsageLabel,
  type SessionSnapshotResponse,
} from '../agent-client.js';
import { CheckIcon, ChevronDownIcon, SlidersIcon, TerminalIcon } from '../ui/icons.js';
import { Button, Select, StatusBadge, ToggleButton, type SelectOption } from '../ui/primitives.js';

export interface ChatToolCallSummary {
  readonly name: string;
  readonly seq: number;
  readonly timestamp: string;
}

export interface ChatTurnMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly thinkingSteps?: readonly string[];
  readonly toolCalls?: readonly ChatToolCallSummary[];
  readonly durationMs?: number | undefined;
  readonly proposalId?: string;
  readonly timestamp: string;
}

export interface AgentChatPanelProps {
  readonly providerOptions: readonly SelectOption<ProviderKind>[];
  readonly provider: ProviderKind;
  readonly model: string;
  readonly prompt: string;
  readonly consentGranted: boolean;
  readonly serverUrl: string;
  readonly projectId: string;
  readonly token: string;
  readonly connected: boolean;
  readonly activeRevision: string;
  readonly hasUnreconciled: boolean;
  readonly sessionSnap: SessionSnapshotResponse | null;
  readonly proposals: readonly ProposalRecord[];
  readonly messages: readonly ChatTurnMessage[];
  readonly liveEvents: readonly AgentEventRecord[];
  readonly turnStartedAtMs: number | null;
  readonly rpcError: string | null;
  readonly onProviderChange: (provider: ProviderKind) => void;
  readonly onModelChange: (model: string) => void;
  readonly onPromptChange: (prompt: string) => void;
  readonly onConsentChange: (granted: boolean) => void;
  readonly onServerUrlChange: (url: string) => void;
  readonly onProjectIdChange: (id: string) => void;
  readonly onTokenChange: (token: string) => void;
  readonly onRefreshProject: () => void;
  readonly onSendMessage: (overridePrompt?: string) => void;
  readonly onCancelSession: () => void;
  readonly onNewChat: () => void;
  readonly onApproveProposal: (proposalId: string) => void;
  readonly onRejectProposal: (proposalId: string) => void;
}

const QUICK_PROMPTS = ['Cut a 3s Facebook reel', 'Trim intro to 5s', 'Trim intro to 6s'] as const;

const TOOL_LABELS: Record<string, string> = {
  get_project_summary: 'Read project summary',
  find_shots: 'Scan timeline shots',
  propose_revision: 'Stage revision proposal',
};

function describeToolName(toolName: string): string {
  return TOOL_LABELS[toolName] ?? toolName;
}

function formatDurationSeconds(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '0.0s';
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

export function AgentChatPanel({
  providerOptions,
  provider,
  model,
  prompt,
  consentGranted,
  serverUrl,
  projectId,
  token,
  connected,
  activeRevision,
  hasUnreconciled,
  sessionSnap,
  proposals,
  messages,
  liveEvents,
  turnStartedAtMs,
  rpcError,
  onProviderChange,
  onModelChange,
  onPromptChange,
  onConsentChange,
  onServerUrlChange,
  onProjectIdChange,
  onTokenChange,
  onRefreshProject,
  onSendMessage,
  onCancelSession,
  onNewChat,
  onApproveProposal,
  onRejectProposal,
}: AgentChatPanelProps) {
  const [settingsOpen, setSettingsOpen] = useState(!connected);
  const [elapsedMs, setElapsedMs] = useState(0);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const isRunning =
    sessionSnap?.session.status === 'running' ||
    sessionSnap?.session.status === 'awaiting_permission';

  useEffect(() => {
    if (connected) {
      setSettingsOpen(false);
    }
  }, [connected]);

  useEffect(() => {
    if (!isRunning || turnStartedAtMs === null) {
      setElapsedMs(0);
      return undefined;
    }
    setElapsedMs(Math.max(0, Date.now() - turnStartedAtMs));
    const timer = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - turnStartedAtMs));
    }, 100);
    return () => window.clearInterval(timer);
  }, [isRunning, turnStartedAtMs]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, liveEvents.length, isRunning]);

  const canSend =
    connected &&
    Boolean(token.trim()) &&
    Boolean(serverUrl.trim()) &&
    Boolean(projectId.trim()) &&
    consentGranted &&
    Boolean(prompt.trim()) &&
    !isRunning;

  const providerLabel = providerOptions.find((opt) => opt.value === provider)?.label ?? provider;
  const proposalById = new Map(proposals.map((p) => [p.proposalId, p]));

  const liveThinkingSteps = liveEvents
    .filter((evt) => evt.type === 'assistant.delta' && typeof evt.payload['text'] === 'string')
    .map((evt) => String(evt.payload['text']));
  const liveToolCalls = liveEvents
    .filter((evt) => evt.type === 'tool.called' && typeof evt.payload['toolName'] === 'string')
    .map((evt) => ({
      seq: evt.seq,
      name: String(evt.payload['toolName']),
    }));

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (canSend) {
        onSendMessage();
      }
    }
  }

  return (
    <div className="kator-chat-panel">
      <div className="kator-chat-header">
        <div className="kator-chat-header__meta">
          <StatusBadge
            tone={connected ? 'success' : 'neutral'}
            icon={connected ? <CheckIcon size={12} /> : undefined}
            label={connected ? activeRevision : 'Disconnected'}
          />
          <span className="kator-muted kator-chat-header__model">
            {providerLabel} · {model}
          </span>
        </div>

        <div className="kator-chat-header__actions">
          {messages.length > 0 || sessionSnap ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={isRunning}
              onClick={onNewChat}
              title="Start a fresh agent chat thread"
            >
              New chat
            </Button>
          ) : null}
          <ToggleButton
            variant="ghost"
            pressed={settingsOpen}
            aria-label="Toggle agent connection settings"
            title="Connection and provider settings"
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            <SlidersIcon size={16} />
          </ToggleButton>
        </div>
      </div>

      {settingsOpen ? (
        <div className="kator-chat-settings">
          <label className="kator-field">
            <span>Server URL</span>
            <input
              className="kator-input"
              value={serverUrl}
              onChange={(e) => onServerUrlChange(e.target.value)}
            />
          </label>
          <label className="kator-field">
            <span>Project ID</span>
            <input
              className="kator-input"
              value={projectId}
              placeholder="proj-..."
              onChange={(e) => onProjectIdChange(e.target.value)}
            />
          </label>
          <label className="kator-field">
            <span>Capability Token</span>
            <input
              className="kator-input"
              type="password"
              value={token}
              onChange={(e) => onTokenChange(e.target.value)}
            />
          </label>
          <div className="kator-field">
            <span>Provider</span>
            <Select
              ariaLabel="Provider"
              size="md"
              placement="bottom"
              value={provider}
              options={providerOptions}
              onChange={onProviderChange}
            />
          </div>
          <label className="kator-field">
            <span>Model</span>
            <input
              className="kator-input"
              value={model}
              onChange={(e) => onModelChange(e.target.value)}
            />
          </label>
          <label className="kator-row kator-chat-consent">
            <input
              type="checkbox"
              checked={consentGranted}
              onChange={(e) => onConsentChange(e.target.checked)}
            />
            <span className="kator-muted">Explicit provider consent granted</span>
          </label>
          <Button
            size="sm"
            variant="secondary"
            disabled={!token.trim() || !serverUrl.trim() || !projectId.trim()}
            onClick={onRefreshProject}
          >
            Connect &amp; Refresh
          </Button>
        </div>
      ) : null}

      <div className="kator-chat-thread" aria-label="Agent chat history">
        {messages.length === 0 && !isRunning ? (
          <div className="kator-chat-welcome">
            <div className="kator-chat-welcome__head">
              <TerminalIcon size={16} />
              <strong>Mock Agent Session</strong>
            </div>
            <p className="kator-muted">
              Ask the agent to inspect timeline clips or stage a revision-checked edit proposal.
            </p>
            <div className="kator-chat-chips">
              {QUICK_PROMPTS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  className="kator-chat-chip"
                  onClick={() => onPromptChange(chip)}
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const linkedProposal = msg.proposalId ? proposalById.get(msg.proposalId) : undefined;
            const gate = linkedProposal
              ? canApproveProposal(linkedProposal, activeRevision, hasUnreconciled)
              : null;
            const stepCount = msg.thinkingSteps?.length ?? 0;
            const toolCount = msg.toolCalls?.length ?? 0;
            const hasTrace = stepCount > 0 || toolCount > 0;

            return (
              <div key={msg.id} className={`kator-chat-msg kator-chat-msg--${msg.role}`}>
                <div className="kator-chat-msg__meta">
                  <span>{msg.role === 'user' ? 'You' : providerLabel}</span>
                </div>

                {msg.role === 'assistant' && hasTrace ? (
                  <details className="kator-chat-accordion">
                    <summary className="kator-chat-accordion__summary">
                      <span className="kator-chat-accordion__title">
                        <span>
                          Thought for {formatDurationSeconds(msg.durationMs)}
                          {toolCount > 0
                            ? ` · ${String(toolCount)} tool call${toolCount === 1 ? '' : 's'}`
                            : ''}
                        </span>
                      </span>
                      <ChevronDownIcon size={12} className="kator-chat-accordion__chevron" />
                    </summary>
                    <div className="kator-chat-accordion__body">
                      {stepCount > 0 ? (
                        <ul className="kator-chat-steps">
                          {msg.thinkingSteps!.map((step, idx) => (
                            <li key={`${msg.id}-step-${String(idx)}`}>{step}</li>
                          ))}
                        </ul>
                      ) : null}
                      {toolCount > 0 ? (
                        <div className="kator-chat-tool-list" aria-label="Tools executed">
                          {msg.toolCalls!.map((tool) => (
                            <div
                              key={`${msg.id}-tool-${String(tool.seq)}`}
                              className="kator-chat-tool-row"
                            >
                              <span className="kator-chat-tool-row__icon" aria-hidden="true">
                                <CheckIcon size={12} />
                              </span>
                              <span className="kator-chat-tool-row__label">
                                {describeToolName(tool.name)}
                              </span>
                              <span className="kator-mono kator-chat-tool-row__name">
                                {tool.name}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </details>
                ) : null}

                <div className="kator-chat-msg__body">{msg.text}</div>

                {linkedProposal ? (
                  <div className="kator-chat-proposal" aria-label="Inline staged proposal">
                    <div className="kator-chat-proposal__top">
                      <span className="kator-mono">{linkedProposal.proposalId}</span>
                      <StatusBadge
                        tone={
                          linkedProposal.status === 'applied'
                            ? 'success'
                            : linkedProposal.status === 'reviewable'
                              ? 'info'
                              : 'neutral'
                        }
                        label={linkedProposal.status}
                      />
                    </div>
                    <div className="kator-muted">
                      Base {linkedProposal.baseRevision} · Delta{' '}
                      {String(linkedProposal.diff.deltaSeconds)}s
                    </div>
                    {gate &&
                    !gate.allowed &&
                    gate.reason &&
                    linkedProposal.status === 'reviewable' ? (
                      <div className="kator-muted">{gate.reason}</div>
                    ) : null}
                    {linkedProposal.status === 'reviewable' ? (
                      <div className="kator-row">
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={!gate?.allowed}
                          onClick={() => onApproveProposal(linkedProposal.proposalId)}
                        >
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onRejectProposal(linkedProposal.proposalId)}
                        >
                          Reject
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })
        )}

        {isRunning ? (
          <div className="kator-chat-live-card" role="status" aria-live="polite">
            <div className="kator-thinking-header">
              <div className="kator-thinking-header__left">
                <span className="kator-thinking-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <strong>Thinking</strong>
              </div>
              <span className="kator-mono kator-muted">{formatDurationSeconds(elapsedMs)}</span>
            </div>

            {liveThinkingSteps.length > 0 ? (
              <ul className="kator-chat-steps">
                {liveThinkingSteps.map((step, idx) => (
                  <li key={`live-step-${String(idx)}`}>{step}</li>
                ))}
              </ul>
            ) : null}

            {liveToolCalls.length > 0 ? (
              <div className="kator-chat-tool-list" aria-label="Live tool calls">
                {liveToolCalls.map((tool, index) => {
                  const isLatest = index === liveToolCalls.length - 1;
                  return (
                    <div key={`live-tool-${String(tool.seq)}`} className="kator-chat-tool-row">
                      <span
                        className={`kator-chat-tool-row__icon ${isLatest ? 'kator-chat-tool-row__icon--active' : ''}`.trim()}
                        aria-hidden="true"
                      >
                        {isLatest ? <span className="kator-tool-pulse" /> : <CheckIcon size={12} />}
                      </span>
                      <span className="kator-chat-tool-row__label">
                        {describeToolName(tool.name)}
                      </span>
                      <span className="kator-mono kator-chat-tool-row__name">{tool.name}</span>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {rpcError ? (
          <p role="alert" className="kator-chat-error">
            {rpcError}
          </p>
        ) : null}

        <div ref={threadEndRef} />
      </div>

      <div className="kator-chat-composer">
        <textarea
          className="kator-chat-textarea"
          rows={2}
          aria-label="Prompt"
          placeholder={
            connected
              ? 'Ask Kator to inspect or propose an edit...'
              : 'Connect to the local server first...'
          }
          value={prompt}
          onChange={(e) => onPromptChange(e.target.value)}
          onKeyDown={handleComposerKeyDown}
        />

        {!consentGranted && !settingsOpen ? (
          <label className="kator-row kator-chat-consent">
            <input
              type="checkbox"
              checked={consentGranted}
              onChange={(e) => onConsentChange(e.target.checked)}
            />
            <span className="kator-muted">Explicit provider consent granted</span>
          </label>
        ) : null}

        <div className="kator-chat-composer__footer">
          <span className="kator-muted kator-mono">
            {sessionSnap
              ? formatSessionUsageLabel(sessionSnap.session.usage)
              : connected
                ? 'Ready'
                : 'Disconnected'}
          </span>

          <div className="kator-row">
            {isRunning ? (
              <Button size="sm" variant="secondary" onClick={onCancelSession}>
                Cancel
              </Button>
            ) : null}
            <Button size="sm" variant="primary" disabled={!canSend} onClick={() => onSendMessage()}>
              {messages.length === 0 ? 'Start Session' : 'Send'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
