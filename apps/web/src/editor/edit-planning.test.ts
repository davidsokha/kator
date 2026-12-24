import { describe, expect, it } from 'vitest';
import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import { createRationalTime, parseFilmComposition, validateAndCompileEditBatch } from '@kator/core';
import {
  clipAtFrame,
  describeEditError,
  nextClipId,
  pixelsToFrames,
  planApplyTemplate,
  planInsertMedia,
  planEditIntent,
  planMove,
  planSplit,
  planTrimEdge,
  planTrimToFrame,
  toFrames,
} from './edit-planning.js';
import { projectSnapshotToWorkspaceView, type WorkspaceProjectView } from './workspace-store.js';

// 24 fps project. clip-01 uses frames 0-96 of a 120-frame source and sits at 0-96.
// clip-02 uses 24-72 of a 96-frame source and sits at 120-168, leaving a 24-frame gap.
const timebase = { rateNumerator: 24, rateDenominator: 1 };
const html = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<section id="v1">
  <video id="clip-01" data-label="one" src="assets/originals/one.mp4#t=0,4" at="0"></video>
  <video id="clip-02" data-label="two" src="assets/originals/two.mp4#t=1,3" at="5"></video>
</section>
</body></html>
`;

function metadata(locks: ProjectMetadata['locks'] = []): ProjectMetadata {
  const asset = (id: string, name: string, frames: string) => ({
    assetId: id,
    aliasPath: `assets/originals/${name}`,
    locator: `/media/${name}`,
    sha256: 'a'.repeat(64),
    duration: createRationalTime(frames, 24, 1),
    codec: 'h264',
    width: 1920,
    height: 1080,
    readOnly: true as const,
  });
  return {
    schemaVersion: 1,
    projectId: 'proj-test',
    name: 'Test',
    defaultTimebase: timebase,
    activeRevision: 'rev-0001',
    locks,
    assets: [asset('asset-01', 'one.mp4', '120'), asset('asset-02', 'two.mp4', '96')],
  };
}

function view(locks: ProjectMetadata['locks'] = []): WorkspaceProjectView {
  return projectSnapshotToWorkspaceView({
    metadata: metadata(locks),
    document: parseFilmComposition(html, timebase),
  });
}

/** Runs the commands through the same validator the server uses and returns the new clips. */
function accept(commands: readonly EditCommand[]) {
  const result = validateAndCompileEditBatch({
    html,
    metadata: metadata(),
    currentRevision: 'rev-0001',
    request: {
      projectId: 'proj-test',
      baseRevision: 'rev-0001',
      requestId: 'test',
      actor: 'human',
      commands,
    },
  });
  return Object.fromEntries(
    result.document.tracks
      .flatMap((track) => track.clips)
      .map((clip) => [
        clip.id,
        {
          at: Number(clip.at.ticks),
          in: Number(clip.sourceIn.ticks),
          out: Number(clip.sourceOut.ticks),
        },
      ]),
  );
}

describe('edit planning', () => {
  it('converts pointer distance to whole frames', () => {
    const tb = { fpsNumerator: 24, fpsDenominator: 1 };
    expect(pixelsToFrames(100, 100, tb)).toBe(24);
    expect(pixelsToFrames(2, 100, tb)).toBe(0);
    expect(pixelsToFrames(-3, 100, tb)).toBe(-1);
    expect(pixelsToFrames(10, 0, tb)).toBe(0);
  });

  it('extends the end of a clip up to the next clip, and no further than its source', () => {
    const plan = planTrimEdge(view(), 'clip-01', 'end', 1000);
    expect(plan.ok && plan.preview).toEqual({ start: 0, length: 120 });
    // Stopped by the source (120 frames) before the next clip at 120.
    expect(plan.ok && accept(plan.commands)['clip-01']).toEqual({ at: 0, in: 0, out: 120 });

    const shorter = planTrimEdge(view(), 'clip-01', 'end', -1000);
    expect(shorter.ok && shorter.preview).toEqual({ start: 0, length: 1 });
  });

  it('trims the start without moving the rest of the clip', () => {
    const plan = planTrimEdge(view(), 'clip-02', 'start', 12);
    expect(plan.ok && plan.preview).toEqual({ start: 132, length: 36 });
    expect(plan.ok && accept(plan.commands)['clip-02']).toEqual({ at: 132, in: 36, out: 72 });

    // Extending the start stops at source frame 0 (24 frames back), before the previous clip.
    const extend = planTrimEdge(view(), 'clip-02', 'start', -1000);
    expect(extend.ok && extend.preview).toEqual({ start: 96, length: 72 });
    expect(extend.ok && accept(extend.commands)['clip-02']).toEqual({ at: 96, in: 0, out: 72 });
  });

  it('moves a clip within the free room on its track', () => {
    const left = planMove(view(), 'clip-02', -1000);
    expect(left.ok && left.preview.start).toBe(96);
    expect(left.ok && accept(left.commands)['clip-02']?.at).toBe(96);

    const right = planMove(view(), 'clip-01', 1000);
    expect(right.ok && right.preview.start).toBe(1000);

    const last = planMove(view(), 'clip-02', 48);
    expect(last.ok && accept(last.commands)['clip-02']?.at).toBe(168);
    expect(planMove(view(), 'clip-01', -5)).toEqual({
      ok: false,
      reason: 'This clip cannot move earlier: it already meets the previous clip or the start.',
    });
    expect(planMove(view(), 'clip-01', 0)).toEqual({ ok: false, reason: 'No change.' });
  });

  it('moves a clip across a neighbour into an earlier open gap', () => {
    const base = view();
    const third = {
      ...base.clips[1]!,
      id: 'clip-03',
      label: 'three',
      startTime: createRationalTime('220', 24, 1),
      durationTime: createRationalTime('12', 24, 1),
      sourceIn: createRationalTime('0', 24, 1),
      sourceOut: createRationalTime('12', 24, 1),
    };
    const project = { ...base, clips: [...base.clips, third] };
    const plan = planMove(project, 'clip-03', -115);
    expect(plan.ok && plan.preview).toEqual({ start: 105, length: 12 });
    if (plan.ok) {
      expect(plan.commands).toEqual([
        {
          kind: 'move',
          clipId: 'clip-03',
          trackId: 'v1',
          at: createRationalTime('105', 24, 1),
        },
      ]);
    }
  });

  it('splits at a frame strictly inside the clip with a new unique id', () => {
    const project = view();
    expect(nextClipId(project)).toBe('clip-03');
    const plan = planSplit(project, 'clip-02', 130);
    expect(plan.ok && accept(plan.commands)).toMatchObject({
      'clip-02': { at: 120, in: 24, out: 34 },
      'clip-03': { at: 130, in: 34, out: 72 },
    });
    expect(planSplit(project, 'clip-02', 120).ok).toBe(false);
    expect(planSplit(project, 'clip-02', 168).ok).toBe(false);
  });

  it('trims to the playhead and finds the clip under it', () => {
    const project = view();
    expect(clipAtFrame(project, 130, [])?.id).toBe('clip-02');
    expect(clipAtFrame(project, 100, [])).toBeUndefined();
    const end = planTrimToFrame(project, 'clip-01', 'end', 48);
    expect(end.ok && accept(end.commands)['clip-01']).toEqual({ at: 0, in: 0, out: 48 });
    const start = planTrimToFrame(project, 'clip-01', 'start', 48);
    expect(start.ok && accept(start.commands)['clip-01']).toEqual({ at: 48, in: 48, out: 96 });
  });

  it('refuses locked properties before contacting the server', () => {
    const project = view([{ clipId: 'clip-01', property: 'trim' }]);
    expect(planTrimEdge(project, 'clip-01', 'end', 5)).toEqual({
      ok: false,
      reason: 'This clip is locked against trimming.',
    });
    expect(planMove(project, 'clip-01', 5).ok).toBe(true);
    const moveLocked = view([{ clipId: 'clip-02', property: 'move' }]);
    // A start trim also moves the clip, so a move lock blocks it.
    expect(planTrimEdge(moveLocked, 'clip-02', 'start', 5).ok).toBe(false);
    expect(planTrimEdge(moveLocked, 'clip-02', 'end', -5).ok).toBe(true);
  });

  it('keeps an intentional overlap instead of forcing the clip to jump', () => {
    const overlapping = { ...view() };
    const clips = overlapping.clips.map((clip) =>
      clip.id === 'clip-02' ? { ...clip, startTime: createRationalTime('90', 24, 1) } : clip,
    );
    const project = { ...overlapping, clips };
    expect(toFrames(clips[1]!.startTime, project)).toBe(90);
    // The overlapping clip is not treated as a wall: the move is exactly the drag distance.
    const plan = planMove(project, 'clip-02', -1);
    expect(plan.ok && plan.preview.start).toBe(89);
  });

  it('lets an existing overlapping clip move out to free space past its neighbours', () => {
    const base = view();
    const clips = [
      base.clips[0]!,
      { ...base.clips[1]!, startTime: createRationalTime('90', 24, 1) },
      {
        ...base.clips[1]!,
        id: 'clip-03',
        label: 'three',
        startTime: createRationalTime('138', 24, 1),
        durationTime: createRationalTime('48', 24, 1),
      },
    ];
    const project = { ...base, clips };
    const plan = planMove(project, 'clip-02', 300);
    expect(plan.ok && plan.preview).toEqual({ start: 390, length: 48 });
  });
});

describe('refused edit messages', () => {
  it('explains stale revisions, locks and source bounds in plain terms', () => {
    expect(describeEditError('STALE_REVISION: Base revision "rev-0001" is stale')).toContain(
      'The project changed before this edit arrived',
    );
    expect(
      describeEditError('LOCKED_PROPERTY: Property "trim" on clip "clip-02" is manually locked'),
    ).toBe(
      'The edit was not applied because a lock protects it. Property "trim" on clip "clip-02" is manually locked',
    );
    expect(describeEditError('network down')).toBe('The edit was not applied. network down');
  });
});

describe('insert and remove planning', () => {
  it('plans gap-preserving multi-delete and refuses every property lock', () => {
    const plan = planEditIntent(view(), { kind: 'remove' }, createRationalTime('0', 24, 1), [
      'clip-01',
    ]);
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(accept(plan.commands)['clip-02']?.at).toBe(120);
    expect(
      planEditIntent(
        view([{ clipId: 'clip-01', property: 'text' }]),
        { kind: 'remove' },
        createRationalTime('0', 24, 1),
        ['clip-01'],
      ).ok,
    ).toBe(false);
  });
  it('inserts exact registered source duration and refuses missing media or incompatible tracks', () => {
    const project = view();
    const plan = planInsertMedia(project, 'asset-01', 'v1', 240);
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.commands[0]?.kind === 'insertClip')
      expect(accept(plan.commands)[plan.commands[0].clipId]?.at).toBe(240);
    expect(planInsertMedia(project, 'unknown', 'v1', 0).ok).toBe(false);
    expect(planInsertMedia(project, 'asset-01', 'unknown', 0).ok).toBe(false);
    expect(
      planInsertMedia(
        { ...project, tracks: project.tracks.map((t) => ({ ...t, locked: true })) },
        'asset-01',
        'v1',
        0,
      ).ok,
    ).toBe(false);
  });

  it('moves an overlapping media drop to the nearest free timeline gap', () => {
    const project = view();
    const plan = planInsertMedia(project, 'asset-01', 'v1', 48, true);
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.preview.start).toBe(168);
      const inserted = plan.commands.flatMap((c) => (c.kind === 'insertClip' ? [c.clipId] : []));
      const clips = accept(plan.commands);
      // The picture and its linked sound start together.
      expect(inserted.map((id) => clips[id]?.at)).toEqual([168, 168]);
    }
  });

  it('plans applyTemplate for lower-third subtitles and refuses empty text or locked tracks', () => {
    const project = view();
    const plan = planApplyTemplate(project, {
      templateId: 'lower_third',
      frame: 48,
      durationSeconds: 3,
      text: 'Sokha',
      subtitle: 'Episode 1 opening',
    });
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      // Titles go above the picture, on their own track.
      expect(plan.commands.map((command) => command.kind)).toEqual(['addTrack', 'applyTemplate']);
      expect(plan.preview).toEqual({ start: 48, length: 72 });
    }
    expect(
      planApplyTemplate(project, {
        templateId: 'editorial_title',
        frame: 0,
        durationSeconds: 2,
        text: '   ',
      }).ok,
    ).toBe(false);
    expect(
      planApplyTemplate(
        { ...project, tracks: project.tracks.map((t) => ({ ...t, locked: true })) },
        {
          templateId: 'callout',
          frame: 0,
          durationSeconds: 2,
          text: 'Note',
          anchor: 'top-right',
        },
      ).ok,
    ).toBe(false);
  });
});
