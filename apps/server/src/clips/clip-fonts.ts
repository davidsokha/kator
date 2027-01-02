import type { TitleFontKey } from '@kator/core';
import { titleFontBytes } from '../templates/free-title-render.js';

/** The fonts of titles and captions under the names a page asks for them by. */
const PAGE_FONTS: readonly {
  readonly family: string;
  /** Files by CSS weight; a variable font has a range of them. */
  readonly weights: Readonly<Record<string, TitleFontKey>>;
  readonly italic?: Readonly<Record<string, TitleFontKey>>;
}[] = [
  {
    family: 'Inter',
    weights: { 400: 'sans-regular', 600: 'sans-bold', 800: 'sans-heavy' },
  },
  { family: 'Noto Serif', weights: { 400: 'serif-regular', 700: 'serif-bold' } },
  { family: 'Anton', weights: { 400: 'display' } },
  {
    family: 'Playfair Display',
    weights: { '400 900': 'editorial' },
    italic: { '400 900': 'editorial-italic' },
  },
  { family: 'Noto Sans Khmer', weights: { 400: 'khmer-sans-regular', 700: 'khmer-sans-bold' } },
  { family: 'Noto Serif Khmer', weights: { 400: 'khmer-serif-regular', 700: 'khmer-serif-bold' } },
];

/** What an agent is told about them. */
export const PAGE_FONT_LIST = PAGE_FONTS.map(
  ({ family, weights, italic }) =>
    `${family} (${Object.keys(weights).join(', ').replace(' ', ' to ')}${italic ? ', also italic' : ''})`,
).join(', ');

/**
 * A script that gives a page the bundled fonts it names, before its own scripts run, or null when it
 * names none. The page asks for them by name like for any installed font. They are handed over as
 * data that is ready at once, so that a canvas can draw with them from its first line on.
 */
export function pageFontScript(html: string): string | null {
  const named = PAGE_FONTS.filter(({ family }) =>
    new RegExp(`\\b${family.replaceAll(' ', '\\s+')}\\b`, 'i').test(html),
  );
  if (!named.length) return null;
  const fonts = named.flatMap(({ family, weights, italic = {} }) =>
    [weights, italic].flatMap((files, index) =>
      Object.entries(files).map(([weight, key]) => [
        family,
        weight,
        titleFontBytes(key).toString('base64'),
        index ? 'italic' : 'normal',
      ]),
    ),
  );
  return `for (const [family, weight, data, style] of ${JSON.stringify(fonts)}) {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  document.fonts.add(new FontFace(family, bytes, { weight, style }));
}`;
}
