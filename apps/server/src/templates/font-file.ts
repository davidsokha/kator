import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TEMPLATE_FONT } from '@kator/core';

/**
 * The one font templates are drawn with: Inter 4.1 SemiBold, unmodified, from the official
 * release (see THIRD_PARTY_NOTICES.md). Resolved relative to this module, so the same path
 * works from `src/` and `dist/`. There is no system-font fallback.
 */
export const TEMPLATE_FONT_PATH = fileURLToPath(
  new URL('../../assets/fonts/Inter-SemiBold.ttf', import.meta.url),
);

/** Hashes the bundled font and refuses it unless it is the pinned file. */
export function verifyTemplateFont(fontPath = TEMPLATE_FONT_PATH): Buffer {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(fontPath);
  } catch {
    throw new Error('TEMPLATE_FONT_MISSING');
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== TEMPLATE_FONT.sha256) throw new Error('TEMPLATE_FONT_MISMATCH');
  return bytes;
}

export interface FontMetrics {
  readonly unitsPerEm: number;
  readonly ascender: number;
  readonly descender: number;
  /** Height of capital letters (OS/2 sCapHeight). */
  readonly capHeight: number;
  /** Advance width in font units for every mapped code point. */
  readonly advances: ReadonlyMap<number, number>;
}

/**
 * Reads the code point to glyph map (cmap format 4 or 12) and horizontal advances (hmtx) of a
 * TrueType font. Only what template layout needs: no kerning, shaping or variation data.
 */
export function readFontMetrics(bytes: Buffer): FontMetrics {
  const numTables = bytes.readUInt16BE(4);
  const tables = new Map<string, number>();
  for (let i = 0; i < numTables; i += 1) {
    const record = 12 + i * 16;
    tables.set(bytes.toString('latin1', record, record + 4), bytes.readUInt32BE(record + 8));
  }
  const table = (tag: string): number => {
    const offset = tables.get(tag);
    if (offset === undefined) throw new Error(`FONT_TABLE_MISSING:${tag}`);
    return offset;
  };

  const head = table('head');
  const hhea = table('hhea');
  const hmtx = table('hmtx');
  const unitsPerEm = bytes.readUInt16BE(head + 18);
  const ascender = bytes.readInt16BE(hhea + 4);
  const descender = bytes.readInt16BE(hhea + 6);
  const os2 = table('OS/2');
  if (bytes.readUInt16BE(os2) < 2) throw new Error('FONT_OS2_TOO_OLD');
  const capHeight = bytes.readInt16BE(os2 + 88);
  const numberOfHMetrics = bytes.readUInt16BE(hhea + 34);
  const advanceOf = (glyph: number): number =>
    bytes.readUInt16BE(hmtx + Math.min(glyph, numberOfHMetrics - 1) * 4);

  const glyphs = readCmap(bytes, table('cmap'));
  const advances = new Map<number, number>();
  for (const [codePoint, glyph] of glyphs) {
    if (glyph !== 0) advances.set(codePoint, advanceOf(glyph));
  }
  return { unitsPerEm, ascender, descender, capHeight, advances };
}

function readCmap(bytes: Buffer, cmap: number): Map<number, number> {
  const count = bytes.readUInt16BE(cmap + 2);
  let format4: number | null = null;
  let format12: number | null = null;
  for (let i = 0; i < count; i += 1) {
    const record = cmap + 4 + i * 8;
    const platform = bytes.readUInt16BE(record);
    const encoding = bytes.readUInt16BE(record + 2);
    const sub = cmap + bytes.readUInt32BE(record + 4);
    const format = bytes.readUInt16BE(sub);
    if (format === 12 && (platform === 3 || platform === 0)) format12 ??= sub;
    if (format === 4 && ((platform === 3 && encoding === 1) || platform === 0)) format4 ??= sub;
  }
  const map = new Map<number, number>();
  if (format12 !== null) {
    const groups = bytes.readUInt32BE(format12 + 12);
    for (let g = 0; g < groups; g += 1) {
      const at = format12 + 16 + g * 12;
      const start = bytes.readUInt32BE(at);
      const end = bytes.readUInt32BE(at + 4);
      const glyph = bytes.readUInt32BE(at + 8);
      for (let cp = start; cp <= end; cp += 1) map.set(cp, glyph + (cp - start));
    }
    return map;
  }
  if (format4 === null) throw new Error('FONT_CMAP_UNSUPPORTED');
  const segCount = bytes.readUInt16BE(format4 + 6) / 2;
  const ends = format4 + 14;
  const starts = ends + segCount * 2 + 2;
  const deltas = starts + segCount * 2;
  const rangeOffsets = deltas + segCount * 2;
  for (let s = 0; s < segCount; s += 1) {
    const end = bytes.readUInt16BE(ends + s * 2);
    const start = bytes.readUInt16BE(starts + s * 2);
    const delta = bytes.readInt16BE(deltas + s * 2);
    const rangeOffsetAt = rangeOffsets + s * 2;
    const rangeOffset = bytes.readUInt16BE(rangeOffsetAt);
    for (let cp = start; cp <= end && cp !== 0xffff; cp += 1) {
      let glyph: number;
      if (rangeOffset === 0) {
        glyph = (cp + delta) & 0xffff;
      } else {
        const glyphAt = rangeOffsetAt + rangeOffset + (cp - start) * 2;
        const raw = bytes.readUInt16BE(glyphAt);
        glyph = raw === 0 ? 0 : (raw + delta) & 0xffff;
      }
      map.set(cp, glyph);
    }
  }
  return map;
}
