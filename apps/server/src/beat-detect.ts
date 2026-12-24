/**
 * Beat detection: mono samples in, beat times in seconds out. No dependencies. Accuracy and limits
 * are in docs/research/beat-markers/README.md.
 *
 * 1. Onset strength: how much each mel band gets louder from one frame to the next.
 * 2. Tempo: autocorrelation over sliding windows, joined by a Viterbi path so it may drift.
 * 3. Beats: dynamic programming (Ellis 2007) over the onset strength at that tempo, with a
 *    little extra weight for the kick so the beat does not settle on the off-beat.
 *
 * The work is written as generators that pause often, so the server can answer other requests
 * while a long song is analysed.
 */

export const BEAT_SAMPLE_RATE = 22050;

export interface BeatOptions {
  readonly minBpm: number;
  readonly maxBpm: number;
  /** Centre and width (octaves) of the tempo preference. */
  readonly priorBpm: number;
  readonly priorOctaves: number;
  /** How strictly beats keep to the tempo. */
  readonly tightness: number;
  /** Cost of a tempo change of one octave between windows. */
  readonly tempoInertia: number;
  /** Extra weight for onsets in the kick range when choosing which pulse is the beat. */
  readonly kickWeight: number;
  /** Added to every beat, in seconds. */
  readonly offsetSeconds: number;
}

export const DEFAULT_BEAT_OPTIONS: BeatOptions = {
  minBpm: 50,
  maxBpm: 210,
  priorBpm: 105,
  priorOctaves: 0.9,
  tightness: 450,
  tempoInertia: 60,
  kickWeight: 0.25,
  offsetSeconds: 0.01,
};

/** Below this, treat the audio as having no beat; Khmer speech reached 0.23 while tuning. */
export const MIN_BEAT_CONFIDENCE = 0.25;
/** From this up, beats were nearly always right while tuning; between the two, ask for a check. */
export const SURE_BEAT_CONFIDENCE = 0.4;

export interface BeatResult {
  readonly beats: number[];
  /** Median tempo, or null when no beats were found. */
  readonly bpm: number | null;
  /** How regular the pulse is, 0..1: the typical self-similarity one beat apart. */
  readonly confidence: number;
}

const FFT_SIZE = 1024;
const HOP = 220;
const FPS = BEAT_SAMPLE_RATE / HOP;
const BANDS = 40;
const KICK_HZ = 130;
const WINDOW_SECONDS = 10;
const STEP_SECONDS = 2;
const TEMPI_PER_OCTAVE = 48;

function makeFft(size: number) {
  const bits = Math.log2(size);
  const cos = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
  const sin = Float64Array.from({ length: size / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / size));
  const reversed = Uint32Array.from({ length: size }, (_, i) => {
    let r = 0;
    for (let b = 0; b < bits; b += 1) r |= ((i >> b) & 1) << (bits - 1 - b);
    return r;
  });
  return (re: Float64Array, im: Float64Array) => {
    for (let i = 0; i < size; i += 1) {
      const j = reversed[i]!;
      if (j > i) {
        [re[i], re[j]] = [re[j]!, re[i]!];
        [im[i], im[j]] = [im[j]!, im[i]!];
      }
    }
    for (let half = 1; half < size; half *= 2) {
      const stride = size / (2 * half);
      for (let start = 0; start < size; start += 2 * half) {
        for (let k = 0; k < half; k += 1) {
          const a = start + k;
          const b = a + half;
          const c = cos[k * stride]!;
          const s = sin[k * stride]!;
          const tr = re[b]! * c + im[b]! * s;
          const ti = im[b]! * c - re[b]! * s;
          re[b] = re[a]! - tr;
          im[b] = im[a]! - ti;
          re[a] = re[a]! + tr;
          im[a] = im[a]! + ti;
        }
      }
    }
  };
}

const mel = (hz: number) => 2595 * Math.log10(1 + hz / 700);

export interface OnsetStrength {
  readonly full: Float32Array;
  readonly kick: Float32Array;
}

/** Onset strength for all bands together and for the kick range alone, one value per hop. */
function* onsetSteps(samples: Float32Array): Generator<void, OnsetStrength> {
  const frames = Math.floor(samples.length / HOP) + 1;
  const full = new Float32Array(frames);
  const kick = new Float32Array(frames);
  const fft = makeFft(FFT_SIZE);
  const window = Float64Array.from(
    { length: FFT_SIZE },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE),
  );
  const bins = FFT_SIZE / 2;
  const kickBins = Math.round((KICK_HZ * FFT_SIZE) / BEAT_SAMPLE_RATE);
  const top = mel(BEAT_SAMPLE_RATE / 2);
  const bandOf = Uint8Array.from({ length: bins }, (_, bin) =>
    Math.min(BANDS - 1, Math.floor((mel((bin * BEAT_SAMPLE_RATE) / FFT_SIZE) / top) * BANDS)),
  );
  const width = new Float64Array(BANDS);
  for (const band of bandOf) width[band]! += 1;
  let usedBands = 0;
  for (const w of width) if (w > 0) usedBands += 1;
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const energy = new Float64Array(BANDS);
  // Two frames back, so an onset spread over neighbouring windows still counts in full.
  let before = new Float64Array(BANDS + 1);
  let last = new Float64Array(BANDS + 1);
  for (let frame = 0; frame < frames; frame += 1) {
    if (frame % 64 === 63) yield;
    // Two real frames share one complex transform: even frames in `re`, odd frames in `im`.
    const odd = frame % 2 === 1;
    if (!odd) {
      const start = frame * HOP - FFT_SIZE / 2;
      for (let i = 0; i < FFT_SIZE; i += 1) {
        const at = start + i;
        re[i] = at >= 0 && at < samples.length ? samples[at]! * window[i]! : 0;
        const later = at + HOP;
        im[i] = later >= 0 && later < samples.length ? samples[later]! * window[i]! : 0;
      }
      fft(re, im);
    }
    energy.fill(0);
    let low = 0;
    for (let bin = 1; bin < bins; bin += 1) {
      const mirror = FFT_SIZE - bin;
      const real = odd ? im[bin]! + im[mirror]! : re[bin]! + re[mirror]!;
      const imaginary = odd ? re[mirror]! - re[bin]! : im[bin]! - im[mirror]!;
      const power = (real * real + imaginary * imaginary) / 4;
      energy[bandOf[bin]!]! += power;
      if (bin <= kickBins) low += power;
    }
    const now = new Float64Array(BANDS + 1);
    let rise = 0;
    for (let band = 0; band < BANDS; band += 1) {
      if (!width[band]) continue;
      now[band] = Math.log1p(energy[band]! / width[band]!);
      if (frame > 1) rise += Math.max(0, now[band]! - before[band]!);
    }
    now[BANDS] = Math.log1p(low / kickBins);
    if (frame > 1) kick[frame] = Math.max(0, now[BANDS]! - before[BANDS]!);
    full[frame] = rise / usedBands;
    before = last;
    last = now;
  }
  return { full, kick };
}

/** Subtracts the local mean (about a second) and scales to unit deviation. */
function normalize(envelope: Float32Array): Float32Array {
  const reach = Math.round(FPS / 2);
  const out = new Float32Array(envelope.length);
  let sum = 0;
  let count = 0;
  for (let i = -reach; i < envelope.length; i += 1) {
    if (i + reach < envelope.length) {
      sum += envelope[i + reach]!;
      count += 1;
    }
    if (i - reach - 1 >= 0) {
      sum -= envelope[i - reach - 1]!;
      count -= 1;
    }
    if (i >= 0) out[i] = Math.max(0, envelope[i]! - sum / count);
  }
  let square = 0;
  for (const v of out) square += v * v;
  const deviation = Math.sqrt(square / Math.max(1, out.length));
  if (deviation > 0) for (let i = 0; i < out.length; i += 1) out[i]! /= deviation;
  return out;
}

/** Beat period in frames for each step window, and how strongly the audio repeats at it. */
function* trackTempo(
  envelope: Float32Array,
  options: BeatOptions,
): Generator<void, { path: number[]; confidence: number }> {
  const octaves = Math.log2(options.maxBpm / options.minBpm);
  const count = Math.floor(octaves * TEMPI_PER_OCTAVE) + 1;
  const periods = Array.from(
    { length: count },
    (_, i) => (60 * FPS) / (options.minBpm * 2 ** (i / TEMPI_PER_OCTAVE)),
  );
  const prior = periods.map((period) => {
    const distance = Math.log2((60 * FPS) / period / options.priorBpm) / options.priorOctaves;
    return Math.exp(-0.5 * distance * distance);
  });
  const size = Math.min(envelope.length, Math.round(WINDOW_SECONDS * FPS));
  const step = Math.round(STEP_SECONDS * FPS);
  const steps = Math.max(1, Math.ceil((envelope.length - size) / step) + 1);
  const maxLag = Math.ceil(periods[0]! * 4) + 2;
  let score = new Float64Array(count);
  const back: Int16Array[] = [];
  const repeats: Float64Array[] = [];
  const lags = new Float64Array(maxLag + 1);
  for (let s = 0; s < steps; s += 1) {
    yield;
    const start = Math.min(s * step, envelope.length - size);
    for (let lag = 0; lag <= maxLag; lag += 1) {
      let sum = 0;
      for (let i = start + lag; i < start + size; i += 1) sum += envelope[i]! * envelope[i - lag]!;
      lags[lag] = lag < size ? sum / (size - lag) : 0;
    }
    const at = (lag: number) => {
      const i = Math.floor(lag);
      return i + 1 > maxLag ? 0 : lags[i]! + (lag - i) * (lags[i + 1]! - lags[i]!);
    };
    const zero = lags[0]! || 1;
    const local = periods.map(
      (period, i) =>
        (prior[i]! * (at(period) + 0.5 * at(2 * period) + 0.25 * at(4 * period))) / zero,
    );
    repeats.push(Float64Array.from(periods, (period) => at(period) / zero));
    const next = new Float64Array(count);
    const from = new Int16Array(count);
    for (let i = 0; i < count; i += 1) {
      let best = -Infinity;
      for (let j = 0; j < count; j += 1) {
        const move = Math.abs(i - j) / TEMPI_PER_OCTAVE;
        const value = score[j]! - (s ? options.tempoInertia * move * 0.1 : 0);
        if (value > best) {
          best = value;
          from[i] = j;
        }
      }
      next[i] = best + local[i]!;
    }
    score = next;
    back.push(from);
  }
  let index = score.reduce((best, v, i) => (v > score[best]! ? i : best), 0);
  const path = new Array<number>(steps);
  const regular: number[] = [];
  for (let s = steps - 1; s >= 0; s -= 1) {
    path[s] = periods[index]!;
    regular.push(repeats[s]![index]!);
    index = back[s]![index]!;
  }
  regular.sort((a, b) => a - b);
  return { path, confidence: Math.min(1, regular[regular.length >> 1]!) };
}

function periodAt(path: readonly number[], frame: number): number {
  // A window describes the audio around its centre.
  const step = (frame / FPS - WINDOW_SECONDS / 2) / STEP_SECONDS;
  return path[Math.max(0, Math.min(path.length - 1, Math.round(step)))]!;
}

function* trackBeats(
  envelope: Float32Array,
  path: readonly number[],
  tightness: number,
): Generator<void, number[]> {
  const n = envelope.length;
  const score = new Float64Array(n);
  const from = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i += 1) {
    if (i % 512 === 511) yield;
    const period = periodAt(path, i);
    // Onset strength around the frame; the narrow Gaussian forgives small timing differences.
    const spread = period / 32;
    let local = 0;
    for (let k = -Math.ceil(2 * spread); k <= 2 * spread; k += 1) {
      local += (envelope[i + k] ?? 0) * Math.exp(-0.5 * (k / spread) ** 2);
    }
    let best = 0;
    for (let j = Math.max(0, Math.ceil(i - 2 * period)); j <= i - period / 2; j += 1) {
      const value = score[j]! - tightness * Math.log((i - j) / period) ** 2;
      if (value > best) {
        best = value;
        from[i] = j;
      }
    }
    score[i] = local + best;
  }
  const tail = Math.max(0, Math.floor(n - periodAt(path, n - 1)));
  let end = tail;
  for (let i = tail; i < n; i += 1) if (score[i]! > score[end]!) end = i;
  const beats: number[] = [];
  for (let i = end; i >= 0; i = from[i]!) beats.push(i);
  return beats.reverse();
}

/** Strongest value within about 30 ms, averaged over the positions. */
function strengthAt(envelope: Float32Array, frames: readonly number[]): number {
  let sum = 0;
  for (const frame of frames) {
    let peak = 0;
    for (let k = -3; k <= 3; k += 1) peak = Math.max(peak, envelope[Math.round(frame) + k] ?? 0);
    sum += peak;
  }
  return frames.length ? sum / frames.length : 0;
}

function* beatSteps(
  strength: OnsetStrength,
  overrides: Partial<BeatOptions>,
): Generator<void, BeatResult> {
  const options = { ...DEFAULT_BEAT_OPTIONS, ...overrides };
  const envelope = normalize(strength.full);
  const kick = normalize(strength.kick);
  if (!envelope.some((v) => v > 0)) return { beats: [], bpm: null, confidence: 0 };
  const { path, confidence } = yield* trackTempo(envelope, options);
  const weighted = envelope.map((v, i) => v + options.kickWeight * kick[i]!);
  const frames = yield* trackBeats(weighted, path, options.tightness);
  // Nothing to mark before the music starts or after it ends.
  const audible = (frame: number) => strengthAt(envelope, [frame]) > 0.05;
  while (frames.length && !audible(frames[0]!)) frames.shift();
  while (frames.length && !audible(frames.at(-1)!)) frames.pop();
  if (frames.length < 4) return { beats: [], bpm: null, confidence: 0 };
  const gaps = frames.slice(1).map((frame, i) => frame - frames[i]!);
  gaps.sort((a, b) => a - b);
  return {
    beats: frames.map((frame) => Math.max(0, frame / FPS + options.offsetSeconds)),
    bpm: (60 * FPS) / gaps[gaps.length >> 1]!,
    confidence,
  };
}

function finish<T>(steps: Generator<void, T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

const SLICE_MS = 10;

async function finishInSlices<T>(steps: Generator<void, T>): Promise<T> {
  let since = performance.now();
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() - since > SLICE_MS) {
      await new Promise((resolve) => setImmediate(resolve));
      since = performance.now();
    }
  }
}

export function onsetStrength(samples: Float32Array): OnsetStrength {
  return finish(onsetSteps(samples));
}

export function beatsFromOnsets(
  strength: OnsetStrength,
  overrides: Partial<BeatOptions> = {},
): BeatResult {
  return finish(beatSteps(strength, overrides));
}

export function detectBeats(samples: Float32Array): BeatResult {
  return beatsFromOnsets(onsetStrength(samples));
}

/** The same result as `detectBeats`, letting other work run about every 10 ms. */
export async function detectBeatsInSlices(samples: Float32Array): Promise<BeatResult> {
  return finishInSlices(beatSteps(await finishInSlices(onsetSteps(samples)), {}));
}
