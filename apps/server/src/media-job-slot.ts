/**
 * Gate 6 / Track D (PERF-08) — Shared low-profile background media job limiter.
 *
 * Enforces a single concurrent FFmpeg background job across waveform peaks, 540p proxies,
 * and contact-sheet generation so background media work never starves interactive preview.
 * Uses atomic FIFO slot handoff and exact queue-entry removal on cancellation.
 */

export const SHARED_LOW_PROFILE_MAX_CONCURRENT_JOBS = 1;
export const SHARED_LOW_PROFILE_MAX_QUEUED_JOBS = 16;

interface QueuedWaiter {
  readonly resolve: () => void;
  readonly reject: (err: Error) => void;
  readonly cleanup: () => void;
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
      const onAbort = () => {
        const idx = waiting.indexOf(entry);
        if (idx >= 0) waiting.splice(idx, 1);
        entry.cleanup();
        reject(new Error('FFmpeg job aborted'));
      };
      const entry: QueuedWaiter = {
        resolve: () => {
          entry.cleanup();
          resolve();
        },
        reject: (err) => {
          entry.cleanup();
          reject(err);
        },
        cleanup: () => {
          options.signal?.removeEventListener('abort', onAbort);
        },
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      waiting.push(entry);
    });
  } else {
    running += 1;
  }

  try {
    return await task();
  } finally {
    // Atomic FIFO handoff: transfer the running slot directly to the next queued waiter
    // without decrementing `running`, preventing newly arriving callers from overtaking it.
    const next = waiting.shift();
    if (next) {
      next.resolve();
    } else {
      running -= 1;
    }
  }
}
