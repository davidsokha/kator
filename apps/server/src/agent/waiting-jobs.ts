import { ServerOperationError } from '../project/project-manager.js';

/** Clients allow about a minute for one call. */
const WAIT_MS = 45_000;
const REMEMBERED_JOBS = 20;

interface Job<T> {
  readonly result: Promise<T>;
  readonly controller: AbortController;
  done: number;
  waiting: number;
  state: 'open' | 'made' | 'failed';
}

/**
 * Work for an agent that can take longer than one call of a tool. Jobs run one at a time. A call
 * waits a while and otherwise gets a job ID, with which the next call goes on waiting.
 */
export class WaitingJobs<T extends object> {
  private readonly jobs = new Map<string, Job<T>>();
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    /** Tells the agent how to go on waiting. */
    private readonly note: string,
    private readonly waitMs = WAIT_MS,
  ) {}

  /** Starts the job, or joins the one that is running or made. One that failed starts again. */
  run(
    jobId: string,
    work: (signal: AbortSignal, progress: (fraction: number) => void) => Promise<T>,
    signal?: AbortSignal,
  ) {
    let job = this.jobs.get(jobId);
    if (!job || job.state === 'failed') job = this.start(jobId, work);
    return this.wait(jobId, job, signal);
  }

  /** Waits for a job that an earlier call left running. */
  async resume(jobId: unknown, signal?: AbortSignal) {
    const job = typeof jobId === 'string' ? this.jobs.get(jobId) : undefined;
    if (!job) throw new ServerOperationError('MISSING_ASSET', 'Unknown job', 404);
    return this.wait(jobId as string, job, signal);
  }

  /** Stops everything, when Kator closes. */
  close(): void {
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
  }

  private start(
    jobId: string,
    work: (signal: AbortSignal, progress: (fraction: number) => void) => Promise<T>,
  ): Job<T> {
    const controller = new AbortController();
    const result = this.last.then(() => {
      if (controller.signal.aborted) {
        throw new ServerOperationError('PROVIDER_UNAVAILABLE', 'The work was stopped', 409);
      }
      return work(controller.signal, (fraction) => (job.done = fraction));
    });
    const job: Job<T> = { result, controller, done: 0, waiting: 0, state: 'open' };
    this.last = result.then(
      () => (job.state = 'made'),
      () => (job.state = 'failed'),
    );
    this.jobs.delete(jobId);
    this.jobs.set(jobId, job);
    for (const [id, old] of this.jobs) {
      if (this.jobs.size <= REMEMBERED_JOBS) break;
      if (old.state !== 'open') this.jobs.delete(id);
    }
    return job;
  }

  private async wait(jobId: string, job: Job<T>, signal?: AbortSignal) {
    const done = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    job.waiting += 1;
    try {
      const made = await Promise.race([
        job.result,
        new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), this.waitMs))),
        new Promise<never>((_resolve, reject) => {
          const stop = () =>
            reject(new ServerOperationError('PROVIDER_UNAVAILABLE', 'The turn was stopped', 409));
          if (signal?.aborted) stop();
          signal?.addEventListener('abort', stop, { once: true, signal: done.signal });
        }),
      ]);
      if (made) return { status: 'completed' as const, ...made };
      const percent = Math.floor(100 * job.done);
      return { status: 'running' as const, jobId, percent, note: this.note };
    } finally {
      clearTimeout(timer);
      done.abort();
      job.waiting -= 1;
      // A stopped turn stops its work, unless another call wants the same.
      if (signal?.aborted && job.waiting === 0 && job.state === 'open') {
        job.controller.abort();
        this.jobs.delete(jobId);
      }
    }
  }
}
