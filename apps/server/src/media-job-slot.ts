/**
 * Gate 6 / Track D (PERF-08) — Shared low-profile background media job limiter.
 *
 * Enforces a single concurrent FFmpeg background job across waveform peaks, 540p proxies,
 * and contact-sheet generation so background media work never starves interactive preview.
 * Uses atomic FIFO slot handoff and exact queue-entry removal on cancellation.
 */

export const SHARED_LOW_PROFILE_MAX_CONCURRENT_JOBS = 1;
export const SHARED_LOW_PROFILE_MAX_QUEUED_JOBS = 16;

/**
 * What a job in the shared slot is for. A closed set, so a status can say what a preview is
 * waiting behind without naming files or carrying any payload.
 */
export const MEDIA_JOB_KINDS = [
  'preview',
  'contact-sheet',
  'frame-sheet',
  'title-card',
  'caption',
  'waveform',
  'beats',
  'audio-extraction',
  'subtitles',
  'local-ocr',
] as const;
export type MediaJobKind = (typeof MEDIA_JOB_KINDS)[number];

interface QueuedWaiter {
  readonly resolve: () => void;
  readonly reject: (err: Error) => void;
  readonly cleanup: () => void;
}

let running = 0;
const waiting: QueuedWaiter[] = [];
/** Kinds of the jobs holding the slot now, oldest first. Labels only; never affects order. */
const activeKinds: MediaJobKind[] = [];

export function getSharedMediaJobStats(): { readonly running: number; readonly queued: number } {
  return { running, queued: waiting.length };
}

/** The kind of the job holding the shared slot, or null when it is free or the job is unlabelled. */
export function activeSharedMediaJobKind(): MediaJobKind | null {
  return activeKinds[0] ?? null;
}

export async function withSharedMediaJobSlot<T>(
  task: () => Promise<T>,
  options: {
    readonly maxQueued?: number;
    readonly signal?: AbortSignal | undefined;
    readonly kind?: MediaJobKind | undefined;
  } = {},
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

  const label = options.kind;
  if (label) activeKinds.push(label);
  try {
    return await task();
  } finally {
    if (label) {
      const idx = activeKinds.indexOf(label);
      if (idx >= 0) activeKinds.splice(idx, 1);
    }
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
