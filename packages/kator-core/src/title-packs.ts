import type { ClipFraming, SafeScalar, TemplateId } from '@kator/contracts';
import { DEFAULT_LOOK } from './reel.js';
import {
  FREE_TITLE_DEFAULTS,
  freeTitleTextProblem,
  type FreeTitleProps,
  type TitleTextMotion,
} from './free-title.js';
import { layoutTemplate, normalizeTemplateProps, type TemplateMotion } from './templates.js';
import {
  fontRuns,
  isCaptionJoiner,
  isKhmerCodePoint,
  measureText,
  splitWords,
} from './text-runs.js';
import { TITLE_FONTS } from './title-fonts.js';
import { CoreValidationError } from './timing.js';

/**
 * Editable bilingual title packs (Wave 1 / PR B + Wave 2 + Lower Thirds):
 * Nine owner-approved compositions built purely from existing native clips
 * (`free_text` + `shape` + `group`). Zero new schema, renderer, or runtime abstractions.
 *
 * - `broadsheet_news` (04): bold editorial sans, index pill + label, NO hairline rules.
 * - `broadsheet_correspondent` (LT-02): stepped newsroom tabs (pill on 16:9, plain place on 9:16), >= 20px KM->EN gap, full-width fade.
 * - `sela_opener` (01): symmetrical Khmer-first serif, hairline rules + rotated diamond.
 * - `sela_verse` (02): symmetrical Khmer-first proverb/epigraph, at most ONE fine rule above attribution.
 * - `sela_artist_credit` (03): text-fitted matte plate, strong role typography, restrained shadow, single inner Sela rule.
 * - `still_water_opener` (07): quiet asymmetrical documentary serif, NO hairline rules.
 * - `still_water_location` (08): prominent serif place name + one optional metadata line, NO dash or rules.
 * - `still_water_interview` (LT-01): bare floating serif documentary name/role (scrim OFF by default, bold role), full-width fade.
 * - `quiet_speaker` (LT-03): monochrome slim capsule (1-row 16:9 / stacked 9:16), balanced padding, matched separator dots, full-width fade.
 *
 * Prototype limitations vs scratch `libass` explorations:
 * - No `\clip` baseline wipe or per-piece `delaySeconds` (lower thirds use simultaneous full-width 0.25s fades).
 * - No dual-layer ambient shadow, frosted blur, or gradient scrims (uses native `free_text` / `shape` `shadow: true`).
 * - No bundled Medium (500) font; `still_water_interview` role uses `weight: 'bold'` (`Inter SemiBold` 600 / `Noto Sans Khmer Bold` 700).
 * - Polarity (`light_text` / `dark_text`) is chosen by the author, not auto-detected from footage.
 */
export const TITLE_PACK_IDS = [
  'broadsheet_news',
  'broadsheet_correspondent',
  'sela_opener',
  'sela_verse',
  'sela_artist_credit',
  'still_water_opener',
  'still_water_location',
  'still_water_interview',
  'quiet_speaker',
] as const;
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
  sela_verse: {
    groupName: 'Sela Verse',
    primaryText: 'ទឹកហូរមិនដែលត្រឡប់ក្រោយ។',
    secondaryText: 'Flowing water never returns.',
    eyebrow: '',
    badge: '',
    footer: 'សុភាសិតខ្មែរ',
    durationSeconds: 4.5,
  },
  sela_artist_credit: {
    groupName: 'Sela Artist Credit',
    primaryText: 'សុខា ចាន់',
    secondaryText: 'ជាងចម្លាក់ថ្ម · SIEM REAP',
    eyebrow: '',
    badge: '',
    footer: '',
    durationSeconds: 4,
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
  still_water_location: {
    groupName: 'Still Water Location',
    primaryText: 'កំពង់ឆ្នាំង',
    secondaryText: 'Kampong Chhnang · ២០២៦',
    eyebrow: '',
    badge: '',
    footer: '',
    durationSeconds: 4,
  },
  still_water_interview: {
    groupName: 'Still Water Interview',
    primaryText: 'សុភា ចាន់ធី',
    secondaryText: 'Sophea Chanthy',
    eyebrow: 'អ្នកស្រាវជ្រាវជីវវិទ្យាទន្លេ · Tonle Sap Researcher',
    badge: '',
    footer: '',
    durationSeconds: 4,
  },
  broadsheet_correspondent: {
    groupName: 'Broadsheet Correspondent',
    primaryText: 'កែវ វិសាល',
    secondaryText: 'Keo Visal',
    eyebrow: 'អ្នកឆ្លើយឆ្លងព័ត៌មាន · Correspondent',
    badge: 'ភ្នំពេញ · PHNOM PENH',
    footer: '',
    durationSeconds: 4,
  },
  quiet_speaker: {
    groupName: 'Quiet Speaker',
    primaryText: 'វណ្ណៈ រតនា',
    secondaryText: 'នាយកកម្មវិធី · Program Director',
    eyebrow: '',
    badge: '',
    footer: '',
    durationSeconds: 4,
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
  'មិនដែល',
]);

/** Standalone separator tokens that bind to the next unit so they never dangle at EOL. */
const SEPARATOR_TOKENS = new Set(['·', '•', '|', '/']);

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

    // Bind Khmer leading connectors/prepositions and standalone separator dots to the following unit
    // so lines never end with an orphaned connector or trailing `·`.
    while (
      next < raw.length &&
      (KHMER_LEADING_CONNECTORS.has(normalizedToken(chunk)) ||
        SEPARATOR_TOKENS.has(normalizedToken(chunk)))
    ) {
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
 * When `balance` is true, avoids lonely 1-unit trailing orphans on 2-line wraps by pulling the
 * preceding semantic unit down when it fits within `maxWidthPx`.
 */
export function wrapTitlePackText(
  text: string,
  maxWidthPx: number,
  measure: (candidate: string) => number,
  options?: { readonly balance?: boolean | undefined },
): string {
  const balance = options?.balance ?? false;
  const outLines: string[] = [];
  for (const typed of text.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = typed.replace(/\s+/g, ' ').trim();
    if (!trimmed) {
      // Preserve explicit interior blank lines (outer blanks are stripped by cleanOptional).
      outLines.push('');
      continue;
    }
    const units = phraseUnits(trimmed);
    const wrappedLines: string[] = [];
    let current = '';
    const lineUnitCounts: number[] = [];
    let currentUnits: string[] = [];
    for (const unit of units) {
      const candidate = (current + unit).trimEnd();
      if (!current) {
        if (measure(candidate) <= maxWidthPx) {
          current = unit;
          currentUnits = [unit];
        } else {
          // Whole phrase wider than line: split by raw words as last resort (never drop text).
          for (const word of splitWords(unit)) {
            const sub = (current + word).trimEnd();
            if (current && measure(sub) > maxWidthPx) {
              wrappedLines.push(current.trimEnd());
              lineUnitCounts.push(currentUnits.length);
              current = word;
              currentUnits = [word];
            } else {
              current += word;
              currentUnits.push(word);
            }
          }
        }
      } else if (measure(candidate) <= maxWidthPx) {
        current += unit;
        currentUnits.push(unit);
      } else {
        wrappedLines.push(current.trimEnd());
        lineUnitCounts.push(currentUnits.length);
        if (measure(unit.trimEnd()) <= maxWidthPx) {
          current = unit;
          currentUnits = [unit];
        } else {
          current = '';
          currentUnits = [];
          for (const word of splitWords(unit)) {
            const sub = (current + word).trimEnd();
            if (current && measure(sub) > maxWidthPx) {
              wrappedLines.push(current.trimEnd());
              lineUnitCounts.push(currentUnits.length);
              current = word;
              currentUnits = [word];
            } else {
              current += word;
              currentUnits.push(word);
            }
          }
        }
      }
    }
    if (current.trimEnd()) {
      wrappedLines.push(current.trimEnd());
      lineUnitCounts.push(currentUnits.length);
    }

    // Rebalance lonely trailing orphan on a 2-line wrap without touching any authored character:
    // - For Khmer-without-spaces (e.g. `ទឹកហូរ` / `មិនដែលត្រឡប់ក្រោយ។`), pull the preceding
    //   semantic unit down when line 2 is a single short unit (`w1 < w0 * 0.50`).
    // - For space-separated names/lines (e.g. `សាស្ត្រាចារ្យ បណ្ឌិត` / `សុខា មុនីរ័ត្ន`), avoid a
    //   lonely single-word trailing line even when `Intl.Segmenter` split that Khmer word internally.
    if (balance && wrappedLines.length === 2 && measure(trimmed) > maxWidthPx) {
      const w0 = measure(wrappedLines[0]!);
      const w1 = measure(wrappedLines[1]!);
      const hasSpaces = /\s/.test(trimmed);
      if (!hasSpaces && units.length >= 3 && lineUnitCounts[1] === 1 && w1 < w0 * 0.5) {
        const lastIdx = units.length - 1;
        const firstLine = units
          .slice(0, lastIdx - 1)
          .join('')
          .trimEnd();
        const secondLine = units
          .slice(lastIdx - 1)
          .join('')
          .trimEnd();
        if (firstLine && measure(firstLine) <= maxWidthPx && measure(secondLine) <= maxWidthPx) {
          outLines.push(firstLine, secondLine);
          continue;
        }
      } else if (hasSpaces && w1 < w0 * 0.45) {
        const line1Words = wrappedLines[0]!.split(' ');
        const line2Words = wrappedLines[1]!.split(' ');
        if (line2Words.length === 1 && line1Words.length >= 2) {
          const moved = line1Words.pop()!;
          const firstLine = line1Words.join(' ');
          const secondLine = `${moved} ${wrappedLines[1]!}`;
          if (measure(firstLine) <= maxWidthPx && measure(secondLine) <= maxWidthPx) {
            outLines.push(firstLine, secondLine);
            continue;
          }
        }
      }
    }
    outLines.push(...wrappedLines);
  }
  return outLines.join('\n');
}

/**
 * Empirically measured horizontal extra-width estimate (in ems) for side-extending Khmer coeng
 * subscripts in the bundled OFL fonts (`NotoSerifKhmer` & `NotoSansKhmer`, Regular & Bold).
 * Source: FFmpeg/libass glyph-box probes of `ក\u17D2Xក` vs `កក` for all 35 Khmer consonants
 * (U+1780..U+17A2) plus compound words (`សាស្ត្រាចារ្យ`). This is a conservative width estimate,
 * NOT full HarfBuzz shaping. Used only where `shapedKhmer` is set (`sela_artist_credit` and the
 * three lower thirds) so no other title pack's line breaks change.
 */
const KHMER_COENG_EXTRA_EM: ReadonlyMap<number, number> = new Map([
  [0x1783, 0.32], // ឃ
  [0x1788, 0.3], // ឈ
  [0x178d, 0.35], // ឍ
  [0x178e, 0.16], // ណ
  [0x178f, 0.16], // ត
  [0x1794, 0.35], // ប
  [0x1799, 0.35], // យ
  [0x179a, 0.36], // រ
  [0x179e, 0.35], // ឞ
  [0x179f, 0.36], // ស
  [0x17a1, 0.38], // ឡ
]);

const COENG = 0x17d2;

/**
 * Split vowels are drawn as separate glyphs around the consonant, so their nominal advance is wrong
 * (zero for `ើ`, about double for the rest). HarfBuzz widths in all four bundled Khmer fonts match
 * this many `េ` (U+17C1) advances to within 0.07 em.
 */
const KHMER_PRE_VOWEL = 0x17c1;
const KHMER_SPLIT_VOWEL_PARTS: ReadonlyMap<number, number> = new Map([
  [0x17be, 1], // ើ
  [0x17bf, 2], // ឿ
  [0x17c0, 2], // ៀ
  [0x17c4, 2], // ោ
  [0x17c5, 2], // ៅ
]);

function measureShapedKhmerEms(
  text: string,
  advance: (codePoint: number, khmer: boolean) => number,
): number {
  let width = 0;
  let afterCoeng = false;
  let hasCoengRo = false;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (isCaptionJoiner(code)) continue;
    if (code === COENG) {
      afterCoeng = true;
      continue;
    }
    if (afterCoeng) {
      if (code === 0x179a) {
        if (!hasCoengRo) {
          width += 0.36;
          hasCoengRo = true;
        }
      } else {
        width += KHMER_COENG_EXTRA_EM.get(code) ?? 0;
      }
      afterCoeng = false;
    } else {
      hasCoengRo = false;
      const vowelParts = KHMER_SPLIT_VOWEL_PARTS.get(code);
      width +=
        vowelParts === undefined
          ? advance(code, isKhmerCodePoint(code))
          : vowelParts * advance(KHMER_PRE_VOWEL, true);
    }
  }
  return width;
}

function measureTitleText(
  text: string,
  style: Pick<FreeTitleProps, 'font' | 'weight' | 'size' | 'letterSpacing'>,
  stage: { readonly width: number; readonly height: number },
  shapedKhmer = false,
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
  const measureFn = shapedKhmer ? measureShapedKhmerEms : measureText;
  const ems = measureFn(text, (code, khmer) =>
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
  options?: { readonly balance?: boolean | undefined; readonly shapedKhmer?: boolean | undefined },
): { readonly text: string; readonly size: number; readonly widthPct: number } {
  const shapedKhmer = options?.shapedKhmer ?? false;
  for (
    let size = style.size;
    size >= minSizePct - 0.01;
    size = Math.round((size - 0.5) * 10) / 10
  ) {
    const candidateStyle = { ...style, size: Math.max(minSizePct, size) };
    const wrapped = wrapTitlePackText(
      text,
      maxWidthPx,
      (line) => measureTitleText(line, candidateStyle, stage, shapedKhmer),
      options,
    );
    const lines = wrapped.split('\n');
    const widest = Math.max(
      ...lines.map((l) => measureTitleText(l, candidateStyle, stage, shapedKhmer)),
    );
    if (lines.length <= maxLines && widest <= maxWidthPx) {
      return {
        text: wrapped,
        size: candidateStyle.size,
        widthPct: Math.round((widest / stage.width) * 1000) / 10,
      };
    }
  }
  const fallbackStyle = { ...style, size: minSizePct };
  const wrapped = wrapTitlePackText(
    text,
    maxWidthPx,
    (line) => measureTitleText(line, fallbackStyle, stage, shapedKhmer),
    options,
  );
  const widest = Math.max(
    ...wrapped.split('\n').map((l) => measureTitleText(l, fallbackStyle, stage, shapedKhmer)),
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
 * Exact `free_text` vertical metrics around `style.y` (in stage pixels) matching
 * `layoutFreeTitle`'s baseline placement so fitted plates align tightly with Khmer and Latin ink.
 */
function textBlockMetricsPx(
  text: string,
  sizePct: number,
  lineHeightPct: number,
  stage: { readonly width: number; readonly height: number },
): {
  readonly height: number;
  readonly topOffsetFromCenter: number;
  readonly bottomOffsetFromCenter: number;
} {
  const short = Math.min(stage.width, stage.height);
  const px = (sizePct / 100) * short;
  const lines = lineCount(text);
  const kh = hasKhmer(text);
  const above = px * (kh ? 1.12 : 0.85);
  const below = px * (kh ? 0.54 : 0.26);
  const lh = (px * lineHeightPct) / 100;
  const halfSpan = ((lines - 1) * lh) / 2;
  const topOffsetFromCenter = -halfSpan + px * 0.36 - above;
  const bottomOffsetFromCenter = halfSpan + px * 0.36 + below;
  return {
    height: bottomOffsetFromCenter - topOffsetFromCenter,
    topOffsetFromCenter,
    bottomOffsetFromCenter,
  };
}

interface LowerThirdContext {
  readonly primary: string | undefined;
  readonly secondary: string | undefined;
  readonly eyebrow: string | undefined;
  readonly badge: string | undefined;
  readonly dark: boolean;
  readonly shadow: boolean;
  readonly portrait: boolean;
  readonly stage: { readonly width: number; readonly height: number };
}

const ltRound1 = (v: number) => Math.round(v * 10) / 10;

function widestLinePx(
  text: string,
  style: Pick<FreeTitleProps, 'font' | 'weight' | 'size' | 'letterSpacing'>,
  stage: { readonly width: number; readonly height: number },
  shapedKhmer = false,
): number {
  return Math.max(
    ...text.split('\n').map((line) => measureTitleText(line, style, stage, shapedKhmer)),
  );
}

function splitByDot(raw: string | undefined, maxParts = 3): string[] {
  if (!raw) return [];
  const parts = raw
    .split(/\s*·\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= maxParts) return parts;
  return [...parts.slice(0, maxParts - 1), parts.slice(maxParts - 1).join(' · ')];
}

function rectBoxPiece(
  role: string,
  leftPx: number,
  topPx: number,
  widthPx: number,
  heightPx: number,
  opts: {
    readonly color: string;
    readonly round: number;
    readonly shadow: boolean;
    readonly opacity?: number | undefined;
  },
  stage: { readonly width: number; readonly height: number },
): TitlePackPiece {
  const short = Math.min(stage.width, stage.height);
  return shapePiece(
    role,
    {
      shape: 'rectangle',
      x: ltRound1(((leftPx + widthPx / 2) / stage.width) * 100),
      y: ltRound1(((topPx + heightPx / 2) / stage.height) * 100),
      width: ltRound1((widthPx / short) * 100),
      height: ltRound1((heightPx / short) * 100),
      round: opts.round,
      filled: true,
      outline: 0,
      color: opts.color,
      shadow: opts.shadow,
    },
    stage,
    opts.opacity !== undefined ? { opacity: opts.opacity } : {},
  );
}

function placedTextPiece(
  role: string,
  text: string,
  xPx: number,
  centerYPx: number,
  style: Partial<FreeTitleProps>,
  stage: { readonly width: number; readonly height: number },
): TitlePackPiece {
  return textPiece(
    role,
    text,
    {
      ...style,
      x: ltRound1((xPx / stage.width) * 100),
      y: ltRound1((centerYPx / stage.height) * 100),
      align: 'left',
    },
    undefined,
    stage,
  );
}

function inlineDotPartsPieces(
  parts: readonly string[],
  opts: {
    readonly startX: number;
    readonly centerY: number;
    readonly roleSize: number;
    readonly dotGapPx: number;
    readonly dotW: number;
    readonly roleFg: string;
    readonly dotFg: string;
    readonly roleBaseIndex: number;
    readonly dotBaseIndex: number;
    readonly firstRoleName?: string | undefined;
    readonly shadow?: boolean | undefined;
  },
  stage: { readonly width: number; readonly height: number },
): TitlePackPiece[] {
  const out: TitlePackPiece[] = [];
  let cx = opts.startX;
  parts.forEach((part, idx) => {
    const pw = measureTitleText(
      part,
      { font: 'sans', weight: 'regular', size: opts.roleSize, letterSpacing: 0 },
      stage,
      true,
    );
    const roleName =
      idx === 0 && opts.firstRoleName
        ? opts.firstRoleName
        : 'role-' + String(opts.roleBaseIndex + idx);
    out.push(
      placedTextPiece(
        roleName,
        part,
        cx,
        opts.centerY,
        {
          font: 'sans',
          weight: 'regular',
          size: opts.roleSize,
          color: opts.roleFg,
          letterSpacing: 0,
          lineHeight: 130,
          shadow: Boolean(opts.shadow),
        },
        stage,
      ),
    );
    cx += pw;
    if (idx < parts.length - 1) {
      cx += opts.dotGapPx;
      out.push(
        placedTextPiece(
          'dot-' + String(opts.dotBaseIndex + idx),
          '·',
          cx,
          opts.centerY,
          {
            font: 'sans',
            weight: 'regular',
            size: opts.roleSize,
            color: opts.dotFg,
            letterSpacing: 0,
            lineHeight: 120,
            shadow: Boolean(opts.shadow),
          },
          stage,
        ),
      );
      cx += opts.dotW + opts.dotGapPx;
    }
  });
  return out;
}

/** LT-01 Documentary Interview (Still Water family): bare serif names + bold role, scrim OFF by default. */
function planStillWaterInterview(ctx: LowerThirdContext): TitlePackLayout {
  const { primary, secondary, eyebrow, dark, shadow, portrait, stage } = ctx;
  const ink = dark ? 'F7F4EC' : '161815';
  const enInk = dark ? 'E4DFD4' : '262924';
  const roleInk = dark ? 'DED9CE' : '2A2D28';
  const short = Math.min(stage.width, stage.height);
  const mxPx = (portrait ? 7.8 : 6.8) * (stage.width / 100);
  const maxW = stage.width * (portrait ? 0.74 : 0.72);
  const pieces: TitlePackPiece[] = [];

  const nameKm = primary
    ? fitWrappedText(
        primary,
        { font: 'serif', weight: 'regular', size: 5.8, letterSpacing: 0 },
        4.2,
        2,
        maxW,
        stage,
        { balance: true, shapedKhmer: true },
      )
    : null;
  const nameEn = secondary
    ? fitWrappedText(
        secondary,
        { font: 'serif', weight: 'regular', size: portrait ? 3.9 : 3.1, letterSpacing: 2 },
        portrait ? 3.6 : 3.0,
        2,
        maxW,
        stage,
      )
    : null;
  const role = eyebrow
    ? fitWrappedText(
        eyebrow,
        { font: 'sans', weight: 'bold', size: portrait ? 3.9 : 3.1, letterSpacing: 0 },
        portrait ? 3.6 : 3.0,
        3,
        maxW,
        stage,
        { shapedKhmer: true },
      )
    : null;

  const kmLH = 140;
  const enLH = 122;
  const roleLH = role && hasKhmer(role.text) ? 140 : 128;
  const kmM = nameKm ? textBlockMetricsPx(nameKm.text, nameKm.size, kmLH, stage) : null;
  const enM = nameEn ? textBlockMetricsPx(nameEn.text, nameEn.size, enLH, stage) : null;
  const roleM = role ? textBlockMetricsPx(role.text, role.size, roleLH, stage) : null;

  const gapKmEn = Math.round(short * (portrait ? 0.014 : 0.012));
  const gapToRole = Math.round(short * (portrait ? 0.016 : 0.015));
  const totalH =
    (kmM?.height ?? 0) +
    (kmM && enM ? gapKmEn : 0) +
    (enM?.height ?? 0) +
    ((kmM || enM) && roleM ? gapToRole : 0) +
    (roleM?.height ?? 0);
  let cursorPx = Math.max(
    stage.height * (portrait ? 0.12 : 0.08),
    stage.height * (portrait ? 0.79 : 0.875) - totalH,
  );

  if (nameKm && kmM) {
    const cy = cursorPx - kmM.topOffsetFromCenter;
    pieces.push(
      placedTextPiece(
        'primary',
        nameKm.text,
        mxPx,
        cy,
        {
          font: 'serif',
          weight: 'regular',
          size: nameKm.size,
          color: ink,
          letterSpacing: 0,
          lineHeight: kmLH,
          shadow,
        },
        stage,
      ),
    );
    cursorPx = cy + kmM.bottomOffsetFromCenter + (enM ? gapKmEn : gapToRole);
  }
  if (nameEn && enM) {
    const cy = cursorPx - enM.topOffsetFromCenter;
    pieces.push(
      placedTextPiece(
        'secondary',
        nameEn.text,
        mxPx,
        cy,
        {
          font: 'serif',
          weight: 'regular',
          size: nameEn.size,
          color: nameKm ? enInk : ink,
          letterSpacing: 2,
          lineHeight: enLH,
          shadow,
        },
        stage,
      ),
    );
    cursorPx = cy + enM.bottomOffsetFromCenter + gapToRole;
  }
  if (role && roleM) {
    const cy = cursorPx - roleM.topOffsetFromCenter;
    pieces.push(
      placedTextPiece(
        'role',
        role.text,
        mxPx,
        cy,
        {
          font: 'sans',
          weight: 'bold',
          size: role.size,
          color: nameKm || nameEn ? roleInk : ink,
          letterSpacing: 0,
          lineHeight: roleLH,
          shadow,
        },
        stage,
      ),
    );
  }
  return {
    packId: 'still_water_interview',
    groupName: TITLE_PACK_DEFAULTS.still_water_interview.groupName,
    pieces,
  };
}

/** LT-02 Newsroom Correspondent (Broadsheet family): pill on 16:9, plain place on 9:16, >=20px KM->EN gap. */
function planBroadsheetCorrespondent(ctx: LowerThirdContext): TitlePackLayout {
  const { primary, secondary, eyebrow, badge, dark, shadow, portrait, stage } = ctx;
  const short = Math.min(stage.width, stage.height);
  const mxPx = (portrait ? 7.8 : 6.8) * (stage.width / 100);
  const maxW = stage.width * (portrait ? 0.74 : 0.72);
  const pillBg = dark ? 'D3EF8D' : '171916';
  const pillFg = dark ? '171916' : 'F4F5EE';
  const placeFg = dark ? 'F4F5EE' : '171916';
  const dotFg = dark ? 'C4C9BC' : '555A52';
  const nameBg = dark ? 'F6F5F0' : '171916';
  const nameFg = dark ? '141614' : 'F5F6F1';
  const nameEnFg = dark ? '444842' : 'CBCFC5';
  const roleBg = dark ? '262A24' : 'F4F3EE';
  const roleFg = dark ? 'F0F2E9' : '171916';

  const placeParts = splitByDot(badge, 2);
  const placeKm = placeParts[0] ?? null;
  const placeEn = placeParts[1] ?? null;
  const placeSize = portrait ? 3.9 : 2.8;
  const placeEnSize = portrait ? 3.2 : 2.4;
  const nameSize = portrait ? 4.9 : 4.3;
  const nameEnSize = portrait ? 3.9 : 3.0;
  const roleSize = portrait ? 3.9 : 3.1;
  const gapY = Math.max(5, Math.round(short * 0.0065));
  const kmEnGapPx = Math.round(short * 0.022);
  const padXName = Math.round(short * 0.022);
  const padYName = Math.round(short * 0.0145);
  const padXRole = Math.round(short * 0.02);
  const padYRole = Math.round(short * 0.0125);

  const roleFitted = eyebrow
    ? fitWrappedText(
        eyebrow,
        { font: 'sans', weight: 'bold', size: roleSize, letterSpacing: 0 },
        portrait ? 3.5 : 3.0,
        3,
        maxW - 2 * padXRole,
        stage,
        { shapedKhmer: true },
      )
    : null;
  const roleLH = roleFitted && hasKhmer(roleFitted.text) ? 136 : 126;
  const roleM = roleFitted
    ? textBlockMetricsPx(roleFitted.text, roleFitted.size, roleLH, stage)
    : null;
  const roleW = roleFitted
    ? widestLinePx(
        roleFitted.text,
        { font: 'sans', weight: 'bold', size: roleFitted.size, letterSpacing: 0 },
        stage,
        true,
      )
    : 0;

  const kmFitted = primary
    ? fitWrappedText(
        primary,
        { font: 'sans', weight: 'bold', size: nameSize, letterSpacing: 0 },
        3.8,
        2,
        maxW - 2 * padXName,
        stage,
        { balance: true, shapedKhmer: true },
      )
    : null;
  const enFitted = secondary
    ? fitWrappedText(
        secondary,
        { font: 'sans', weight: 'regular', size: nameEnSize, letterSpacing: 0 },
        portrait ? 3.5 : 3.0,
        2,
        maxW - 2 * padXName,
        stage,
      )
    : null;
  const kmLH = 136;
  const enLH = 122;
  const kmM = kmFitted ? textBlockMetricsPx(kmFitted.text, kmFitted.size, kmLH, stage) : null;
  const enM = enFitted ? textBlockMetricsPx(enFitted.text, enFitted.size, enLH, stage) : null;
  const kmW = kmFitted
    ? widestLinePx(
        kmFitted.text,
        { font: 'sans', weight: 'bold', size: kmFitted.size, letterSpacing: 0 },
        stage,
        true,
      )
    : 0;
  const enW = enFitted
    ? widestLinePx(
        enFitted.text,
        { font: 'sans', weight: 'regular', size: enFitted.size, letterSpacing: 0 },
        stage,
      )
    : 0;

  const singleRowName =
    !portrait &&
    Boolean(kmFitted && enFitted) &&
    !kmFitted!.text.includes('\n') &&
    !enFitted!.text.includes('\n') &&
    kmW + kmEnGapPx + enW + 2 * padXName <= maxW;
  const padYNameEff = kmFitted && enFitted && !singleRowName ? Math.round(short * 0.017) : padYName;
  const nameBoxW =
    kmFitted && enFitted
      ? (singleRowName ? kmW + kmEnGapPx + enW : Math.max(kmW, enW)) + 2 * padXName
      : (kmW || enW) + 2 * padXName;
  const nameBoxH =
    kmM && enM
      ? (singleRowName ? Math.max(kmM.height, enM.height) : kmM.height + kmEnGapPx + enM.height) +
        2 * padYNameEff
      : (kmM?.height ?? enM?.height ?? 0) + (kmM || enM ? 2 * padYNameEff : 0);

  let cursorPx = stage.height * (portrait ? 0.79 : 0.88);
  const roleStack: TitlePackPiece[] = [];
  if (roleFitted && roleM) {
    const boxW = roleW + 2 * padXRole;
    const boxH = roleM.height + 2 * padYRole;
    const boxTop = cursorPx - boxH;
    roleStack.push(
      rectBoxPiece(
        'role-strip',
        mxPx,
        boxTop,
        boxW,
        boxH,
        {
          color: roleBg,
          round: roleFitted.text.includes('\n') ? 14 : 18,
          shadow,
          opacity: dark ? 95 : 94,
        },
        stage,
      ),
      placedTextPiece(
        'role',
        roleFitted.text,
        mxPx + padXRole,
        boxTop + padYRole - roleM.topOffsetFromCenter,
        {
          font: 'sans',
          weight: 'bold',
          size: roleFitted.size,
          color: roleFg,
          letterSpacing: 0,
          lineHeight: roleLH,
          shadow: false,
        },
        stage,
      ),
    );
    cursorPx = boxTop - gapY;
  }

  const nameStack: TitlePackPiece[] = [];
  if (kmFitted || enFitted) {
    const boxTop = cursorPx - nameBoxH;
    const boxCy = boxTop + nameBoxH / 2;
    nameStack.push(
      rectBoxPiece(
        'name-ribbon',
        mxPx,
        boxTop,
        nameBoxW,
        nameBoxH,
        {
          color: nameBg,
          round: singleRowName || !(kmFitted && enFitted) ? 18 : 12,
          shadow,
          opacity: 98,
        },
        stage,
      ),
    );
    if (kmFitted && kmM && enFitted && enM && singleRowName) {
      nameStack.push(
        placedTextPiece(
          'primary',
          kmFitted.text,
          mxPx + padXName,
          boxCy,
          {
            font: 'sans',
            weight: 'bold',
            size: kmFitted.size,
            color: nameFg,
            letterSpacing: 0,
            lineHeight: kmLH,
            shadow: false,
          },
          stage,
        ),
        placedTextPiece(
          'secondary',
          enFitted.text,
          mxPx + padXName + kmW + kmEnGapPx,
          boxCy,
          {
            font: 'sans',
            weight: 'regular',
            size: enFitted.size,
            color: nameEnFg,
            letterSpacing: 0,
            lineHeight: enLH,
            shadow: false,
          },
          stage,
        ),
      );
    } else {
      let ny = boxTop + padYNameEff;
      if (kmFitted && kmM) {
        const kmCy = ny - kmM.topOffsetFromCenter;
        nameStack.push(
          placedTextPiece(
            'primary',
            kmFitted.text,
            mxPx + padXName,
            kmCy,
            {
              font: 'sans',
              weight: 'bold',
              size: kmFitted.size,
              color: nameFg,
              letterSpacing: 0,
              lineHeight: kmLH,
              shadow: false,
            },
            stage,
          ),
        );
        ny = kmCy + kmM.bottomOffsetFromCenter + kmEnGapPx;
      }
      if (enFitted && enM) {
        const enCy = ny - enM.topOffsetFromCenter;
        nameStack.push(
          placedTextPiece(
            'secondary',
            enFitted.text,
            mxPx + padXName,
            enCy,
            {
              font: 'sans',
              weight: 'regular',
              size: enFitted.size,
              color: kmFitted ? nameEnFg : nameFg,
              letterSpacing: 0,
              lineHeight: enLH,
              shadow: false,
            },
            stage,
          ),
        );
      }
    }
    cursorPx = boxTop - gapY;
  }

  const placeStack: TitlePackPiece[] = [];
  if (placeKm) {
    if (portrait) {
      const plGap = Math.round(short * 0.011);
      const kmPW = measureTitleText(
        placeKm,
        { font: 'sans', weight: 'bold', size: placeSize, letterSpacing: 0 },
        stage,
        true,
      );
      const kmPM = textBlockMetricsPx(placeKm, placeSize, 125, stage);
      const plainCy = cursorPx - Math.round(short * 0.005) - kmPM.bottomOffsetFromCenter;
      placeStack.push(
        placedTextPiece(
          'place-label',
          placeKm,
          mxPx,
          plainCy,
          {
            font: 'sans',
            weight: 'bold',
            size: placeSize,
            color: placeFg,
            letterSpacing: 0,
            lineHeight: 125,
            shadow,
          },
          stage,
        ),
      );
      if (placeEn) {
        const dotW = measureTitleText(
          '·',
          { font: 'sans', weight: 'regular', size: placeEnSize, letterSpacing: 0 },
          stage,
        );
        const dotX = mxPx + kmPW + plGap;
        placeStack.push(
          placedTextPiece(
            'place-dot',
            '·',
            dotX,
            plainCy,
            {
              font: 'sans',
              weight: 'regular',
              size: placeEnSize,
              color: dotFg,
              letterSpacing: 0,
              lineHeight: 110,
              shadow,
            },
            stage,
          ),
          placedTextPiece(
            'place-en',
            placeEn,
            dotX + dotW + plGap,
            plainCy,
            {
              font: 'sans',
              weight: 'heavy',
              size: placeEnSize,
              color: placeFg,
              letterSpacing: 8,
              lineHeight: 110,
              shadow,
            },
            stage,
          ),
        );
      }
    } else {
      const padXPill = Math.round(short * 0.017);
      const padYPill = Math.round(short * 0.01);
      const pillKm = hasKhmer(placeKm);
      const pW = measureTitleText(
        placeKm,
        {
          font: 'sans',
          weight: pillKm ? 'bold' : 'heavy',
          size: placeSize,
          letterSpacing: pillKm ? 0 : 6,
        },
        stage,
        true,
      );
      const pM = textBlockMetricsPx(placeKm, placeSize, 120, stage);
      const pillBoxW = pW + 2 * padXPill;
      const pillBoxH = pM.height + 2 * padYPill;
      const boxTop = cursorPx - pillBoxH;
      placeStack.push(
        rectBoxPiece(
          'place-pill',
          mxPx,
          boxTop,
          pillBoxW,
          pillBoxH,
          { color: pillBg, round: 100, shadow },
          stage,
        ),
        placedTextPiece(
          'place-label',
          placeKm,
          mxPx + padXPill,
          boxTop + padYPill - pM.topOffsetFromCenter,
          {
            font: 'sans',
            weight: pillKm ? 'bold' : 'heavy',
            size: placeSize,
            color: pillFg,
            letterSpacing: pillKm ? 0 : 6,
            lineHeight: 120,
            shadow: false,
          },
          stage,
        ),
      );
      if (placeEn) {
        placeStack.push(
          placedTextPiece(
            'place-en',
            placeEn,
            mxPx + pillBoxW + short * 0.015,
            boxTop + pillBoxH / 2,
            {
              font: 'sans',
              weight: 'heavy',
              size: placeEnSize,
              color: placeFg,
              letterSpacing: 8,
              lineHeight: 110,
              shadow,
            },
            stage,
          ),
        );
      }
    }
  }
  return {
    packId: 'broadsheet_correspondent',
    groupName: TITLE_PACK_DEFAULTS.broadsheet_correspondent.groupName,
    pieces: [...placeStack, ...nameStack, ...roleStack],
  };
}

/** LT-03 Quiet Speaker Identifier: monochrome capsule, balanced padding, matched separator dots. */
function planQuietSpeaker(ctx: LowerThirdContext): TitlePackLayout {
  const { primary, secondary, dark, shadow, portrait, stage } = ctx;
  const short = Math.min(stage.width, stage.height);
  const mxPx = (portrait ? 7.8 : 6.8) * (stage.width / 100);
  const maxW = stage.width * (portrait ? 0.74 : 0.76);
  const capBg = dark ? '242722' : 'F8F8F5';
  const capOpacity = dark ? 88 : 92;
  const nameFg = dark ? 'F4F5F0' : '161815';
  const roleFg = dark ? 'D2D5CD' : '3D403A';
  const dotFg = dark ? '9DA198' : '6C7068';
  const nameSize = portrait ? 4.4 : 3.6;
  const roleSize = portrait ? 3.9 : 3.1;
  const dotGapPx = Math.round(short * (portrait ? 0.013 : 0.0145));
  const dotW = measureTitleText(
    '·',
    { font: 'sans', weight: 'regular', size: roleSize, letterSpacing: 0 },
    stage,
  );
  const roleParts = splitByDot(secondary, 3);
  const roleInlineW = roleParts.reduce(
    (sum, part, idx) =>
      sum +
      measureTitleText(
        part,
        { font: 'sans', weight: 'regular', size: roleSize, letterSpacing: 0 },
        stage,
        true,
      ) +
      (idx < roleParts.length - 1 ? dotGapPx * 2 + dotW : 0),
    0,
  );

  const padXSingle = Math.round(short * 0.026);
  const padYSingle = Math.round(short * 0.0145);
  const padXStacked = Math.round(short * 0.025);
  const padYStacked = Math.round(short * 0.022);
  const vGap = Math.round(short * 0.0115);
  const bottomEdgePx = stage.height * (portrait ? 0.79 : 0.885);

  const nameSingleW = primary
    ? measureTitleText(
        primary,
        { font: 'sans', weight: 'bold', size: nameSize, letterSpacing: 0 },
        stage,
        true,
      )
    : 0;
  const singleRow =
    !portrait &&
    Boolean(primary && roleParts.length > 0) &&
    !primary!.includes('\n') &&
    roleParts.every((p) => !p.includes('\n')) &&
    nameSingleW + dotGapPx * 2 + dotW + roleInlineW + 2 * padXSingle <= maxW;
  const pieces: TitlePackPiece[] = [];

  if (primary && roleParts.length > 0 && singleRow) {
    const nameM = textBlockMetricsPx(primary, nameSize, 130, stage);
    const roleM = textBlockMetricsPx(roleParts[0]!, roleSize, 130, stage);
    const boxW = nameSingleW + dotGapPx * 2 + dotW + roleInlineW + 2 * padXSingle;
    const boxH = Math.max(nameM.height, roleM.height) + 2 * padYSingle;
    const boxTop = bottomEdgePx - boxH;
    const boxCy = boxTop + boxH / 2;
    const dot0X = mxPx + padXSingle + nameSingleW + dotGapPx;
    pieces.push(
      rectBoxPiece(
        'capsule',
        mxPx,
        boxTop,
        boxW,
        boxH,
        { color: capBg, round: 100, shadow, opacity: capOpacity },
        stage,
      ),
      placedTextPiece(
        'primary',
        primary,
        mxPx + padXSingle,
        boxCy,
        {
          font: 'sans',
          weight: 'bold',
          size: nameSize,
          color: nameFg,
          letterSpacing: 0,
          lineHeight: 130,
          shadow: false,
        },
        stage,
      ),
      placedTextPiece(
        'dot-0',
        '·',
        dot0X,
        boxCy,
        {
          font: 'sans',
          weight: 'regular',
          size: roleSize,
          color: dotFg,
          letterSpacing: 0,
          lineHeight: 120,
          shadow: false,
        },
        stage,
      ),
      ...inlineDotPartsPieces(
        roleParts,
        {
          startX: dot0X + dotW + dotGapPx,
          centerY: boxCy,
          roleSize,
          dotGapPx,
          dotW,
          roleFg,
          dotFg,
          roleBaseIndex: 0,
          dotBaseIndex: 1,
          firstRoleName: 'secondary',
        },
        stage,
      ),
    );
  } else if (primary && roleParts.length > 0) {
    const nameFitted = fitWrappedText(
      primary,
      { font: 'sans', weight: 'bold', size: nameSize, letterSpacing: 0 },
      3.6,
      2,
      maxW - 2 * padXStacked,
      stage,
      { balance: true, shapedKhmer: true },
    );
    const nameW = widestLinePx(
      nameFitted.text,
      { font: 'sans', weight: 'bold', size: nameFitted.size, letterSpacing: 0 },
      stage,
      true,
    );
    const nameM = textBlockMetricsPx(nameFitted.text, nameFitted.size, 136, stage);
    const inlineRoleFits =
      roleParts.every((p) => !p.includes('\n')) && roleInlineW + 2 * padXStacked <= maxW;
    if (inlineRoleFits) {
      const roleM = textBlockMetricsPx(roleParts[0]!, roleSize, 130, stage);
      const boxW = Math.max(nameW, roleInlineW) + 2 * padXStacked;
      const boxH = nameM.height + vGap + roleM.height + 2 * padYStacked;
      const boxTop = bottomEdgePx - boxH;
      const nameCy = boxTop + padYStacked - nameM.topOffsetFromCenter;
      const roleCy = nameCy + nameM.bottomOffsetFromCenter + vGap - roleM.topOffsetFromCenter;
      pieces.push(
        rectBoxPiece(
          'capsule',
          mxPx,
          boxTop,
          boxW,
          boxH,
          { color: capBg, round: 20, shadow, opacity: capOpacity },
          stage,
        ),
        placedTextPiece(
          'primary',
          nameFitted.text,
          mxPx + padXStacked,
          nameCy,
          {
            font: 'sans',
            weight: 'bold',
            size: nameFitted.size,
            color: nameFg,
            letterSpacing: 0,
            lineHeight: 136,
            shadow: false,
          },
          stage,
        ),
        ...inlineDotPartsPieces(
          roleParts,
          {
            startX: mxPx + padXStacked,
            centerY: roleCy,
            roleSize,
            dotGapPx,
            dotW,
            roleFg,
            dotFg,
            roleBaseIndex: 0,
            dotBaseIndex: 0,
            firstRoleName: 'secondary',
          },
          stage,
        ),
      );
    } else {
      const roleFitted = fitWrappedText(
        secondary!,
        { font: 'sans', weight: 'regular', size: roleSize, letterSpacing: 0 },
        portrait ? 3.5 : 3.0,
        4,
        maxW - 2 * padXStacked,
        stage,
        { shapedKhmer: true },
      );
      const roleW = widestLinePx(
        roleFitted.text,
        { font: 'sans', weight: 'regular', size: roleFitted.size, letterSpacing: 0 },
        stage,
        true,
      );
      const roleLH = hasKhmer(roleFitted.text) ? 140 : 128;
      const roleM = textBlockMetricsPx(roleFitted.text, roleFitted.size, roleLH, stage);
      const boxW = Math.max(nameW, roleW) + 2 * padXStacked;
      const boxH = nameM.height + vGap + roleM.height + 2 * padYStacked;
      const boxTop = bottomEdgePx - boxH;
      const nameCy = boxTop + padYStacked - nameM.topOffsetFromCenter;
      const roleCy = nameCy + nameM.bottomOffsetFromCenter + vGap - roleM.topOffsetFromCenter;
      pieces.push(
        rectBoxPiece(
          'capsule',
          mxPx,
          boxTop,
          boxW,
          boxH,
          { color: capBg, round: 20, shadow, opacity: capOpacity },
          stage,
        ),
        placedTextPiece(
          'primary',
          nameFitted.text,
          mxPx + padXStacked,
          nameCy,
          {
            font: 'sans',
            weight: 'bold',
            size: nameFitted.size,
            color: nameFg,
            letterSpacing: 0,
            lineHeight: 136,
            shadow: false,
          },
          stage,
        ),
        placedTextPiece(
          'secondary',
          roleFitted.text,
          mxPx + padXStacked,
          roleCy,
          {
            font: 'sans',
            weight: 'regular',
            size: roleFitted.size,
            color: roleFg,
            letterSpacing: 0,
            lineHeight: roleLH,
            shadow: false,
          },
          stage,
        ),
      );
    }
  } else {
    const solo = primary ?? secondary!;
    const isName = Boolean(primary);
    const soloFitted = fitWrappedText(
      solo,
      {
        font: 'sans',
        weight: isName ? 'bold' : 'regular',
        size: isName ? nameSize : roleSize,
        letterSpacing: 0,
      },
      portrait ? 3.5 : 3.0,
      3,
      maxW - 2 * padXSingle,
      stage,
      { balance: true, shapedKhmer: true },
    );
    const soloW = widestLinePx(
      soloFitted.text,
      {
        font: 'sans',
        weight: isName ? 'bold' : 'regular',
        size: soloFitted.size,
        letterSpacing: 0,
      },
      stage,
      true,
    );
    const multiline = soloFitted.text.includes('\n');
    const soloLH = hasKhmer(soloFitted.text) ? 138 : 126;
    const soloM = textBlockMetricsPx(soloFitted.text, soloFitted.size, soloLH, stage);
    const padY = multiline ? padYStacked : padYSingle;
    const boxW = soloW + 2 * padXStacked;
    const boxH = soloM.height + 2 * padY;
    const boxTop = bottomEdgePx - boxH;
    pieces.push(
      rectBoxPiece(
        'capsule',
        mxPx,
        boxTop,
        boxW,
        boxH,
        { color: capBg, round: multiline ? 20 : 100, shadow, opacity: capOpacity },
        stage,
      ),
      placedTextPiece(
        isName ? 'primary' : 'secondary',
        soloFitted.text,
        mxPx + padXStacked,
        boxTop + padY - soloM.topOffsetFromCenter,
        {
          font: 'sans',
          weight: isName ? 'bold' : 'regular',
          size: soloFitted.size,
          color: isName ? nameFg : roleFg,
          letterSpacing: 0,
          lineHeight: soloLH,
          shadow: false,
        },
        stage,
      ),
    );
  }
  return {
    packId: 'quiet_speaker',
    groupName: TITLE_PACK_DEFAULTS.quiet_speaker.groupName,
    pieces,
  };
}

/**
 * Generates an atomic, validated set of native `free_text` + `shape` clips representing one of the
 * approved v3 bilingual title compositions. Caller groups them with `makeGroup`.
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

  const allowsRoleOnly =
    input.packId === 'still_water_interview' || input.packId === 'broadsheet_correspondent';
  if (!primary && !secondary && !(allowsRoleOnly && (eyebrow || badge))) {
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

  if (input.packId === 'sela_verse') {
    // 02 Sela Verse / Epigraph: centered literary serif, at most ONE fine rule above attribution.
    const ink = dark ? 'F7F3EA' : '181612';
    const sub = dark ? 'EDE5D6' : '242019';
    const stone = dark ? 'E3D6BE' : '2E261B';
    // Portrait centers inside the Reels UI safe rectangle (6%..86% => center 46%, width <= 72%).
    const centerX = portrait ? 46 : 50;
    const maxW = stage.width * (portrait ? 0.72 : 0.78);
    const short = Math.min(stage.width, stage.height);

    const primaryFitted = primary
      ? fitWrappedText(
          primary,
          { font: 'serif', weight: 'regular', size: portrait ? 6.4 : 7.4, letterSpacing: 0 },
          4.0,
          portrait ? 4 : 3,
          maxW,
          stage,
          { balance: true },
        )
      : null;
    const secondaryFitted = secondary
      ? fitWrappedText(
          secondary,
          {
            font: 'serif',
            weight: 'regular',
            size: primaryFitted ? (portrait ? 3.9 : 4.0) : portrait ? 4.8 : 5.4,
            letterSpacing: 1,
          },
          3.5,
          3,
          maxW,
          stage,
        )
      : null;
    // Attribution reuses `footer`; eyebrow & badge are ignored for verse.
    const attribFitted = footer
      ? fitWrappedText(
          footer,
          { font: 'serif', weight: 'regular', size: portrait ? 3.9 : 3.6, letterSpacing: 0 },
          3.5,
          2,
          maxW * 0.85,
          stage,
        )
      : null;

    const primaryLH = 148;
    const secondaryLH = secondaryFitted && hasKhmer(secondaryFitted.text) ? 148 : 135;
    const attribLH = attribFitted && hasKhmer(attribFitted.text) ? 145 : 132;
    const primaryM = primaryFitted
      ? textBlockMetricsPx(primaryFitted.text, primaryFitted.size, primaryLH, stage)
      : null;
    const secondaryM = secondaryFitted
      ? textBlockMetricsPx(secondaryFitted.text, secondaryFitted.size, secondaryLH, stage)
      : null;
    const attribM = attribFitted
      ? textBlockMetricsPx(attribFitted.text, attribFitted.size, attribLH, stage)
      : null;

    const gapQuoteToTrans = Math.round(short * (portrait ? 0.022 : 0.018));
    const gapToRule = Math.round(short * (portrait ? 0.036 : 0.03));
    const gapRuleToAttrib = Math.round(short * (portrait ? 0.034 : 0.028));

    let totalH = 0;
    if (primaryM) totalH += primaryM.height;
    if (primaryM && secondaryM) totalH += gapQuoteToTrans;
    if (secondaryM) totalH += secondaryM.height;
    if (attribM) totalH += gapToRule + gapRuleToAttrib + attribM.height;

    const targetCenterPx = stage.height * (portrait ? 0.45 : 0.48);
    const minTopPx = stage.height * (portrait ? 0.12 : 0.08);
    const maxBottomPx = stage.height * (portrait ? 0.8 : 0.88);
    let cursorPx = Math.max(minTopPx, Math.min(maxBottomPx - totalH, targetCenterPx - totalH / 2));

    if (primaryFitted && primaryM) {
      const centerPx = cursorPx - primaryM.topOffsetFromCenter;
      pieces.push(
        textPiece(
          'primary',
          primaryFitted.text,
          {
            font: 'serif',
            weight: 'regular',
            size: primaryFitted.size,
            x: centerX,
            y: round1((centerPx / stage.height) * 100),
            align: 'center',
            color: ink,
            letterSpacing: 0,
            lineHeight: primaryLH,
            shadow,
          },
          'words_fade',
          stage,
        ),
      );
      cursorPx = centerPx + primaryM.bottomOffsetFromCenter;
    }

    if (secondaryFitted && secondaryM) {
      if (primaryM) cursorPx += gapQuoteToTrans;
      const centerPx = cursorPx - secondaryM.topOffsetFromCenter;
      pieces.push(
        textPiece(
          'secondary',
          secondaryFitted.text,
          {
            font: 'serif',
            weight: 'regular',
            size: secondaryFitted.size,
            x: centerX,
            y: round1((centerPx / stage.height) * 100),
            align: 'center',
            color: primaryFitted ? sub : ink,
            letterSpacing: 1,
            lineHeight: secondaryLH,
            shadow,
          },
          primaryFitted ? undefined : 'words_fade',
          stage,
        ),
      );
      cursorPx = centerPx + secondaryM.bottomOffsetFromCenter;
    }

    // At most ONE fine hairline rule, rendered strictly when attribution exists.
    // Uses full-width fade (no `draw`) so it never appears as a stray fragment at frame 0.
    if (attribFitted && attribM) {
      const ruleYPx = cursorPx + gapToRule;
      const ruleYPct = round1((ruleYPx / stage.height) * 100);
      const halfRulePct = portrait ? 6.0 : 4.2;
      pieces.push(
        shapePiece(
          'divider',
          {
            shape: 'line',
            x: round1(centerX - halfRulePct),
            y: ruleYPct,
            toX: round1(centerX + halfRulePct),
            toY: ruleYPct,
            thickness: 0.2,
            color: stone,
            shadow,
          },
          stage,
          { opacity: 82 },
        ),
      );
      const attribCenterPx = ruleYPx + gapRuleToAttrib - attribM.topOffsetFromCenter;
      pieces.push(
        textPiece(
          'attribution',
          attribFitted.text,
          {
            font: 'serif',
            weight: 'regular',
            size: attribFitted.size,
            x: centerX,
            y: round1((attribCenterPx / stage.height) * 100),
            align: 'center',
            color: stone,
            letterSpacing: 0,
            lineHeight: attribLH,
            shadow,
          },
          undefined,
          stage,
        ),
      );
    }

    return { packId: input.packId, groupName: TITLE_PACK_DEFAULTS.sela_verse.groupName, pieces };
  }

  if (input.packId === 'sela_artist_credit') {
    // 03 Sela Artist Credit: text-fitted matte plate, strong role typography, restrained shadow,
    // single fine Sela rule inside the plate only when both name and role exist.
    const ink = dark ? 'F7F3EA' : '181612';
    const roleInk = dark ? 'E3D8C3' : '332B20';
    const plateColor = dark ? '151714' : 'F5F1E8';
    const ruleColor = dark ? 'D6C5A7' : '5C4D39';
    const short = Math.min(stage.width, stage.height);

    const padX = Math.round(short * (portrait ? 0.044 : 0.036));
    const padTop = Math.round(short * (portrait ? 0.032 : 0.028));
    const padBottom = Math.round(short * (portrait ? 0.032 : 0.028));
    const ruleGapTop = Math.round(short * (portrait ? 0.015 : 0.013));
    const ruleGapBottom = Math.round(short * (portrait ? 0.022 : 0.019));
    const maxPlateW = Math.floor(stage.width * (portrait ? 0.78 : 0.62));
    const maxTextW = Math.max(short * 0.15, maxPlateW - 2 * padX);
    const leftEdgePx = Math.round(stage.width * (portrait ? 0.078 : 0.072));
    const textLeftPx = leftEdgePx + padX;
    const textLeftPct = round1((textLeftPx / stage.width) * 100);

    const nameStyle = {
      font: 'serif' as const,
      weight: 'bold' as const,
      size: portrait ? 6.2 : 6.4,
      letterSpacing: 0,
    };
    const roleStyle = {
      font: 'sans' as const,
      weight: 'bold' as const,
      size: primary ? (portrait ? 3.9 : 3.6) : portrait ? 4.8 : 5.0,
      letterSpacing: 4,
    };

    const nameFitted = primary
      ? fitWrappedText(primary, nameStyle, 4.0, 2, maxTextW, stage, {
          balance: true,
          shapedKhmer: true,
        })
      : null;
    const roleFitted = secondary
      ? fitWrappedText(secondary, roleStyle, 3.5, 2, maxTextW, stage, {
          balance: true,
          shapedKhmer: true,
        })
      : null;

    const measureBlockWidth = (
      fitted: { readonly text: string; readonly size: number },
      style: Pick<FreeTitleProps, 'font' | 'weight' | 'letterSpacing'>,
    ) =>
      Math.max(
        ...fitted.text
          .split('\n')
          .map((line) => measureTitleText(line, { ...style, size: fitted.size }, stage, true)),
      );

    const widestTextPx = Math.max(
      nameFitted ? measureBlockWidth(nameFitted, nameStyle) : 0,
      roleFitted ? measureBlockWidth(roleFitted, roleStyle) : 0,
    );
    const plateWPx = Math.min(
      maxPlateW,
      Math.max(Math.ceil(widestTextPx) + 2 * padX, short * 0.14),
    );

    const nameLH = 138;
    const roleLH = roleFitted && hasKhmer(roleFitted.text) ? 140 : 128;
    const nameM = nameFitted
      ? textBlockMetricsPx(nameFitted.text, nameFitted.size, nameLH, stage)
      : null;
    const roleM = roleFitted
      ? textBlockMetricsPx(roleFitted.text, roleFitted.size, roleLH, stage)
      : null;

    const hasBoth = Boolean(nameM && roleM);
    const contentH =
      (nameM?.height ?? 0) + (hasBoth ? ruleGapTop + ruleGapBottom : 0) + (roleM?.height ?? 0);
    const plateHPx = Math.ceil(padTop + contentH + padBottom);
    const bottomEdgePx = Math.round(stage.height * (portrait ? 0.79 : 0.88));
    const topEdgePx = Math.max(
      Math.round(stage.height * (portrait ? 0.12 : 0.08)),
      bottomEdgePx - plateHPx,
    );

    const plateCxPct = round1(((leftEdgePx + plateWPx / 2) / stage.width) * 100);
    const plateCyPct = round1(((topEdgePx + plateHPx / 2) / stage.height) * 100);
    const plateWShort = round1((plateWPx / short) * 100);
    const plateHShort = round1((plateHPx / short) * 100);

    // Push plate first so rule and typography render cleanly on top inside the group.
    // Use a full-width fade (no `open_right`) so role/name text never overhangs an unfinished plate.
    pieces.push(
      shapePiece(
        'plate',
        {
          shape: 'rectangle',
          x: plateCxPct,
          y: plateCyPct,
          width: plateWShort,
          height: plateHShort,
          round: 6,
          filled: true,
          outline: 0,
          color: plateColor,
          shadow: true,
        },
        stage,
        { opacity: dark ? 92 : 95 },
      ),
    );

    let cursorPx = topEdgePx + padTop;
    if (nameFitted && nameM) {
      const centerPx = cursorPx - nameM.topOffsetFromCenter;
      pieces.push(
        textPiece(
          'primary',
          nameFitted.text,
          {
            font: 'serif',
            weight: 'bold',
            size: nameFitted.size,
            x: textLeftPct,
            y: round1((centerPx / stage.height) * 100),
            align: 'left',
            color: ink,
            letterSpacing: 0,
            lineHeight: nameLH,
            shadow: false,
          },
          'lines_rise',
          stage,
        ),
      );
      cursorPx = centerPx + nameM.bottomOffsetFromCenter;
    }

    if (hasBoth) {
      const ruleYPx = cursorPx + ruleGapTop;
      const ruleYPct = round1((ruleYPx / stage.height) * 100);
      const ruleRightPx = Math.max(textLeftPx + 2, leftEdgePx + plateWPx - padX);
      // Uses full-width fade (no `draw`) synchronized with plate fade so rule never appears prematurely.
      pieces.push(
        shapePiece(
          'rule',
          {
            shape: 'line',
            x: textLeftPct,
            y: ruleYPct,
            toX: round1((ruleRightPx / stage.width) * 100),
            toY: ruleYPct,
            thickness: 0.18,
            color: ruleColor,
            shadow: false,
          },
          stage,
          { opacity: 78 },
        ),
      );
      cursorPx = ruleYPx + ruleGapBottom;
    }

    if (roleFitted && roleM) {
      const centerPx = cursorPx - roleM.topOffsetFromCenter;
      pieces.push(
        textPiece(
          'secondary',
          roleFitted.text,
          {
            font: 'sans',
            weight: 'bold',
            size: roleFitted.size,
            x: textLeftPct,
            y: round1((centerPx / stage.height) * 100),
            align: 'left',
            color: nameFitted ? roleInk : ink,
            letterSpacing: 4,
            lineHeight: roleLH,
            shadow: false,
          },
          nameFitted ? undefined : 'lines_rise',
          stage,
        ),
      );
    }

    return {
      packId: input.packId,
      groupName: TITLE_PACK_DEFAULTS.sela_artist_credit.groupName,
      pieces,
    };
  }

  if (input.packId === 'still_water_location') {
    // 08 Still Water Location: prominent serif place name + one optional metadata line.
    // ZERO dashes, ZERO hairline rules, ZERO plates.
    const ink = dark ? 'F5F3ED' : '161815';
    const sub = dark ? 'E2DDD3' : '262924';
    const mx = portrait ? 7.8 : 7.2;
    const maxW = stage.width * (portrait ? 0.78 : 0.72);
    const short = Math.min(stage.width, stage.height);

    const placeFitted = primary
      ? fitWrappedText(
          primary,
          { font: 'serif', weight: 'bold', size: portrait ? 8.2 : 8.8, letterSpacing: 0 },
          4.5,
          2,
          maxW,
          stage,
        )
      : null;
    const metaFitted = secondary
      ? fitWrappedText(
          secondary,
          {
            font: 'sans',
            weight: 'regular',
            size: placeFitted ? (portrait ? 3.9 : 3.7) : portrait ? 5.0 : 5.4,
            letterSpacing: 1,
          },
          3.5,
          2,
          maxW,
          stage,
        )
      : null;

    const placeLH = 138;
    const metaLH = metaFitted && hasKhmer(metaFitted.text) ? 140 : 128;
    const placeM = placeFitted
      ? textBlockMetricsPx(placeFitted.text, placeFitted.size, placeLH, stage)
      : null;
    const metaM = metaFitted
      ? textBlockMetricsPx(metaFitted.text, metaFitted.size, metaLH, stage)
      : null;
    const gapPx = Math.round(short * (portrait ? 0.014 : 0.012));
    const totalH = (placeM?.height ?? 0) + (placeM && metaM ? gapPx : 0) + (metaM?.height ?? 0);
    const bottomEdgePx = stage.height * (portrait ? 0.79 : 0.88);
    let cursorPx = Math.max(stage.height * (portrait ? 0.12 : 0.08), bottomEdgePx - totalH);

    if (placeFitted && placeM) {
      const centerPx = cursorPx - placeM.topOffsetFromCenter;
      pieces.push(
        textPiece(
          'primary',
          placeFitted.text,
          {
            font: 'serif',
            weight: 'bold',
            size: placeFitted.size,
            x: mx,
            y: round1((centerPx / stage.height) * 100),
            align: 'left',
            color: ink,
            letterSpacing: 0,
            lineHeight: placeLH,
            shadow,
          },
          'lines_rise',
          stage,
        ),
      );
      cursorPx = centerPx + placeM.bottomOffsetFromCenter + gapPx;
    }

    if (metaFitted && metaM) {
      const centerPx = cursorPx - metaM.topOffsetFromCenter;
      pieces.push(
        textPiece(
          'secondary',
          metaFitted.text,
          {
            font: 'sans',
            weight: 'regular',
            size: metaFitted.size,
            x: mx,
            y: round1((centerPx / stage.height) * 100),
            align: 'left',
            color: placeFitted ? sub : ink,
            letterSpacing: 1,
            lineHeight: metaLH,
            shadow,
          },
          placeFitted ? undefined : 'lines_rise',
          stage,
        ),
      );
    }

    return {
      packId: input.packId,
      groupName: TITLE_PACK_DEFAULTS.still_water_location.groupName,
      pieces,
    };
  }

  const lowerThirdCtx: LowerThirdContext = {
    primary,
    secondary,
    eyebrow,
    badge,
    dark,
    shadow,
    portrait,
    stage,
  };
  if (input.packId === 'still_water_interview') return planStillWaterInterview(lowerThirdCtx);
  if (input.packId === 'broadsheet_correspondent')
    return planBroadsheetCorrespondent(lowerThirdCtx);
  if (input.packId === 'quiet_speaker') return planQuietSpeaker(lowerThirdCtx);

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
