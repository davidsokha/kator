import type { RationalTime } from '@kator/contracts';
import {
  addRationalTime,
  convertRationalTime,
  createRationalTime,
  formatMediaFragmentSeconds,
} from '@kator/core';

export interface DevTimelineSource {
  readonly tag: 'video' | 'img';
  readonly id: string;
  readonly label: string;
  readonly aliasPath: string;
  readonly duration: RationalTime;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * Lays sources end to end on one track at exact project frames. Each clip covers the whole
 * source, rounded down to whole project frames so it never claims more than the source holds.
 * Times are written with three decimals, which `@kator/core` snaps back to the exact frame
 * (OpenFilm's 0.5 ms boundary). Sources shorter than one project frame are left out.
 */
export function layoutDevTimeline(
  sources: readonly DevTimelineSource[],
  timebase: { readonly rateNumerator: number; readonly rateDenominator: number },
): string[] {
  const elements: string[] = [];
  let cursor = createRationalTime('0', timebase.rateNumerator, timebase.rateDenominator);
  for (const source of sources) {
    const length = convertRationalTime(
      source.duration,
      timebase.rateNumerator,
      timebase.rateDenominator,
      'floor',
    );
    if (BigInt(length.ticks) <= 0n) continue;
    const out = formatMediaFragmentSeconds(length, 3);
    const at = formatMediaFragmentSeconds(cursor, 3);
    const attrs = `id="${escapeAttribute(source.id)}" data-label="${escapeAttribute(source.label)}" src="${escapeAttribute(source.aliasPath)}#t=0,${out}" at="${at}"`;
    elements.push(source.tag === 'video' ? `  <video ${attrs}></video>` : `  <img ${attrs}>`);
    cursor = addRationalTime(cursor, length);
  }
  return elements;
}
