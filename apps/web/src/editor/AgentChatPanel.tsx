import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type {
  AgentEventRecord,
  AgentUsageMetrics,
  ProposalRecord,
  ProviderKind,
} from '@kator/contracts';
import type { SessionSnapshotResponse } from '../agent-client.js';
import { ArrowRightIcon, ArrowUpIcon, CheckIcon, ChevronDownIcon, StopIcon } from '../ui/icons.js';
import { Button, IconButton, Select, type SelectOption } from '../ui/primitives.js';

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
  /** The turn failed; `text` is the error, shown as one. */
  readonly failed?: boolean;
}

/**
 * The reply text for a finished turn. A failed turn always shows its error, never its last
 * progress note, so it cannot be mistaken for a turn that finished.
 */
export function turnReply(input: {
  readonly status: string;
  readonly errorMessage?: string | null | undefined;
  readonly completionText: string;
  readonly notes: readonly string[];
}): { readonly text: string; readonly failed: boolean } {
  if (input.status === 'failed') {
    return { text: input.errorMessage || 'Agent turn failed.', failed: true };
  }
  const fallback = input.status === 'cancelled' ? 'Session cancelled.' : 'Turn completed.';
  return {
    text: input.completionText || input.notes[input.notes.length - 1] || fallback,
    failed: false,
  };
}

export interface AgentChatPanelProps {
  /** Connection settings are toggled from the panel's tab bar, outside this component. */
  readonly settingsOpen: boolean;
  readonly onSettingsOpenChange: (open: boolean) => void;
  readonly providerOptions: readonly SelectOption<ProviderKind>[];
  readonly provider: ProviderKind | null;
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
  readonly onApproveProposal?: ((proposalId: string) => void) | undefined;
  readonly onReviewProposal: (proposalId: string) => void;
  readonly onRejectProposal: (proposalId: string) => void;
}

const SUGGESTIONS = ['Make the intro shorter', 'Cut a 15-second version'] as const;

const TOOL_LABELS: Record<string, string> = {
  get_project_summary: 'Read the project',
  find_shots: 'Looked through the shots',
  get_contact_sheet: 'Looked at a contact sheet',
  propose_revision: 'Proposed an edit',
  assemble_rough_cut: 'Assembled a rough cut',
};

/** What the provider receives once the user allows it; shown before the first message. */
const CONSENT_TEXT: Record<ProviderKind, string> = {
  mock: 'The mock agent runs on this computer and sends nothing out.',
  codex:
    'Your messages, the project details the agent reads and any contact sheets it requests (small still frames sampled from your footage) go to Codex CLI, using your own OpenAI account.',
  claude:
    'Your messages, the project details the agent reads and any contact sheets it requests (small still frames sampled from your footage) go to Claude Code CLI, using your own Anthropic account.',
};

const COMPOSER_MAX_HEIGHT_PX = 160;

function describeToolName(toolName: string): string {
  return TOOL_LABELS[toolName] ?? toolName;
}

/** "41s", "3m 06s"; null when the duration is unknown, so nothing is shown instead of 0. */
export function formatWorkedDuration(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${String(totalSeconds)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  return `${String(minutes)}m ${String(totalSeconds % 60).padStart(2, '0')}s`;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

export function formatWorkedSummary(durationMs: number | undefined, steps: number): string {
  const duration = formatWorkedDuration(durationMs);
  const parts = [duration ? `Worked ${duration}` : 'Worked'];
  if (steps > 0) parts.push(plural(steps, 'step'));
  return parts.join(' · ');
}

function formatUsage(usage: AgentUsageMetrics): string {
  if (!usage.available) return 'Token usage unavailable';
  const fmt = (n: number | null | undefined) => (typeof n === 'number' ? String(n) : 'unavailable');
  return `Tokens: ${fmt(usage.inputTokens)} in, ${fmt(usage.outputTokens)} out`;
}

const PROPOSAL_STATUS_TEXT: Record<ProposalRecord['status'], string> = {
  draft: 'Being prepared',
  invalid: 'Not valid',
  reviewable: 'Ready to review',
  applied: 'Accepted',
  rejected: 'Rejected',
  stale: 'Out of date',
};

function describeLengthChange(deltaSeconds: number): string {
  if (!Number.isFinite(deltaSeconds) || deltaSeconds === 0) return 'length unchanged';
  const sign = deltaSeconds > 0 ? '+' : '−';
  return `length ${sign}${Math.abs(deltaSeconds).toFixed(1)}s`;
}

const DIAGNOSTIC_TEXT: Partial<Record<string, string>> = {
  SOURCE_RANGE_OUT_OF_BOUNDS: "it goes past the end of a clip's source media",
  LOCKED_PROPERTY: 'a lock protects a clip it changes',
  STALE_REVISION: 'the project changed first',
  MISSING_ASSET: 'a clip or media file it refers to is missing',
};

/** Why an invalid proposal cannot be applied, from its first diagnostic. */
function invalidReason(proposal: ProposalRecord): string {
  const first = proposal.diff.diagnostics[0];
  if (!first) return "This edit can't be applied.";
  const reason = DIAGNOSTIC_TEXT[first.code] ?? first.message;
  return `This edit can't be applied: ${reason}.`;
}

/** Why a proposal cannot be accepted right now, in plain words; null when it can. */
function blockedReason(
  proposal: ProposalRecord,
  activeRevision: string,
  hasUnreconciled: boolean,
): string | null {
  if (proposal.status !== 'reviewable') return null;
  if (hasUnreconciled) return 'Editing is paused until the interrupted operation is resolved.';
  if (proposal.baseRevision !== activeRevision) {
    return 'The project changed after this was proposed, so it can no longer be accepted as is.';
  }
  return null;
}

function ProposalCard({
  proposal,
  activeRevision,
  hasUnreconciled,
  onReview,
  onReject,
}: {
  readonly proposal: ProposalRecord;
  readonly activeRevision: string;
  readonly hasUnreconciled: boolean;
  readonly onReview: () => void;
  readonly onReject: () => void;
}) {
  const clipCount = proposal.diff.affectedClipIds.length;
  const repairs = proposal.diff.diagnostics.filter(
    (d) => d.code === 'REPAIR_APPLIED' || d.severity === 'info',
  ).length;
  const warnings = proposal.diff.diagnostics.length - repairs;
  const blocked = blockedReason(proposal, activeRevision, hasUnreconciled);
  const status = proposal.status === 'reviewable' && blocked ? 'stale' : proposal.status;

  return (
    <section className="kator-chat-proposal" aria-label="Proposed edit">
      <div className="kator-chat-proposal__head">
        <strong>Proposed edit</strong>
        <span className={`kator-chat-proposal__status kator-chat-proposal__status--${status}`}>
          {status === 'applied' ? <CheckIcon size={12} /> : null}
          {PROPOSAL_STATUS_TEXT[status]}
        </span>
      </div>
      {proposal.status === 'invalid' ? (
        <p className="kator-chat-proposal__note">{invalidReason(proposal)}</p>
      ) : (
        <p className="kator-chat-proposal__summary">
          Changes {plural(clipCount, 'clip')} · {describeLengthChange(proposal.diff.deltaSeconds)}
          {warnings > 0 ? ` · ${plural(warnings, 'warning')}` : ''}
          {repairs > 0 ? ` · ${plural(repairs, 'repair')}` : ''}
        </p>
      )}
      {blocked ? <p className="kator-chat-proposal__note">{blocked}</p> : null}
      {proposal.status === 'reviewable' ? (
        <div className="kator-chat-proposal__actions">
          <Button size="sm" variant="primary" onClick={onReview}>
            Review changes
          </Button>
          <Button size="sm" variant="secondary" onClick={onReject}>
            Reject
          </Button>
        </div>
      ) : null}
      <p className="kator-chat-proposal__meta">Based on {proposal.baseRevision}</p>
    </section>
  );
}

function WorkTrace({
  steps,
  tools,
  summary,
  usage,
}: {
  readonly steps: readonly string[];
  readonly tools: readonly ChatToolCallSummary[];
  readonly summary: string;
  readonly usage: string | null;
}) {
  return (
    <details className="kator-chat-trace">
      <summary className="kator-chat-trace__summary">
        <span>{summary}</span>
        <ChevronDownIcon size={12} className="kator-chat-trace__chevron" />
      </summary>
      <div className="kator-chat-trace__body">
        {tools.length > 0 ? (
          <ul className="kator-chat-trace__list" aria-label="Steps">
            {tools.map((tool) => (
              <li key={tool.seq} title={tool.name}>
                <CheckIcon size={12} className="kator-chat-trace__done" />
                {describeToolName(tool.name)}
              </li>
            ))}
          </ul>
        ) : null}
        {steps.length > 0 ? (
          <ul className="kator-chat-trace__notes" aria-label="Agent notes">
            {steps.map((step, idx) => (
              <li key={idx}>{step}</li>
            ))}
          </ul>
        ) : null}
        {usage ? <p className="kator-chat-trace__usage">{usage}</p> : null}
      </div>
    </details>
  );
}

export function AgentChatPanel({
  settingsOpen,
  onSettingsOpenChange,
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
  onReviewProposal,
  onRejectProposal,
}: AgentChatPanelProps) {
  const [elapsedMs, setElapsedMs] = useState(0);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isRunning =
    sessionSnap?.session.status === 'running' ||
    sessionSnap?.session.status === 'awaiting_permission';
  const awaitingPermission = sessionSnap?.session.status === 'awaiting_permission';

  useEffect(() => {
    if (connected) onSettingsOpenChange(false);
  }, [connected, onSettingsOpenChange]);

  useEffect(() => {
    if (!isRunning || turnStartedAtMs === null) {
      setElapsedMs(0);
      return undefined;
    }
    setElapsedMs(Math.max(0, Date.now() - turnStartedAtMs));
    const timer = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - turnStartedAtMs));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRunning, turnStartedAtMs]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, liveEvents.length, isRunning]);

  // The composer grows with its text up to a limit, then scrolls.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${String(Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT_PX))}px`;
  }, [prompt]);

  const connectionReady =
    connected && Boolean(token.trim()) && Boolean(serverUrl.trim()) && Boolean(projectId.trim());
  const canSend =
    connectionReady &&
    provider !== null &&
    Boolean(model.trim()) &&
    consentGranted &&
    Boolean(prompt.trim()) &&
    !isRunning;

  const proposalById = new Map(proposals.map((p) => [p.proposalId, p]));
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;
  const usageText = sessionSnap ? formatUsage(sessionSnap.session.usage) : null;

  const liveNotes = liveEvents
    .filter((evt) => evt.type === 'assistant.delta' && typeof evt.payload['text'] === 'string')
    .map((evt) => String(evt.payload['text']));
  const liveTools = liveEvents
    .filter((evt) => evt.type === 'tool.called' && typeof evt.payload['toolName'] === 'string')
    .map((evt) => ({ seq: evt.seq, name: String(evt.payload['toolName']) }));
  const latestActivity =
    liveTools.length > 0
      ? describeToolName(liveTools[liveTools.length - 1]!.name)
      : liveNotes[liveNotes.length - 1];

  function send() {
    if (canSend) onSendMessage();
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  }

  function applySuggestion(text: string) {
    onPromptChange(text);
    textareaRef.current?.focus();
  }

  return (
    <div className="kator-chat-panel">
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
            <span>Capability token</span>
            <input
              className="kator-input"
              type="password"
              value={token}
              onChange={(e) => onTokenChange(e.target.value)}
            />
          </label>
          <label className="kator-field">
            <span>Model</span>
            <input
              className="kator-input"
              value={model}
              onChange={(e) => onModelChange(e.target.value)}
            />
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

      <div className="kator-chat-thread" role="log" aria-label="Agent chat">
        {messages.length === 0 && !isRunning ? (
          <div className="kator-chat-empty">
            {connectionReady ? (
              <>
                <h2 className="kator-chat-empty__title">
                  {provider ? 'Edit with the agent' : 'No agent providers available'}
                </h2>
                {provider ? (
                  <>
                    <p>
                      Describe the cut or pacing you want. The agent proposes it, and you accept or
                      reject.
                    </p>
                    <div className="kator-chat-suggestions">
                      {SUGGESTIONS.map((text) => (
                        <button
                          key={text}
                          type="button"
                          className="kator-chat-suggestion"
                          onClick={() => applySuggestion(text)}
                        >
                          <span>{text}</span>
                          <ArrowRightIcon size={12} className="kator-chat-suggestion__arrow" />
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <p>You can keep editing manually.</p>
                )}
              </>
            ) : (
              <>
                <p>Not connected to a project.</p>
                {!settingsOpen ? (
                  <Button size="sm" variant="secondary" onClick={() => onSettingsOpenChange(true)}>
                    Connection settings
                  </Button>
                ) : null}
              </>
            )}
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="kator-chat-bubble">
                  {msg.text}
                </div>
              );
            }
            const proposal = msg.proposalId ? proposalById.get(msg.proposalId) : undefined;
            const tools = msg.toolCalls ?? [];
            const notes = msg.thinkingSteps ?? [];
            const stepCount = tools.length > 0 ? tools.length : notes.length;
            const isLast = msg.id === lastAssistantId;
            const showTrace = stepCount > 0 || (isLast && usageText !== null);
            return (
              <div key={msg.id} className="kator-chat-reply">
                {showTrace ? (
                  <WorkTrace
                    steps={notes}
                    tools={tools}
                    summary={formatWorkedSummary(msg.durationMs, stepCount)}
                    usage={isLast ? usageText : null}
                  />
                ) : null}
                {msg.failed ? (
                  <p className="kator-chat-reply__text kator-chat-error">{msg.text}</p>
                ) : (
                  <div className="kator-chat-reply__text">{msg.text}</div>
                )}
                {proposal ? (
                  <ProposalCard
                    proposal={proposal}
                    activeRevision={activeRevision}
                    hasUnreconciled={hasUnreconciled}
                    onReview={() => onReviewProposal(proposal.proposalId)}
                    onReject={() => onRejectProposal(proposal.proposalId)}
                  />
                ) : null}
              </div>
            );
          })
        )}

        {isRunning ? (
          <div className="kator-chat-reply kator-chat-live" role="status">
            <div className="kator-chat-live__line">
              <span className="kator-chat-live__dot" aria-hidden="true" />
              <span>
                {awaitingPermission ? 'Waiting for permission' : 'Working'}
                {formatWorkedDuration(elapsedMs) ? ` ${formatWorkedDuration(elapsedMs)!}` : ''}
                {liveTools.length > 0 ? ` · ${plural(liveTools.length, 'step')}` : ''}
              </span>
            </div>
            {latestActivity ? <p className="kator-chat-live__activity">{latestActivity}</p> : null}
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
        <div className="kator-chat-input">
          {connectionReady && provider && !consentGranted ? (
            <div className="kator-chat-input__consent" role="group" aria-label="Agent permission">
              <p>{CONSENT_TEXT[provider]}</p>
              <Button size="sm" variant="ghost" onClick={() => onConsentChange(true)}>
                Allow
              </Button>
            </div>
          ) : null}
          <textarea
            ref={textareaRef}
            className="kator-chat-textarea"
            rows={1}
            aria-label="Message the agent"
            placeholder={
              !connectionReady
                ? 'Connect to a project first'
                : provider
                  ? 'Describe what to change…'
                  : 'No agent providers available'
            }
            disabled={!connectionReady || !provider}
            value={prompt}
            onChange={(e) => onPromptChange(e.target.value)}
            onKeyDown={handleComposerKeyDown}
          />
          <div className="kator-chat-input__footer">
            {provider ? (
              <Select
                ariaLabel="Agent provider"
                size="sm"
                placement="top"
                className="kator-chat-provider"
                value={provider}
                options={providerOptions}
                disabled={isRunning}
                onChange={onProviderChange}
              />
            ) : null}
            <span className="kator-chat-input__model" title="Model (change in connection settings)">
              {provider ? model || 'Set a model in connection settings' : ''}
            </span>
            {isRunning ? (
              <IconButton
                aria-label="Stop the agent"
                title="Stop"
                variant="secondary"
                className="kator-chat-send"
                onClick={onCancelSession}
              >
                <StopIcon size={16} />
              </IconButton>
            ) : (
              <IconButton
                aria-label="Send"
                title="Send (Enter)"
                variant="primary"
                className="kator-chat-send"
                disabled={!canSend}
                onClick={send}
              >
                <ArrowUpIcon size={16} />
              </IconButton>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
