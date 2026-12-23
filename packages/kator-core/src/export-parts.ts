/** Shortest part a split export makes; a shorter leftover joins the part before it. */
export const EXPORT_PART_MIN_SECONDS = 1;
/** Most files one split export makes. */
export const EXPORT_PARTS_MAX = 200;

export interface ExportPartRange {
  readonly startSec: number;
  readonly endSec: number;
}

/**
 * Divides `[startSec, endSec)` into consecutive parts of `splitSec`, cut on whole frames so no
 * frame is lost or repeated between files. The last part takes what is left.
 */
export function planExportParts(
  range: ExportPartRange,
  splitSec: number,
  fps: number,
): ExportPartRange[] {
  const { startSec, endSec } = range;
  if (
    ![startSec, endSec, splitSec, fps].every(Number.isFinite) ||
    fps <= 0 ||
    splitSec < EXPORT_PART_MIN_SECONDS ||
    endSec <= startSec
  ) {
    throw new Error('EXPORT_SPLIT_INVALID');
  }
  const step = Math.max(1, Math.round(splitSec * fps));
  const totalFrames = Math.round((endSec - startSec) * fps);
  const minFrames = Math.ceil(EXPORT_PART_MIN_SECONDS * fps - 1e-6);
  const whole = Math.floor(totalFrames / step);
  const count = Math.max(1, totalFrames - whole * step >= minFrames ? whole + 1 : whole);
  if (count > EXPORT_PARTS_MAX) throw new Error('EXPORT_SPLIT_TOO_MANY_PARTS');
  return Array.from({ length: count }, (_, i) => ({
    startSec: startSec + (i * step) / fps,
    endSec: i === count - 1 ? endSec : startSec + ((i + 1) * step) / fps,
  }));
}
