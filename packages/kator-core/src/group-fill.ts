import type { MediaAssetRecord } from '@kator/contracts';
import { layoutDrawnShape } from './drawn-shape.js';
import { clipTimelineDuration, type ParsedClip } from './film.js';
import type { FilmGroup } from './groups.js';
import { clipKeyframes } from './keyframes.js';
import {
  clipBlend,
  clipFades,
  clipFraming,
  clipLook,
  framingRect,
  turnedSize,
  type PixelRect,
} from './reel.js';
import { clipShape } from './shape.js';
import { rationalTimeToSeconds } from './timing.js';
import type { PropsOf } from './title-props.js';

/** Pictures and footage in these formats have no see-through parts. */
const OPAQUE_CODECS = new Set(['h264', 'hevc', 'av1', 'mpeg4', 'mjpeg', 'jpeg']);

/**
 * Whether a piece of the group blends. The group is then drawn on a picture of its own, so that the
 * piece mixes with the others in it, whatever settings the group has.
 */
export function groupBlends(group: Pick<FilmGroup, 'tracks'>): boolean {
  return group.tracks.some(({ clips }) => clips.some((piece) => clipBlend(piece) !== null));
}

/**
 * Whether a group surely fills the whole stage for as long as it is shown, because one footage or
 * box in it does. False when that is not known, as for a box without its `props`.
 */
export function groupFills(
  group: FilmGroup,
  stage: { readonly width: number; readonly height: number },
  assetOf: (piece: ParsedClip) => Pick<MediaAssetRecord, 'codec' | 'width' | 'height'> | undefined,
  propsOf: PropsOf = () => undefined,
): boolean {
  if ((clipLook(group.clip)?.opacity ?? 100) < 100) return false;
  const [from, to] = [group.clip.sourceIn, group.clip.sourceOut].map(rationalTimeToSeconds);
  const covers = ({ x, y, width, height }: PixelRect) =>
    x <= 0 && y <= 0 && x + width >= stage.width && y + height >= stage.height;
  const fills = (piece: ParsedClip): boolean => {
    const at = rationalTimeToSeconds(piece.at);
    const end = at + rationalTimeToSeconds(clipTimelineDuration(piece));
    // What lies below a blended picture is a part of what is seen.
    if (clipBlend(piece)) return false;
    if (piece.disabled || at > from! + 0.001 || end < to! - 0.001) return false;
    const look = clipLook(piece);
    const framing = clipFraming(piece);
    if (clipShape(piece) || clipFades(piece) || (look?.opacity ?? 100) < 100) return false;
    if (framing?.angle || framing?.crop) return false;
    const changes = clipKeyframes(piece).flatMap(({ atMs: _at, ease: _ease, ...values }) =>
      Object.entries(values),
    );
    if (piece.tag === 'iframe') {
      const props = propsOf(piece);
      if (props?.['shape'] !== 'rectangle' || props['filled'] === false || props['round']) {
        return false;
      }
      // Only keyframes of the opacity keep a box from fading in and out by itself.
      if (framing || props['motion'] || !changes.length) return false;
      if (changes.some(([key, value]) => key !== 'opacity' || value !== 100)) return false;
      const { box } = layoutDrawnShape({ ...props, shape: 'rectangle' }, stage);
      return covers({ x: box.x, y: box.y, width: box.w, height: box.h });
    }
    const asset = assetOf(piece);
    if (!asset?.width || !asset.height || !OPAQUE_CODECS.has(asset.codec)) return false;
    if (changes.some(([key]) => key !== 'volume')) return false;
    return covers(framingRect(framing, turnedSize(asset, look), stage));
  };
  return group.tracks.some(
    (track) => track.attrs['hidden'] === undefined && track.clips.some(fills),
  );
}
