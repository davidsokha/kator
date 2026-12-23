// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { LocalTaskStatus, LocalTasksResponse } from '@kator/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalTasksIndicator, type LocalTasksApi } from './LocalTasksIndicator.js';

afterEach(() => cleanup());

function task(overrides: Partial<LocalTaskStatus> = {}): LocalTaskStatus {
  return {
    taskId: 'task-0123456789abcdef',
    kind: 'ocr',
    assetId: 'asset-1',
    state: 'running',
    progress: null,
    errorCode: null,
    createdAt: '2026-12-16T00:00:00.000Z',
    startedAt: '2026-12-16T00:00:01.000Z',
    finishedAt: null,
    ...overrides,
  };
}

function response(...tasks: LocalTaskStatus[]): LocalTasksResponse {
  return { tasks };
}

describe('LocalTasksIndicator', () => {
  it('shows a failed first status check even with no known tasks', async () => {
    const api = { list: vi.fn().mockRejectedValue(new Error('offline')), cancel: vi.fn() };
    render(<LocalTasksIndicator api={api} />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Background tasks, status unavailable' }),
    );
    expect(screen.getByText(/Retrying automatically/)).toBeTruthy();
  });
  it('shows real progress, dynamic ETA text, opens the popover, and cancels an active task', async () => {
    const running = task({
      progress: 0.4,
      startedAt: new Date(Date.now() - 5_000).toISOString(),
    });
    const cancelled = task({
      state: 'cancelled',
      progress: null,
      errorCode: 'LOCAL_TASK_CANCELLED',
      finishedAt: '2026-12-16T00:00:02.000Z',
    });
    const list = vi
      .fn<LocalTasksApi['list']>()
      .mockResolvedValueOnce(response(running))
      .mockResolvedValue(response());
    const cancel = vi.fn<LocalTasksApi['cancel']>().mockResolvedValue(cancelled);
    const api: LocalTasksApi = { list, cancel };
    render(<LocalTasksIndicator api={api} />);

    const trigger = await screen.findByRole('button', { name: 'Background tasks, 1 active' });
    expect(trigger.textContent).toContain('Processing · 1 task');
    fireEvent.click(trigger);
    const popover = screen.getByRole('dialog', { name: 'Background tasks' });
    expect(within(popover).getByText('Reading subtitles')).toBeTruthy();
    expect(within(popover).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40');
    expect(within(popover).getByText(/Scanning frames · About \d+s left/)).toBeTruthy();

    fireEvent.click(within(popover).getByRole('button', { name: 'Cancel Reading subtitles' }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith(running.taskId));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Background tasks' })).toBeNull(),
    );
  });

  it('uses indeterminate progress when the worker reports none', async () => {
    const api: LocalTasksApi = {
      list: vi.fn<LocalTasksApi['list']>().mockResolvedValue(response(task({ progress: null }))),
      cancel: vi.fn<LocalTasksApi['cancel']>(),
    };
    render(<LocalTasksIndicator api={api} />);
    const trigger = await screen.findByRole('button', { name: 'Background tasks, 1 active' });
    fireEvent.click(trigger);
    const bar = screen.getByRole('progressbar', { name: 'Reading subtitles' });
    expect(bar.getAttribute('aria-valuenow')).toBeNull();
    expect(screen.getByText('Estimating time remaining…')).toBeTruthy();
  });

  it('shows a failed task with a plain error and no cancel action', async () => {
    const failed = task({
      state: 'failed',
      progress: null,
      errorCode: 'LOCAL_TASK_INVALID_OUTPUT',
      finishedAt: '2026-12-16T00:00:02.000Z',
    });
    const api: LocalTasksApi = {
      list: vi.fn<LocalTasksApi['list']>().mockResolvedValue(response(failed)),
      cancel: vi.fn<LocalTasksApi['cancel']>(),
    };
    render(<LocalTasksIndicator api={api} />);
    const trigger = await screen.findByRole('button', { name: 'Background tasks, 1 failed' });
    expect(trigger.textContent).toContain('Task failed');
    fireEvent.click(trigger);
    const popover = screen.getByRole('dialog', { name: 'Background tasks' });
    expect(within(popover).getByText('Failed')).toBeTruthy();
    expect(
      within(popover).getByText('The worker returned results Kator could not read.'),
    ).toBeTruthy();
    expect(within(popover).queryByRole('button', { name: /Cancel/ })).toBeNull();
  });

  it('renders nothing without an API or tasks', async () => {
    const { rerender } = render(<LocalTasksIndicator />);
    expect(screen.queryByRole('button')).toBeNull();
    const api: LocalTasksApi = {
      list: vi.fn<LocalTasksApi['list']>().mockResolvedValue(response()),
      cancel: vi.fn<LocalTasksApi['cancel']>(),
    };
    rerender(<LocalTasksIndicator api={api} />);
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    expect(screen.queryByRole('button')).toBeNull();
  });
});
