import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import type {
  AgentEventRecord,
  AgentUsageMetrics,
  ProposalRecord,
  ProviderKind,
  ProviderModelOption,
} from '@kator/contracts';
import type { SessionSnapshotResponse } from '../agent-client.js';
import {
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  CopyIcon,
  PaperclipIcon,
  PlusIcon,
  ProviderIcon,
  StopIcon,
} from '../ui/icons.js';
import {
  Button,
  IconButton,
  Input,
  Popover,
  SearchField,
  StatusBadge,
  type SelectOption,
} from '../ui/primitives.js';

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

/** A project media item that can be attached to a message by name and ID. */
export interface AttachableMedia {
  readonly id: string;
  readonly name: string;
}

/** Turns are text-only, so attached media travel as references the agent's tools can resolve. */
export function withAttachedMedia(text: string, media: readonly AttachableMedia[]): string {
  if (media.length === 0) return text;
  const lines = media.map((item) => `- ${item.name} (${item.id})`);
  return `${text}\n\nAttached project media:\n${lines.join('\n')}`;
}

export interface PendingPermissionRequest {
  readonly permissionId: string;
  readonly toolName: string;
  readonly summary: string;
}

export interface AgentChatPanelProps {
  /** Opens Settings -> Providers for the rest of the agent configuration. */
  readonly onOpenAgentSettings?: (() => void) | undefined;
  /** A tool waiting for the person's explicit allow or decline. */
  readonly pendingPermission?: PendingPermissionRequest | null | undefined;
  readonly onResolvePermission?: ((permissionId: string, approved: boolean) => void) | undefined;
  readonly providerOptions: readonly SelectOption<ProviderKind>[];
  readonly provider: ProviderKind | null;
  readonly model: string;
  /** Model choices and reasoning levels reported by the server for this provider. */
  readonly modelOptions?: readonly ProviderModelOption[] | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly prompt: string;
  readonly selectionContextLabel?: string | null | undefined;
  readonly mediaOptions?: readonly AttachableMedia[] | undefined;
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
  readonly onReasoningChange?: ((effort: string) => void) | undefined;
  readonly onPromptChange: (prompt: string) => void;
  readonly onServerUrlChange?: ((url: string) => void) | undefined;
  readonly onProjectIdChange?: ((id: string) => void) | undefined;
  readonly onTokenChange?: ((token: string) => void) | undefined;
  readonly onRefreshProject?: (() => void) | undefined;
  readonly onSendMessage: (overridePrompt?: string) => void;
  readonly onCancelSession: () => void;
  readonly onNewChat: () => void;
  readonly onApproveProposal?: ((proposalId: string) => void) | undefined;
  readonly onReviewProposal: (proposalId: string) => void;
  readonly onRejectProposal: (proposalId: string) => void;
}

const SUGGESTIONS = [
  'Cut a 30s vertical reel with titles',
  'Make the intro shorter',
  'Cut a 15-second version',
] as const;

const TOOL_LABELS: Record<string, string> = {
  get_project_summary: 'Read the project',
  find_shots: 'Looked through the shots',
  get_contact_sheet: 'Looked at a contact sheet',
  propose_revision: 'Proposed an edit',
  assemble_rough_cut: 'Assembled a rough cut',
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

function formatTokenCount(n: number | null | undefined): string {
  if (typeof n !== 'number') return 'unavailable';
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`;
}

/**
 * This turn's tokens. Cached prompt tokens are shown apart from new ones: every model call sends
 * the whole conversation again, and most of it comes from the provider's cache at a fraction of
 * the price, so one combined figure overstates what a turn cost.
 */
export function formatUsage(usage: AgentUsageMetrics): string {
  if (!usage.available) return 'Token usage unavailable';
  const output = `${formatTokenCount(usage.outputTokens)} out`;
  const cached = usage.cachedInputTokens;
  if (typeof usage.inputTokens === 'number' && typeof cached === 'number' && cached > 0) {
    const fresh = Math.max(0, usage.inputTokens - cached);
    return `Tokens: ${formatTokenCount(fresh)} new + ${formatTokenCount(cached)} cached in, ${output}`;
  }
  return `Tokens: ${formatTokenCount(usage.inputTokens)} in, ${output}`;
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
        <StatusBadge
          tone={
            status === 'applied'
              ? 'success'
              : status === 'stale' || status === 'invalid'
                ? 'warning'
                : status === 'reviewable'
                  ? 'info'
                  : 'neutral'
          }
          label={PROPOSAL_STATUS_TEXT[status]}
        />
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
          <Button
            size="sm"
            variant="secondary"
            data-agent-confirm="Rejects the staged proposal"
            onClick={onReject}
          >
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
  onOpenAgentSettings,
  pendingPermission,
  onResolvePermission,
  providerOptions,
  provider,
  model,
  modelOptions,
  reasoningEffort,
  prompt,
  selectionContextLabel,
  mediaOptions,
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
  onReasoningChange,
  onPromptChange,
  onRefreshProject: _onRefreshProject,
  onSendMessage,
  onCancelSession,
  onNewChat,
  onReviewProposal,
  onRejectProposal,
}: AgentChatPanelProps) {
  const [elapsedMs, setElapsedMs] = useState(0);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelDraft, setModelDraft] = useState(model);
  const [modelQuery, setModelQuery] = useState('');
  const [customModelOpen, setCustomModelOpen] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [attachQuery, setAttachQuery] = useState('');
  const [attachedIds, setAttachedIds] = useState<readonly string[]>([]);
  const [copyState, setCopyState] = useState<{ id: string; ok: boolean } | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const providerLabel = (kind: ProviderKind | null | undefined): string =>
    providerOptions.find((option) => option.value === kind)?.label ?? kind ?? 'agent';
  const catalogModels = modelOptions ?? [];
  const hasCatalog = catalogModels.length > 0;
  const selectedModel = catalogModels.find((option) => option.id === model) ?? null;
  const modelDisplayLabel = selectedModel?.label ?? (model || 'Default model');
  const catalogReasoningOptions = selectedModel?.reasoningEfforts ?? [];
  const activeReasoning =
    reasoningEffort && catalogReasoningOptions.some((option) => option.id === reasoningEffort)
      ? reasoningEffort
      : selectedModel?.defaultReasoningEffort &&
          catalogReasoningOptions.some(
            (option) => option.id === selectedModel.defaultReasoningEffort,
          )
        ? selectedModel.defaultReasoningEffort
        : (catalogReasoningOptions[0]?.id ?? '');
  const activeReasoningLabel =
    catalogReasoningOptions.find((option) => option.id === activeReasoning)?.label ?? '';
  const normalizedModelQuery = modelQuery.trim().toLowerCase();
  const filteredModels = normalizedModelQuery
    ? catalogModels.filter((option) =>
        `${option.label} ${option.id} ${option.description ?? ''}`
          .toLowerCase()
          .includes(normalizedModelQuery),
      )
    : catalogModels;
  const reasoningValue = hasCatalog
    ? [modelDisplayLabel, activeReasoningLabel].filter(Boolean).join(' · ')
    : model || 'Default model';
  const modelTriggerAriaLabel = hasCatalog
    ? `Model: ${modelDisplayLabel}${activeReasoningLabel ? `, reasoning ${activeReasoningLabel}` : ''}`
    : model
      ? `Model: ${model}`
      : 'Model: default';

  const isRunning =
    sessionSnap?.session.status === 'running' ||
    sessionSnap?.session.status === 'awaiting_permission';
  const awaitingPermission = sessionSnap?.session.status === 'awaiting_permission';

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

  // Follow the chosen model while the picker is closed; leave an open draft alone.
  useEffect(() => {
    if (!modelMenuOpen) setModelDraft(model);
  }, [model, modelMenuOpen]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  // The composer grows with its text up to a limit, then scrolls.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${String(Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT_PX))}px`;
  }, [prompt]);

  // The app connects itself; a connected project is all the chat needs.
  const connectionReady = connected;
  const canSend =
    connectionReady &&
    provider !== null &&
    (provider === 'mock' ? Boolean(model.trim()) : true) &&
    Boolean(prompt.trim()) &&
    !isRunning;
  // Without a project or a provider there is nothing to type into, so no dead composer is shown.
  const showComposer = connectionReady && provider !== null;

  // Put the cursor in the composer when the thread is new and nothing else has focus.
  useEffect(() => {
    if (messages.length > 0 || !connectionReady || !provider || isRunning) return;
    if (document.activeElement === document.body) textareaRef.current?.focus();
  }, [messages.length, connectionReady, provider, isRunning]);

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

  const availableMedia = mediaOptions ?? [];
  // Read from the current media list, so an item removed from the project drops out.
  const attachedMedia = availableMedia.filter((item) => attachedIds.includes(item.id));
  const normalizedAttachQuery = attachQuery.trim().toLowerCase();
  const filteredMedia = normalizedAttachQuery
    ? availableMedia.filter((item) => item.name.toLowerCase().includes(normalizedAttachQuery))
    : availableMedia;

  function toggleAttached(id: string) {
    setAttachedIds((ids) =>
      ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id],
    );
  }

  function send() {
    if (!canSend) return;
    if (attachedMedia.length === 0) {
      onSendMessage();
      return;
    }
    onSendMessage(withAttachedMedia(prompt.trim(), attachedMedia));
    setAttachedIds([]);
  }

  function applyModel(event: FormEvent) {
    event.preventDefault();
    const next = modelDraft.trim();
    if (!next) return;
    onModelChange(next);
    setModelMenuOpen(false);
  }

  function useDefaultModel() {
    onModelChange('');
    setModelMenuOpen(false);
  }

  async function copyReply(message: ChatTurnMessage) {
    let ok = true;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable.');
      }
      await navigator.clipboard.writeText(message.text);
    } catch {
      ok = false;
    }
    setCopyState({ id: message.id, ok });
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState((current) => (current?.id === message.id ? null : current));
      copyTimerRef.current = null;
    }, 1600);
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
                    <p
                      className="kator-chat-empty__meta"
                      title={`${providerLabel(provider)} · ${reasoningValue}`}
                    >
                      {`${providerLabel(provider)} · ${reasoningValue}`}
                    </p>
                    <div className="kator-chat-suggestions" aria-label="Suggested prompts">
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
                  <>
                    <p>
                      No signed-in Claude Code or Codex CLI is available to this server. You can
                      keep editing manually.
                    </p>
                    {onOpenAgentSettings ? (
                      <Button size="sm" variant="secondary" onClick={onOpenAgentSettings}>
                        Provider settings
                      </Button>
                    ) : null}
                  </>
                )}
              </>
            ) : (
              <>
                <h2 className="kator-chat-empty__title">No project open</h2>
                <p>Open or create a project from Home to start a session.</p>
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
                {msg.text.trim() ? (
                  <div className="kator-chat-reply__actions">
                    <IconButton
                      aria-label="Copy reply"
                      title="Copy reply"
                      variant="ghost"
                      className="kator-chat-reply__copy"
                      onClick={() => void copyReply(msg)}
                    >
                      <CopyIcon size={13} />
                    </IconButton>
                    {copyState?.id === msg.id ? (
                      <span className="kator-chat-reply__copy-status" role="status">
                        {copyState.ok ? 'Copied' : 'Copy failed'}
                      </span>
                    ) : null}
                  </div>
                ) : null}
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

        {pendingPermission ? (
          <div className="kator-chat-permission" role="group" aria-label="Agent permission request">
            <p className="kator-chat-permission__title">Allow the agent to stage this edit?</p>
            <p className="kator-chat-permission__summary">{pendingPermission.summary}</p>
            <p className="kator-chat-permission__hint">
              Staged edits still need your review before they change the project.
            </p>
            <div className="kator-chat-permission__actions">
              <Button
                size="sm"
                variant="primary"
                onClick={() => onResolvePermission?.(pendingPermission.permissionId, true)}
              >
                Allow
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onResolvePermission?.(pendingPermission.permissionId, false)}
              >
                Decline
              </Button>
            </div>
          </div>
        ) : null}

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

      {showComposer ? (
        <div className="kator-chat-composer">
          <div className="kator-chat-input">
            {connectionReady &&
            provider &&
            sessionSnap &&
            sessionSnap.session.provider !== provider ? (
              <p className="kator-chat-input__note" role="note">
                {`Your next message starts a new ${providerLabel(provider)} session. This thread’s tool history stays with ${providerLabel(
                  sessionSnap.session.provider,
                )}.`}
              </p>
            ) : null}
            {selectionContextLabel ? (
              <div className="kator-chat-context-pill" title={selectionContextLabel}>
                {selectionContextLabel}
              </div>
            ) : null}
            {attachedMedia.length > 0 ? (
              <ul className="kator-chat-attachments" aria-label="Attached media">
                {attachedMedia.map((item) => (
                  <li key={item.id} className="kator-chat-attachment" title={item.name}>
                    <span className="kator-chat-attachment__name">{item.name}</span>
                    <IconButton
                      aria-label={`Remove ${item.name}`}
                      title="Remove"
                      variant="ghost"
                      className="kator-chat-attachment__remove"
                      onClick={() => toggleAttached(item.id)}
                    >
                      <CloseIcon size={12} />
                    </IconButton>
                  </li>
                ))}
              </ul>
            ) : null}
            <textarea
              ref={textareaRef}
              className="kator-chat-textarea"
              rows={1}
              aria-label="Message the agent"
              placeholder="Describe what to change…"
              value={prompt}
              onChange={(e) => onPromptChange(e.target.value)}
              onKeyDown={handleComposerKeyDown}
            />
            <div className="kator-chat-input__footer">
              <Popover
                ariaLabel="Attach project media"
                open={attachMenuOpen}
                onOpenChange={(open) => {
                  setAttachMenuOpen(open);
                  if (open) setAttachQuery('');
                }}
                triggerLabel={<PaperclipIcon size={16} />}
                triggerAriaLabel="Attach project media"
                triggerTitle="Attach project media"
                triggerVariant="ghost"
                triggerSize="sm"
                triggerClassName="kator-btn--icon kator-chat-attach"
                width={280}
                side="top"
                className="kator-chat-attach-popover"
              >
                {availableMedia.length === 0 ? (
                  <p className="kator-chat-model-picker__empty">
                    No media in this project yet. Import clips from the Media tab.
                  </p>
                ) : (
                  <div className="kator-chat-attach-menu">
                    <SearchField
                      ariaLabel="Search project media"
                      size="sm"
                      value={attachQuery}
                      placeholder="Search media…"
                      onValueChange={setAttachQuery}
                    />
                    <div
                      className="kator-chat-model-picker__list"
                      role="group"
                      aria-label="Project media"
                    >
                      {filteredMedia.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className="kator-chat-model-row"
                          aria-pressed={attachedIds.includes(item.id)}
                          title={item.name}
                          onClick={() => toggleAttached(item.id)}
                        >
                          <span className="kator-chat-model-row__label">{item.name}</span>
                          {attachedIds.includes(item.id) ? (
                            <CheckIcon size={12} className="kator-chat-model-row__check" />
                          ) : null}
                        </button>
                      ))}
                      {filteredMedia.length === 0 ? (
                        <p className="kator-chat-model-picker__empty">No media matches.</p>
                      ) : null}
                    </div>
                  </div>
                )}
              </Popover>
              {provider ? (
                <div className="kator-chat-model-slot">
                  <Popover
                    ariaLabel="Agent model"
                    open={modelMenuOpen}
                    onOpenChange={(open) => {
                      setModelMenuOpen(open);
                      if (open) {
                        setModelDraft(model);
                        setModelQuery('');
                        setCustomModelOpen(false);
                      }
                    }}
                    triggerLabel={
                      <>
                        <ProviderIcon
                          provider={provider}
                          size={14}
                          className="kator-chat-model__icon"
                        />
                        <span className="kator-chat-model__value">
                          {hasCatalog || model ? modelDisplayLabel : providerLabel(provider)}
                        </span>
                        {hasCatalog && activeReasoningLabel ? (
                          <span className="kator-chat-model__reasoning">
                            {activeReasoningLabel}
                          </span>
                        ) : null}
                      </>
                    }
                    triggerAriaLabel={modelTriggerAriaLabel}
                    triggerTitle={
                      hasCatalog
                        ? `${providerLabel(provider)}: choose provider, model and reasoning`
                        : model
                          ? `${providerLabel(provider)}: change provider or model`
                          : `Using ${providerLabel(provider)}’s default model`
                    }
                    triggerVariant="ghost"
                    triggerSize="sm"
                    triggerClassName={`kator-chat-model${model ? ' kator-chat-model--set' : ''}`}
                    triggerDisabled={isRunning}
                    width={hasCatalog ? 460 : 340}
                    side="top"
                    className="kator-chat-model-popover"
                  >
                    <div className="kator-chat-model-layout">
                      <div
                        className="kator-chat-model-rail"
                        role="group"
                        aria-label="Agent provider"
                      >
                        {providerOptions.map((option) => (
                          <IconButton
                            key={option.value}
                            aria-label={option.label}
                            title={option.label}
                            aria-pressed={option.value === provider}
                            variant="ghost"
                            size="md"
                            className="kator-chat-model-rail__item"
                            disabled={isRunning}
                            onClick={() => {
                              if (option.value === provider) return;
                              setModelQuery('');
                              setCustomModelOpen(false);
                              onProviderChange(option.value);
                            }}
                          >
                            <ProviderIcon provider={option.value} size={18} />
                          </IconButton>
                        ))}
                      </div>
                      {hasCatalog ? (
                        <div className="kator-chat-model-picker">
                          <div className="kator-chat-model-picker__panes">
                            <div className="kator-chat-model-picker__models">
                              <SearchField
                                ariaLabel="Search models"
                                size="sm"
                                value={modelQuery}
                                placeholder="Search models…"
                                onValueChange={setModelQuery}
                              />
                              <div
                                className="kator-chat-model-picker__list"
                                role="group"
                                aria-label="Models"
                              >
                                {!selectedModel && model ? (
                                  <button
                                    type="button"
                                    className="kator-chat-model-row"
                                    aria-pressed="true"
                                    onClick={() => setModelMenuOpen(false)}
                                  >
                                    <ProviderIcon provider={provider} size={16} />
                                    <span className="kator-chat-model-row__label">{model}</span>
                                    <CheckIcon size={12} className="kator-chat-model-row__check" />
                                  </button>
                                ) : null}
                                {filteredModels.map((option) => (
                                  <button
                                    key={option.id}
                                    type="button"
                                    className="kator-chat-model-row"
                                    aria-pressed={option.id === model}
                                    title={option.description}
                                    onClick={() => onModelChange(option.id)}
                                  >
                                    <ProviderIcon provider={provider} size={16} />
                                    <span className="kator-chat-model-row__label">
                                      {option.label}
                                    </span>
                                    {option.id === model ? (
                                      <CheckIcon
                                        size={12}
                                        className="kator-chat-model-row__check"
                                      />
                                    ) : null}
                                  </button>
                                ))}
                                {filteredModels.length === 0 && (selectedModel || !model) ? (
                                  <p className="kator-chat-model-picker__empty">No models match.</p>
                                ) : null}
                              </div>
                              {customModelOpen ? (
                                <form className="kator-chat-model-custom" onSubmit={applyModel}>
                                  <Input
                                    ariaLabel="Model name"
                                    size="sm"
                                    value={modelDraft}
                                    placeholder="Type a model name"
                                    onValueChange={setModelDraft}
                                  />
                                  <div className="kator-row">
                                    <Button
                                      type="submit"
                                      size="sm"
                                      variant="primary"
                                      disabled={!modelDraft.trim() || modelDraft.trim() === model}
                                    >
                                      Use model
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => setCustomModelOpen(false)}
                                    >
                                      Cancel
                                    </Button>
                                  </div>
                                </form>
                              ) : (
                                <button
                                  type="button"
                                  className="kator-chat-model-custom-toggle"
                                  onClick={() => {
                                    setCustomModelOpen(true);
                                    setModelQuery('');
                                    setModelDraft(selectedModel ? '' : model);
                                  }}
                                >
                                  <PlusIcon size={12} />
                                  Custom model
                                </button>
                              )}
                            </div>
                            <div className="kator-chat-model-picker__reasoning">
                              <div className="kator-chat-model-picker__heading">
                                <span>Reasoning</span>
                                <span className="kator-chat-model-picker__heading-model">
                                  {modelDisplayLabel}
                                </span>
                              </div>
                              {catalogReasoningOptions.length > 0 ? (
                                <div
                                  className="kator-chat-model-picker__list"
                                  role="group"
                                  aria-label="Reasoning"
                                >
                                  {catalogReasoningOptions.map((option) => (
                                    <button
                                      key={option.id}
                                      type="button"
                                      className="kator-chat-model-reasoning"
                                      aria-pressed={option.id === activeReasoning}
                                      title={option.description}
                                      onClick={() => onReasoningChange?.(option.id)}
                                    >
                                      <span className="kator-chat-model-reasoning__label">
                                        {option.label}
                                      </span>
                                      {option.id === activeReasoning ? (
                                        <CheckIcon
                                          size={12}
                                          className="kator-chat-model-row__check"
                                        />
                                      ) : null}
                                    </button>
                                  ))}
                                </div>
                              ) : (
                                <p className="kator-chat-model-picker__empty">
                                  No reasoning levels reported for this model.
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="kator-chat-model-picker__footer">
                            <p className="kator-chat-model-picker__hint">
                              {`Messages, project details and requested contact sheets go to ${providerLabel(provider)}.`}
                            </p>
                            {onOpenAgentSettings ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setModelMenuOpen(false);
                                  onOpenAgentSettings();
                                }}
                              >
                                More in Settings
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ) : (
                        <div className="kator-chat-model-menu">
                          <div className="kator-chat-model-menu__header">
                            <span className="kator-chat-model-menu__title">Model</span>
                            <span className="kator-chat-model-menu__provider">
                              {providerLabel(provider)}
                            </span>
                          </div>
                          <div className="kator-chat-model-options" role="group" aria-label="Model">
                            <button
                              type="button"
                              className="kator-chat-model-option"
                              aria-pressed={!model}
                              onClick={useDefaultModel}
                            >
                              <span className="kator-chat-model-option__check" aria-hidden="true">
                                {!model ? <CheckIcon size={12} /> : null}
                              </span>
                              <span className="kator-chat-model-option__copy">
                                <span className="kator-chat-model-option__label">
                                  Provider default
                                </span>
                                <span className="kator-chat-model-option__desc">
                                  {`Let ${providerLabel(provider)} choose the model`}
                                </span>
                              </span>
                            </button>
                            {model ? (
                              <button
                                type="button"
                                className="kator-chat-model-option"
                                aria-pressed="true"
                                onClick={() => setModelMenuOpen(false)}
                              >
                                <span className="kator-chat-model-option__check" aria-hidden="true">
                                  <CheckIcon size={12} />
                                </span>
                                <span className="kator-chat-model-option__copy">
                                  <span className="kator-chat-model-option__label">{model}</span>
                                  <span className="kator-chat-model-option__desc">
                                    Current model
                                  </span>
                                </span>
                              </button>
                            ) : null}
                          </div>
                          <form className="kator-chat-model-form" onSubmit={applyModel}>
                            <label className="kator-field">
                              <span className="kator-settings__row-label">
                                {model ? 'Change model' : 'Custom model'}
                              </span>
                              <Input
                                ariaLabel="Model name"
                                size="sm"
                                value={modelDraft}
                                placeholder="Type a model name"
                                onValueChange={setModelDraft}
                              />
                            </label>
                            <div className="kator-row">
                              <Button
                                type="submit"
                                size="sm"
                                variant="primary"
                                disabled={!modelDraft.trim() || modelDraft.trim() === model}
                              >
                                Use model
                              </Button>
                            </div>
                          </form>
                          <p className="kator-chat-model__hint">
                            {`Messages, project details and requested contact sheets go to ${providerLabel(provider)}. Changing the model keeps this session.`}
                          </p>
                          {onOpenAgentSettings ? (
                            <div className="kator-chat-model-menu__footer">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setModelMenuOpen(false);
                                  onOpenAgentSettings();
                                }}
                              >
                                More in Settings
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      )}
                    </div>
                  </Popover>
                </div>
              ) : null}
              {isRunning ? (
                <IconButton
                  aria-label="Stop the agent"
                  title="Stop"
                  variant="secondary"
                  size="md"
                  className="kator-chat-send kator-chat-stop"
                  onClick={onCancelSession}
                >
                  <StopIcon size={16} />
                </IconButton>
              ) : (
                <IconButton
                  aria-label="Send"
                  title="Send (Enter)"
                  variant="primary"
                  size="md"
                  className="kator-chat-send"
                  disabled={!canSend}
                  data-agent-confirm="Sends the prompt to the selected agent provider"
                  onClick={send}
                >
                  <ArrowUpIcon size={16} />
                </IconButton>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
