/**
 * Which audio stream an asset plays, is exported with and draws a waveform for (ADR-M1-02).
 * Pure types and helpers with no imports, so the proxy builder can use them without a cycle.
 *
 * - `stream`: map exactly this stream by its absolute index.
 * - `none`: the file has no audio; map none and add none.
 * - `legacy`: no selection is recorded on a file registered before this rule; today's behavior
 *   (FFmpeg's default pick) is kept exactly, so an existing project never switches tracks.
 */
export type PlaybackAudio =
  | {
      readonly kind: 'stream';
      readonly streamIndex: number;
      readonly codecName: string;
      /** How long after the picture this stream starts, in whole ms; absent when it does not. */
      readonly delayMs?: number;
    }
  | { readonly kind: 'none' }
  | { readonly kind: 'legacy' };

/** The `-map` argument for a resolved stream, or null when none is mapped explicitly. */
export function audioMapArg(audio: PlaybackAudio): string | null {
  return audio.kind === 'stream' ? `0:${String(audio.streamIndex)}` : null;
}

/** A cache-key suffix; empty for `legacy`, so existing derived files keep their keys. */
export function audioKeySuffix(audio: PlaybackAudio): string {
  if (audio.kind === 'stream') {
    return `-a${String(audio.streamIndex)}${audio.delayMs ? `-d${String(audio.delayMs)}` : ''}`;
  }
  if (audio.kind === 'none') return '-a-none';
  return '';
}
