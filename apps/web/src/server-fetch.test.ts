import { afterEach, expect, it, vi } from 'vitest';
import { readServerJson, serverFetch, serverReachability } from './server-fetch.js';

afterEach(() => vi.unstubAllGlobals());

it('reports a dead server once and clears when it answers again', async () => {
  const changed = vi.fn();
  const stop = serverReachability.subscribe(changed);
  const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', fetchMock);
  await expect(serverFetch('http://x')).rejects.toMatchObject({ code: 'SERVER_UNREACHABLE' });
  await expect(serverFetch('http://x')).rejects.toMatchObject({ code: 'SERVER_UNREACHABLE' });
  expect(serverReachability.get()).toBe(false);
  fetchMock.mockResolvedValue(new Response('{}'));
  await serverFetch('http://x');
  expect(serverReachability.get()).toBe(true);
  expect(changed).toHaveBeenCalledTimes(2);
  stop();
});

it('does not treat a cancelled call as a dead server', async () => {
  const controller = new AbortController();
  controller.abort();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('x', 'AbortError')));
  await expect(serverFetch('http://x', { signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(serverReachability.get()).toBe(true);
});

it('explains an answer that is not JSON', async () => {
  await expect(readServerJson(new Response('<html>', { status: 502 }))).rejects.toMatchObject({
    code: 'INVALID_RESPONSE',
    status: 502,
  });
});
