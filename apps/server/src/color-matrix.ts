import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveRuntimeTool } from './runtime-tools.js';

const run = promisify(execFile);

/** How a video turns its stored luma and chroma into colours, as FFmpeg's `scale` names it. */
export interface ColorMatrix {
  readonly name: 'bt601' | 'bt709' | 'bt2020';
  /** False when the file does not say, and players have to assume it. */
  readonly stated: boolean;
}

/**
 * Reads a video's colour matrix. Many files do not state one; players then assume BT.709 for HD
 * and BT.601 below it, and so does this.
 */
export async function videoColorMatrix(
  file: string,
  height: number,
  options: { readonly ffprobeBin?: string; readonly signal?: AbortSignal } = {},
): Promise<ColorMatrix> {
  let stated = '';
  try {
    const { stdout } = await run(
      options.ffprobeBin ?? resolveRuntimeTool('ffprobe'),
      [
        ...['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0'],
        ...['-show_entries', 'stream=color_space', '-of', 'default=nw=1:nk=1', file],
      ],
      { timeout: 10_000, ...(options.signal ? { signal: options.signal } : {}) },
    );
    stated = stdout.trim();
  } catch (error) {
    if (options.signal?.aborted) throw new Error('EXPORT_CANCELLED', { cause: error });
  }
  if (stated === 'bt709') return { name: 'bt709', stated: true };
  if (stated.startsWith('bt2020')) return { name: 'bt2020', stated: true };
  if (stated === 'smpte170m' || stated === 'bt470bg') return { name: 'bt601', stated: true };
  return { name: height >= 720 ? 'bt709' : 'bt601', stated: false };
}
