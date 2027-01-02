import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  TRANSLATION_PROVIDERS,
  isTranslationProvider,
  DIAGNOSTIC_ALLOWED_TOOL_NAMES,
  UI_CLIENT_ID_RE,
  type AgentEventRecord,
  type AgentEventType,
  type AgentRenderedClip,
  type AgentSceneProgress,
  type AgentSceneStill,
  type AgentSessionRecord,
  type ChatHandoff,
  type DiagnosticAllowedToolName,
  type KatorErrorCode,
  type PermissionRequestRecord,
  type ProposalRecord,
  type ProviderCatalogEntry,
  type ProviderKind,
  type SessionContinuityMode,
  type TranslationProviderKind,
} from '@kator/contracts';
import { getLiveProviderDescriptor } from './provider-descriptors.js';
import { buildCreationPlaybook } from './video-production-guide.js';
import type { ClipPreviewObserver } from '../clips/generated-clips.js';
import { DiagnosticsStore } from '../diagnostics/diagnostics-store.js';
import { ServerOperationError, type ProjectManager } from '../project/project-manager.js';
import { FilmInProgress } from './film-in-progress.js';
import { redactSensitiveText } from '../security.js';
import {
  ProviderSessionLostError,
  terminateProcessGroup,
  type ProviderAdapter,
  type ProviderRuntimePolicy,
  type ProviderTurnContext,
} from './provider-adapter.js';
import {
  callNativeKatorTool,
  CREATION_TURN_TIMEOUT_MS,
  type NativeToolOutcome,
} from './cli-runner.js';
import { withChatHandoff } from './chat-handoff.js';
import type { AgentMediaToolsHost } from './agent-media-tools.js';
import { ScopedProjectToolRouter } from './tool-router.js';
import { UiClientHub, type UiCommandTarget } from './ui-client-hub.js';

interface RenderedClipPreview {
  readonly clip: AgentRenderedClip;
  readonly grantScope: string;
}

interface RunningTurnHandle {
  readonly controller: AbortController;
  readonly pids: Set<number>;
  readonly promise: Promise<void>;
}

const MAX_RENDERED_CLIPS_PER_TURN = 64;
const MAX_SCENE_STILL_BYTES = 4 * 1024 * 1024;

const SESSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const REASONING_EFFORT_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;

function normalizeReasoningEffort(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!REASONING_EFFORT_RE.test(trimmed)) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Invalid reasoning effort', 400);
  }
  return trimmed;
}

export interface SessionContinuitySnapshot {
  readonly mode: SessionContinuityMode;
  readonly replayedAfterSeq: number;
  readonly totalPersistedSeq: number;
  readonly providerResumable: boolean;
  readonly canResumeProvider: boolean;
  readonly interrupted: boolean;
}

/**
 * Coordinates local AI sessions, permission prompts, redacted SQLite event streams,
 * startup interrupted-session recovery, read-only event replay, fail-closed provider
 * resumption checks, and OS process-group cancellation.
 */
const TRANSLATION_FALLBACK_MODELS: Record<TranslationProviderKind, string> = {
  codex: 'gpt-5.4',
  claude: 'claude-sonnet-4-6',
  opencode: getLiveProviderDescriptor('opencode').defaultModel,
};

interface ToolCaller {
  readonly sessionId: string;
  /** Absent for an outside agent, whose name never reaches diagnostics. */
  readonly provider?: ProviderKind;
}

/** How long an outside agent's edit may take in the editor window, its checks included. */
const APPLY_WAIT_MS = 20_000;
/** A translation uses no tools, so it needs less time than an edit. */
const TRANSLATION_TIMEOUT_MS = 120_000;

export interface OutsideAgentCaller {
  readonly agentId: string;
  readonly name: string;
  /** The revision this agent last read. */
  readRevision?: string;
}

function diagnosticToolName(name: string | undefined): DiagnosticAllowedToolName | undefined {
  return DIAGNOSTIC_ALLOWED_TOOL_NAMES.find((allowed) => allowed === name);
}

/** How long the window may take to start an export before the agent is told it did not answer. */
const EXPORT_START_WAIT_MS = 20_000;

const MAX_REFINING_COMMANDS_CHARS = 6000;

/** Adds what a film's agent should know about its time to a result of `make_clip`. */
function withHint(film: FilmInProgress, args: Record<string, unknown>, result: unknown): unknown {
  const call =
    args['jobId'] !== undefined
      ? 'collect'
      : Array.isArray(args['previewAt']) && args['previewAt'].length
        ? 'preview'
        : 'order';
  const time = film.hint(call);
  if (!time || !result || typeof result !== 'object') return result;
  // Only the legend of a preview reaches the agent as text.
  const { legend } = result as { legend?: unknown };
  return legend && typeof legend === 'object'
    ? { ...result, legend: { ...legend, time } }
    : { ...result, time };
}

function withRefiningProposalContext(proposal: ProposalRecord, prompt: string): string {
  const raw = JSON.stringify(proposal.commands);
  const commandsText =
    raw.length > MAX_REFINING_COMMANDS_CHARS
      ? `${raw.slice(0, MAX_REFINING_COMMANDS_CHARS)}… (truncated, ${String(proposal.commands.length)} commands total)`
      : raw;
  return [
    `The user is refining a pending unaccepted edit ("${proposal.summary}", ${String(proposal.commands.length)} commands, baseRevision ${proposal.baseRevision}).`,
    'Every command in your new propose_revision must still be based on the accepted project revision (do not treat proposed clip IDs as already accepted); your new proposal will replace the pending edit completely once validated.',
    `Pending edit commands: ${commandsText}`,
    '',
    prompt,
  ].join('\n');
}

export class SessionManager {
  private readonly adapters = new Map<ProviderKind, ProviderAdapter>();
  private readonly toolRouter: ScopedProjectToolRouter;
  /** Transient agent-to-window UI routing; in memory only. */
  readonly uiClients: UiClientHub;
  /**
   * The editor window each session drives, fixed by the server from the request that started or
   * resumed the session. Tool arguments can never change it.
   */
  private readonly uiBindings = new Map<string, UiCommandTarget>();
  /** Authorized pending proposal ID that a turn's first staged edit replaces across turns. */
  private readonly refiningProposals = new Map<string, string>();
  private readonly firstSceneStills = new Map<string, AgentSceneStill>();
  private readonly renderedClips = new Map<string, Map<string, RenderedClipPreview>>();
  private readonly sceneProgress = new Map<string, AgentSceneProgress>();
  /** Only for a turn that makes a film from nothing. */
  private readonly films = new Map<string, FilmInProgress>();
  private readonly activeTurns = new Map<string, RunningTurnHandle>();
  private readonly pendingPermissions = new Map<
    string,
    { resolve: (granted: boolean) => void; sessionId: string }
  >();
  private readonly autoApprovePermissions: boolean;
  private policy: ProviderRuntimePolicy;
  private providerCatalog: readonly ProviderCatalogEntry[];
  private readonly usedTurns = new Map<ProviderKind, number>();
  private readonly onToolExecution?:
    | ((event: {
        readonly toolName: string;
        readonly args: Record<string, unknown>;
        readonly ok: boolean;
        readonly result?: unknown;
      }) => void)
    | undefined;
  readonly diagnostics: DiagnosticsStore;

  constructor(
    private readonly projectManager: ProjectManager,
    options: {
      readonly adapters: readonly ProviderAdapter[];
      readonly policy?: ProviderRuntimePolicy;
      /** Model and reasoning choices reported by the launcher for its available providers. */
      readonly providerCatalog?: readonly ProviderCatalogEntry[];
      readonly autoApprovePermissions?: boolean;
      readonly uiClients?: UiClientHub;
      readonly diagnostics?: DiagnosticsStore;
      readonly mediaTools?: AgentMediaToolsHost;
      readonly onToolExecution?: (event: {
        readonly toolName: string;
        readonly args: Record<string, unknown>;
        readonly ok: boolean;
        readonly result?: unknown;
      }) => void;
    },
  ) {
    for (const adapter of options.adapters) {
      this.adapters.set(adapter.kind, adapter);
    }
    this.onToolExecution = options.onToolExecution;
    this.diagnostics =
      options.diagnostics ??
      new DiagnosticsStore({
        diagnosticsDir: path.join(projectManager.runtimeDir, 'diagnostics'),
      });
    this.projectManager.setProposalTransitionListener((outcome) => {
      this.diagnostics.record({ type: 'proposal.committed', outcome });
    });
    this.uiClients = options.uiClients ?? new UiClientHub();
    this.toolRouter = new ScopedProjectToolRouter(
      projectManager,
      (sessionId, command) => {
        const target = this.uiBindings.get(sessionId);
        if (!target || target.projectId !== this.projectManager.readState().metadata.projectId) {
          return Promise.resolve({
            ok: false,
            error: { code: 'UNAVAILABLE', message: 'No editor window is bound to this session' },
          });
        }
        return this.uiClients.dispatch(
          target,
          command,
          command.tool === 'start_export' ? EXPORT_START_WAIT_MS : undefined,
        );
      },
      options.mediaTools,
    );
    this.policy = options.policy ?? { allowLiveExecution: false };
    this.providerCatalog = options.providerCatalog ?? [];
    this.autoApprovePermissions = options.autoApprovePermissions ?? false;
    this.recoverInterruptedSessions();
  }

  /** Attaches the server's local AI/transcript host so agent tools share live runtime services. */
  setMediaToolsHost(host: AgentMediaToolsHost | undefined): void {
    this.toolRouter.setMediaToolsHost(host);
  }

  /** Replaces the providers after an account changed; a running turn keeps the ones it started with. */
  setProviders(next: {
    readonly adapters: readonly ProviderAdapter[];
    readonly policy: ProviderRuntimePolicy;
    readonly providerCatalog: readonly ProviderCatalogEntry[];
  }): void {
    this.adapters.clear();
    for (const adapter of next.adapters) this.adapters.set(adapter.kind, adapter);
    this.policy = next.policy;
    this.providerCatalog = next.providerCatalog;
  }

  /** Models and reasoning levels reported for the available providers in this server run. */
  getProviderCatalog(): readonly ProviderCatalogEntry[] {
    return this.providerCatalog;
  }

  availableProviders(): readonly ProviderKind[] {
    return [...this.adapters.keys()].filter((provider) => {
      try {
        this.assertAuthorizedProviderPolicy(provider);
        return true;
      } catch {
        return false;
      }
    });
  }

  /**
   * True when a live, non-mock CLI provider (`codex` or `claude`) is configured and authorized
   * under the active runtime policy. Never treats the CI mock adapter as a live provider.
   */
  hasLiveTranslationProvider(): boolean {
    return this.availableProviders().some(isTranslationProvider);
  }

  /**
   * Runs a single read-only, tool-disabled text translation turn on an authorized Codex, Claude
   * or OpenCode adapter. Enforces explicit external-text consent, runtime sandbox policy, turn limits, and
   * process-group cancellation without exposing project tools or media files.
   */
  async runTextTranslationTurn(input: {
    readonly prompt: string;
    readonly model?: string | undefined;
    readonly reasoningEffort?: string | undefined;
    readonly consentGranted: boolean;
    readonly onTextDelta?: ((length: number) => void) | undefined;
    readonly provider?: TranslationProviderKind | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<{
    readonly provider: TranslationProviderKind;
    readonly model: string;
    readonly message: string;
  }> {
    if (input.consentGranted !== true) {
      throw new ServerOperationError('PERMISSION_DENIED', 'PROVIDER_CONSENT_REQUIRED', 403);
    }
    const available = this.availableProviders();
    const chosen = TRANSLATION_PROVIDERS.find(
      (p) => available.includes(p) && (input.provider === undefined || p === input.provider),
    );
    if (!chosen) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'No live translation provider is configured',
        503,
      );
    }

    const adapter = this.assertAuthorizedProviderPolicy(chosen);
    if (input.model !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(input.model)) {
      throw new ServerOperationError('PROVIDER_UNAVAILABLE', 'Translation model unavailable', 503);
    }
    const reasoningEffort = normalizeReasoningEffort(input.reasoningEffort);
    this.reserveTurn(chosen);

    const models = this.providerCatalog.find((entry) => entry.provider === chosen)?.models;
    const model =
      input.model ??
      // OpenCode lists free models first, and some of those may train on the text.
      (chosen === 'opencode' ? models?.find((entry) => entry.isDefault)?.id : undefined) ??
      models?.[0]?.id ??
      TRANSLATION_FALLBACK_MODELS[chosen];
    const { metadata } = this.projectManager.readState();
    const controller = new AbortController();
    const pids = new Set<number>();
    const onAbort = (): void => {
      controller.abort();
      for (const pid of pids) {
        terminateProcessGroup(pid);
      }
    };
    if (input.signal) {
      if (input.signal.aborted) {
        onAbort();
      } else {
        input.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    try {
      const ctx: ProviderTurnContext = {
        translationOnly: true,
        sessionId: `dub-translate-${randomUUID().slice(0, 8)}`,
        projectId: metadata.projectId,
        provider: chosen,
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        threadId: `dub-translate-thread-${randomUUID().slice(0, 8)}`,
        baseRevision: metadata.activeRevision,
        prompt: input.prompt,
        consentGranted: true,
        policy: {
          ...this.policy,
          executionTimeoutMs: this.policy.executionTimeoutMs ?? TRANSLATION_TIMEOUT_MS,
        },
        sandboxRuntimeDir: this.projectManager.runtimeDir,
        canonicalProjectDir: this.projectManager.projectDir,
        signal: controller.signal,
        emitEvent: (type, payload) => {
          if (type === 'assistant.delta' && typeof payload['text'] === 'string')
            input.onTextDelta?.(payload['text'].length);
        },
        callTool: async () => {
          throw new ServerOperationError(
            'PERMISSION_DENIED',
            'Translation turns cannot invoke project tools',
            403,
          );
        },
        requestPermission: async () => false,
        registerProcessGroup: (pid) => {
          pids.add(pid);
        },
        unregisterProcessGroup: (pid) => {
          pids.delete(pid);
        },
      };
      const result = await adapter.runTurn(ctx);
      return {
        provider: chosen,
        model,
        message: result.message,
      };
    } finally {
      input.signal?.removeEventListener('abort', onAbort);
    }
  }

  private reserveTurn(provider: ProviderKind): void {
    const limit = this.policy.maxTurnsPerProvider;
    if (provider === 'mock' || limit === undefined) return;
    const used = this.usedTurns.get(provider) ?? 0;
    if (used >= limit) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        `The ${provider} turn limit for this run has been reached`,
        403,
      );
    }
    this.usedTurns.set(provider, used + 1);
  }

  private assertAuthorizedProviderPolicy(provider: ProviderKind): ProviderAdapter {
    const adapter = this.adapters.get(provider);
    if (!adapter) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        `Provider adapter "${provider}" is not registered`,
        400,
      );
    }
    if (provider !== 'mock') {
      const hasHermeticTestBinary =
        (this.policy.allowHermeticTestExecutables &&
          provider === 'codex' &&
          Boolean(this.policy.codexExecutablePath)) ||
        (this.policy.allowHermeticTestExecutables &&
          provider === 'claude' &&
          Boolean(this.policy.claudeExecutablePath));
      if (!hasHermeticTestBinary && !this.policy.allowLiveExecution) {
        throw new ServerOperationError(
          'PROVIDER_CONSENT_REQUIRED',
          `Live "${provider}" CLI execution requires explicit runtime authorization`,
          403,
        );
      }
    }
    return adapter;
  }

  /**
   * Reconciles prior in-flight SQLite sessions whose worker process no longer exists after a
   * server restart or crash, transitioning them cleanly to `interrupted` without fabricating completion.
   */
  recoverInterruptedSessions(): AgentSessionRecord[] {
    const { metadata } = this.projectManager.readState();
    const sessions = this.projectManager.store.listSessions(metadata.projectId);
    const transitioned: AgentSessionRecord[] = [];
    const now = new Date().toISOString();

    for (const sess of sessions) {
      if (
        (sess.status !== 'running' && sess.status !== 'awaiting_permission') ||
        this.activeTurns.has(sess.sessionId)
      ) {
        continue;
      }

      const stalePerms = this.projectManager.store.listPendingPermissionsForSession(sess.sessionId);
      for (const perm of stalePerms) {
        this.projectManager.store.savePermission({
          ...perm,
          status: 'denied',
          resolvedBy: 'interrupted_session_recovery',
          resolvedAt: now,
        });
      }

      const nextSeq = sess.lastSeq + 1;
      this.projectManager.store.appendSessionEvent({
        seq: nextSeq,
        sessionId: sess.sessionId,
        type: 'session.interrupted',
        payload: {
          recoveredFromStatus: sess.status,
          providerResumable: sess.providerResumable,
          reason: 'Process terminated or server restarted before session settled',
        },
        timestamp: now,
      });

      const updated: AgentSessionRecord = {
        ...sess,
        status: 'interrupted',
        lastSeq: nextSeq,
        errorCode: 'SESSION_CANCELLED',
        errorMessage: 'Session interrupted before completion (reconciled on recovery)',
        updatedAt: now,
      };
      this.projectManager.store.upsertSession(updated);
      transitioned.push(updated);
    }

    return transitioned;
  }

  /** Starts a fresh asynchronous provider session; rejects duplicate sessionId identities explicitly. */
  startSession(input: {
    readonly provider: ProviderKind;
    readonly model: string;
    readonly reasoningEffort?: string;
    readonly prompt: string;
    /** Earlier messages of the same chat, which this new session has not seen. */
    readonly handoff?: ChatHandoff | null;
    readonly consentGranted: boolean;
    readonly sessionId?: string;
    readonly threadId?: string;
    /** The window that asked for the session; UI tools reach only this window. */
    readonly uiClientId?: string;
    /** Pending reviewable chat proposal that this turn refines and supersedes upon validation. */
    readonly refiningProposalId?: string;
  }): AgentSessionRecord {
    const adapter = this.assertAuthorizedProviderPolicy(input.provider);
    this.assertUiClientId(input.uiClientId);
    if (!input.consentGranted) {
      throw new ServerOperationError(
        'PROVIDER_CONSENT_REQUIRED',
        'Explicit user consent is required before starting an agent session',
        403,
      );
    }

    if (input.sessionId !== undefined && !SESSION_ID_RE.test(input.sessionId)) {
      throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Invalid sessionId format', 400);
    }

    const sessionId = input.sessionId ?? `sess-${randomUUID().slice(0, 8)}`;
    if (this.activeTurns.has(sessionId) || this.projectManager.store.getSession(sessionId)) {
      throw new ServerOperationError(
        'IDEMPOTENCY_MISMATCH',
        `Session "${sessionId}" already exists; use getSessionSnapshot for event replay or resumeSession for resumable provider threads`,
        409,
      );
    }

    const reasoningEffort = normalizeReasoningEffort(input.reasoningEffort);
    const { metadata, document } = this.projectManager.readState();
    const now = new Date().toISOString();
    const record: AgentSessionRecord = {
      sessionId,
      projectId: metadata.projectId,
      provider: input.provider,
      model: input.model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      threadId: input.threadId ?? `thread-${randomUUID().slice(0, 8)}`,
      baseRevision: metadata.activeRevision,
      status: 'running',
      consentGranted: true,
      providerResumable: false,
      providerSessionRef: null,
      lastSeq: 0,
      usage: {
        available: false,
        inputTokens: null,
        outputTokens: null,
        estimatedCostUsd: null,
        latencyMs: null,
      },
      createdAt: now,
      updatedAt: now,
    };

    this.reserveTurn(input.provider);
    const inserted = this.projectManager.store.createSession(record);
    if (!inserted) {
      throw new ServerOperationError(
        'IDEMPOTENCY_MISMATCH',
        `Session "${sessionId}" already exists`,
        409,
      );
    }

    this.bindUiClient(sessionId, metadata.projectId, input.uiClientId);
    // The mock provider matches words in the prompt, so it gets the new message only.
    const handoff = input.provider === 'mock' ? null : (input.handoff ?? null);
    this.emit(sessionId, 'session.started', {
      provider: input.provider,
      model: input.model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      baseRevision: metadata.activeRevision,
      ...(handoff
        ? { handoff: { included: handoff.messages.length, omitted: handoff.omitted } }
        : {}),
    });

    const controller = new AbortController();
    const pids = new Set<number>();
    const refining = this.resolveRefiningProposal(input.refiningProposalId, metadata);
    if (refining) this.refiningProposals.set(sessionId, refining.proposalId);
    const basePrompt = handoff ? withChatHandoff(handoff, input.prompt) : input.prompt;
    let prompt =
      refining && input.provider !== 'mock'
        ? withRefiningProposalContext(refining, basePrompt)
        : basePrompt;
    const createsFilm =
      !refining &&
      input.provider !== 'mock' &&
      document.tracks.every((track) => track.clips.length === 0);
    if (createsFilm) {
      prompt = `${buildCreationPlaybook(input.prompt)}\n\n${prompt}`;
      const limit = this.policy.executionTimeoutMs ?? CREATION_TURN_TIMEOUT_MS;
      this.films.set(sessionId, new FilmInProgress(limit));
    }
    const turnPromise = this.executeTurn(
      adapter,
      record,
      prompt,
      controller.signal,
      pids,
      undefined,
      createsFilm ? CREATION_TURN_TIMEOUT_MS : undefined,
    );
    this.activeTurns.set(sessionId, { controller, pids, promise: turnPromise });
    return this.projectManager.store.getSession(sessionId) ?? record;
  }

  /**
   * Attempts actual provider-level resumption of a prior settled/interrupted session.
   * Fails closed with PROVIDER_RESUMPTION_UNSUPPORTED unless the session explicitly persisted
   * a resumable provider session handle and the adapter supports native resume.
   */
  resumeSession(
    sessionId: string,
    input: {
      readonly prompt: string;
      readonly reasoningEffort?: string;
      readonly consentGranted: boolean;
      readonly uiClientId?: string;
      readonly refiningProposalId?: string;
    },
  ): AgentSessionRecord {
    this.assertUiClientId(input.uiClientId);
    const existing = this.projectManager.store.getSession(sessionId);
    if (!existing) {
      throw new ServerOperationError('MISSING_ASSET', `Unknown session "${sessionId}"`, 404);
    }
    if (
      this.activeTurns.has(sessionId) ||
      existing.status === 'running' ||
      existing.status === 'awaiting_permission'
    ) {
      throw new ServerOperationError(
        'IDEMPOTENCY_MISMATCH',
        `Session "${sessionId}" is currently active; await settlement or inspect event replay`,
        409,
      );
    }
    if (!input.consentGranted) {
      throw new ServerOperationError(
        'PROVIDER_CONSENT_REQUIRED',
        'Explicit user consent is required before resuming an agent session',
        403,
      );
    }

    const adapter = this.assertAuthorizedProviderPolicy(existing.provider);
    if (
      !adapter.supportsNativeResume ||
      !adapter.resumeTurn ||
      !existing.providerResumable ||
      !existing.providerSessionRef
    ) {
      throw new ServerOperationError(
        'PROVIDER_RESUMPTION_UNSUPPORTED',
        `Provider "${existing.provider}" session "${sessionId}" does not support native resumption (ephemeral sandbox mode); inspect persisted events via event replay or start a new session`,
        409,
      );
    }

    const requestedEffort =
      input.reasoningEffort !== undefined
        ? normalizeReasoningEffort(input.reasoningEffort)
        : existing.reasoningEffort;
    const { reasoningEffort: _previousEffort, ...existingWithoutEffort } = existing;
    const { metadata } = this.projectManager.readState();
    const now = new Date().toISOString();
    const resumedRecord: AgentSessionRecord = {
      ...existingWithoutEffort,
      ...(requestedEffort ? { reasoningEffort: requestedEffort } : {}),
      baseRevision: metadata.activeRevision,
      status: 'running',
      updatedAt: now,
    };
    this.reserveTurn(existing.provider);
    this.projectManager.store.upsertSession(resumedRecord);
    this.bindUiClient(sessionId, metadata.projectId, input.uiClientId);
    this.emit(sessionId, 'session.resumed', {
      continuityMode: 'provider_resumed',
      providerSessionRef: existing.providerSessionRef,
      ...(requestedEffort ? { reasoningEffort: requestedEffort } : {}),
      baseRevision: metadata.activeRevision,
    });

    const controller = new AbortController();
    const pids = new Set<number>();
    const refining = this.resolveRefiningProposal(input.refiningProposalId, metadata);
    if (refining) this.refiningProposals.set(sessionId, refining.proposalId);
    const prompt =
      refining && existing.provider !== 'mock'
        ? withRefiningProposalContext(refining, input.prompt)
        : input.prompt;
    const turnPromise = this.executeTurn(
      adapter,
      resumedRecord,
      prompt,
      controller.signal,
      pids,
      existing.providerSessionRef,
    );
    this.activeTurns.set(sessionId, { controller, pids, promise: turnPromise });
    return this.projectManager.store.getSession(sessionId) ?? resumedRecord;
  }

  private resolveRefiningProposal(
    refiningProposalId: string | undefined,
    metadata: ReturnType<ProjectManager['readState']>['metadata'],
  ): ProposalRecord | null {
    if (!refiningProposalId) return null;
    const proposal = this.projectManager.store.getProposal(refiningProposalId);
    if (
      !proposal ||
      proposal.projectId !== metadata.projectId ||
      proposal.status !== 'reviewable' ||
      proposal.baseRevision !== metadata.activeRevision ||
      proposal.agentName !== undefined
    ) {
      return null;
    }
    return proposal;
  }

  private assertUiClientId(uiClientId: string | undefined): void {
    if (uiClientId !== undefined && !UI_CLIENT_ID_RE.test(uiClientId)) {
      throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Invalid UI client id', 400);
    }
  }

  private bindUiClient(sessionId: string, projectId: string, uiClientId: string | undefined): void {
    if (uiClientId === undefined) {
      this.uiBindings.delete(sessionId);
      return;
    }
    this.uiBindings.set(sessionId, { projectId, clientId: uiClientId });
  }

  /** Releases transient UI routing: held polls end and pending UI commands become UNAVAILABLE. */
  close(): void {
    this.uiClients.close();
    this.uiBindings.clear();
    this.firstSceneStills.clear();
    this.renderedClips.clear();
    this.sceneProgress.clear();
  }

  private sanitizePayload(payload: Record<string, unknown>): Record<string, unknown> {
    const raw = JSON.stringify(payload);
    const cleaned = redactSensitiveText(
      raw,
      [],
      [this.projectManager.projectDir, this.projectManager.runtimeDir],
    );
    return JSON.parse(cleaned) as Record<string, unknown>;
  }

  /** Returns the event's seq, or null when the session is gone. */
  private emit(
    sessionId: string,
    type: AgentEventType,
    payload: Record<string, unknown>,
  ): number | null {
    const session = this.projectManager.store.getSession(sessionId);
    if (!session) return null;
    const seq = session.lastSeq + 1;
    const now = new Date().toISOString();
    this.projectManager.store.appendSessionEvent({
      seq,
      sessionId,
      type,
      payload: this.sanitizePayload(payload),
      timestamp: now,
    });
    this.projectManager.store.upsertSession({
      ...session,
      lastSeq: seq,
      updatedAt: now,
    });
    return seq;
  }

  /** Safe, bounded UI hint for what a running tool is working on (never paths, HTML, or dialogue). */
  private describeToolDetail(toolName: string, args: Record<string, unknown>): string | undefined {
    if (toolName === 'make_clip') {
      const name = typeof args['name'] === 'string' ? args['name'].replace(/\s+/g, ' ').trim() : '';
      if (Array.isArray(args['previewAt']) && args['previewAt'].length > 0) {
        return name ? `preview: ${name.slice(0, 40)}` : 'preview';
      }
      const seconds =
        typeof args['seconds'] === 'number' && Number.isFinite(args['seconds'])
          ? `${String(Math.round(args['seconds'] * 10) / 10)}s`
          : '';
      if (name) return seconds ? `${name.slice(0, 48)} · ${seconds}` : name.slice(0, 48);
      if (typeof args['jobId'] === 'string' && args['jobId']) return 'waiting for render';
      return undefined;
    }
    if (toolName === 'get_production_guide' && typeof args['topic'] === 'string') {
      return args['topic'].slice(0, 32);
    }
    if (toolName === 'install_local_model' && typeof args['modelId'] === 'string') {
      return args['modelId'].slice(0, 40);
    }
    if (toolName === 'make_speech' && Array.isArray(args['lines'])) {
      const n = args['lines'].length;
      return n === 1 ? '1 line' : `${String(n)} lines`;
    }
    if (toolName === 'propose_revision' && Array.isArray(args['commands'])) {
      const n = args['commands'].length;
      return n === 1 ? '1 edit' : `${String(n)} edits`;
    }
    if (toolName === 'get_edit_frames' && Array.isArray(args['atSeconds'])) {
      const n = args['atSeconds'].length;
      return n === 1 ? '1 frame' : `${String(n)} frames`;
    }
    return undefined;
  }

  private observeClip(
    sessionId: string,
    signal: AbortSignal | undefined,
  ): ClipPreviewObserver | undefined {
    const shown = this.showClip(sessionId, signal);
    const film = this.films.get(sessionId);
    if (!film) return shown;
    return {
      onStill: (name, png) => shown?.onStill(name, png),
      onReady: (clip) => {
        film.ready(clip);
        shown?.onReady(clip);
      },
      onProgress: (name, fraction) => {
        if (fraction !== null) film.begun(name);
        shown?.onProgress(name, fraction);
      },
    };
  }

  /** Lets the editor show a shot while the agent works. */
  private showClip(
    sessionId: string,
    signal: AbortSignal | undefined,
  ): ClipPreviewObserver | undefined {
    const target = this.uiBindings.get(sessionId);
    if (!target || !signal) return undefined;
    const isCurrent = () =>
      !signal.aborted &&
      this.activeTurns.get(sessionId)?.controller.signal === signal &&
      this.uiBindings.get(sessionId) === target;
    return {
      onStill: (name, png) => {
        if (
          !isCurrent() ||
          this.firstSceneStills.has(sessionId) ||
          png.length > MAX_SCENE_STILL_BYTES
        )
          return;
        this.firstSceneStills.set(sessionId, { name, pngBase64: png.toString('base64') });
      },
      onReady: ({ mediaId, name, seconds }) => {
        // A subject made alone is see-through and no scene to show.
        if (!isCurrent() || !mediaId) return;
        const clips = this.renderedClips.get(sessionId) ?? new Map<string, RenderedClipPreview>();
        if (clips.size >= MAX_RENDERED_CLIPS_PER_TURN || clips.has(mediaId)) return;
        clips.set(mediaId, { clip: { mediaId, name, seconds }, grantScope: randomUUID() });
        this.renderedClips.set(sessionId, clips);
      },
      onProgress: (name, fraction) => {
        if (!isCurrent()) return;
        // Two clips can be drawn at once: show the first until it is done.
        const shown = this.sceneProgress.get(sessionId);
        if (shown && shown.name !== name) return;
        if (fraction === null) this.sceneProgress.delete(sessionId);
        else this.sceneProgress.set(sessionId, { name, fraction });
      },
    };
  }

  getRenderedClipPreview(
    sessionId: string,
    mediaId: string,
    clientId: string | null,
  ): RenderedClipPreview | undefined {
    const turn = this.activeTurns.get(sessionId);
    if (
      !turn ||
      turn.controller.signal.aborted ||
      !clientId ||
      this.uiBindings.get(sessionId)?.clientId !== clientId
    ) {
      return undefined;
    }
    return this.renderedClips.get(sessionId)?.get(mediaId);
  }

  getSceneStill(sessionId: string, clientId: string | null): AgentSceneStill | null {
    return clientId && this.uiBindings.get(sessionId)?.clientId === clientId
      ? (this.firstSceneStills.get(sessionId) ?? null)
      : null;
  }

  /** Runs one tool through the router, and records its events and diagnostics. */
  private async runTool(
    caller: ToolCaller,
    toolName: string,
    args: Record<string, unknown>,
    permissionApproved: boolean,
    recordToolMetric: boolean,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const by = caller.provider
      ? { provider: caller.provider, agentOrigin: 'builtin' as const }
      : { agentOrigin: 'mcp' as const };
    const detail = this.describeToolDetail(toolName, args);
    const callSeq = this.emit(caller.sessionId, 'tool.called', {
      toolName,
      ...(detail ? { detail } : {}),
    });
    const finish = (ok: boolean) => {
      // A tool can outlive a cancelled turn; the settled session gets no more events from it.
      const status = this.projectManager.store.getSession(caller.sessionId)?.status;
      if (callSeq === null || (status !== 'running' && status !== 'awaiting_permission')) return;
      this.emit(caller.sessionId, 'tool.finished', { toolName, callSeq, ok });
    };
    const toolStartPerf = performance.now();
    const diagToolName = diagnosticToolName(toolName);
    const isStagingTool = toolName === 'propose_revision' || toolName === 'assemble_rough_cut';
    const authorizedRefiningId = isStagingTool
      ? this.refiningProposals.get(caller.sessionId)
      : undefined;
    const effectiveArgs =
      authorizedRefiningId && typeof args['replacesProposalId'] !== 'string'
        ? { ...args, replacesProposalId: authorizedRefiningId }
        : args;
    const allowCrossSessionReplace = Boolean(
      authorizedRefiningId && effectiveArgs['replacesProposalId'] === authorizedRefiningId,
    );
    let out;
    try {
      out = await this.toolRouter.execute({
        sessionId: caller.sessionId,
        toolName,
        args: effectiveArgs,
        exportSource: caller.provider ? 'chat' : 'outside',
        permissionApproved: permissionApproved,
        allowCrossSessionReplace,
        clipPreviewObserver:
          toolName === 'make_clip' ? this.observeClip(caller.sessionId, signal) : undefined,
        signal,
      });
      if (allowCrossSessionReplace && out.stagedProposal) {
        this.refiningProposals.delete(caller.sessionId);
      }
    } catch (toolErr) {
      finish(false);
      const errorCode: KatorErrorCode =
        toolErr instanceof ServerOperationError ? toolErr.code : 'UNSUPPORTED_MUTATION';
      if (recordToolMetric) {
        this.diagnostics.record({
          type: 'tool.failed',
          ...by,
          ...(diagToolName ? { toolName: diagToolName } : {}),
          outcome: 'failure',
          errorCode,
          durationMs: Math.max(0, Math.round(performance.now() - toolStartPerf)),
        });
      }
      if (toolName === 'assemble_rough_cut') {
        this.diagnostics.record({
          type: 'rough_cut.assembled',
          ...by,
          outcome: 'failure',
          errorCode,
        });
      }
      try {
        this.onToolExecution?.({ toolName, args, ok: false });
      } catch {
        // Observer errors never interrupt tool execution.
      }
      throw toolErr;
    }

    const uiRejected =
      toolName.startsWith('ui_') &&
      out.result &&
      typeof out.result === 'object' &&
      (out.result as { ok?: unknown }).ok !== true;
    finish(!uiRejected);
    if (recordToolMetric) {
      this.diagnostics.record({
        type: uiRejected ? 'tool.failed' : 'tool.completed',
        ...by,
        ...(diagToolName ? { toolName: diagToolName } : {}),
        outcome: uiRejected ? 'failure' : 'success',
        ...(uiRejected ? { errorCode: 'UI_COMMAND_REJECTED' } : {}),
        durationMs: Math.max(0, Math.round(performance.now() - toolStartPerf)),
      });
    }

    if (toolName === 'get_contact_sheet' && out.result && typeof out.result === 'object') {
      const image = (out.result as { image?: { base64?: unknown } }).image;
      const base64 = typeof image?.base64 === 'string' ? image.base64 : null;
      if (base64) {
        this.diagnostics.record({
          type: 'contact_sheet.served',
          ...by,
          contactSheetCount: 1,
          contactSheetBytes: Buffer.byteLength(base64, 'base64'),
        });
      }
    }
    if (toolName === 'assemble_rough_cut' && out.result && typeof out.result === 'object') {
      const repair = (out.result as { repair?: { attempted?: boolean; applied?: boolean } }).repair;
      const attempted = Boolean(repair?.attempted);
      const applied = Boolean(repair?.applied);
      this.diagnostics.record({
        type: 'rough_cut.assembled',
        ...by,
        outcome: 'staged',
        repairAttempted: attempted,
        repairSucceeded: applied,
        repairCount: applied ? 1 : 0,
      });
    }
    const film = this.films.get(caller.sessionId);
    if (film && out.stagedProposal) film.staged = true;
    if (film && toolName === 'make_speech') film.spoken(out.result);
    const result = film && toolName === 'make_clip' ? withHint(film, args, out.result) : out.result;
    if (out.stagedProposal) {
      this.emit(caller.sessionId, 'proposal.staged', {
        proposalId: out.stagedProposal.proposalId,
        status: out.stagedProposal.status,
        baseRevision: out.stagedProposal.baseRevision,
      });
    }
    try {
      this.onToolExecution?.({ toolName, args, ok: true, result });
    } catch {
      // Observer errors never interrupt tool execution.
    }
    return result;
  }

  private recordToolAttempt(
    caller: ToolCaller,
    entry: Parameters<NonNullable<ProviderTurnContext['recordToolAttempt']>>[0],
  ): void {
    const toolName = diagnosticToolName(entry.toolName);
    this.diagnostics.record({
      type: entry.ok ? 'tool.completed' : 'tool.failed',
      ...(caller.provider ? { provider: caller.provider } : {}),
      agentOrigin: caller.provider ? 'builtin' : 'mcp',
      ...(toolName ? { toolName } : {}),
      outcome: entry.ok ? 'success' : 'failure',
      ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
      durationMs: Math.max(0, Math.round(entry.durationMs)),
    });
  }

  /**
   * One tool call of an agent connected through `kator mcp`. It gets the same tools as Kator's own
   * agent. Adding `kator mcp` was the permission, and a call belongs to no turn, so there is no
   * prompt and no limit on calls or waiting proposals.
   */
  async callOutsideTool(
    agent: OutsideAgentCaller,
    toolName: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<NativeToolOutcome> {
    const caller: ToolCaller = { sessionId: agent.agentId };
    // Edits are checked against the project the agent last read, not the one it happens to hit.
    const named = toolName === 'assemble_rough_cut' ? args['baseRevision'] : undefined;
    const baseRevision = typeof named === 'string' ? named : agent.readRevision;
    if (!baseRevision && (toolName === 'propose_revision' || toolName === 'assemble_rough_cut')) {
      this.recordToolAttempt(caller, {
        toolName,
        ok: false,
        errorCode: 'STALE_REVISION',
        durationMs: 0,
      });
      return { isError: true, text: 'Read the project with get_project_summary before editing it' };
    }
    const projectId = this.projectManager.readState().metadata.projectId;
    if (toolName.startsWith('ui_') || toolName === 'export_sequence') {
      this.bindUiClient(agent.agentId, projectId, this.uiClients.latest(projectId));
    }
    let reviewable: string | undefined;
    const callTool = async (name: string, input: Record<string, unknown>): Promise<unknown> => {
      const result = await this.runTool(caller, name, input, true, false, signal);
      if (
        name === 'get_project_summary' &&
        input['edit'] !== 'waiting' &&
        input['cursor'] === undefined
      ) {
        agent.readRevision = (result as { activeRevision: string }).activeRevision;
      }
      if (name === 'propose_revision' || name === 'assemble_rough_cut') {
        const staged =
          name === 'propose_revision'
            ? (result as ProposalRecord)
            : (result as { proposal: ProposalRecord }).proposal;
        this.projectManager.store.setProposalAgent(staged.proposalId, agent.name);
        if (staged.status === 'reviewable') reviewable = staged.proposalId;
      }
      return result;
    };
    const outcome = await callNativeKatorTool(
      {
        provider: 'agent',
        canExport: true,
        isOutside: true,
        sessionId: agent.agentId,
        baseRevision: baseRevision ?? '',
        callTool,
        requestPermission: () => Promise.resolve(true),
        recordToolAttempt: (entry) => this.recordToolAttempt(caller, entry),
      },
      { toolCalls: 0 },
      toolName,
      args,
    );
    if (!reviewable || outcome.isError) return outcome;
    return {
      ...outcome,
      text: JSON.stringify({
        ...(JSON.parse(outcome.text) as object),
        ...(await this.offerOutsideEdit(projectId, reviewable)),
      }),
    };
  }

  /**
   * Lets the editor window handle a staged edit by the user's edit mode, and says what became of
   * it. The window decides, but the stored proposal is what counts. Without a window it waits.
   */
  private async offerOutsideEdit(
    projectId: string,
    proposalId: string,
  ): Promise<{ readonly status: string; readonly note: string }> {
    const clientId = this.uiClients.latest(projectId);
    if (clientId) {
      await this.uiClients.dispatch(
        { projectId, clientId },
        { tool: 'proposal_staged', proposalId },
        APPLY_WAIT_MS,
      );
    }
    const proposal = this.projectManager.store.getProposal(proposalId);
    const { activeRevision } = this.projectManager.readState().metadata;
    const status = proposal?.status ?? 'stale';
    if (status === 'applied') {
      return {
        status,
        note: `Applied by the user's edit mode. The project is now at ${activeRevision}. Read it with get_project_summary before the next edit.`,
      };
    }
    if (status === 'rejected') return { status, note: 'The user rejected this edit.' };
    if (status !== 'reviewable' || proposal?.baseRevision !== activeRevision) {
      return {
        status: 'stale',
        note: 'Not applied: the project changed first. Read it with get_project_summary and propose again.',
      };
    }
    return {
      status,
      note: 'Not applied yet. It waits in Kator until the user reviews it, and goes out of date if the project changes first.',
    };
  }

  /** Forgets the editor window of an outside agent that left. */
  releaseOutsideAgent(agentId: string): void {
    this.uiBindings.delete(agentId);
  }

  private async executeTurn(
    adapter: ProviderAdapter,
    session: AgentSessionRecord,
    prompt: string,
    signal: AbortSignal,
    pids: Set<number>,
    resumeProviderSessionRef?: string,
    defaultTimeoutMs?: number,
  ): Promise<void> {
    const approvedPermissions = new Set<string>();
    const turnStartPerf = performance.now();
    const isResumedTurn = Boolean(resumeProviderSessionRef);
    const elapsedMs = (): number => Math.max(0, Math.round(performance.now() - turnStartPerf));
    const executeRouterTool = (
      toolName: string,
      args: Record<string, unknown>,
      recordToolMetric: boolean,
    ): Promise<unknown> =>
      this.runTool(
        session,
        toolName,
        args,
        approvedPermissions.has(toolName),
        recordToolMetric,
        signal,
      );
    try {
      const providerContext: ProviderTurnContext = {
        sessionId: session.sessionId,
        projectId: session.projectId,
        provider: session.provider,
        model: session.model,
        ...(session.reasoningEffort !== undefined
          ? { reasoningEffort: session.reasoningEffort }
          : {}),
        threadId: session.threadId,
        baseRevision: session.baseRevision,
        prompt,
        hearsAudio: Boolean(
          this.providerCatalog
            .find((entry) => entry.provider === session.provider)
            ?.models.find((model) => model.id === session.model)?.hearsAudio,
        ),
        canExport: true,
        consentGranted: session.consentGranted,
        policy:
          defaultTimeoutMs === undefined
            ? this.policy
            : {
                ...this.policy,
                executionTimeoutMs: this.policy.executionTimeoutMs ?? defaultTimeoutMs,
              },
        sandboxRuntimeDir: this.projectManager.runtimeDir,
        canonicalProjectDir: this.projectManager.projectDir,
        signal,
        registerProcessGroup: (pid) => {
          pids.add(pid);
        },
        unregisterProcessGroup: (pid) => {
          pids.delete(pid);
        },
        emitEvent: (type, payload) => this.emit(session.sessionId, type, payload),
        recordToolAttempt: (entry) => this.recordToolAttempt(session, entry),
        callTool: (toolName, args) => executeRouterTool(toolName, args, true),
        callToolRaw: (toolName, args) => executeRouterTool(toolName, args, false),
        requestPermission: async (toolName, summary, scope) => {
          if (scope === 'write_blocked') {
            return false;
          }
          // Sound is sent only when the user says so, in every mode, and once for the whole chat.
          const allowed =
            toolName === 'listen_to_edit'
              ? this.projectManager.store.hasApprovedPermission(session.sessionId, toolName)
              : // The window answers these by the edit mode: only Full access allows them unasked.
                toolName !== 'export_sequence' &&
                toolName !== 'install_local_model' &&
                this.autoApprovePermissions;
          if (allowed) {
            approvedPermissions.add(toolName);
            return true;
          }
          const permissionId = `perm-${randomUUID().slice(0, 8)}`;
          const now = new Date().toISOString();
          const permRecord: PermissionRequestRecord = {
            permissionId,
            sessionId: session.sessionId,
            projectId: session.projectId,
            toolName,
            summary,
            scope,
            status: 'pending',
            createdAt: now,
          };
          this.projectManager.store.savePermission(permRecord);
          const current = this.projectManager.store.getSession(session.sessionId);
          if (current) {
            this.projectManager.store.upsertSession({
              ...current,
              status: 'awaiting_permission',
              updatedAt: now,
            });
          }
          this.emit(session.sessionId, 'permission.requested', {
            permissionId,
            toolName,
            summary,
            scope,
          });

          const granted = await new Promise<boolean>((resolve) => {
            if (signal.aborted) {
              resolve(false);
              return;
            }
            this.pendingPermissions.set(permissionId, {
              resolve,
              sessionId: session.sessionId,
            });
            signal.addEventListener(
              'abort',
              () => {
                if (this.pendingPermissions.delete(permissionId)) {
                  resolve(false);
                }
              },
              { once: true },
            );
          });

          if (granted) {
            approvedPermissions.add(toolName);
          }
          const afterResolve = this.projectManager.store.getSession(session.sessionId);
          if (afterResolve && afterResolve.status === 'awaiting_permission' && !signal.aborted) {
            this.projectManager.store.upsertSession({
              ...afterResolve,
              status: 'running',
              updatedAt: new Date().toISOString(),
            });
          }
          return granted;
        },
      };
      const result =
        resumeProviderSessionRef && adapter.resumeTurn
          ? await adapter.resumeTurn(providerContext, resumeProviderSessionRef)
          : await adapter.runTurn(providerContext);

      const latest = this.projectManager.store.getSession(session.sessionId);
      if (latest && latest.status !== 'cancelled') {
        this.emit(session.sessionId, 'usage.recorded', {
          available: result.usage.available,
          inputTokens: result.usage.inputTokens,
          cachedInputTokens: result.usage.cachedInputTokens ?? null,
          outputTokens: result.usage.outputTokens,
        });
        this.emit(session.sessionId, 'session.completed', {
          message: result.message,
          proposalId: result.stagedProposal?.proposalId ?? null,
          exportRequestedForProposalId:
            result.stagedProposal &&
            result.exportRequestedForProposalId === result.stagedProposal.proposalId
              ? result.stagedProposal.proposalId
              : null,
        });
        const costProvenance =
          result.usage.available && result.usage.estimatedCostUsd !== null
            ? 'provider_reported'
            : 'unavailable';
        this.diagnostics.record({
          type: 'turn.completed',
          provider: session.provider,
          outcome: 'success',
          durationMs: elapsedMs(),
          usage: {
            available: result.usage.available,
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
            estimatedCostUsd: result.usage.estimatedCostUsd,
            costProvenance,
            isResumedTurn,
          },
        });
        const refreshed = this.projectManager.store.getSession(session.sessionId);
        if (refreshed) {
          this.projectManager.store.upsertSession({
            ...refreshed,
            threadId: result.threadId,
            providerResumable: Boolean(result.providerResumable && result.providerSessionRef),
            providerSessionRef: result.providerResumable
              ? (result.providerSessionRef ?? null)
              : null,
            status: 'completed',
            usage: result.usage,
            updatedAt: new Date().toISOString(),
          });
        }
      }
    } catch (err) {
      const current = this.projectManager.store.getSession(session.sessionId);
      const isCancelled =
        signal.aborted || (err instanceof ServerOperationError && err.code === 'SESSION_CANCELLED');
      if (isCancelled) {
        if (current && current.status !== 'cancelled') {
          this.emit(session.sessionId, 'session.cancelled', { reason: 'Cancelled in progress' });
          this.diagnostics.record({
            type: 'turn.cancelled',
            provider: session.provider,
            outcome: 'cancelled',
            durationMs: elapsedMs(),
          });
          const afterEmit = this.projectManager.store.getSession(session.sessionId);
          if (afterEmit) {
            this.projectManager.store.upsertSession({
              ...afterEmit,
              status: 'cancelled',
              updatedAt: new Date().toISOString(),
            });
          }
        }
      } else {
        const code = err instanceof ServerOperationError ? err.code : 'UNSUPPORTED_MUTATION';
        const kept = await this.keepUnfinishedFilm(session);
        const message = redactSensitiveText(
          `${err instanceof Error ? err.message : String(err)}${kept}`,
          [],
          [this.projectManager.projectDir, this.projectManager.runtimeDir],
        );
        this.emit(session.sessionId, 'session.failed', { code, message });
        this.diagnostics.record({
          type: 'turn.failed',
          provider: session.provider,
          outcome: 'failure',
          errorCode: code,
          durationMs: elapsedMs(),
        });
        const afterEmit = this.projectManager.store.getSession(session.sessionId);
        if (afterEmit) {
          this.projectManager.store.upsertSession({
            ...afterEmit,
            status: 'failed',
            errorCode: code,
            errorMessage: message,
            ...(err instanceof ProviderSessionLostError
              ? { providerResumable: false, providerSessionRef: null }
              : {}),
            updatedAt: new Date().toISOString(),
          });
        }
      }
    } finally {
      this.refiningProposals.delete(session.sessionId);
      this.firstSceneStills.delete(session.sessionId);
      this.renderedClips.delete(session.sessionId);
      this.sceneProgress.delete(session.sessionId);
      this.films.delete(session.sessionId);
      this.activeTurns.delete(session.sessionId);
    }
  }

  /**
   * Stages the finished shots of a film whose turn failed before it had an edit, for the user to
   * look at. The editor never applies the edit of a failed turn by itself. Returns what to add to
   * the message of the failure.
   */
  private async keepUnfinishedFilm(session: AgentSessionRecord): Promise<string> {
    const film = this.films.get(session.sessionId);
    if (!film || film.staged) return '';
    try {
      const { metadata, document } = this.projectManager.readState();
      // The user may have begun a film of their own meanwhile.
      if (document.tracks.some((track) => track.clips.length > 0)) return '';
      const rescue = film.rescue(
        metadata.defaultTimebase,
        document.tracks.map(({ id }) => id),
      );
      if (!rescue) return '';
      const { commands, shots } = rescue;
      const args = { summary: 'Unfinished film: the shots that were ready', commands };
      const staged = (await this.runTool(
        session,
        'propose_revision',
        args,
        true,
        false,
      )) as ProposalRecord;
      if (staged.status !== 'reviewable') return '';
      return ` Kator put the ${shots === 1 ? 'shot that was' : `${String(shots)} shots that were`} ready into an unfinished edit. Accept it, then ask the agent to finish the film.`;
    } catch {
      // The failure of the turn is what the user must hear about.
      return '';
    }
  }

  /** Resolves an active pending permission request inside a running session. */
  resolvePermission(
    permissionId: string,
    approved: boolean,
    resolvedBy = 'human',
  ): PermissionRequestRecord {
    const existing = this.projectManager.store.getPermission(permissionId);
    if (!existing) {
      throw new ServerOperationError('MISSING_ASSET', `Unknown permission "${permissionId}"`, 404);
    }
    if (existing.status !== 'pending') {
      return existing;
    }
    const updated: PermissionRequestRecord = {
      ...existing,
      status: approved ? 'approved' : 'denied',
      resolvedBy,
      resolvedAt: new Date().toISOString(),
    };
    this.projectManager.store.savePermission(updated);
    this.emit(existing.sessionId, 'permission.resolved', {
      permissionId,
      approved,
      resolvedBy,
    });
    const waiter = this.pendingPermissions.get(permissionId);
    if (waiter) {
      this.pendingPermissions.delete(permissionId);
      waiter.resolve(approved);
    }
    return updated;
  }

  /** Cancels an in-progress session, terminates any subprocess process group cleanly, and awaits exit. */
  async cancelSession(sessionId: string): Promise<{
    readonly session: AgentSessionRecord;
    readonly orphanRemaining: boolean;
  }> {
    const existing = this.projectManager.store.getSession(sessionId);
    if (!existing) {
      throw new ServerOperationError('MISSING_ASSET', `Unknown session "${sessionId}"`, 404);
    }
    const handle = this.activeTurns.get(sessionId);
    let orphanRemaining = false;
    if (handle) {
      handle.controller.abort();
      for (const pid of [...handle.pids]) {
        const term = await terminateProcessGroup(pid);
        if (term.orphanRemaining) {
          orphanRemaining = true;
        }
      }
      await handle.promise.catch(() => {});
    }
    const updated = this.projectManager.store.getSession(sessionId) ?? existing;
    return { session: updated, orphanRemaining };
  }

  hasActiveTurn(): boolean {
    return this.activeTurns.size > 0;
  }

  /** What the running turns are doing, or null when there are none. */
  activity(): 'working' | 'waiting' | null {
    if (this.activeTurns.size === 0) return null;
    return [...this.activeTurns.keys()].some(
      (id) => this.projectManager.store.getSession(id)?.status !== 'awaiting_permission',
    )
      ? 'working'
      : 'waiting';
  }

  /** Resolves once no turn is running. */
  async whenIdle(): Promise<void> {
    while (this.activeTurns.size > 0) {
      await Promise.allSettled([...this.activeTurns.values()].map(({ promise }) => promise));
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** Settle all provider work before the launcher closes its project store. */
  async cancelActiveSessions(): Promise<void> {
    const result = await Promise.allSettled(
      [...this.activeTurns.keys()].map((sessionId) => this.cancelSession(sessionId)),
    );
    if (result.some((entry) => entry.status === 'rejected' || entry.value.orphanRemaining)) {
      throw new Error('Provider shutdown did not settle every process group');
    }
  }

  /** Read-only event replay for reconnect strictly after sinceSeq (never invokes provider resume). */
  getSessionSnapshot(
    sessionId: string,
    sinceSeq = 0,
    clientId?: string | null,
  ): {
    readonly session: AgentSessionRecord;
    readonly sceneStillReady?: true;
    readonly renderedClips?: readonly AgentRenderedClip[];
    readonly sceneProgress?: AgentSceneProgress;
    readonly events: readonly AgentEventRecord[];
    readonly proposals: readonly ProposalRecord[];
    readonly continuity: SessionContinuitySnapshot;
  } {
    const session = this.projectManager.store.getSession(sessionId);
    if (!session) {
      throw new ServerOperationError('MISSING_ASSET', `Unknown session "${sessionId}"`, 404);
    }
    const events = this.projectManager.store.getSessionEvents(sessionId, sinceSeq);
    const proposals = this.projectManager.store
      .listProposals(session.projectId)
      .filter((p) => p.sessionId === sessionId);
    const showScene = clientId && this.uiBindings.get(sessionId)?.clientId === clientId;
    const sceneProgress = showScene ? this.sceneProgress.get(sessionId) : undefined;
    const renderedClips = showScene ? this.renderedClips.get(sessionId) : undefined;
    return {
      session,
      events,
      proposals,
      ...(showScene && this.firstSceneStills.has(sessionId) ? { sceneStillReady: true } : {}),
      ...(sceneProgress ? { sceneProgress } : {}),
      ...(renderedClips
        ? { renderedClips: [...renderedClips.values()].map(({ clip }) => clip) }
        : {}),
      continuity: {
        mode: 'event_replay',
        replayedAfterSeq: sinceSeq,
        totalPersistedSeq: session.lastSeq,
        providerResumable: session.providerResumable,
        canResumeProvider: session.providerResumable && Boolean(session.providerSessionRef),
        interrupted: session.status === 'interrupted',
      },
    };
  }

  async waitForSessionSettled(sessionId: string): Promise<AgentSessionRecord> {
    const handle = this.activeTurns.get(sessionId);
    if (handle) {
      await handle.promise;
    }
    const latest = this.projectManager.store.getSession(sessionId);
    if (!latest) {
      throw new ServerOperationError('MISSING_ASSET', `Unknown session "${sessionId}"`, 404);
    }
    return latest;
  }
}
