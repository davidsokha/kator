import type {
  AgentEventRecord,
  AgentSessionRecord,
  AgentUsageMetrics,
  CheckpointRecord,
  EditRequest,
  PermissionRequestRecord,
  ProjectMetadata,
  ProposalRecord,
  ProviderKind,
  RecoveryJournalRecord,
  UiClientRegistration,
  UiCommandEnvelope,
  UiCommandResult,
} from '@kator/contracts';
import type { ParsedFilmDocument, ProposalComparison } from '@kator/core';

export interface ProjectSnapshotResponse {
  readonly metadata: ProjectMetadata;
  readonly document?: ParsedFilmDocument;
  readonly checkpoints: readonly CheckpointRecord[];
  readonly proposals: readonly ProposalRecord[];
  readonly sessions: readonly AgentSessionRecord[];
  readonly availableProviders?: readonly ProviderKind[];
  readonly unreconciledJournals: readonly RecoveryJournalRecord[];
}

export interface SessionSnapshotResponse {
  readonly session: AgentSessionRecord;
  readonly events: readonly AgentEventRecord[];
  readonly proposals: readonly ProposalRecord[];
  readonly continuity?: {
    readonly mode: 'event_replay' | 'provider_resumed';
    readonly replayedAfterSeq: number;
    readonly totalPersistedSeq: number;
    readonly providerResumable: boolean;
    readonly canResumeProvider: boolean;
    readonly interrupted: boolean;
  };
}

export interface RpcConnectionConfig {
  readonly baseUrl: string;
  readonly capabilityToken: string;
}

/** Formats reported usage metrics faithfully without fabricating zeroes for unavailable fields. */
export function formatSessionUsageLabel(usage: AgentUsageMetrics): string {
  if (!usage.available) {
    return 'Usage: unavailable';
  }
  const inTok = usage.inputTokens ?? 'unavailable';
  const outTok = usage.outputTokens ?? 'unavailable';
  return `Tokens in=${String(inTok)} / out=${String(outTok)}`;
}

/** Evaluates whether a staged proposal can currently be approved against activeRevision. */
export function canApproveProposal(
  proposal: ProposalRecord,
  activeRevision: string,
  hasUnreconciledState: boolean,
): { allowed: boolean; reason: string | null } {
  if (hasUnreconciledState) {
    return { allowed: false, reason: 'Unreconciled recovery journal — reconcile project first' };
  }
  if (proposal.status !== 'reviewable') {
    return { allowed: false, reason: `Proposal status is "${proposal.status}"` };
  }
  if (proposal.baseRevision !== activeRevision) {
    return {
      allowed: false,
      reason: `STALE_REVISION: targets ${proposal.baseRevision}, active is ${activeRevision}`,
    };
  }
  return { allowed: true, reason: null };
}

const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Uses the page's loopback name for a loopback server URL. Browsers treat `localhost` and
 * `127.0.0.1` as different sites, and the server refuses cross-site media requests, so a page
 * opened on `localhost` must also reach the server as `localhost`. Other URLs are unchanged.
 */
export function alignLoopbackServerUrl(serverUrl: string, pageHostname: string): string {
  let parsed: URL;
  try {
    parsed = new URL(serverUrl);
  } catch {
    return serverUrl;
  }
  const pageHost = pageHostname === '::1' ? '[::1]' : pageHostname;
  if (!LOOPBACK_NAMES.has(parsed.hostname) || !LOOPBACK_NAMES.has(pageHost)) return serverUrl;
  if (parsed.hostname === pageHost) return serverUrl;
  parsed.hostname = pageHost;
  return parsed.origin;
}

/** A signed, read-only preview URL for one registered asset. */
export interface MediaGrant {
  readonly assetId: string;
  readonly url: string;
  readonly expiresAt: string;
  /** False when the server found no original on disk for this asset. */
  readonly available: boolean;
}

/** A refused RPC call, keeping the server's error code and HTTP status. */
export class KatorRpcError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'KatorRpcError';
  }
}

/** Typed loopback RPC client for Kator local server agent & proposal actions. */
export class KatorAgentRpcClient {
  constructor(private readonly conn: RpcConnectionConfig) {}

  private async request<T>(
    method: string,
    pathname: string,
    body?: unknown,
    init: { readonly signal?: AbortSignal; readonly keepalive?: boolean } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.conn.capabilityToken}`,
    };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(`${this.conn.baseUrl}${pathname}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(init.signal ? { signal: init.signal } : {}),
      ...(init.keepalive ? { keepalive: true } : {}),
    });
    const parsed = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      const code = typeof parsed['error'] === 'string' ? parsed['error'] : 'RPC_ERROR';
      const msg = typeof parsed['message'] === 'string' ? parsed['message'] : res.statusText;
      throw new KatorRpcError(code, res.status, msg);
    }
    return parsed as T;
  }

  getProjectSnapshot(projectId: string): Promise<ProjectSnapshotResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}`);
  }

  /**
   * Requests short-lived, per-asset preview URLs. Media elements cannot send the bearer token, so
   * the server signs one URL per registered original; the token itself never appears in a URL.
   */
  async createMediaGrants(projectId: string): Promise<readonly MediaGrant[]> {
    const response = await this.request<{
      grants: Array<Omit<MediaGrant, 'url' | 'available'> & { path: string; available?: boolean }>;
    }>('POST', `/api/projects/${encodeURIComponent(projectId)}/media-grants`);
    return response.grants.map((grant) => ({
      assetId: grant.assetId,
      url: `${this.conn.baseUrl}${grant.path}`,
      expiresAt: grant.expiresAt,
      // Older servers do not report availability; treat their media as present.
      available: grant.available !== false,
    }));
  }

  private async fetchTemplatePng(
    endpoint: string,
    signal?: AbortSignal,
  ): Promise<{ image: Blob; durationSeconds: number }> {
    const res = await fetch(endpoint, {
      headers: { authorization: `Bearer ${this.conn.capabilityToken}` },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      let code = 'TEMPLATE_RENDER_FAILED';
      let message = res.statusText;
      try {
        const parsed = (await res.json()) as Record<string, unknown>;
        if (typeof parsed['error'] === 'string') code = parsed['error'];
        if (typeof parsed['message'] === 'string') message = parsed['message'];
      } catch {
        // Not JSON; keep the status text.
      }
      throw new KatorRpcError(code, res.status, message);
    }
    const durationSeconds = Number(res.headers.get('x-kator-template-duration'));
    if (!(durationSeconds > 0)) {
      throw new KatorRpcError('TEMPLATE_RENDER_FAILED', res.status, 'No template duration');
    }
    return { image: await res.blob(), durationSeconds };
  }

  /** A template clip's PNG for the preview, as drawn for `revision` (refused if not active). */
  async getTemplateImage(
    projectId: string,
    clipId: string,
    revision: string,
    signal?: AbortSignal,
  ): Promise<{ image: Blob; durationSeconds: number }> {
    return this.fetchTemplatePng(
      `${this.conn.baseUrl}/api/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(clipId)}?revision=${encodeURIComponent(revision)}`,
      signal,
    );
  }

  /** Non-destructive template PNG for a staged proposal's "After" preview. */
  async getProposalTemplateImage(
    projectId: string,
    proposalId: string,
    clipId: string,
    baseRevision: string,
    signal?: AbortSignal,
  ): Promise<{ image: Blob; durationSeconds: number }> {
    return this.fetchTemplatePng(
      `${this.conn.baseUrl}/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/templates/${encodeURIComponent(clipId)}?baseRevision=${encodeURIComponent(baseRevision)}`,
      signal,
    );
  }

  async getProposalReview(
    projectId: string,
    proposalId: string,
  ): Promise<{ readonly proposal: ProposalRecord; readonly comparison: ProposalComparison }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/review`,
    );
  }

  startSession(input: {
    readonly projectId: string;
    readonly provider: ProviderKind;
    readonly model: string;
    readonly prompt: string;
    readonly consentGranted: boolean;
    readonly sessionId?: string;
    /** This window; the agent's UI tools reach only it. */
    readonly uiClientId?: string;
  }): Promise<AgentSessionRecord> {
    return this.request('POST', `/api/projects/${encodeURIComponent(input.projectId)}/sessions`, {
      provider: input.provider,
      model: input.model,
      prompt: input.prompt,
      consentGranted: input.consentGranted,
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.uiClientId !== undefined ? { uiClientId: input.uiClientId } : {}),
    });
  }

  resumeSession(
    projectId: string,
    sessionId: string,
    input: {
      readonly prompt: string;
      readonly consentGranted: boolean;
      readonly uiClientId?: string;
    },
  ): Promise<AgentSessionRecord> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/resume`,
      input,
    );
  }

  getSessionSnapshot(
    projectId: string,
    sessionId: string,
    sinceSeq = 0,
  ): Promise<SessionSnapshotResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}?sinceSeq=${String(sinceSeq)}`,
    );
  }

  cancelSession(projectId: string, sessionId: string): Promise<{ session: AgentSessionRecord }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/cancel`,
      {},
    );
  }

  resolvePermission(
    projectId: string,
    permissionId: string,
    approved: boolean,
  ): Promise<PermissionRequestRecord> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/permissions/${encodeURIComponent(permissionId)}`,
      { approved },
    );
  }

  /** Starts an authoritative MP4 export for `baseRevision`. */
  startExport(
    projectId: string,
    baseRevision: string,
    outputFilename?: string,
  ): Promise<{
    jobId: string;
    projectId: string;
    revision: string;
    status: 'running' | 'completed' | 'cancelled' | 'failed';
    progress: number;
    outputPath?: string;
    error?: string;
  }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/export`, {
      baseRevision,
      ...(outputFilename ? { outputFilename } : {}),
    });
  }

  /** Polls live status and progress for an export job. */
  getExportStatus(
    projectId: string,
    jobId: string,
  ): Promise<{
    jobId: string;
    projectId: string;
    revision: string;
    status: 'running' | 'completed' | 'cancelled' | 'failed';
    progress: number;
    outputPath?: string;
    error?: string;
  }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/export/${encodeURIComponent(jobId)}`,
    );
  }

  /** Cancels an active export job. */
  cancelExport(
    projectId: string,
    jobId: string,
  ): Promise<{ cancelled: boolean; job: { jobId: string; status: string } }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/export/${encodeURIComponent(jobId)}/cancel`,
      {},
    );
  }

  /** Registers this window for agent UI commands. The bearer token still authorizes the call. */
  registerUiClient(projectId: string, clientId: string): Promise<UiClientRegistration> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/ui-clients`, {
      clientId,
    });
  }

  /** Long-polls for this window's UI commands; answers with none when the poll times out. */
  async pollUiCommands(
    projectId: string,
    clientId: string,
    signal: AbortSignal,
  ): Promise<readonly UiCommandEnvelope[]> {
    const out = await this.request<{ commands?: unknown }>(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/ui-clients/${encodeURIComponent(clientId)}/commands`,
      undefined,
      { signal },
    );
    return Array.isArray(out.commands) ? (out.commands as UiCommandEnvelope[]) : [];
  }

  postUiCommandResult(
    projectId: string,
    clientId: string,
    commandId: string,
    result: UiCommandResult,
  ): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/ui-clients/${encodeURIComponent(clientId)}/commands/${encodeURIComponent(commandId)}/result`,
      { result },
    );
  }

  /** Tells the server this window is gone; `keepalive` lets it finish while the page unloads. */
  disconnectUiClient(projectId: string, clientId: string): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/ui-clients/${encodeURIComponent(clientId)}/disconnect`,
      {},
      { keepalive: true },
    );
  }

  approveProposal(projectId: string, proposalId: string, baseRevision: string): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/approve`,
      { baseRevision },
    );
  }

  rejectProposal(projectId: string, proposalId: string, reason: string): Promise<ProposalRecord> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/reject`,
      { reason },
    );
  }

  applyHumanEdit(projectId: string, editRequest: EditRequest): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/commands`,
      editRequest,
    );
  }

  restoreCheckpoint(
    projectId: string,
    checkpointId: string,
    options: { expectedRevision: string },
  ): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/checkpoints/${encodeURIComponent(checkpointId)}/restore`,
      options,
    );
  }

  reconcileRecovery(projectId: string, strategy: 'rollback' | 'complete_commit'): Promise<unknown> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/reconcile`, {
      strategy,
    });
  }
}
