// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Modal } from '../ui/primitives.js';
import { DesktopWindowControls } from './DesktopWindowControls.js';

type InvokeCall = [command: string, args: Record<string, unknown> | undefined];

function installDesktopBridge(
  invoke: (command: string, args?: Record<string, unknown>) => unknown,
) {
  Object.defineProperty(window, '__TAURI__', {
    configurable: true,
    value: {
      core: { invoke: vi.fn(invoke) },
      event: { listen: async () => () => {} },
    },
  });
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, '__TAURI__');
  vi.restoreAllMocks();
});

describe('desktop window controls', () => {
  it('keeps window controls usable without dismissing an open dialog', async () => {
    const invoke = vi.fn(async () => false);
    installDesktopBridge(invoke);
    const close = vi.fn();
    const view = render(
      <header className="kator-editor-header--desktop">
        <DesktopWindowControls theme="dark" />
      </header>,
    );
    view.rerender(
      <>
        <header className="kator-editor-header--desktop">
          <DesktopWindowControls theme="dark" />
        </header>
        <Modal open title="Settings" onClose={close}>
          Settings content
        </Modal>
      </>,
    );
    await screen.findByText('Settings content');
    const button = screen.getByRole('button', { name: 'Minimize' });
    expect(button.closest('[inert]')).toBeNull();
    fireEvent.click(button);
    expect(invoke.mock.calls.flat()).toContain('window_minimize');
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector('.kator-modal__backdrop')!);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('syncs the native backdrop, toggles maximize, and invokes window actions', async () => {
    const calls: InvokeCall[] = [];
    let maximized = false;
    installDesktopBridge(async (command, args) => {
      calls.push([command, args]);
      if (command === 'window_is_maximized') return maximized;
      if (command === 'window_toggle_maximize') {
        maximized = !maximized;
        return maximized;
      }
      return null;
    });

    const { rerender } = render(<DesktopWindowControls theme="dark" />);

    await waitFor(() => {
      expect(calls).toContainEqual(['window_set_background_color', { theme: 'dark' }]);
      expect(calls).toContainEqual(['window_is_maximized', undefined]);
    });
    expect(screen.getByRole('button', { name: 'Maximize' })).toBeTruthy();

    rerender(<DesktopWindowControls theme="light" />);
    await waitFor(() => {
      expect(calls).toContainEqual(['window_set_background_color', { theme: 'light' }]);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    expect(await screen.findByRole('button', { name: 'Restore' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    await waitFor(() => {
      expect(calls).toContainEqual(['window_minimize', undefined]);
      expect(calls).toContainEqual(['window_close', undefined]);
    });
  });

  it('suppresses parent header context menus on window controls', () => {
    installDesktopBridge(async () => false);
    const parentContextMenu = vi.fn();
    render(
      <div onContextMenu={parentContextMenu}>
        <DesktopWindowControls theme="dark" />
      </div>,
    );

    const closeButton = screen.getByRole('button', { name: 'Close' });
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    closeButton.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(parentContextMenu).not.toHaveBeenCalled();
  });

  it('suppresses the native WebView context menu globally while keeping app handlers working', () => {
    installDesktopBridge(async () => false);
    const appHandler = vi.fn();
    const { unmount } = render(<DesktopWindowControls theme="dark" />);
    document.body.addEventListener('contextmenu', appHandler);

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(appHandler).toHaveBeenCalledTimes(1);

    unmount();
    document.body.removeEventListener('contextmenu', appHandler);
    const afterUnmount = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(afterUnmount);
    expect(afterUnmount.defaultPrevented).toBe(false);
  });
});
