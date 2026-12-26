import { describe, expect, it } from 'vitest';
import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import {
  DEFAULT_CAPTION_STYLE,
  buildProposalComparison,
  captionTextProblem,
  captionTrackCues,
  clipFraming,
  clipMasks,
  clipVolume,
  createRationalTime,
  duckGainAt,
  duckSpans,
  findCaptionTrack,
  formatSrt,
  framingRect,
  invertEditCommands,
  maskPixelRect,
  parseFilmComposition,
  parseSrt,
  validateAndCompileEditBatch,
  validateEditCommand,
} from './index.js';

const t = (seconds: number) => createRationalTime(seconds * 1000, 1000, 1);

const metadata: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'P',
  defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
  activeRevision: 'rev-0001',
  locks: [],
  assets: [
    {
      assetId: 'asset-01',
      aliasPath: 'assets/originals/Tom & "Jerry".mp4',
      locator: '/m/a.mp4',
      sha256: 'x',
      duration: t(10),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    },
    {
      assetId: 'asset-02',
      aliasPath: 'assets/originals/vo.wav',
      locator: '/m/vo.wav',
      sha256: 'y',
      duration: t(4),
      codec: 'pcm_s16le',
      width: 0,
      height: 0,
      readOnly: true,
    },
  ],
};

const EMPTY = `<!doctype html>
<html><head><meta name="viewport" content="width=1080, height=1920"></head>
<body>
<section id="v1">
</section>
<section id="a1">
</section>
</body></html>`;

function run(html: string, commands: readonly EditCommand[], meta = metadata) {
  return validateAndCompileEditBatch({
    html,
    metadata: meta,
    currentRevision: 'rev-0001',
    request: {
      projectId: 'p',
      baseRevision: 'rev-0001',
      requestId: 'r',
      actor: 'human',
      commands,
    },
  });
}

const base = run(EMPTY, [
  {
    kind: 'insertClip',
    clipId: 'clip-01',
    mediaId: 'asset-01',
    trackId: 'v1',
    at: t(0),
    sourceIn: t(0),
    sourceOut: t(10),
  },
  {
    kind: 'insertClip',
    clipId: 'vo-01',
    mediaId: 'asset-02',
    trackId: 'a1',
    at: t(2),
    sourceIn: t(0),
    sourceOut: t(4),
  },
]).nextHtml;

const cue = (clipId: string, startMs: number, endMs: number, text: string) => ({
  clipId,
  startMs,
  endMs,
  text,
});
const setCaptions = (cues: ReturnType<typeof cue>[]): EditCommand => ({
  kind: 'setCaptions',
  trackId: 't-captions',
  cues,
  style: DEFAULT_CAPTION_STYLE,
});

/** Applies an edit then its inverse, and expects the original composition back. */
function expectReversible(html: string, commands: readonly EditCommand[]) {
  const before = parseFilmComposition(html, metadata.defaultTimebase);
  const inverse = invertEditCommands(before, commands);
  expect(inverse).not.toBeNull();
  const edited = run(html, commands).nextHtml;
  const restored = parseFilmComposition(run(edited, inverse!).nextHtml, metadata.defaultTimebase);
  const strip = (doc: typeof before) =>
    doc.tracks.map((track) => ({
      id: track.id,
      attrs: track.attrs,
      clips: track.clips
        .map(({ rawElement: _raw, ...clip }) => clip)
        .sort((a, b) => (a.id < b.id ? -1 : 1)),
    }));
  expect(strip(restored)).toEqual(strip(before));
}

describe('film attributes', () => {
  it('keeps file names with & and quotes intact through repeated edits', () => {
    let html = base;
    for (const at of [1, 2, 3]) {
      html = run(html, [{ kind: 'move', clipId: 'clip-01', trackId: 'v1', at: t(at) }]).nextHtml;
    }
    // A trim needs the clip to still match its registered asset.
    const out = run(html, [{ kind: 'trim', clipId: 'clip-01', sourceIn: t(1), sourceOut: t(2) }]);
    expect(out.document.tracks[0]!.clips[0]!.sourcePath).toBe(metadata.assets[0]!.aliasPath);
  });
});

describe('tracks', () => {
  it('adds tracks in drawing order and only removes empty ones', () => {
    const html = run(base, [
      { kind: 'addTrack', trackId: 't-captions', trackKind: 'captions' },
      { kind: 'addTrack', trackId: 't1', trackKind: 'overlay' },
      { kind: 'addTrack', trackId: 'v2', trackKind: 'video' },
      { kind: 'addTrack', trackId: 'a2', trackKind: 'audio' },
    ]).nextHtml;
    expect(parseFilmComposition(html).tracks.map((x) => x.id)).toEqual([
      'v1',
      'v2',
      't1',
      't-captions',
      'a1',
      'a2',
    ]);
    expect(() => run(html, [{ kind: 'removeTrack', trackId: 'v1' }])).toThrow(/still holds clips/);
    expect(() => run(base, [{ kind: 'addTrack', trackId: 'a9', trackKind: 'video' }])).toThrow(
      /does not name a video track/,
    );
    expectReversible(base, [{ kind: 'addTrack', trackId: 'v2', trackKind: 'video' }]);
  });
});

describe('framing and masks', () => {
  it('fills a vertical stage from landscape footage and crops the sides', () => {
    const stage = { width: 1080, height: 1920 };
    const source = { width: 1920, height: 1080 };
    expect(framingRect(null, source, stage)).toEqual({ x: 0, y: 656, width: 1080, height: 608 });
    expect(framingRect({ mode: 'fill', zoom: 1, x: 0.25, y: 0 }, source, stage)).toEqual({
      x: -897,
      y: 0,
      width: 3414,
      height: 1920,
    });
  });

  it('stores, reverses and clears framing, masks and volume', () => {
    const commands: EditCommand[] = [
      { kind: 'setFraming', clipId: 'clip-01', framing: { mode: 'fill', zoom: 1.2, x: 0.1, y: 0 } },
      {
        kind: 'setMasks',
        clipId: 'clip-01',
        masks: [{ x: 0.1, y: 0.8, width: 0.8, height: 0.15, mode: 'blur' }],
      },
      { kind: 'setClipAudio', clipId: 'clip-01', volume: 60, duckOthers: null },
      { kind: 'setClipAudio', clipId: 'vo-01', volume: 100, duckOthers: 20 },
    ];
    const clip = run(base, commands).document.tracks[0]!.clips[0]!;
    expect(clipFraming(clip)).toEqual({ mode: 'fill', zoom: 1.2, x: 0.1, y: 0 });
    expect(clipMasks(clip)).toHaveLength(1);
    expect(clipVolume(clip)).toBe(60);
    expectReversible(base, commands);
  });

  it('refuses values outside the picture, wrong clip types and locked clips', () => {
    expect(() =>
      run(base, [
        {
          kind: 'setMasks',
          clipId: 'clip-01',
          masks: [{ x: 0.5, y: 0.5, width: 0.6, height: 0.1, mode: 'solid' }],
        },
      ]),
    ).toThrow(/inside the picture/);
    expect(() => run(base, [{ kind: 'setFraming', clipId: 'vo-01', framing: null }])).toThrow(
      /does not apply/,
    );
    const locked = { ...metadata, locks: [{ clipId: 'clip-01', property: 'setFraming' }] };
    expect(() =>
      run(base, [{ kind: 'setFraming', clipId: 'clip-01', framing: null }], locked),
    ).toThrow(/manually locked/);
  });

  it('keeps masks on even pixels inside the source', () => {
    expect(
      maskPixelRect(
        { x: 0.101, y: 0.8, width: 0.899, height: 0.2, mode: 'blur' },
        { width: 1921, height: 1081 },
      ),
    ).toEqual({ x: 194, y: 864, width: 1726, height: 216 });
  });
});

describe('ducking', () => {
  it('lowers other tracks with ramps and joins nearby spans', () => {
    const doc = run(base, [
      { kind: 'setClipAudio', clipId: 'vo-01', volume: 100, duckOthers: 25 },
      {
        kind: 'insertClip',
        clipId: 'vo-02',
        mediaId: 'asset-02',
        trackId: 'a1',
        at: t(6.4),
        sourceIn: t(0),
        sourceOut: t(2),
      },
      { kind: 'setClipAudio', clipId: 'vo-02', volume: 100, duckOthers: 25 },
    ]).document;
    const spans = duckSpans(doc);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ trackId: 'a1', startSec: 2, level: 0.25 });
    expect(spans[0]!.endSec).toBeCloseTo(8.4);
    expect(duckGainAt(spans, 1)).toBe(1);
    expect(duckGainAt(spans, 2.1)).toBeCloseTo(0.625);
    expect(duckGainAt(spans, 6.2)).toBe(0.25);
    expect(duckGainAt(spans, 9)).toBe(1);
  });
});

describe('captions', () => {
  it('round trips both subtitle versions and rejects ambiguous or invalid alternatives', () => {
    const original = 'Original "A" & <B>\nline two';
    const translated = 'សួស្តី';
    const shown = { ...cue('cap-1', 0, 1000, translated), originalText: original };
    const hidden = { ...cue('cap-1', 0, 1000, original), translatedText: translated };
    const html = run(base, [setCaptions([shown])]).nextHtml;
    expect(captionTrackCues(findCaptionTrack(parseFilmComposition(html))!)).toEqual([shown]);
    const swapped = run(html, [setCaptions([hidden])]).nextHtml;
    expect(captionTrackCues(findCaptionTrack(parseFilmComposition(swapped))!)).toEqual([hidden]);
    const both = { ...shown, translatedText: translated };
    expect(() => run(html, [setCaptions([both])])).toThrow();
    const empty = { ...shown, originalText: '  ' };
    expect(() => run(html, [setCaptions([empty])])).toThrow();
  });
  it('stores multi-line Khmer text in film.html and reads it back unchanged', () => {
    const text = 'ខ្ញុំស្រឡាញ់អ្នក\n"EP 1" & <more>';
    const out = run(base, [setCaptions([cue('cap-1', 500, 2000, text)])]);
    const doc = parseFilmComposition(out.nextHtml, metadata.defaultTimebase);
    expect(captionTrackCues(findCaptionTrack(doc)!)).toEqual([cue('cap-1', 500, 2000, text)]);
    // A later edit to the same caption must not escape the text a second time.
    const moved = run(out.nextHtml, [
      { kind: 'move', clipId: 'cap-1', trackId: 't-captions', at: t(1) },
    ]);
    expect(captionTrackCues(findCaptionTrack(parseFilmComposition(moved.nextHtml))!)[0]!.text).toBe(
      text,
    );
  });

  it('keeps who says a line, reverses it, and refuses a bad name', () => {
    const said = { ...cue('cap-1', 0, 1000, 'One'), speaker: 'ឪពុក "Li"' };
    const html = run(base, [setCaptions([said])]).nextHtml;
    expect(captionTrackCues(findCaptionTrack(parseFilmComposition(html))!)).toEqual([said]);
    const change = (speaker: unknown) =>
      ({
        kind: 'setCaption',
        trackId: 't-captions',
        cue: { ...cue('cap-1', 0, 1000, 'One'), speaker },
      }) as EditCommand;
    expectReversible(html, [change('Yan')]);
    expectReversible(html, [change(undefined)]);
    expect(() => run(html, [change(7)])).toThrow(/invalid speaker/);
    expect(() => run(html, [change('x'.repeat(41))])).toThrow(/at most 40/);
    const blank = run(html, [change('  ')]).nextHtml;
    expect(blank).not.toContain('data-kator-speaker');
  });

  it('reverses every caption edit', () => {
    const two = [cue('cap-1', 0, 1000, 'One'), cue('cap-2', 1000, 2000, 'Two')];
    expectReversible(base, [setCaptions(two)]);
    const html = run(base, [setCaptions(two)]).nextHtml;
    expectReversible(html, [setCaptions([cue('cap-3', 0, 900, 'New')])]);
    expectReversible(html, [
      { kind: 'setCaption', trackId: 't-captions', cue: cue('cap-1', 100, 900, 'Edited') },
    ]);
    expectReversible(html, [
      { kind: 'setCaption', trackId: 't-captions', cue: cue('cap-9', 3000, 4000, 'Added') },
    ]);
    expectReversible(html, [{ kind: 'removeClip', clipId: 'cap-2' }]);
    expectReversible(html, [
      {
        kind: 'setCaptionStyle',
        trackId: 't-captions',
        style: { ...DEFAULT_CAPTION_STYLE, preset: 'box' },
      },
    ]);
  });

  it('keeps footage and captions on their own tracks and respects locks', () => {
    const html = run(base, [setCaptions([cue('cap-1', 0, 1000, 'One')])]).nextHtml;
    expect(() =>
      run(html, [{ kind: 'move', clipId: 'clip-01', trackId: 't-captions', at: t(0) }]),
    ).toThrow(/only captions can go there/);
    expect(() => run(html, [{ kind: 'move', clipId: 'cap-1', trackId: 'v1', at: t(0) }])).toThrow(
      /stay on the caption track/,
    );
    const locked = { ...metadata, locks: [{ clipId: 'cap-1', property: 'setCaption' }] };
    expect(() => run(html, [setCaptions([])], locked)).toThrow(/is locked/);
  });

  it('explains text it cannot draw', () => {
    expect(captionTextProblem('ព្រះរាជាណាចក្រកម្ពុជា Hello 123')).toBeNull();
    expect(captionTextProblem('你好')).toMatch(/cannot draw "你"/);
    expect(captionTextProblem('a{b')).toMatch(/cannot contain/);
    expect(captionTextProblem('  ')).toMatch(/needs some text/);
  });

  it('shows caption and setting changes in a proposal comparison', () => {
    const commands: EditCommand[] = [
      setCaptions([cue('cap-1', 0, 1000, 'One')]),
      { kind: 'setFraming', clipId: 'clip-01', framing: { mode: 'fill', zoom: 1, x: 0, y: 0 } },
    ];
    const { diff } = run(base, commands);
    const { comparison } = buildProposalComparison({
      baseHtml: base,
      metadata,
      currentRevision: 'rev-0001',
      proposal: {
        proposalId: 'prop',
        sessionId: null,
        projectId: 'p',
        requestId: 'r',
        baseRevision: 'rev-0001',
        proposalHash: 'h',
        status: 'reviewable',
        summary: '',
        commands,
        diff,
        createdAt: '',
        updatedAt: '',
      },
    });
    expect(comparison.validationErrors).toEqual([]);
    expect(comparison.captionChanges).toHaveLength(1);
    expect(comparison.addedClips).toEqual([]);
    expect(comparison.trackListChanges).toEqual([{ trackId: 't-captions', kind: 'added' }]);
    expect(comparison.settingChanges).toEqual([
      { clipId: 'clip-01', setting: 'framing', before: 'Fit', after: 'Fill' },
    ]);
  });
});

describe('SubRip', () => {
  it('reads tags, CRLF, BOM and missing blank lines, and reports what it changed', () => {
    const { cues, warnings } = parseSrt(
      '﻿1\r\n00:00:01,000 --> 00:00:03,500\r\n<i>សួស្តី</i>\r\nHello\r\n\r\n2\r\n00:00:03,000 --> 00:00:04.200\r\n{\\an8}Two\r\n3\r\n00:00:05,000 --> 00:00:05,000\r\nBad\r\n\r\n4\r\n00:00:06,000 --> 00:00:07,000\r\n\r\n',
    );
    expect(cues).toEqual([
      { startMs: 1000, endMs: 3000, text: 'សួស្តី\nHello' },
      { startMs: 3000, endMs: 4200, text: 'Two' },
    ]);
    expect(warnings).toHaveLength(3);
  });

  it('round-trips through formatSrt', () => {
    const cues = [{ startMs: 3_723_004, endMs: 3_725_000, text: 'ក\nខ' }];
    expect(formatSrt(cues)).toContain('01:02:03,004 --> 01:02:05,000');
    expect(parseSrt(formatSrt(cues)).cues).toEqual(cues);
  });
});

describe('reframing a cropped and turned clip', () => {
  const crop = { top: 0.1, right: 0, bottom: 0.2, left: 0 };
  const plain = { mode: 'fit', zoom: 1, x: 0, y: 0 } as const;
  const zoomed = { ...plain, zoom: 1.5 };
  const set = (framing: unknown) =>
    validateEditCommand({ kind: 'setFraming', clipId: 'clip-01', framing });
  const base = run(EMPTY, [
    {
      kind: 'insertClip',
      clipId: 'clip-01',
      mediaId: 'asset-01',
      trackId: 'v1',
      at: t(0),
      sourceIn: t(0),
      sourceOut: t(4),
    },
    set({ ...plain, crop, angle: 5 }),
  ]).nextHtml;
  const framingAfter = (actor: 'agent' | 'human', ...framings: unknown[]) => {
    const { document } = validateAndCompileEditBatch({
      html: base,
      metadata,
      currentRevision: 'rev-0001',
      request: {
        projectId: 'p',
        baseRevision: 'rev-0001',
        requestId: 'reframe',
        actor,
        commands: framings.map(set),
      },
    });
    return clipFraming(document.tracks.flatMap((track) => track.clips)[0]!);
  };

  it('keeps what an agent leaves out', () => {
    expect(framingAfter('agent', zoomed)).toEqual({ ...zoomed, crop, angle: 5 });
    const turned = { ...zoomed, angle: -10 };
    expect(framingAfter('agent', turned)).toEqual({ ...turned, crop });
  });

  it('removes what an agent removes', () => {
    expect(framingAfter('agent', { ...zoomed, crop: null })).toEqual({ ...zoomed, angle: 5 });
    const none = { top: 0, right: 0, bottom: 0, left: 0 };
    expect(framingAfter('agent', { ...zoomed, crop: none, angle: 0 })).toEqual(zoomed);
    expect(framingAfter('agent', null)).toBeNull();
    // Each change starts from the one before it.
    expect(framingAfter('agent', { ...plain, crop: null, angle: 0 }, zoomed)).toEqual(zoomed);
  });

  it('takes the framing of the editor as it is', () => {
    expect(framingAfter('human', zoomed)).toEqual(zoomed);
  });

  it('says the same after it is checked again', () => {
    const command = set({ ...plain, crop: null, angle: 0 });
    expect(validateEditCommand(command)).toEqual(command);
  });
});
