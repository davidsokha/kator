import { describe, expect, it } from 'vitest';
import type { CaptionCue, ProjectMetadata } from '@kator/contracts';
import {
  DEFAULT_CAPTION_STYLE,
  MAX_APPLIED_CAPTIONS,
  captionTrackCues,
  findCaptionTrack,
  frameOfMs,
  frameStartMs,
  parseFilmComposition,
  planTranscriptCandidates,
  resolveTranscriptApply,
  transcriptCaptionId,
  transcriptEligibility,
  validateAndCompileEditBatch,
  type ApplyCue,
  type ApplyPlacement,
  type ApplyTimebase,
  type OverlapResolution,
} from './index.js';
import { createRationalTime } from './timing.js';

const FPS30: ApplyTimebase = { rateNumerator: 30, rateDenominator: 1 };
const NTSC: ApplyTimebase = { rateNumerator: 30000, rateDenominator: 1001 };

/** Seconds as a millisecond rational, the way SRT times arrive. */
const ms = (value: number) => createRationalTime(String(value), 1000, 1);

function cue(cueId: string, startMs: number, endMs: number, text = 'hello'): ApplyCue {
  return { cueId, start: ms(startMs), end: ms(endMs), text, speaker: null };
}

function clip(clipId: string, inMs: number, outMs: number, atMs: number): ApplyPlacement {
  return { clipId, sourceIn: ms(inMs), sourceOut: ms(outMs), at: ms(atMs) };
}

const WHOLE: ApplyPlacement[] = [clip('c1', 0, 600_000, 0)];

function plan(
  cues: ApplyCue[],
  placements: ApplyPlacement[] = WHOLE,
  timebase = FPS30,
  existingCaptionIds?: ReadonlySet<string>,
) {
  return planTranscriptCandidates({
    transcriptId: 'tr-abcdef0123456789',
    cues,
    placements,
    timebase,
    ...(existingCaptionIds ? { existingCaptionIds } : {}),
  });
}

describe('frame boundaries', () => {
  // The caption renderer shows a caption from `ceil(ms * fps / 1000)` (see caption-render.ts).
  const rendererFrame = (value: number, fps: number) => Math.ceil((value / 1000) * fps - 1e-6) + 0;

  it.each([
    ['24', { rateNumerator: 24, rateDenominator: 1 }],
    ['25', { rateNumerator: 25, rateDenominator: 1 }],
    ['30', FPS30],
    ['29.97', NTSC],
    ['23.976', { rateNumerator: 24000, rateDenominator: 1001 }],
    ['60', { rateNumerator: 60, rateDenominator: 1 }],
    ['59.94', { rateNumerator: 60000, rateDenominator: 1001 }],
  ])('puts every frame boundary on its own frame at %s fps', (_name, timebase) => {
    const fps = timebase.rateNumerator / timebase.rateDenominator;
    for (let frame = 0; frame < 20_000; frame += 1) {
      const value = frameStartMs(frame, timebase);
      expect(frameOfMs(value, timebase)).toBe(frame);
      expect(rendererFrame(value, fps)).toBe(frame);
    }
  });

  it('keeps a caption on exactly the frames it was planned for', () => {
    // 1.000 s to 2.500 s at 29.97 fps: frames 29..75 (end rounds up).
    const [candidate] = plan([cue('a', 1000, 2500)], WHOLE, NTSC).candidates;
    expect(candidate).toMatchObject({ startFrame: 29, endFrame: 75 });
    const fps = 30000 / 1001;
    expect(rendererFrame(candidate!.startMs, fps)).toBe(29);
    expect(rendererFrame(candidate!.endMs, fps)).toBe(75);
  });
});

describe('planTranscriptCandidates', () => {
  it('maps source time through the clip that places it', () => {
    // Source 10 s to 20 s placed at 5 s: source 12 s to 13 s is composition 7 s to 8 s.
    const result = plan([cue('a', 12_000, 13_000)], [clip('c1', 10_000, 20_000, 5_000)]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      cueId: 'a',
      clipId: 'c1',
      candidateId: 'a@c1',
      startMs: 7000,
      endMs: 8000,
      notes: [],
      problem: null,
    });
  });

  it('rounds the start down and the end up so the spoken span is covered', () => {
    // 1.010 s to 1.140 s at 30 fps: frame 30 (1.000) to frame 35 (1.1667).
    const [candidate] = plan([cue('a', 1010, 1140)]).candidates;
    expect(candidate).toMatchObject({ startFrame: 30, endFrame: 35, startMs: 1000, endMs: 1166 });
  });

  it('extends a cue shorter than the caption minimum and says so', () => {
    const [candidate] = plan([cue('a', 1000, 1010)]).candidates;
    expect(candidate!.endMs - candidate!.startMs).toBeGreaterThanOrEqual(100);
    expect(candidate!.notes).toEqual(['extended-to-minimum']);
  });

  it('clips a cue that crosses a clip boundary and notes both sides', () => {
    const [candidate] = plan([cue('a', 4000, 11_000)], [clip('c1', 5000, 10_000, 0)]).candidates;
    expect(candidate).toMatchObject({ startMs: 0, endMs: 5000 });
    expect(candidate!.notes).toEqual(['clipped-start', 'clipped-end']);
  });

  it('gives one candidate per clip when an asset is used more than once', () => {
    const result = plan(
      [cue('a', 1000, 2000)],
      [clip('c1', 0, 10_000, 0), clip('c2', 0, 10_000, 60_000)],
    );
    expect(result.candidates.map((c) => [c.candidateId, c.startMs])).toEqual([
      ['a@c1', 1000],
      ['a@c2', 61_000],
    ]);
    expect(new Set(result.candidates.map((c) => c.captionId)).size).toBe(2);
  });

  it('reports cues outside every clip instead of dropping them silently', () => {
    const result = plan(
      [cue('a', 50_000, 51_000), cue('b', 1000, 2000)],
      [clip('c1', 0, 10_000, 0)],
    );
    expect(result.skipped).toEqual([{ cueId: 'a', clipId: null, reason: 'outside-clips' }]);
    expect(result.candidates.map((c) => c.cueId)).toEqual(['b']);
  });

  it('treats an end exactly at the clip start as outside (half-open)', () => {
    const result = plan([cue('a', 4000, 5000)], [clip('c1', 5000, 10_000, 0)]);
    expect(result.candidates).toEqual([]);
  });

  it('recognizes captions it already applied, so applying twice adds nothing', () => {
    const first = plan([cue('a', 1000, 2000)]);
    const again = plan(
      [cue('a', 1000, 2000)],
      WHOLE,
      FPS30,
      new Set([first.candidates[0]!.captionId]),
    );
    expect(again.candidates).toEqual([]);
    expect(again.skipped).toEqual([{ cueId: 'a', clipId: 'c1', reason: 'already-applied' }]);
  });

  it('keeps ids stable and distinct across transcripts, cues and clips', () => {
    const a = transcriptCaptionId('tr-aaaaaaaaaaaaaaaa', 'cue-0001', 'clip-1');
    expect(transcriptCaptionId('tr-aaaaaaaaaaaaaaaa', 'cue-0001', 'clip-1')).toBe(a);
    expect(transcriptCaptionId('tr-bbbbbbbbbbbbbbbb', 'cue-0001', 'clip-1')).not.toBe(a);
    expect(transcriptCaptionId('tr-aaaaaaaaaaaaaaaa', 'cue-0002', 'clip-1')).not.toBe(a);
    expect(transcriptCaptionId('tr-aaaaaaaaaaaaaaaa', 'cue-0001', 'clip-2')).not.toBe(a);
    expect(a).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
  });

  it('handles exact rational clip and cue times without float drift', () => {
    // Clip source starts at frame 30 of 29.97 fps (exactly 1.001 s) and is placed at frame 0.
    const placement: ApplyPlacement = {
      clipId: 'c1',
      sourceIn: createRationalTime('30', 30000, 1001),
      sourceOut: createRationalTime('300', 30000, 1001),
      at: createRationalTime('0', 30000, 1001),
    };
    // 1.001 s to 2.002 s is exactly frames 30 to 60 of the source: composition frames 0 to 30.
    // A float calculation puts the end at 30.000000000000004 and rounds it up to frame 31.
    const [candidate] = plan([cue('a', 1001, 2002)], [placement], NTSC).candidates;
    expect(candidate).toMatchObject({ startFrame: 0, endFrame: 30, notes: [] });
  });

  it('flags text the pinned fonts cannot draw, without changing it', () => {
    const chinese = plan([cue('a', 1000, 2000, '你好')]).candidates[0]!;
    expect(chinese.problem).toEqual({ code: 'text-undrawable', detail: '你' });
    expect(chinese.text).toBe('你好');
    expect(plan([cue('b', 1000, 2000, '  ')]).candidates[0]!.problem?.code).toBe('text-empty');
    expect(plan([cue('c', 1000, 2000, 'x'.repeat(241))]).candidates[0]!.problem?.code).toBe(
      'text-invalid',
    );
    const speaker = planTranscriptCandidates({
      transcriptId: 'tr-1',
      cues: [{ ...cue('d', 1000, 2000), speaker: 's'.repeat(41) }],
      placements: WHOLE,
      timebase: FPS30,
    });
    expect(speaker.candidates[0]!.problem?.code).toBe('speaker-too-long');
  });

  it('keeps overlapping cues as separate candidates in start order', () => {
    const result = plan([cue('b', 1500, 2500), cue('a', 1000, 2000)]);
    expect(result.candidates.map((c) => c.cueId)).toEqual(['a', 'b']);
  });
});

describe('resolveTranscriptApply', () => {
  const include = (ids: string[]) => new Set(ids);
  const everything = (candidates: readonly { candidateId: string }[]) =>
    new Set(candidates.map((c) => c.candidateId));

  it('applies cleanly when nothing overlaps, keeping existing captions untouched', () => {
    const { candidates } = plan([cue('a', 1000, 2000, 'one'), cue('b', 3000, 4000, 'two')]);
    const existing: CaptionCue[] = [
      { clipId: 'mine', startMs: 10_000, endMs: 11_000, text: 'khmer' },
    ];
    const result = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing,
      resolutions: {},
    });
    expect(result.unresolved).toEqual([]);
    expect(result.cues?.map((c) => c.clipId)).toEqual([
      candidates[0]!.captionId,
      candidates[1]!.captionId,
      'mine',
    ]);
    expect(result.cues?.find((c) => c.clipId === 'mine')).toEqual(existing[0]);
    expect(result.cues?.[0]).toMatchObject({ startMs: 1000, endMs: 2000, text: 'one' });
    expect(result.added).toHaveLength(2);
  });

  it('blocks on an overlap and shortens nothing until a person chooses', () => {
    const { candidates } = plan([cue('a', 1000, 2000), cue('b', 1500, 2500)]);
    const result = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: [],
      resolutions: {},
    });
    expect(result.cues).toBeNull();
    expect(result.unresolved).toHaveLength(1);
    const [overlap] = result.unresolved;
    expect(overlap!.key).toBe('a@c1|b@c1');
    expect(overlap!.options).toEqual([
      { kind: 'trim', target: 'a@c1' },
      { kind: 'skip', target: 'a@c1' },
      { kind: 'trim', target: 'b@c1' },
      { kind: 'skip', target: 'b@c1' },
      { kind: 'join' },
    ]);
    // The candidates themselves are unchanged.
    expect(candidates.map((c) => [c.startMs, c.endMs])).toEqual([
      [1000, 2000],
      [1500, 2500],
    ]);
  });

  it('automatically fits new overlaps by trimming the earlier line, or the later when needed', () => {
    const { candidates } = plan([cue('a', 1000, 2000, 'first'), cue('b', 1500, 2500, 'second')]);
    const result = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: [],
      resolutions: {},
      autoFitNewOverlaps: true,
    });
    expect(result.unresolved).toEqual([]);
    expect(result.cues?.map((c) => [c.text, c.startMs, c.endMs])).toEqual([
      ['first', 1000, 1500],
      ['second', 1500, 2500],
    ]);
    expect(result.resolutions).toEqual([
      {
        key: 'a@c1|b@c1',
        resolution: { kind: 'trim', target: 'a@c1' },
        automatic: true,
        overlapMs: 500,
      },
    ]);

    const shortTrim = plan([cue('a', 1000, 2000, 'first'), cue('b', 1033, 3000, 'second')]);
    const fallback = resolveTranscriptApply({
      candidates: shortTrim.candidates,
      include: everything(shortTrim.candidates),
      existing: [],
      resolutions: {},
      autoFitNewOverlaps: true,
    });
    expect(fallback.unresolved).toEqual([]);
    expect(fallback.cues?.map((c) => [c.text, c.startMs, c.endMs])).toEqual([
      ['first', 1000, 2000],
      ['second', 2000, 3000],
    ]);
    expect(fallback.resolutions[0]?.resolution).toEqual({ kind: 'trim', target: 'b@c1' });
    expect(fallback.resolutions[0]?.overlapMs).toBe(1000);

    const nested = plan([cue('a', 1000, 3000, 'outer'), cue('b', 1200, 1500, 'inner')]);
    const nestedResult = resolveTranscriptApply({
      candidates: nested.candidates,
      include: everything(nested.candidates),
      existing: [],
      resolutions: {},
      autoFitNewOverlaps: true,
    });
    expect(nestedResult.resolutions[0]).toMatchObject({
      resolution: { kind: 'trim', target: 'a@c1' },
      automatic: true,
      overlapMs: 300,
    });
  });

  it('keeps existing captions untouched and skips a new line that cannot be fitted', () => {
    const { candidates } = plan([cue('a', 1000, 2000, 'new')]);
    const existing: CaptionCue[] = [
      { clipId: 'mine', startMs: 1000, endMs: 2000, text: 'existing' },
    ];
    const result = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing,
      resolutions: {},
      autoFitNewOverlaps: true,
    });
    expect(result.unresolved).toEqual([]);
    expect(result.cues?.map((c) => [c.clipId, c.text, c.startMs, c.endMs])).toEqual([
      ['mine', 'existing', 1000, 2000],
    ]);
    expect(result.resolutions).toEqual([
      { key: 'mine|a@c1', resolution: { kind: 'skip', target: 'a@c1' }, automatic: true },
    ]);
  });

  it('preserves originalText and translatedText on retained existing cues without leaking them', () => {
    const existing: CaptionCue[] = [
      {
        clipId: 'orig-only',
        startMs: 1000,
        endMs: 2000,
        text: 'សួស្តី',
        originalText: 'Hello',
      },
      {
        clipId: 'trans-only',
        startMs: 3000,
        endMs: 4000,
        text: 'Hello 2',
        translatedText: 'សួស្តី ២',
      },
      { clipId: 'plain', startMs: 5000, endMs: 6000, text: 'Plain' },
    ];
    // Includes a cue overlapping 'orig-only' (trimmed), one nested in 'trans-only' (skipped), and a non-overlapping cue.
    const { candidates } = plan([
      cue('trim-me', 1500, 2500, 'After orig'),
      cue('skip-me', 3200, 3800, 'Inside trans'),
      cue('new-free', 7000, 8000, 'Fresh line'),
    ]);
    const result = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing,
      resolutions: {},
      autoFitNewOverlaps: true,
    });
    expect(result.unresolved).toEqual([]);
    expect(result.cues?.find((c) => c.clipId === 'orig-only')).toEqual(existing[0]);
    expect('translatedText' in result.cues!.find((c) => c.clipId === 'orig-only')!).toBe(false);
    expect(result.cues?.find((c) => c.clipId === 'trans-only')).toEqual(existing[1]);
    expect('originalText' in result.cues!.find((c) => c.clipId === 'trans-only')!).toBe(false);
    const plain = result.cues?.find((c) => c.clipId === 'plain');
    expect(plain).toEqual(existing[2]);
    expect('originalText' in plain!).toBe(false);
    expect('translatedText' in plain!).toBe(false);

    const added = result.cues?.filter((c) => result.added.includes(c.clipId)) ?? [];
    expect(added).toHaveLength(2);
    for (const item of added) {
      expect('originalText' in item).toBe(false);
      expect('translatedText' in item).toBe(false);
    }
    expect(added.map((c) => [c.text, c.startMs, c.endMs])).toEqual([
      ['After orig', 2000, 2500],
      ['Fresh line', 7000, 8000],
    ]);
  });

  it('commits non-overlapping additions through the validated command path with locked translated captions unchanged', () => {
    const baseHtml = `<!doctype html>
<html><head><meta name="viewport" content="width=1080, height=1920"></head>
<body><section id="v1"></section></body></html>`;
    const baseMeta: ProjectMetadata = {
      schemaVersion: 1,
      projectId: 'p-lock',
      name: 'Lock Check',
      defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
      activeRevision: 'rev-0001',
      locks: [],
      assets: [],
    };
    const existing: CaptionCue[] = [
      {
        clipId: 'locked-orig',
        startMs: 1000,
        endMs: 2000,
        text: 'សួស្តី',
        originalText: 'Hello',
      },
      {
        clipId: 'locked-trans',
        startMs: 3000,
        endMs: 4000,
        text: 'Line 2',
        translatedText: 'សួស្តី ២',
      },
    ];
    const seeded = validateAndCompileEditBatch({
      html: baseHtml,
      metadata: baseMeta,
      currentRevision: 'rev-0001',
      request: {
        projectId: 'p-lock',
        baseRevision: 'rev-0001',
        requestId: 'seed',
        actor: 'human',
        commands: [
          {
            kind: 'setCaptions',
            trackId: 't-captions',
            cues: existing,
            style: DEFAULT_CAPTION_STYLE,
          },
        ],
      },
    });
    const lockedMeta: ProjectMetadata = {
      ...baseMeta,
      activeRevision: 'rev-0002',
      locks: [
        { clipId: 'locked-orig', property: 'caption' },
        { clipId: 'locked-trans', property: 'caption' },
      ],
    };

    const { candidates } = plan([cue('new-cue', 6000, 7000, 'Added cue')]);
    const planned = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: captionTrackCues(
        findCaptionTrack(parseFilmComposition(seeded.nextHtml, baseMeta.defaultTimebase))!,
      ),
      resolutions: {},
      autoFitNewOverlaps: true,
    });
    expect(planned.cues).not.toBeNull();

    const committed = validateAndCompileEditBatch({
      html: seeded.nextHtml,
      metadata: lockedMeta,
      currentRevision: 'rev-0002',
      request: {
        projectId: 'p-lock',
        baseRevision: 'rev-0002',
        requestId: 'apply-transcript',
        actor: 'human',
        commands: [
          {
            kind: 'setCaptions',
            trackId: 't-captions',
            cues: planned.cues!,
            style: DEFAULT_CAPTION_STYLE,
          },
        ],
      },
    });
    const finalCues = captionTrackCues(
      findCaptionTrack(parseFilmComposition(committed.nextHtml, baseMeta.defaultTimebase))!,
    );
    expect(finalCues.slice(0, 2)).toEqual(existing);
    expect(finalCues[2]).toMatchObject({ text: 'Added cue', startMs: 6000, endMs: 7000 });
    expect('originalText' in finalCues[2]!).toBe(false);
    expect('translatedText' in finalCues[2]!).toBe(false);

    // Genuine modifications to locked caption metadata, text, or membership must still fail atomically.
    const tamperCases: CaptionCue[][] = [
      planned.cues!.map((c) =>
        c.clipId === 'locked-orig' ? { ...c, originalText: 'Changed' } : c,
      ),
      planned.cues!.map((c) => (c.clipId === 'locked-orig' ? { ...c, text: 'Changed text' } : c)),
      planned.cues!.map((c) => {
        if (c.clipId !== 'locked-trans') return c;
        const { translatedText: _removed, ...rest } = c;
        return rest;
      }),
      planned.cues!.filter((c) => c.clipId !== 'locked-orig'),
    ];
    for (const tampered of tamperCases) {
      expect(() =>
        validateAndCompileEditBatch({
          html: seeded.nextHtml,
          metadata: lockedMeta,
          currentRevision: 'rev-0002',
          request: {
            projectId: 'p-lock',
            baseRevision: 'rev-0002',
            requestId: 'tamper',
            actor: 'human',
            commands: [
              {
                kind: 'setCaptions',
                trackId: 't-captions',
                cues: tampered,
                style: DEFAULT_CAPTION_STYLE,
              },
            ],
          },
        }),
      ).toThrow(/locked/i);
    }
  });

  const resolveWith = (resolution: OverlapResolution) => {
    const { candidates } = plan([cue('a', 1000, 2000, 'first'), cue('b', 1500, 2500, 'second')]);
    return resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: [],
      resolutions: { 'a@c1|b@c1': resolution },
    });
  };

  it('trims the earlier caption to where the later one starts, and records it', () => {
    const result = resolveWith({ kind: 'trim', target: 'a@c1' });
    expect(result.cues?.map((c) => [c.text, c.startMs, c.endMs])).toEqual([
      ['first', 1000, 1500],
      ['second', 1500, 2500],
    ]);
    expect(result.resolutions).toEqual([
      { key: 'a@c1|b@c1', resolution: { kind: 'trim', target: 'a@c1' }, overlapMs: 500 },
    ]);
  });

  it('trims the later caption to start where the earlier one ends', () => {
    const result = resolveWith({ kind: 'trim', target: 'b@c1' });
    expect(result.cues?.map((c) => [c.text, c.startMs, c.endMs])).toEqual([
      ['first', 1000, 2000],
      ['second', 2000, 2500],
    ]);
  });

  it('skips a caption on request and keeps the other whole', () => {
    const result = resolveWith({ kind: 'skip', target: 'a@c1' });
    expect(result.cues?.map((c) => [c.text, c.startMs, c.endMs])).toEqual([['second', 1500, 2500]]);
    expect(result.added).toHaveLength(1);
  });

  it('joins two captions into one two-line caption over both spans', () => {
    const result = resolveWith({ kind: 'join' });
    expect(result.cues).toHaveLength(1);
    expect(result.cues?.[0]).toMatchObject({ text: 'first\nsecond', startMs: 1000, endMs: 2500 });
  });

  it('refuses a resolution that was not offered or that cannot be applied', () => {
    expect(resolveWith({ kind: 'trim', target: 'zzz' }).rejected).toEqual([
      { key: 'a@c1|b@c1', reason: 'not-offered' },
    ]);
    expect(resolveWith({ kind: 'trim', target: 'zzz' }).cues).toBeNull();

    // A trim that would leave under the minimum is refused, not applied quietly.
    const { candidates } = plan([cue('a', 1000, 2000), cue('b', 1033, 3000)]);
    const result = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: [],
      resolutions: { 'a@c1|b@c1': { kind: 'trim', target: 'a@c1' } },
    });
    expect(result.rejected).toEqual([{ key: 'a@c1|b@c1', reason: 'trim-too-short' }]);
    expect(result.cues).toBeNull();
  });

  it('refuses to join when the joined text would not fit a caption', () => {
    const long = 'x'.repeat(200);
    const { candidates } = plan([cue('a', 1000, 2000, long), cue('b', 1500, 2500, long)]);
    const result = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: [],
      resolutions: { 'a@c1|b@c1': { kind: 'join' } },
    });
    expect(result.rejected).toEqual([{ key: 'a@c1|b@c1', reason: 'joined-text-too-long' }]);
    expect(result.cues).toBeNull();
  });

  it('never offers to change an existing caption, only the new one', () => {
    const { candidates } = plan([cue('a', 1000, 2000)]);
    const existing: CaptionCue[] = [{ clipId: 'mine', startMs: 1500, endMs: 2500, text: 'khmer' }];
    const blocked = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing,
      resolutions: {},
    });
    expect(blocked.unresolved[0]!.options).toEqual([
      { kind: 'trim', target: 'a@c1' },
      { kind: 'skip', target: 'a@c1' },
    ]);
    // Trying to target the existing caption is refused.
    const attempt = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing,
      resolutions: { 'a@c1|mine': { kind: 'trim', target: 'mine' } },
    });
    expect(attempt.cues).toBeNull();
    expect(attempt.rejected[0]!.reason).toBe('not-offered');
    // Trimming the new one leaves the existing one exactly as it was.
    const done = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing,
      resolutions: { 'a@c1|mine': { kind: 'trim', target: 'a@c1' } },
    });
    expect(done.cues?.find((c) => c.clipId === 'mine')).toEqual(existing[0]);
    expect(done.cues?.find((c) => c.clipId !== 'mine')).toMatchObject({
      startMs: 1000,
      endMs: 1500,
    });
  });

  it('does not report overlaps between captions that were already there', () => {
    const { candidates } = plan([cue('a', 20_000, 21_000)]);
    const existing: CaptionCue[] = [
      { clipId: 'm1', startMs: 1000, endMs: 3000, text: 'x' },
      { clipId: 'm2', startMs: 2000, endMs: 4000, text: 'y' },
    ];
    const result = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing,
      resolutions: {},
    });
    expect(result.unresolved).toEqual([]);
    expect(result.cues).toHaveLength(3);
  });

  it('works through a chain of overlaps one resolution at a time', () => {
    const { candidates } = plan([cue('a', 1000, 2000), cue('b', 1500, 2500), cue('c', 2200, 3200)]);
    const first = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: [],
      resolutions: { 'a@c1|b@c1': { kind: 'trim', target: 'a@c1' } },
    });
    // a is trimmed; b and c still overlap and still need a choice.
    expect(first.cues).toBeNull();
    expect(first.unresolved.map((o) => o.key)).toEqual(['b@c1|c@c1']);
    const second = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: [],
      resolutions: {
        'a@c1|b@c1': { kind: 'trim', target: 'a@c1' },
        'b@c1|c@c1': { kind: 'trim', target: 'b@c1' },
      },
    });
    expect(second.cues?.map((c) => [c.startMs, c.endMs])).toEqual([
      [1000, 1500],
      [1500, 2200],
      [2200, 3200],
    ]);
    expect(second.resolutions).toHaveLength(2);
  });

  it('leaves out candidates the person did not include, even ones with problems', () => {
    const { candidates } = plan([
      cue('a', 1000, 2000, '你好'),
      cue('b', 3000, 4000, 'fine'),
      cue('c', 3500, 4500, 'overlaps b'),
    ]);
    const all = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: [],
      resolutions: {},
    });
    expect(all.cues).toBeNull();
    expect(all.problems.map((c) => c.cueId)).toEqual(['a']);
    expect(all.unresolved).toHaveLength(1);
    const chosen = resolveTranscriptApply({
      candidates,
      include: include(['b@c1']),
      existing: [],
      resolutions: {},
    });
    expect(chosen.cues?.map((c) => c.text)).toEqual(['fine']);
  });

  it('refuses to exceed the caption limit rather than truncating', () => {
    const cues = Array.from({ length: MAX_APPLIED_CAPTIONS + 1 }, (_, i) =>
      cue(`c${String(i)}`, i * 1000, i * 1000 + 500),
    );
    const { candidates } = plan(cues, [clip('c1', 0, 2_000_000, 0)]);
    const result = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: [],
      resolutions: {},
    });
    expect(result.tooMany).toBe(true);
    expect(result.cues).toBeNull();
  });

  it('produces captions the existing caption validator accepts', async () => {
    const { validateCaptionCues } = await import('./captions.js');
    const { candidates } = plan([cue('a', 1000, 2000, 'ជំរាបសួរ'), cue('b', 1500, 2500, 'Hello')]);
    const result = resolveTranscriptApply({
      candidates,
      include: everything(candidates),
      existing: [],
      resolutions: { 'a@c1|b@c1': { kind: 'trim', target: 'a@c1' } },
    });
    expect(() => validateCaptionCues(result.cues)).not.toThrow();
  });
});

describe('effectiveTranscriptCues', () => {
  const transcript = {
    cues: [
      { cueId: 'a', ordinal: 1, start: ms(0), end: ms(1000), text: '你好', speaker: 'Li' },
      { cueId: 'b', ordinal: 2, start: ms(1000), end: ms(2000), text: 'two', speaker: null },
    ],
  };

  it('lays the review over the acquired cues without changing them', async () => {
    const { effectiveTranscriptCues } = await import('./index.js');
    const before = JSON.stringify(transcript);
    const effective = effectiveTranscriptCues(transcript, {
      cues: { a: { text: 'សួស្តី', speaker: null, status: 'reviewed', note: 'ok' } },
    });
    expect(effective[0]).toMatchObject({
      cue: { cueId: 'a', text: 'សួស្តី', speaker: null },
      status: 'reviewed',
      note: 'ok',
      edited: true,
    });
    expect(effective[1]).toMatchObject({
      cue: { cueId: 'b', text: 'two', speaker: null },
      status: 'unreviewed',
      note: null,
      edited: false,
    });
    expect(JSON.stringify(transcript)).toBe(before);
  });

  it('is the acquired transcript when there is no review, and keeps a status-only review unedited', async () => {
    const { effectiveTranscriptCues } = await import('./index.js');
    expect(effectiveTranscriptCues(transcript, null).every((item) => !item.edited)).toBe(true);
    const marked = effectiveTranscriptCues(transcript, { cues: { a: { status: 'rejected' } } });
    expect(marked[0]).toMatchObject({ status: 'rejected', edited: false });
    expect(marked[0]!.cue.text).toBe('你好');
    expect(marked[0]!.cue.speaker).toBe('Li');
  });
});

describe('transcriptEligibility', () => {
  const line = (cueId: string, status: 'unreviewed' | 'reviewed' | 'rejected') => ({
    cue: { cueId, start: ms(0), end: ms(1000), text: cueId, speaker: null },
    status,
    note: null,
    edited: false,
  });

  it('adds every line except those skipped in review and counts the rest', () => {
    const out = transcriptEligibility([
      line('a', 'reviewed'),
      line('b', 'unreviewed'),
      line('c', 'rejected'),
      line('d', 'reviewed'),
      line('e', 'unreviewed'),
    ]);
    expect(out.eligible.map((item) => item.cue.cueId)).toEqual(['a', 'b', 'd', 'e']);
    expect(out.unreviewed).toBe(2);
    expect(out.rejected).toBe(1);
  });

  it('adds a transcript nobody has reviewed without requiring review first', () => {
    const out = transcriptEligibility([line('a', 'unreviewed'), line('b', 'unreviewed')]);
    expect(out.eligible.map((item) => item.cue.cueId)).toEqual(['a', 'b']);
    expect(out.unreviewed).toBe(2);
    expect(out.rejected).toBe(0);
    expect(transcriptEligibility([])).toEqual({ eligible: [], unreviewed: 0, rejected: 0 });
  });
});
