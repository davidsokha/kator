import { summarizeCalls, ToolIcon, toolLabel } from './agent-tools.js';
import { buildTurnActivity, type TurnActivity } from './turn-activity.js';
import { ChatMediaThumb, type AttachableMedia, type ChatMediaRef } from './ChatMedia.js';
import { AgentExportCard } from './AgentExportCard.js';
import type { ExportState } from './ExportDialog.js';
import { EditModeMenu } from './EditModePicker.js';
import type { EditMode } from './auto-edit.js';
import { ChatMarkdown, closeMarkdown } from './ChatMarkdown.js';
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
  type ReactNode,
} from 'react';
import type {
  AgentEventRecord,
  AgentUsageMetrics,
  ChatHandoffReceipt,
  DiagnosticEntry,
  LocalTaskStatus,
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
  AlertTriangleIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  CopyIcon,
  FilmIcon,
  LightningIcon,
  PaperclipIcon,
  PlusIcon,
  ProviderIcon,
  ScissorsIcon,
  StopIcon,
} from '../ui/icons.js';
import type { StarterTone } from './StartStarters.js';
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

export interface ChatTurnMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  /** Project media sent along with a message of the person. */
  readonly media?: readonly ChatMediaRef[];
  /** What the agent said and did on the way to `text`. */
  readonly activity?: readonly TurnActivity[];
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
  // What was said before a stop is kept with the work; as the reply it would look finished.
  if (input.status === 'cancelled') {
    return { text: '', failed: false, notice: 'agent.sessionCancelled' };
  }
  const text = failed
    ? (input.errorMessage ?? '')
    : input.completionText || input.notes[input.notes.length - 1] || '';
  if (text.trim()) return { text, failed };
  return { text: '', failed, notice: failed ? 'agent.turnFailed' : 'agent.turnWithoutReply' };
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
  /** The export this chat's agent started. */
  readonly agentExport?: ExportState | undefined;
  readonly onCancelExport?: (() => void) | undefined;
  /** The edit whose acceptance starts the export the agent asked for. */
  readonly queuedExportProposalId?: string | undefined;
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
  /** Media chosen for the message being written. */
  readonly attachedIds?: readonly string[];
  readonly onAttachedChange?: ((ids: readonly string[]) => void) | undefined;
  /** Clip names by ID, to say which clips an edit changes. */
  readonly clipNames?: ReadonlyMap<string, string> | undefined;
  readonly connected: boolean;
  readonly activeRevision: string;
  readonly hasUnreconciled: boolean;
  readonly sessionSnap: SessionSnapshotResponse | null;
  readonly proposals: readonly ProposalRecord[];
  /** The edit Kator is applying by itself. It needs no answer, so it has no card yet. */
  readonly applyingProposalId?: string | undefined;
  readonly messages: readonly ChatTurnMessage[];
  readonly liveEvents: readonly AgentEventRecord[];
  /** Shared server-backed local task list for real progress on ASR/OCR/TTS/separation tools. */
  readonly activeLocalTasks?: readonly LocalTaskStatus[] | undefined;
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
  readonly onSendMessage: (options?: { readonly refiningProposalId?: string }) => void;
  /** Written while the agent works, waiting for the turn to end. */
  readonly queuedMessage?:
    | {
        readonly text: string;
        readonly media: readonly ChatMediaRef[];
        readonly steering?: boolean | undefined;
      }
    | null
    | undefined;
  /** Puts the waiting message back in the composer. */
  readonly onEditQueued?: (() => void) | undefined;
  /** Interrupts the running turn and sends the queued message immediately to redirect the agent. */
  readonly onSteerQueued?: (() => void) | undefined;
  /** Sends the last message again after a failed turn. */
  readonly onRetry?: (() => void) | undefined;
  /** Asks for an edit again that was proposed for an earlier state of the project. */
  readonly onProposeAgain?: ((proposal: ProposalRecord) => void) | undefined;
  readonly onCancelSession: () => void | Promise<void>;
  /** Set when this chat is only shown to read, as the agent works in another one. */
  readonly elsewhere?:
    { readonly needsPermission: boolean; readonly onReturn: () => void } | undefined;
  readonly onApproveProposal?: ((proposalId: string) => void) | undefined;
  readonly onAcceptProposal?: (proposal: ProposalRecord) => void;
  readonly editMode?: EditMode;
  readonly onEditModeChange?: ((mode: EditMode) => void) | undefined;
  readonly decisionBusy?: boolean;
  /** Applied proposal ID currently at the top of the guarded undo stack. */
  readonly undoableProposalId?: string | undefined;
  readonly onUndoApplied?: (() => void) | undefined;
  readonly onReviewProposal: (proposalId: string) => void;
  readonly onRejectProposal: (proposalId: string) => void;
}

const SUGGESTIONS: readonly {
  readonly key: 'agent.suggestion.reel' | 'agent.suggestion.intro' | 'agent.suggestion.cut15';
  readonly tone: StarterTone;
  readonly icon: typeof FilmIcon;
}[] = [
  { key: 'agent.suggestion.reel', tone: 'video', icon: FilmIcon },
  { key: 'agent.suggestion.intro', tone: 'audio', icon: ScissorsIcon },
  { key: 'agent.suggestion.cut15', tone: 'captions', icon: LightningIcon },
];

const COMPOSER_MAX_HEIGHT_PX = 160;

/** "41s", "3m 06s"; null when the duration is unknown, so nothing is shown instead of 0. */
export function formatWorkedDuration(
  ms: number | undefined,
  locale: SupportedLocale = 'en',
): string | null {
  return formatLocalizedDuration(locale, ms);
}

/** "Working for 12s" and "Worked for 12s"; the time is left out while it rounds to nothing. */
export function formatWorkTitle(
  phase: 'working' | 'worked',
  durationMs: number | undefined,
  locale: SupportedLocale = 'en',
): string {
  const duration =
    durationMs !== undefined && durationMs >= 500 ? formatWorkedDuration(durationMs, locale) : null;
  return duration
    ? translate(locale, `agent.${phase}For`, { duration })
    : translate(locale, `agent.${phase}`);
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
  | 'review.status.superseded'
> = {
  draft: 'review.status.draft',
  invalid: 'agent.proposalStatus.invalid',
  reviewable: 'review.status.reviewable',
  applied: 'review.status.applied',
  rejected: 'review.status.rejected',
  stale: 'review.status.stale',
  superseded: 'review.status.superseded',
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

function diagnosticText(diagnostic: DiagnosticEntry, locale: SupportedLocale): string {
  const key = DIAGNOSTIC_KEY_MAP[diagnostic.code as keyof typeof DIAGNOSTIC_KEY_MAP];
  return key ? translate(locale, key) : diagnostic.message;
}

/** Why an invalid proposal cannot be applied, from its first diagnostic. */
function invalidReason(proposal: ProposalRecord, locale: SupportedLocale): string {
  const first = proposal.diff.diagnostics[0];
  if (!first) return translate(locale, 'agent.cannotApply');
  return translate(locale, 'agent.cannotApplyReason', { reason: diagnosticText(first, locale) });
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

const MAX_NAMED_CLIPS = 3;

function ProposalCard({
  clipNames,
  proposal,
  activeRevision,
  hasUnreconciled,
  editMode,
  exportQueued,
  onAccept,
  busy,
  onUndo,
  onReview,
  onReject,
  onProposeAgain,
}: {
  readonly clipNames: ReadonlyMap<string, string> | undefined;
  readonly proposal: ProposalRecord;
  readonly activeRevision: string;
  readonly hasUnreconciled: boolean;
  readonly editMode: EditMode;
  readonly exportQueued: boolean;
  readonly onAccept: ((proposal: ProposalRecord) => void) | undefined;
  readonly busy: boolean;
  readonly onUndo?: (() => void) | undefined;
  readonly onReview: () => void;
  readonly onReject: () => void;
  readonly onProposeAgain: (() => void) | undefined;
}) {
  const { locale, t, tPlural } = useI18n();
  const clipCount = proposal.diff.affectedClipIds.length;
  const names = [...new Set(proposal.diff.affectedClipIds.map((id) => clipNames?.get(id) ?? ''))];
  const isRepair = (d: DiagnosticEntry) => d.code === 'REPAIR_APPLIED' || d.severity === 'info';
  const warned = proposal.diff.diagnostics.filter((d) => !isRepair(d));
  const warnings = warned.length;
  const repairs = proposal.diff.diagnostics.length - warnings;
  const blocked = blockedReason(proposal, activeRevision, hasUnreconciled, locale);
  const status = proposal.status === 'reviewable' && blocked ? 'stale' : proposal.status;

  const summary = t('agent.proposalSummary', {
    clips:
      names.length > 0 && names.length <= MAX_NAMED_CLIPS && names.every(Boolean)
        ? names.join(', ')
        : tPlural('agent.clipCount', clipCount),
    length: describeLengthChange(proposal.diff.deltaSeconds, locale),
    warnings: warnings > 0 ? ' · ' + tPlural('agent.warningCount', warnings) : '',
    repairs: repairs > 0 ? ' · ' + tPlural('agent.repairCount', repairs) : '',
  });
  const quickAccept = onAccept && !blocked && warnings === 0;
  const proposeAgain = status === 'stale' && !hasUnreconciled ? onProposeAgain : undefined;
  const reviewButton = (
    <Button
      size="sm"
      variant={quickAccept || proposeAgain ? 'ghost' : 'primary'}
      onClick={onReview}
    >
      {t('agent.reviewChanges')}
    </Button>
  );
  if (status === 'applied' || status === 'rejected' || status === 'superseded') {
    const showStatusBadge = status !== 'applied' || editMode === 'propose';
    return (
      <details className="chat-receipt">
        <summary>
          {showStatusBadge ? (
            <StatusBadge
              tone={status === 'applied' ? 'success' : 'neutral'}
              label={t(PROPOSAL_STATUS_KEYS[status])}
            />
          ) : null}
          {tPlural('agent.clipCount', clipCount)}
          {status === 'applied' && warnings > 0
            ? ` · ${tPlural('agent.warningCount', warnings)}`
            : null}
          <ChevronDownIcon size={12} />
        </summary>
        <p>{summary}</p>
        {status === 'applied'
          ? warned.map((d, index) => <p key={index}>{diagnosticText(d, locale)}</p>)
          : null}
        <p>{t('agent.basedOn', { revision: proposal.baseRevision })}</p>
        {status === 'applied' && onUndo ? (
          <div className="kator-chat-proposal__actions">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              data-agent-confirm="Reverses the last edit and creates a new project revision"
              onClick={onUndo}
            >
              {t('header.undo')}
            </Button>
          </div>
        ) : null}
      </details>
    );
  }
  return (
    <section className="kator-chat-proposal" aria-label={t('agent.proposedEdit')}>
      <div className="kator-chat-proposal__head">
        <strong>{proposal.summary || t('agent.proposedEdit')}</strong>
        {status === 'reviewable' ? null : (
          <StatusBadge
            tone={status === 'stale' || status === 'invalid' ? 'warning' : 'neutral'}
            label={t(PROPOSAL_STATUS_KEYS[status])}
          />
        )}
      </div>
      {proposal.status === 'invalid' ? (
        <p className="kator-chat-proposal__note">{invalidReason(proposal, locale)}</p>
      ) : (
        <p className="kator-chat-proposal__summary">{summary}</p>
      )}
      {blocked ? <p className="kator-chat-proposal__note">{blocked}</p> : null}
      {exportQueued && status === 'reviewable' ? (
        <p className="kator-chat-proposal__summary" role="status">
          {t('agent.exportQueued')}
        </p>
      ) : null}
      {proposal.status === 'reviewable' || proposeAgain ? (
        <div className="kator-chat-proposal__actions">
          {proposeAgain ? (
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              data-agent-confirm="Asks the agent to propose this edit again"
              onClick={proposeAgain}
            >
              {t('agent.proposeAgain')}
            </Button>
          ) : null}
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
          {quickAccept || proposeAgain ? null : reviewButton}
          {proposal.status === 'reviewable' ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              data-agent-confirm="Rejects the staged proposal"
              onClick={onReject}
            >
              {t('review.reject')}
            </Button>
          ) : null}
          {proposal.status === 'reviewable' && (quickAccept || proposeAgain) ? reviewButton : null}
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

function ActivityRow({
  icon,
  children,
}: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="kator-chat-work__row">
      {icon}
      {children}
    </div>
  );
}

/** What the agent said and did, in order. Actions still running are left to the live line. */
function ActivityBlocks({ activity }: { readonly activity: readonly TurnActivity[] }) {
  const { locale } = useI18n();
  return activity.map((block) => {
    if (block.kind === 'note') {
      return (
        <div key={block.seq} className="kator-chat-work__note">
          <ChatMarkdown text={block.text} />
        </div>
      );
    }
    const finished = block.calls.filter((call) => call.state !== 'running');
    if (finished.length === 0) return null;
    const undetailed = finished.filter(
      (call) => !(typeof call.detail === 'string' && call.detail.length > 0),
    );
    const detailed = finished.filter(
      (call) => typeof call.detail === 'string' && call.detail.length > 0,
    );
    const summary = summarizeCalls(undetailed, locale);

    // Group detailed calls by (tool name + failed state) so repeated guide/clip calls collapse to one row.
    const groupedDetailed: {
      readonly key: number;
      readonly name: (typeof detailed)[number]['name'];
      readonly failed: boolean;
      readonly details: string[];
    }[] = [];
    for (const call of detailed) {
      const failed = call.state === 'failed';
      const existing = groupedDetailed.find((g) => g.name === call.name && g.failed === failed);
      if (existing) {
        if (!existing.details.includes(call.detail!)) existing.details.push(call.detail!);
      } else {
        groupedDetailed.push({
          key: call.seq,
          name: call.name,
          failed,
          details: [call.detail!],
        });
      }
    }

    const rows = [
      ...(summary
        ? [
            <ActivityRow key="summary" icon={summary.icon}>
              <span>{summary.text}</span>
            </ActivityRow>,
          ]
        : []),
      ...groupedDetailed.map((group) => {
        const countTag = group.details.length > 1 ? ` ×${String(group.details.length)}` : '';
        const detailList = group.details.join(', ');
        return (
          <ActivityRow
            key={group.key}
            icon={group.failed ? <AlertTriangleIcon size={14} /> : <ToolIcon name={group.name} />}
          >
            <span>
              {group.failed
                ? translate(locale, 'agent.toolFailed', {
                    action: `${toolLabel(group.name, 'now', locale)}${countTag} · ${detailList}`,
                  })
                : `${toolLabel(group.name, 'past', locale)}${countTag} · ${detailList}`}
            </span>
          </ActivityRow>
        );
      }),
    ];

    if (rows.length === 0) return null;
    if (rows.length <= 2) {
      return (
        <div key={block.seq} className="kator-chat-work__steps">
          {rows}
        </div>
      );
    }
    const groupSummary = summarizeCalls(finished, locale);
    return (
      <details key={block.seq} className="kator-chat-step-group">
        <summary className="kator-chat-step-group__summary">
          {groupSummary ? (
            <span className="kator-chat-activity__icon" aria-hidden="true">
              {groupSummary.icon}
            </span>
          ) : null}
          <span className="kator-chat-step-group__label">
            {`${String(finished.length)} steps`}
          </span>
          <ChevronDownIcon size={12} className="kator-chat-trace__chevron" />
        </summary>
        <div className="kator-chat-work__steps kator-chat-step-group__body">{rows}</div>
      </details>
    );
  });
}

/** The finished turn's work, folded behind how long it took. */
function WorkTrace({
  activity,
  durationMs,
  usage,
  open,
}: {
  /** Shown opened, for a stopped turn whose words are only here. */
  readonly open: boolean;
  readonly activity: readonly TurnActivity[];
  readonly durationMs: number | undefined;
  readonly usage: string | null;
}) {
  const { locale } = useI18n();
  return (
    <details className="kator-chat-trace" open={open}>
      <summary className="kator-chat-trace__summary">
        <span>{formatWorkTitle('worked', durationMs, locale)}</span>
        <ChevronDownIcon size={12} className="kator-chat-trace__chevron" />
      </summary>
      <div className="kator-chat-trace__body">
        <ActivityBlocks activity={activity} />
        {usage ? <p className="kator-chat-trace__usage">{usage}</p> : null}
      </div>
    </details>
  );
}

const WRITING_PAUSE_MS = 1200;

function matchingTaskProgress(
  toolName: string,
  tasks: readonly LocalTaskStatus[] | undefined,
): number | null {
  if (!tasks || tasks.length === 0) return null;
  const kinds: readonly LocalTaskStatus['kind'][] =
    toolName === 'transcribe_asset'
      ? ['asr']
      : toolName === 'ocr_subtitles' || toolName === 'sample_ocr'
        ? ['ocr']
        : toolName === 'make_speech' || toolName === 'dub_clip'
          ? ['tts', 'separation']
          : [];
  if (kinds.length === 0) return null;
  const active = tasks.find((task) => task.state === 'running' && kinds.includes(task.kind));
  return active && typeof active.progress === 'number' && Number.isFinite(active.progress)
    ? Math.max(0, Math.min(100, Math.round(active.progress * 100)))
    : null;
}

/** The turn in progress. The last line says what is happening now, and light passes over it. */
function LiveWork({
  events,
  activeLocalTasks,
  startedAtMs,
  waiting,
}: {
  readonly events: readonly AgentEventRecord[];
  readonly activeLocalTasks?: readonly LocalTaskStatus[] | undefined;
  readonly startedAtMs: number | null;
  /** Shown in place of the work when the agent is stopping or needs the person. */
  readonly waiting: string | null;
}) {
  const { locale, t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const lastSeq = events.at(-1)?.seq;
  const [quiet, setQuiet] = useState(true);
  useEffect(() => {
    setQuiet(false);
    const timer = window.setTimeout(() => setQuiet(true), WRITING_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [lastSeq]);
  const activity = buildTurnActivity(events);
  const last = activity.at(-1);
  // While words are arriving they are the progress; Thinking returns once they stop.
  const writing = last?.kind === 'note' && !quiet;
  const shown =
    last?.kind === 'note'
      ? [...activity.slice(0, -1), { ...last, text: closeMarkdown(last.text) }]
      : activity;
  const running = activity
    .flatMap((block) => (block.kind === 'tools' ? block.calls : []))
    .filter(({ state }) => state === 'running')
    .at(-1);
  const progressPct = running ? matchingTaskProgress(running.name, activeLocalTasks) : null;
  const currentParts = running
    ? [
        toolLabel(running.name, 'now', locale),
        running.detail,
        progressPct !== null ? `${String(progressPct)}%` : undefined,
      ].filter(Boolean)
    : [];
  const current = currentParts.length > 0 ? currentParts.join(' · ') : t('agent.thinking');
  const elapsedMs = startedAtMs === null ? undefined : Math.max(0, now - startedAtMs);
  return (
    <div className="kator-chat-reply kator-chat-work">
      <p className="kator-chat-work__title">
        {waiting ?? formatWorkTitle('working', elapsedMs, locale)}
      </p>
      <ActivityBlocks activity={shown} />
      {waiting || (writing && !running) ? null : (
        <div aria-hidden="true">
          <ActivityRow icon={running ? <ToolIcon name={running.name} /> : <BrainIcon size={14} />}>
            <span className="kator-chat-work__now" data-text={current}>
              {current}
            </span>
          </ActivityRow>
        </div>
      )}
      <span className="kator-sr-only" role="status">
        {waiting ?? current}
      </span>
    </div>
  );
}

/** The media sent with a message. Media removed from the project keeps its name. */
function SentMedia({
  media,
  options,
}: {
  readonly media: readonly ChatMediaRef[];
  readonly options: readonly AttachableMedia[];
}) {
  const { t } = useI18n();
  if (media.length === 0) return null;
  return (
    <ul className="kator-chat-sent-media" aria-label={t('agent.attach.listAria')}>
      {media.map((ref) => (
        <li key={ref.id} title={ref.name}>
          <ChatMediaThumb item={options.find(({ id }) => id === ref.id) ?? ref} />
          <span className="kator-chat-attachment__name">{ref.name}</span>
        </li>
      ))}
    </ul>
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
  agentExport,
  onCancelExport,
  queuedExportProposalId,
  providerOptions,
  provider,
  model,
  modelOptions,
  reasoningEffort,
  prompt,
  selectionContextLabel,
  mediaOptions,
  attachedIds = [],
  onAttachedChange,
  clipNames,
  connected,
  activeRevision,
  hasUnreconciled,
  sessionSnap,
  proposals,
  applyingProposalId,
  messages,
  liveEvents,
  activeLocalTasks,
  turnStartedAtMs,
  rpcError,
  onProviderChange,
  onModelChange,
  onReasoningChange,
  onPromptChange,
  onRefreshProject: _onRefreshProject,
  onSendMessage,
  queuedMessage,
  onEditQueued,
  onSteerQueued,
  onRetry,
  onProposeAgain,
  onCancelSession,
  elsewhere,
  onAcceptProposal,
  editMode = 'propose',
  onEditModeChange,
  decisionBusy = false,
  undoableProposalId,
  onUndoApplied,
  onReviewProposal,
  onRejectProposal,
  allProvidersDisabled,
}: AgentChatPanelProps) {
  const { locale, t, tPlural } = useI18n();
  const [stopping, setStopping] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [attachQuery, setAttachQuery] = useState('');
  const [copyState, setCopyState] = useState<{ id: string; ok: boolean } | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const scroll = useChatScroll(messages[0]?.id);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const providerLabel = (kind: ProviderKind | null | undefined): string =>
    providerOptions.find((option) => option.value === kind)?.label ?? kind ?? 'agent';
  const isRunning =
    sessionSnap?.session.status === 'running' ||
    sessionSnap?.session.status === 'awaiting_permission';
  // Sound leaves the computer only after this question, in every edit mode.
  const asksToListen = pendingPermission?.toolName === 'listen_to_edit';
  const asksToExport = pendingPermission?.toolName === 'export_sequence';
  const permissionTitle = t(
    asksToListen
      ? 'agent.permission.listenTitle'
      : asksToExport
        ? 'agent.permission.exportTitle'
        : 'agent.permission.title',
  );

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
  const working = isRunning || starting;
  // A message written while the agent works waits for the turn to end.
  const canSend =
    (working || !decisionBusy) &&
    connectionReady &&
    provider !== null &&
    (provider === 'mock' ? Boolean(model.trim()) : true) &&
    Boolean(prompt.trim());
  // Without a project or a provider there is nothing to type into, so no dead composer is shown.
  const showComposer = connectionReady && provider !== null && !elsewhere;

  // Put the cursor in the composer when the thread is new and nothing else has focus.
  useEffect(() => {
    if (messages.length > 0 || !connectionReady || !provider || isRunning) return;
    if (!textareaRef.current?.closest('[hidden]') && document.activeElement === document.body)
      textareaRef.current?.focus();
  }, [messages.length, connectionReady, provider, isRunning]);

  const proposalById = new Map(proposals.map((p) => [p.proposalId, p]));
  const [dismissedRefiningId, setDismissedRefiningId] = useState<string | null>(null);
  const pendingProposal = !working
    ? (messages
        .map((msg) =>
          msg.proposalId && msg.proposalId !== applyingProposalId
            ? proposalById.get(msg.proposalId)
            : undefined,
        )
        .findLast(
          (prop): prop is ProposalRecord =>
            Boolean(prop) &&
            prop?.status === 'reviewable' &&
            prop.baseRevision === activeRevision &&
            prop.agentName === undefined,
        ) ?? null)
    : null;
  const refiningProposal =
    pendingProposal && dismissedRefiningId !== pendingProposal.proposalId ? pendingProposal : null;
  const hasDismissedPendingEdit = Boolean(pendingProposal && !refiningProposal);
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;
  const usageText = sessionSnap ? formatUsage(sessionSnap.session.usage, locale) : null;

  const availableMedia = mediaOptions ?? [];
  // Read from the current media list, so an item removed from the project drops out.
  const attachedMedia = availableMedia.filter((item) => attachedIds.includes(item.id));
  const normalizedAttachQuery = attachQuery.trim().toLowerCase();
  const filteredMedia = normalizedAttachQuery
    ? availableMedia.filter((item) => item.name.toLowerCase().includes(normalizedAttachQuery))
    : availableMedia;

  function toggleAttached(id: string) {
    onAttachedChange?.(
      attachedIds.includes(id) ? attachedIds.filter((other) => other !== id) : [...attachedIds, id],
    );
  }

  function send() {
    if (canSend) {
      onSendMessage(
        refiningProposal ? { refiningProposalId: refiningProposal.proposalId } : undefined,
      );
    }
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
                          {SUGGESTIONS.map(({ key, tone, icon: Icon }) => {
                            const text = t(key);
                            return (
                              <button
                                key={key}
                                type="button"
                                className="kator-chat-suggestion"
                                data-tone={tone}
                                onClick={() => applySuggestion(text)}
                              >
                                <span
                                  className="kator-chat-suggestion__icon"
                                  aria-hidden="true"
                                >
                                  <Icon size={14} />
                                </span>
                                <span className="kator-chat-suggestion__label">{text}</span>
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
                      <div className="kator-chat-bubble">
                        <SentMedia media={msg.media ?? []} options={availableMedia} />
                        {msg.text}
                      </div>
                      {msg.sharedHistory ? <SharedHistory shared={msg.sharedHistory} /> : null}
                    </Fragment>
                  );
                }
                const proposal = msg.proposalId ? proposalById.get(msg.proposalId) : undefined;
                const activity = msg.activity ?? [];
                const isLast = msg.id === lastAssistantId;
                const stopped = msg.notice === 'agent.sessionCancelled';
                const showTrace = activity.length > 0 || (isLast && usageText !== null);
                return (
                  <div key={msg.id} className="kator-chat-reply">
                    {showTrace ? (
                      <WorkTrace
                        activity={activity}
                        durationMs={msg.durationMs}
                        usage={isLast ? usageText : null}
                        open={stopped}
                      />
                    ) : msg.failed || msg.notice ? null : (
                      <p className="kator-chat-reply__title">
                        {formatWorkTitle('worked', msg.durationMs, locale)}
                      </p>
                    )}
                    {msg.failed ? (
                      <div className="kator-chat-failed">
                        <p>{t('agent.turnFailed')}</p>
                        {msg.text.trim() ? (
                          <p className="kator-chat-failed__detail">{msg.text}</p>
                        ) : null}
                        {onRetry && msg === messages.at(-1) && !working ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={decisionBusy || !connected || !provider}
                            data-agent-confirm="Sends the last message to the agent provider again"
                            onClick={onRetry}
                          >
                            {t('agent.retry')}
                          </Button>
                        ) : null}
                      </div>
                    ) : msg.notice ? (
                      <p className="kator-chat-reply__notice">{t(msg.notice)}</p>
                    ) : (
                      <ChatMarkdown text={msg.text} />
                    )}
                    {msg.text.trim() && !msg.failed ? (
                      <div className="kator-chat-reply__actions">
                        <IconButton
                          aria-label={t('agent.copyReply')}
                          title={t('agent.copyReply')}
                          variant="ghost"
                          className="kator-chat-reply__copy"
                          onClick={() => void copyReply(msg)}
                        >
                          {copyState?.id === msg.id && copyState.ok ? (
                            <CheckIcon size={13} />
                          ) : (
                            <CopyIcon size={13} />
                          )}
                        </IconButton>
                        {copyState?.id === msg.id ? (
                          <span
                            className={
                              copyState.ok ? 'kator-sr-only' : 'kator-chat-reply__copy-status'
                            }
                            role="status"
                          >
                            {copyState.ok ? t('agent.copied') : t('agent.copyFailed')}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    {proposal && proposal.proposalId !== applyingProposalId ? (
                      <ProposalCard
                        clipNames={clipNames}
                        proposal={proposal}
                        activeRevision={activeRevision}
                        hasUnreconciled={hasUnreconciled}
                        editMode={editMode}
                        exportQueued={proposal.proposalId === queuedExportProposalId}
                        onAccept={onAcceptProposal}
                        busy={decisionBusy || !connected || isRunning || starting}
                        onUndo={
                          onUndoApplied && proposal.proposalId === undoableProposalId
                            ? onUndoApplied
                            : undefined
                        }
                        onReview={() => onReviewProposal(proposal.proposalId)}
                        onReject={() => onRejectProposal(proposal.proposalId)}
                        onProposeAgain={
                          // A later proposal in this chat has replaced it.
                          onProposeAgain && msg === messages.findLast((item) => item.proposalId)
                            ? () => onProposeAgain(proposal)
                            : undefined
                        }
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
                <p className="kator-chat-permission__title">{permissionTitle}</p>
                {asksToListen || asksToExport ? null : (
                  <p className="kator-chat-permission__summary">{pendingPermission.summary}</p>
                )}
                <p className="kator-chat-permission__hint">
                  {asksToListen
                    ? t('agent.permission.listenHint', {
                        provider: providerLabel(sessionSnap?.session.provider),
                      })
                    : t(
                        asksToExport
                          ? 'agent.permission.exportHint'
                          : editMode === 'full'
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

            {isRunning || starting ? (
              <LiveWork
                events={liveEvents}
                activeLocalTasks={activeLocalTasks}
                startedAtMs={turnStartedAtMs}
                waiting={
                  stopping
                    ? t('agent.stopping')
                    : pendingPermission
                      ? t('agent.awaitingPermission')
                      : null
                }
              />
            ) : null}

            {applyingProposalId !== undefined && applyingProposalId === queuedExportProposalId ? (
              <p className="kator-chat-reply__notice" role="status">
                {t('agent.exportQueuedApplying')}
              </p>
            ) : null}

            {agentExport ? <AgentExportCard state={agentExport} onCancel={onCancelExport} /> : null}

            {queuedMessage ? (
              <div
                className="kator-chat-queued"
                role="group"
                aria-label={t(queuedMessage.steering ? 'agent.steering' : 'agent.queued')}
              >
                <div className="kator-chat-queued__head">
                  <span>{t(queuedMessage.steering ? 'agent.steering' : 'agent.queued')}</span>
                  {isRunning && onSteerQueued && !queuedMessage.steering ? (
                    <Button size="sm" variant="ghost" onClick={onSteerQueued}>
                      {t('agent.steerNow')}
                    </Button>
                  ) : null}
                  {!queuedMessage.steering ? (
                    <Button size="sm" variant="ghost" onClick={onEditQueued}>
                      {t('agent.editQueued')}
                    </Button>
                  ) : null}
                </div>
                <div className="kator-chat-bubble">
                  <SentMedia media={queuedMessage.media} options={availableMedia} />
                  {queuedMessage.text}
                </div>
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
            {pendingPermission ? permissionTitle : t('agent.latest')}
          </Button>
        ) : null}
      </div>

      {elsewhere ? (
        <div className="kator-chat-elsewhere">
          <p>
            {t(
              elsewhere.needsPermission ? 'agent.chats.asksElsewhere' : 'agent.chats.busyElsewhere',
            )}
          </p>
          <Button size="sm" variant="secondary" onClick={elsewhere.onReturn}>
            {t('agent.chats.goToWorking')}
          </Button>
        </div>
      ) : null}

      {showComposer ? (
        <div className="kator-chat-composer">
          {hasDismissedPendingEdit ? (
            <p className="kator-chat-pending-note">{t('agent.pendingEditNotice')}</p>
          ) : null}
          <div className="kator-chat-input">
            {refiningProposal ? (
              <span
                className={chipClassName('caption', 'info', 'kator-chat-context-pill')}
                title={t('agent.refiningChip', { summary: refiningProposal.summary })}
              >
                <span className="kator-chat-context-pill__label">
                  {t('agent.refiningChip', { summary: refiningProposal.summary })}
                </span>
                <IconButton
                  aria-label={t('agent.refiningDismissAria')}
                  title={t('common.remove')}
                  variant="ghost"
                  className="kator-chat-attachment__remove"
                  onClick={() => setDismissedRefiningId(refiningProposal.proposalId)}
                >
                  <CloseIcon size={12} />
                </IconButton>
              </span>
            ) : null}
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
                    <ChatMediaThumb item={item} />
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
                          <ChatMediaThumb item={item} />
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
                  provider={provider}
                  isRunning={isRunning || starting || decisionBusy}
                  providerOptions={providerOptions}
                  model={model}
                  modelOptions={modelOptions}
                  reasoningEffort={reasoningEffort}
                  onProviderChange={onProviderChange}
                  onModelChange={onModelChange}
                  onReasoningChange={onReasoningChange}
                  footer={
                    onEditModeChange ? (
                      <EditModeMenu
                        mode={editMode}
                        onChange={onEditModeChange}
                        disabled={working || decisionBusy}
                      />
                    ) : null
                  }
                />
              ) : null}
              {!isRunning || prompt.trim() ? (
                <IconButton
                  aria-label={t(working ? 'agent.sendNext' : 'agent.send')}
                  title={t(working ? 'agent.sendNextTitle' : 'agent.sendTitle')}
                  variant={working ? 'secondary' : 'primary'}
                  size="md"
                  className="kator-chat-send"
                  disabled={!canSend}
                  data-agent-confirm="Sends the prompt to the selected agent provider"
                  onClick={send}
                >
                  <ArrowUpIcon size={16} />
                </IconButton>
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
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ModelPicker({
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
  footer,
}: Pick<
  AgentChatPanelProps,
  | 'providerOptions'
  | 'model'
  | 'modelOptions'
  | 'reasoningEffort'
  | 'onProviderChange'
  | 'onModelChange'
  | 'onReasoningChange'
> & {
  provider: ProviderKind;
  isRunning: boolean;
  /** Where text goes when it is not the usual messages and project details. */
  hint?: string;
  /** Another choice for the same agent, at the end of the menu. */
  footer?: ReactNode;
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

  const chooseTitle = hasCatalog
    ? t('agent.model.chooseAll', { provider: providerLabel(provider) })
    : model
      ? t('agent.model.changeProviderOrModel', { provider: providerLabel(provider) })
      : t('agent.model.usingDefault', { provider: providerLabel(provider) });
  // Sending needs no consent prompt, so choosing a provider has to say where things go.
  const destination = t('agent.model.destination', { provider: providerLabel(provider) });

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
              {/* The icon already says Claude; the narrow button needs the room for the rest. */}
              {hasCatalog || model
                ? modelDisplayLabel.replace(/^Claude (?=\S)/, '')
                : providerLabel(provider)}
            </span>
            {hasCatalog && activeReasoningLabel ? (
              <span className="kator-chat-model__reasoning">{activeReasoningLabel}</span>
            ) : null}
            {settingsRow ? (
              <ChevronDownIcon size={16} className="kator-chat-model__chevron" />
            ) : hint ? (
              <ChevronDownIcon size={12} />
            ) : null}
          </>
        }
        triggerAriaLabel={modelTriggerAriaLabel}
        triggerTitle={hint ? chooseTitle : `${chooseTitle}\n${destination}`}
        triggerVariant="ghost"
        triggerSize="sm"
        triggerClassName={`kator-chat-model${model ? ' kator-chat-model--set' : ''}${settingsRow ? ' kator-chat-model--row' : ''}`}
        triggerDisabled={isRunning}
        width={hasCatalog ? 540 : 340}
        align="end"
        side="top"
        className="kator-chat-model-popover"
      >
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
              {hint || footer ? (
                <div className="kator-chat-model-picker__footer">
                  {hint ? <p className="kator-chat-model-picker__hint">{hint}</p> : null}
                  {footer}
                </div>
              ) : null}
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
              {hint ? <p className="kator-chat-model__hint">{hint}</p> : null}
              {footer ? <div className="kator-chat-model-menu__footer">{footer}</div> : null}
            </div>
          )}
        </div>
      </Popover>
    </div>
  );
}
