import { describe, expect, it } from 'vitest';
import {
  compareRationalTime,
  convertRationalTime,
  createRationalTime,
  parseFilmComposition,
  subtractRationalTime,
} from '@kator/core';
import { buildSyntheticWavBuffer, layoutDevTimeline } from './dev-timeline.js';

const film = (elements: string[]) => `<!doctype html>
<html>
<head>
<meta charset="utf-8">
</head>
<body>
<section id="v1">
${elements.join('\n')}
</section>
</body>
</html>
`;

describe('dev timeline layout', () => {
  it('places whole sources at exact project frames without exceeding them', () => {
    const timebase = { rateNumerator: 24, rateDenominator: 1 };
    // 239 frames at 29.97 fps (7.975 s), 144 frames at 24 fps (6 s), and a 3 s still.
    const clipA = createRationalTime('239', 30000, 1001);
    const clipB = createRationalTime('144', 24, 1);
    const still = createRationalTime('3', 1, 1);
    const elements = layoutDevTimeline(
      [
        {
          tag: 'video',
          id: 'clip-01',
          label: 'clip a "take"',
          aliasPath: 'assets/originals/clip-a.mp4',
          duration: clipA,
        },
        {
          tag: 'video',
          id: 'clip-02',
          label: 'clip b',
          aliasPath: 'assets/originals/clip-b.mp4',
          duration: clipB,
        },
        {
          tag: 'img',
          id: 'clip-03',
          label: 'still',
          aliasPath: 'assets/originals/still.png',
          duration: still,
        },
      ],
      timebase,
    );
    expect(elements[0]).toContain('data-label="clip a &quot;take&quot;"');

    const doc = parseFilmComposition(film(elements), timebase);
    const clips = doc.tracks[0]!.clips;
    const lengths = clips.map((clip) => subtractRationalTime(clip.sourceOut, clip.sourceIn));
    // 7.975 s at 24 fps is 191.4 frames: rounded down to 191 (7.958 s), not to whole seconds.
    expect(lengths.map((length) => length.ticks)).toEqual(['191', '144', '72']);
    expect(lengths.every((length) => length.rateNumerator === 24)).toBe(true);
    expect(clips.map((clip) => clip.at.ticks)).toEqual(['0', '191', '335']);
    // No clip claims more than its source.
    for (const [index, source] of [clipA, clipB, still].entries()) {
      const sourceInProjectFrames = convertRationalTime(source, 24, 1, 'floor');
      expect(compareRationalTime(lengths[index]!, sourceInProjectFrames)).toBe(0);
      expect(compareRationalTime(clips[index]!.sourceOut, source)).toBeLessThanOrEqual(0);
    }
  });

  it('keeps 29.97 fps projects exact and skips sources shorter than one frame', () => {
    const timebase = { rateNumerator: 30000, rateDenominator: 1001 };
    const elements = layoutDevTimeline(
      [
        {
          tag: 'video',
          id: 'a',
          label: 'a',
          aliasPath: 'a.mp4',
          duration: createRationalTime('150', 30000, 1001),
        },
        {
          tag: 'video',
          id: 'tiny',
          label: 'tiny',
          aliasPath: 'tiny.mp4',
          duration: createRationalTime('10', 1000, 1),
        },
        {
          tag: 'video',
          id: 'b',
          label: 'b',
          aliasPath: 'b.mp4',
          duration: createRationalTime('90', 30000, 1001),
        },
      ],
      timebase,
    );
    expect(elements).toHaveLength(2);
    const clips = parseFilmComposition(film(elements), timebase).tracks[0]!.clips;
    expect(clips.map((clip) => [clip.id, clip.at.ticks, clip.sourceOut.ticks])).toEqual([
      ['a', '0', '150'],
      ['b', '150', '90'],
    ]);
  });

  it('lays out synthetic audio clips as valid <audio> elements with playable WAV headers', () => {
    const wav = buildSyntheticWavBuffer(4, 16000);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.length).toBe(44 + 4 * 16000 * 2);

    const timebase = { rateNumerator: 30000, rateDenominator: 1001 };
    const audioEls = layoutDevTimeline(
      [
        {
          tag: 'audio',
          id: 'clip-a1',
          label: 'synth bed',
          aliasPath: 'assets/originals/synth_bed.wav',
          duration: createRationalTime('6000', 1000, 1),
        },
      ],
      timebase,
    );
    expect(audioEls).toHaveLength(1);
    expect(audioEls[0]).toContain('<audio id="clip-a1"');

    const audioHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"></head>
<body>
<section id="v1"></section>
<section id="a1">
${audioEls.join('\n')}
</section>
</body>
</html>`;
    const parsed = parseFilmComposition(audioHtml, timebase);
    expect(parsed.tracks[1]?.id).toBe('a1');
    expect(parsed.tracks[1]?.clips[0]?.tag).toBe('audio');
    expect(parsed.tracks[1]?.clips[0]?.id).toBe('clip-a1');
    expect(parsed.tracks[1]?.clips[0]?.sourceOut.ticks).toBe('179');
  });
});
