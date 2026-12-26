/**
 * ffmpeg arguments for small preview frames: one thumbnail per asset and one filmstrip sprite of
 * evenly spaced frames per video. Shared by the Kator server's derivative route and the Vite
 * development media route, so both produce the same images. Pure and dependency-free, so the
 * Vite config can import it directly.
 */

/** Thumbnail height for media cards and still clips: sharp at 2x without decoding originals. */
export const THUMB_HEIGHT = 270;
/** Filmstrip tile height: sharp at 2x for the default video row, and still small to decode. */
export const FILMSTRIP_HEIGHT = 160;
/** Most frames in one filmstrip sprite; the web client asks for at most this many. */
export const FILMSTRIP_MAX_FRAMES = 60;
/** Bumped whenever the arguments below change, so cached frames are regenerated. */
export const FRAMES_ALGORITHM_VERSION = 1;

const OUTPUT = ['-q:v', '5', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'];

export function isValidFilmstripFrameCount(frames: number): boolean {
  return Number.isInteger(frames) && frames >= 1 && frames <= FILMSTRIP_MAX_FRAMES;
}

/** One JPEG frame scaled to `THUMB_HEIGHT`; videos are sampled shortly after the start. */
export function thumbnailArgs(input: string, seekSeconds: number | null): string[] {
  const seek = seekSeconds !== null && seekSeconds > 0 ? ['-ss', seekSeconds.toFixed(3)] : [];
  return [
    '-v',
    'error',
    '-nostdin',
    ...seek,
    '-i',
    input,
    '-frames:v',
    '1',
    '-vf',
    `scale=-2:${String(THUMB_HEIGHT)}`,
    ...OUTPUT,
  ];
}

/**
 * One JPEG for a project's card in the shape of the project (`aspect` is width / height), filled by
 * the picture. When the height is cropped, more of the upper part is kept, where faces usually are.
 */
export function coverArgs(input: string, seekSeconds: number | null, aspect: number): string[] {
  const width = 2 * Math.round((THUMB_HEIGHT * Math.min(4, Math.max(0.25, aspect))) / 2);
  const size = `${String(width)}:${String(THUMB_HEIGHT)}`;
  const args = thumbnailArgs(input, seekSeconds);
  args[args.indexOf('-vf') + 1] =
    `scale=${size}:force_original_aspect_ratio=increase,crop=${size}:(iw-ow)/2:(ih-oh)/3`;
  return args;
}

/** One sprite of `frames` evenly spaced frames side by side; the timeline picks tiles by time. */
export function filmstripArgs(input: string, frames: number, durationSeconds: number): string[] {
  return [
    '-v',
    'error',
    '-nostdin',
    '-an',
    '-sn',
    '-i',
    input,
    '-vf',
    `fps=${String(frames)}/${durationSeconds.toFixed(3)},scale=-2:${String(FILMSTRIP_HEIGHT)},tile=${String(frames)}x1`,
    '-frames:v',
    '1',
    ...OUTPUT,
  ];
}
