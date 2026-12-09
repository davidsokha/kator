import type { RationalTime, SafeScalar, TemplateId } from '@kator/contracts';
import {
  CoreValidationError,
  addRationalTime,
  assertHalfOpenInterval,
  compareRationalTime,
  createRationalTime,
  formatMediaFragmentSeconds,
  rationalTimeToSeconds,
  secondsToRationalTime,
  subtractRationalTime,
} from './timing.js';

export interface TimebaseSpec {
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}

export interface ParsedClip {
  readonly id: string;
  readonly tag: 'video' | 'iframe' | 'img' | 'audio';
  readonly src: string;
  readonly sourcePath: string;
  readonly sourceIn: RationalTime;
  readonly sourceOut: RationalTime;
  readonly at: RationalTime;
  readonly disabled: boolean;
  readonly attrs: Readonly<Record<string, string | true>>;
  readonly rawElement?: string;
}

export interface ParsedTrack {
  readonly id: string;
  readonly locked: boolean;
  readonly attrs: Readonly<Record<string, string | true>>;
  readonly clips: readonly ParsedClip[];
}

export interface ParsedFilmDocument {
  readonly width: number;
  readonly height: number;
  readonly timebase: TimebaseSpec;
  readonly tracks: readonly ParsedTrack[];
}

const SECTION_OPEN_RE = /<section\b([^>]*)>([\s\S]*?)<\/section>/gi;
const CLIP_ELEMENT_RE = /<(video|iframe|img|audio)\b([^>]*)>(?:<\/\1>)?/gi;
const ATTR_RE = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*"([^"]*)")?/g;
const VIEWPORT_RE = /<meta\b[^>]*name=["']viewport["'][^>]*content=["']([^"']+)["'][^>]*>/i;
const FRAGMENT_RE = /^(.*)#t=([^,#]+),([^,#]+)$/;
const UNSAFE_TEMPLATE_VALUE_RE = /<script\b|javascript:|on[a-z]+\s*=|<iframe\b|<object\b/i;

function parseAttributes(attrText: string): Record<string, string | true> {
  const attrs: Record<string, string | true> = {};
  ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_RE.exec(attrText)) !== null) {
    const key = match[1];
    if (!key) continue;
    attrs[key] = match[2] === undefined ? true : match[2];
  }
  return attrs;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Reconstructs exact rational time from persisted 1 ms film.html decimal seconds when within 0.501 ms. */
export function reconstructRationalSeconds(
  rawSeconds: string,
  timebase: TimebaseSpec,
  label: string,
): RationalTime {
  const trimmed = rawSeconds.trim();
  const numeric = trimmed ? Number(trimmed) : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new CoreValidationError(
      'SOURCE_RANGE_OUT_OF_BOUNDS',
      `Invalid non-negative timestamp for ${label}: "${rawSeconds}"`,
    );
  }

  const candidate = secondsToRationalTime(
    numeric,
    timebase.rateNumerator,
    timebase.rateDenominator,
    'round',
  );
  const candidateSec = rationalTimeToSeconds(candidate);
  const quantizationDelta = Math.abs(candidateSec - numeric);

  // If numeric snaps cleanly within the 1 ms OpenFilm serialization window (<= 0.501 ms),
  // restore the authoritative project timebase ticks; otherwise retain exact millisecond rational.
  if (quantizationDelta <= 0.000501) {
    return candidate;
  }
  return createRationalTime(Math.round(numeric * 1000), 1000, 1);
}

function parseViewport(html: string): { width: number; height: number } {
  const match = VIEWPORT_RE.exec(html);
  if (!match?.[1]) {
    return { width: 1920, height: 1080 };
  }
  const widthMatch = /\bwidth\s*=\s*(\d+)/i.exec(match[1]);
  const heightMatch = /\bheight\s*=\s*(\d+)/i.exec(match[1]);
  return {
    width: widthMatch?.[1] ? Number(widthMatch[1]) : 1920,
    height: heightMatch?.[1] ? Number(heightMatch[1]) : 1080,
  };
}

/** Parses canonical film.html into rational clips and tracks while enforcing structural uniqueness. */
export function parseFilmComposition(
  html: string,
  timebase: TimebaseSpec = { rateNumerator: 30000, rateDenominator: 1001 },
): ParsedFilmDocument {
  if (typeof html !== 'string' || !html.includes('<body')) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', 'Invalid canonical film.html document');
  }

  const { width, height } = parseViewport(html);
  const tracks: ParsedTrack[] = [];
  const seenTrackIds = new Set<string>();
  const seenClipIds = new Set<string>();

  SECTION_OPEN_RE.lastIndex = 0;
  let secMatch: RegExpExecArray | null;
  while ((secMatch = SECTION_OPEN_RE.exec(html)) !== null) {
    const rawSecAttrs = secMatch[1] ?? '';
    const secBody = secMatch[2] ?? '';
    const secAttrs = parseAttributes(rawSecAttrs);
    const trackId = typeof secAttrs['id'] === 'string' ? secAttrs['id'] : '';
    if (!trackId) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'Every <section> track in film.html must have a stable id attribute',
      );
    }
    if (seenTrackIds.has(trackId)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Duplicate track id "${trackId}" in film.html`,
      );
    }
    seenTrackIds.add(trackId);

    const clips: ParsedClip[] = [];
    CLIP_ELEMENT_RE.lastIndex = 0;
    let clipMatch: RegExpExecArray | null;
    while ((clipMatch = CLIP_ELEMENT_RE.exec(secBody)) !== null) {
      const tag = (clipMatch[1] ?? '').toLowerCase() as ParsedClip['tag'];
      const rawClipAttrs = clipMatch[2] ?? '';
      const rawElement = clipMatch[0];
      const clipAttrs = parseAttributes(rawClipAttrs);
      const clipId = typeof clipAttrs['id'] === 'string' ? clipAttrs['id'] : '';
      const src = typeof clipAttrs['src'] === 'string' ? clipAttrs['src'] : '';
      if (!clipId || !src) {
        throw new CoreValidationError(
          'UNSUPPORTED_MUTATION',
          `Clip in track "${trackId}" is missing required id or src attribute`,
        );
      }
      if (seenClipIds.has(clipId)) {
        throw new CoreValidationError(
          'UNSUPPORTED_MUTATION',
          `Duplicate clip id "${clipId}" in film.html`,
        );
      }
      seenClipIds.add(clipId);

      const frag = FRAGMENT_RE.exec(src);
      if (!frag?.[1] || !frag[2] || !frag[3]) {
        throw new CoreValidationError(
          'SOURCE_RANGE_OUT_OF_BOUNDS',
          `Clip "${clipId}" must declare #t=start,end media fragment bounds`,
        );
      }
      const sourcePath = frag[1];
      const sourceIn = reconstructRationalSeconds(frag[2], timebase, `${clipId}.sourceIn`);
      const sourceOut = reconstructRationalSeconds(frag[3], timebase, `${clipId}.sourceOut`);
      assertHalfOpenInterval(sourceIn, sourceOut);

      const atRaw = typeof clipAttrs['at'] === 'string' ? clipAttrs['at'] : '0';
      const at = reconstructRationalSeconds(atRaw, timebase, `${clipId}.at`);

      clips.push({
        id: clipId,
        tag,
        src,
        sourcePath,
        sourceIn,
        sourceOut,
        at,
        disabled: clipAttrs['disabled'] === true,
        attrs: clipAttrs,
        rawElement,
      });
    }

    tracks.push({
      id: trackId,
      locked: secAttrs['locked'] === true,
      attrs: secAttrs,
      clips,
    });
  }

  return { width, height, timebase, tracks };
}

function serializeAttributes(attrs: Readonly<Record<string, string | true>>): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(attrs)) {
    if (val === true) {
      parts.push(key);
    } else {
      parts.push(`${key}="${escapeHtmlAttr(val)}"`);
    }
  }
  return parts.join(' ');
}

function serializeClip(clip: ParsedClip): string {
  if (clip.rawElement !== undefined) {
    return clip.rawElement;
  }
  const inStr = formatMediaFragmentSeconds(clip.sourceIn, 3);
  const outStr = formatMediaFragmentSeconds(clip.sourceOut, 3);
  const atStr = formatMediaFragmentSeconds(clip.at, 3);

  const attrs: Record<string, string | true> = { ...clip.attrs };
  attrs['id'] = clip.id;
  attrs['src'] = `${clip.sourcePath}#t=${inStr},${outStr}`;
  attrs['at'] = atStr;
  if (clip.disabled) {
    attrs['disabled'] = true;
  } else {
    delete attrs['disabled'];
  }

  const ordered: Record<string, string | true> = {};
  for (const priorityKey of ['id', 'src', 'at', 'disabled']) {
    if (priorityKey in attrs && attrs[priorityKey] !== undefined) {
      ordered[priorityKey] = attrs[priorityKey];
    }
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (!(k in ordered)) {
      ordered[k] = v;
    }
  }
  return `<${clip.tag} ${serializeAttributes(ordered)}></${clip.tag}>`;
}

/** Serializes canonical film.html, preserving raw spans for untouched clips. */
export function serializeFilmComposition(doc: ParsedFilmDocument): string {
  const sections = doc.tracks.map((track) => {
    const attrs: Record<string, string | true> = { ...track.attrs, id: track.id };
    if (track.locked) {
      attrs['locked'] = true;
    } else {
      delete attrs['locked'];
    }
    const ordered: Record<string, string | true> = { id: track.id };
    if (track.locked) ordered['locked'] = true;
    for (const [k, v] of Object.entries(attrs)) {
      if (!(k in ordered)) ordered[k] = v;
    }
    const inner = track.clips.map((c) => `  ${serializeClip(c)}`).join('\n');
    return `<section ${serializeAttributes(ordered)}>\n${inner ? `${inner}\n` : ''}</section>`;
  });

  return `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=${String(doc.width)}, height=${String(doc.height)}">\n</head>\n<body>\n${sections.join('\n')}\n</body>\n</html>\n`;
}

/** Computes exact rational timeline duration across all enabled clips. */
export function computeCompositionDuration(doc: ParsedFilmDocument): RationalTime {
  let maxEnd = createRationalTime('0', doc.timebase.rateNumerator, doc.timebase.rateDenominator);
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      if (clip.disabled) continue;
      const clipDuration = subtractRationalTime(clip.sourceOut, clip.sourceIn);
      const clipEnd = addRationalTime(clip.at, clipDuration);
      if (compareRationalTime(clipEnd, maxEnd) > 0) {
        maxEnd = clipEnd;
      }
    }
  }
  return maxEnd;
}

/** Validates template schema and generates deterministic escaped HTML for Phase 0 templates. */
export function renderParameterizedTemplate(
  templateId: TemplateId,
  version: number,
  durationSeconds: number,
  props: Readonly<Record<string, SafeScalar>>,
): string {
  if (version !== 1) {
    throw new CoreValidationError(
      'TEMPLATE_PROPS_INVALID',
      `Unsupported version ${String(version)} for template "${templateId}"`,
    );
  }
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new CoreValidationError(
      'TEMPLATE_PROPS_INVALID',
      `Template duration must be positive, got ${String(durationSeconds)}`,
    );
  }

  for (const [key, rawVal] of Object.entries(props)) {
    if (typeof rawVal === 'string' && UNSAFE_TEMPLATE_VALUE_RE.test(rawVal)) {
      throw new CoreValidationError(
        'TEMPLATE_PROPS_INVALID',
        `Rejected unsafe markup or script expression in template prop "${key}"`,
      );
    }
  }

  const title = typeof props['text'] === 'string' ? props['text'].trim() : '';
  const subtitle = typeof props['subtitle'] === 'string' ? props['subtitle'].trim() : '';
  if (!title) {
    throw new CoreValidationError(
      'TEMPLATE_PROPS_INVALID',
      `Template "${templateId}" requires non-empty string prop "text"`,
    );
  }

  const durLiteral = Number(durationSeconds.toFixed(3));
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; width: 1920px; height: 1080px; background: transparent; overflow: hidden; font-family: Inter, system-ui, sans-serif; }
  .kator-card { position: absolute; left: 96px; top: 88px; padding: 20px 28px; background: #171916; color: #f0f2e9; border: 1px solid #d3ef8d; }
  .kator-sub { margin-top: 8px; font-size: 24px; color: #b5bab0; }
</style>
</head>
<body data-template-id="${escapeHtmlAttr(templateId)}" data-template-version="1">
  <div id="primary" data-frame-id="primary" class="kator-card">
    <div id="headline" data-frame-id="headline" style="font-size:48px;font-weight:600">${escapeHtmlText(title)}</div>${
      subtitle
        ? `\n    <div id="subtitle" data-frame-id="subtitle" class="kator-sub">${escapeHtmlText(subtitle)}</div>`
        : ''
    }
  </div>
  <script>
    window.film = {
      width: 1920,
      height: 1080,
      duration: ${String(durLiteral)},
      frame(t) {
        const clamped = Math.max(0, Math.min(${String(durLiteral)}, Number(t) || 0));
        const el = document.getElementById('primary');
        if (el) el.style.opacity = clamped < 0.25 ? String(clamped / 0.25) : '1';
      },
    };
  </script>
</body>
</html>
`;
}
