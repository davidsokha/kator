import type { MediaBeats } from '@kator/contracts';
import { rationalTimeToSeconds } from '@kator/core';
import {
  BEAT_SAMPLE_RATE,
  MIN_BEAT_CONFIDENCE,
  SURE_BEAT_CONFIDENCE,
  detectBeatsInSlices,
} from './beat-detect.js';
import {
  AudioAnalysisRefusal,
  createAudioAnalysisRoute,
  decodeMonoPcm,
} from './media-audio-analysis.js';

/** Matches `/api/projects/<projectId>/media/<assetId>/beats`. */
export const MEDIA_BEATS_ROUTE =
  /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/media\/([A-Za-z0-9._-]{1,128})\/beats$/;

/** Long enough for any song; the samples are held in memory while they are analysed. */
const MAX_SECONDS = 20 * 60;

/** Beats of the sound an asset plays, worked out on this computer when asked for. */
export const serveMediaBeats = createAudioAnalysisRoute<MediaBeats>(
  'beats',
  async (asset, audio) => {
    const seconds = rationalTimeToSeconds(asset.duration);
    if (seconds > MAX_SECONDS) throw new AudioAnalysisRefusal(422, 'AUDIO_TOO_LONG');
    // The duration comes from the file, so the sound may run a little past it.
    const samples = new Float32Array(Math.ceil((seconds + 1) * BEAT_SAMPLE_RATE));
    let length = 0;
    let carry: Buffer | null = null;
    await decodeMonoPcm({
      locator: asset.locator,
      audio,
      sampleRate: BEAT_SAMPLE_RATE,
      onChunk: (chunk) => {
        const data: Buffer = carry ? Buffer.concat([carry, chunk]) : chunk;
        const usable = data.length - (data.length % 2);
        for (let at = 0; at < usable && length < samples.length; at += 2) {
          samples[length] = data.readInt16LE(at) / 32768;
          length += 1;
        }
        carry = usable < data.length ? data.subarray(usable) : null;
      },
    });
    const { beats, bpm, confidence } = await detectBeatsInSlices(samples.subarray(0, length));
    return {
      beats: beats.map((beat) => Math.round(beat * 1000) / 1000),
      bpm: bpm === null ? null : Math.round(bpm * 10) / 10,
      certainty:
        confidence >= SURE_BEAT_CONFIDENCE
          ? 'clear'
          : confidence >= MIN_BEAT_CONFIDENCE
            ? 'unsure'
            : 'none',
    };
  },
);
