import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { buildProposalComparison, createRationalTime, parseFilmComposition } from '@kator/core';
import {
  callNativeKatorTool,
  EDIT_COMMAND_REFERENCE,
  KATOR_NATIVE_INSTRUCTIONS,
  PROPOSAL_JSON_SCHEMA,
  type NativeTurnState,
} from './agent/cli-runner.js';
import type { ProviderTurnContext } from './agent/provider-adapter.js';
import { ScopedProjectToolRouter } from './agent/tool-router.js';
import { ProjectManager, ServerOperationError, sha256Hex } from './index.js';
import { closeTrackedProjects, trackProject } from './test-support/tracked-projects.js';

const tempDirs: string[] = [];

afterEach(() => {
  closeTrackedProjects();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createRoughCutFixture(options?: {
  readonly identicalSecondAsset?: boolean;
  readonly lockedTrack?: boolean;
  readonly locks?: ProjectMetadata['locks'];
}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-rc-'));
  tempDirs.push(root);
  const projectDir = path.join(root, 'RoughCut.kator');
  const runtimeDir = path.join(root, 'runtime');
  const originalsDir = path.join(root, 'originals');
  fs.mkdirSync(originalsDir, { recursive: true });

  const buf1 = Buffer.from('synthetic-media-a');
  const media1 = path.join(originalsDir, 'a.mp4');
  fs.writeFileSync(media1, buf1);
  const hash1 = sha256Hex(buf1);

  const buf2 = options?.identicalSecondAsset ? buf1 : Buffer.from('synthetic-media-b');
  const media2 = path.join(originalsDir, 'b.mp4');
  fs.writeFileSync(media2, buf2);
  const hash2 = sha256Hex(buf2);

  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'proj-rc',
    name: 'Rough Cut Test',
    defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
    activeRevision: 'rev-0001',
    locks: options?.locks ?? [],
    assets: [
      {
        assetId: 'asset-a',
        aliasPath: 'assets/originals/a.mp4',
        locator: media1,
        sha256: hash1,
        duration: createRationalTime('300', 30, 1), // 10s
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
      {
        assetId: 'asset-b',
        aliasPath: 'assets/originals/b.mp4',
        locator: media2,
        sha256: hash2,
        duration: createRationalTime('300', 30, 1), // 10s
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
    ],
  };

  const trackAttr = options?.lockedTrack ? ' data-kator-locked="true"' : '';
  const initialFilmHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="v1"${trackAttr}>
  <video id="clip-01" src="assets/originals/a.mp4#t=0,2" at="0"></video>
</section>
<section id="a1">
</section>
</body>
</html>
`;

  const pm = trackProject(
    ProjectManager.initialize({ projectDir, runtimeDir, metadata, initialFilmHtml }),
  );
  const router = new ScopedProjectToolRouter(pm);
  return { root, projectDir, runtimeDir, media1, media2, pm, router };
}

describe('Gate 5 PR E: assemble_rough_cut', () => {
  it('assembles a reviewable rough cut from find_shots candidates and D12 templates, keeping canonical state unchanged until approval', async () => {
    const { pm, router } = createRoughCutFixture();
    const beforeState = pm.readState();

    const shots = (
      await router.execute({
        sessionId: 'sess-1',
        toolName: 'find_shots',
        args: {},
      })
    ).result as {
      assets: Array<{ assetId: string; candidates: Array<{ shotId: string }> }>;
    };

    const shotA = shots.assets[0]!.candidates[0]!.shotId;
    const shotB = shots.assets[1]!.candidates[1]!.shotId;

    const staged = await router.execute({
      sessionId: 'sess-1',
      toolName: 'assemble_rough_cut',
      permissionApproved: true,
      args: {
        baseRevision: beforeState.metadata.activeRevision,
        summary: 'Two-shot rough cut with opening title',
        mode: 'append',
        targetDurationSeconds: 10,
        segments: [
          { assetId: 'asset-a', shotId: shotA },
          { assetId: 'asset-b', shotId: shotB },
        ],
        overlays: [
          {
            templateId: 'editorial_title',
            props: { text: 'Morning Walk', subtitle: 'Rough cut' },
            atSeconds: 0.5,
            durationSeconds: 2.5,
          },
        ],
      },
    });

    expect(staged.stagedProposal?.status).toBe('reviewable');

    // Canonical state must be byte-for-byte unchanged before approval.
    const midState = pm.readState();
    expect(midState.metadata.activeRevision).toBe(beforeState.metadata.activeRevision);
    expect(midState.filmHtml).toBe(beforeState.filmHtml);

    // Approve and verify film.html contains the existing clip, 2 new segments, and template overlay.
    const applied = await pm.approveProposal(
      staged.stagedProposal!.proposalId,
      beforeState.metadata.activeRevision,
    );
    expect(applied.revisionId).not.toBe(beforeState.metadata.activeRevision);

    const doc = parseFilmComposition(pm.readState().filmHtml, {
      rateNumerator: 30,
      rateDenominator: 1,
    });
    const v1 = doc.tracks.find((t) => t.id === 'v1')!;
    expect(v1.clips.length).toBe(3);
    expect(v1.clips[0]!.id).toBe('clip-01');
    const t1 = doc.tracks.find((t) => t.id === 't1')!;
    expect(t1.clips.map((c) => c.tag)).toEqual(['iframe']);
    // Overlay atSeconds=0.5 in append mode after 2s existing clip => at = 2.5s = 75 frames.
    expect(t1.clips[0]!.at.ticks).toBe('75');
  });

  it('refuses invalid inputs, missing originals, locked targets, and stale revisions without persisting any proposal row', async () => {
    const { media2, pm, router } = createRoughCutFixture({
      locks: [{ clipId: 'clip-01', property: '*' }],
    });
    const rev = pm.readState().metadata.activeRevision;

    // 1. shotId without assetId
    await expect(
      router.execute({
        sessionId: 'sess-err',
        toolName: 'assemble_rough_cut',
        permissionApproved: true,
        args: {
          baseRevision: rev,
          summary: 'Missing assetId',
          segments: [{ shotId: 'shot_deadbeef0000' }],
        },
      }),
    ).rejects.toMatchObject({ code: 'MISSING_ASSET' });

    // 2. Unknown shotId
    await expect(
      router.execute({
        sessionId: 'sess-err',
        toolName: 'assemble_rough_cut',
        permissionApproved: true,
        args: {
          baseRevision: rev,
          summary: 'Unknown shot',
          segments: [{ assetId: 'asset-a', shotId: 'shot_000000000000' }],
        },
      }),
    ).rejects.toMatchObject({ code: 'MISSING_ASSET' });

    // 3. Locked clip in replace_track
    await expect(
      router.execute({
        sessionId: 'sess-err',
        toolName: 'assemble_rough_cut',
        permissionApproved: true,
        args: {
          baseRevision: rev,
          summary: 'Replace locked',
          mode: 'replace_track',
          segments: [
            {
              mediaId: 'asset-a',
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('60', 30, 1),
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'LOCKED_PROPERTY' });

    // 4. Stale revision
    await expect(
      router.execute({
        sessionId: 'sess-err',
        toolName: 'assemble_rough_cut',
        permissionApproved: true,
        args: {
          baseRevision: 'rev-0000-stale',
          summary: 'Stale',
          segments: [
            {
              mediaId: 'asset-a',
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('60', 30, 1),
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'STALE_REVISION' });

    // 5. Missing original on disk
    fs.unlinkSync(media2);
    await expect(
      router.execute({
        sessionId: 'sess-err',
        toolName: 'assemble_rough_cut',
        permissionApproved: true,
        args: {
          baseRevision: rev,
          summary: 'Missing file',
          segments: [
            {
              mediaId: 'asset-b',
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('60', 30, 1),
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'MISSING_ASSET' });

    // 6. Invalid template props
    await expect(
      router.execute({
        sessionId: 'sess-err',
        toolName: 'assemble_rough_cut',
        permissionApproved: true,
        args: {
          baseRevision: rev,
          summary: 'Bad template',
          segments: [
            {
              mediaId: 'asset-a',
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('60', 30, 1),
            },
          ],
          overlays: [
            {
              templateId: 'editorial_title',
              props: { text: '<script>evil()</script>' },
              atSeconds: 0,
              durationSeconds: 2,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'TEMPLATE_PROPS_INVALID' });

    // None of the refusals created any proposal row.
    expect(pm.store.listProposals('proj-rc')).toHaveLength(0);
  });

  it('refuses cleanly with no proposal row when a human edit commits between inspection and staging', async () => {
    const { pm, router } = createRoughCutFixture();
    const inspectedRev = pm.readState().metadata.activeRevision;

    // Human performs an edit before agent stages.
    await pm.applyHumanEdit({
      projectId: 'proj-rc',
      baseRevision: inspectedRev,
      requestId: 'human-edit-1',
      actor: 'human',
      commands: [
        {
          kind: 'trim',
          clipId: 'clip-01',
          sourceIn: createRationalTime('0', 30, 1),
          sourceOut: createRationalTime('30', 30, 1),
        },
      ],
    });

    await expect(
      router.execute({
        sessionId: 'sess-race',
        toolName: 'assemble_rough_cut',
        permissionApproved: true,
        args: {
          baseRevision: inspectedRev,
          summary: 'Late rough cut',
          segments: [
            {
              mediaId: 'asset-a',
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('60', 30, 1),
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'STALE_REVISION' });

    expect(pm.store.listProposals('proj-rc')).toHaveLength(0);
  });

  it('resolves identical-content assets unambiguously via (assetId, shotId)', async () => {
    const { pm, router } = createRoughCutFixture({ identicalSecondAsset: true });
    const rev = pm.readState().metadata.activeRevision;

    const shots = (
      await router.execute({
        sessionId: 'sess-dup',
        toolName: 'find_shots',
        args: {},
      })
    ).result as {
      assets: Array<{ assetId: string; candidates: Array<{ shotId: string }> }>;
    };

    // Identical content produces identical shotIds on asset-a and asset-b.
    expect(shots.assets[0]!.candidates[0]!.shotId).toBe(shots.assets[1]!.candidates[0]!.shotId);

    const staged = await router.execute({
      sessionId: 'sess-dup',
      toolName: 'assemble_rough_cut',
      permissionApproved: true,
      args: {
        baseRevision: rev,
        summary: 'Pick asset-b specifically',
        segments: [{ assetId: 'asset-b', shotId: shots.assets[1]!.candidates[0]!.shotId }],
      },
    });

    const insertCmd = staged.stagedProposal!.commands.find((c) => c.kind === 'insertClip')!;
    expect(insertCmd.kind).toBe('insertClip');
    if (insertCmd.kind === 'insertClip') {
      expect(insertCmd.mediaId).toBe('asset-b');
    }
  });

  it('bounds duration repair to the selected candidate and persists warnings & repair disclosures across project reopen', async () => {
    const { projectDir, runtimeDir, pm, router } = createRoughCutFixture();
    const rev = pm.readState().metadata.activeRevision;

    const shots = (
      await router.execute({
        sessionId: 'sess-reopen',
        toolName: 'find_shots',
        args: { assetId: 'asset-a' },
      })
    ).result as {
      assets: Array<{ assetId: string; candidates: Array<{ shotId: string; endSeconds: number }> }>;
    };
    const cand = shots.assets[0]!.candidates[0]!; // ~3.333s out of 10s asset

    const out = await router.execute({
      sessionId: 'sess-reopen',
      toolName: 'assemble_rough_cut',
      permissionApproved: true,
      args: {
        baseRevision: rev,
        summary: 'Clamped + warning rough cut',
        targetDurationSeconds: 20, // triggers DURATION_MISMATCH warning
        segments: [
          {
            assetId: 'asset-a',
            shotId: cand.shotId,
            durationSeconds: 8, // > candidate (~3.333s), even though < asset (10s)
          },
        ],
      },
    });

    const resultObj = out.result as {
      proposal: { proposalId: string };
      warnings: Array<{ code: string }>;
      repair: { attempted: boolean; applied: boolean };
    };
    expect(resultObj.repair.attempted).toBe(true);
    expect(resultObj.repair.applied).toBe(true);
    expect(resultObj.warnings.some((w) => w.code === 'DURATION_MISMATCH')).toBe(true);

    // Rejecting a repaired proposal leaves canonical state (revision, film.html, locks) unchanged.
    const beforeReject = pm.readState();
    await pm.rejectProposal(resultObj.proposal.proposalId, 'Not quite');
    const afterReject = pm.readState();
    expect(afterReject.metadata.activeRevision).toBe(rev);
    expect(afterReject.filmHtml).toBe(beforeReject.filmHtml);
    expect(afterReject.metadata.locks).toEqual(beforeReject.metadata.locks);

    // Reopen project from disk and verify warnings + repair disclosures are still persisted.
    const reopened = trackProject(ProjectManager.open(projectDir, runtimeDir).manager);
    const persisted = reopened.store.getProposal(resultObj.proposal.proposalId);
    expect(persisted).not.toBeNull();
    expect(persisted!.diff.diagnostics.some((d) => d.code === 'REPAIR_APPLIED')).toBe(true);
    expect(persisted!.diff.diagnostics.some((d) => d.code === 'DURATION_MISMATCH')).toBe(true);
  });

  it('enforces permission gating and blocks concurrent proposal tools in the same turn', async () => {
    const { pm, router } = createRoughCutFixture();
    const rev = pm.readState().metadata.activeRevision;

    // Permission denied
    await expect(
      router.execute({
        sessionId: 'sess-perm',
        toolName: 'assemble_rough_cut',
        permissionApproved: false,
        args: {
          baseRevision: rev,
          summary: 'Denied',
          segments: [
            {
              mediaId: 'asset-a',
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('60', 30, 1),
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    // Concurrent calls in native turn state: one succeeds, the other is rejected synchronously.
    let releasePermission!: () => void;
    const permissionGate = new Promise<void>((resolve) => {
      releasePermission = resolve;
    });

    const ctx: ProviderTurnContext = {
      sessionId: 'sess-conc',
      projectId: 'proj-rc',
      provider: 'codex',
      model: 'mock',
      threadId: 'thread-1',
      prompt: 'Assemble',
      baseRevision: rev,
      consentGranted: false,
      canonicalProjectDir: os.tmpdir(),
      sandboxRuntimeDir: os.tmpdir(),
      policy: {
        allowLiveExecution: false,
      },
      signal: new AbortController().signal,
      emitEvent: () => {},
      callTool: (toolName, args) =>
        router
          .execute({
            sessionId: 'sess-conc',
            toolName,
            args,
            permissionApproved: true,
          })
          .then((r) => r.result),
      requestPermission: async () => {
        await permissionGate;
        return true;
      },
    };

    const state: NativeTurnState = { toolCalls: 0 };

    const p1 = callNativeKatorTool(ctx, state, 'assemble_rough_cut', {
      baseRevision: rev,
      summary: 'First',
      segments: [
        {
          mediaId: 'asset-a',
          sourceIn: createRationalTime('0', 30, 1),
          sourceOut: createRationalTime('60', 30, 1),
        },
      ],
    });
    const p2 = callNativeKatorTool(ctx, state, 'propose_revision', {
      summary: 'Second concurrent',
      commands: [
        {
          kind: 'trim',
          clipId: 'clip-01',
          sourceIn: createRationalTime('0', 30, 1),
          sourceOut: createRationalTime('30', 30, 1),
        },
      ],
    });

    releasePermission();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.isError).toBe(false);
    expect(r2.isError).toBe(true);
    expect(r2.text).toContain('in progress');
    expect(pm.store.listProposals('proj-rc')).toHaveLength(1);
  });

  it('replaces the earlier proposal of a turn, at most twice', async () => {
    const { pm, router } = createRoughCutFixture();
    const rev = pm.readState().metadata.activeRevision;
    const ctx = {
      provider: 'codex',
      sessionId: 'sess-again',
      baseRevision: rev,
      callTool: (toolName: string, args: Record<string, unknown>) =>
        router
          .execute({ sessionId: 'sess-again', toolName, args, permissionApproved: true })
          .then((r) => r.result),
      requestPermission: () => Promise.resolve(true),
    };
    const state: NativeTurnState = { toolCalls: 0 };
    const statusOf = (id: string) => pm.store.getProposal(id)?.status;
    const moveTo = (frames: string) =>
      callNativeKatorTool(ctx, state, 'propose_revision', {
        summary: 'Move the clip',
        commands: [
          {
            kind: 'move',
            clipId: 'clip-01',
            trackId: 'v1',
            at: createRationalTime(frames, 30, 1),
          },
        ],
      });
    const read = (outcome: { text: string }) =>
      JSON.parse(outcome.text) as {
        proposalId: string;
        note: string;
        warnings: { code: string }[];
      };

    // Another session's proposal is not this agent's to replace.
    const other = await pm.stageProposal({
      sessionId: 'sess-other',
      summary: 'Other',
      request: {
        projectId: 'proj-rc',
        baseRevision: rev,
        requestId: 'other',
        actor: 'agent',
        commands: [{ kind: 'removeClip', clipId: 'clip-01' }],
      },
    });

    // An agent cannot name the proposal to replace.
    const cut = await callNativeKatorTool(ctx, state, 'assemble_rough_cut', {
      summary: 'Cut',
      replacesProposalId: other.proposalId,
      segments: [
        {
          mediaId: 'asset-a',
          sourceIn: createRationalTime('0', 30, 1),
          sourceOut: createRationalTime('60', 30, 1),
        },
      ],
    });
    expect(cut.isError).toBe(false);
    expect(statusOf(other.proposalId)).toBe('reviewable');

    const second = await moveTo('90');
    expect(second.isError).toBe(false);
    expect(read(second).warnings).toMatchObject([{ code: 'TIMELINE_GAP' }]);
    expect(read(second).note).toContain('Updated the staged edit');
    expect(statusOf(read(cut).proposalId)).toBe('superseded');
    expect(pm.store.getProposal(read(second).proposalId)?.diff.diagnostics).toHaveLength(1);
    await expect(pm.approveProposal(read(cut).proposalId, rev)).rejects.toThrow('replaced');
    await expect(pm.rejectProposal(read(cut).proposalId)).rejects.toThrow('superseded');

    // A refused correction says why and leaves the earlier edit and no extra record.
    const count = pm.store.listProposals('proj-rc').length;
    const refused = await callNativeKatorTool(ctx, state, 'propose_revision', {
      summary: 'Wrong',
      commands: [{ kind: 'removeClip', clipId: 'missing' }],
    });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain('missing');
    expect(refused.text).toContain('is unchanged');
    expect(statusOf(read(second).proposalId)).toBe('reviewable');
    expect(pm.store.listProposals('proj-rc')).toHaveLength(count);

    for (let i = 0; i < 9; i++) expect((await moveTo(String(i + 1))).isError).toBe(false);
    const third = await moveTo('0');
    expect(read(third).warnings).toEqual([]);
    expect(state.stagedProposal?.proposalId).toBe(read(third).proposalId);
    expect((await moveTo('30')).text).toContain('no more proposals');
    expect(statusOf(read(third).proposalId)).toBe('reviewable');
    expect(pm.readState().metadata.activeRevision).toBe(rev);
    expect((await pm.approveProposal(read(third).proposalId, rev)).revisionId).not.toBe(rev);
  });

  it('lets an agent close the gap after a cut with one shiftClips', async () => {
    const { pm, router } = createRoughCutFixture();
    const rev = pm.readState().metadata.activeRevision;
    const time = (frames: string) => createRationalTime(frames, 30, 1);
    const state: NativeTurnState = { toolCalls: 0 };
    const propose = async (...closing: unknown[]) => {
      const outcome = await callNativeKatorTool(
        {
          provider: 'codex',
          sessionId: 'sess-shift',
          baseRevision: rev,
          callTool: (toolName, args) =>
            router
              .execute({ sessionId: 'sess-shift', toolName, args, permissionApproved: true })
              .then((r) => r.result),
          requestPermission: () => Promise.resolve(true),
        },
        state,
        'propose_revision',
        {
          summary: 'Shorten the first clip',
          commands: [
            {
              kind: 'insertClip',
              clipId: 'clip-02',
              mediaId: 'asset-b',
              trackId: 'v1',
              at: time('60'),
              sourceIn: time('0'),
              sourceOut: time('60'),
            },
            { kind: 'trim', clipId: 'clip-01', sourceIn: time('0'), sourceOut: time('30') },
            ...closing,
          ],
        },
      );
      expect(outcome.isError).toBe(false);
      return JSON.parse(outcome.text) as { proposalId: string; warnings: unknown[] };
    };
    expect((await propose()).warnings).toMatchObject([{ code: 'TIMELINE_GAP' }]);
    const fixed = await propose({ kind: 'shiftClips', clipIds: ['clip-02'], delta: time('-30') });
    expect(fixed.warnings).toEqual([]);
    await pm.approveProposal(fixed.proposalId, rev);
    expect(pm.readState().filmHtml).toMatch(/id="clip-02"[^>]* at="1"/);
  });

  it('closes a one-frame gap an agent left, in the staged edit itself', async () => {
    const { pm } = createRoughCutFixture();
    const rev = pm.readState().metadata.activeRevision;
    const time = (frames: string) => createRationalTime(frames, 30, 1);
    const proposal = await pm.stageProposal({
      sessionId: 'sess-slip',
      summary: 'Two scenes',
      request: {
        projectId: 'proj-rc',
        baseRevision: rev,
        requestId: 'slip',
        actor: 'agent',
        commands: [
          { kind: 'trim', clipId: 'clip-01', sourceIn: time('0'), sourceOut: time('30') },
          {
            kind: 'insertClip',
            clipId: 'clip-02',
            mediaId: 'asset-b',
            trackId: 'v1',
            at: time('31'),
            sourceIn: time('0'),
            sourceOut: time('60'),
          },
        ],
      },
    });
    expect(proposal.diff.diagnostics).toEqual([]);
    expect(proposal.commands.at(-1)).toMatchObject({ kind: 'trim', clipId: 'clip-01' });
    await pm.approveProposal(proposal.proposalId, rev);
    expect(pm.readState().filmHtml).toMatch(/id="clip-01"[^>]*#t=0,1\.03/);
  });

  it('tells the agent why its first edit was refused', async () => {
    const { pm, router } = createRoughCutFixture();
    const state: NativeTurnState = { toolCalls: 0 };
    const outcome = await callNativeKatorTool(
      {
        provider: 'codex',
        sessionId: 'sess-bad',
        baseRevision: pm.readState().metadata.activeRevision,
        callTool: (toolName, args) =>
          router
            .execute({ sessionId: 'sess-bad', toolName, args, permissionApproved: true })
            .then((r) => r.result),
        requestPermission: () => Promise.resolve(true),
      },
      state,
      'propose_revision',
      { summary: 'Wrong', commands: [{ kind: 'removeClip', clipId: 'missing' }] },
    );
    expect(outcome).toMatchObject({ isError: true });
    expect(outcome.text).toContain('missing');
    expect(state.stagedProposal).toBeUndefined();
  });

  it('rejects explicit baseRevision mismatch in native tool call', async () => {
    const { pm, router } = createRoughCutFixture();
    const rev = pm.readState().metadata.activeRevision;

    const ctx: ProviderTurnContext = {
      sessionId: 'sess-rev',
      projectId: 'proj-rc',
      provider: 'claude',
      model: 'mock',
      threadId: 'thread-2',
      prompt: 'Assemble',
      baseRevision: rev,
      consentGranted: false,
      canonicalProjectDir: os.tmpdir(),
      sandboxRuntimeDir: os.tmpdir(),
      policy: {
        allowLiveExecution: false,
      },
      signal: new AbortController().signal,
      emitEvent: () => {},
      callTool: (toolName, args) =>
        router
          .execute({ sessionId: 'sess-rev', toolName, args, permissionApproved: true })
          .then((r) => r.result),
      requestPermission: async () => true,
    };

    const out = await callNativeKatorTool(ctx, { toolCalls: 0 }, 'assemble_rough_cut', {
      baseRevision: 'rev-wrong',
      summary: 'Wrong rev',
      segments: [
        {
          mediaId: 'asset-a',
          sourceIn: createRationalTime('0', 30, 1),
          sourceOut: createRationalTime('60', 30, 1),
        },
      ],
    });

    expect(out.isError).toBe(true);
    expect(out.text).toContain('STALE_REVISION');
    expect(pm.store.listProposals('proj-rc')).toHaveLength(0);
  });

  it('enforces advertised bounds and mutually exclusive segment selection, and returns full ProposalRecord internally', async () => {
    const { pm, router } = createRoughCutFixture();
    const rev = pm.readState().metadata.activeRevision;

    // Both candidate and explicit fields -> refused with zero proposal persistence.
    await expect(
      router.execute({
        sessionId: 'sess-val',
        toolName: 'assemble_rough_cut',
        permissionApproved: true,
        args: {
          baseRevision: rev,
          summary: 'Mixed selection',
          segments: [
            {
              assetId: 'asset-a',
              shotId: 'shot_000000000000',
              mediaId: 'asset-a',
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('30', 30, 1),
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION' });

    // Exceeds advertised 86400s max -> refused.
    await expect(
      router.execute({
        sessionId: 'sess-val',
        toolName: 'assemble_rough_cut',
        permissionApproved: true,
        args: {
          baseRevision: rev,
          summary: 'Too long',
          targetDurationSeconds: 86401,
          segments: [
            {
              mediaId: 'asset-a',
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('60', 30, 1),
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'SOURCE_RANGE_OUT_OF_BOUNDS' });

    expect(pm.store.listProposals('proj-rc')).toHaveLength(0);

    // Native tool call populates full ProposalRecord on state.stagedProposal and approval applies exact commands.
    const ctx: ProviderTurnContext = {
      sessionId: 'sess-full',
      projectId: 'proj-rc',
      provider: 'codex',
      model: 'mock',
      threadId: 'thread-full',
      prompt: 'Assemble',
      baseRevision: rev,
      consentGranted: false,
      canonicalProjectDir: os.tmpdir(),
      sandboxRuntimeDir: os.tmpdir(),
      policy: { allowLiveExecution: false },
      signal: new AbortController().signal,
      emitEvent: () => {},
      callTool: (toolName, args) =>
        router
          .execute({ sessionId: 'sess-full', toolName, args, permissionApproved: true })
          .then((r) => r.result),
      requestPermission: async () => true,
    };
    const state: NativeTurnState = { toolCalls: 0 };
    const nativeOut = await callNativeKatorTool(ctx, state, 'assemble_rough_cut', {
      baseRevision: rev,
      summary: 'Full proposal check',
      segments: [
        {
          mediaId: 'asset-a',
          sourceIn: createRationalTime('0', 30, 1),
          sourceOut: createRationalTime('60', 30, 1),
        },
      ],
    });
    expect(nativeOut.isError).toBe(false);
    expect(state.stagedProposal?.proposalHash).toMatch(/^[0-9a-f]{64}$/);
    expect(state.stagedProposal?.commands).toHaveLength(1);
    expect(state.stagedProposal?.diff.affectedClipIds).toHaveLength(1);

    await pm.approveProposal(state.stagedProposal!.proposalId, rev);
    const doc = parseFilmComposition(pm.readState().filmHtml, {
      rateNumerator: 30,
      rateDenominator: 1,
    });
    expect(doc.tracks[0]!.clips).toHaveLength(2);
  });

  it('persists zero proposal rows when inward-quantization repair leaves no positive interval', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-rc-fail-'));
    tempDirs.push(root);
    const projectDir = path.join(root, 'MixedFail.kator');
    const runtimeDir = path.join(root, 'runtime');
    const originalsDir = path.join(root, 'originals');
    fs.mkdirSync(originalsDir, { recursive: true });
    const mediaPath = path.join(originalsDir, 'c24.mp4');
    const buf = Buffer.from('synthetic-24fps');
    fs.writeFileSync(mediaPath, buf);

    const metadata: ProjectMetadata = {
      schemaVersion: 1,
      projectId: 'proj-rc-fail',
      name: 'Mixed Fail',
      defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
      activeRevision: 'rev-0001',
      locks: [],
      assets: [
        {
          assetId: 'asset-24',
          aliasPath: 'assets/originals/c24.mp4',
          locator: mediaPath,
          sha256: sha256Hex(buf),
          duration: createRationalTime('240', 24, 1),
          codec: 'h264',
          width: 1920,
          height: 1080,
          readOnly: true,
        },
      ],
    };
    const initialFilmHtml = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head>
<body><section id="v1"></section></body></html>`;
    const pm = trackProject(
      ProjectManager.initialize({ projectDir, runtimeDir, metadata, initialFilmHtml }),
    );
    const router = new ScopedProjectToolRouter(pm);

    await expect(
      router.execute({
        sessionId: 'sess-fail-repair',
        toolName: 'assemble_rough_cut',
        permissionApproved: true,
        args: {
          baseRevision: 'rev-0001',
          summary: 'Unrepairable tiny 24fps interval',
          segments: [
            {
              mediaId: 'asset-24',
              sourceIn: createRationalTime('2', 24, 1),
              sourceOut: createRationalTime('3', 24, 1),
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'SOURCE_RANGE_OUT_OF_BOUNDS' });

    expect(pm.store.listProposals('proj-rc-fail')).toHaveLength(0);
    expect(pm.readState().metadata.activeRevision).toBe('rev-0001');
  });
});

describe('native agent captions', () => {
  function nativeContext(
    router: ScopedProjectToolRouter,
    baseRevision: string,
  ): ProviderTurnContext {
    return {
      sessionId: 'sess-cap',
      projectId: 'proj-rc',
      provider: 'codex',
      model: 'mock',
      threadId: 'thread-cap',
      prompt: 'Add the subtitle "Good morning" at the start',
      baseRevision,
      consentGranted: false,
      canonicalProjectDir: os.tmpdir(),
      sandboxRuntimeDir: os.tmpdir(),
      policy: { allowLiveExecution: false },
      signal: new AbortController().signal,
      emitEvent: () => {},
      callTool: (toolName, args) =>
        router
          .execute({ sessionId: 'sess-cap', toolName, args, permissionApproved: true })
          .then((r) => r.result),
      requestPermission: async () => true,
    };
  }

  it('offers the expanded editing commands and guides subtitle discovery without inventing dialogue', () => {
    const variants = PROPOSAL_JSON_SCHEMA.properties.commands.items.anyOf;
    const kinds = variants.map((variant) => variant.properties.kind.enum[0]);
    expect(kinds).toEqual(
      expect.arrayContaining([
        'addTrack',
        'removeTrack',
        'setTrack',
        'setStage',
        'join',
        'setFraming',
        'setMasks',
        'setClipAudio',
        'setCaptions',
        'setCaption',
        'setCaptionStyle',
      ]),
    );
    const setTrackVariant = variants.find((v) => v.properties.kind.enum[0] === 'setTrack');
    expect(setTrackVariant?.properties).not.toHaveProperty('locked');
    expect(KATOR_NATIVE_INSTRUCTIONS).toContain('never invent dialogue');
    expect(KATOR_NATIVE_INSTRUCTIONS).toContain('transcribe_asset');
  });

  it('says which edit commands exist when one is refused', async () => {
    const { pm, router } = createRoughCutFixture();
    const propose = (command: unknown) =>
      callNativeKatorTool(
        nativeContext(router, pm.readState().metadata.activeRevision),
        { toolCalls: 0 },
        'propose_revision',
        { summary: 'Add a title', commands: [command] },
      );
    for (const variant of PROPOSAL_JSON_SCHEMA.properties.commands.items.anyOf) {
      expect(EDIT_COMMAND_REFERENCE).toContain(`{kind: "${variant.properties.kind.enum[0]}"`);
    }
    expect(EDIT_COMMAND_REFERENCE).toContain('{kind: "trim", clipId: string, sourceIn: TIME,');
    expect(EDIT_COMMAND_REFERENCE).toContain('editorial_title: centred title');
    expect(EDIT_COMMAND_REFERENCE).toContain('templateId: "shape"');

    const guessed = await propose({ kind: 'addTitle', text: 'Hello' });
    expect(guessed.isError).toBe(true);
    expect(guessed.text).toContain(EDIT_COMMAND_REFERENCE);
    const extra = await propose({
      kind: 'addTrack',
      trackId: 'v2',
      trackKind: 'video',
      aboveTrackId: 'v1',
    });
    expect(extra.text).toContain('Expected: {kind: "addTrack", trackId: string, trackKind:');
    expect(extra.text).not.toContain('"trim"');
  });

  it.each(['agent chat', 'tool router'])(
    'refuses commands the schema leaves out: %s',
    async (by) => {
      const { pm, router } = createRoughCutFixture();
      const { activeRevision } = pm.readState().metadata;
      const payload = {
        summary: 'Mark a moment',
        commands: [
          {
            kind: 'setMarkers',
            markers: [
              {
                markerId: 'm-1',
                at: { ticks: '30', rateNumerator: 30, rateDenominator: 1 },
                name: 'Beat',
              },
            ],
          },
        ],
      };
      if (by === 'agent chat') {
        const out = await callNativeKatorTool(
          nativeContext(router, activeRevision),
          { toolCalls: 0 },
          'propose_revision',
          payload,
        );
        expect(out.isError).toBe(true);
        expect(out.text).toContain('setMarkers is not available to agents');
        expect(out.text).toContain(EDIT_COMMAND_REFERENCE);
      } else {
        await expect(
          router.execute({
            sessionId: 'sess-1',
            toolName: 'propose_revision',
            args: payload,
            permissionApproved: true,
          }),
        ).rejects.toThrow('setMarkers is not available to agents');
      }
      expect(pm.store.listProposals('proj-rc')).toHaveLength(0);
    },
  );

  it('stages a caption track and a subtitle for review without changing the project', async () => {
    const { pm, router } = createRoughCutFixture();
    const before = pm.readState();

    const out = await callNativeKatorTool(
      nativeContext(router, before.metadata.activeRevision),
      { toolCalls: 0 },
      'propose_revision',
      {
        summary: 'Add the opening subtitle',
        commands: [
          { kind: 'addTrack', trackId: 't-captions', trackKind: 'captions' },
          {
            kind: 'setCaption',
            trackId: 't-captions',
            cue: { clipId: 'cap-1', startMs: 0, endMs: 1500, text: 'Good morning' },
          },
        ],
      },
    );

    expect(out.isError).toBe(false);
    const [proposal] = pm.store.listProposals('proj-rc');
    expect(proposal?.status).toBe('reviewable');
    const { comparison } = buildProposalComparison({
      baseHtml: before.filmHtml,
      metadata: before.metadata,
      currentRevision: before.metadata.activeRevision,
      proposal: proposal!,
    });
    expect(comparison.captionChanges).toEqual([
      {
        clipId: 'cap-1',
        after: expect.objectContaining({ startMs: 0, endMs: 1500, text: 'Good morning' }),
      },
    ]);
    expect(pm.readState().filmHtml).toBe(before.filmHtml);
    expect(pm.readState().metadata.activeRevision).toBe(before.metadata.activeRevision);
  });

  it('tells the agent why a caption was refused so it can correct it', async () => {
    const { pm, router } = createRoughCutFixture();

    const out = await callNativeKatorTool(
      nativeContext(router, pm.readState().metadata.activeRevision),
      { toolCalls: 0 },
      'propose_revision',
      {
        summary: 'Too short a subtitle',
        commands: [
          {
            kind: 'setCaption',
            trackId: 't-captions',
            cue: { clipId: 'cap-1', startMs: 0, endMs: 50, text: 'Hi' },
          },
        ],
      },
    );

    expect(out.isError).toBe(true);
    expect(out.text).toContain('Kator rejected the proposal (SOURCE_RANGE_OUT_OF_BOUNDS)');
    expect(out.text).toContain('at least 100 ms');
    expect(pm.store.listProposals('proj-rc')).toHaveLength(0);
  });
});
