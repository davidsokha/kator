import { describe, expect, it } from 'vitest';
import { parseAsrWorkerOutput } from './local-tasks.js';

const output = (segment: Record<string, unknown>) =>
  JSON.stringify({
    contract: 'kator-transcript-draft',
    engine: 'krama-worker',
    device: 'cpu',
    segments: [{ start_ms: 100, end_ms: 900, text: 'គឺមាន', ...segment }],
  });

describe('speech worker text times', () => {
  it('keeps marks aligned after trimming text and applies the range offset', () => {
    const marks = [
      [1, 100],
      [3, 400],
    ];
    const parsed = parseAsrWorkerOutput(output({ text: ' គឺមាន ', marks }), 2000);
    expect(parsed.segments).toEqual([
      {
        startMs: 2100,
        endMs: 2900,
        text: 'គឺមាន',
        language: null,
        marks: [
          [0, 2100],
          [2, 2400],
        ],
      },
    ]);
  });

  it('accepts workers that report none', () => {
    expect(parseAsrWorkerOutput(output({}), 0).segments[0]).not.toHaveProperty('marks');
    expect(parseAsrWorkerOutput(output({ marks: [] }), 0).segments[0]).not.toHaveProperty('marks');
  });

  it.each([
    ['not a list', 'x'],
    ['a malformed pair', [[0]]],
    ['fractional times', [[0, 100.5]]],
    ['repeated offsets', [[0, 100], [0, 200]]], // prettier-ignore
    ['times going back', [[0, 300], [2, 200]]], // prettier-ignore
    ['a time before the segment', [[0, 50]]],
    ['a time after the segment', [[0, 901]]],
    ['more marks than text', Array.from({ length: 6 }, (_, i) => [i, 100 + i])],
  ])('rejects %s', (_name, marks) => {
    expect(() => parseAsrWorkerOutput(output({ marks }), 0)).toThrow(/LOCAL_TASK_INVALID_OUTPUT/);
  });
});
