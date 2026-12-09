import type { RationalTime } from '@kator/contracts';
import {
  addRationalTime,
  convertRationalTime,
  createRationalTime,
  formatMediaFragmentSeconds,
} from '@kator/core';

export interface DevTimelineSource {
  readonly tag: 'video' | 'img' | 'audio';
  readonly id: string;
  readonly label: string;
  readonly aliasPath: string;
  readonly duration: RationalTime;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * Generates a deterministic 16-bit mono PCM WAV buffer with a soft fade-in/out two-tone chord
 * for dev/demo timeline visualization and playable browser audio without committing binary assets.
 */
export function buildSyntheticWavBuffer(durationSeconds: number, sampleRate = 16000): Buffer {
  const safeSeconds = Math.max(1, Math.min(30, durationSeconds));
  const totalSamples = Math.floor(safeSeconds * sampleRate);
  const dataBytes = totalSamples * 2;
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);

  const fadeSamples = Math.min(Math.floor(sampleRate * 0.15), Math.floor(totalSamples / 4));
  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRate;
    let envelope = 1;
    if (fadeSamples > 0) {
      if (i < fadeSamples) {
        envelope = i / fadeSamples;
      } else if (i > totalSamples - fadeSamples) {
        envelope = (totalSamples - i) / fadeSamples;
      }
    }
    // Gentle rhythmic phrasing keeps the synthetic bed pleasant to listen to and produces an
    // organic amplitude envelope when decoded into timeline waveforms.
    const phrase =
      0.52 + 0.32 * Math.sin(2 * Math.PI * 0.45 * t) + 0.16 * Math.sin(2 * Math.PI * 1.9 * t + 0.8);
    const pulse = 0.72 + 0.28 * Math.abs(Math.sin(Math.PI * 1.2 * t));
    const sample =
      0.14 *
      envelope *
      phrase *
      pulse *
      (0.65 * Math.sin(2 * Math.PI * 220 * t) + 0.35 * Math.sin(2 * Math.PI * 329.63 * t));
    const int16 = Math.max(-32767, Math.min(32767, Math.round(sample * 32767)));
    buffer.writeInt16LE(int16, 44 + i * 2);
  }

  return buffer;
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
    elements.push(
      source.tag === 'img' ? `  <img ${attrs}>` : `  <${source.tag} ${attrs}></${source.tag}>`,
    );
    cursor = addRationalTime(cursor, length);
  }
  return elements;
}
