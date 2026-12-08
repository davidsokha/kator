import { randomUUID } from 'node:crypto';
import type {
  AgentEventRecord,
  AgentEventType,
  AgentSessionRecord,
  PermissionRequestRecord,
  ProposalRecord,
  ProviderKind,
} from '@kator/contracts';
import { ServerOperationError, type ProjectManager } from '../project/project-manager.js';
import { redactSensitiveText } from '../security.js';
import {
  terminateProcessGroup,
  type ProviderAdapter,
  type ProviderRuntimePolicy,
} from './provider-adapter.js';
import { ScopedProjectToolRouter } from './tool-router.js';

interface RunningTurnHandle {
  readonly controller: AbortController;
  readonly pids: Set<number>;
  readonly promise: Promise<void>;
}

/**
 * Coordinates local AI sessions, permission prompts, redacted SQLite event streams, session
 * reconnect, and OS process-group cancellation across shared ProviderAdapter implementations.
 */
export class SessionManager {
  private readonly adapters = new Map<ProviderKind, ProviderAdapter>();
  private readonly toolRouter: ScopedProjectToolRouter;
  private readonly activeTurns = new Map<string, RunningTurnHandle>();
  private readonly pendingPermissions = new Map<
    string,
    { resolve: (granted: boolean) => void; sessionId: string }
  >();
  private readonly autoApprovePermissions: boolean;
  private readonly policy: ProviderRuntimePolicy;

  constructor(
    private readonly projectManager: ProjectManager,
    options: {
      readonly adapters: readonly ProviderAdapter[];
      readonly policy?: ProviderRuntimePolicy;
      readonly autoApprovePermissions?: boolean;
    },
  ) {
    for (const adapter of options.adapters) {
      this.adapters.set(adapter.kind, adapter);
    }
    this.toolRouter = new ScopedProjectToolRouter(projectManager);
    this.policy = options.policy ?? { allowLiveExecution: false };
    this.autoApprovePermissions = options.autoApprovePermissions ?? false;
  }

  /** Starts an asynchronous provider session and persists events in SQLite for reconnect replay. */
  startSession(input: {
    readonly provider: ProviderKind;
    readonly model: string;
    readonly prompt: string;
    readonly consentGranted: boolean;
    readonly sessionId?: string;
    readonly threadId?: string;
  }): AgentSessionRecord {
    const adapter = this.adapters.get(input.provider);
    if (!adapter) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        `Provider adapter "${input.provider}" is not registered`,
        400,
      );
    }
    if (!input.consentGranted) {
      throw new ServerOperationError(
        'PROVIDER_CONSENT_REQUIRED',
        'Explicit user consent is required before starting an agent session',
        403,
      );
    }
    if (input.provider !== 'mock') {
      const hasHermeticBinary =
        (input.provider === 'codex' && Boolean(this.policy.codexExecutablePath)) ||
        (input.provider === 'claude' && Boolean(this.policy.claudeExecutablePath));
      if (!hasHermeticBinary && !this.policy.allowLiveExecution) {
        throw new ServerOperationError(
          'PROVIDER_CONSENT_REQUIRED',
          `Live "${input.provider}" CLI execution requires explicit runtime authorization`,
          403,
        );
      }
    }

    const { metadata } = this.projectManager.readState();
    const sessionId = input.sessionId ?? `sess-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const record: AgentSessionRecord = {
      sessionId,
      projectId: metadata.projectId,
      provider: input.provider,
      model: input.model,
      threadId: input.threadId ?? `thread-${randomUUID().slice(0, 8)}`,
      baseRevision: metadata.activeRevision,
      status: 'running',
      consentGranted: true,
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
    this.projectManager.store.upsertSession(record);
    this.emit(sessionId, 'session.started', {
      provider: input.provider,
      model: input.model,
      baseRevision: metadata.activeRevision,
    });

    const controller = new AbortController();
    const pids = new Set<number>();
    const turnPromise = this.executeTurn(adapter, record, input.prompt, controller.signal, pids);
    this.activeTurns.set(sessionId, { controller, pids, promise: turnPromise });
    return this.projectManager.store.getSession(sessionId) ?? record;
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

  private emit(sessionId: string, type: AgentEventType, payload: Record<string, unknown>): void {
    const session = this.projectManager.store.getSession(sessionId);
    if (!session) return;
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
  }

  private async executeTurn(
    adapter: ProviderAdapter,
    session: AgentSessionRecord,
    prompt: string,
    signal: AbortSignal,
    pids: Set<number>,
  ): Promise<void> {
    const approvedPermissions = new Set<string>();
    try {
      const result = await adapter.runTurn({
        sessionId: session.sessionId,
        projectId: session.projectId,
        provider: session.provider,
        model: session.model,
        threadId: session.threadId,
        baseRevision: session.baseRevision,
        prompt,
        consentGranted: session.consentGranted,
        policy: this.policy,
        sandboxReadDir: this.projectManager.projectDir,
        signal,
        registerProcessGroup: (pid) => {
          pids.add(pid);
        },
        unregisterProcessGroup: (pid) => {
          pids.delete(pid);
        },
        emitEvent: (type, payload) => this.emit(session.sessionId, type, payload),
        callTool: async (toolName, args) => {
          this.emit(session.sessionId, 'tool.called', { toolName });
          const out = await this.toolRouter.execute({
            sessionId: session.sessionId,
            toolName,
            args,
            permissionApproved: approvedPermissions.has(toolName),
          });
          if (out.stagedProposal) {
            this.emit(session.sessionId, 'proposal.staged', {
              proposalId: out.stagedProposal.proposalId,
              status: out.stagedProposal.status,
              baseRevision: out.stagedProposal.baseRevision,
            });
          }
          return out.result;
        },
        requestPermission: async (toolName, summary, scope) => {
          if (scope === 'write_blocked') {
            return false;
          }
          if (this.autoApprovePermissions) {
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
      });

      const latest = this.projectManager.store.getSession(session.sessionId);
      if (latest && latest.status !== 'cancelled') {
        this.emit(session.sessionId, 'usage.recorded', {
          available: result.usage.available,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
        });
        this.emit(session.sessionId, 'session.completed', {
          message: result.message,
          proposalId: result.stagedProposal?.proposalId ?? null,
        });
        const refreshed = this.projectManager.store.getSession(session.sessionId);
        if (refreshed) {
          this.projectManager.store.upsertSession({
            ...refreshed,
            threadId: result.threadId,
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
        const message = redactSensitiveText(
          err instanceof Error ? err.message : String(err),
          [],
          [this.projectManager.projectDir, this.projectManager.runtimeDir],
        );
        this.emit(session.sessionId, 'session.failed', { code, message });
        const afterEmit = this.projectManager.store.getSession(session.sessionId);
        if (afterEmit) {
          this.projectManager.store.upsertSession({
            ...afterEmit,
            status: 'failed',
            errorCode: code,
            errorMessage: message,
            updatedAt: new Date().toISOString(),
          });
        }
      }
    } finally {
      this.activeTurns.delete(session.sessionId);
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

  /** Returns persisted session state and ordered events strictly after sinceSeq (supports reconnect). */
  getSessionSnapshot(
    sessionId: string,
    sinceSeq = 0,
  ): {
    readonly session: AgentSessionRecord;
    readonly events: readonly AgentEventRecord[];
    readonly proposals: readonly ProposalRecord[];
  } {
    const session = this.projectManager.store.getSession(sessionId);
    if (!session) {
      throw new ServerOperationError('MISSING_ASSET', `Unknown session "${sessionId}"`, 404);
    }
    const events = this.projectManager.store.getSessionEvents(sessionId, sinceSeq);
    const proposals = this.projectManager.store
      .listProposals(session.projectId)
      .filter((p) => p.sessionId === sessionId);
    return { session, events, proposals };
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
