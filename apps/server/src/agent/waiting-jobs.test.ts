import { expect, it } from 'vitest';
import { WaitingJobs } from './waiting-jobs.js';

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
