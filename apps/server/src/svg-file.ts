/**
 * Reads an SVG before it is drawn. FFmpeg's SVG reader (librsvg) runs no scripts and, given only
 * the file's bytes, opens no other files, so neither can do harm. It leaves those parts out without
 * saying so. Such a file is refused with the reason here, instead of showing a logo with a hole.
 */

export type SvgRefusal =
  /** Not an SVG, or damaged. */
  | 'unreadable'
  | 'script'
  /** Takes pictures, fonts or styles from other files. */
  | 'link'
  /** Contains a piece of a web page. */
  | 'page'
  /** Has neither a size nor a `viewBox`. */
  | 'size'
  /** Nothing of it shows. */
  | 'empty'
  /** This FFmpeg was built without an SVG reader. */
  | 'no_reader';

export interface SvgFile {
  /** Its own size, of which only the proportions matter. */
  readonly width: number;
  readonly height: number;
  /** Words that are still text are drawn with this computer's fonts. */
  readonly hasText: boolean;
  /** The same drawing with another size. */
  readonly sized: (width: number, height: number) => string;
}

export const MAX_SVG_BYTES = 10 * 1024 * 1024;

const COMMENT = /<!--[\s\S]*?-->/y;
const CDATA = /<!\[CDATA\[([\s\S]*?)\]\]>/y;
const INSTRUCTION = /<\?([\w:.-]+)[\s\S]*?\?>/y;
const DOCTYPE = /<!DOCTYPE(?:[^[>"']|"[^"]*"|'[^']*')*(?:\[([\s\S]*?)\]\s*)?>/y;
const TEXT = /[^<]+/y;
const TAG = /<(\/?)([^\s<>/="'!?]+)((?:\s+[^\s<>/="']+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const ATTRIBUTE = /([^\s<>/="']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ENTITY = /\s*(?:<!--[\s\S]*?-->|<!ENTITY\s+([\w:.-]+)\s+(?:"([^"<&%]*)"|'([^'<&%]*)')\s*>)/y;

const UNITS: Readonly<Record<string, number>> = {
  ...{ '': 1, px: 1, pt: 4 / 3, pc: 16 },
  ...{ in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 },
};

const localName = (name: string) => name.slice(name.indexOf(':') + 1);

function decoded(bytes: Uint8Array): string | null {
  const [a, b] = bytes;
  const head = Buffer.from(bytes.subarray(0, 200)).toString('latin1');
  const label =
    a === 0xff && b === 0xfe
      ? 'utf-16le'
      : a === 0xfe && b === 0xff
        ? 'utf-16be'
        : (/^[^<]*<\?xml[^>]*\sencoding\s*=\s*["']([\w.:-]+)["']/.exec(head)?.[1] ?? 'utf-8');
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** What an attribute means: character references say the same as the characters. */
const meaning = (value: string) =>
  value
    .replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (all, hex: string, decimal: string) => {
      const code = hex ? parseInt(hex, 16) : Number(decimal);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();

/** Whether a link stays inside the file. */
const isInside = (target: string) => /^(?:#|data:|$)/i.test(target.trim());

const stylesLinkOut = (css: string) =>
  /@import/i.test(css) ||
  [...css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))/gi)].some(
    ([, double, single, bare]) => !isInside(double ?? single ?? bare ?? ''),
  );

function length(value: string | undefined): number | null {
  const [, number, unit = ''] =
    /^\+?(\d*\.?\d+(?:e[+-]?\d+)?)([a-z]*)$/i.exec(value?.trim() ?? '') ?? [];
  const pixels = Number(number) * (UNITS[unit.toLowerCase()] ?? NaN);
  return Number.isFinite(pixels) && pixels > 0 ? pixels : null;
}

/** The names that Illustrator gives its namespaces. Anything a document type can do besides fails. */
function entitiesOf(subset: string): Map<string, string> | null {
  const names = new Map<string, string>();
  const rest = subset.trimEnd();
  for (let at = 0; at < rest.length; at = ENTITY.lastIndex) {
    ENTITY.lastIndex = at;
    const match = ENTITY.exec(rest);
    if (!match) return null;
    const value = (match[2] ?? match[3] ?? '').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
    if (match[1]) names.set(match[1], value);
  }
  return names;
}

export function readSvg(bytes: Uint8Array): SvgFile | SvgRefusal {
  let source = bytes.length <= MAX_SVG_BYTES ? decoded(bytes) : null;
  if (source === null) return 'unreadable';
  let body = '';
  let root: { readonly name: string; readonly attributes: Map<string, string> } | null = null;
  let rootEnd = '';
  let hasText = false;
  let css = '';
  const open: string[] = [];
  const next = (pattern: RegExp, at: number) => {
    pattern.lastIndex = at;
    return pattern.exec(source!);
  };

  for (let at = 0; at < source.length;) {
    const text = next(TEXT, at) ?? next(CDATA, at);
    if (text) {
      const content = text[1] ?? text[0];
      if (open.includes('style')) css += content;
      if (content.trim()) {
        if (!open.length) return 'unreadable';
        if (open.includes('text')) hasText = true;
      }
      if (root) body += text[0];
      at += text[0].length;
      continue;
    }
    const skipped = next(COMMENT, at) ?? next(INSTRUCTION, at);
    if (skipped) {
      if (skipped[1]?.toLowerCase() === 'xml-stylesheet') return 'link';
      at += skipped[0].length;
      continue;
    }
    const type = root ? null : next(DOCTYPE, at);
    if (type) {
      const names = entitiesOf(type[1] ?? '');
      if (!names) return 'unreadable';
      let added = 0;
      const rest: string = source
        .slice(at + type[0].length)
        .replace(/&([\w:.-]+);/g, (all, name: string) => {
          const value = names.get(name) ?? all;
          added += value.length;
          return added > MAX_SVG_BYTES ? '' : value;
        });
      // A few bytes can stand for gigabytes.
      if (added > MAX_SVG_BYTES) return 'unreadable';
      source = rest;
      at = 0;
      continue;
    }
    const tag = next(TAG, at);
    if (!tag) return 'unreadable';
    at += tag[0].length;
    const [whole, closes, fullName = '', attributeText = '', empty] = tag;
    const name = localName(fullName);
    if (closes) {
      if (open.pop() !== name) return 'unreadable';
      body += whole;
      continue;
    }
    if (name === 'script') return 'script';
    const attributes = new Map<string, string>();
    for (const [, key = '', double, single] of attributeText.matchAll(ATTRIBUTE)) {
      const value = meaning(double ?? single ?? '');
      attributes.set(key, value);
      if (/^on[a-z]+$/i.test(key)) return 'script';
      if (localName(key) === 'href') {
        if (/^javascript:/i.test(value)) return 'script';
        // A web address behind a part of the logo changes nothing about how it looks.
        if (name !== 'a' && !isInside(value)) return 'link';
      }
      if (stylesLinkOut(value)) return 'link';
    }
    // Illustrator puts one beside the drawing that is used where it is not understood.
    if (name === 'foreignObject' && !attributes.has('requiredExtensions')) return 'page';
    if (root) body += whole;
    else {
      if (name !== 'svg') return 'unreadable';
      root = { name: fullName, attributes };
      rootEnd = empty ? '/>' : '>';
    }
    if (!empty) open.push(name);
  }
  if (!root || open.length) return 'unreadable';
  if (stylesLinkOut(css)) return 'link';

  const { attributes, name } = root;
  const view = (attributes.get('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const [, , viewWidth = 0, viewHeight = 0] = view;
  const viewed =
    view.length === 4 && view.every(Number.isFinite) && viewWidth > 0 && viewHeight > 0;
  let width = length(attributes.get('width'));
  let height = length(attributes.get('height'));
  if (viewed) {
    width ??= height ? (height * viewWidth) / viewHeight : viewWidth;
    height ??= (width * viewHeight) / viewWidth;
  }
  if (!width || !height) return 'size';

  const kept = [...attributes]
    .filter(([key]) => !['width', 'height', 'viewBox'].includes(key))
    .map(([key, value]): [string, string] => [
      key,
      key === 'style'
        ? value.replace(/(^|;)\s*(?:min-|max-)?(?:width|height)\s*:[^;]*/gi, '')
        : value,
    ]);
  const viewBox = viewed ? view.join(' ') : `0 0 ${String(width)} ${String(height)}`;
  const escaped = (value: string) =>
    value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  return {
    width,
    height,
    hasText,
    sized: (w, h) =>
      `<?xml version="1.0" encoding="UTF-8"?>\n<${name}${[
        ...kept,
        ['viewBox', viewBox],
        ['width', String(w)],
        ['height', String(h)],
      ]
        .map(([key, value]) => ` ${key!}="${escaped(value!)}"`)
        .join('')}${rootEnd}${body}`,
  };
}
