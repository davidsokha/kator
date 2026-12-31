import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type {
  AgentEventRecord,
  AgentSessionRecord,
  AgentSessionStatus,
  AgentUsageMetrics,
  CheckpointRecord,
  EditCommand,
  KatorErrorCode,
  PermissionRequestRecord,
  PermissionStatus,
  ProposalDiffSummary,
  ProposalRecord,
  ProposalStatus,
  RecoveryJournalRecord,
  RecoveryJournalState,
} from '@kator/contracts';
import type * as SqliteTypes from 'node:sqlite';

const require = createRequire(import.meta.url);
// Load node:sqlite dynamically without top-level static warnings when importing types only,
// while still giving strict compile-time DatabaseSync types.
const sqliteMod = require('node:sqlite') as typeof SqliteTypes;

interface RawSessionRow {
  session_id: string;
  project_id: string;
  provider: AgentSessionRecord['provider'];
  model: string;
  reasoning_effort: string | null;
  thread_id: string;
  base_revision: string;
  status: AgentSessionStatus;
  consent_granted: number;
  provider_resumable: number;
  provider_session_ref: string | null;
  last_seq: number;
  error_code: string | null;
  error_message: string | null;
  usage_json: string;
  created_at: string;
  updated_at: string;
}

interface RawEventRow {
  seq: number;
  session_id: string;
  type: AgentEventRecord['type'];
  payload_json: string;
  timestamp: string;
}

interface RawPermissionRow {
  permission_id: string;
  session_id: string;
  project_id: string;
  tool_name: string;
  summary: string;
  scope: PermissionRequestRecord['scope'];
  status: PermissionStatus;
  resolved_by: string | null;
  created_at: string;
  resolved_at: string | null;
}

interface RawProposalRow {
  proposal_id: string;
  session_id: string | null;
  project_id: string;
  request_id: string;
  base_revision: string;
  proposal_hash: string;
  status: ProposalStatus;
  summary: string;
  commands_json: string;
  diff_json: string;
  created_at: string;
  updated_at: string;
  rejection_reason: string | null;
  agent_name: string | null;
}

interface RawCheckpointRow {
  checkpoint_id: string;
  revision_id: string;
  parent_revision_id: string | null;
  git_commit_sha: string;
  author_kind: CheckpointRecord['authorKind'];
  source_id: string;
  summary: string;
  created_at: string;
}

interface RawJournalRow {
  journal_id: string;
  project_id: string;
  operation_type: RecoveryJournalRecord['operationType'];
  request_id: string;
  from_revision: string;
  target_revision: string;
  staging_path: string | null;
  backup_path: string | null;
  state: RecoveryJournalState;
  error_message: string | null;
  payload_hash: string | null;
  author_kind: CheckpointRecord['authorKind'] | null;
  source_id: string | null;
  summary: string | null;
  created_at: string;
  updated_at: string;
}

export interface StoredJournalDetails extends RecoveryJournalRecord {
  readonly stagingPath: string | null;
  readonly backupPath: string | null;
  readonly payloadHash?: string | null;
  readonly authorKind?: CheckpointRecord['authorKind'] | null;
  readonly sourceId?: string | null;
  readonly summary?: string | null;
}

/** SQLite WAL operational store for sessions, events, permissions, proposals, checkpoints, idempotency, and recovery. */
export class KatorSqliteStore {
  private readonly db: SqliteTypes.DatabaseSync;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new sqliteMod.DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        reasoning_effort TEXT,
        thread_id TEXT NOT NULL,
        base_revision TEXT NOT NULL,
        status TEXT NOT NULL,
        consent_granted INTEGER NOT NULL,
        provider_resumable INTEGER NOT NULL DEFAULT 0,
        provider_session_ref TEXT,
        last_seq INTEGER NOT NULL DEFAULT 0,
        error_code TEXT,
        error_message TEXT,
        usage_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_events (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        PRIMARY KEY (session_id, seq)
      );

      CREATE TABLE IF NOT EXISTS permissions (
        permission_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        summary TEXT NOT NULL,
        scope TEXT NOT NULL,
        status TEXT NOT NULL,
        resolved_by TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS proposals (
        proposal_id TEXT PRIMARY KEY,
        session_id TEXT,
        project_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        base_revision TEXT NOT NULL,
        proposal_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        summary TEXT NOT NULL,
        commands_json TEXT NOT NULL,
        diff_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        rejection_reason TEXT
      );

      CREATE TABLE IF NOT EXISTS checkpoints (
        checkpoint_id TEXT PRIMARY KEY,
        revision_id TEXT NOT NULL UNIQUE,
        parent_revision_id TEXT,
        git_commit_sha TEXT NOT NULL,
        author_kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        project_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, request_id)
      );

      CREATE TABLE IF NOT EXISTS recovery_journal (
        journal_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        operation_type TEXT NOT NULL,
        request_id TEXT NOT NULL,
        from_revision TEXT NOT NULL,
        target_revision TEXT NOT NULL,
        staging_path TEXT,
        backup_path TEXT,
        state TEXT NOT NULL,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        payload_hash TEXT,
        author_kind TEXT,
        source_id TEXT,
        summary TEXT
      );
    `);

    const cols = this.db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name?: string }>;
    const colNames = new Set(cols.map((c) => c.name ?? ''));
    if (!colNames.has('provider_resumable')) {
      this.db.exec(
        'ALTER TABLE sessions ADD COLUMN provider_resumable INTEGER NOT NULL DEFAULT 0;',
      );
    }
    if (!colNames.has('provider_session_ref')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN provider_session_ref TEXT;');
    }
    if (!colNames.has('reasoning_effort')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN reasoning_effort TEXT;');
    }
    const proposalCols = this.db.prepare('PRAGMA table_info(proposals)').all() as Array<{
      name?: string;
    }>;
    if (!proposalCols.some((c) => c.name === 'agent_name')) {
      this.db.exec('ALTER TABLE proposals ADD COLUMN agent_name TEXT;');
    }
    const journalCols = this.db.prepare('PRAGMA table_info(recovery_journal)').all() as Array<{
      name?: string;
    }>;
    const journalColNames = new Set(journalCols.map((c) => c.name ?? ''));
    for (const column of ['payload_hash', 'author_kind', 'source_id', 'summary'] as const) {
      if (!journalColNames.has(column)) {
        this.db.exec(`ALTER TABLE recovery_journal ADD COLUMN ${column} TEXT;`);
      }
    }
  }

  private mapSession(row: RawSessionRow): AgentSessionRecord {
    return {
      sessionId: row.session_id,
      projectId: row.project_id,
      provider: row.provider,
      model: row.model,
      ...(row.reasoning_effort ? { reasoningEffort: row.reasoning_effort } : {}),
      threadId: row.thread_id,
      baseRevision: row.base_revision,
      status: row.status,
      consentGranted: row.consent_granted === 1,
      providerResumable: row.provider_resumable === 1,
      providerSessionRef: row.provider_session_ref ?? null,
      lastSeq: row.last_seq,
      ...(row.error_code ? { errorCode: row.error_code as KatorErrorCode } : {}),
      ...(row.error_message ? { errorMessage: row.error_message } : {}),
      usage: JSON.parse(row.usage_json) as AgentUsageMetrics,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createSession(session: AgentSessionRecord): boolean {
    const info = this.db
      .prepare(
        `INSERT OR IGNORE INTO sessions (
          session_id, project_id, provider, model, reasoning_effort, thread_id, base_revision,
          status, consent_granted, provider_resumable, provider_session_ref, last_seq,
          error_code, error_message, usage_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.sessionId,
        session.projectId,
        session.provider,
        session.model,
        session.reasoningEffort ?? null,
        session.threadId,
        session.baseRevision,
        session.status,
        session.consentGranted ? 1 : 0,
        session.providerResumable ? 1 : 0,
        session.providerSessionRef,
        session.lastSeq,
        session.errorCode ?? null,
        session.errorMessage ?? null,
        JSON.stringify(session.usage),
        session.createdAt,
        session.updatedAt,
      );
    return Number(info.changes) > 0;
  }

  upsertSession(session: AgentSessionRecord): void {
    this.db
      .prepare(
        `INSERT INTO sessions (
          session_id, project_id, provider, model, reasoning_effort, thread_id, base_revision,
          status, consent_granted, provider_resumable, provider_session_ref, last_seq,
          error_code, error_message, usage_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          thread_id = excluded.thread_id,
          reasoning_effort = excluded.reasoning_effort,
          status = excluded.status,
          provider_resumable = excluded.provider_resumable,
          provider_session_ref = excluded.provider_session_ref,
          last_seq = excluded.last_seq,
          error_code = excluded.error_code,
          error_message = excluded.error_message,
          usage_json = excluded.usage_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        session.sessionId,
        session.projectId,
        session.provider,
        session.model,
        session.reasoningEffort ?? null,
        session.threadId,
        session.baseRevision,
        session.status,
        session.consentGranted ? 1 : 0,
        session.providerResumable ? 1 : 0,
        session.providerSessionRef,
        session.lastSeq,
        session.errorCode ?? null,
        session.errorMessage ?? null,
        JSON.stringify(session.usage),
        session.createdAt,
        session.updatedAt,
      );
  }

  getSession(sessionId: string): AgentSessionRecord | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId) as
      RawSessionRow | undefined;
    return row ? this.mapSession(row) : null;
  }

  listSessions(projectId: string): AgentSessionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM sessions WHERE project_id = ? ORDER BY created_at ASC')
      .all(projectId) as unknown as RawSessionRow[];
    return rows.map((r) => this.mapSession(r));
  }

  appendSessionEvent(event: AgentEventRecord): void {
    this.db
      .prepare(
        `INSERT INTO session_events (session_id, seq, type, payload_json, timestamp)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(event.sessionId, event.seq, event.type, JSON.stringify(event.payload), event.timestamp);
  }

  getSessionEvents(sessionId: string, sinceSeq = 0): AgentEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM session_events WHERE session_id = ? AND seq > ? ORDER BY seq ASC')
      .all(sessionId, sinceSeq) as unknown as RawEventRow[];
    return rows.map((r) => ({
      seq: r.seq,
      sessionId: r.session_id,
      type: r.type,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
      timestamp: r.timestamp,
    }));
  }

  savePermission(perm: PermissionRequestRecord): void {
    this.db
      .prepare(
        `INSERT INTO permissions (
          permission_id, session_id, project_id, tool_name, summary,
          scope, status, resolved_by, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(permission_id) DO UPDATE SET
          status = excluded.status,
          resolved_by = excluded.resolved_by,
          resolved_at = excluded.resolved_at`,
      )
      .run(
        perm.permissionId,
        perm.sessionId,
        perm.projectId,
        perm.toolName,
        perm.summary,
        perm.scope,
        perm.status,
        perm.resolvedBy ?? null,
        perm.createdAt,
        perm.resolvedAt ?? null,
      );
  }

  getPermission(permissionId: string): PermissionRequestRecord | null {
    const r = this.db
      .prepare('SELECT * FROM permissions WHERE permission_id = ?')
      .get(permissionId) as RawPermissionRow | undefined;
    if (!r) return null;
    return {
      permissionId: r.permission_id,
      sessionId: r.session_id,
      projectId: r.project_id,
      toolName: r.tool_name,
      summary: r.summary,
      scope: r.scope,
      status: r.status,
      ...(r.resolved_by ? { resolvedBy: r.resolved_by } : {}),
      createdAt: r.created_at,
      ...(r.resolved_at ? { resolvedAt: r.resolved_at } : {}),
    };
  }

  hasApprovedPermission(sessionId: string, toolName: string): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM permissions WHERE session_id = ? AND tool_name = ? AND status = 'approved'",
        )
        .get(sessionId, toolName) !== undefined
    );
  }

  listPendingPermissionsForSession(sessionId: string): PermissionRequestRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM permissions WHERE session_id = ? AND status = 'pending'")
      .all(sessionId) as unknown as RawPermissionRow[];
    return rows.map((r) => ({
      permissionId: r.permission_id,
      sessionId: r.session_id,
      projectId: r.project_id,
      toolName: r.tool_name,
      summary: r.summary,
      scope: r.scope,
      status: r.status,
      ...(r.resolved_by ? { resolvedBy: r.resolved_by } : {}),
      createdAt: r.created_at,
      ...(r.resolved_at ? { resolvedAt: r.resolved_at } : {}),
    }));
  }

  saveProposal(proposal: ProposalRecord): void {
    this.db
      .prepare(
        `INSERT INTO proposals (
          proposal_id, session_id, project_id, request_id, base_revision,
          proposal_hash, status, summary, commands_json, diff_json,
          created_at, updated_at, rejection_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(proposal_id) DO UPDATE SET
          status = excluded.status,
          updated_at = excluded.updated_at,
          rejection_reason = excluded.rejection_reason`,
      )
      .run(
        proposal.proposalId,
        proposal.sessionId,
        proposal.projectId,
        proposal.requestId,
        proposal.baseRevision,
        proposal.proposalHash,
        proposal.status,
        proposal.summary,
        JSON.stringify(proposal.commands),
        JSON.stringify(proposal.diff),
        proposal.createdAt,
        proposal.updatedAt,
        proposal.rejectionReason ?? null,
      );
  }

  /** Records which outside agent staged a proposal, for the history. */
  setProposalAgent(proposalId: string, agentName: string): void {
    this.db
      .prepare('UPDATE proposals SET agent_name = ? WHERE proposal_id = ?')
      .run(agentName, proposalId);
  }

  private mapProposal(r: RawProposalRow): ProposalRecord {
    return {
      proposalId: r.proposal_id,
      sessionId: r.session_id,
      projectId: r.project_id,
      requestId: r.request_id,
      baseRevision: r.base_revision,
      proposalHash: r.proposal_hash,
      status: r.status,
      summary: r.summary,
      commands: JSON.parse(r.commands_json) as EditCommand[],
      diff: JSON.parse(r.diff_json) as ProposalDiffSummary,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      ...(r.rejection_reason ? { rejectionReason: r.rejection_reason } : {}),
      ...(r.agent_name ? { agentName: r.agent_name } : {}),
    };
  }

  getProposal(proposalId: string): ProposalRecord | null {
    const r = this.db.prepare('SELECT * FROM proposals WHERE proposal_id = ?').get(proposalId) as
      RawProposalRow | undefined;
    return r ? this.mapProposal(r) : null;
  }

  listProposals(projectId: string): ProposalRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM proposals WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as unknown as RawProposalRow[];
    return rows.map((r) => this.mapProposal(r));
  }

  saveCheckpoint(cp: CheckpointRecord): void {
    this.db
      .prepare(
        `INSERT INTO checkpoints (
          checkpoint_id, revision_id, parent_revision_id, git_commit_sha,
          author_kind, source_id, summary, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cp.checkpointId,
        cp.revisionId,
        cp.parentRevisionId,
        cp.gitCommitSha,
        cp.authorKind,
        cp.sourceId,
        cp.summary,
        cp.createdAt,
      );
  }

  getCheckpointByRevision(revisionId: string): CheckpointRecord | null {
    const r = this.db.prepare('SELECT * FROM checkpoints WHERE revision_id = ?').get(revisionId) as
      RawCheckpointRow | undefined;
    if (!r) return null;
    return {
      checkpointId: r.checkpoint_id,
      revisionId: r.revision_id,
      parentRevisionId: r.parent_revision_id,
      gitCommitSha: r.git_commit_sha,
      authorKind: r.author_kind,
      sourceId: r.source_id,
      summary: r.summary,
      createdAt: r.created_at,
    };
  }

  listCheckpoints(): CheckpointRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM checkpoints ORDER BY created_at ASC')
      .all() as unknown as RawCheckpointRow[];
    return rows.map((r) => ({
      checkpointId: r.checkpoint_id,
      revisionId: r.revision_id,
      parentRevisionId: r.parent_revision_id,
      gitCommitSha: r.git_commit_sha,
      authorKind: r.author_kind,
      sourceId: r.source_id,
      summary: r.summary,
      createdAt: r.created_at,
    }));
  }

  getIdempotencyRecord(
    projectId: string,
    requestId: string,
  ): { payloadHash: string; responseJson: string } | null {
    const row = this.db
      .prepare(
        'SELECT payload_hash, response_json FROM idempotency_keys WHERE project_id = ? AND request_id = ?',
      )
      .get(projectId, requestId) as { payload_hash: string; response_json: string } | undefined;
    return row ? { payloadHash: row.payload_hash, responseJson: row.response_json } : null;
  }

  saveIdempotencyRecord(
    projectId: string,
    requestId: string,
    payloadHash: string,
    responseJson: string,
    createdAt: string,
  ): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO idempotency_keys (
          project_id, request_id, payload_hash, response_json, created_at
        ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(projectId, requestId, payloadHash, responseJson, createdAt);
  }

  private mapJournalRow(r: RawJournalRow): StoredJournalDetails {
    return {
      journalId: r.journal_id,
      projectId: r.project_id,
      operationType: r.operation_type,
      requestId: r.request_id,
      fromRevision: r.from_revision,
      targetRevision: r.target_revision,
      stagingPath: r.staging_path,
      backupPath: r.backup_path,
      state: r.state,
      ...(r.error_message ? { errorMessage: r.error_message } : {}),
      payloadHash: r.payload_hash ?? null,
      authorKind: r.author_kind ?? null,
      sourceId: r.source_id ?? null,
      summary: r.summary ?? null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  upsertRecoveryJournal(entry: StoredJournalDetails): void {
    this.db
      .prepare(
        `INSERT INTO recovery_journal (
          journal_id, project_id, operation_type, request_id,
          from_revision, target_revision, staging_path, backup_path,
          state, error_message, payload_hash, author_kind, source_id, summary,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(journal_id) DO UPDATE SET
          state = excluded.state,
          error_message = excluded.error_message,
          updated_at = excluded.updated_at`,
      )
      .run(
        entry.journalId,
        entry.projectId,
        entry.operationType,
        entry.requestId,
        entry.fromRevision,
        entry.targetRevision,
        entry.stagingPath,
        entry.backupPath,
        entry.state,
        entry.errorMessage ?? null,
        entry.payloadHash ?? null,
        entry.authorKind ?? null,
        entry.sourceId ?? null,
        entry.summary ?? null,
        entry.createdAt,
        entry.updatedAt,
      );
  }

  validateRecoveryCompletionRecords(input: {
    readonly journal: StoredJournalDetails;
    readonly checkpoint: CheckpointRecord | null;
    readonly expectedCommitSha: string | null;
    readonly requireExactCheckpointMeta: boolean;
    readonly idempotencyRecord?: {
      readonly projectId: string;
      readonly requestId: string;
      readonly payloadHash: string;
    } | null;
    readonly appliedProposalId?: string | null;
    readonly createError: (message: string) => Error;
  }): {
    readonly existingCheckpoint: CheckpointRecord | null;
    readonly proposal: ProposalRecord | null;
  } {
    const existingCheckpoint = this.getCheckpointByRevision(input.journal.targetRevision);
    if (existingCheckpoint) {
      if (!input.expectedCommitSha || !input.checkpoint) {
        throw input.createError(
          `Cannot complete "${input.journal.journalId}": checkpoint "${input.journal.targetRevision}" already exists before Git commit`,
        );
      }
      const metaMismatch =
        input.requireExactCheckpointMeta &&
        (existingCheckpoint.authorKind !== input.checkpoint.authorKind ||
          existingCheckpoint.sourceId !== input.checkpoint.sourceId ||
          existingCheckpoint.summary !== input.checkpoint.summary);
      if (
        existingCheckpoint.parentRevisionId !== input.checkpoint.parentRevisionId ||
        existingCheckpoint.gitCommitSha !== input.expectedCommitSha ||
        metaMismatch
      ) {
        throw input.createError(
          `Cannot complete "${input.journal.journalId}": existing checkpoint "${input.journal.targetRevision}" does not match journal metadata`,
        );
      }
    }

    if (input.idempotencyRecord) {
      const existingIdemp = this.getIdempotencyRecord(
        input.idempotencyRecord.projectId,
        input.idempotencyRecord.requestId,
      );
      if (existingIdemp) {
        if (input.expectedCommitSha === null) {
          throw input.createError(
            `Cannot complete "${input.journal.journalId}": idempotency record for "${input.idempotencyRecord.requestId}" already exists before Git commit`,
          );
        }
        let storedRevisionId: unknown;
        let storedCommitSha: unknown;
        try {
          const parsed = JSON.parse(existingIdemp.responseJson) as {
            revisionId?: unknown;
            checkpoint?: { gitCommitSha?: unknown };
          };
          storedRevisionId = parsed.revisionId;
          storedCommitSha = parsed.checkpoint?.gitCommitSha;
        } catch {
          throw input.createError(
            `Cannot complete "${input.journal.journalId}": existing idempotency record for "${input.idempotencyRecord.requestId}" is invalid JSON`,
          );
        }
        if (
          existingIdemp.payloadHash !== input.idempotencyRecord.payloadHash ||
          storedRevisionId !== input.journal.targetRevision ||
          storedCommitSha !== input.expectedCommitSha
        ) {
          throw input.createError(
            `Cannot complete "${input.journal.journalId}": existing idempotency record for "${input.idempotencyRecord.requestId}" does not match this revision`,
          );
        }
      }
    }

    let proposal: ProposalRecord | null = null;
    if (input.appliedProposalId) {
      proposal = this.getProposal(input.appliedProposalId);
      if (
        !proposal ||
        proposal.projectId !== input.journal.projectId ||
        proposal.baseRevision !== input.journal.fromRevision
      ) {
        throw input.createError(
          `Cannot complete "${input.journal.journalId}": proposal "${input.appliedProposalId}" is missing or does not match journal`,
        );
      }
      if (proposal.status !== 'reviewable' && proposal.status !== 'applied') {
        throw input.createError(
          `Cannot complete "${input.journal.journalId}": proposal "${input.appliedProposalId}" has incompatible status "${proposal.status}"`,
        );
      }
    }

    return { existingCheckpoint, proposal };
  }

  completeRecoveryJournalAtomically(input: {
    readonly journal: StoredJournalDetails;
    readonly now: string;
    readonly checkpoint: CheckpointRecord;
    readonly requireExactCheckpointMeta: boolean;
    readonly idempotencyRecord?: {
      readonly projectId: string;
      readonly requestId: string;
      readonly payloadHash: string;
      readonly responseJson: string;
    } | null;
    readonly appliedProposalId?: string | null;
    readonly errorMessage?: string | null;
    readonly createError: (message: string) => Error;
  }): { readonly appliedProposalTransition: boolean } {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const { existingCheckpoint, proposal } = this.validateRecoveryCompletionRecords({
        journal: input.journal,
        checkpoint: input.checkpoint,
        expectedCommitSha: input.checkpoint.gitCommitSha,
        requireExactCheckpointMeta: input.requireExactCheckpointMeta,
        idempotencyRecord: input.idempotencyRecord ?? null,
        appliedProposalId: input.appliedProposalId ?? null,
        createError: input.createError,
      });
      if (!existingCheckpoint) {
        this.saveCheckpoint(input.checkpoint);
      }
      if (
        input.idempotencyRecord &&
        !this.getIdempotencyRecord(
          input.idempotencyRecord.projectId,
          input.idempotencyRecord.requestId,
        )
      ) {
        this.saveIdempotencyRecord(
          input.idempotencyRecord.projectId,
          input.idempotencyRecord.requestId,
          input.idempotencyRecord.payloadHash,
          input.idempotencyRecord.responseJson,
          input.now,
        );
      }
      let appliedProposalTransition = false;
      if (proposal && proposal.status === 'reviewable') {
        this.saveProposal({ ...proposal, status: 'applied', updatedAt: input.now });
        appliedProposalTransition = true;
      }

      this.upsertRecoveryJournal({
        ...input.journal,
        state: 'committed',
        ...(input.errorMessage !== undefined && input.errorMessage !== null
          ? { errorMessage: input.errorMessage }
          : {}),
        updatedAt: input.now,
      });
      this.db.exec('COMMIT;');
      return { appliedProposalTransition };
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  getOpenRecoveryJournals(projectId: string): StoredJournalDetails[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM recovery_journal
         WHERE project_id = ? AND state NOT IN ('committed', 'rolled_back')
         ORDER BY created_at ASC`,
      )
      .all(projectId) as unknown as RawJournalRow[];
    return rows.map((r) => this.mapJournalRow(r));
  }

  listRolledBackRecoveryJournals(projectId: string, fromRevision: string): StoredJournalDetails[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM recovery_journal
         WHERE project_id = ? AND from_revision = ? AND state = 'rolled_back'
         ORDER BY updated_at ASC`,
      )
      .all(projectId, fromRevision) as unknown as RawJournalRow[];
    return rows.map((r) => this.mapJournalRow(r));
  }
}
