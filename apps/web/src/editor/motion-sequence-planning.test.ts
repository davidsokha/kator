import { describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import {
  MANNEQUIN_PACK_ID,
  createRationalTime,
  parseFilmComposition,
  serializeClipMotionSequence,
  validateMotionSequence,
  type NormalizedMotionSequence,
} from '@kator/core';
import {
  nextMotionSequenceId,
  planPreparedMotionEdit,
  type PreparedMotionSequence,
} from './motion-sequence-planning.js';
import {
  projectSnapshotToWorkspaceView,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const t = (frames: number) => createRationalTime(String(frames), 30, 1);
const sequence = validateMotionSequence({
  packId: MANNEQUIN_PACK_ID,
  moves: [
    { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
    { moveId: 'cross', speed: 0.5, pauseAfterMs: 100 },
  ],
});

function clip(id: string, motion?: { sequenceId: string; sequence: NormalizedMotionSequence }) {
  return {
    id,
    mediaId: 'asset-a',
    trackId: 'v1',
    label: 'Motion',
    startTime: t(0),
    durationTime: t(30),
    locked: false,
    missing: false,
    ...(motion ? { motion } : {}),
  } satisfies TimelineClipView;
}

function project(clips: readonly TimelineClipView[]): WorkspaceProjectView {
  return {
    projectId: 'proj',
    projectName: 'Motion planning',
    revision: 'rev-0001',
    fpsNumerator: 30,
    fpsDenominator: 1,
    media: [],
    tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
    clips,
  };
}

describe('motion sequence planning', () => {
  it('parses the canonical motion attribute into the clip view', () => {
    const raw = serializeClipMotionSequence({ sequenceId: 'reel-1', sequence }).replaceAll(
      '"',
      '&quot;',
    );
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="v1"><video id="motion-picture" src="assets/originals/motion-a.mp4#t=0,2" at="0" data-kator-motion="${raw}"></video></section></body></html>`;
    const metadata: ProjectMetadata = {
      schemaVersion: 1,
      projectId: 'proj',
      name: 'Parsed motion',
      defaultTimebase: TB,
      activeRevision: 'rev-0001',
      locks: [],
      assets: [
        {
          assetId: 'motion-a',
          aliasPath: 'assets/originals/motion-a.mp4',
          locator: '/readonly/motion-a.mp4',
          sha256: 'a'.repeat(64),
          duration: t(60),
          codec: 'h264',
          width: 1920,
          height: 1080,
          readOnly: true,
          displayName: 'Mannequin motion',
        },
      ],
    };
    const view = projectSnapshotToWorkspaceView({
      metadata,
      document: parseFilmComposition(html, TB),
    });
    expect(view.clips[0]?.label).toBe('Mannequin motion');
    expect(view.clips[0]?.motion).toEqual({ sequenceId: 'reel-1', sequence });
  });

  it('chooses the first unused motion-N ID and stops at the sequence limit', () => {
    expect(nextMotionSequenceId(project([]))).toBe('motion-1');
    expect(
      nextMotionSequenceId(project([clip('picture', { sequenceId: 'motion-1', sequence })])),
    ).toBe('motion-2');
    const full = project(
      Array.from({ length: 16 }, (_, index) =>
        clip(`picture-${String(index + 1)}`, {
          sequenceId: `motion-${String(index + 1)}`,
          sequence,
        }),
      ),
    );
    expect(nextMotionSequenceId(full)).toBeNull();
  });

  it('turns prepared commands into a planned edit without inventing headless data', () => {
    const prepared: PreparedMotionSequence = {
      sequenceId: 'motion-1',
      mediaId: 'motion-' + 'a'.repeat(64),
      frameCount: 45,
      durationSeconds: 1.5,
      width: 1920,
      height: 1080,
      clipIds: {
        picture: 'motion-motion-1-aaaaaaaaaaaa-picture',
        hudBase: 'motion-motion-1-aaaaaaaaaaaa-hud-base',
        hudActive: ['motion-motion-1-aaaaaaaaaaaa-hud-active-1'],
        sfx: [],
      },
      commands: [
        {
          kind: 'insertClip',
          clipId: 'motion-motion-1-aaaaaaaaaaaa-picture',
          mediaId: 'motion-' + 'a'.repeat(64),
          trackId: 'v1',
          at: t(15),
          sourceIn: t(0),
          sourceOut: t(45),
          motion: { sequenceId: 'motion-1', sequence },
        },
      ],
      media: {
        result: null,
        importedIds: [],
        existingIds: ['motion-' + 'a'.repeat(64)],
        relinkedIds: [],
      },
    };
    const view = project([]);
    expect(
      planPreparedMotionEdit(
        prepared,
        { sequenceId: 'motion-1', moves: sequence.moves, atSeconds: 0.5 },
        view,
      ),
    ).toMatchObject({
      ok: true,
      commands: prepared.commands,
      preview: { start: 15, length: 45 },
    });
    expect(
      planPreparedMotionEdit(
        prepared,
        { sequenceId: 'motion-1', moves: sequence.moves, atSeconds: 0.5, trackId: 'v1' },
        view,
      ),
    ).toMatchObject({
      ok: true,
      preview: { start: 15, length: 45, trackId: 'v1' },
    });
  });
});
