import { describe, expect, it } from 'vitest';
import type { CaptionCue } from '@kator/contracts';
import { createRationalTime, type EffectiveCue } from '@kator/core';
import { planAddTranscriptCaptions } from './edit-planning.js';
import {
  cueIntersectsPlacements,
  planTranscriptApplication,
  transcriptPlacements,
} from './transcript-plan.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const ms = (value: number) => createRationalTime(String(value), 1000, 1);
const frames = (value: number) => createRationalTime(String(value), 30, 1);

function project(overrides: Partial<WorkspaceProjectView> = {}): WorkspaceProjectView {
  return {
    projectId: 'p',
    projectName: 'P',
    revision: 'rev-0001',
    fpsNumerator: 30,
    fpsDenominator: 1,
    media: [
      {
        id: 'm1',
        name: 'drama.mp4',
        kind: 'video',
        durationSeconds: 60,
        timebaseNumerator: 30,
        timebaseDenominator: 1,
        status: 'ready',
      },
      {
        id: 'm2',
        name: 'voice.wav',
        kind: 'audio',
        durationSeconds: 60,
        timebaseNumerator: 30,
        timebaseDenominator: 1,
        status: 'ready',
      },
    ],
    tracks: [
      { id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false },
      { id: 'a1', label: 'A1', kind: 'audio', locked: false, muted: false },
      { id: 't1', label: 'Subs', kind: 'captions', locked: false, muted: false },
    ],
    clips: [
      {
        id: 'c1',
        mediaId: 'm1',
        trackId: 'v1',
        label: 'Ep 1',
        startTime: frames(0),
        durationTime: frames(300),
        sourceIn: frames(300),
        sourceOut: frames(600),
        locked: false,
        missing: false,
      },
    ],
    ...overrides,
  };
}

const effective = (
  cueId: string,
  startMs: number,
  endMs: number,
  text = 'hello',
  status: EffectiveCue['status'] = 'reviewed',
): EffectiveCue => ({
  cue: { cueId, start: ms(startMs), end: ms(endMs), text, speaker: null },
  status,
  note: null,
  edited: false,
});

const apply = (
  p: WorkspaceProjectView,
  cues: EffectiveCue[],
  chosen: string[] = ['c1'],
  resolutions = {},
) =>
  planTranscriptApplication({
    project: p,
    transcriptId: 'tr-abcdef0123456789',
    assetId: 'm1',
    effective: cues,
    chosenClipIds: new Set(chosen),
    resolutions,
  });

describe('transcriptPlacements', () => {
  it('lists only clips that play the asset on the matching kind of track', () => {
    const p = project({
      clips: [
        ...project().clips,
        {
          id: 'c2',
          mediaId: 'm1',
          trackId: 'a1', // the same video's detached sound is not a place for its subtitles
          label: 'Ep 1 sound',
          startTime: frames(0),
          durationTime: frames(100),
          locked: false,
          missing: false,
        },
        {
          id: 'cap1',
          mediaId: 'm1',
          trackId: 't1',
          label: 'line',
          startTime: frames(0),
          durationTime: frames(30),
          caption: { text: 'x', startMs: 0, endMs: 1000 },
          locked: false,
          missing: false,
        },
      ],
    });
    expect(transcriptPlacements(p, 'm1').map((item) => item.clipId)).toEqual(['c1']);
    expect(transcriptPlacements(p, 'nope')).toEqual([]);
  });

  it('uses the sound track for a sound and source zero when no range was recorded', () => {
    const p = project({
      clips: [
        {
          id: 'v',
          mediaId: 'm2',
          trackId: 'a1',
          label: 'Voice',
          startTime: frames(60),
          durationTime: frames(90),
          locked: false,
          missing: false,
        },
      ],
    });
    const [placement] = transcriptPlacements(p, 'm2');
    expect(placement).toMatchObject({ clipId: 'v', startSeconds: 2 });
    expect(Number(placement!.sourceIn.ticks)).toBe(0);
    // Source zero for the clip's own length: 90 frames.
    expect(placement!.sourceOut).toEqual(expect.objectContaining({ ticks: '90' }));
  });

  it('uses explicit source bounds for speed-adjusted clips and preserves fixture fallback', () => {
    const p = project({
      clips: [
        {
          id: 'fast-explicit',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Fast',
          startTime: frames(0),
          durationTime: frames(150), // 5s on timeline at 2x playing source 10s..20s
          sourceIn: frames(300),
          sourceOut: frames(600),
          speed: 2,
          locked: false,
          missing: false,
        },
        {
          id: 'slow-explicit',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Slow',
          startTime: frames(150),
          durationTime: frames(300), // 10s on timeline at 0.5x playing source 30s..35s
          sourceIn: frames(900),
          sourceOut: frames(1050),
          speed: 0.5,
          locked: false,
          missing: false,
        },
        {
          id: 'fixture-no-source-out',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Fixture',
          startTime: frames(450),
          durationTime: frames(300), // canonical film.html always sets #t=start,end; fallback stays durationTime
          speed: 2,
          locked: false,
          missing: false,
        },
      ],
    });
    const [fast, slow, fixture] = transcriptPlacements(p, 'm1');
    // Fast clip covers source 10s..20s (not 10s..15s).
    expect(cueIntersectsPlacements(ms(19_000), ms(20_000), [fast!])).toBe(true);
    expect(cueIntersectsPlacements(ms(20_000), ms(21_000), [fast!])).toBe(false);
    // Slow clip covers source 30s..35s (not 30s..40s).
    expect(cueIntersectsPlacements(ms(34_900), ms(35_000), [slow!])).toBe(true);
    expect(cueIntersectsPlacements(ms(35_000), ms(35_500), [slow!])).toBe(false);
    // Persistent caption application and fixture fallback remain unchanged.
    expect(fixture!.sourceOut).toEqual(expect.objectContaining({ ticks: '300' }));
    const fastApp = apply(
      p,
      [
        effective('in-fast', 14_000, 16_000, 'inside 2x'),
        effective('after-fast', 20_000, 21_000, 'outside 2x'),
      ],
      ['fast-explicit'],
    );
    expect(fastApp.result.cues?.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
      ['inside 2x', 2000, 3000],
    ]);
    const fixtureApp = apply(
      p,
      [
        effective('in-fixture', 8_000, 9_000, 'in fixture'),
        effective('after-fixture', 11_000, 12_000, 'past durationTime'),
      ],
      ['fixture-no-source-out'],
    );
    expect(fixtureApp.result.cues?.map((cue) => cue.text)).toEqual(['in fixture']);
  });
});

describe('cueIntersectsPlacements', () => {
  it('uses half-open [start, end) boundaries and ignores touching or invalid cues', () => {
    const placements = transcriptPlacements(project(), 'm1'); // source 10s..20s
    expect(cueIntersectsPlacements(ms(9_000), ms(10_000), placements)).toBe(false);
    expect(cueIntersectsPlacements(ms(20_000), ms(21_000), placements)).toBe(false);
    expect(cueIntersectsPlacements(ms(9_999), ms(10_001), placements)).toBe(true);
    expect(cueIntersectsPlacements(ms(19_999), ms(20_001), placements)).toBe(true);
    expect(cueIntersectsPlacements(ms(10_000), ms(10_000), placements)).toBe(false);
    expect(cueIntersectsPlacements(ms(12_000), ms(11_000), placements)).toBe(false);
    expect(cueIntersectsPlacements(ms(12_000), ms(13_000), [])).toBe(false);
  });

  it('matches cues overlapping any placement of a repeated source', () => {
    const p = project({
      clips: [
        ...project().clips, // 10s..20s
        {
          id: 'c2',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Ep 1 later',
          startTime: frames(300),
          durationTime: frames(300),
          sourceIn: frames(50_400), // 28:00
          sourceOut: frames(51_300), // 28:30
          locked: false,
          missing: false,
        },
      ],
    });
    const placements = transcriptPlacements(p, 'm1');
    expect(cueIntersectsPlacements(ms(15_000), ms(16_000), placements)).toBe(true);
    expect(cueIntersectsPlacements(ms(1_683_000), ms(1_685_000), placements)).toBe(true);
    expect(cueIntersectsPlacements(ms(600_000), ms(602_000), placements)).toBe(false);
  });
});

describe('planTranscriptApplication', () => {
  it('maps lines through the clip, not through the whole video', () => {
    // The clip plays source 10 s to 20 s at timeline 0: source 12 s is timeline 2 s.
    const plan = apply(project(), [
      effective('a', 12_000, 13_000, 'inside'),
      effective('b', 2000, 3000, 'before the clip'),
    ]);
    expect(plan.result.cues?.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
      ['inside', 2000, 3000],
    ]);
    expect(plan.skipped).toEqual([{ cueId: 'b', clipId: null, reason: 'outside-clips' }]);
  });

  it('does not count a one-frame touch against an existing caption as an overlap fit', () => {
    const existingProject = project({
      clips: [
        ...project().clips,
        {
          id: 'ex1',
          mediaId: '',
          trackId: 't1',
          label: 'Existing',
          startTime: ms(1000),
          durationTime: ms(1000),
          locked: false,
          missing: false,
          caption: { startMs: 1000, endMs: 2000, text: 'Existing' },
        },
      ],
    });
    const planned = apply(existingProject, [effective('a', 11_967, 13_000, 'Touching')]);
    expect(planned.autoFitted).toBe(0);
    expect(planned.autoSkipped).toBe(0);
    expect(planned.result.cues?.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
      ['Existing', 1000, 2000],
      ['Touching', 2000, 3000],
    ]);
  });

  it('does not count a trim on a cue that is subsequently skipped to fit timing', () => {
    const existingProject = project({
      clips: [
        ...project().clips,
        {
          id: 'ex1',
          mediaId: '',
          trackId: 't1',
          label: 'Existing',
          startTime: ms(1000),
          durationTime: ms(500),
          locked: false,
          missing: false,
          caption: { startMs: 1000, endMs: 1500, text: 'Existing' },
        },
      ],
    });
    // b (1400..1800) is trimmed against ex1 first, then skipped against c (1520..1850).
    const planned = apply(existingProject, [
      effective('b', 11_400, 11_800, 'B'),
      effective('c', 11_520, 11_850, 'C'),
    ]);
    expect(planned.autoFitted).toBe(0);
    expect(planned.autoSkipped).toBe(1);
    expect(planned.result.cues?.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
      ['Existing', 1000, 1500],
      ['C', 1500, 1866],
    ]);
  });

  it('counts two genuine trims on one surviving cue as two overlap adjustments', () => {
    const existingProject = project({
      clips: [
        ...project().clips,
        {
          id: 'ex1',
          mediaId: '',
          trackId: 't1',
          label: 'Existing',
          startTime: ms(1000),
          durationTime: ms(400),
          locked: false,
          missing: false,
          caption: { startMs: 1000, endMs: 1400, text: 'Existing' },
        },
      ],
    });
    // b (1200..2200) is trimmed at start by ex1 (1000..1400) AND at end by c (1900..2500).
    const planned = apply(existingProject, [
      effective('b', 11_200, 12_200, 'B'),
      effective('c', 11_900, 12_500, 'C'),
    ]);
    expect(planned.autoFitted).toBe(2);
    expect(planned.autoSkipped).toBe(0);
    expect(
      planned.result.resolutions.map((item) => [
        item.resolution.kind === 'trim' ? item.resolution.target : null,
        item.overlapMs,
      ]),
    ).toEqual([
      ['b@c1', 200],
      ['b@c1', 300],
    ]);
    expect(planned.result.cues?.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
      ['Existing', 1000, 1400],
      ['B', 1400, 1900],
      ['C', 1900, 2500],
    ]);
  });

  it('leaves out lines skipped in review and counts them', () => {
    const plan = apply(project(), [
      effective('a', 12_000, 13_000, 'keep'),
      effective('b', 14_000, 15_000, 'skip me', 'rejected'),
    ]);
    expect(plan.result.cues?.map((cue) => cue.text)).toEqual(['keep']);
    expect(plan.rejected).toBe(1);
  });

  it('adds unreviewed lines as read and leaves out only lines skipped in review', () => {
    const plan = apply(project(), [
      effective('a', 12_000, 13_000, 'reviewed one'),
      effective('b', 14_000, 15_000, 'not yet', 'unreviewed'),
      effective('c', 16_000, 17_000, 'skipped', 'rejected'),
    ]);
    expect(plan.result.cues?.map((cue) => cue.text)).toEqual(['reviewed one', 'not yet']);
    expect(plan.unreviewed).toBe(1);
    expect(plan.rejected).toBe(1);

    const none = apply(project(), [
      effective('a', 12_000, 13_000, 'x', 'unreviewed'),
      effective('b', 14_000, 15_000, 'y', 'unreviewed'),
    ]);
    expect(none.result.cues?.map((cue) => cue.text)).toEqual(['x', 'y']);
    expect(none.unreviewed).toBe(2);
    // An unreviewed line still takes part in overlap decisions and is fitted automatically.
    const overlapping = apply(project(), [
      effective('a', 12_000, 14_000, 'reviewed one'),
      effective('b', 13_000, 15_000, 'not yet', 'unreviewed'),
    ]);
    expect(overlapping.result.unresolved).toEqual([]);
    expect(overlapping.autoFitted).toBe(1);
    // Lines that only touch, off a frame boundary, are not reported as overlaps.
    const touching = apply(project(), [
      effective('a', 12_000, 13_010, 'reviewed one'),
      effective('b', 13_010, 15_000, 'not yet', 'unreviewed'),
    ]);
    expect(touching.autoFitted).toBe(0);
    expect(touching.result.cues).toHaveLength(2);
    expect(overlapping.result.cues?.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
      ['reviewed one', 2000, 3000],
      ['not yet', 3000, 5000],
    ]);
  });

  it('keeps existing subtitles exactly and does not add a line twice', () => {
    const existing: CaptionCue = { clipId: 'mine', startMs: 20_000, endMs: 21_000, text: 'ខ្មែរ' };
    const p = project({
      clips: [
        ...project().clips,
        {
          id: 'mine',
          mediaId: '',
          trackId: 't1',
          label: 'ខ្មែរ',
          startTime: frames(600),
          durationTime: frames(30),
          caption: { text: existing.text, startMs: existing.startMs, endMs: existing.endMs },
          locked: false,
          missing: false,
        },
      ],
    });
    const first = apply(p, [effective('a', 12_000, 13_000, 'one')]);
    expect(first.result.cues).toHaveLength(2);
    expect(first.result.cues?.find((cue) => cue.clipId === 'mine')).toEqual(existing);

    // The added lines are now in the project: applying again adds nothing.
    const added = first.result.cues!.find((cue) => cue.clipId !== 'mine')!;
    const again = apply(
      project({
        clips: [
          ...p.clips,
          {
            id: added.clipId,
            mediaId: '',
            trackId: 't1',
            label: added.text,
            startTime: frames(60),
            durationTime: frames(30),
            caption: { text: added.text, startMs: added.startMs, endMs: added.endMs },
            locked: false,
            missing: false,
          },
        ],
      }),
      [effective('a', 12_000, 13_000, 'one')],
    );
    expect(again.result.added).toEqual([]);
    expect(again.skipped).toEqual([{ cueId: 'a', clipId: 'c1', reason: 'already-applied' }]);
  });

  it('adds nothing for clips the person did not choose', () => {
    const plan = apply(project(), [effective('a', 12_000, 13_000)], []);
    expect(plan.result.added).toEqual([]);
  });

  it('reports lines the subtitle font cannot draw instead of blocking everything', () => {
    const plan = apply(project(), [
      effective('a', 12_000, 13_000, '你好'),
      effective('b', 14_000, 15_000, 'Hello'),
    ]);
    expect(plan.leftOut.map((item) => [item.cueId, item.problem?.code])).toEqual([
      ['a', 'text-undrawable'],
    ]);
    expect(plan.result.cues?.map((cue) => cue.text)).toEqual(['Hello']);
  });

  it('fits overlaps automatically and honors an explicit resolution when given', () => {
    const cues = [
      effective('a', 12_000, 14_000, 'first'),
      effective('b', 13_000, 15_000, 'second'),
    ];
    const auto = apply(project(), cues);
    expect(auto.result.unresolved).toEqual([]);
    expect(auto.autoFitted).toBe(1);
    expect(auto.autoSkipped).toBe(0);
    expect(auto.result.cues?.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
      ['first', 2000, 3000],
      ['second', 3000, 5000],
    ]);
    const key = auto.result.resolutions[0]!.key;
    const explicit = apply(project(), cues, ['c1'], {
      [key]: { kind: 'skip', target: auto.result.resolutions[0]!.key.split('|')[1]! },
    });
    expect(explicit.result.cues?.map((cue) => cue.text)).toEqual(['first']);
  });

  it('preserves originalText and translatedText on existing cues across auto-fit and non-overlapping additions', () => {
    const existingProject = project({
      clips: [
        ...project().clips,
        {
          id: 'cap-orig',
          mediaId: '',
          trackId: 't1',
          label: 'Caption 1',
          startTime: ms(1000),
          durationTime: ms(1000),
          locked: true,
          missing: false,
          caption: {
            startMs: 1000,
            endMs: 2000,
            text: 'សួស្តី',
            originalText: 'Hello',
          },
        },
        {
          id: 'cap-trans',
          mediaId: '',
          trackId: 't1',
          label: 'Caption 2',
          startTime: ms(3000),
          durationTime: ms(1000),
          locked: false,
          missing: false,
          caption: {
            startMs: 3000,
            endMs: 4000,
            text: 'Line 2',
            translatedText: 'សួស្តី ២',
          },
        },
        {
          id: 'cap-plain',
          mediaId: '',
          trackId: 't1',
          label: 'Caption 3',
          startTime: ms(5000),
          durationTime: ms(1000),
          locked: false,
          missing: false,
          caption: {
            startMs: 5000,
            endMs: 6000,
            text: 'Plain',
          },
        },
      ],
    });
    const planned = apply(existingProject, [
      effective('overlap', 11_500, 12_500, 'After orig'),
      effective('skip-inside', 13_200, 13_800, 'Inside trans'),
      effective('fresh', 17_000, 18_000, 'Fresh line'),
    ]);
    expect(planned.result.unresolved).toEqual([]);
    const cues = planned.result.cues ?? [];
    expect(cues.find((cue) => cue.clipId === 'cap-orig')).toEqual({
      clipId: 'cap-orig',
      startMs: 1000,
      endMs: 2000,
      text: 'សួស្តី',
      originalText: 'Hello',
    });
    expect('translatedText' in cues.find((cue) => cue.clipId === 'cap-orig')!).toBe(false);
    expect(cues.find((cue) => cue.clipId === 'cap-trans')).toEqual({
      clipId: 'cap-trans',
      startMs: 3000,
      endMs: 4000,
      text: 'Line 2',
      translatedText: 'សួស្តី ២',
    });
    expect('originalText' in cues.find((cue) => cue.clipId === 'cap-trans')!).toBe(false);
    expect(cues.find((cue) => cue.clipId === 'cap-plain')).toEqual({
      clipId: 'cap-plain',
      startMs: 5000,
      endMs: 6000,
      text: 'Plain',
    });
    const added = cues.filter((cue) => planned.result.added.includes(cue.clipId));
    expect(added.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
      ['After orig', 2000, 2500],
      ['Fresh line', 7000, 8000],
    ]);
    for (const item of added) {
      expect('originalText' in item).toBe(false);
      expect('translatedText' in item).toBe(false);
    }

    const editPlan = planAddTranscriptCaptions(existingProject, cues, planned.result.added.length);
    expect(editPlan.ok && editPlan.commands[0]).toMatchObject({
      kind: 'setCaptions',
      trackId: 't1',
      cues,
    });
  });
});

describe('planAddTranscriptCaptions', () => {
  const cues: CaptionCue[] = [{ clipId: 'x', startMs: 0, endMs: 1000, text: 'hi' }];

  it('is one setCaptions edit on the existing track, keeping its style', () => {
    const plan = planAddTranscriptCaptions(project(), cues, 1);
    expect(plan).toMatchObject({ ok: true, summary: 'Add 1 subtitles from a transcript' });
    if (!plan.ok) return;
    expect(plan.commands).toHaveLength(1);
    expect(plan.commands[0]).toMatchObject({ kind: 'setCaptions', trackId: 't1', cues });
  });

  it('creates the subtitle track the first time', () => {
    const p = project({ tracks: project().tracks.filter((track) => track.kind !== 'captions') });
    const plan = planAddTranscriptCaptions(p, cues, 1);
    expect(plan.ok && plan.commands[0]).toMatchObject({
      kind: 'setCaptions',
      trackId: 't-captions',
    });
  });

  it('refuses a locked track and an empty change', () => {
    const locked = project({
      tracks: project().tracks.map((track) =>
        track.kind === 'captions' ? { ...track, locked: true } : track,
      ),
    });
    expect(planAddTranscriptCaptions(locked, cues, 1)).toEqual({
      ok: false,
      reason: 'Unlock the subtitle track first.',
    });
    expect(planAddTranscriptCaptions(project(), cues, 0)).toEqual({
      ok: false,
      reason: 'No change.',
    });
  });
});
