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
 * Work for an agent that can take longer than one call of a tool. Jobs start in the
 * order they came, `atOnce` of them at a time. A call waits a while and otherwise gets a job ID,
 * with which the next call goes on waiting.
 */
export class WaitingJobs<T extends object> {
  private readonly jobs = new Map<string, Job<T>>();
  /** Starts the next jobs, oldest first, when others end. */
  private readonly queue: (() => void)[] = [];
  private running = 0;

  constructor(
    /** Tells the agent how to go on waiting. */
    private readonly note: string,
    private readonly waitMs = WAIT_MS,
    private readonly atOnce = 1,
  ) {}

  /** Starts the job, or joins the one that is running or made. One that failed starts again. */
  run(
    jobId: string,
    work: (signal: AbortSignal, progress: (fraction: number) => void) => Promise<T>,
    signal?: AbortSignal,
    /** How long this first call waits. Shorter lets the agent go on with other work meanwhile. */
    firstWaitMs = this.waitMs,
  ) {
    let job = this.jobs.get(jobId);
    if (!job || job.state === 'failed') job = this.start(jobId, work);
    const wanted = job;
    // Nobody may be waiting when the turn is stopped.
    const stop = () => this.stopUnwanted(jobId, wanted);
    signal?.addEventListener('abort', stop, { once: true });
    void wanted.result
      .catch(() => undefined)
      .then(() => signal?.removeEventListener('abort', stop));
    return this.wait(jobId, wanted, signal, firstWaitMs);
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
    const turn = new Promise<void>((resolve) => this.queue.push(resolve));
    const result = turn.then(() => {
      if (controller.signal.aborted) {
        throw new ServerOperationError('PROVIDER_UNAVAILABLE', 'The work was stopped', 409);
      }
      return work(controller.signal, (fraction) => (job.done = fraction));
    });
    const job: Job<T> = { result, controller, done: 0, waiting: 0, state: 'open' };
    const end = (state: 'made' | 'failed') => () => {
      job.state = state;
      this.running -= 1;
      this.startNext();
    };
    result.then(end('made'), end('failed'));
    this.jobs.delete(jobId);
    this.jobs.set(jobId, job);
    for (const [id, old] of this.jobs) {
      if (this.jobs.size <= REMEMBERED_JOBS) break;
      if (old.state !== 'open') this.jobs.delete(id);
    }
    this.startNext();
    return job;
  }

  private startNext(): void {
    while (this.running < this.atOnce && this.queue.length) {
      this.running += 1;
      this.queue.shift()!();
    }
  }

  /** Ends work that no call waits for. */
  private stopUnwanted(jobId: string, job: Job<T>): void {
    if (job.waiting > 0 || job.state !== 'open') return;
    job.controller.abort();
    if (this.jobs.get(jobId) === job) this.jobs.delete(jobId);
  }

  private async wait(jobId: string, job: Job<T>, signal?: AbortSignal, waitMs = this.waitMs) {
    const done = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    job.waiting += 1;
    try {
      const made = await Promise.race([
        job.result,
        new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), waitMs))),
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
      if (signal?.aborted) this.stopUnwanted(jobId, job);
    }
  }
}
