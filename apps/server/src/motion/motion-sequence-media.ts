import { resolveContainedPath } from '../security.js';

/** Folder in a project's media area for baked motion pictures. */
export const MOTION_SEQUENCES_DIR = 'motion-sequences';
/** Media ID prefix for a baked motion picture, followed by its 64-hex cache key. */
export const MOTION_MEDIA_PREFIX = 'motion-';
const MOTION_MEDIA_ID = /^motion-([a-f0-9]{64})$/;

export function motionMediaId(cacheKey: string): string {
  return `${MOTION_MEDIA_PREFIX}${cacheKey}`;
}

export function motionCacheKeyFromMediaId(mediaId: string): string | null {
  return MOTION_MEDIA_ID.exec(mediaId)?.[1] ?? null;
}

/** The baked picture a motion media ID names, contained in the project's made-media folder. */
export function keptMotionClip(mediaDir: string, cacheKey: string): string {
  return resolveContainedPath(mediaDir, `${MOTION_SEQUENCES_DIR}/${cacheKey}.mp4`);
}
