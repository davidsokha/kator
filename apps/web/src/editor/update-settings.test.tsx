// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTO_UPDATE_STORAGE_KEY, useDesktopUpdate, type UpdateStatus } from '../desktop-update.js';
import { UpdateButton } from './UpdateButton.js';
import { UpdateSettings } from './UpdateSettings.js';

const IDLE: UpdateStatus = {
  supported: true,
  currentVersion: '1.0.0',
  testChannel: false,
  phase: 'idle',
  version: null,
  totalBytes: 0,
  receivedBytes: 0,
  replacesVoiceRuntime: false,
  previous: null,
  error: null,
};
const AVAILABLE: UpdateStatus = {
  ...IDLE,
  phase: 'available',
  version: '1.1.0',
  totalBytes: 5_000_000,
};

function Harness() {
  const update = useDesktopUpdate();
  return update ? <UpdateSettings update={update} /> : <p>No updater</p>;
}

/** Installs a fake shell and returns its calls and a way to push status events. */
function fakeShell(replies: Record<string, unknown>) {
  const calls: string[] = [];
  const args: unknown[] = [];
  let handler: ((event: { payload: unknown }) => void) | null = null;
  Object.defineProperty(window, '__TAURI__', {
    configurable: true,
    value: {
      core: {
        invoke: vi.fn(async (command: string, commandArgs?: unknown) => {
          calls.push(command);
          args.push(commandArgs);
          return replies[command];
        }),
      },
      event: {
        listen: vi.fn(async (_event: string, next: typeof handler) => {
          handler = next;
          return () => {};
        }),
      },
    },
  });
  return { calls, args, push: (payload: UpdateStatus) => act(() => handler?.({ payload })) };
}

const button = (name: string) => screen.findByRole('button', { name });

describe('UpdateSettings', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, '__TAURI__');
  });

  it('is absent in a browser', () => {
    render(<Harness />);
    expect(screen.getByText('No updater')).toBeTruthy();
  });

  it('makes no update check until the user asks', async () => {
    const shell = fakeShell({ update_status: IDLE, update_check: AVAILABLE });
    render(<Harness />);
    const check = await button('Check for updates');
    const notes = () => screen.getByRole('link', { name: 'Release notes' }).getAttribute('href');
    expect(notes()).toBe('https://github.com/davidsokha/kator/releases/tag/v1.0.0');
    expect(shell.calls).toEqual(['update_status']);

    fireEvent.click(check);
    const download = await button('Download');
    expect(notes()).toBe('https://github.com/davidsokha/kator/releases/tag/v1.1.0');
    expect(screen.getByRole('status').textContent).toContain('1.1.0');
    expect(download.getAttribute('data-agent-confirm')).toContain('1.1.0');
    expect(shell.calls).toEqual(['update_status', 'update_check']);
  });

  it('downloads by itself only after the user turns on automatic updates', async () => {
    const downloading: UpdateStatus = { ...AVAILABLE, phase: 'downloading' };
    const first = fakeShell({
      update_status: IDLE,
      update_check: AVAILABLE,
      update_download: downloading,
    });
    render(<Harness />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Download updates automatically' }));
    expect(window.localStorage.getItem(AUTO_UPDATE_STORAGE_KEY)).toBe('true');
    await vi.waitFor(() =>
      expect(first.calls).toEqual(['update_status', 'update_check', 'update_download']),
    );
    // Installing still waits for the user.
    first.push({ ...AVAILABLE, phase: 'ready' });
    await button('Restart to update');
    expect(first.calls).not.toContain('update_install');
    cleanup();

    const second = fakeShell({
      update_status: IDLE,
      update_check: AVAILABLE,
      update_download: downloading,
    });
    render(<Harness />);
    await vi.waitFor(() =>
      expect(second.calls).toEqual(['update_status', 'update_check', 'update_download']),
    );
  });

  it('does not retry an automatic download that failed or was cancelled', async () => {
    window.localStorage.setItem(AUTO_UPDATE_STORAGE_KEY, 'true');
    const shell = fakeShell({
      update_status: AVAILABLE,
      update_download: { ...AVAILABLE, error: 'network' },
    });
    render(<Harness />);
    await screen.findByRole('alert');
    shell.push(AVAILABLE);
    await button('Download');
    expect(shell.calls.filter((call) => call === 'update_download')).toHaveLength(1);
  });

  it('shows real progress and can be cancelled', async () => {
    const shell = fakeShell({ update_status: AVAILABLE, update_cancel: AVAILABLE });
    render(<Harness />);
    await button('Download');
    shell.push({ ...AVAILABLE, phase: 'downloading', receivedBytes: 1_250_000 });
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
    fireEvent.click(await button('Cancel'));
    await button('Download');
    expect(shell.calls).toContain('update_cancel');
  });

  it('names the running work that blocks a restart', async () => {
    const ready: UpdateStatus = { ...AVAILABLE, phase: 'ready' };
    fakeShell({
      update_status: ready,
      update_install: { blockedBy: ['export', 'models'], status: ready },
    });
    render(<Harness />);
    const restart = await button('Restart to update');
    expect(restart.getAttribute('data-agent-confirm')).toContain('restarts');
    fireEvent.click(restart);
    expect((await screen.findByText(/Finish or stop this first/)).textContent).toContain(
      'export, model download or check',
    );
    await button('Restart to update');
  });

  it('explains failures and keeps a retry available', async () => {
    fakeShell({ update_status: IDLE, update_check: { ...IDLE, error: 'network' } });
    render(<Harness />);
    fireEvent.click(await button('Check for updates'));
    expect((await screen.findByRole('alert')).textContent).toContain('Check your connection');
    await button('Check for updates');
  });

  it('says when the channel has no update yet instead of blaming the connection', async () => {
    fakeShell({ update_status: IDLE, update_check: { ...IDLE, error: 'notOffered' } });
    render(<Harness />);
    fireEvent.click(await button('Check for updates'));
    expect((await screen.findByRole('alert')).textContent).toContain('no update for this channel');
  });

  it('switches to test versions and remembers it in the shell', async () => {
    const shell = fakeShell({
      update_status: IDLE,
      update_set_channel: { ...IDLE, testChannel: true },
    });
    render(<Harness />);
    const toggle = await screen.findByRole('switch', { name: 'Get test versions early' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(shell.calls).toEqual(['update_status', 'update_set_channel']);
    expect(shell.args[1]).toEqual({ test: true });
    expect(window.localStorage.length).toBe(0);

    shell.push({ ...AVAILABLE, testChannel: true, phase: 'downloading' });
    expect(
      (await screen.findByRole('switch', { name: 'Get test versions early' })).hasAttribute(
        'disabled',
      ),
    ).toBe(true);
  });

  it('goes back to the previous version only after a confirmation', async () => {
    const previous = { version: '0.9.0', canReadData: true, replacesVoiceRuntime: true };
    const status: UpdateStatus = { ...IDLE, previous };
    const shell = fakeShell({
      update_status: status,
      update_rollback: { blockedBy: ['export'], status },
    });
    render(<Harness />);
    fireEvent.click(await button('Go back'));
    expect(shell.calls).toEqual(['update_status']);
    expect(screen.getByText(/goes back to 0\.9\.0.*NVIDIA/)).toBeTruthy();
    fireEvent.click(await button('Cancel'));

    fireEvent.click(await button('Go back'));
    const confirm = await button('Go back and restart');
    expect(confirm.getAttribute('data-agent-confirm')).toContain('0.9.0');
    fireEvent.click(confirm);
    expect((await screen.findByText(/Finish or stop this first/)).textContent).toContain('export');
    expect(shell.calls).toEqual(['update_status', 'update_rollback']);
  });

  it('explains why it cannot go back when the older version cannot read the data', async () => {
    const previous = { version: '0.9.0', canReadData: false, replacesVoiceRuntime: false };
    fakeShell({ update_status: { ...IDLE, previous } });
    render(<Harness />);
    await screen.findByText(/cannot read data saved by this one/);
    expect(screen.queryByRole('button', { name: 'Go back' })).toBeNull();
  });

  it('offers no way back when no previous version is kept', async () => {
    fakeShell({ update_status: IDLE });
    render(<Harness />);
    await button('Check for updates');
    expect(screen.queryByText(/Previous version/)).toBeNull();
  });

  it('offers nothing in a development build', async () => {
    fakeShell({ update_status: { ...IDLE, supported: false } });
    render(<Harness />);
    await screen.findByText(/only in the installed app/);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('UpdateButton', () => {
  const openDetails = vi.fn();
  function HeaderHarness() {
    const update = useDesktopUpdate();
    return update ? (
      <UpdateButton
        status={update.status}
        onDownload={update.download}
        onInstall={update.install}
        onOpenDetails={openDetails}
      />
    ) : null;
  }

  beforeEach(() => {
    window.localStorage.clear();
    openDetails.mockClear();
  });
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, '__TAURI__');
  });

  it('downloads, shows progress and restarts from one button that keeps focus', async () => {
    const ready: UpdateStatus = { ...AVAILABLE, phase: 'ready' };
    const shell = fakeShell({
      update_status: AVAILABLE,
      update_download: { ...AVAILABLE, phase: 'downloading' },
      update_install: { blockedBy: [], status: { ...ready, phase: 'installing' } },
    });
    render(<HeaderHarness />);
    const control = await button('Download update');
    expect(control.getAttribute('data-agent-confirm')).toContain('1.1.0');
    control.focus();
    fireEvent.click(control);
    expect(await button('Downloading 0%')).toBe(control);
    expect(control.classList.contains('kator-btn--export')).toBe(false);

    shell.push({ ...AVAILABLE, phase: 'downloading', receivedBytes: 1_250_000 });
    expect(await button('Downloading 25%')).toBe(control);
    expect(control.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(control);
    expect(shell.calls).toEqual(['update_status', 'update_download']);

    shell.push(ready);
    expect(await button('Restart to update')).toBe(control);
    expect(control.classList.contains('kator-btn--export')).toBe(true);
    expect(document.activeElement).toBe(control);
    expect(control.getAttribute('data-agent-confirm')).toContain('restarts');
    expect(screen.getByRole('status').textContent).toContain('1.1.0');
    fireEvent.click(control);
    await button('Restarting Kator…');
    expect(shell.calls).toEqual(['update_status', 'update_download', 'update_install']);
    expect(openDetails).not.toHaveBeenCalled();
  });

  it.each([
    ['running work', { blockedBy: ['export'], error: null }],
    ['an error', { blockedBy: [], error: 'unavailable' as const }],
  ])('opens the details when %s stops the restart', async (_name, { blockedBy, error }) => {
    const ready: UpdateStatus = { ...AVAILABLE, phase: 'ready' };
    fakeShell({
      update_status: ready,
      update_install: { blockedBy, status: { ...ready, error } },
    });
    render(<HeaderHarness />);
    fireEvent.click(await button('Restart to update'));
    await vi.waitFor(() => expect(openDetails).toHaveBeenCalledOnce());
    await button('Restart to update');
  });

  it('leads to the details after a failed download', async () => {
    const shell = fakeShell({ update_status: { ...AVAILABLE, error: 'network' } });
    render(<HeaderHarness />);
    fireEvent.click(await button('Update failed'));
    expect(openDetails).toHaveBeenCalledOnce();
    expect(shell.calls).toEqual(['update_status']);
  });

  it('stays hidden while there is nothing to install', async () => {
    const shell = fakeShell({ update_status: IDLE });
    render(<HeaderHarness />);
    await vi.waitFor(() => expect(shell.calls).toEqual(['update_status']));
    expect(screen.queryByRole('button')).toBeNull();
  });
});
