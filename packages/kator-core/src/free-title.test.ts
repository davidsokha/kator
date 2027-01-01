import type { SafeScalar } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  FREE_TITLE_DEFAULTS,
  titleEntrance,
  titleEntranceSheet,
  type TitleTextMotion,
} from './free-title.js';
import {
  layoutTemplate,
  normalizeTemplateProps,
  parseTemplateShot,
  renderTemplateShot,
  templateEntrance,
  templateOpacity,
  templateSlide,
} from './templates.js';
import { splitLetters, splitWords } from './text-runs.js';

const HD = { width: 1920, height: 1080 };
const REEL = { width: 1080, height: 1920 };
const KHMER = 'ខ្ញុំស្រឡាញ់កម្ពុជា';

const normalize = (props: Record<string, SafeScalar>) =>
  normalizeTemplateProps('free_text', 1, props);
const layout = (props: Record<string, SafeScalar>, stage = HD) =>
  layoutTemplate('free_text', normalize(props), stage).free!;

describe('free-text props', () => {
  it('fills in and stores the defaults, and keeps line breaks', () => {
    expect(normalize({ text: '  Edit   like \n you think ' })).toEqual({
      text: 'Edit like\nyou think',
      ...FREE_TITLE_DEFAULTS,
    });
    expect(normalize({ text: KHMER, color: '#ffe14d', size: 12.34 })).toMatchObject({
      text: KHMER,
      color: 'FFE14D',
      size: 12.3,
    });
  });

  it('gives a headline font its only weight, and refuses a character it lacks', () => {
    for (const font of ['display', 'editorial']) {
      expect(normalize({ text: KHMER, font, weight: 'heavy' })).toMatchObject({
        font,
        weight: 'regular',
      });
    }
    expect(normalize({ text: '5 µm', font: 'display' })).toMatchObject({ text: '5 µm' });
    expect(() => normalize({ text: '5 µm', font: 'editorial' })).toThrow(/editorial font cannot/);
    const width = (font: string) => layout({ text: 'Wide', font }).lines[0]!.width;
    expect(width('display')).toBeLessThan(width('editorial'));
  });

  it('refuses what it cannot draw or does not know', () => {
    const refusals: [Record<string, SafeScalar>, RegExp][] = [
      [{ text: ' \n ' }, /non-empty/],
      [{ text: 'a'.repeat(201) }, /longer than 200/],
      [{ text: 'Fire 🔥' }, /cannot draw "🔥"/],
      [{ text: 'a {\\b1} b' }, /cannot contain/],
      [{ text: 'A', subtitle: 'B' }, /has no prop "subtitle"/],
      [{ text: 'A', font: 'comic' }, /must be one of sans, serif/],
      [{ text: 'A', font: 'serif', weight: 'heavy' }, /no heavy weight/],
      [{ text: 'A', size: 41 }, /from 2 to 40/],
      [{ text: 'A', x: '50' }, /must be a number/],
      [{ text: 'A', color: 'red' }, /six hexadecimal digits/],
      [{ text: 'A', shadow: 'yes' }, /true or false/],
      [{ text: 'A', motion: 'spin' }, /must be one of/],
    ];
    for (const [props, message] of refusals) expect(() => normalize(props)).toThrow(message);
    // Piece by piece is for free text only.
    expect(() =>
      normalizeTemplateProps('lower_third', 1, { text: 'A', motion: 'words_rise' }),
    ).toThrow(/must be one of/);
  });

  it('survives its shot file unchanged', () => {
    const props = normalize({
      text: `"${KHMER}"\n& <Kator>`,
      font: 'serif',
      letterSpacing: -2.5,
      shadow: true,
      motion: 'typewriter',
    });
    expect(parseTemplateShot(renderTemplateShot('free_text', 1, props)).props).toEqual(props);
  });
});

describe('free-text layout', () => {
  it('breaks long lines and keeps typed ones, inside the picture', () => {
    const wrapped = layout({ text: 'One long sentence that has to be wrapped', size: 14 }, REEL);
    expect(wrapped.lines.length).toBeGreaterThan(1);
    expect(wrapped.lines.map((line) => line.text).join(' ')).toBe(
      'One long sentence that has to be wrapped',
    );
    expect(layout({ text: 'A\n\nB' }).lines.map((line) => line.text)).toEqual(['A', '', 'B']);
    for (const [x, y] of [
      [0, 0],
      [100, 100],
      [50, 50],
    ]) {
      for (const align of ['left', 'center', 'right']) {
        if ((align === 'left' && x === 100) || (align === 'right' && x === 0)) continue;
        const { box } = layout({ text: 'Kator', x: x!, y: y!, align });
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(HD.width);
        expect(box.y + box.h).toBeLessThanOrEqual(HD.height);
      }
    }
  });

  it('refuses text that cannot fit instead of shrinking it', () => {
    expect(() => layout({ text: 'Incomprehensibilities', size: 40 }, REEL)).toThrow(/smaller/);
    expect(() => layout({ text: 'a\nb\nc\nd\ne\nf\ng', size: 20 })).toThrow(/too tall/);
    expect(() => layout({ text: 'Kator', x: 100, align: 'left' })).toThrow(/smaller or move/);
  });

  it('spaces Latin letters only', () => {
    const width = (text: string, letterSpacing: number) =>
      layout({ text, letterSpacing }).lines[0]!.width;
    expect(width('KATOR', 20)).toBeCloseTo(width('KATOR', 0) + 4 * 0.2 * 97, 0);
    expect(width(KHMER, 20)).toBe(width(KHMER, 0));
  });
});

describe('pieces of a title', () => {
  it('finds words in Khmer and never takes a letter apart', () => {
    expect(splitWords('Edit like you')).toEqual(['Edit ', 'like ', 'you']);
    expect(splitWords(KHMER)).toEqual(['ខ្ញុំ', 'ស្រឡាញ់', 'កម្ពុជា']);
    expect(splitLetters('ខ្ញុំ Hi')).toEqual(['ខ្ញុំ ', 'H', 'i']);
    expect(splitLetters('កម្ពុជា').join('|')).toBe('ក|ម្ពុ|ជា');
  });

  const motions: TitleTextMotion[] = ['words_fade', 'words_rise', 'lines_rise', 'typewriter'];
  it.each(motions)('%s brings every piece to its place in order', (motion) => {
    const title = layout({ text: `Edit like you think\n${KHMER}` });
    const entrance = titleEntrance(title, motion, 5, 30);
    expect(entrance.frames).toBeGreaterThan(3);
    let before = -1;
    for (let frame = 0; frame <= entrance.frames; frame += 1) {
      const lines = entrance.at(frame);
      expect(lines.map((line) => line.map((piece) => piece.text).join(''))).toEqual(
        title.lines.map((line) => line.text),
      );
      const pieces = lines.flat();
      pieces.slice(1).forEach((piece, i) => {
        expect(piece.opacity).toBeLessThanOrEqual(pieces[i]!.opacity);
        expect(piece.drop).toBeGreaterThanOrEqual(pieces[i]!.drop);
      });
      const shown = pieces.reduce((sum, piece) => sum + piece.opacity, 0);
      expect(shown).toBeGreaterThanOrEqual(before);
      before = shown;
    }
    expect(entrance.at(entrance.frames).flat()).toSatisfy((pieces: { opacity: number }[]) =>
      pieces.every((piece) => piece.opacity === 1),
    );
  });

  it('never takes more than 3 seconds or half the title', () => {
    const title = layout({ text: 'word '.repeat(40), size: 4 });
    expect(titleEntrance(title, 'typewriter', 60, 30).frames).toBe(90);
    expect(titleEntrance(title, 'words_rise', 2, 30).frames).toBe(30);
  });

  it('fits every frame in a sheet a browser can show', () => {
    const title = layout({ text: 'word '.repeat(40), size: 8 });
    const entrance = titleEntrance(title, 'typewriter', 60, 60);
    const sheet = titleEntranceSheet(title, entrance, 60, HD);
    expect(sheet.columns * sheet.rows).toBeGreaterThanOrEqual(sheet.frames);
    expect(sheet.columns * sheet.cell.w).toBeLessThan(8192);
    expect(sheet.rows * sheet.cell.h).toBeLessThan(8192);
    expect(sheet.frames * sheet.cell.w * sheet.cell.h).toBeLessThanOrEqual(8_000_000);
  });

  it('replaces the fade in, and leaves whole-title moves to the slides', () => {
    expect(templateOpacity(0, 4, 'words_rise')).toBe(1);
    expect(templateOpacity(0, 4, 'slide_up')).toBe(0);
    expect(templateOpacity(3.9, 4, 'words_rise')).toBeCloseTo(0.4);
    expect(templateSlide('words_rise', 4, HD)).toBeNull();
    const at = (motion?: string) =>
      templateEntrance({
        templateId: 'free_text',
        props: normalize({ text: 'Kator edits', ...(motion ? { motion } : {}) }),
        ...HD,
        durationSeconds: 4,
        fps: 30,
      });
    expect(at('slide_up')).toBeNull();
    expect(at()).toBeNull();
    expect(at('words_rise')!.sheet.frames).toBe(at('words_rise')!.entrance.frames);
  });
});
