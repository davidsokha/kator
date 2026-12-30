import fs from 'node:fs';
import type { TemplateId } from '@kator/contracts';
import {
  everyClip,
  isTemplateId,
  parseTemplateShot,
  rationalTimeToSeconds,
  resolveTemplateDurationSeconds,
  templateFadeSeconds,
  type ParsedClip,
  type ParsedFilmDocument,
  type ReadShot,
  type TemplateShot,
} from '@kator/core';
import { resolveContainedPath } from '../security.js';

const SHOT_PATH_RE = /^shots\/[A-Za-z0-9._-]{1,128}\.html$/;

/** A clip written by `applyTemplate`: an iframe naming one of the templates. */
export function isTemplateClip(clip: ParsedClip): boolean {
  const id = clip.attrs['data-kator-template'];
  return clip.tag === 'iframe' && isTemplateId(id);
}

/** Reads shot files directly in `shots/`, each once; for edits that depend on their designs. */
export function shotReader(projectDir: string): ReadShot {
  const known = new Map<string, string | undefined>();
  return (sourcePath) => {
    if (!known.has(sourcePath)) {
      let html: string | undefined;
      try {
        if (SHOT_PATH_RE.test(sourcePath)) {
          html = fs.readFileSync(resolveContainedPath(projectDir, sourcePath), 'utf8');
        }
      } catch {
        // A title without its file is reported where it is drawn.
      }
      known.set(sourcePath, html);
    }
    return known.get(sourcePath);
  };
}

/** The shot files of a film's titles and shapes that can be read, by their paths. */
export function readShotFiles(projectDir: string, doc: ParsedFilmDocument): Record<string, string> {
  const read = shotReader(projectDir);
  return Object.fromEntries(
    everyClip(doc)
      .filter(isTemplateClip)
      .flatMap(({ sourcePath }) => {
        const html = read(sourcePath);
        return html === undefined ? [] : [[sourcePath, html]];
      }),
  );
}

/**
 * Reads and revalidates a template clip's shot file from the project folder. The file must
 * sit directly in `shots/`, stay inside the project, and name the same template as the clip.
 */
export function readTemplateShot(projectDir: string, clip: ParsedClip): TemplateShot {
  if (!isTemplateClip(clip) || !SHOT_PATH_RE.test(clip.sourcePath)) {
    throw new Error('TEMPLATE_SHOT_INVALID');
  }
  let html: string;
  try {
    html = fs.readFileSync(resolveContainedPath(projectDir, clip.sourcePath), 'utf8');
  } catch {
    throw new Error('TEMPLATE_SHOT_MISSING');
  }
  const shot = parseTemplateShot(html);
  if (shot.templateId !== (clip.attrs['data-kator-template'] as TemplateId)) {
    throw new Error('TEMPLATE_SHOT_INVALID');
  }
  return shot;
}

/**
 * Times of a template clip in seconds: placement, its slice of the template, and the
 * template's own duration and fade (recorded on the clip, or stated by a first-version shot).
 */
export function templateClipTiming(
  clip: ParsedClip,
  shot: TemplateShot,
): {
  readonly atSec: number;
  readonly sourceInSec: number;
  readonly sourceOutSec: number;
  readonly templateDurationSec: number;
  readonly fadeSec: number;
} {
  const templateDurationSec = resolveTemplateDurationSeconds(clip.attrs, shot);
  return {
    atSec: rationalTimeToSeconds(clip.at),
    sourceInSec: rationalTimeToSeconds(clip.sourceIn),
    sourceOutSec: rationalTimeToSeconds(clip.sourceOut),
    templateDurationSec,
    fadeSec: templateFadeSeconds(templateDurationSec),
  };
}

/** Finds an enabled template clip by ID. */
export function findTemplateClip(doc: ParsedFilmDocument, clipId: string): ParsedClip | null {
  return (
    everyClip(doc).find((clip) => clip.id === clipId && !clip.disabled && isTemplateClip(clip)) ??
    null
  );
}

/** The text of every readable title clip, so the editor can show it for editing. */
export function readTemplateProps(
  projectDir: string,
  doc: ParsedFilmDocument,
  shotFiles?: Readonly<Record<string, string>>,
): Record<string, TemplateShot['props']> {
  const out: Record<string, TemplateShot['props']> = {};
  for (const clip of everyClip(doc)) {
    if (!isTemplateClip(clip)) continue;
    try {
      const staged = shotFiles?.[clip.sourcePath];
      out[clip.id] = (
        staged ? parseTemplateShot(staged) : readTemplateShot(projectDir, clip)
      ).props;
    } catch {
      // An unreadable title is reported where it is drawn; it just opens empty here.
    }
  }
  return out;
}
