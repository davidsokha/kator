import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { EditCommand, AgentSessionRecord, ProjectMetadata } from '@kator/contracts';
import { createRationalTime, invertEditCommands, parseFilmComposition } from '@kator/core';
import {
  MockProviderAdapter,
  ProjectManager,
  ServerOperationError,
  SessionManager,
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
} from './index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempProjectFixture(): {
  projectDir: string;
  runtimeDir: string;
  originalsDir: string;
  metadata: ProjectMetadata;
  initialHtml: string;
  originalBytesHash: string;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-gate3-'));
  tempDirs.push(root);
  const projectDir = path.join(root, 'Example.kator');
  const runtimeDir = path.join(root, 'runtime');
  const originalsDir = path.join(root, 'originals');
  fs.mkdirSync(originalsDir, { recursive: true });

  const mediaPath = path.join(originalsDir, 'clip-01.mp4');
  const mediaBuf = Buffer.from('synthetic-readonly-media-clip-01');
  fs.writeFileSync(mediaPath, mediaBuf);
  fs.chmodSync(mediaPath, 0o444);
  const originalBytesHash = sha256Hex(mediaBuf);

  const media2Path = path.join(originalsDir, 'clip-02.mp4');
  const media2Buf = Buffer.from('synthetic-readonly-media-clip-02');
  fs.writeFileSync(media2Path, media2Buf);
  fs.chmodSync(media2Path, 0o444);

  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'proj-g3',
    name: 'Gate 3 Project',
    defaultTimebase: { rateNumerator: 30000, rateDenominator: 1001 },
    activeRevision: 'rev-0001',
    locks: [{ clipId: 'clip-02', property: 'trim' }],
    assets: [
      {
        assetId: 'asset-01',
        aliasPath: 'assets/originals/clip-01.mp4',
        locator: mediaPath,
        sha256: originalBytesHash,
        duration: createRationalTime('150', 30000, 1001),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
      {
        assetId: 'asset-02',
        aliasPath: 'assets/originals/clip-02.mp4',
        locator: media2Path,
        sha256: sha256Hex(media2Buf),
        duration: createRationalTime('150', 30000, 1001),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
    ],
  };

  const initialHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="track-overlay" locked>
  <iframe id="title-01" src="shots/title.html#t=0,3" at="0"></iframe>
</section>
<section id="track-main">
  <video id="clip-01" src="assets/originals/clip-01.mp4#t=0,1.001" at="0"></video>
  <video id="clip-02" src="assets/originals/clip-02.mp4#t=0,1.001" at="1.001"></video>
</section>
</body>
</html>
`;
  return { projectDir, runtimeDir, originalsDir, metadata, initialHtml, originalBytesHash };
}

describe('@kator/server Gate 3 deterministic mock, approval, and recovery workflow', () => {
  it('distinguishes duplicate identity, persisted event replay, interrupted recovery, and unsupported provider resume', async () => {
    const fixture = createTempProjectFixture();
    const pm = ProjectManager.initialize({
      projectDir: fixture.projectDir,
      runtimeDir: fixture.runtimeDir,
      metadata: fixture.metadata,
      initialFilmHtml: fixture.initialHtml,
    });

    try {
      const now = new Date().toISOString();
      const interrupted: AgentSessionRecord = {
        sessionId: 'interrupted-session',
        projectId: 'proj-g3',
        provider: 'mock',
        model: 'mock-v1',
        threadId: 'mock-thread-1',
        baseRevision: 'rev-0001',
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
      expect(pm.store.createSession(interrupted)).toBe(true);

      const sessions = new SessionManager(pm, { adapters: [new MockProviderAdapter()] });
      const snapshot = sessions.getSessionSnapshot('interrupted-session', 0);
      expect(snapshot.session.status).toBe('interrupted');
      expect(snapshot.events.map((event) => event.type)).toContain('session.interrupted');
      expect(snapshot.continuity).toEqual({
        mode: 'event_replay',
        replayedAfterSeq: 0,
        totalPersistedSeq: 1,
        providerResumable: false,
        canResumeProvider: false,
        interrupted: true,
      });

      expect(() =>
        sessions.startSession({
          provider: 'mock',
          model: 'mock-v1',
          prompt: 'duplicate identity',
          consentGranted: true,
          sessionId: 'interrupted-session',
        }),
      ).toThrow(/already exists/);

      expect(() =>
        sessions.resumeSession('interrupted-session', {
          prompt: 'continue',
          consentGranted: true,
        }),
      ).toThrow(/does not support native resumption/);
    } finally {
      pm.close();
    }
  });

  it('completes permission gating, proposal approval, stale rejection, idempotency, reopen timing, and checkpoint restore over HTTP', async () => {
    const fixture = createTempProjectFixture();
    const pm = ProjectManager.initialize({
      projectDir: fixture.projectDir,
      runtimeDir: fixture.runtimeDir,
      metadata: fixture.metadata,
      initialFilmHtml: fixture.initialHtml,
    });
    const sm = new SessionManager(pm, {
      adapters: [new MockProviderAdapter()],
    });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, { projectManager: pm, sessionManager: sm });

    try {
      const auth = {
        authorization: `Bearer ${config.capabilityToken}`,
        'content-type': 'application/json',
      };

      // Reject missing consent
      const noConsent = await fetch(`${server.url}/api/projects/proj-g3/sessions`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          provider: 'mock',
          model: 'mock-v1',
          prompt: 'Trim',
          consentGranted: false,
        }),
      });
      expect(noConsent.status).toBe(403);

      // Start consented mock session
      const startRes = await fetch(`${server.url}/api/projects/proj-g3/sessions`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          provider: 'mock',
          model: 'mock-v1',
          prompt: 'Trim clip-01',
          consentGranted: true,
        }),
      });
      expect(startRes.status).toBe(201);
      const started = (await startRes.json()) as { sessionId: string };

      // Poll until permission prompt appears, verify reconnect cursor filtering, then approve permission
      let permissionId: string | undefined;
      for (let i = 0; i < 40; i += 1) {
        const snapRes = await fetch(
          `${server.url}/api/projects/proj-g3/sessions/${started.sessionId}`,
          { headers: auth },
        );
        const snap = (await snapRes.json()) as {
          events: Array<{ seq: number; type: string; payload: Record<string, unknown> }>;
        };
        const reqEvent = snap.events.find((e) => e.type === 'permission.requested');
        if (reqEvent) {
          permissionId = String(reqEvent.payload['permissionId']);
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(permissionId).toBeTruthy();

      const permRes = await fetch(
        `${server.url}/api/projects/proj-g3/permissions/${String(permissionId)}`,
        {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ approved: true }),
        },
      );
      expect(permRes.status).toBe(200);

      const finalSession = await sm.waitForSessionSettled(started.sessionId);
      expect(finalSession.status).toBe('completed');

      // Every action reports its end against its own call
      const events = sm.getSessionSnapshot(started.sessionId, 0).events;
      const called = events.filter((event) => event.type === 'tool.called');
      expect(called.length).toBeGreaterThan(0);
      expect(
        events.filter((event) => event.type === 'tool.finished').map((event) => event.payload),
      ).toEqual(
        called.map(({ seq, payload }) => ({
          toolName: payload['toolName'],
          callSeq: seq,
          ok: true,
        })),
      );

      // Reconnect sinceSeq filtering returns strictly newer events
      const replayRes = await fetch(
        `${server.url}/api/projects/proj-g3/sessions/${started.sessionId}?sinceSeq=2`,
        { headers: auth },
      );
      const replay = (await replayRes.json()) as {
        events: Array<{ seq: number }>;
        proposals: Array<{ proposalId: string; status: string; baseRevision: string }>;
      };
      expect(replay.events.every((e) => e.seq > 2)).toBe(true);
      const proposal = replay.proposals[0];
      expect(proposal?.status).toBe('reviewable');

      // Stage a second competing proposal on rev-0001 before approving the first
      const staleCandidate = await pm.stageProposal({
        sessionId: started.sessionId,
        summary: 'Competing trim',
        request: {
          projectId: 'proj-g3',
          baseRevision: 'rev-0001',
          requestId: 'req-competing',
          actor: 'agent',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 30000, 1001),
              sourceOut: createRationalTime('18', 30000, 1001),
            },
          ],
        },
      });

      // Approve first proposal -> advances revision to rev-0002
      const approveRes = await fetch(
        `${server.url}/api/projects/proj-g3/proposals/${String(proposal?.proposalId)}/approve`,
        {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ baseRevision: 'rev-0001' }),
        },
      );
      expect(approveRes.status).toBe(200);
      const approved = (await approveRes.json()) as { revisionId: string };
      expect(approved.revisionId).toBe('rev-0002');

      // Repeating same approval is idempotent; competing stale proposal is rejected (409 STALE_REVISION)
      const approveAgainRes = await fetch(
        `${server.url}/api/projects/proj-g3/proposals/${String(proposal?.proposalId)}/approve`,
        {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ baseRevision: 'rev-0001' }),
        },
      );
      expect(approveAgainRes.status).toBe(200);

      const staleRes = await fetch(
        `${server.url}/api/projects/proj-g3/proposals/${staleCandidate.proposalId}/approve`,
        {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ baseRevision: 'rev-0001' }),
        },
      );
      expect(staleRes.status).toBe(409);
      const staleErr = (await staleRes.json()) as { error: string };
      expect(staleErr.error).toBe('STALE_REVISION');

      // Restore rev-0001 as a new revision (rev-0003) without truncating history
      const restoreRes = await fetch(
        `${server.url}/api/projects/proj-g3/checkpoints/rev-0001/restore`,
        {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ requestId: 'restore-1' }),
        },
      );
      expect(restoreRes.status).toBe(200);
      const restored = (await restoreRes.json()) as { revisionId: string };
      expect(restored.revisionId).toBe('rev-0003');
      expect(pm.store.listCheckpoints().map((c) => c.revisionId)).toEqual([
        'rev-0001',
        'rev-0002',
        'rev-0003',
      ]);

      // Originals integrity unchanged
      expect(pm.verifyOriginalsIntegrity()).toEqual({ ok: true, checkedCount: 2 });
    } finally {
      await server.close();
      pm.close();
    }

    // Reopen project from disk and reconstruct exact rational timing
    const reopened = ProjectManager.open(fixture.projectDir, fixture.runtimeDir);
    try {
      expect(reopened.unreconciledJournals).toEqual([]);
      expect(reopened.document.tracks[1]?.clips[0]?.sourceOut).toEqual(
        createRationalTime('30', 30000, 1001),
      );
      const parsed = parseFilmComposition(reopened.filmHtml, reopened.metadata.defaultTimebase);
      expect(parsed.tracks[0]?.locked).toBe(true);
    } finally {
      reopened.manager.close();
    }
  });

  it('undoes one edit by clip with reverse commands, keeping a change made in between', async () => {
    const fixture = createTempProjectFixture();
    const pm = ProjectManager.initialize({
      projectDir: fixture.projectDir,
      runtimeDir: fixture.runtimeDir,
      metadata: fixture.metadata,
      initialFilmHtml: fixture.initialHtml,
    });
    try {
      const t = (ticks: number) => createRationalTime(String(ticks), 30000, 1001);
      const split = [
        { kind: 'split' as const, clipId: 'clip-01', at: t(15), newClipId: 'clip-03' },
      ];
      const undo = invertEditCommands(pm.readState().document, split);
      expect(undo).toEqual([{ kind: 'join', clipId: 'clip-01', nextClipId: 'clip-03' }]);

      await pm.applyHumanEdit({
        projectId: 'proj-g3',
        baseRevision: 'rev-0001',
        requestId: 'req-split',
        actor: 'human',
        commands: split,
      });
      // Another change lands before the undo, as an agent edit would.
      await pm.applyHumanEdit({
        projectId: 'proj-g3',
        baseRevision: 'rev-0002',
        requestId: 'req-agent-move',
        actor: 'agent',
        commands: [{ kind: 'move', clipId: 'clip-02', trackId: 'track-main', at: t(60) }],
      });
      const undone = await pm.applyHumanEdit({
        projectId: 'proj-g3',
        baseRevision: 'rev-0003',
        requestId: 'req-undo-split',
        actor: 'human',
        commands: undo ?? [],
      });

      expect(undone.revisionId).toBe('rev-0004');
      const clips = pm.readState().document.tracks[1]?.clips ?? [];
      expect(clips.map((c) => c.id)).toEqual(['clip-01', 'clip-02']);
      expect(clips[0]?.sourceOut).toEqual(t(30));
      expect(clips[1]?.at).toEqual(t(60));

      // A second undo of the same split no longer fits and is refused without any change.
      await expect(
        pm.applyHumanEdit({
          projectId: 'proj-g3',
          baseRevision: 'rev-0004',
          requestId: 'req-undo-again',
          actor: 'human',
          commands: undo ?? [],
        }),
      ).rejects.toThrow(/Unknown clip "clip-03"/);
      expect(pm.readState().metadata.activeRevision).toBe('rev-0004');
    } finally {
      pm.close();
    }
  });

  it('enforces permission blocking, mid-turn cancellation, and fail-closed crash-recovery reconciliation', async () => {
    const fixture = createTempProjectFixture();
    const pm = ProjectManager.initialize({
      projectDir: fixture.projectDir,
      runtimeDir: fixture.runtimeDir,
      metadata: fixture.metadata,
      initialFilmHtml: fixture.initialHtml,
    });

    const slowSm = new SessionManager(pm, {
      adapters: [
        new MockProviderAdapter((ctx) => {
          if (ctx.prompt === 'unsafe') return { mode: 'attempt_unsafe_write' };
          if (ctx.prompt === 'traversal') return { mode: 'attempt_traversal' };
          return { mode: 'slow_cancellable', delayMs: 2000 };
        }),
      ],
      autoApprovePermissions: true,
    });

    // Blocked shell write fails PERMISSION_DENIED cleanly
    const unsafeSess = slowSm.startSession({
      provider: 'mock',
      model: 'mock-v1',
      prompt: 'unsafe',
      consentGranted: true,
    });
    const unsafeSettled = await slowSm.waitForSessionSettled(unsafeSess.sessionId);
    expect(unsafeSettled.status).toBe('failed');
    expect(unsafeSettled.errorCode).toBe('PERMISSION_DENIED');
    expect(
      slowSm
        .getSessionSnapshot(unsafeSess.sessionId, 0)
        .events.filter((event) => event.type === 'tool.finished')
        .map((event) => event.payload),
    ).toMatchObject([
      { toolName: 'get_project_summary', ok: true },
      { toolName: 'bash', ok: false },
    ]);

    // Path traversal attempt fails cleanly
    const traversalSess = slowSm.startSession({
      provider: 'mock',
      model: 'mock-v1',
      prompt: 'traversal',
      consentGranted: true,
    });
    const traversalSettled = await slowSm.waitForSessionSettled(traversalSess.sessionId);
    expect(traversalSettled.status).toBe('failed');

    // Actual in-progress cancellation cancels session without leaving proposals/mutations
    const slowSess = slowSm.startSession({
      provider: 'mock',
      model: 'mock-v1',
      prompt: 'slow',
      consentGranted: true,
    });
    await new Promise((r) => setTimeout(r, 40));
    const cancelled = await slowSm.cancelSession(slowSess.sessionId);
    expect(cancelled.session.status).toBe('cancelled');
    expect(cancelled.orphanRemaining).toBe(false);
    expect(pm.readState().metadata.activeRevision).toBe('rev-0001');

    // Crash recovery fault injection before Git commit leaves unreconciled state that blocks new edits
    await expect(
      pm.applyHumanEdit(
        {
          projectId: 'proj-g3',
          baseRevision: 'rev-0001',
          requestId: 'req-crash',
          actor: 'human',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 30000, 1001),
              sourceOut: createRationalTime('25', 30000, 1001),
            },
          ],
        },
        'after_rename_before_git',
      ),
    ).rejects.toThrow(/Simulated crash/);
    pm.close();

    // Reopen refuses writes until reconciled, then restores clean baseline via rollback
    const reopenedCrashed = ProjectManager.open(fixture.projectDir, fixture.runtimeDir);
    try {
      expect(reopenedCrashed.unreconciledJournals.length).toBe(1);
      await expect(
        reopenedCrashed.manager.applyHumanEdit({
          projectId: 'proj-g3',
          baseRevision: 'rev-0001',
          requestId: 'req-blocked-until-reconciled',
          actor: 'human',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 30000, 1001),
              sourceOut: createRationalTime('20', 30000, 1001),
            },
          ],
        }),
      ).rejects.toMatchObject<Partial<ServerOperationError>>({
        code: 'UNRECONCILED_RECOVERY_STATE',
      });

      const rec = await reopenedCrashed.manager.reconcileRecovery('rollback');
      expect(rec.reconciledCount).toBe(1);
      expect(rec.activeRevision).toBe('rev-0001');
      expect(reopenedCrashed.manager.readState().document.tracks[1]?.clips[0]?.sourceOut).toEqual(
        createRationalTime('30', 30000, 1001),
      );

      // Writes succeed normally again after reconciliation
      const postRec = await reopenedCrashed.manager.applyHumanEdit({
        projectId: 'proj-g3',
        baseRevision: 'rev-0001',
        requestId: 'req-post-reconcile',
        actor: 'human',
        commands: [
          {
            kind: 'trim',
            clipId: 'clip-01',
            sourceIn: createRationalTime('0', 30000, 1001),
            sourceOut: createRationalTime('27', 30000, 1001),
          },
        ],
      });
      expect(postRec.revisionId).toBe('rev-0002');

      // Crash before rename cleans orphan staging dir cleanly on rollback
      await expect(
        reopenedCrashed.manager.applyHumanEdit(
          {
            projectId: 'proj-g3',
            baseRevision: 'rev-0002',
            requestId: 'req-crash-staging',
            actor: 'human',
            commands: [
              {
                kind: 'trim',
                clipId: 'clip-01',
                sourceIn: createRationalTime('0', 30000, 1001),
                sourceOut: createRationalTime('25', 30000, 1001),
              },
            ],
          },
          'before_rename',
        ),
      ).rejects.toThrow(/Simulated crash before atomic filesystem rename/);

      const stagingDir = path.join(fixture.runtimeDir, 'staging');
      expect(fs.readdirSync(stagingDir).length).toBeGreaterThan(0);
      await reopenedCrashed.manager.reconcileRecovery('rollback');
      expect(fs.readdirSync(stagingDir).length).toBe(0);

      // Crash after Git commit before journal mark-committed recovers cleanly via complete_commit
      await expect(
        reopenedCrashed.manager.applyHumanEdit(
          {
            projectId: 'proj-g3',
            baseRevision: 'rev-0002',
            requestId: 'req-crash-after-git',
            actor: 'human',
            commands: [
              {
                kind: 'trim',
                clipId: 'clip-01',
                sourceIn: createRationalTime('0', 30000, 1001),
                sourceOut: createRationalTime('25', 30000, 1001),
              },
            ],
          },
          'after_git_before_journal_commit',
        ),
      ).rejects.toThrow(/Simulated crash after Git checkpoint/);

      const completedRec = await reopenedCrashed.manager.reconcileRecovery('complete_commit');
      expect(completedRec.activeRevision).toBe('rev-0003');
      expect(reopenedCrashed.manager.store.getCheckpointByRevision('rev-0003')).not.toBeNull();
    } finally {
      reopenedCrashed.manager.close();
    }
  });
});

describe('Gate 5 insert/remove persistence', () => {
  it('deduplicates, stages, rejects, approves, refuses stale edits and restores without changing originals', async () => {
    const fixture = createTempProjectFixture();
    const pm = ProjectManager.initialize({
      projectDir: fixture.projectDir,
      runtimeDir: fixture.runtimeDir,
      metadata: fixture.metadata,
      initialFilmHtml: fixture.initialHtml.replace('id="track-main"', 'id="v1"'),
    });
    const original = pm.readState().filmHtml;
    const time = (ticks: string) => createRationalTime(ticks, 30000, 1001);
    const request = (id: string, commands: readonly EditCommand[]) => ({
      projectId: fixture.metadata.projectId,
      baseRevision: pm.readState().metadata.activeRevision,
      requestId: id,
      actor: 'human' as const,
      commands,
    });
    try {
      const badRange = request('collapsed-range', [
        {
          kind: 'insertClip',
          clipId: 'collapsed',
          mediaId: 'asset-01',
          trackId: 'v1',
          at: time('90'),
          sourceIn: time('0'),
          sourceOut: createRationalTime('1', 48_000, 1),
        },
      ]);
      await expect(pm.applyHumanEdit(badRange)).rejects.toMatchObject({
        code: 'SOURCE_RANGE_OUT_OF_BOUNDS',
      });
      const invalid = await pm.stageProposal({
        sessionId: null,
        summary: 'Collapsed range',
        request: { ...badRange, actor: 'agent' },
      });
      expect(invalid.status).toBe('invalid');
      expect(pm.readState().metadata.activeRevision).toBe('rev-0001');
      expect(pm.readState().filmHtml).toBe(original);
      const insert = request('insert-new', [
        {
          kind: 'insertClip',
          clipId: 'inserted',
          mediaId: 'asset-01',
          trackId: 'v1',
          at: time('90'),
          sourceIn: time('30'),
          sourceOut: time('60'),
        },
      ]);
      const added = await pm.applyHumanEdit(insert);
      expect((await pm.applyHumanEdit(insert)).deduplicated).toBe(true);
      await expect(
        pm.applyHumanEdit({ ...insert, commands: [{ kind: 'removeClip', clipId: 'inserted' }] }),
      ).rejects.toThrow(/different payload/);
      const acceptedHtml = pm.readState().filmHtml;
      const proposal = await pm.stageProposal({
        sessionId: null,
        summary: 'Remove inserted clip',
        request: {
          ...request('proposal-delete', [{ kind: 'removeClip', clipId: 'inserted' }]),
          actor: 'agent',
        },
      });
      expect(proposal.status).toBe('reviewable');
      expect(pm.readState().filmHtml).toBe(acceptedHtml);
      await pm.rejectProposal(proposal.proposalId);
      expect(pm.readState().filmHtml).toBe(acceptedHtml);
      const second = await pm.stageProposal({
        sessionId: null,
        summary: 'Remove inserted clip',
        request: {
          ...request('proposal-delete-2', [{ kind: 'removeClip', clipId: 'inserted' }]),
          actor: 'agent',
        },
      });
      await pm.approveProposal(second.proposalId, added.revisionId);
      expect(
        pm
          .readState()
          .document.tracks.flatMap((t) => t.clips)
          .some((c) => c.id === 'inserted'),
      ).toBe(false);
      await expect(pm.applyHumanEdit({ ...insert, requestId: 'stale-insert' })).rejects.toThrow(
        /stale/,
      );
      const beforeFailed = pm.readState().filmHtml;
      await expect(
        pm.applyHumanEdit(
          request('atomic-failure', [
            { kind: 'removeClip', clipId: 'clip-01' },
            { kind: 'removeClip', clipId: 'clip-02' },
          ]),
        ),
      ).rejects.toThrow(/lock/);
      expect(pm.readState().filmHtml).toBe(beforeFailed);
      const currentRevision = pm.readState().metadata.activeRevision;
      await expect(
        pm.restoreCheckpoint('rev-0001', 'stale-restore', added.revisionId),
      ).rejects.toMatchObject({ code: 'STALE_REVISION' });
      expect(pm.readState().metadata.activeRevision).toBe(currentRevision);
      expect(pm.readState().filmHtml).toBe(beforeFailed);
      await pm.restoreCheckpoint(added.revisionId, 'restore-added', currentRevision);
      expect(pm.readState().filmHtml).toBe(acceptedHtml);
      await pm.restoreCheckpoint('rev-0001', 'restore-original');
      expect(pm.readState().filmHtml).toBe(original);
      expect(sha256Hex(fs.readFileSync(fixture.metadata.assets[0]!.locator))).toBe(
        fixture.originalBytesHash,
      );
    } finally {
      pm.close();
    }
    const reopened = ProjectManager.open(fixture.projectDir, fixture.runtimeDir).manager;
    try {
      expect(reopened.readState().filmHtml).toBe(original);
    } finally {
      reopened.close();
    }
  });

  it('deduplicates restoreCheckpoint requests and rejects payload mismatches without creating extra revisions', async () => {
    const fixture = createTempProjectFixture();
    const pm = ProjectManager.initialize({
      projectDir: fixture.projectDir,
      runtimeDir: fixture.runtimeDir,
      metadata: fixture.metadata,
      initialFilmHtml: fixture.initialHtml,
    });
    const journalCount = (manager: ProjectManager) =>
      (
        manager.store as unknown as {
          db: { prepare: (sql: string) => { get: () => { c: number } } };
        }
      ).db
        .prepare('SELECT COUNT(*) AS c FROM recovery_journal')
        .get().c;

    try {
      const r2 = await pm.applyHumanEdit({
        projectId: fixture.metadata.projectId,
        baseRevision: 'rev-0001',
        requestId: 'edit-orig',
        actor: 'human',
        commands: [
          {
            kind: 'trim',
            clipId: 'clip-01',
            sourceIn: createRationalTime('0', 30000, 1001),
            sourceOut: createRationalTime('25', 30000, 1001),
          },
        ],
      });

      const first = await pm.restoreCheckpoint('rev-0001', 'restore-dup', r2.revisionId);
      expect(first.revisionId).toBe('rev-0003');
      expect(first.deduplicated).toBe(false);

      const checkpointsBefore = pm.store.listCheckpoints().map((c) => c.revisionId);
      const journalsBefore = journalCount(pm);

      // Case A: retry WITH expectedRevision returns cached result instead of STALE_REVISION.
      const replayWithExpected = await pm.restoreCheckpoint(
        'rev-0001',
        'restore-dup',
        r2.revisionId,
      );
      expect(replayWithExpected.revisionId).toBe('rev-0003');
      expect(replayWithExpected.deduplicated).toBe(true);
      expect(replayWithExpected.checkpoint.checkpointId).toBe(first.checkpoint.checkpointId);

      // Case B: retry WITHOUT expectedRevision returns cached result instead of a duplicate revision.
      const replayWithoutExpected = await pm.restoreCheckpoint('rev-0001', 'restore-dup');
      expect(replayWithoutExpected.revisionId).toBe('rev-0003');
      expect(replayWithoutExpected.deduplicated).toBe(true);

      // Case C: same requestId targeting a different checkpoint rejects with IDEMPOTENCY_MISMATCH.
      await expect(pm.restoreCheckpoint('rev-0002', 'restore-dup')).rejects.toMatchObject({
        code: 'IDEMPOTENCY_MISMATCH',
        statusCode: 409,
      });

      // Case D: same requestId reused from applyHumanEdit rejects with IDEMPOTENCY_MISMATCH.
      await expect(pm.restoreCheckpoint('rev-0001', 'edit-orig')).rejects.toMatchObject({
        code: 'IDEMPOTENCY_MISMATCH',
        statusCode: 409,
      });

      // Genuine stale revision with a new requestId still rejects with STALE_REVISION.
      await expect(
        pm.restoreCheckpoint('rev-0001', 'restore-stale-new-key', r2.revisionId),
      ).rejects.toMatchObject({
        code: 'STALE_REVISION',
        statusCode: 409,
      });

      expect(pm.readState().metadata.activeRevision).toBe('rev-0003');
      expect(pm.store.listCheckpoints().map((c) => c.revisionId)).toEqual(checkpointsBefore);
      expect(journalCount(pm)).toBe(journalsBefore);
    } finally {
      pm.close();
    }

    // Persisted retry after reopen still deduplicates with no extra revision, checkpoint, or journal.
    const reopened = ProjectManager.open(fixture.projectDir, fixture.runtimeDir).manager;
    try {
      const checkpointsBefore = reopened.store.listCheckpoints().map((c) => c.revisionId);
      const journalsBefore = journalCount(reopened);

      const replayAfterReopen = await reopened.restoreCheckpoint(
        'rev-0001',
        'restore-dup',
        'rev-0002',
      );
      expect(replayAfterReopen.revisionId).toBe('rev-0003');
      expect(replayAfterReopen.deduplicated).toBe(true);
      expect(reopened.readState().metadata.activeRevision).toBe('rev-0003');
      expect(reopened.store.listCheckpoints().map((c) => c.revisionId)).toEqual(checkpointsBefore);
      expect(journalCount(reopened)).toBe(journalsBefore);

      // Idempotency check runs after reconciliation guard: unreconciled state refuses replay.
      await expect(
        reopened.applyHumanEdit(
          {
            projectId: fixture.metadata.projectId,
            baseRevision: 'rev-0003',
            requestId: 'crash-after-restore',
            actor: 'human',
            commands: [
              {
                kind: 'trim',
                clipId: 'clip-01',
                sourceIn: createRationalTime('0', 30000, 1001),
                sourceOut: createRationalTime('20', 30000, 1001),
              },
            ],
          },
          'before_rename',
        ),
      ).rejects.toThrow(/Simulated crash/);
      await expect(reopened.restoreCheckpoint('rev-0001', 'restore-dup')).rejects.toMatchObject({
        code: 'UNRECONCILED_RECOVERY_STATE',
        statusCode: 409,
      });
    } finally {
      reopened.close();
    }
  });
});
