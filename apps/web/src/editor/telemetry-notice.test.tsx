// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { TelemetryNotice, TELEMETRY_NOTICE_TIMEOUT_MS } from './TelemetryNotice.js';

beforeAll(() => {
  Element.prototype.checkVisibility ??= () => true;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeApi(pending = true) {
  return {
    read: vi.fn(async () => ({ pending })),
    markShown: vi.fn(async () => undefined),
    setLevel: vi.fn(async () => undefined),
  };
}

it('reports that it was shown and saves either choice', async () => {
  for (const [button, level] of [
    ['Turn off', 'off'],
    ['OK', 'basic'],
  ] as const) {
    const api = makeApi();
    render(<TelemetryNotice api={api} />);
    const choice = await screen.findByRole('button', { name: button });
    const labels = createAgent()
      .snapshot()
      .map((entry) => entry.label);
    expect(labels).toEqual(expect.arrayContaining(['Turn off', 'OK']));
    // The effect that reports it can run after the button is on screen.
    await waitFor(() => expect(api.markShown).toHaveBeenCalledTimes(1));
    expect(api.setLevel).not.toHaveBeenCalled();
    fireEvent.click(choice);
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
    expect(api.setLevel).toHaveBeenCalledExactlyOnceWith(level);
    cleanup();
  }
});

it('stays hidden and reports nothing once the user has chosen', async () => {
  const api = makeApi(false);
  render(<TelemetryNotice api={api} />);
  await waitFor(() => expect(api.read).toHaveBeenCalled());
  expect(screen.queryByRole('button')).toBeNull();
  expect(api.markShown).not.toHaveBeenCalled();
});

it('does not count as shown while the window is hidden', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const api = makeApi();
  render(<TelemetryNotice api={api} />);
  await screen.findByRole('button', { name: 'OK' });
  expect(api.markShown).not.toHaveBeenCalled();
  visibility.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  await waitFor(() => expect(api.markShown).toHaveBeenCalledTimes(1));
});

it('hides itself after the timeout without saving a level, and waits while hovered', async () => {
  vi.useFakeTimers();
  try {
    const api = makeApi();
    render(<TelemetryNotice api={api} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('button', { name: 'OK' })).toBeTruthy();
    expect(api.markShown).toHaveBeenCalledTimes(1);

    const notice = screen.getByRole('region', { name: 'Basic usage stats are on' });
    fireEvent.mouseEnter(notice);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TELEMETRY_NOTICE_TIMEOUT_MS * 2);
    });
    expect(screen.getByRole('button', { name: 'OK' })).toBeTruthy();

    fireEvent.mouseLeave(notice);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TELEMETRY_NOTICE_TIMEOUT_MS - 1);
    });
    expect(screen.getByRole('button', { name: 'OK' })).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.queryByRole('button')).toBeNull();
    expect(api.setLevel).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps a choice from another window, and stays open when saving fails', async () => {
  const api = makeApi();
  render(<TelemetryNotice api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
  await waitFor(() => expect(api.setLevel).toHaveBeenCalled());
  cleanup();

  const other = makeApi();
  render(<TelemetryNotice api={other} />);
  const ok = await screen.findByRole('button', { name: 'OK' });
  other.read.mockResolvedValue({ pending: false });
  fireEvent.click(ok);
  await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
  expect(other.setLevel).not.toHaveBeenCalled();

  const failing = makeApi();
  failing.setLevel.mockRejectedValue(new Error('disk full'));
  render(<TelemetryNotice api={failing} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
  await screen.findByText(/could not save your choice/);
  expect(screen.getByRole('button', { name: 'Turn off' })).toBeTruthy();
});
