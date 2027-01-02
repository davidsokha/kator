import { TITLE_FONT_DATA, TITLE_KHMER_CODES, TITLE_LATIN_CODES } from './title-font-data.js';

/** The bundled fonts free-text titles are drawn with, with what layout needs to know of each. */
export type TitleFontKey = keyof typeof TITLE_FONT_DATA;

export interface TitleFont {
  readonly file: string;
  readonly sha256: string;
  /** Names the renderer finds the font by. */
  readonly family: string;
  readonly bold: boolean;
  /** Distances above and below the baseline that the renderer counts as one line, in ems. */
  readonly ascent: number;
  readonly descent: number;
  /** Width of each character the font draws, in ems. */
  readonly advances: ReadonlyMap<number, number>;
  readonly advance: (codePoint: number) => number;
}

export const TITLE_FONTS = Object.fromEntries(
  Object.entries(TITLE_FONT_DATA).map(([key, data]): [string, TitleFont] => {
    const codes = data.khmer ? TITLE_KHMER_CODES : TITLE_LATIN_CODES;
    // In a Latin font a width of 0 marks a character it does not have. Khmer marks have no width.
    const advances = new Map(
      codes.flatMap((code, i): [number, number][] =>
        data.khmer || data.advances[i]! > 0 ? [[code, data.advances[i]! / data.unitsPerEm]] : [],
      ),
    );
    return [
      key,
      {
        file: data.file,
        sha256: data.sha256,
        family: data.family,
        bold: data.bold,
        ascent: data.ascender / data.unitsPerEm,
        descent: -data.descender / data.unitsPerEm,
        advances,
        advance: (code) => advances.get(code) ?? 1,
      },
    ];
  }),
) as Readonly<Record<TitleFontKey, TitleFont>>;
