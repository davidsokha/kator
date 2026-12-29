import { Component, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { TelemetryCrashCode } from '@kator/contracts';
import { useI18n } from './i18n/index.js';
import { KatorRpcError, serverReachability } from './server-fetch.js';
import { Button, EmptyState, Notice } from './ui/primitives.js';

let crashReporter: ((code: TelemetryCrashCode) => void) | null = null;

/** Registers a best-effort handler that sends only a closed crash code (no error details). */
export function setCrashReporter(reporter: ((code: TelemetryCrashCode) => void) | null): void {
  crashReporter = reporter;
}

/** Failures that are part of normal operation, or that another message already covers. */
function isExpected(error: unknown): boolean {
  if (error instanceof KatorRpcError) return error.code === 'SERVER_UNREACHABLE';
  // Browsers reject play() when playback is interrupted or not allowed yet.
  return (
    (error instanceof Error || error instanceof DOMException) &&
    (error.name === 'AbortError' || error.name === 'NotAllowedError')
  );
}

/** Last resort: shows failures no panel handled, and a server that stopped answering. */
export function ErrorNotices() {
  const { t } = useI18n();
  const reachable = useSyncExternalStore(serverReachability.subscribe, serverReachability.get);
  const [unexpected, setUnexpected] = useState(false);
  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => {
      if (!isExpected(event.reason)) setUnexpected(true);
    };
    const onError = (event: ErrorEvent) => {
      // ResizeObserver loop warnings arrive as errors without an error object.
      if (event.error && !isExpected(event.error)) setUnexpected(true);
    };
    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('error', onError);
    return () => {
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('error', onError);
    };
  }, []);
  if (reachable && !unexpected) return null;
  return (
    <div className="kator-error-notices">
      {!reachable && <Notice tone="danger">{t('error.serverUnreachable')}</Notice>}
      {unexpected && (
        <Notice tone="warning">
          <span>{t('error.unexpected')}</span>{' '}
          <Button size="sm" variant="ghost" onClick={() => setUnexpected(false)}>
            {t('error.dismiss')}
          </Button>
        </Notice>
      )}
    </div>
  );
}

function CrashScreen() {
  const { t } = useI18n();
  return (
    <div className="kator-crash" role="alert">
      <EmptyState
        title={t('error.crashTitle')}
        description={t('error.crashBody')}
        action={
          <Button variant="primary" onClick={() => window.location.reload()}>
            {t('error.reload')}
          </Button>
        }
      />
    </div>
  );
}

/** Replaces a blank window with a way back when rendering fails. */
export class ErrorBoundary extends Component<
  { readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch() {
    try {
      crashReporter?.('unknown');
    } catch {
      // Crash reporting must never mask the recovery screen.
    }
  }

  override render() {
    return this.state.failed ? <CrashScreen /> : this.props.children;
  }
}
