import { describe, expect, it, vi } from 'vitest';
import { WaitingJobs } from './waiting-jobs.js';

/** Work that ends when told to, and records whether it was stopped. */
function task() {
  let finish = () => undefined as void;
  const stopped = vi.fn();
  const work = (signal: AbortSignal) =>
    new Promise<{ readonly made: true }>((resolve, reject) => {
      finish = () => resolve({ made: true });
      signal.addEventListener('abort', () => {
        stopped();
        reject(new Error('stopped'));
      });
    });
  return { work, stopped, finish: () => finish() };
}

describe('work an agent does not wait for', () => {
  it('goes on after a short first wait and is collected later', async () => {
    const jobs = new WaitingJobs<{ readonly made: true }>('later', 5_000);
    const one = task();
    const two = task();
    const turn = new AbortController();
    const first = await jobs.run('one', one.work, turn.signal, 5);
    expect(first).toMatchObject({ status: 'running', jobId: 'one', note: 'later' });
    expect(await jobs.run('two', two.work, turn.signal, 5)).toMatchObject({ status: 'running' });
    one.finish();
    expect(await jobs.resume('one', turn.signal)).toEqual({ status: 'completed', made: true });
    const second = jobs.resume('two', turn.signal);
    await vi.waitFor(() => {
      two.finish();
      return Promise.race([second, Promise.reject(new Error('not yet'))]);
    });
    expect(await second).toEqual({ status: 'completed', made: true });
  });

  it('runs as many at once as allowed, in their order', async () => {
    const jobs = new WaitingJobs<{ readonly made: true }>('later', 5_000, 2);
    const tasks = [task(), task(), task()];
    const works = tasks.map(({ work }) => vi.fn(work));
    for (const [n, work] of works.entries()) await jobs.run(String(n), work, undefined, 5);
    expect(works.map((work) => work.mock.calls.length)).toEqual([1, 1, 0]);
    tasks[1]!.finish();
    await jobs.resume('1');
    await vi.waitFor(() => expect(works[2]).toHaveBeenCalledOnce());
  });

  it('stops with the turn, also when no call is waiting', async () => {
    const jobs = new WaitingJobs<{ readonly made: true }>('later', 5_000);
    const [drawn, queued] = [task(), task()];
    const turn = new AbortController();
    await jobs.run('drawn', drawn.work, turn.signal, 5);
    await jobs.run('queued', queued.work, turn.signal, 5);
    turn.abort();
    expect(drawn.stopped).toHaveBeenCalledOnce();
    await expect(jobs.resume('queued')).rejects.toMatchObject({ code: 'MISSING_ASSET' });
    // The next turn is not held up by them.
    const next = task();
    const reply = jobs.run('next', next.work, new AbortController().signal);
    await vi.waitFor(() => {
      next.finish();
      return Promise.race([reply, Promise.reject(new Error('not yet'))]);
    });
    expect(await reply).toMatchObject({ status: 'completed' });
  });
});

it('stops a render when its turn is cancelled between waits', async () => {
  const jobs = new WaitingJobs('Still rendering', 0);
  const owner = new AbortController();
  let renderedSignal: AbortSignal | undefined;
  const result = await jobs.run(
    'first',
    (signal) => {
      renderedSignal = signal;
      return new Promise<{ done: true }>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    owner.signal,
  );
  expect(result.status).toBe('running');
  owner.abort();
  expect(renderedSignal?.aborted).toBe(true);
  await expect(jobs.resume('first')).rejects.toMatchObject({ code: 'MISSING_ASSET' });
  await expect(jobs.run('first', async () => ({ done: true }))).resolves.toEqual({
    status: 'completed',
    done: true,
  });
});

it('keeps a shared render until the last interested turn stops', async () => {
  const jobs = new WaitingJobs('Still rendering', 0);
  const first = new AbortController();
  const second = new AbortController();
  let renderedSignal: AbortSignal | undefined;
  const running = jobs.run(
    'shared',
    (signal) => {
      renderedSignal = signal;
      return new Promise<{ done: true }>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    first.signal,
  );
  await expect(jobs.resume('shared', second.signal)).resolves.toMatchObject({ status: 'running' });
  await running;
  first.abort();
  expect(renderedSignal?.aborted).toBe(false);
  second.abort();
  expect(renderedSignal?.aborted).toBe(true);
});
