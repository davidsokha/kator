import type { ClipFraming, SafeScalar, TemplateId } from '@kator/contracts';
import { DEFAULT_LOOK } from './reel.js';
import {
  FREE_TITLE_DEFAULTS,
  freeTitleTextProblem,
  type FreeTitleProps,
  type TitleTextMotion,
} from './free-title.js';
import { layoutTemplate, normalizeTemplateProps, type TemplateMotion } from './templates.js';
import { fontRuns, isKhmerCodePoint, measureText, splitWords } from './text-runs.js';
import { TITLE_FONTS } from './title-fonts.js';
import { CoreValidationError } from './timing.js';

/**
 * Editable bilingual title packs (PR B):
 * ONLY the three owner-approved v3 compositions built purely from existing native clips
 * (`free_text` + `shape` + `group`). Zero new schema, renderer, or runtime abstractions.
 *
 * - `broadsheet_news` (04): bold editorial sans, index pill + label, NO hairline rules.
 * - `sela_opener` (01): symmetrical Khmer-first serif, hairline rules + rotated diamond.
 * - `still_water_opener` (07): quiet asymmetrical documentary serif, NO hairline rules.
 *
 * Prototype limitations vs scratch v3 `libass` explorations:
 * - No `\clip` baseline wipe (uses native `lines_rise` / `words_fade` / `fade` / `open_right` / `draw`).
 * - No dual-layer ambient shadow or feathered radial veil (uses native `free_text` `shadow: true`).
 * - Polarity (`light_text` / `dark_text`) is chosen by the author, not auto-detected from footage.
 */
export const TITLE_PACK_IDS = ['broadsheet_news', 'sela_opener', 'still_water_opener'] as const;
export type TitlePackId = (typeof TITLE_PACK_IDS)[number];

export const TITLE_PACK_TONES = ['light_text', 'dark_text'] as const;
export type TitlePackTone = (typeof TITLE_PACK_TONES)[number];

export function isTitlePackId(value: unknown): value is TitlePackId {
  return (TITLE_PACK_IDS as readonly unknown[]).includes(value);
}

export interface TitlePackInput {
  readonly packId: TitlePackId;
  /** Primary display text (headline for Broadsheet; Khmer title for Sela & Still Water). */
  readonly primaryText?: string | undefined;
  /** Secondary counterpart text (Khmer line for Broadsheet; English title for Sela & Still Water). */
  readonly secondaryText?: string | undefined;
  /** Optional eyebrow / act label (e.g. `URBAN REPORT`, `ភាគ ១`, `TONLE SAP · ២០២៦`). */
  readonly eyebrow?: string | undefined;
  /** Optional compact index pill for Broadsheet (e.g. `01`). */
  readonly badge?: string | undefined;
  /** Optional footer for Sela (e.g. `ANGKOR`). */
  readonly footer?: string | undefined;
  /** Ink polarity: light chalk text for dark/foliage footage, dark ink for bright scenes. */
  readonly tone?: TitlePackTone | undefined;
  readonly durationSeconds?: number | undefined;
}

export interface TitlePackPiece {
  readonly role: string;
  readonly templateId: Extract<TemplateId, 'free_text' | 'shape'>;
  readonly props: Readonly<Record<string, SafeScalar>>;
  /** Optional clip framing (used for Sela's 45-degree rotated diamond square). */
  readonly framing?: ClipFraming | undefined;
  /** Optional opacity 0-100 applied via `setClipLook`. */
  readonly opacity?: number | undefined;
}

export interface TitlePackLayout {
  readonly packId: TitlePackId;
  readonly groupName: string;
  readonly pieces: readonly TitlePackPiece[];
}

export const TITLE_PACK_DEFAULTS: Readonly<
  Record<
    TitlePackId,
    {
      readonly groupName: string;
      readonly primaryText: string;
      readonly secondaryText: string;
      readonly eyebrow: string;
      readonly badge: string;
      readonly footer: string;
      readonly durationSeconds: number;
    }
  >
> = {
  broadsheet_news: {
    groupName: 'Broadsheet News',
    primaryText: 'WHY PHNOM PENH BUILDS UPWARD',
    secondaryText: 'ហេតុអ្វីភ្នំពេញសាងសង់ឡើងលើ',
    eyebrow: 'URBAN REPORT',
    badge: '01',
    footer: '',
    durationSeconds: 4,
  },
  sela_opener: {
    groupName: 'Sela Opener',
    primaryText: 'សិល្បៈចម្លាក់ថ្ម',
    secondaryText: 'THE ART OF STONE CARVING',
    eyebrow: 'ភាគ ១',
    badge: '',
    footer: 'ANGKOR',
    durationSeconds: 4.5,
  },
  still_water_opener: {
    groupName: 'Still Water Opening',
    primaryText: 'ទន្លេដែលចងចាំ',
    secondaryText: 'The River Remembers',
    eyebrow: 'TONLE SAP · ២០២៦',
    badge: '',
    footer: '',
    durationSeconds: 4.5,
  },
};

function reject(message: string): never {
  throw new CoreValidationError('TEMPLATE_PROPS_INVALID', message);
}

/**
 * Khmer prepositions/connectors that should stay attached to the following word
 * so lines never end with an orphaned connector.
 */
const KHMER_LEADING_CONNECTORS = new Set([
  'សម្រាប់',
  'ក្នុង',
  'នៃ',
  'ដោយ',
  'និង',
  'ពី',
  'ទៅ',
  'លើ',
  'ក្រោម',
  'ដើម្បី',
  'រវាង',
]);

/** Cohesive multi-token phrases kept together on one line whenever they fit. */
const KEPT_PHRASES: readonly (readonly string[])[] = [
  ['PHNOM', 'PENH'],
  ['SIEM', 'REAP'],
  ['TONLE', 'SAP'],
  ['រាប់', 'សតវត្សរ៍'],
];

const normalizedToken = (token: string) => token.trim().replace(/^["'“‘(]+|["'”’).,!?:;]+$/g, '');

/**
 * Groups `splitWords` tokens into phrase units that wrap together:
 * - Keeps known pairs (`PHNOM PENH`, `រាប់ សតវត្សរ៍`) unbroken.
 * - Keeps Khmer leading connectors (`សម្រាប់`, `ក្នុង`, `នៃ`, ...) attached to the next word.
 * Preserves every character and space verbatim — only chooses break positions.
 */
export function phraseUnits(line: string): string[] {
  const raw = splitWords(line);
  if (raw.length <= 1) return raw;
  const units: string[] = [];
  let i = 0;
  while (i < raw.length) {
    let chunk = raw[i]!;
    let next = i + 1;

    // Bind explicit cohesive pairs (case-insensitive for Latin).
    if (next < raw.length) {
      const a = normalizedToken(raw[i]!);
      const b = normalizedToken(raw[next]!);
      const pairMatch = KEPT_PHRASES.some(
        ([p1, p2]) => (a === p1 && b === p2) || (a.toUpperCase() === p1 && b.toUpperCase() === p2),
      );
      if (pairMatch) {
        chunk += raw[next]!;
        next += 1;
      }
    }

    // Bind Khmer leading connectors/prepositions to the unit that follows (never orphan at EOL).
    while (next < raw.length && KHMER_LEADING_CONNECTORS.has(normalizedToken(chunk))) {
      chunk += raw[next]!;
      next += 1;
      // Also keep `រាប់ សតវត្សរ៍` together if it immediately follows a connector.
      if (next < raw.length) {
        const lastRaw = normalizedToken(raw[next - 1]!);
        const after = normalizedToken(raw[next]!);
        if (KEPT_PHRASES.some(([p1, p2]) => lastRaw === p1 && after === p2)) {
          chunk += raw[next]!;
          next += 1;
        }
      }
    }

    units.push(chunk);
    i = next;
  }
  return units;
}

/**
 * Wraps text at phrase boundaries using real bundled font metrics.
 * Preserves author-supplied interior line breaks (including blank lines) and matches `free_text`'s
 * existing native normalization rule (CR/LF -> LF, outer trim per line, runs of spaces -> single space).
 * Falls back to `splitWords` only if an entire bound phrase is wider than `maxWidthPx` on its own.
 */
export function wrapTitlePackText(
  text: string,
  maxWidthPx: number,
  measure: (candidate: string) => number,
): string {
  const outLines: string[] = [];
  for (const typed of text.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = typed.replace(/\s+/g, ' ').trim();
    if (!trimmed) {
      // Preserve explicit interior blank lines (outer blanks are stripped by cleanOptional).
      outLines.push('');
      continue;
    }
    const units = phraseUnits(trimmed);
    let current = '';
    for (const unit of units) {
      const candidate = (current + unit).trimEnd();
      if (!current) {
        if (measure(candidate) <= maxWidthPx) {
          current = unit;
        } else {
          // Whole phrase wider than line: split by raw words as last resort (never drop text).
          for (const word of splitWords(unit)) {
            const sub = (current + word).trimEnd();
            if (current && measure(sub) > maxWidthPx) {
              outLines.push(current.trimEnd());
              current = word;
            } else {
              current += word;
            }
          }
        }
      } else if (measure(candidate) <= maxWidthPx) {
        current += unit;
      } else {
        outLines.push(current.trimEnd());
        if (measure(unit.trimEnd()) <= maxWidthPx) {
          current = unit;
        } else {
          current = '';
          for (const word of splitWords(unit)) {
            const sub = (current + word).trimEnd();
            if (current && measure(sub) > maxWidthPx) {
              outLines.push(current.trimEnd());
              current = word;
            } else {
              current += word;
            }
          }
        }
      }
    }
    if (current.trimEnd()) outLines.push(current.trimEnd());
  }
  return outLines.join('\n');
}

function measureTitleText(
  text: string,
  style: Pick<FreeTitleProps, 'font' | 'weight' | 'size' | 'letterSpacing'>,
  stage: { readonly width: number; readonly height: number },
): number {
  const size = Math.max(1, Math.round((style.size / 100) * Math.min(stage.width, stage.height)));
  const spacing = Math.round(style.letterSpacing * size) / 100;
  const regular = style.weight === 'regular';
  const latinKey =
    style.font === 'serif'
      ? regular
        ? 'serif-regular'
        : 'serif-bold'
      : regular
        ? 'sans-regular'
        : style.weight === 'heavy'
          ? 'sans-heavy'
          : 'sans-bold';
  const khmerKey =
    style.font === 'serif'
      ? regular
        ? 'khmer-serif-regular'
        : 'khmer-serif-bold'
      : regular
        ? 'khmer-sans-regular'
        : 'khmer-sans-bold';
  const runs = fontRuns(text);
  const trailing = runs.at(-1)?.khmer === false ? spacing : 0;
  const latinCount = runs.reduce((sum, r) => sum + (r.khmer ? 0 : r.text.length), 0);
  const ems = measureText(text, (code, khmer) =>
    TITLE_FONTS[khmer ? khmerKey : latinKey].advance(code),
  );
  return ems * size + latinCount * spacing - trailing;
}

function hasKhmer(text: string): boolean {
  return [...text].some((ch) => isKhmerCodePoint(ch.codePointAt(0)!));
}

function cleanOptional(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
  if (!cleaned) return undefined;
  const problem = freeTitleTextProblem(cleaned);
  if (problem) reject(`${label}: ${problem}`);
  return cleaned;
}

function textPiece(
  role: string,
  text: string,
  style: Partial<FreeTitleProps>,
  motion: TitleTextMotion | TemplateMotion | undefined,
  stage: { readonly width: number; readonly height: number },
  opacity?: number,
): TitlePackPiece {
  const props: Record<string, SafeScalar> = {
    text,
    ...FREE_TITLE_DEFAULTS,
    ...style,
    ...(motion ? { motion } : {}),
  };
  const normalized = normalizeTemplateProps('free_text', 1, props);
  layoutTemplate('free_text', normalized, stage);
  return {
    role,
    templateId: 'free_text',
    props,
    ...(opacity !== undefined && opacity < 100 ? { opacity } : {}),
  };
}

function shapePiece(
  role: string,
  props: Record<string, SafeScalar>,
  stage: { readonly width: number; readonly height: number },
  extra: { readonly framing?: ClipFraming; readonly opacity?: number } = {},
): TitlePackPiece {
  const normalized = normalizeTemplateProps('shape', 1, props);
  layoutTemplate('shape', normalized, stage);
  return {
    role,
    templateId: 'shape',
    props,
    ...(extra.framing ? { framing: extra.framing } : {}),
    ...(extra.opacity !== undefined && extra.opacity < 100 ? { opacity: extra.opacity } : {}),
  };
}

function lineCount(text: string): number {
  return text.split('\n').length;
}

function blockHeightPct(
  text: string,
  sizePct: number,
  lineHeightPct: number,
  stage: { readonly width: number; readonly height: number },
): number {
  const short = Math.min(stage.width, stage.height);
  const px = (sizePct / 100) * short;
  const lines = lineCount(text);
  const kh = hasKhmer(text);
  const above = px * (kh ? 1.2 : 0.85);
  const below = px * (kh ? 0.6 : 0.28);
  const lh = (px * lineHeightPct) / 100;
  return ((above + (lines - 1) * lh + below) / stage.height) * 100;
}

/**
 * Fits a text block cleanly inside `maxWidthPx` by wrapping phrases first and stepping size down
 * gently only when needed (never below `minSizePct`, never rewriting a single character).
 */
function fitWrappedText(
  text: string,
  style: Pick<FreeTitleProps, 'font' | 'weight' | 'size' | 'letterSpacing'>,
  minSizePct: number,
  maxLines: number,
  maxWidthPx: number,
  stage: { readonly width: number; readonly height: number },
): { readonly text: string; readonly size: number; readonly widthPct: number } {
  for (
    let size = style.size;
    size >= minSizePct - 0.01;
    size = Math.round((size - 0.5) * 10) / 10
  ) {
    const candidateStyle = { ...style, size: Math.max(minSizePct, size) };
    const wrapped = wrapTitlePackText(text, maxWidthPx, (line) =>
      measureTitleText(line, candidateStyle, stage),
    );
    const lines = wrapped.split('\n');
    const widest = Math.max(...lines.map((l) => measureTitleText(l, candidateStyle, stage)));
    if (lines.length <= maxLines && widest <= maxWidthPx) {
      return {
        text: wrapped,
        size: candidateStyle.size,
        widthPct: Math.round((widest / stage.width) * 1000) / 10,
      };
    }
  }
  const fallbackStyle = { ...style, size: minSizePct };
  const wrapped = wrapTitlePackText(text, maxWidthPx, (line) =>
    measureTitleText(line, fallbackStyle, stage),
  );
  const widest = Math.max(
    ...wrapped.split('\n').map((l) => measureTitleText(l, fallbackStyle, stage)),
  );
  if (widest > maxWidthPx * 1.05) {
    reject('This title is too wide for the stage; shorten it slightly.');
  }
  return {
    text: wrapped,
    size: minSizePct,
    widthPct: Math.round((widest / stage.width) * 1000) / 10,
  };
}

/**
 * Generates an atomic, validated set of native `free_text` + `shape` clips representing one of the
 * three approved v3 bilingual title compositions. Caller groups them with `makeGroup`.
 */
export function planTitlePackLayout(
  input: TitlePackInput,
  stage: { readonly width: number; readonly height: number },
): TitlePackLayout {
  if (!isTitlePackId(input.packId)) {
    reject(`Unknown title pack "${String(input.packId)}"`);
  }
  if (
    input.durationSeconds !== undefined &&
    (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0)
  ) {
    reject('Duration must be a finite positive number.');
  }
  const tone: TitlePackTone = input.tone ?? 'light_text';
  if (!(TITLE_PACK_TONES as readonly string[]).includes(tone)) {
    reject(`Title pack tone must be one of ${TITLE_PACK_TONES.join(', ')}`);
  }
  const dark = tone === 'light_text';
  const portrait = stage.height > stage.width;
  const primary = cleanOptional(input.primaryText, 'Primary text');
  const secondary = cleanOptional(input.secondaryText, 'Secondary text');
  const eyebrow = cleanOptional(input.eyebrow, 'Label');
  const badge = cleanOptional(input.badge, 'Badge');
  const footer = cleanOptional(input.footer, 'Footer');

  if (!primary && !secondary) {
    reject('Enter at least one line of title text.');
  }

  // Soft shadow on light-text polarity helps crisp legibility over foliage and busy highlights.
  const shadow = dark;
  const pieces: TitlePackPiece[] = [];
  const round1 = (v: number) => Math.round(v * 10) / 10;

  if (input.packId === 'sela_opener') {
    const ink = dark ? 'F7F3EA' : '181612';
    const sub = dark ? 'ECE4D4' : '242019';
    const stone = dark ? 'D6C5A7' : '3E3324';
    const cy = portrait ? 44 : 47;
    const maxW = stage.width * (portrait ? 0.8 : 0.78);
    const hasBothLanguages = Boolean(primary && secondary);

    const heroFitted = primary
      ? fitWrappedText(
          primary,
          { font: 'serif', weight: 'bold', size: portrait ? 8.6 : 11.8, letterSpacing: 0 },
          4.5,
          3,
          maxW,
          stage,
        )
      : null;
    const subFitted = secondary
      ? fitWrappedText(
          secondary,
          {
            font: 'serif',
            weight: 'regular',
            size: portrait ? 3.5 : 3.6,
            letterSpacing: portrait ? 7 : 16,
          },
          3.0,
          2,
          maxW,
          stage,
        )
      : null;

    // Symmetrical center position adjusted cleanly when one language is absent.
    const heroY = heroFitted ? (hasBothLanguages ? cy - (portrait ? 4 : 5) : cy) : cy;
    const heroH = heroFitted ? blockHeightPct(heroFitted.text, heroFitted.size, 145, stage) : 0;

    // Optional act / eyebrow marker with symmetrical flanking hairlines (collapsed when empty).
    if (eyebrow) {
      const actSize = portrait ? 3.8 : 3.5;
      const actFitted = fitWrappedText(
        eyebrow,
        { font: 'serif', weight: 'regular', size: actSize, letterSpacing: 0 },
        3.0,
        1,
        maxW * 0.65,
        stage,
      );
      const topAnchor = heroFitted ? heroY - heroH / 2 : cy - (portrait ? 4 : 5);
      const actY = round1(Math.max(13, topAnchor - (portrait ? 5.2 : 7.5)));
      const halfTextPct = actFitted.widthPct / 2;
      const gapPct = portrait ? 2.4 : 1.8;
      const armPct = portrait ? 4.8 : 3.8;
      if (50 - halfTextPct - gapPct - armPct >= (portrait ? 7 : 6)) {
        pieces.push(
          shapePiece(
            'act-rule-left',
            {
              shape: 'line',
              x: round1(50 - halfTextPct - gapPct - armPct),
              y: actY,
              toX: round1(50 - halfTextPct - gapPct),
              toY: actY,
              thickness: 0.2,
              color: stone,
              shadow,
            },
            stage,
            { opacity: 82 },
          ),
          shapePiece(
            'act-rule-right',
            {
              shape: 'line',
              x: round1(50 + halfTextPct + gapPct),
              y: actY,
              toX: round1(50 + halfTextPct + gapPct + armPct),
              toY: actY,
              thickness: 0.2,
              color: stone,
              shadow,
            },
            stage,
            { opacity: 82 },
          ),
        );
      }
      pieces.push(
        textPiece(
          'act',
          actFitted.text,
          {
            font: 'serif',
            weight: 'regular',
            size: actFitted.size,
            x: 50,
            y: actY,
            align: 'center',
            color: stone,
            letterSpacing: 0,
            lineHeight: 135,
            shadow,
          },
          undefined,
          stage,
        ),
      );
    }

    if (heroFitted) {
      pieces.push(
        textPiece(
          'primary',
          heroFitted.text,
          {
            font: 'serif',
            weight: 'bold',
            size: heroFitted.size,
            x: 50,
            y: heroY,
            align: 'center',
            color: ink,
            letterSpacing: 0,
            lineHeight: 145,
            shadow,
          },
          'words_fade',
          stage,
        ),
      );
    }

    // Center divider ornament (flanking hairlines + 45° diamond) ONLY when BOTH languages exist.
    // Missing either language collapses the ornament cleanly so zero dangling rules remain.
    if (heroFitted && subFitted) {
      const midY = round1(heroY + heroH / 2 + (portrait ? 2.6 : 4.2));
      const armPct = portrait ? 13 : 12;
      const gapPct = portrait ? 2.0 : 1.1;
      pieces.push(
        shapePiece(
          'divider-left',
          {
            shape: 'line',
            x: round1(50 - gapPct - armPct),
            y: midY,
            toX: round1(50 - gapPct),
            toY: midY,
            thickness: 0.2,
            color: stone,
            shadow,
            motion: 'draw',
          },
          stage,
          { opacity: 84 },
        ),
        shapePiece(
          'divider-right',
          {
            shape: 'line',
            x: round1(50 + gapPct),
            y: midY,
            toX: round1(50 + gapPct + armPct),
            toY: midY,
            thickness: 0.2,
            color: stone,
            shadow,
            motion: 'draw',
          },
          stage,
          { opacity: 84 },
        ),
        shapePiece(
          'divider-diamond',
          {
            shape: 'rectangle',
            x: 50,
            y: midY,
            width: 1.0,
            height: 1.0,
            filled: true,
            outline: 0,
            round: 0,
            color: stone,
            shadow,
          },
          stage,
          { framing: { mode: 'fit', zoom: 1, x: 0, y: 0, angle: 45 } },
        ),
      );
      pieces.push(
        textPiece(
          'secondary',
          subFitted.text,
          {
            font: 'serif',
            weight: 'regular',
            size: subFitted.size,
            x: 50,
            y: round1(midY + (portrait ? 4.4 : 6.6)),
            align: 'center',
            color: sub,
            letterSpacing: portrait ? 7 : 16,
            lineHeight: 140,
            shadow,
          },
          undefined,
          stage,
        ),
      );
    } else if (subFitted) {
      // Single-language English fallback: centered cleanly with no dangling divider ornament.
      pieces.push(
        textPiece(
          'secondary',
          subFitted.text,
          {
            font: 'serif',
            weight: 'regular',
            size: Math.max(subFitted.size, portrait ? 4.2 : 4.8),
            x: 50,
            y: cy,
            align: 'center',
            color: ink,
            letterSpacing: portrait ? 7 : 14,
            lineHeight: 140,
            shadow,
          },
          'words_fade',
          stage,
        ),
      );
    }

    // Optional footer inside 9:16 Reels bottom safe area (`77%` clears bottom 18%!).
    if (footer) {
      pieces.push(
        textPiece(
          'footer',
          footer,
          {
            font: 'sans',
            weight: 'bold',
            size: portrait ? 3.3 : 3.1,
            x: 50,
            y: portrait ? 77 : 87,
            align: 'center',
            color: stone,
            letterSpacing: 16,
            lineHeight: 130,
            shadow,
          },
          undefined,
          stage,
        ),
      );
    }

    return { packId: input.packId, groupName: TITLE_PACK_DEFAULTS.sela_opener.groupName, pieces };
  }

  if (input.packId === 'broadsheet_news') {
    const ink = dark ? 'F6F5F0' : '121412';
    const sub = dark ? 'E6E5DE' : '1E211E';
    const accent = dark ? 'D3EF8D' : '171916';
    const accentFg = dark ? '171916' : 'F3F4ED';
    // Respect 9:16 Reels right UI rail (left 7.8%, right 14%); balance 16:9 headline line lengths.
    const mx = portrait ? 7.8 : 7.2;
    const maxW = stage.width * (portrait ? 0.78 : 0.62);
    const short = Math.min(stage.width, stage.height);

    const hasHeader = Boolean(badge || eyebrow);
    const topY = portrait ? 28 : 24;
    let cursorY = topY;

    // Optional index pill + eyebrow (NO hairline rule — rules reserved strictly for Sela!).
    if (hasHeader) {
      const headerY = round1(cursorY + 2.4);
      let labelX = mx;
      if (badge) {
        const bSize = 3.2;
        const bW = Math.max(
          measureTitleText(
            badge,
            { font: 'sans', weight: 'heavy', size: bSize, letterSpacing: 2 },
            stage,
          ),
          (short * 5.2) / 100,
        );
        const pillWPct = round1(((bW + short * 0.026) / stage.width) * 100);
        const pillWShort = round1((pillWPct / 100) * (stage.width / short) * 100);
        const pillHShort = 5.4;
        const pillCx = round1(mx + pillWPct / 2);
        pieces.push(
          shapePiece(
            'badge-pill',
            {
              shape: 'rectangle',
              x: pillCx,
              y: headerY,
              width: pillWShort,
              height: pillHShort,
              round: 28,
              filled: true,
              outline: 0,
              color: accent,
              shadow: false,
              motion: 'open_right',
            },
            stage,
          ),
          textPiece(
            'badge',
            badge,
            {
              font: 'sans',
              weight: 'heavy',
              size: bSize,
              x: pillCx,
              y: headerY,
              align: 'center',
              color: accentFg,
              letterSpacing: 2,
              lineHeight: 110,
              shadow: false,
            },
            undefined,
            stage,
          ),
        );
        labelX = round1(mx + pillWPct + (portrait ? 2.6 : 1.6));
      }
      if (eyebrow) {
        pieces.push(
          textPiece(
            'eyebrow',
            eyebrow,
            {
              font: 'sans',
              weight: 'bold',
              size: 3.3,
              x: labelX,
              y: headerY,
              align: 'left',
              color: sub,
              letterSpacing: 8,
              lineHeight: 120,
              shadow,
            },
            'words_fade',
            stage,
          ),
        );
      }
      cursorY = round1(cursorY + (portrait ? 6.2 : 9.2));
    }

    // Primary bold headline (phrase-aware wrapping keeps PHNOM PENH together!)
    const heroFitted = primary
      ? fitWrappedText(
          primary,
          { font: 'sans', weight: 'heavy', size: portrait ? 7.6 : 10.2, letterSpacing: -1 },
          4.2,
          4,
          maxW,
          stage,
        )
      : null;

    if (heroFitted) {
      const hPct = blockHeightPct(heroFitted.text, heroFitted.size, 114, stage);
      const centerY = round1(cursorY + hPct / 2 + (portrait ? 1.0 : 1.6));
      pieces.push(
        textPiece(
          'primary',
          heroFitted.text,
          {
            font: 'sans',
            weight: 'heavy',
            size: heroFitted.size,
            x: mx,
            y: centerY,
            align: 'left',
            color: ink,
            letterSpacing: -1,
            lineHeight: 114,
            shadow,
          },
          'lines_rise',
          stage,
        ),
      );
      cursorY = round1(centerY + hPct / 2 + (portrait ? 2.8 : 4.2));
    }

    // Secondary Khmer / counterpart line — NO hairline rule, collapses cleanly when missing!
    if (secondary) {
      const subFitted = fitWrappedText(
        secondary,
        {
          font: 'sans',
          weight: 'bold',
          size: portrait ? 5.2 : 5.8,
          letterSpacing: 0,
        },
        3.5,
        4,
        maxW,
        stage,
      );
      const sLH = hasKhmer(subFitted.text) ? 148 : 128;
      const sPct = blockHeightPct(subFitted.text, subFitted.size, sLH, stage);
      const subCenterY = round1(cursorY + sPct / 2);
      pieces.push(
        textPiece(
          'secondary',
          subFitted.text,
          {
            font: 'sans',
            weight: 'bold',
            size: subFitted.size,
            x: mx,
            y: subCenterY,
            align: 'left',
            color: heroFitted ? ink : ink,
            letterSpacing: 0,
            lineHeight: sLH,
            shadow,
          },
          'lines_rise',
          stage,
        ),
      );
    }

    return {
      packId: input.packId,
      groupName: TITLE_PACK_DEFAULTS.broadsheet_news.groupName,
      pieces,
    };
  }

  // 07 Still Water Documentary — asymmetrical, calm serif, ZERO hairline rules!
  const ink = dark ? 'F5F3ED' : '161815';
  const sub = dark ? 'DFDAD0' : '232621';
  const mx = portrait ? 7.8 : 7.2;
  const maxW = stage.width * (portrait ? 0.78 : 0.72);

  const heroFitted = primary
    ? fitWrappedText(
        primary,
        { font: 'serif', weight: 'regular', size: portrait ? 8.2 : 10.6, letterSpacing: 0 },
        4.2,
        3,
        maxW,
        stage,
      )
    : null;
  const subFitted = secondary
    ? fitWrappedText(
        secondary,
        { font: 'serif', weight: 'regular', size: portrait ? 4.6 : 4.8, letterSpacing: 2 },
        3.2,
        2,
        maxW,
        stage,
      )
    : null;

  const anchorY = portrait ? 64 : 64;
  if (heroFitted) {
    const hPct = blockHeightPct(heroFitted.text, heroFitted.size, 145, stage);
    const heroY = subFitted ? round1(anchorY - (portrait ? 2.4 : 3.2)) : anchorY;
    pieces.push(
      textPiece(
        'primary',
        heroFitted.text,
        {
          font: 'serif',
          weight: 'regular',
          size: heroFitted.size,
          x: mx,
          y: heroY,
          align: 'left',
          color: ink,
          letterSpacing: 0,
          lineHeight: 145,
          shadow,
        },
        'lines_rise',
        stage,
      ),
    );
    if (subFitted) {
      const sPct = blockHeightPct(subFitted.text, subFitted.size, 130, stage);
      pieces.push(
        textPiece(
          'secondary',
          subFitted.text,
          {
            font: 'serif',
            weight: 'regular',
            size: subFitted.size,
            x: mx,
            y: round1(heroY + hPct / 2 + sPct / 2 + (portrait ? 0.8 : 1.8)),
            align: 'left',
            color: sub,
            letterSpacing: 2,
            lineHeight: 130,
            shadow,
          },
          undefined,
          stage,
        ),
      );
    }
  } else if (subFitted) {
    pieces.push(
      textPiece(
        'secondary',
        subFitted.text,
        {
          font: 'serif',
          weight: 'regular',
          size: Math.max(subFitted.size, portrait ? 5.6 : 6.4),
          x: mx,
          y: anchorY,
          align: 'left',
          color: ink,
          letterSpacing: 2,
          lineHeight: 130,
          shadow,
        },
        'lines_rise',
        stage,
      ),
    );
  }

  // Quiet asymmetrical metadata counterweight (top-left on 9:16; opposite lower-right on 16:9).
  if (eyebrow) {
    const metaSize = portrait ? 3.8 : 3.3;
    const metaY = portrait
      ? 14
      : heroFitted && subFitted
        ? round1(
            anchorY -
              (portrait ? 2.4 : 3.2) +
              blockHeightPct(heroFitted.text, heroFitted.size, 145, stage) / 2 +
              blockHeightPct(subFitted.text, subFitted.size, 130, stage) / 2 +
              1.8,
          )
        : anchorY;
    pieces.push(
      textPiece(
        'meta',
        eyebrow,
        {
          font: 'sans',
          weight: 'bold',
          size: metaSize,
          x: portrait ? mx : round1(100 - mx),
          y: Math.min(89, metaY),
          align: portrait ? 'left' : 'right',
          color: sub,
          letterSpacing: 7,
          lineHeight: 130,
          shadow,
        },
        undefined,
        stage,
      ),
    );
  }

  return {
    packId: input.packId,
    groupName: TITLE_PACK_DEFAULTS.still_water_opener.groupName,
    pieces,
  };
}

/** Convenience look record holding only an opacity change for title-pack pieces. */
export function opacityLook(opacity: number) {
  return { ...DEFAULT_LOOK, opacity: Math.max(0, Math.min(100, Math.round(opacity))) };
}
