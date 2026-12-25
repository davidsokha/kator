import type { ProjectMetadata } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  CoreValidationError,
  compareRationalTime,
  compileAndLintRoughCut,
  createRationalTime,
  lintRoughCutComposition,
  parseFilmComposition,
} from './index.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const META: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'proj-rc',
  name: 'Rough cut fixture',
  defaultTimebase: TB,
  activeRevision: 'rev-1',
  locks: [],
  assets: [
    {
      assetId: 'asset-a',
      aliasPath: 'assets/originals/a.mp4',
      locator: '/readonly/a.mp4',
      sha256: 'a'.repeat(64),
      duration: f(300), // 10s
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    },
    {
      assetId: 'asset-b',
      aliasPath: 'assets/originals/b.mp4',
      locator: '/readonly/b.mp4',
      sha256: 'b'.repeat(64),
      duration: f(300), // 10s
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    },
  ],
};

const EMPTY_FILM = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="v1">
</section>
<section id="a1">
</section>
</body>
</html>
`;

const EXISTING_FILM = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="v1">
  <video id="clip-01" src="assets/originals/a.mp4#t=0,4" at="0"></video>
</section>
</body>
</html>
`;

describe('compileAndLintRoughCut', () => {
  it('assembles sequential segments and puts template overlays on an overlay track of their own', () => {
    const res = compileAndLintRoughCut({
      html: EMPTY_FILM,
      metadata: META,
      currentRevision: 'rev-1',
      plan: {
        projectId: 'proj-rc',
        baseRevision: 'rev-1',
        requestId: 'req-1',
        mode: 'append',
        targetDurationSeconds: 6,
        segments: [
          {
            clipId: 'seg-1',
            mediaId: 'asset-a',
            selectedIn: f(0),
            selectedOut: f(90),
            sourceKey: 'asset-a:shot-1',
          },
          {
            clipId: 'seg-2',
            mediaId: 'asset-b',
            selectedIn: f(0),
            selectedOut: f(90),
            sourceKey: 'asset-b:shot-1',
          },
        ],
        overlays: [
          {
            clipId: 'ovl-1',
            templateId: 'editorial_title',
            props: { text: 'Opening', subtitle: 'Rough cut' },
            atSeconds: 0.5,
            durationSeconds: 2.5,
          },
        ],
      },
    });

    expect(res.repair).toEqual({ attempted: false, applied: false, notes: [] });
    expect(res.warnings).toEqual([]);
    const doc = parseFilmComposition(res.compiled.nextHtml, TB);
    const v1 = doc.tracks.find((t) => t.id === 'v1')!;
    expect(v1.clips.map((c) => c.id)).toEqual(['seg-1', 'seg-2']);
    expect(v1.clips[1]!.at.ticks).toBe('90');
    const t1 = doc.tracks.find((t) => t.id === 't1')!;
    expect(t1.clips.map((c) => [c.id, c.tag])).toEqual([['ovl-1', 'iframe']]);

    // A second rough cut reuses that track where it is free and adds another where it is not.
    const again = (atSeconds: number, base: string) =>
      parseFilmComposition(
        compileAndLintRoughCut({
          html: base,
          metadata: META,
          currentRevision: 'rev-1',
          plan: {
            projectId: 'proj-rc',
            baseRevision: 'rev-1',
            requestId: `req-again-${String(atSeconds)}`,
            mode: 'replace_track',
            segments: [
              {
                clipId: 'seg-3',
                mediaId: 'asset-a',
                selectedIn: f(0),
                selectedOut: f(90),
                sourceKey: 'asset-a:shot-1',
              },
            ],
            overlays: [
              {
                clipId: 'ovl-2',
                templateId: 'callout',
                props: { text: 'Again' },
                atSeconds,
                durationSeconds: 1,
              },
            ],
          },
        }).compiled.nextHtml,
        TB,
      ).tracks.find((t) => t.clips.some((c) => c.id === 'ovl-2'))!.id;
    expect(again(3, res.compiled.nextHtml)).toBe('t1');
    expect(again(1, res.compiled.nextHtml)).toBe('t2');
    expect(again(1, res.compiled.nextHtml.replace('id="t1"', 'id="t1" locked'))).toBe('t2');
  });

  it('append mode preserves existing clips and offsets template overlays relative to sequence start', () => {
    const res = compileAndLintRoughCut({
      html: EXISTING_FILM,
      metadata: META,
      currentRevision: 'rev-1',
      plan: {
        projectId: 'proj-rc',
        baseRevision: 'rev-1',
        requestId: 'req-append',
        mode: 'append',
        segments: [
          {
            clipId: 'seg-1',
            mediaId: 'asset-b',
            selectedIn: f(0),
            selectedOut: f(90),
            sourceKey: 'asset-b:shot-1',
          },
        ],
        overlays: [
          {
            clipId: 'ovl-1',
            templateId: 'lower_third',
            props: { text: 'Speaker' },
            atSeconds: 1,
            durationSeconds: 2,
          },
        ],
      },
    });

    const doc = parseFilmComposition(res.compiled.nextHtml, TB);
    const v1 = doc.tracks.find((t) => t.id === 'v1')!;
    expect(v1.clips.map((c) => c.id)).toEqual(['clip-01', 'seg-1']);
    // Existing clip ends at 4s (120 frames); seg-1 starts at 120, overlay at 120 + 30 = 150.
    expect(v1.clips[1]!.at.ticks).toBe('120');
    expect(doc.tracks.find((t) => t.id === 't1')!.clips[0]!.at.ticks).toBe('150');
  });

  it('replace_track removes existing unlocked clips and refuses locked clips', () => {
    const ok = compileAndLintRoughCut({
      html: EXISTING_FILM,
      metadata: META,
      currentRevision: 'rev-1',
      plan: {
        projectId: 'proj-rc',
        baseRevision: 'rev-1',
        requestId: 'req-replace',
        mode: 'replace_track',
        segments: [
          {
            clipId: 'seg-1',
            mediaId: 'asset-b',
            selectedIn: f(0),
            selectedOut: f(90),
            sourceKey: 'asset-b:shot-1',
          },
        ],
      },
    });
    const doc = parseFilmComposition(ok.compiled.nextHtml, TB);
    expect(doc.tracks[0]!.clips.map((c) => c.id)).toEqual(['seg-1']);

    expect(() =>
      compileAndLintRoughCut({
        html: EXISTING_FILM,
        metadata: { ...META, locks: [{ clipId: 'clip-01', property: '*' }] },
        currentRevision: 'rev-1',
        plan: {
          projectId: 'proj-rc',
          baseRevision: 'rev-1',
          requestId: 'req-replace-locked',
          mode: 'replace_track',
          segments: [
            {
              clipId: 'seg-1',
              mediaId: 'asset-b',
              selectedIn: f(0),
              selectedOut: f(90),
              sourceKey: 'asset-b:shot-1',
            },
          ],
        },
      }),
    ).toThrowError(CoreValidationError);
  });

  it('clamps requested segment duration to the selected candidate range, never full asset duration', () => {
    const res = compileAndLintRoughCut({
      html: EMPTY_FILM,
      metadata: META,
      currentRevision: 'rev-1',
      plan: {
        projectId: 'proj-rc',
        baseRevision: 'rev-1',
        requestId: 'req-clamp',
        mode: 'append',
        segments: [
          {
            clipId: 'seg-1',
            mediaId: 'asset-a', // full asset is 10s (300 frames)
            selectedIn: f(0),
            selectedOut: f(90), // selected candidate is only 3s
            durationSeconds: 7, // exceeds candidate, even though < asset.duration
            sourceKey: 'asset-a:shot-1',
          },
        ],
      },
    });

    expect(res.repair.attempted).toBe(true);
    expect(res.repair.applied).toBe(true);
    expect(res.repair.notes[0]).toContain('Clamped segment 1');
    const doc = parseFilmComposition(res.compiled.nextHtml, TB);
    expect(doc.tracks[0]!.clips[0]!.sourceOut.ticks).toBe('90');
    expect(res.compiled.diff.diagnostics.some((d) => d.code === 'REPAIR_APPLIED')).toBe(true);
  });

  it('preserves existing unrelated overlaps while detecting overlaps on newly assembled segments', () => {
    const overlappingExisting = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head>
<body><section id="v1">
  <video id="old-1" src="assets/originals/a.mp4#t=0,4" at="0"></video>
  <video id="old-2" src="assets/originals/b.mp4#t=0,4" at="2"></video>
  <video id="seg-1" src="assets/originals/a.mp4#t=0,2" at="6"></video>
</section></body></html>`;
    const doc = parseFilmComposition(overlappingExisting, TB);
    const lint = lintRoughCutComposition(doc, {
      targetTrackId: 'v1',
      newSegmentClipIds: new Set(['seg-1']),
      newOverlayClipIds: new Set(),
      sourceKeys: ['k1'],
    });
    expect(lint.hardErrors).toEqual([]);
  });

  it('emits editorial warnings for duration mismatch, short clips, and duplicate footage', () => {
    const res = compileAndLintRoughCut({
      html: EMPTY_FILM,
      metadata: META,
      currentRevision: 'rev-1',
      plan: {
        projectId: 'proj-rc',
        baseRevision: 'rev-1',
        requestId: 'req-warn',
        mode: 'append',
        targetDurationSeconds: 20,
        segments: [
          {
            clipId: 'seg-1',
            mediaId: 'asset-a',
            selectedIn: f(0),
            selectedOut: f(10), // 0.33s -> VERY_SHORT_CLIP
            sourceKey: 'asset-a:shot-1',
          },
          {
            clipId: 'seg-2',
            mediaId: 'asset-a',
            selectedIn: f(0),
            selectedOut: f(30),
            sourceKey: 'asset-a:shot-1', // DUPLICATE_SHOT_USE
          },
        ],
      },
    });

    const codes = res.warnings.map((w) => w.code);
    expect(codes).toContain('VERY_SHORT_CLIP');
    expect(codes).toContain('DUPLICATE_SHOT_USE');
    expect(codes).toContain('DURATION_MISMATCH');
  });

  it('refuses stale revision and invalid template props without mutation', () => {
    expect(() =>
      compileAndLintRoughCut({
        html: EMPTY_FILM,
        metadata: META,
        currentRevision: 'rev-2',
        plan: {
          projectId: 'proj-rc',
          baseRevision: 'rev-1',
          requestId: 'req-stale',
          mode: 'append',
          segments: [
            {
              clipId: 'seg-1',
              mediaId: 'asset-a',
              selectedIn: f(0),
              selectedOut: f(90),
              sourceKey: 'asset-a:shot-1',
            },
          ],
        },
      }),
    ).toThrowError(/stale/i);

    expect(() =>
      compileAndLintRoughCut({
        html: EMPTY_FILM,
        metadata: META,
        currentRevision: 'rev-1',
        plan: {
          projectId: 'proj-rc',
          baseRevision: 'rev-1',
          requestId: 'req-bad-tpl',
          mode: 'append',
          segments: [
            {
              clipId: 'seg-1',
              mediaId: 'asset-a',
              selectedIn: f(0),
              selectedOut: f(90),
              sourceKey: 'asset-a:shot-1',
            },
          ],
          overlays: [
            {
              clipId: 'ovl-1',
              templateId: 'editorial_title',
              props: { text: '<script>alert(1)</script>' },
              atSeconds: 0,
              durationSeconds: 2,
            },
          ],
        },
      }),
    ).toThrowError(/unsafe markup/i);
  });

  it('keeps round-tripped mixed-timebase segments inside selected source bounds or refuses if no positive interval remains', () => {
    const f24 = (frames: number) => createRationalTime(String(frames), 24, 1);
    const mixedMeta: ProjectMetadata = {
      ...META,
      assets: [
        {
          assetId: 'asset-24',
          aliasPath: 'assets/originals/c24.mp4',
          locator: '/readonly/c24.mp4',
          sha256: 'c'.repeat(64),
          duration: f24(240),
          codec: 'h264',
          width: 1920,
          height: 1080,
          readOnly: true,
        },
      ],
    };

    // 2/24s = 0.083333s (3-dec rounds to 0.083s < 2/24), 10/24s = 0.416667s (3-dec rounds to 0.417s > 10/24).
    const selIn = f24(2);
    const selOut = f24(10);
    const res = compileAndLintRoughCut({
      html: EMPTY_FILM,
      metadata: mixedMeta,
      currentRevision: 'rev-1',
      plan: {
        projectId: 'proj-rc',
        baseRevision: 'rev-1',
        requestId: 'req-mixed',
        mode: 'append',
        segments: [
          {
            clipId: 'seg-24',
            mediaId: 'asset-24',
            selectedIn: selIn,
            selectedOut: selOut,
            sourceKey: 'asset-24:2-10',
          },
        ],
      },
    });

    const rtClip = parseFilmComposition(res.compiled.nextHtml, TB).tracks[0]!.clips[0]!;
    expect(compareRationalTime(rtClip.sourceIn, selIn)).toBeGreaterThanOrEqual(0);
    expect(compareRationalTime(rtClip.sourceOut, selOut)).toBeLessThanOrEqual(0);
    expect(compareRationalTime(rtClip.sourceIn, rtClip.sourceOut)).toBe(-1);
    expect(res.repair.applied).toBe(true);

    // A 1-tick 30fps-incompatible tiny range [2/24, 3/24) where ceil(2/24 in 30fps)=3/30=0.100s and floor(3/24 in 30fps)=3/30=0.100s leaves no positive interval.
    expect(() =>
      compileAndLintRoughCut({
        html: EMPTY_FILM,
        metadata: mixedMeta,
        currentRevision: 'rev-1',
        plan: {
          projectId: 'proj-rc',
          baseRevision: 'rev-1',
          requestId: 'req-tiny',
          mode: 'append',
          segments: [
            {
              clipId: 'seg-tiny',
              mediaId: 'asset-24',
              selectedIn: f24(2),
              selectedOut: f24(3),
              sourceKey: 'asset-24:2-3',
            },
          ],
        },
      }),
    ).toThrowError(CoreValidationError);
  });

  it('detects exact rational overlaps without rounding concealment and measures targetDurationSeconds relative to the appended rough cut', () => {
    // Existing 120s clip on v1; append a 3s rough cut with targetDurationSeconds=3 -> no DURATION_MISMATCH.
    const longExisting = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head>
<body><section id="v1">
  <video id="clip-01" src="assets/originals/a.mp4#t=0,120" at="0"></video>
</section></body></html>`;
    const appended = compileAndLintRoughCut({
      html: longExisting,
      metadata: {
        ...META,
        assets: [{ ...META.assets[0]!, duration: f(4000) }],
      },
      currentRevision: 'rev-1',
      plan: {
        projectId: 'proj-rc',
        baseRevision: 'rev-1',
        requestId: 'req-append-target',
        mode: 'append',
        targetDurationSeconds: 3,
        segments: [
          {
            clipId: 'seg-1',
            mediaId: 'asset-a',
            selectedIn: f(0),
            selectedOut: f(90),
            sourceKey: 'asset-a:shot-1',
          },
        ],
      },
    });
    expect(appended.warnings.some((w) => w.code === 'DURATION_MISMATCH')).toBe(false);

    // Exact rational overlap that 30fps rounding would miss:
    // Clip A ends at 10/30s (333.333ms -> frame 10), Clip B starts at 13/40s (325ms -> round(9.75)=frame 10).
    const doc = parseFilmComposition(EMPTY_FILM, TB);
    const v1 = doc.tracks[0]!;
    const overlappingDoc = {
      ...doc,
      tracks: [
        {
          ...v1,
          clips: [
            {
              id: 'a',
              tag: 'video' as const,
              src: 'assets/originals/a.mp4#t=0,0.333',
              sourcePath: 'assets/originals/a.mp4',
              sourceIn: f(0),
              sourceOut: f(10),
              at: f(0),
              disabled: false,
              attrs: {},
            },
            {
              id: 'seg-1',
              tag: 'video' as const,
              src: 'assets/originals/b.mp4#t=0,1',
              sourcePath: 'assets/originals/b.mp4',
              sourceIn: f(0),
              sourceOut: f(30),
              at: createRationalTime('13', 40, 1),
              disabled: false,
              attrs: {},
            },
          ],
        },
      ],
    };
    const lint = lintRoughCutComposition(overlappingDoc, {
      targetTrackId: 'v1',
      newSegmentClipIds: new Set(['seg-1']),
      newOverlayClipIds: new Set(),
      sourceKeys: ['k1'],
    });
    expect(lint.hardErrors.some((e) => e.code === 'TIMELINE_OVERLAP')).toBe(true);
  });
});
