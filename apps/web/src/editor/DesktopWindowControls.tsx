import { useEffect, useState } from 'react';
import { invokeDesktop } from '../desktop-native.js';
import { useI18n } from '../i18n/index.js';
import type { ResolvedTheme } from '../ui/theme.js';
import {
  CloseWindowIcon,
  MaximizeWindowIcon,
  MinimizeWindowIcon,
  RestoreWindowIcon,
} from '../ui/icons.js';

function reportWindowError(error: unknown): void {
  console.warn('Desktop window action failed:', error);
}

export interface DesktopWindowControlsProps {
  readonly theme: ResolvedTheme;
  /** Only the primary header instance needs to sync the native window background color. */
  readonly syncBackground?: boolean | undefined;
}

let lastKnownMaximized = false;

/**
 * Custom titlebar controls for the frameless Tauri window. Rendered only when the desktop
 * bridge is present so browser builds and visual baselines keep their existing header.
 * Also syncs the native window backdrop with the editor theme to prevent resize flicker.
 */
export function DesktopWindowControls({
  theme,
  syncBackground = true,
}: DesktopWindowControlsProps) {
  const { t } = useI18n();
  const [maximized, setMaximized] = useState(lastKnownMaximized);

  useEffect(() => {
    if (!syncBackground) return;
    void invokeDesktop('window_set_background_color', { theme }).catch(reportWindowError);
  }, [theme, syncBackground]);

  useEffect(() => {
    // Desktop app chrome replaces the WebView's Back/Refresh/Print/Inspect menu. Custom app
    // context menus still open from the same event; only the browser default is suppressed.
    const suppressNativeContextMenu = (event: MouseEvent) => {
      event.preventDefault();
    };
    // Bubble phase runs after the app's custom context-menu triggers have handled the event.
    document.addEventListener('contextmenu', suppressNativeContextMenu);
    return () => document.removeEventListener('contextmenu', suppressNativeContextMenu);
  }, []);

  useEffect(() => {
    let disposed = false;
    let settleTimer: number | undefined;
    const refresh = () => {
      void invokeDesktop<boolean>('window_is_maximized')
        .then((value) => {
          const next = Boolean(value);
          lastKnownMaximized = next;
          if (!disposed) setMaximized(next);
        })
        .catch(reportWindowError);
    };
    // Resizing emits continuous events; only query maximize state once the drag settles.
    const scheduleRefresh = () => {
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(refresh, 100);
    };
    refresh();
    window.addEventListener('resize', scheduleRefresh);
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.clearTimeout(settleTimer);
      window.removeEventListener('resize', scheduleRefresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  return (
    <div
      className="kator-window-controls"
      role="group"
      aria-label={t('window.controls')}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <button
        type="button"
        className="kator-window-control"
        aria-label={t('window.minimize')}
        title={t('window.minimize')}
        onClick={() => {
          void invokeDesktop('window_minimize').catch(reportWindowError);
        }}
      >
        <MinimizeWindowIcon size={16} />
      </button>
      <button
        type="button"
        className="kator-window-control"
        aria-label={maximized ? t('window.restore') : t('window.maximize')}
        title={maximized ? t('window.restore') : t('window.maximize')}
        onClick={() => {
          void invokeDesktop<boolean>('window_toggle_maximize')
            .then((value) => setMaximized(Boolean(value)))
            .catch(reportWindowError);
        }}
      >
        {maximized ? <RestoreWindowIcon size={16} /> : <MaximizeWindowIcon size={16} />}
      </button>
      <button
        type="button"
        className="kator-window-control kator-window-control--close"
        aria-label={t('window.close')}
        title={t('window.close')}
        onClick={() => {
          void invokeDesktop('window_close').catch(reportWindowError);
        }}
      >
        <CloseWindowIcon size={16} />
      </button>
    </div>
  );
}
