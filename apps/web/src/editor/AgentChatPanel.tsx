import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type {
  AgentEventRecord,
  AgentUsageMetrics,
  ProposalRecord,
  ProviderKind,
} from '@kator/contracts';
import type { SessionSnapshotResponse } from '../agent-client.js';
import {
  formatLocalizedDuration,
  translate,
  translatePlural,
  useI18n,
  type SupportedLocale,
} from '../i18n/index.js';
import { ArrowRightIcon, ArrowUpIcon, CheckIcon, ChevronDownIcon, StopIcon } from '../ui/icons.js';
import { Button, IconButton, Select, StatusBadge, type SelectOption } from '../ui/primitives.js';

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
export function turnReply(
  input: {
    readonly status: string;
    readonly errorMessage?: string | null | undefined;
    readonly completionText: string;
    readonly notes: readonly string[];
  },
  locale: SupportedLocale = 'en',
): { readonly text: string; readonly failed: boolean } {
  if (input.status === 'failed') {
    return { text: input.errorMessage || translate(locale, 'agent.turnFailed'), failed: true };
  }
  const fallback =
    input.status === 'cancelled'
      ? translate(locale, 'agent.sessionCancelled')
      : translate(locale, 'agent.turnCompleted');
  return {
    text: input.completionText || input.notes[input.notes.length - 1] || fallback,
    failed: false,
  };
}

export interface AgentChatPanelProps {
  /** Opens the Settings -> Agents tab for server connection and model configuration. */
  readonly onOpenConnectionSettings?: (() => void) | undefined;
  readonly settingsOpen?: boolean | undefined;
  readonly onSettingsOpenChange?: ((open: boolean) => void) | undefined;
  readonly providerOptions: readonly SelectOption<ProviderKind>[];
  readonly provider: ProviderKind | null;
  readonly model: string;
  readonly prompt: string;
  readonly consentGranted: boolean;
  readonly selectionContextLabel?: string | null | undefined;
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

/** What the provider receives once the user allows it; shown before the first message. */
const CONSENT_TEXT_KEYS: Record<
  ProviderKind,
  'agent.consent.mock' | 'agent.consent.codex' | 'agent.consent.claude'
> = {
  mock: 'agent.consent.mock',
  codex: 'agent.consent.codex',
  claude: 'agent.consent.claude',
};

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

function formatUsage(usage: AgentUsageMetrics, locale: SupportedLocale): string {
  if (!usage.available) return translate(locale, 'agent.usageUnavailable');
  const na = translate(locale, 'agent.usageTokenNA');
  const fmt = (n: number | null | undefined) => (typeof n === 'number' ? String(n) : na);
  return translate(locale, 'agent.usageSummary', {
    input: fmt(usage.inputTokens),
    output: fmt(usage.outputTokens),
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
  onReview,
  onReject,
}: {
  readonly proposal: ProposalRecord;
  readonly activeRevision: string;
  readonly hasUnreconciled: boolean;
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

  return (
    <section className="kator-chat-proposal" aria-label={t('agent.proposedEdit')}>
      <div className="kator-chat-proposal__head">
        <strong>{t('agent.proposedEdit')}</strong>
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
          label={t(PROPOSAL_STATUS_KEYS[status])}
        />
      </div>
      {proposal.status === 'invalid' ? (
        <p className="kator-chat-proposal__note">{invalidReason(proposal, locale)}</p>
      ) : (
        <p className="kator-chat-proposal__summary">
          {t('agent.proposalSummary', {
            clips: tPlural('agent.clipCount', clipCount),
            length: describeLengthChange(proposal.diff.deltaSeconds, locale),
            warnings: warnings > 0 ? ` · ${tPlural('agent.warningCount', warnings)}` : '',
            repairs: repairs > 0 ? ` · ${tPlural('agent.repairCount', repairs)}` : '',
          })}
        </p>
      )}
      {blocked ? <p className="kator-chat-proposal__note">{blocked}</p> : null}
      {proposal.status === 'reviewable' ? (
        <div className="kator-chat-proposal__actions">
          <Button size="sm" variant="primary" onClick={onReview}>
            {t('agent.reviewChanges')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            data-agent-confirm="Rejects the staged proposal"
            onClick={onReject}
          >
            {t('review.reject')}
          </Button>
        </div>
      ) : null}
      <p className="kator-chat-proposal__meta">
        {t('agent.basedOn', { revision: proposal.baseRevision })}
      </p>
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
                <CheckIcon size={12} className="kator-chat-trace__done" />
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

export function AgentChatPanel({
  onOpenConnectionSettings,
  onSettingsOpenChange,
  providerOptions,
  provider,
  model,
  prompt,
  consentGranted,
  selectionContextLabel,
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
  onServerUrlChange: _onServerUrlChange,
  onProjectIdChange: _onProjectIdChange,
  onTokenChange: _onTokenChange,
  onRefreshProject: _onRefreshProject,
  onSendMessage,
  onCancelSession,
  onNewChat,
  onReviewProposal,
  onRejectProposal,
}: AgentChatPanelProps) {
  const { locale, t, tPlural } = useI18n();
  const [elapsedMs, setElapsedMs] = useState(0);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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
      <div className="kator-chat-thread" role="log" aria-label={t('agent.chatAria')}>
        {messages.length === 0 && !isRunning ? (
          <div className="kator-chat-empty">
            {connectionReady ? (
              <>
                <h2 className="kator-chat-empty__title">
                  {provider ? t('agent.emptyTitle') : t('agent.noProviders')}
                </h2>
                {provider ? (
                  <>
                    <p>{t('agent.emptyDesc')}</p>
                    <div className="kator-chat-suggestions">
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
                            <ArrowRightIcon size={12} className="kator-chat-suggestion__arrow" />
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <p>{t('agent.manualEditFallback')}</p>
                )}
              </>
            ) : (
              <>
                <p>{t('agent.notConnectedProject')}</p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    if (onOpenConnectionSettings) onOpenConnectionSettings();
                    else onSettingsOpenChange?.(true);
                  }}
                >
                  {t('agent.connectionSettings')}
                </Button>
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
                    summary={formatWorkedSummary(msg.durationMs, stepCount, locale)}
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
                {awaitingPermission ? t('agent.awaitingPermission') : t('agent.working')}
                {formatWorkedDuration(elapsedMs, locale)
                  ? ` ${formatWorkedDuration(elapsedMs, locale)!}`
                  : ''}
                {liveTools.length > 0 ? ` · ${tPlural('agent.stepCount', liveTools.length)}` : ''}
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
            <div
              className="kator-chat-input__consent"
              role="group"
              aria-label={t('agent.permissionAria')}
            >
              <p>{t(CONSENT_TEXT_KEYS[provider])}</p>
              <Button
                size="sm"
                variant="ghost"
                data-agent-confirm="Allows sending project context to the selected agent provider"
                onClick={() => onConsentChange(true)}
              >
                {t('agent.allow')}
              </Button>
            </div>
          ) : null}
          {selectionContextLabel ? (
            <div className="kator-chat-context-pill" title={selectionContextLabel}>
              {selectionContextLabel}
            </div>
          ) : null}
          <textarea
            ref={textareaRef}
            className="kator-chat-textarea"
            rows={1}
            aria-label={t('agent.messageAria')}
            placeholder={
              !connectionReady
                ? t('agent.connectFirst')
                : provider
                  ? t('agent.describeChange')
                  : t('agent.noProviders')
            }
            disabled={!connectionReady || !provider}
            value={prompt}
            onChange={(e) => onPromptChange(e.target.value)}
            onKeyDown={handleComposerKeyDown}
          />
          <div className="kator-chat-input__footer">
            {provider ? (
              <Select
                ariaLabel={t('agent.providerAria')}
                size="sm"
                placement="top"
                className="kator-chat-provider"
                value={provider}
                options={providerOptions}
                disabled={isRunning}
                onChange={onProviderChange}
              />
            ) : null}
            <span className="kator-chat-input__model" title={t('agent.modelTooltip')}>
              {provider ? model || t('agent.setModelHint') : ''}
            </span>
            {isRunning ? (
              <IconButton
                aria-label={t('agent.stopAria')}
                title={t('agent.stop')}
                variant="secondary"
                className="kator-chat-send"
                onClick={onCancelSession}
              >
                <StopIcon size={16} />
              </IconButton>
            ) : (
              <IconButton
                aria-label={t('agent.send')}
                title={t('agent.sendTitle')}
                variant="primary"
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
    </div>
  );
}
