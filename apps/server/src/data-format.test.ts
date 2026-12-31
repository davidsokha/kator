import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { DATA_FORMAT_VERSION, PHASE_0_PROJECT_SCHEMA_VERSION } from '@kator/contracts';
import { KatorSqliteStore } from './store/sqlite-store.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-data-format-'));
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('saved data format', () => {
  // The desktop app goes back to an older version only when DATA_FORMAT_VERSION has not risen. If
  // this fails, decide whether the previous release can still use data that this one writes. Raise
  // DATA_FORMAT_VERSION if it cannot, then update the expected values.
  //
  // Decision for recovery_journal (payload_hash, author_kind, source_id, summary): keep
  // DATA_FORMAT_VERSION at 3. All four columns are nullable additive additions; the previous
  // release writes an explicit 12-column INSERT list and reads only named properties from SELECT *,
  // while this release explicitly treats NULL metadata rows as legacy without inferring success.
  it('changes only together with a decision about going back', () => {
    const file = path.join(dir, 'runtime.sqlite');
    new KatorSqliteStore(file).close();
    const database = new DatabaseSync(file);
    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as Array<{ name: string }>;
    const columns = tables.map(({ name }) => {
      const info = database.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>;
      return `${name}: ${info.map((column) => column.name).join(' ')}`;
    });
    database.close();
    expect({
      dataFormat: DATA_FORMAT_VERSION,
      projectSchema: PHASE_0_PROJECT_SCHEMA_VERSION,
      columns,
    }).toMatchInlineSnapshot(`
      {
        "columns": [
          "checkpoints: checkpoint_id revision_id parent_revision_id git_commit_sha author_kind source_id summary created_at",
          "idempotency_keys: project_id request_id payload_hash response_json created_at",
          "permissions: permission_id session_id project_id tool_name summary scope status resolved_by created_at resolved_at",
          "proposals: proposal_id session_id project_id request_id base_revision proposal_hash status summary commands_json diff_json created_at updated_at rejection_reason agent_name",
          "recovery_journal: journal_id project_id operation_type request_id from_revision target_revision staging_path backup_path state error_message created_at updated_at payload_hash author_kind source_id summary",
          "session_events: session_id seq type payload_json timestamp",
          "sessions: session_id project_id provider model reasoning_effort thread_id base_revision status consent_granted provider_resumable provider_session_ref last_seq error_code error_message usage_json created_at updated_at",
        ],
        "dataFormat": 3,
        "projectSchema": 1,
      }
    `);
  });

  it('upgrades a populated old recovery_journal schema and remains writable by the previous 12-column upsert', () => {
    const file = path.join(dir, 'legacy-upgrade.sqlite');
    const oldDb = new DatabaseSync(file);
    oldDb.exec(`
      CREATE TABLE recovery_journal (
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
        updated_at TEXT NOT NULL
      );
      INSERT INTO recovery_journal (
        journal_id, project_id, operation_type, request_id,
        from_revision, target_revision, staging_path, backup_path,
        state, error_message, created_at, updated_at
      ) VALUES (
        'jrnl-old-1', 'proj-old', 'command', 'req-old-1',
        'rev-0001', 'rev-0002', NULL, NULL,
        'unreconciled', 'old row', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      );
    `);
    oldDb.close();

    // Upgrading preserves the existing row with NULL metadata and accepts new metadata rows.
    const upgraded = new KatorSqliteStore(file);
    try {
      const open = upgraded.getOpenRecoveryJournals('proj-old');
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({
        journalId: 'jrnl-old-1',
        requestId: 'req-old-1',
        payloadHash: null,
        authorKind: null,
        sourceId: null,
        summary: null,
      });
      upgraded.upsertRecoveryJournal({
        journalId: 'jrnl-new-1',
        projectId: 'proj-old',
        operationType: 'command',
        requestId: 'req-new-1',
        fromRevision: 'rev-0002',
        targetRevision: 'rev-0003',
        stagingPath: null,
        backupPath: null,
        state: 'pending_git',
        payloadHash: 'a'.repeat(64),
        authorKind: 'human',
        sourceId: 'req-new-1',
        summary: 'Applied 1 command(s)',
        createdAt: '2026-01-02T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      });
    } finally {
      upgraded.close();
    }

    // Previous release's explicit 12-column INSERT/ON CONFLICT and SELECT * remain compatible.
    const prevDb = new DatabaseSync(file);
    prevDb
      .prepare(
        `INSERT INTO recovery_journal (
          journal_id, project_id, operation_type, request_id,
          from_revision, target_revision, staging_path, backup_path,
          state, error_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(journal_id) DO UPDATE SET
          state = excluded.state,
          error_message = excluded.error_message,
          updated_at = excluded.updated_at`,
      )
      .run(
        'jrnl-prev-write',
        'proj-old',
        'command',
        'req-prev-write',
        'rev-0003',
        'rev-0004',
        null,
        null,
        'pending_git',
        null,
        '2026-01-03T00:00:00.000Z',
        '2026-01-03T00:00:00.000Z',
      );
    const prevRow = prevDb
      .prepare('SELECT * FROM recovery_journal WHERE journal_id = ?')
      .get('jrnl-new-1') as { journal_id: string; state: string };
    expect(prevRow.journal_id).toBe('jrnl-new-1');
    expect(prevRow.state).toBe('pending_git');
    prevDb.close();

    const reopened = new KatorSqliteStore(file);
    try {
      const prevWrite = reopened
        .getOpenRecoveryJournals('proj-old')
        .find((j) => j.journalId === 'jrnl-prev-write');
      expect(prevWrite).toMatchObject({
        payloadHash: null,
        authorKind: null,
        sourceId: null,
        summary: null,
      });
    } finally {
      reopened.close();
    }
  });
});
