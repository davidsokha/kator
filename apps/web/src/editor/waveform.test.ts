import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildWaveformSvgPath,
  extractAudioBufferPeaks,
  getCachedMediaWaveformPeaks,
  loadMediaWaveformPeaks,
  serverPeaksUrl,
  sliceWaveformPeaks,
  waveformBarCountForWidth,
} from './waveform.js';

describe('waveform utilities', () => {
  it('returns null for empty or effectively silent audio buffers', () => {
    expect(
      extractAudioBufferPeaks({
        numberOfChannels: 1,
        length: 0,
        getChannelData: () => new Float32Array(0),
      }),
    ).toBeNull();

    expect(
      extractAudioBufferPeaks({
        numberOfChannels: 1,
        length: 1000,
        getChannelData: () => new Float32Array(1000).fill(0.0005),
      }),
    ).toBeNull();
  });

  it('extracts normalized multi-channel peak buckets and slices trimmed subranges', () => {
    const ch0 = new Float32Array(400);
    const ch1 = new Float32Array(400);
    for (let i = 0; i < 200; i += 1) ch0[i] = 0.25;
    for (let i = 200; i < 400; i += 1) ch1[i] = 0.5;

    const peaks = extractAudioBufferPeaks(
      {
        numberOfChannels: 2,
        length: 400,
        getChannelData: (c) => (c === 0 ? ch0 : ch1),
      },
      20,
    );
    expect(peaks).not.toBeNull();
    expect(peaks!.length).toBe(20);
    expect(peaks![0]).toBeCloseTo(0.5, 4);
    expect(peaks![19]).toBeCloseTo(1, 4);

    const firstHalf = sliceWaveformPeaks(peaks!, 0, 0.5, 4);
    const secondHalf = sliceWaveformPeaks(peaks!, 0.5, 1, 4);
    expect(firstHalf.every((v) => v < secondHalf[0]!)).toBe(true);
    expect(secondHalf[0]).toBe(96);
  });

  it('builds one filled shape from the bottom edge', () => {
    expect(buildWaveformSvgPath([20, 80, 50])).toBe('M0,100L0,80L2,20L4,50L4,100Z');
    expect(buildWaveformSvgPath([])).toBe('');
  });

  it('keeps one point per 2px so short and long clips look the same', () => {
    expect(waveformBarCountForWidth(1)).toBe(2);
    expect(waveformBarCountForWidth(480)).toBe(241);
    expect(waveformBarCountForWidth(1_000_000)).toBe(6000);
  });
});

describe('server waveform peaks', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('maps server media URLs to their peaks route and leaves other URLs alone', () => {
    expect(serverPeaksUrl('http://127.0.0.1:4173/api/projects/p1/media/a-1?grant=1.abc')).toBe(
      'http://127.0.0.1:4173/api/projects/p1/media/a-1/peaks?grant=1.abc',
    );
    expect(serverPeaksUrl('/__kator-dev-media/files/a.mp4')).toBeNull();
    expect(serverPeaksUrl('http://127.0.0.1:4173/api/projects/p1/media/a-1')).toBeNull();
  });

  it('decodes server peaks, caches them per asset across grants, and retries failures', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ peaksPerSecond: 100, peaks: btoa('\x00\x80\xff') }), {
          status: 200,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const url = 'http://127.0.0.1:4173/api/projects/p1/media/a-peaks?grant=1.old';

    expect(await loadMediaWaveformPeaks(url)).toBeNull();
    expect(getCachedMediaWaveformPeaks(url)).toBeUndefined();

    const peaks = await loadMediaWaveformPeaks(url);
    expect(Array.from(peaks!).map((v) => Math.round(v * 255))).toEqual([0, 128, 255]);
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:4173/api/projects/p1/media/a-peaks/peaks?grant=1.old',
    );
    // A fresh grant for the same asset reuses the cached peaks.
    expect(getCachedMediaWaveformPeaks(url.replace('1.old', '2.new'))).toBe(peaks);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
