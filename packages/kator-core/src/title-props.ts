import type { MediaAssetRecord, SafeScalar } from '@kator/contracts';
import type { ParsedClip } from './film.js';
import {
  clipFraming,
  clipLook,
  framingRect,
  shownPicture,
  turnedSize,
  type PixelRect,
} from './reel.js';
import {
  isTemplateId,
  layoutTemplate,
  normalizeTemplateProps,
  parseTemplateShot,
  placedTitleBox,
  titleBox,
} from './templates.js';

/** The text and design of a title or drawn shape, which `film.html` leaves to its shot file. */
export type PropsOf = (clip: ParsedClip) => Readonly<Record<string, SafeScalar>> | undefined;

/** Reads a shot file by its path in the project; undefined when it is not there. */
export type ReadShot = (sourcePath: string) => string | undefined;

/** Looks up designs in the given shot files. What cannot be read is not known. */
export function propsFrom(readShot: ReadShot): PropsOf {
  return (clip) => {
    if (clip.tag !== 'iframe' || !isTemplateId(clip.attrs['data-kator-template'])) return undefined;
    try {
      const html = readShot(clip.sourcePath);
      return html === undefined ? undefined : { ...parseTemplateShot(html).props };
    } catch {
      return undefined;
    }
  };
}

/**
 * What a picture, title or shape covers of the stage by its own settings, without its keyframes:
 * the whole stage where that is not known, and null where it lies outside.
 */
export function restingBox(
  clip: ParsedClip,
  stage: { readonly width: number; readonly height: number },
  asset: Pick<MediaAssetRecord, 'width' | 'height'> | undefined,
  props: ReturnType<PropsOf>,
): PixelRect | null {
  const framing = clipFraming(clip);
  let rect: PixelRect = { x: 0, y: 0, ...stage };
  const templateId = clip.attrs['data-kator-template'];
  if (props && isTemplateId(templateId)) {
    try {
      const design = normalizeTemplateProps(templateId, 1, props);
      rect = placedTitleBox(titleBox(layoutTemplate(templateId, design, stage)), framing, stage);
    } catch {
      // Not known, or it does not fit and is not drawn either.
    }
  } else if (asset?.width && asset.height) {
    rect = framingRect(framing, turnedSize(asset, clipLook(clip)), stage);
  }
  const { bounds } = shownPicture(framing, rect);
  const x = Math.max(0, bounds.x);
  const y = Math.max(0, bounds.y);
  const width = Math.min(stage.width, bounds.x + bounds.width) - x;
  const height = Math.min(stage.height, bounds.y + bounds.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}
