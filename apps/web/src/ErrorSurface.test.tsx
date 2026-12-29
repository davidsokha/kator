// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ErrorBoundary, ErrorNotices, setCrashReporter } from './ErrorSurface.js';
import { serverFetch } from './server-fetch.js';

afterEach(() => {
  setCrashReporter(null);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function reject(reason: unknown) {
  const event = new Event('unhandledrejection');
  Object.assign(event, { reason });
  act(() => void window.dispatchEvent(event));
}

it('offers Reload instead of a blank window when rendering fails and reports only the closed code', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const reporter = vi.fn();
  setCrashReporter(reporter);
  function Broken(): never {
    throw new Error('boom secret stack');
  }
  render(
    <ErrorBoundary>
      <Broken />
    </ErrorBoundary>,
  );
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  expect(reporter).toHaveBeenCalledExactlyOnceWith('unknown');
});

it('shows unhandled failures but not interrupted playback', () => {
  render(<ErrorNotices />);
  reject(new DOMException('interrupted', 'AbortError'));
  expect(screen.queryByRole('status')).toBeNull();
  reject(new Error('private detail'));
  expect(screen.getByText(/Something went wrong/)).toBeTruthy();
  expect(screen.queryByText(/private detail/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('status')).toBeNull();
});

it('says the local server stopped until it answers again', async () => {
  render(<ErrorNotices />);
  const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => void (await serverFetch('http://x').catch(() => {})));
  expect(screen.getByText(/local server stopped responding/)).toBeTruthy();
  fetchMock.mockResolvedValue(new Response('{}'));
  await act(async () => void (await serverFetch('http://x')));
  expect(screen.queryByText(/local server stopped responding/)).toBeNull();
});
