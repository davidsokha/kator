import fs from 'node:fs';
import type { TemplateId } from '@kator/contracts';
import {
  parseTemplateShot,
  rationalTimeToSeconds,
  resolveTemplateDurationSeconds,
  templateFadeSeconds,
  type ParsedClip,
  type ParsedFilmDocument,
  type TemplateShot,
} from '@kator/core';
import { resolveContainedPath } from '../security.js';

const SHOT_PATH_RE = /^shots\/[A-Za-z0-9._-]{1,128}\.html$/;
const TEMPLATE_IDS: readonly string[] = ['editorial_title', 'lower_third', 'callout'];

/** A clip written by `applyTemplate`: an iframe naming one of the three templates. */
export function isTemplateClip(clip: ParsedClip): boolean {
  const id = clip.attrs['data-kator-template'];
  return clip.tag === 'iframe' && typeof id === 'string' && TEMPLATE_IDS.includes(id);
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
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      if (clip.id === clipId && !clip.disabled && isTemplateClip(clip)) return clip;
    }
  }
  return null;
}

/** The text of every readable title clip, so the editor can show it for editing. */
export function readTemplateProps(
  projectDir: string,
  doc: ParsedFilmDocument,
): Record<string, TemplateShot['props']> {
  const out: Record<string, TemplateShot['props']> = {};
  for (const clip of doc.tracks.flatMap((track) => track.clips)) {
    if (!isTemplateClip(clip)) continue;
    try {
      out[clip.id] = readTemplateShot(projectDir, clip).props;
    } catch {
      // An unreadable title is reported where it is drawn; it just opens empty here.
    }
  }
  return out;
}
