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
          "recovery_journal: journal_id project_id operation_type request_id from_revision target_revision staging_path backup_path state error_message created_at updated_at",
          "session_events: session_id seq type payload_json timestamp",
          "sessions: session_id project_id provider model reasoning_effort thread_id base_revision status consent_granted provider_resumable provider_session_ref last_seq error_code error_message usage_json created_at updated_at",
        ],
        "dataFormat": 2,
        "projectSchema": 1,
      }
    `);
  });
});
