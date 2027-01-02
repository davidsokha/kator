import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { EditRequest, ProjectMetadata } from '@kator/contracts';
import {
  MANNEQUIN_PACK_ID,
  MOTION_ATTR,
  createRationalTime,
  hasVisibleChanges,
  parseClipMotionSequence,
  parseFilmComposition,
  planMotionSequence,
  validateMotionSequence,
  type MotionSequenceSpec,
} from '@kator/core';
import { buildProposalComparison } from '@kator/core';
import { GeneratedClipMaker } from '../clips/generated-clips.js';
import {
  MockProviderAdapter,
  SessionManager,
  createDefaultServerConfig,
  startLocalServer,
} from '../index.js';
import { ProjectManager } from '../project/project-manager.js';
import { ScopedProjectToolRouter } from '../agent/tool-router.js';
import type { AgentMediaToolsHost } from '../agent/agent-media-tools.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { planMotionSequenceEdit } from './motion-sequence-edit.js';
import { motionSequenceBakeKey } from './motion-sequence-key.js';
import { keptMotionClip, motionMediaId } from './motion-sequence-media.js';

const BROWSER = process.env['KATOR_CLIP_BROWSER'];
const timebase = { rateNumerator: 30, rateDenominator: 1 };
const stage = { width: 180, height: 320 };
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
});

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-motion-edit-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function createProject(root = tempRoot()) {
  const projectDir = path.join(root, 'Motion.kator');
  const runtimeDir = path.join(root, 'runtime');
  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'proj-motion-edit',
    name: 'Motion edit',
    defaultTimebase: timebase,
    activeRevision: 'rev-0001',
    locks: [],
    assets: [],
  };
  const pm = ProjectManager.initialize({
    projectDir,
    runtimeDir,
    metadata,
    initialFilmHtml: `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=${String(stage.width)}, height=${String(stage.height)}"></head>
<body>
<section id="v1"></section>
</body>
</html>`,
  });
  cleanups.push(() => pm.close());
  return pm;
}

function writeSyntheticVideo(file: string, frames: number) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync(
    resolveRuntimeTool('ffmpeg'),
    [
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=0x101820:s=${String(stage.width)}x${String(stage.height)}:r=30`,
      '-frames:v',
      String(frames),
      '-an',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      file,
    ],
    { timeout: 30_000 },
  );
}

function prepareBaked(pm: ProjectManager, moves: MotionSequenceSpec['moves']) {
  const sequence = validateMotionSequence({ packId: MANNEQUIN_PACK_ID, moves });
  const plan = planMotionSequence(sequence, timebase);
  const cacheKey = motionSequenceBakeKey({
    spec: sequence,
    timebase,
    width: stage.width,
    height: stage.height,
  });
  const mediaId = motionMediaId(cacheKey);
  let file: string;
  try {
    file = keptMotionClip(pm.madeMediaDir, cacheKey);
  } catch {
    fs.mkdirSync(pm.madeMediaDir, { recursive: true });
    file = keptMotionClip(pm.madeMediaDir, cacheKey);
  }
  writeSyntheticVideo(file, plan.frameCount);
  return { sequence, plan, cacheKey, mediaId, file };
}

function routerFor(pm: ProjectManager, browser: string | null | undefined = undefined) {
  const host =
    browser === undefined
      ? undefined
      : {
          getCapabilities: async () => ({
            asr: {
              fast: { modelInstalled: false, workerAvailable: false },
              accurate: { modelInstalled: false, workerAvailable: false },
            },
            ocr: { modelInstalled: false, workerAvailable: false },
            tts: { modelInstalled: false, workerAvailable: false },
            translationProviderAvailable: false,
          }),
          generatedClips: {
            browser: async () => browser,
          } as unknown as GeneratedClipMaker,
        };
  return new ScopedProjectToolRouter(
    pm,
    undefined,
    host as unknown as AgentMediaToolsHost | undefined,
  );
}

async function propose(
  router: ScopedProjectToolRouter,
  commands: EditRequest['commands'],
  summary = 'Motion sequence',
) {
  return router.execute({
    sessionId: 's',
    toolName: 'propose_revision',
    permissionApproved: true,
    args: { summary, commands },
  });
}

describe('motion sequence editor integration', () => {
  it('applies prepared motion commands directly through the human edit path', async () => {
    const pm = createProject();
    const baked = prepareBaked(pm, [
      { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
      { moveId: 'cross', speed: 1, pauseAfterMs: 100 },
    ]);
    const edit = planMotionSequenceEdit({
      sequenceId: 'direct',
      sequence: baked.sequence,
      atSeconds: 0,
      mediaId: baked.mediaId,
      document: pm.readState().document,
      timebase,
    });
    const baseRevision = pm.readState().metadata.activeRevision;
    const result = await pm.applyHumanEdit({
      projectId: pm.readState().metadata.projectId,
      baseRevision,
      requestId: 'human-motion-direct',
      actor: 'human',
      commands: edit.commands,
    });
    expect(result.metadata.activeRevision).not.toBe(baseRevision);
    expect(result.filmHtml).toContain(MOTION_ATTR);
    expect(result.metadata.assets.map((asset) => asset.assetId)).toEqual(
      expect.arrayContaining([baked.mediaId, 'sound-whoosh-quick', 'sound-impact-drum']),
    );
    expect(result.metadata.assets.every((asset) => fs.existsSync(asset.locator))).toBe(true);
    const picture = result.document.tracks
      .flatMap((track) => track.clips)
      .find((clip) => clip.id === edit.clipIds.picture)!;
    expect(parseClipMotionSequence(picture.attrs[MOTION_ATTR] as string)).toEqual({
      sequenceId: 'direct',
      sequence: baked.sequence,
    });
    expect(edit.commands.some((command) => command.kind === 'insertClip' && command.motion)).toBe(
      true,
    );
  });

  it('updates one sequence without touching another whose ID starts with the same prefix', async () => {
    const pm = createProject();
    const router = routerFor(pm);
    const combo = prepareBaked(pm, [{ moveId: 'jab' }]);
    const comboExtra = prepareBaked(pm, [{ moveId: 'cross' }]);
    const comboEdit = planMotionSequenceEdit({
      sequenceId: 'combo',
      sequence: combo.sequence,
      atSeconds: 0,
      mediaId: combo.mediaId,
      document: pm.readState().document,
      timebase,
    });
    const extraEdit = planMotionSequenceEdit({
      sequenceId: 'combo-extra',
      sequence: comboExtra.sequence,
      atSeconds: 3,
      mediaId: comboExtra.mediaId,
      document: pm.readState().document,
      timebase,
    });
    const created = (
      await propose(router, [...comboEdit.commands, ...extraEdit.commands], 'Two motion combos')
    ).stagedProposal!;
    expect(created.status, JSON.stringify(created.diff)).toBe('reviewable');
    await pm.approveProposal(created.proposalId, 'rev-0001');
    const initial = pm.readState();
    for (const clipId of [
      ...extraEdit.clipIds.hudActive,
      extraEdit.clipIds.sfx[0]!,
      extraEdit.clipIds.hudBase,
      extraEdit.clipIds.picture,
    ]) {
      expect(initial.filmHtml).toContain(`id="${clipId}"`);
    }

    const nextCombo = prepareBaked(pm, [{ moveId: 'slip' }]);
    const update = planMotionSequenceEdit({
      sequenceId: 'combo',
      sequence: nextCombo.sequence,
      atSeconds: 0,
      mediaId: nextCombo.mediaId,
      document: initial.document,
      timebase,
    });
    const updated = (await propose(router, [...update.commands], 'Update only combo'))
      .stagedProposal!;
    expect(updated.status, JSON.stringify(updated.diff)).toBe('reviewable');
    await pm.approveProposal(updated.proposalId, initial.metadata.activeRevision);
    const after = pm.readState();
    for (const clipId of [
      extraEdit.clipIds.picture,
      extraEdit.clipIds.hudBase,
      ...extraEdit.clipIds.hudActive,
      ...extraEdit.clipIds.sfx,
    ]) {
      expect(after.filmHtml).toContain(`id="${clipId}"`);
    }
    expect(after.filmHtml).not.toContain(`id="${comboEdit.clipIds.picture}"`);
    expect(after.filmHtml).toContain(`id="${update.clipIds.picture}"`);
  }, 120_000);

  it('persists the sequence on its clip, adds native HUD/SFX, updates atomically, and refuses stale, locked and mismatched edits', async () => {
    const pm = createProject();
    const router = routerFor(pm);
    const firstBaked = prepareBaked(pm, [
      { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
      { moveId: 'cross', speed: 1, pauseAfterMs: 200 },
    ]);
    const firstEdit = planMotionSequenceEdit({
      sequenceId: 'combo',
      sequence: firstBaked.sequence,
      atSeconds: 0.5,
      mediaId: firstBaked.mediaId,
      document: pm.readState().document,
      timebase,
    });
    const firstProposal = (await propose(router, [...firstEdit.commands], 'Add motion combo'))
      .stagedProposal!;
    expect(firstProposal.status).toBe('reviewable');
    expect(pm.readState().filmHtml).not.toContain(MOTION_ATTR);
    const review = buildProposalComparison({
      baseHtml: pm.readState().filmHtml,
      metadata: await pm.proposalMetadata(pm.readState().metadata, firstProposal),
      currentRevision: pm.readState().metadata.activeRevision,
      proposal: firstProposal,
    }).comparison;
    expect(hasVisibleChanges(review)).toBe(true);
    expect(review.addedClips).toHaveLength(6);
    expect(review.validationErrors).toEqual([]);

    await pm.approveProposal(firstProposal.proposalId, 'rev-0001');
    const afterFirst = pm.readState();
    expect(afterFirst.filmHtml).toContain(MOTION_ATTR);
    expect(afterFirst.metadata.assets.map((asset) => asset.assetId)).toContain(firstBaked.mediaId);
    expect(afterFirst.metadata.assets.every((asset) => fs.existsSync(asset.locator))).toBe(true);
    expect(pm.verifyOriginalsIntegrity()).toMatchObject({ ok: true });
    const picture = afterFirst.document.tracks
      .flatMap((track) => track.clips)
      .find((clip) => clip.id === firstEdit.clipIds.picture)!;
    expect(parseClipMotionSequence(picture.attrs[MOTION_ATTR] as string).sequence).toEqual(
      firstBaked.sequence,
    );
    expect(picture.at).toEqual(createRationalTime(15, 30, 1));
    for (const clipId of [
      firstEdit.clipIds.picture,
      firstEdit.clipIds.hudBase,
      ...firstEdit.clipIds.hudActive,
      ...firstEdit.clipIds.sfx,
    ]) {
      expect(afterFirst.filmHtml).toContain(`id="${clipId}"`);
    }
    expect(afterFirst.document.tracks.map((track) => track.id)).toEqual(
      expect.arrayContaining([
        firstEdit.hudTrackId,
        firstEdit.hudBaseTrackId,
        firstEdit.audioTrackId,
      ]),
    );
    const summaryAfterFirst = (
      await router.execute({ sessionId: 's', toolName: 'get_project_summary', args: {} })
    ).result as {
      motionSequences: {
        sequenceId: string;
        moves: { moveId: string }[];
        steps: { moveId: string; cueFrame: number; cueSeconds: number }[];
        cues: { soundId: string }[];
      }[];
      clips: { id: string; motionSequenceId?: string }[];
    };
    expect(summaryAfterFirst.motionSequences).toHaveLength(1);
    expect(summaryAfterFirst.motionSequences[0]).toMatchObject({
      sequenceId: 'combo',
      moves: [
        { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
        { moveId: 'cross', speed: 1, pauseAfterMs: 200 },
      ],
    });
    expect(summaryAfterFirst.motionSequences[0]!.cues.map((cue) => cue.soundId)).toEqual([
      'whoosh-quick',
      'impact-drum',
    ]);
    expect(summaryAfterFirst.motionSequences[0]!.steps.map((step) => step.moveId)).toEqual([
      'jab',
      'cross',
    ]);
    expect(
      summaryAfterFirst.clips.find((clip) => clip.id === firstEdit.clipIds.picture)
        ?.motionSequenceId,
    ).toBe('combo');
    const rendered = (
      await router.execute({
        sessionId: 's',
        toolName: 'get_edit_frames',
        args: { atSeconds: [0.6, 0.9] },
      })
    ).result as { image?: { mimeType?: string; base64?: string } };
    expect(rendered.image?.mimeType).toBe('image/jpeg');
    expect(rendered.image?.base64?.length ?? 0).toBeGreaterThan(1_000);

    // Reorder and retime the same sequence: old derived clips are replaced atomically.
    const secondBaked = prepareBaked(pm, [
      { moveId: 'slip', speed: 1, pauseAfterMs: 0 },
      { moveId: 'jab', speed: 0.5, pauseAfterMs: 100 },
    ]);
    const secondEdit = planMotionSequenceEdit({
      sequenceId: 'combo',
      sequence: secondBaked.sequence,
      atSeconds: 0.5,
      mediaId: secondBaked.mediaId,
      document: pm.readState().document,
      timebase,
    });
    const secondProposal = (await propose(router, [...secondEdit.commands], 'Update motion combo'))
      .stagedProposal!;
    expect(secondProposal.status, JSON.stringify(secondProposal.diff)).toBe('reviewable');
    await pm.approveProposal(secondProposal.proposalId, afterFirst.metadata.activeRevision);
    const afterSecond = pm.readState();
    for (const oldId of [
      firstEdit.clipIds.picture,
      firstEdit.clipIds.hudBase,
      ...firstEdit.clipIds.hudActive,
      ...firstEdit.clipIds.sfx,
    ]) {
      expect(afterSecond.filmHtml).not.toContain(`id="${oldId}"`);
    }
    for (const newId of [
      secondEdit.clipIds.picture,
      secondEdit.clipIds.hudBase,
      ...secondEdit.clipIds.hudActive,
      ...secondEdit.clipIds.sfx,
    ]) {
      expect(afterSecond.filmHtml).toContain(`id="${newId}"`);
    }
    const updatedPicture = afterSecond.document.tracks
      .flatMap((track) => track.clips)
      .find((clip) => clip.id === secondEdit.clipIds.picture)!;
    expect(parseClipMotionSequence(updatedPicture.attrs[MOTION_ATTR] as string).sequence).toEqual(
      secondBaked.sequence,
    );

    // A mismatched picture asset cannot attach to the new sequence.
    const mismatchCommands = planMotionSequenceEdit({
      sequenceId: 'combo',
      sequence: secondBaked.sequence,
      atSeconds: 2,
      mediaId: firstBaked.mediaId,
      document: afterSecond.document,
      timebase,
    }).commands;
    await expect(propose(router, [...mismatchCommands])).rejects.toMatchObject({
      code: 'MISSING_ASSET',
    });
    expect(pm.readState().metadata.activeRevision).toBe(afterSecond.metadata.activeRevision);

    // A sequence whose bake file is missing cannot attach either.
    const missingBaked = prepareBaked(pm, [
      { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
      { moveId: 'slip', speed: 1, pauseAfterMs: 0 },
    ]);
    const missingEdit = planMotionSequenceEdit({
      sequenceId: 'combo',
      sequence: missingBaked.sequence,
      atSeconds: 2,
      mediaId: missingBaked.mediaId,
      document: afterSecond.document,
      timebase,
    });
    fs.rmSync(missingBaked.file);
    await expect(propose(router, [...missingEdit.commands])).rejects.toMatchObject({
      code: 'MISSING_ASSET',
    });
    expect(pm.readState().metadata.activeRevision).toBe(afterSecond.metadata.activeRevision);

    // A stale base revision cannot apply an edit.
    const currentRevision = pm.readState().metadata.activeRevision;
    const staleRequest: EditRequest = {
      projectId: pm.readState().metadata.projectId,
      baseRevision: 'rev-0001',
      requestId: 'stale-motion',
      actor: 'human',
      commands: [{ kind: 'removeClip', clipId: secondEdit.clipIds.picture }],
    };
    await expect(pm.applyHumanEdit(staleRequest)).rejects.toMatchObject({ code: 'STALE_REVISION' });
    expect(pm.readState().filmHtml).toBe(afterSecond.filmHtml);
    expect(pm.readState().metadata.activeRevision).toBe(currentRevision);

    // Locking the HUD track makes an update fail as one batch without changing the film.
    await pm.applyHumanEdit({
      projectId: pm.readState().metadata.projectId,
      baseRevision: currentRevision,
      requestId: 'lock-hud',
      actor: 'human',
      commands: [{ kind: 'setTrack', trackId: secondEdit.hudTrackId, locked: true }],
    });
    const lockedRevision = pm.readState().metadata.activeRevision;
    const lockedHtml = pm.readState().filmHtml;
    const lockedBaked = prepareBaked(pm, [{ moveId: 'jab', speed: 1, pauseAfterMs: 0 }]);
    const lockedEdit = planMotionSequenceEdit({
      sequenceId: 'combo',
      sequence: lockedBaked.sequence,
      atSeconds: 0.5,
      mediaId: lockedBaked.mediaId,
      document: pm.readState().document,
      timebase,
    });
    const lockedProposal = (await propose(router, [...lockedEdit.commands])).stagedProposal!;
    expect(lockedProposal.status).toBe('invalid');
    expect(lockedProposal.diff.diagnostics[0]?.code).toBe('LOCKED_PROPERTY');
    expect(pm.readState().metadata.activeRevision).toBe(lockedRevision);
    expect(pm.readState().filmHtml).toBe(lockedHtml);
  }, 120_000);
});

describe('manual motion sequence prepare route', () => {
  it('registers prepared media without changing the film, then applies the returned commands atomically', async () => {
    const pm = createProject();
    const sessions = new SessionManager(pm, { adapters: [new MockProviderAdapter()] });
    const config = createDefaultServerConfig(0);
    const previousBrowser = process.env['KATOR_CLIP_BROWSER'];
    process.env['KATOR_CLIP_BROWSER'] = path.join(pm.projectDir, 'missing-browser.exe');
    const server = await startLocalServer(config, {
      projectManager: pm,
      sessionManager: sessions,
    });
    const route = `${server.url}/api/projects/${pm.readState().metadata.projectId}/motion-sequence/prepare`;
    const headers = {
      authorization: `Bearer ${config.capabilityToken}`,
      'content-type': 'application/json',
    };
    const prepare = (body: Record<string, unknown>) =>
      fetch(route, { method: 'POST', headers, body: JSON.stringify(body) });
    try {
      const baseRevision = pm.readState().metadata.activeRevision;
      expect(
        (
          await prepare({
            requestId: 'motion-unknown-key',
            baseRevision,
            sequenceId: 'ui-combo',
            moves: [{ moveId: 'jab' }],
            extra: true,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await prepare({
            requestId: 'motion-stale',
            baseRevision: 'rev-0000',
            sequenceId: 'ui-combo',
            moves: [{ moveId: 'jab' }],
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await prepare({
            requestId: 'motion-no-browser',
            baseRevision,
            sequenceId: 'ui-combo',
            moves: [{ moveId: 'jab' }],
          })
        ).status,
      ).toBe(503);
      expect(fs.existsSync(path.join(pm.madeMediaDir, 'motion-sequences'))).toBe(false);
      expect(pm.readState().metadata.assets).toHaveLength(0);

      const moves = [
        { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
        { moveId: 'cross', speed: 1, pauseAfterMs: 100 },
      ];
      const sequence = validateMotionSequence({ packId: MANNEQUIN_PACK_ID, moves });
      const plan = planMotionSequence(sequence, timebase);
      const cacheKey = motionSequenceBakeKey({
        spec: sequence,
        timebase,
        width: stage.width,
        height: stage.height,
      });
      const mediaId = motionMediaId(cacheKey);
      fs.mkdirSync(pm.madeMediaDir, { recursive: true });
      const cachedFile = keptMotionClip(pm.madeMediaDir, cacheKey);
      writeSyntheticVideo(cachedFile, plan.frameCount);
      process.env['KATOR_CLIP_BROWSER'] = process.execPath;

      const preparedResponse = await prepare({
        requestId: 'motion-ok',
        baseRevision,
        sequenceId: 'ui-combo',
        moves,
        atSeconds: 0.5,
      });
      expect(preparedResponse.status).toBe(200);
      const prepared = (await preparedResponse.json()) as {
        mediaId: string;
        clipIds: {
          picture: string;
          hudBase: string;
          hudActive: string[];
          sfx: string[];
        };
        commands: EditRequest['commands'];
        media: {
          result: {
            metadata: ProjectMetadata;
            document: ReturnType<ProjectManager['readState']>['document'];
          };
        };
      };
      expect(prepared.mediaId).toBe(mediaId);
      expect(prepared.media.result.metadata.activeRevision).not.toBe(baseRevision);
      expect(prepared.media.result.metadata.assets.map((asset) => asset.assetId)).toEqual(
        expect.arrayContaining([mediaId, 'sound-whoosh-quick', 'sound-impact-drum']),
      );
      const registered = pm.readState();
      expect(registered.filmHtml).not.toContain(MOTION_ATTR);
      expect(registered.metadata.activeRevision).toBe(
        prepared.media.result.metadata.activeRevision,
      );

      const applyResponse = await fetch(
        `${server.url}/api/projects/${pm.readState().metadata.projectId}/commands`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            projectId: pm.readState().metadata.projectId,
            baseRevision: prepared.media.result.metadata.activeRevision,
            requestId: 'human-motion-ui',
            actor: 'human',
            commands: prepared.commands,
          }),
        },
      );
      expect(applyResponse.status).toBe(200);
      const applied = (await applyResponse.json()) as {
        filmHtml: string;
        document: ReturnType<ProjectManager['readState']>['document'];
      };
      expect(applied.filmHtml).toContain(MOTION_ATTR);
      const picture = applied.document.tracks
        .flatMap((track) => track.clips)
        .find((clip) => clip.id === prepared.clipIds.picture)!;
      expect(parseClipMotionSequence(picture.attrs[MOTION_ATTR] as string)).toEqual({
        sequenceId: 'ui-combo',
        sequence,
      });
      expect(parseClipMotionSequence(picture.attrs[MOTION_ATTR] as string).sequenceId).toBe(
        'ui-combo',
      );
    } finally {
      await server.close();
      if (previousBrowser === undefined) delete process.env['KATOR_CLIP_BROWSER'];
      else process.env['KATOR_CLIP_BROWSER'] = previousBrowser;
    }
  }, 120_000);
});

describe.skipIf(!BROWSER)('make_motion_sequence tool with the real baker', () => {
  it('bakes, plans commands, stages a reviewable proposal, and applies it', async () => {
    const pm = createProject();
    const router = routerFor(pm, BROWSER!);
    const response = await router.execute({
      sessionId: 's',
      toolName: 'make_motion_sequence',
      permissionApproved: true,
      args: {
        sequenceId: 'reel-1',
        moves: [{ moveId: 'jab' }, { moveId: 'cross', pauseAfterMs: 100 }],
        atSeconds: 0,
      },
    });
    const result = response.result as {
      mediaId: string;
      frameCount: number;
      plan: { steps: { moveId: string; startFrame: number }[]; cues: { soundId: string }[] };
      commands: EditRequest['commands'];
      renderer?: { software: boolean };
    };
    expect(result.frameCount).toBeGreaterThan(10);
    expect(result.plan.steps.map((step) => step.moveId)).toEqual(['jab', 'cross']);
    expect(result.plan.cues.map((cue) => cue.soundId)).toEqual(['whoosh-quick', 'impact-drum']);
    expect(result.commands.length).toBeGreaterThan(4);
    const staged = (await propose(router, result.commands, 'Make a mannequin combo'))
      .stagedProposal!;
    expect(staged.status).toBe('reviewable');
    await pm.approveProposal(staged.proposalId, 'rev-0001');
    const state = pm.readState();
    expect(state.filmHtml).toContain(MOTION_ATTR);
    expect(state.metadata.assets.map((asset) => asset.assetId)).toContain(result.mediaId);
    const parsed = parseFilmComposition(state.filmHtml, timebase);
    const picture = parsed.tracks
      .flatMap((track) => track.clips)
      .find((clip) => clip.id.includes('picture'))!;
    expect(parseClipMotionSequence(picture.attrs[MOTION_ATTR] as string).sequenceId).toBe('reel-1');
    expect(picture.attrs['data-kator-motion']).toBeTruthy();
  }, 180_000);

  it('fails closed when the clip browser is unavailable', async () => {
    const pm = createProject();
    const router = routerFor(pm, null);
    await expect(
      router.execute({
        sessionId: 's',
        toolName: 'make_motion_sequence',
        permissionApproved: true,
        args: { sequenceId: 'reel-1', moves: [{ moveId: 'jab' }] },
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect(fs.existsSync(path.join(pm.madeMediaDir, 'motion-sequences'))).toBe(false);
  });
});
