const SOURCE_PEAK_BUCKETS = 480;
/** Source peak resolution: 100 buckets per second, bounded so long files stay cheap. */
const PEAKS_PER_SECOND = 100;
const MAX_SOURCE_PEAK_BUCKETS = 30000;
/** Screen pixels per waveform sample; the shape keeps this spacing at every clip width and zoom. */
export const WAVEFORM_BAR_PITCH = 2;
const MAX_WAVEFORM_BARS = 6000;
const MAX_CACHE_ENTRIES = 64;
const MIN_AUDIBLE_PEAK = 0.002;

const decodedPeaksCache = new Map<string, Float32Array | null>();
const inflightDecodes = new Map<string, Promise<Float32Array | null>>();

let sharedDecodeContext: BaseAudioContext | null = null;

function getDecodeContext(): BaseAudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedDecodeContext) return sharedDecodeContext;
  const OfflineCtx =
    window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  if (OfflineCtx) {
    try {
      sharedDecodeContext = new OfflineCtx(1, 1, 44100);
      return sharedDecodeContext;
    } catch {
      // Fall through to standard AudioContext if OfflineAudioContext is restricted.
    }
  }
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    sharedDecodeContext = new AudioCtx();
    return sharedDecodeContext;
  } catch {
    return null;
  }
}

function setCachedPeaks(previewUrl: string, peaks: Float32Array | null): void {
  if (decodedPeaksCache.has(previewUrl)) {
    decodedPeaksCache.delete(previewUrl);
  } else if (decodedPeaksCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = decodedPeaksCache.keys().next().value;
    if (oldest !== undefined) decodedPeaksCache.delete(oldest);
  }
  decodedPeaksCache.set(previewUrl, peaks);
}

/** Downsamples a decoded AudioBuffer into normalized peak buckets in [0, 1]. */
export function extractAudioBufferPeaks(
  buffer: Pick<AudioBuffer, 'numberOfChannels' | 'length' | 'getChannelData'>,
  bucketCount = SOURCE_PEAK_BUCKETS,
): Float32Array | null {
  const safeBuckets = Math.max(1, Math.floor(bucketCount));
  if (buffer.length <= 0 || buffer.numberOfChannels <= 0) return null;

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    channels.push(buffer.getChannelData(ch));
  }

  const raw = new Float32Array(safeBuckets);
  let maxPeak = 0;
  for (let b = 0; b < safeBuckets; b += 1) {
    const start = Math.floor((b * buffer.length) / safeBuckets);
    const end = Math.max(start + 1, Math.floor(((b + 1) * buffer.length) / safeBuckets));
    const stride = Math.max(1, Math.floor((end - start) / 64));
    let bucketMax = 0;
    for (let ch = 0; ch < channels.length; ch += 1) {
      const data = channels[ch]!;
      for (let idx = start; idx < end; idx += stride) {
        const sample = Math.abs(data[idx] ?? 0);
        if (sample > bucketMax) bucketMax = sample;
      }
    }
    raw[b] = bucketMax;
    if (bucketMax > maxPeak) maxPeak = bucketMax;
  }

  if (maxPeak < MIN_AUDIBLE_PEAK) return null;

  const normalized = new Float32Array(safeBuckets);
  for (let b = 0; b < safeBuckets; b += 1) {
    normalized[b] = Math.min(1, raw[b]! / maxPeak);
  }
  return normalized;
}

const SERVER_MEDIA_URL = /^(.*\/api\/projects\/[^/?#]+\/media\/[^/?#]+)(\?.*)$/;

/**
 * The Kator server's peaks URL for one of its media URLs (same grant), or null for media it does
 * not serve, such as dev files read straight from Vite.
 */
export function serverPeaksUrl(previewUrl: string): string | null {
  const match = SERVER_MEDIA_URL.exec(previewUrl);
  return match?.[1] && match[2] ? `${match[1]}/peaks${match[2]}` : null;
}

/** Cache key that ignores the grant, so a refreshed grant reuses the same peaks. */
function cacheKey(previewUrl: string): string {
  return previewUrl.replace(/([?&])grant=[^&#]*&?/, '$1').replace(/[?&]$/, '');
}

/** Synchronously returns cached decoded peaks if already computed, or undefined if pending. */
export function getCachedMediaWaveformPeaks(previewUrl: string): Float32Array | null | undefined {
  return decodedPeaksCache.get(cacheKey(previewUrl));
}

async function fetchServerPeaks(peaksUrl: string, key: string): Promise<Float32Array | null> {
  const response = await fetch(peaksUrl);
  // A failed request (for example during a server restart) is not cached, so it is tried again.
  if (!response.ok) return null;
  const body = (await response.json()) as { peaks?: unknown };
  if (body.peaks === null) {
    setCachedPeaks(key, null);
    return null;
  }
  if (typeof body.peaks !== 'string') return null;
  const binary = atob(body.peaks);
  const peaks = new Float32Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) peaks[i] = binary.charCodeAt(i) / 255;
  setCachedPeaks(key, peaks.length > 0 ? peaks : null);
  return peaks.length > 0 ? peaks : null;
}

/**
 * Loads waveform peaks for a media preview URL: from the Kator server's peaks route when the URL is
 * server media (a few KB, computed once there), otherwise by downloading and decoding the file in
 * the browser. Returns null for media without audible audio; results are cached per asset.
 */
export function loadMediaWaveformPeaks(previewUrl: string): Promise<Float32Array | null> {
  const key = cacheKey(previewUrl);
  if (decodedPeaksCache.has(key)) {
    return Promise.resolve(decodedPeaksCache.get(key) ?? null);
  }
  const existing = inflightDecodes.get(key);
  if (existing) return existing;

  const peaksUrl = serverPeaksUrl(previewUrl);
  if (peaksUrl && typeof fetch === 'function') {
    const promise = fetchServerPeaks(peaksUrl, key)
      .catch(() => null)
      .finally(() => inflightDecodes.delete(key));
    inflightDecodes.set(key, promise);
    return promise;
  }

  const ctx = getDecodeContext();
  if (!ctx || typeof fetch !== 'function') {
    return Promise.resolve(null);
  }

  const promise = (async () => {
    try {
      const response = await fetch(previewUrl);
      // A failed fetch (for example while the server restarts) is not cached, so it is tried again.
      if (!response.ok) return null;
      const bytes = await response.arrayBuffer();
      const decoded = await ctx.decodeAudioData(bytes.slice(0));
      const buckets = Math.min(
        MAX_SOURCE_PEAK_BUCKETS,
        Math.max(SOURCE_PEAK_BUCKETS, Math.round(decoded.duration * PEAKS_PER_SECOND)),
      );
      const peaks = extractAudioBufferPeaks(decoded, buckets);
      setCachedPeaks(key, peaks);
      return peaks;
    } catch {
      return null;
    } finally {
      inflightDecodes.delete(key);
    }
  })();

  inflightDecodes.set(key, promise);
  return promise;
}

/** Slices a normalized peak array into integer bar heights (2..96) for a trimmed clip range. */
export function sliceWaveformPeaks(
  peaks: Float32Array,
  startRatio: number,
  endRatio: number,
  barCount: number,
): number[] {
  const safeCount = Math.max(1, Math.floor(barCount));
  const clampedStart = Math.max(0, Math.min(1, startRatio));
  const clampedEnd = Math.max(clampedStart + 1 / peaks.length, Math.min(1, endRatio));
  const startFloat = clampedStart * peaks.length;
  const spanFloat = Math.max(1, (clampedEnd - clampedStart) * peaks.length);

  const heights = new Array<number>(safeCount);
  for (let i = 0; i < safeCount; i += 1) {
    const lo = Math.max(0, Math.floor(startFloat + (i / safeCount) * spanFloat));
    const hi = Math.min(
      peaks.length,
      Math.max(lo + 1, Math.ceil(startFloat + ((i + 1) / safeCount) * spanFloat)),
    );
    let peak = 0;
    for (let idx = lo; idx < hi; idx += 1) {
      if (peaks[idx]! > peak) peak = peaks[idx]!;
    }
    heights[i] = Math.min(96, Math.max(2, Math.round(2 + Math.pow(peak, 0.82) * 94)));
  }
  return heights;
}

/**
 * Builds one filled SVG shape rising from the bottom edge, from heights in 0..100. Points are
 * `WAVEFORM_BAR_PITCH` apart and the viewBox is `(peaks.length - 1) * pitch` wide, so the shape is
 * never stretched.
 */
export function buildWaveformSvgPath(peaks: readonly number[], pitch = WAVEFORM_BAR_PITCH): string {
  if (peaks.length === 0) return '';
  const points = peaks.map((h, i) => `L${String(i * pitch)},${String(100 - h)}`);
  return `M0,100${points.join('')}L${String((peaks.length - 1) * pitch)},100Z`;
}

/** Sample count for a clip pixel width at a fixed spacing. */
export function waveformBarCountForWidth(widthPx: number): number {
  return Math.max(2, Math.min(MAX_WAVEFORM_BARS, Math.round(widthPx / WAVEFORM_BAR_PITCH) + 1));
}
