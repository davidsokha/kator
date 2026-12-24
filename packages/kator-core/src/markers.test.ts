import { describe, expect, it } from 'vitest';
import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import {
  MAX_MARKERS,
  createRationalTime,
  invertEditCommands,
  parseFilmComposition,
  validateAndCompileEditBatch,
} from './index.js';

const timebase = { rateNumerator: 30000, rateDenominator: 1001 };
const at = (frames: number) => createRationalTime(frames, 30000, 1001);
const metadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'Test',
  defaultTimebase: timebase,
  activeRevision: 'rev',
  locks: [],
  assets: [],
} as unknown as ProjectMetadata;
const run = (html: string, ...commands: EditCommand[]) =>
  validateAndCompileEditBatch({
    html,
    metadata,
    currentRevision: 'rev',
    request: { projectId: 'p', baseRevision: 'rev', requestId: 'r', actor: 'human', commands },
  });
const EMPTY = run('<!doctype html><html><body><section id="v1"></section></body></html>', {
  kind: 'setStage',
  width: 640,
  height: 360,
}).nextHtml;
const doc = (html: string) => parseFilmComposition(html, timebase);
const set = (markerId: string, frame: number, name = ''): EditCommand => ({
  kind: 'setMarkers',
  markers: [{ markerId, at: at(frame), name }],
});

describe('timeline markers', () => {
  it('are saved in time order with their exact frame and text', () => {
    const name = 'ចាប់ផ្តើម "a" <b> & >c';
    const { nextHtml, document, diff } = run(EMPTY, set('m2', 101), set('m1', 7, name));
    const markers = [
      { markerId: 'm1', at: at(7), name },
      { markerId: 'm2', at: at(101), name: '' },
    ];
    expect(document.markers).toEqual(markers);
    expect(doc(nextHtml).markers).toEqual(markers);
    expect(diff.deltaSeconds).toBe(0);
    // Other edits keep them.
    const stage: EditCommand = { kind: 'setStage', width: 320, height: 180 };
    expect(doc(run(nextHtml, stage).nextHtml).markers).toEqual(markers);
  });

  it('leave no trace once the last one is removed', () => {
    const marked = run(EMPTY, set('m1', 7)).nextHtml;
    expect(run(marked, { kind: 'removeMarker', markerId: 'm1' }).nextHtml).toBe(EMPTY);
    expect(EMPTY).toContain('<body>');
  });

  it('undo adding, changing and removing', () => {
    const start = run(EMPTY, set('a', 5, 'first'), set('b', 9)).nextHtml;
    const batch: EditCommand[] = [
      set('c', 1),
      set('a', 50, 'moved'),
      { kind: 'removeMarker', markerId: 'b' },
      { kind: 'removeMarker', markerId: 'a' },
    ];
    const undo = invertEditCommands(doc(start), batch)!;
    expect(run(run(start, ...batch).nextHtml, ...undo).nextHtml).toBe(start);
  });

  it('undo and redo a full project of added markers in one command each', () => {
    const start = run(EMPTY, set('mine', 3)).nextHtml;
    const add: EditCommand = {
      kind: 'setMarkers',
      markers: Array.from({ length: MAX_MARKERS - 1 }, (_, n) => ({
        markerId: `beat-${n}`,
        at: at(n * 10),
        name: '',
      })),
    };
    const added = run(start, add).nextHtml;
    const undo = invertEditCommands(doc(start), [add])!;
    expect(undo).toHaveLength(1);
    expect(run(added, ...undo).nextHtml).toBe(start);
    const redo = invertEditCommands(doc(added), undo)!;
    expect(redo).toHaveLength(1);
    expect(run(start, ...redo).nextHtml).toBe(added);
  });

  it.each<[string, EditCommand]>([
    ['from an empty list', { kind: 'removeMarkers', markerIds: [] }],
    ['listed twice', { kind: 'removeMarkers', markerIds: ['m', 'm'] }],
    ['before zero', set('m', -1)],
    ['with two lines', set('m', 1, 'a\nb')],
    ['with a very long name', set('m', 1, 'x'.repeat(121))],
    ['with an unsafe id', set('m"', 1)],
    ['that is not there', { kind: 'removeMarker', markerId: 'm' }],
  ])('refuse one %s', (_name, command) => {
    expect(() => run(EMPTY, command)).toThrow();
  });

  it('are limited in number', () => {
    let html = EMPTY;
    for (let i = 0; i < MAX_MARKERS; i += 100) {
      html = run(html, ...Array.from({ length: 100 }, (_, n) => set(`m${i + n}`, i + n))).nextHtml;
    }
    expect(() => run(html, set('extra', 1))).toThrow(/at most/);
    expect(() => run(html, set('m0', 1, 'renamed'))).not.toThrow();
  });
});
