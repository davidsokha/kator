// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/index.js';
import {
  RuntimeResourceMonitor,
  type RuntimeDiagnosticsSnapshot,
  type RuntimeMonitorApi,
} from './RuntimeResourceMonitor.js';

afterEach(cleanup);

function makeSnapshot(): RuntimeDiagnosticsSnapshot {
  return {
    cpuPercent: 18.4,
    observedCpuSecs: 120,
    memoryBytes: 512 * 1024 * 1024,
    peakMemoryBytes: 768 * 1024 * 1024,
    processCount: 4,
    starts: 6,
    exits: 2,
    readBytesPerSec: 1024 * 500,
    writeBytesPerSec: 1024 * 250,
    observedReadBytes: 1024 * 1024 * 50,
    observedWriteBytes: 1024 * 1024 * 20,
    categories: {
      desktop: {
        processCount: 1,
        cpuPercent: 2.1,
        memoryBytes: 128 * 1024 * 1024,
        readBytesPerSec: 0,
        writeBytesPerSec: 0,
      },
      backend: {
        processCount: 1,
        cpuPercent: 4.3,
        memoryBytes: 160 * 1024 * 1024,
        readBytesPerSec: 0,
        writeBytesPerSec: 0,
      },
      media: {
        processCount: 1,
        cpuPercent: 10.0,
        memoryBytes: 160 * 1024 * 1024,
        readBytesPerSec: 1024 * 500,
        writeBytesPerSec: 1024 * 250,
      },
      localAi: {
        processCount: 1,
        cpuPercent: 2.0,
        memoryBytes: 64 * 1024 * 1024,
        readBytesPerSec: 0,
        writeBytesPerSec: 0,
      },
    },
    processes: [
      {
        pid: 100,
        parentPid: null,
        name: 'kator.exe',
        category: 'desktop',
        cpuPercent: 2.1,
        memoryBytes: 128 * 1024 * 1024,
        readBytesPerSec: 0,
        writeBytesPerSec: 0,
        uptimeSecs: 300,
        canStop: false,
      },
      {
        pid: 205,
        parentPid: 150,
        name: 'ffmpeg.exe',
        category: 'media',
        cpuPercent: 10.0,
        memoryBytes: 160 * 1024 * 1024,
        readBytesPerSec: 1024 * 500,
        writeBytesPerSec: 1024 * 250,
        uptimeSecs: 14,
        canStop: true,
      },
    ],
    disk: {
      availableBytes: 40 * 1024 * 1024 * 1024,
      totalBytes: 500 * 1024 * 1024 * 1024,
      level: 'none',
    },
    gpu: {
      name: 'NVIDIA GeForce RTX 4070',
      utilizationPercent: 35.0,
      memoryUsedBytes: 3 * 1024 * 1024 * 1024,
      memoryTotalBytes: 12 * 1024 * 1024 * 1024,
    },
    collectionMs: 12.4,
    sampledAtMs: Date.now(),
    healthy: true,
  };
}

describe('RuntimeResourceMonitor', () => {
  it('shows desktop-only notice when no Tauri bridge is present', () => {
    render(
      <I18nProvider locale="en">
        <RuntimeResourceMonitor api={null} />
      </I18nProvider>,
    );
    expect(screen.getByText(/available in the Kator desktop app/i)).toBeTruthy();
  });

  it('renders live KPIs, categories, and stops a child process', async () => {
    const api: RuntimeMonitorApi = {
      snapshot: vi.fn().mockResolvedValue(makeSnapshot()),
      history: vi.fn().mockResolvedValue({
        windowSecs: 300,
        buckets: [
          { startMs: 0, endMs: 1000, cpuPercent: 12, memoryBytes: 100_000_000, ioBytesPerSec: 0 },
          {
            startMs: 1000,
            endMs: 2000,
            cpuPercent: 25,
            memoryBytes: 200_000_000,
            ioBytesPerSec: 0,
          },
        ],
      }),
      stopProcess: vi.fn().mockResolvedValue(undefined),
    };

    render(
      <I18nProvider locale="en">
        <RuntimeResourceMonitor api={api} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('18.4%')).toBeTruthy();
    });
    expect(screen.getAllByText('Healthy').length).toBeGreaterThan(0);
    expect(screen.getByText('35.0%')).toBeTruthy();
    expect(screen.getByText('CPU & memory history')).toBeTruthy();
    expect(screen.getByText('Server & agents')).toBeTruthy();
    expect(screen.getByText('Media & export')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Show active processes/i }));
    expect(screen.getByText('ffmpeg.exe')).toBeTruthy();

    const stopBtn = screen.getByRole('button', { name: 'Stop' });
    expect(stopBtn.getAttribute('data-agent-confirm')).toBe('true');
    fireEvent.click(stopBtn);

    await waitFor(() => {
      expect(api.stopProcess).toHaveBeenCalledWith(205);
    });
  });
});
