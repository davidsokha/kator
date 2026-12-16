import type { OcrRegion } from '@kator/contracts';

/** Pixel rectangle sent to the native worker for its FFmpeg crop filter. */
export interface OcrPixelRegion {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Validates a normalized percentage region; returns null for anything outside 0..100. */
export function parseOcrRegion(raw: unknown): OcrRegion | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const x = record['x'];
  const y = record['y'];
  const w = record['w'];
  const h = record['h'];
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof w !== 'number' ||
    typeof h !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    x < 0 ||
    y < 0 ||
    w <= 0 ||
    h <= 0 ||
    x + w > 100 + 1e-9 ||
    y + h > 100 + 1e-9
  ) {
    return null;
  }
  return { x, y, w, h };
}

/**
 * Converts a normalized percentage subset of the source picture to even pixel bounds. The worker
 * crops its raw frames with these bounds, so chroma-friendly even coordinates/sizes are kept.
 */
export function ocrPixelRegion(
  region: OcrRegion,
  width: number,
  height: number,
): OcrPixelRegion | null {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 2 ||
    height < 2 ||
    width % 2 !== 0 ||
    height % 2 !== 0
  ) {
    return null;
  }
  const evenStart = (value: number, limit: number): number => {
    const even = Math.floor(value) & ~1;
    return Math.max(0, Math.min(limit, even));
  };
  const evenSpan = (value: number, limit: number): number => {
    const even = Math.floor(value) & ~1;
    return Math.max(2, Math.min(limit, even));
  };
  const x = evenStart((region.x / 100) * width, width - 2);
  const y = evenStart((region.y / 100) * height, height - 2);
  const w = evenSpan((region.w / 100) * width, width - x);
  const h = evenSpan((region.h / 100) * height, height - y);
  if (x + w > width || y + h > height) return null;
  return { x, y, w, h };
}
