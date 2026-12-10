/**
 * Gate 6 / Track D (PERF-08) — Shared low-profile background media job limiter.
 *
 * Enforces a single concurrent FFmpeg background job across waveform peaks, 540p proxies,
 * and contact-sheet generation so background media work never starves interactive preview.
 */

export const SHARED_LOW_PROFILE_MAX_CONCURRENT_JOBS = 1;
export const SHARED_LOW_PROFILE_MAX_QUEUED_JOBS = 16;

interface QueuedWaiter {
  readonly resolve: () => void;
  readonly reject: (err: Error) => void;
}

let running = 0;
const waiting: QueuedWaiter[] = [];

export function getSharedMediaJobStats(): { readonly running: number; readonly queued: number } {
  return { running, queued: waiting.length };
}

export async function withSharedMediaJobSlot<T>(
  task: () => Promise<T>,
  options: { readonly maxQueued?: number; readonly signal?: AbortSignal } = {},
): Promise<T> {
  if (options.signal?.aborted) {
    throw new Error('FFmpeg job aborted');
  }
  const maxQueued = options.maxQueued ?? SHARED_LOW_PROFILE_MAX_QUEUED_JOBS;
  if (running >= SHARED_LOW_PROFILE_MAX_CONCURRENT_JOBS) {
    if (waiting.length >= maxQueued) {
      throw new Error('MEDIA_JOB_QUEUE_FULL');
    }
    await new Promise<void>((resolve, reject) => {
      const entry: QueuedWaiter = { resolve, reject };
      const onAbort = () => {
        const idx = waiting.indexOf(entry);
        if (idx >= 0) waiting.splice(idx, 1);
        reject(new Error('FFmpeg job aborted'));
      };
      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
        waiting.push({
          resolve: () => {
            options.signal?.removeEventListener('abort', onAbort);
            resolve();
          },
          reject: (err) => {
            options.signal?.removeEventListener('abort', onAbort);
            reject(err);
          },
        });
      } else {
        waiting.push(entry);
      }
    });
  }
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    waiting.shift()?.resolve();
  }
}
