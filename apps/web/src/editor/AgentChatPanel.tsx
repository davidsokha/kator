import { EditModePicker } from './EditModePicker.js';
import type { EditMode } from './auto-edit.js';
import { ChatMarkdown } from './ChatMarkdown.js';
import { providerName } from './provider-options.js';
import { useChatScroll } from './useChatScroll.js';
import {
  Fragment,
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
  ChatHandoffReceipt,
  ProposalRecord,
  ProviderKind,
  ProviderModelOption,
} from '@kator/contracts';
import type { SessionSnapshotResponse } from '../agent-client.js';
import {
  formatLocalizedDuration,
  translate,
  translatePlural,
  useI18n,
  type SupportedLocale,
} from '../i18n/index.js';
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
  Chip,
  chipClassName,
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
  /** Kator's own words for a turn without `text`, kept as a key so they follow the language. */
  readonly notice?: TurnNotice;
  /** This message started a new provider session, which got earlier messages too. */
  readonly sharedHistory?: SharedChatHistory;
}

export interface SharedChatHistory extends ChatHandoffReceipt {
  readonly provider: ProviderKind;
}

export const TURN_NOTICES = [
  'agent.turnFailed',
  'agent.sessionCancelled',
  'agent.turnWithoutReply',
] as const;
export type TurnNotice = (typeof TURN_NOTICES)[number];

/**
 * The reply text for a finished turn. A failed turn always shows its error, never its last
 * progress note, so it cannot be mistaken for a turn that finished.
 */
export function turnReply(input: {
  readonly status: string;
  readonly errorMessage?: string | null | undefined;
  readonly completionText: string;
  readonly notes: readonly string[];
}): { readonly text: string; readonly failed: boolean; readonly notice?: TurnNotice } {
  const failed = input.status === 'failed';
  const text = failed
    ? (input.errorMessage ?? '')
    : input.completionText || input.notes[input.notes.length - 1] || '';
  if (text.trim()) return { text, failed };
  const notice = failed
    ? 'agent.turnFailed'
    : input.status === 'cancelled'
      ? 'agent.sessionCancelled'
      : 'agent.turnWithoutReply';
  return { text: '', failed, notice };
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
  /** Providers are installed, but the person turned all of them off in Settings. */
  readonly allProvidersDisabled?: boolean | undefined;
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
  readonly onCancelSession: () => void | Promise<void>;
  readonly onNewChat: () => void;
  readonly onApproveProposal?: ((proposalId: string) => void) | undefined;
  readonly onAcceptProposal?: (proposal: ProposalRecord) => void;
  readonly editMode?: EditMode;
  readonly onEditModeChange?: ((mode: EditMode) => void) | undefined;
  readonly decisionBusy?: boolean;
  readonly onReviewProposal: (proposalId: string) => void;
  readonly onRejectProposal: (proposalId: string) => void;
}

const SUGGESTION_KEYS = [
  'agent.suggestion.reel',
  'agent.suggestion.intro',
  'agent.suggestion.cut15',
] as const;

const TOOL_LABEL_KEYS = {
  get_project_summary: 'agent.tool.get_project_summary',
  find_shots: 'agent.tool.find_shots',
  get_contact_sheet: 'agent.tool.get_contact_sheet',
  propose_revision: 'agent.tool.propose_revision',
  assemble_rough_cut: 'agent.tool.assemble_rough_cut',
  apply_template: 'agent.tool.apply_template',
  lint_sequence: 'agent.tool.lint_sequence',
  get_revision: 'agent.tool.get_revision',
  seek_preview: 'agent.tool.seek_preview',
  select_clip: 'agent.tool.select_clip',
  select_media: 'agent.tool.select_media',
  open_panel: 'agent.tool.open_panel',
} as const;

const COMPOSER_MAX_HEIGHT_PX = 160;

function describeToolName(toolName: string, locale: SupportedLocale): string {
  const key = TOOL_LABEL_KEYS[toolName as keyof typeof TOOL_LABEL_KEYS];
  return key ? translate(locale, key) : toolName;
}

/** "41s", "3m 06s"; null when the duration is unknown, so nothing is shown instead of 0. */
export function formatWorkedDuration(
  ms: number | undefined,
  locale: SupportedLocale = 'en',
): string | null {
  return formatLocalizedDuration(locale, ms);
}

export function formatWorkedSummary(
  durationMs: number | undefined,
  steps: number,
  locale: SupportedLocale = 'en',
): string {
  const duration = formatWorkedDuration(durationMs, locale);
  const stepText = steps > 0 ? translatePlural(locale, 'agent.stepCount', steps) : '';
  if (duration && stepText) {
    return translate(locale, 'agent.workedWithDuration', { duration, steps: stepText });
  }
  if (duration) {
    return locale === 'km' ? `បានធ្វើការ ${duration}` : `Worked ${duration}`;
  }
  if (stepText) {
    return translate(locale, 'agent.workedNoDuration', { steps: stepText });
  }
  return locale === 'km' ? 'បានធ្វើការ' : 'Worked';
}

function formatTokenCount(n: number | null | undefined, locale: SupportedLocale): string {
  if (typeof n !== 'number') return translate(locale, 'agent.usageTokenNA');
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`;
}

/**
 * This turn's tokens. Cached prompt tokens are shown apart from new ones: every model call sends
 * the whole conversation again, and most of it comes from the provider's cache at a fraction of
 * the price, so one combined figure overstates what a turn cost.
 */
export function formatUsage(usage: AgentUsageMetrics, locale: SupportedLocale = 'en'): string {
  if (!usage.available) return translate(locale, 'agent.usageUnavailable');
  const output = formatTokenCount(usage.outputTokens, locale);
  const cached = usage.cachedInputTokens;
  if (typeof usage.inputTokens === 'number' && typeof cached === 'number' && cached > 0) {
    const fresh = Math.max(0, usage.inputTokens - cached);
    return translate(locale, 'agent.usageSplit', {
      fresh: formatTokenCount(fresh, locale),
      cached: formatTokenCount(cached, locale),
      output,
    });
  }
  return translate(locale, 'agent.usageSummary', {
    input: formatTokenCount(usage.inputTokens, locale),
    output,
  });
}

const PROPOSAL_STATUS_KEYS: Record<
  ProposalRecord['status'],
  | 'review.status.draft'
  | 'agent.proposalStatus.invalid'
  | 'review.status.reviewable'
  | 'review.status.applied'
  | 'review.status.rejected'
  | 'review.status.stale'
> = {
  draft: 'review.status.draft',
  invalid: 'agent.proposalStatus.invalid',
  reviewable: 'review.status.reviewable',
  applied: 'review.status.applied',
  rejected: 'review.status.rejected',
  stale: 'review.status.stale',
};

function describeLengthChange(deltaSeconds: number, locale: SupportedLocale): string {
  if (!Number.isFinite(deltaSeconds) || deltaSeconds === 0) {
    return translate(locale, 'agent.lengthUnchanged');
  }
  const sign = deltaSeconds > 0 ? '+' : '−';
  const delta = `${sign}${Math.abs(deltaSeconds).toFixed(1)}s`;
  return translate(locale, 'agent.lengthDelta', { delta });
}

const DIAGNOSTIC_KEY_MAP = {
  SOURCE_RANGE_OUT_OF_BOUNDS: 'agent.diag.SOURCE_RANGE_OUT_OF_BOUNDS',
  LOCKED_PROPERTY: 'agent.diag.LOCKED_PROPERTY',
  STALE_REVISION: 'agent.diag.STALE_REVISION',
  MISSING_ASSET: 'agent.diag.MISSING_ASSET',
} as const;

/** Why an invalid proposal cannot be applied, from its first diagnostic. */
function invalidReason(proposal: ProposalRecord, locale: SupportedLocale): string {
  const first = proposal.diff.diagnostics[0];
  if (!first) return translate(locale, 'agent.cannotApply');
  const key = DIAGNOSTIC_KEY_MAP[first.code as keyof typeof DIAGNOSTIC_KEY_MAP];
  const reason = key ? translate(locale, key) : first.message;
  return translate(locale, 'agent.cannotApplyReason', { reason });
}

/** Why a proposal cannot be accepted right now, in plain words; null when it can. */
function blockedReason(
  proposal: ProposalRecord,
  activeRevision: string,
  hasUnreconciled: boolean,
  locale: SupportedLocale,
): string | null {
  if (proposal.status !== 'reviewable') return null;
  if (hasUnreconciled) return translate(locale, 'shell.editingPausedRecovery');
  if (proposal.baseRevision !== activeRevision) {
    return translate(locale, 'agent.staleProposal');
  }
  return null;
}

function ProposalCard({
  proposal,
  activeRevision,
  hasUnreconciled,
  onAccept,
  busy,
  onReview,
  onReject,
}: {
  readonly proposal: ProposalRecord;
  readonly activeRevision: string;
  readonly hasUnreconciled: boolean;
  readonly onAccept: ((proposal: ProposalRecord) => void) | undefined;
  readonly busy: boolean;
  readonly onReview: () => void;
  readonly onReject: () => void;
}) {
  const { locale, t, tPlural } = useI18n();
  const clipCount = proposal.diff.affectedClipIds.length;
  const repairs = proposal.diff.diagnostics.filter(
    (d) => d.code === 'REPAIR_APPLIED' || d.severity === 'info',
  ).length;
  const warnings = proposal.diff.diagnostics.length - repairs;
  const blocked = blockedReason(proposal, activeRevision, hasUnreconciled, locale);
  const status = proposal.status === 'reviewable' && blocked ? 'stale' : proposal.status;

  const summary = t('agent.proposalSummary', {
    clips: tPlural('agent.clipCount', clipCount),
    length: describeLengthChange(proposal.diff.deltaSeconds, locale),
    warnings: warnings > 0 ? ' · ' + tPlural('agent.warningCount', warnings) : '',
    repairs: repairs > 0 ? ' · ' + tPlural('agent.repairCount', repairs) : '',
  });
  const quickAccept = onAccept && !blocked && warnings === 0;
  if (status === 'applied' || status === 'rejected') {
    return (
      <details className="chat-receipt">
        <summary>
          <StatusBadge
            tone={status === 'applied' ? 'success' : 'neutral'}
            label={t(PROPOSAL_STATUS_KEYS[status])}
          />
          {tPlural('agent.clipCount', clipCount)}
          <ChevronDownIcon size={12} />
        </summary>
        <p>{summary}</p>
        <p>{t('agent.basedOn', { revision: proposal.baseRevision })}</p>
      </details>
    );
  }
  return (
    <section className="kator-chat-proposal" aria-label={t('agent.proposedEdit')}>
      <div className="kator-chat-proposal__head">
        <strong>{t('agent.proposedEdit')}</strong>
        <StatusBadge
          tone={
            status === 'stale' || status === 'invalid'
              ? 'warning'
              : status === 'reviewable'
                ? 'info'
                : 'neutral'
          }
          label={t(PROPOSAL_STATUS_KEYS[status])}
        />
      </div>
      {proposal.status === 'invalid' ? (
        <p className="kator-chat-proposal__note">{invalidReason(proposal, locale)}</p>
      ) : (
        <p className="kator-chat-proposal__summary">{summary}</p>
      )}
      {blocked ? <p className="kator-chat-proposal__note">{blocked}</p> : null}
      {proposal.status === 'reviewable' ? (
        <div className="kator-chat-proposal__actions">
          {quickAccept && (
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              data-agent-confirm="Applies this staged edit to the project"
              onClick={() => onAccept(proposal)}
            >
              {t('agent.accept')}
            </Button>
          )}
          <Button size="sm" variant={quickAccept ? 'ghost' : 'primary'} onClick={onReview}>
            {t('agent.reviewChanges')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            data-agent-confirm="Rejects the staged proposal"
            onClick={onReject}
          >
            {t('review.reject')}
          </Button>
        </div>
      ) : null}
      {proposal.status !== 'reviewable' && (
        <p className="kator-chat-proposal__meta">
          {t('agent.basedOn', { revision: proposal.baseRevision })}
        </p>
      )}
    </section>
  );
}

function WorkTrace({
  steps,
  tools,
  summary,
  usage,
  live = false,
}: {
  readonly live?: boolean;
  readonly steps: readonly string[];
  readonly tools: readonly Pick<ChatToolCallSummary, 'name' | 'seq'>[];
  readonly summary: string;
  readonly usage: string | null;
}) {
  const { locale, t } = useI18n();
  return (
    <details className="kator-chat-trace">
      <summary className="kator-chat-trace__summary">
        <span>{summary}</span>
        <ChevronDownIcon size={12} className="kator-chat-trace__chevron" />
      </summary>
      <div className="kator-chat-trace__body">
        {tools.length > 0 ? (
          <ul className="kator-chat-trace__list" aria-label={t('agent.stepsAria')}>
            {tools.map((tool) => (
              <li key={tool.seq} title={tool.name}>
                {!live && <CheckIcon size={12} className="kator-chat-trace__done" />}
                {describeToolName(tool.name, locale)}
              </li>
            ))}
          </ul>
        ) : null}
        {steps.length > 0 ? (
          <ul className="kator-chat-trace__notes" aria-label={t('agent.notesAria')}>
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

/** Says which provider also got earlier messages, with its logo and name. */
function SharedHistory({ shared }: { readonly shared: SharedChatHistory }) {
  const { t } = useI18n();
  const { included, omitted, provider } = shared;
  const slot = '{provider}';
  const [before, after] = (
    omitted > 0
      ? t('agent.historySharedPart', { included, total: included + omitted, provider: slot })
      : t('agent.historyShared', { provider: slot })
  ).split(slot);
  return (
    <p className="kator-chat-shared">
      {before}
      <span className="kator-chat-shared__provider">
        <ProviderIcon provider={provider} size={14} />
        {providerName(provider)}
      </span>
      {after}
    </p>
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
  onAcceptProposal,
  editMode = 'propose',
  onEditModeChange,
  decisionBusy = false,
  onReviewProposal,
  onRejectProposal,
  allProvidersDisabled,
}: AgentChatPanelProps) {
  const { locale, t, tPlural } = useI18n();
  const [stopping, setStopping] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [attachQuery, setAttachQuery] = useState('');
  const [attachedIds, setAttachedIds] = useState<readonly string[]>([]);
  const [copyState, setCopyState] = useState<{ id: string; ok: boolean } | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const scroll = useChatScroll(messages[0]?.id);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const providerLabel = (kind: ProviderKind | null | undefined): string =>
    providerOptions.find((option) => option.value === kind)?.label ?? kind ?? 'agent';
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
  const starting = turnStartedAtMs !== null && !isRunning;
  const canSend =
    !starting &&
    !decisionBusy &&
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
    if (!textareaRef.current?.closest('[hidden]') && document.activeElement === document.body)
      textareaRef.current?.focus();
  }, [messages.length, connectionReady, provider, isRunning]);

  const proposalById = new Map(proposals.map((p) => [p.proposalId, p]));
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;
  const usageText = sessionSnap ? formatUsage(sessionSnap.session.usage, locale) : null;

  const liveNotes = liveEvents
    .filter((evt) => evt.type === 'assistant.delta' && typeof evt.payload['text'] === 'string')
    .map((evt) => String(evt.payload['text']));
  const liveTools = liveEvents
    .filter((evt) => evt.type === 'tool.called' && typeof evt.payload['toolName'] === 'string')
    .map((evt) => ({ seq: evt.seq, name: String(evt.payload['toolName']) }));
  const latestActivity =
    liveTools.length > 0
      ? describeToolName(liveTools[liveTools.length - 1]!.name, locale)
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
      <div className="chat-viewport">
        <div
          ref={scroll.thread}
          onScroll={scroll.onScroll}
          className="kator-chat-thread"
          role="log"
          aria-label={t('agent.chatAria')}
        >
          <div className="chat-turns">
            {messages.length === 0 && !isRunning ? (
              <div className="kator-chat-empty">
                {connectionReady ? (
                  <>
                    <h2 className="kator-chat-empty__title">
                      {provider
                        ? t('agent.emptyTitle')
                        : allProvidersDisabled
                          ? t('agent.allProvidersOff')
                          : t('agent.noProviders')}
                    </h2>
                    {provider ? (
                      <>
                        <p>{t('agent.emptyDesc')}</p>
                        <div
                          className="kator-chat-suggestions"
                          aria-label={t('agent.suggestionsAria')}
                        >
                          {SUGGESTION_KEYS.map((key) => {
                            const text = t(key);
                            return (
                              <button
                                key={key}
                                type="button"
                                className="kator-chat-suggestion"
                                onClick={() => applySuggestion(text)}
                              >
                                <span>{text}</span>
                                <ArrowRightIcon
                                  size={12}
                                  className="kator-chat-suggestion__arrow"
                                />
                              </button>
                            );
                          })}
                        </div>
                      </>
                    ) : (
                      <>
                        <p>
                          {t(
                            allProvidersDisabled
                              ? 'agent.allProvidersOffDesc'
                              : 'agent.noSignedInCli',
                          )}
                        </p>
                        {onOpenAgentSettings ? (
                          <Button size="sm" variant="secondary" onClick={onOpenAgentSettings}>
                            {t('agent.providerSettings')}
                          </Button>
                        ) : null}
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <h2 className="kator-chat-empty__title">{t('agent.noProjectTitle')}</h2>
                    <p>{t('agent.noProjectDesc')}</p>
                  </>
                )}
              </div>
            ) : (
              messages.map((msg) => {
                if (msg.role === 'user') {
                  return (
                    <Fragment key={msg.id}>
                      <div tabIndex={-1} id={'chat-turn-' + msg.id} className="kator-chat-bubble">
                        {msg.text}
                      </div>
                      {msg.sharedHistory ? <SharedHistory shared={msg.sharedHistory} /> : null}
                    </Fragment>
                  );
                }
                const proposal = msg.proposalId ? proposalById.get(msg.proposalId) : undefined;
                const tools = msg.toolCalls ?? [];
                const notes = msg.thinkingSteps ?? [];
                const stepCount = tools.length > 0 ? tools.length : notes.length;
                const isLast = msg.id === lastAssistantId;
                const text = msg.notice ? t(msg.notice) : msg.text;
                const showTrace = stepCount > 0 || (isLast && usageText !== null);
                return (
                  <div key={msg.id} className="kator-chat-reply">
                    {showTrace ? (
                      <WorkTrace
                        steps={notes}
                        tools={tools}
                        summary={formatWorkedSummary(msg.durationMs, stepCount, locale)}
                        usage={isLast ? usageText : null}
                      />
                    ) : null}
                    {msg.failed ? (
                      <p className="kator-chat-reply__text kator-chat-error">{text}</p>
                    ) : (
                      <ChatMarkdown text={text} />
                    )}
                    {msg.text.trim() ? (
                      <div className="kator-chat-reply__actions">
                        <IconButton
                          aria-label={t('agent.copyReply')}
                          title={t('agent.copyReply')}
                          variant="ghost"
                          className="kator-chat-reply__copy"
                          onClick={() => void copyReply(msg)}
                        >
                          <CopyIcon size={13} />
                        </IconButton>
                        {copyState?.id === msg.id ? (
                          <span className="kator-chat-reply__copy-status" role="status">
                            {copyState.ok ? t('agent.copied') : t('agent.copyFailed')}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    {proposal ? (
                      <ProposalCard
                        proposal={proposal}
                        activeRevision={activeRevision}
                        hasUnreconciled={hasUnreconciled}
                        onAccept={onAcceptProposal}
                        busy={decisionBusy || !connected || isRunning || starting}
                        onReview={() => onReviewProposal(proposal.proposalId)}
                        onReject={() => onRejectProposal(proposal.proposalId)}
                      />
                    ) : null}
                  </div>
                );
              })
            )}

            {pendingPermission ? (
              <div
                className="kator-chat-permission"
                role="group"
                aria-label={t('agent.permission.aria')}
              >
                <p className="kator-chat-permission__title">{t('agent.permission.title')}</p>
                <p className="kator-chat-permission__summary">{pendingPermission.summary}</p>
                <p className="kator-chat-permission__hint">
                  {t(
                    editMode === 'full'
                      ? 'agent.fullHint'
                      : editMode === 'auto'
                        ? 'agent.autoHint'
                        : 'agent.permission.hint',
                  )}
                </p>
                <div className="kator-chat-permission__actions">
                  <Button
                    size="sm"
                    variant="primary"
                    data-agent-confirm="Allows the requested agent action"
                    onClick={() => onResolvePermission?.(pendingPermission.permissionId, true)}
                  >
                    {t('agent.allow')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-agent-confirm="Declines the requested agent action"
                    onClick={() => onResolvePermission?.(pendingPermission.permissionId, false)}
                  >
                    {t('agent.permission.decline')}
                  </Button>
                </div>
              </div>
            ) : null}

            {isRunning ? (
              <div className="kator-chat-reply kator-chat-live" role="status">
                <div className="kator-chat-live__line">
                  <span className="kator-chat-live__dot" aria-hidden="true" />
                  <span>
                    {stopping
                      ? t('agent.stopping')
                      : awaitingPermission
                        ? t('agent.awaitingPermission')
                        : t('agent.working')}
                    {formatWorkedDuration(elapsedMs, locale)
                      ? ` ${formatWorkedDuration(elapsedMs, locale)!}`
                      : ''}
                    {liveTools.length > 0
                      ? ` · ${tPlural('agent.stepCount', liveTools.length)}`
                      : ''}
                  </span>
                </div>
                {latestActivity ? (
                  <WorkTrace
                    live
                    steps={liveNotes}
                    tools={liveTools}
                    summary={latestActivity}
                    usage={null}
                  />
                ) : null}
              </div>
            ) : null}

            {rpcError ? (
              <p role="alert" className="kator-chat-error">
                {rpcError}
              </p>
            ) : null}
          </div>
        </div>
        {scroll.away ? (
          <Button className="chat-latest" variant="secondary" size="sm" onClick={scroll.jump}>
            <ChevronDownIcon size={12} />
            {pendingPermission ? t('agent.permission.title') : t('agent.latest')}
          </Button>
        ) : null}
      </div>

      {showComposer ? (
        <div className="kator-chat-composer">
          <div className="kator-chat-input">
            {selectionContextLabel ? (
              <Chip
                variant="caption"
                tone="gray"
                className="kator-chat-context-pill"
                title={selectionContextLabel}
              >
                <span className="kator-chat-context-pill__label">{selectionContextLabel}</span>
              </Chip>
            ) : null}
            {attachedMedia.length > 0 ? (
              <ul className="kator-chat-attachments" aria-label={t('agent.attach.listAria')}>
                {attachedMedia.map((item) => (
                  <li
                    key={item.id}
                    className={chipClassName('bold', 'gray', 'kator-chat-attachment')}
                    title={item.name}
                  >
                    <span className="kator-chat-attachment__name">{item.name}</span>
                    <IconButton
                      aria-label={t('agent.attach.removeItem', { name: item.name })}
                      title={t('common.remove')}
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
              aria-label={t('agent.messageAria')}
              placeholder={t('agent.describeChange')}
              value={prompt}
              onChange={(e) => onPromptChange(e.target.value)}
              onKeyDown={handleComposerKeyDown}
            />
            <div className="kator-chat-input__footer">
              <Popover
                ariaLabel={t('agent.attach.button')}
                open={attachMenuOpen}
                onOpenChange={(open) => {
                  setAttachMenuOpen(open);
                  if (open) setAttachQuery('');
                }}
                triggerLabel={<PaperclipIcon size={16} />}
                triggerAriaLabel={t('agent.attach.button')}
                triggerTitle={t('agent.attach.button')}
                triggerVariant="ghost"
                triggerSize="sm"
                triggerClassName="kator-btn--icon kator-chat-attach"
                width={280}
                side="top"
                className="kator-chat-attach-popover"
              >
                {availableMedia.length === 0 ? (
                  <p className="kator-chat-model-picker__empty">{t('agent.attach.empty')}</p>
                ) : (
                  <div className="kator-chat-attach-menu">
                    <SearchField
                      ariaLabel={t('agent.attach.searchAria')}
                      size="sm"
                      value={attachQuery}
                      placeholder={t('agent.attach.searchPlaceholder')}
                      onValueChange={setAttachQuery}
                    />
                    <div
                      className="kator-chat-model-picker__list"
                      role="group"
                      aria-label={t('agent.attach.groupAria')}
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
                        <p className="kator-chat-model-picker__empty">
                          {t('agent.attach.noMatches')}
                        </p>
                      ) : null}
                    </div>
                  </div>
                )}
              </Popover>
              {provider ? (
                <ModelPicker
                  editMode={editMode}
                  onEditModeChange={onEditModeChange}
                  provider={provider}
                  isRunning={isRunning || starting || decisionBusy}
                  providerOptions={providerOptions}
                  model={model}
                  modelOptions={modelOptions}
                  reasoningEffort={reasoningEffort}
                  onProviderChange={onProviderChange}
                  onModelChange={onModelChange}
                  onReasoningChange={onReasoningChange}
                  onOpenAgentSettings={onOpenAgentSettings}
                />
              ) : null}
              {isRunning ? (
                <IconButton
                  aria-label={t('agent.stopAria')}
                  title={t('agent.stop')}
                  variant="secondary"
                  size="md"
                  className="kator-chat-send kator-chat-stop"
                  data-agent-confirm="Stops the running turn"
                  disabled={stopping}
                  onClick={async () => {
                    setStopping(true);
                    try {
                      await onCancelSession();
                    } finally {
                      setStopping(false);
                    }
                  }}
                >
                  <StopIcon size={16} />
                </IconButton>
              ) : (
                <IconButton
                  aria-label={t('agent.send')}
                  title={t('agent.sendTitle')}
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

export function ModelPicker({
  editMode = 'propose',
  onEditModeChange,
  provider,
  settingsRow = false,
  isRunning,
  hint,
  providerOptions,
  model,
  modelOptions,
  reasoningEffort,
  onProviderChange,
  onModelChange,
  onReasoningChange,
  onOpenAgentSettings,
}: Pick<
  AgentChatPanelProps,
  | 'editMode'
  | 'onEditModeChange'
  | 'providerOptions'
  | 'model'
  | 'modelOptions'
  | 'reasoningEffort'
  | 'onProviderChange'
  | 'onModelChange'
  | 'onReasoningChange'
  | 'onOpenAgentSettings'
> & {
  provider: ProviderKind;
  isRunning: boolean;
  hint?: string;
  /** Shown as a settings row value, with the same arrow as the rows around it. */
  settingsRow?: boolean;
}) {
  const { t } = useI18n();
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelDraft, setModelDraft] = useState(model);
  const [modelQuery, setModelQuery] = useState('');
  const [customModelOpen, setCustomModelOpen] = useState(false);
  const providerLabel = (kind: ProviderKind | null | undefined): string =>
    providerOptions.find((option) => option.value === kind)?.label ?? kind ?? 'agent';
  const catalogModels = modelOptions ?? [];
  const hasCatalog = catalogModels.length > 0;
  const selectedModel = catalogModels.find((option) => option.id === model) ?? null;
  const modelDisplayLabel = selectedModel?.label ?? (model || t('agent.model.default'));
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
  const modelTriggerAriaLabel = hasCatalog
    ? activeReasoningLabel
      ? t('agent.model.triggerWithReasoning', {
          model: modelDisplayLabel,
          reasoning: activeReasoningLabel,
        })
      : t('agent.model.trigger', { model: modelDisplayLabel })
    : model
      ? t('agent.model.trigger', { model })
      : t('agent.model.triggerDefault');

  // Follow the chosen model while the picker is closed; leave an open draft alone.
  useEffect(() => {
    if (!modelMenuOpen) setModelDraft(model);
  }, [model, modelMenuOpen]);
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

  return (
    <div className="kator-chat-model-slot">
      <Popover
        ariaLabel={t('agent.model.menuAria')}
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
            <ProviderIcon provider={provider} size={14} className="kator-chat-model__icon" />
            <span className="kator-chat-model__value">
              {hasCatalog || model ? modelDisplayLabel : providerLabel(provider)}
            </span>
            {editMode !== 'propose' ? (
              <span className="kator-chat-model__mode">
                {t(editMode === 'full' ? 'agent.fullAccess' : 'agent.autoEdit')}
              </span>
            ) : hasCatalog && activeReasoningLabel ? (
              <span className="kator-chat-model__reasoning">{activeReasoningLabel}</span>
            ) : null}
            {settingsRow ? (
              <ChevronDownIcon size={16} className="kator-chat-model__chevron" />
            ) : hint ? (
              <ChevronDownIcon size={12} />
            ) : null}
          </>
        }
        triggerAriaLabel={
          editMode !== 'propose'
            ? modelTriggerAriaLabel +
              ', ' +
              t(editMode === 'full' ? 'agent.fullAccess' : 'agent.autoEdit')
            : modelTriggerAriaLabel
        }
        triggerTitle={
          hasCatalog
            ? t('agent.model.chooseAll', { provider: providerLabel(provider) })
            : model
              ? t('agent.model.changeProviderOrModel', {
                  provider: providerLabel(provider),
                })
              : t('agent.model.usingDefault', { provider: providerLabel(provider) })
        }
        triggerVariant="ghost"
        triggerSize="sm"
        triggerClassName={`kator-chat-model${model ? ' kator-chat-model--set' : ''}${settingsRow ? ' kator-chat-model--row' : ''}`}
        triggerDisabled={isRunning}
        width={hasCatalog ? 540 : 340}
        align="end"
        side="top"
        className="kator-chat-model-popover"
      >
        {onEditModeChange && (
          <EditModePicker mode={editMode} onChange={onEditModeChange} disabled={isRunning} />
        )}
        <div className="kator-chat-model-layout">
          <div className="kator-chat-model-rail" role="group" aria-label={t('agent.providerAria')}>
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
                    ariaLabel={t('agent.model.searchAria')}
                    size="sm"
                    value={modelQuery}
                    placeholder={t('agent.model.searchPlaceholder')}
                    onValueChange={setModelQuery}
                  />
                  <div
                    className="kator-chat-model-picker__list"
                    role="group"
                    aria-label={t('agent.model.listAria')}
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
                        title={
                          option.description
                            ? `${option.label} (${option.description})`
                            : option.label
                        }
                        onClick={() => onModelChange(option.id)}
                      >
                        <ProviderIcon provider={provider} size={16} />
                        <span className="kator-chat-model-row__label">{option.label}</span>
                        {option.id === model ? (
                          <CheckIcon size={12} className="kator-chat-model-row__check" />
                        ) : null}
                      </button>
                    ))}
                    {filteredModels.length === 0 && (selectedModel || !model) ? (
                      <p className="kator-chat-model-picker__empty">{t('agent.model.noMatches')}</p>
                    ) : null}
                  </div>
                  {customModelOpen ? (
                    <form className="kator-chat-model-custom" onSubmit={applyModel}>
                      <Input
                        ariaLabel={t('agent.model.nameAria')}
                        size="sm"
                        value={modelDraft}
                        placeholder={t('agent.model.namePlaceholder')}
                        onValueChange={setModelDraft}
                      />
                      <div className="kator-row">
                        <Button
                          type="submit"
                          size="sm"
                          variant="primary"
                          disabled={!modelDraft.trim() || modelDraft.trim() === model}
                        >
                          {t('agent.model.use')}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setCustomModelOpen(false)}
                        >
                          {t('common.cancel')}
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
                      {t('agent.model.custom')}
                    </button>
                  )}
                </div>
                <div className="kator-chat-model-picker__reasoning">
                  <div className="kator-chat-model-picker__heading">
                    <span>{t('agent.reasoning')}</span>
                    <span className="kator-chat-model-picker__heading-model">
                      {modelDisplayLabel}
                    </span>
                  </div>
                  {catalogReasoningOptions.length > 0 ? (
                    <div
                      className="kator-chat-model-picker__list"
                      role="group"
                      aria-label={t('agent.reasoning')}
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
                          <span className="kator-chat-model-reasoning__label">{option.label}</span>
                          {option.id === activeReasoning ? (
                            <CheckIcon size={12} className="kator-chat-model-row__check" />
                          ) : null}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="kator-chat-model-picker__empty">{t('agent.model.noReasoning')}</p>
                  )}
                </div>
              </div>
              <div className="kator-chat-model-picker__footer">
                <p className="kator-chat-model-picker__hint">
                  {hint ?? t('agent.model.destination', { provider: providerLabel(provider) })}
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
                    {t('agent.model.moreInSettings')}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="kator-chat-model-menu">
              <div className="kator-chat-model-menu__header">
                <span className="kator-chat-model-menu__title">{t('settings.agents.model')}</span>
                <span className="kator-chat-model-menu__provider">{providerLabel(provider)}</span>
              </div>
              <div
                className="kator-chat-model-options"
                role="group"
                aria-label={t('settings.agents.model')}
              >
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
                      {t('agent.model.providerDefault')}
                    </span>
                    <span className="kator-chat-model-option__desc">
                      {t('agent.model.letChoose', {
                        provider: providerLabel(provider),
                      })}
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
                        {t('agent.model.current')}
                      </span>
                    </span>
                  </button>
                ) : null}
              </div>
              <form className="kator-chat-model-form" onSubmit={applyModel}>
                <label className="kator-field">
                  <span className="kator-settings__row-label">
                    {model ? t('agent.model.change') : t('agent.model.custom')}
                  </span>
                  <Input
                    ariaLabel={t('agent.model.nameAria')}
                    size="sm"
                    value={modelDraft}
                    placeholder={t('agent.model.namePlaceholder')}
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
                    {t('agent.model.use')}
                  </Button>
                </div>
              </form>
              <p className="kator-chat-model__hint">
                {hint ??
                  t('agent.model.destinationKeepsSession', {
                    provider: providerLabel(provider),
                  })}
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
                    {t('agent.model.moreInSettings')}
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </Popover>
    </div>
  );
}
