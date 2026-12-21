import { useCallback, useEffect, useRef, useState } from 'react';
import type { ServerActivityKind } from '@kator/contracts';
import { getDesktopBridge } from './desktop-native.js';

export type UpdatePhase =
  'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing';
export type UpdateErrorCode =
  'network' | 'invalid' | 'disk' | 'unavailable' | 'rollback' | 'notOffered';

/** Reported by the desktop shell (`updater.rs`), which owns all update state. */
export interface UpdateStatus {
  readonly supported: boolean;
  readonly currentVersion: string;
  readonly testChannel: boolean;
  readonly phase: UpdatePhase;
  readonly version: string | null;
  readonly totalBytes: number;
  readonly receivedBytes: number;
  readonly replacesVoiceRuntime: boolean;
  /** The version the last update replaced, which Kator can go back to. */
  readonly previous: {
    readonly version: string;
    /** False when this version may have saved data that the older one cannot read. */
    readonly canReadData: boolean;
    readonly replacesVoiceRuntime: boolean;
  } | null;
  readonly error: UpdateErrorCode | null;
}

export interface DesktopUpdate {
  readonly status: UpdateStatus;
  /** Running work that stopped the last restart. */
  readonly blockedBy: readonly ServerActivityKind[];
  readonly checkAtStartup: boolean;
  readonly setCheckAtStartup: (enabled: boolean) => void;
  /** Switches to test versions, which arrive before everyone gets them. */
  readonly setTestChannel: (enabled: boolean) => void;
  readonly check: () => void;
  readonly download: () => void;
  readonly cancel: () => void;
  readonly install: () => void;
  readonly goBack: () => void;
}

export const UPDATE_CHECK_STORAGE_KEY = 'kator.settings.checkForUpdates';
const UPDATE_EVENT = 'kator://update';

/** Off unless the user turned it on: Kator makes no unrequested network calls. */
export function readCheckAtStartup(): boolean {
  try {
    return window.localStorage.getItem(UPDATE_CHECK_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeCheckAtStartup(enabled: boolean): void {
  try {
    window.localStorage.setItem(UPDATE_CHECK_STORAGE_KEY, String(enabled));
  } catch {
    // The choice still applies until Kator closes.
  }
}

function isUpdateStatus(value: unknown): value is UpdateStatus {
  return (
    typeof value === 'object' &&
    value !== null &&
    'phase' in value &&
    'supported' in value &&
    'currentVersion' in value
  );
}

/** Update state and actions in the desktop app, or null in a browser. */
export function useDesktopUpdate(): DesktopUpdate | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [blockedBy, setBlockedBy] = useState<readonly ServerActivityKind[]>([]);
  const [checkAtStartup, setCheckAtStartupState] = useState(readCheckAtStartup);
  const checkedAtStartup = useRef(false);

  const run = useCallback(async (command: string, args?: Record<string, unknown>) => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    setBlockedBy([]);
    try {
      const result = await bridge.invoke<unknown>(command, args);
      if (isUpdateStatus(result)) setStatus(result);
      else if (typeof result === 'object' && result !== null && 'blockedBy' in result) {
        const install = result as { blockedBy: ServerActivityKind[]; status: UpdateStatus };
        setBlockedBy(install.blockedBy);
        setStatus(install.status);
      }
    } catch {
      setStatus((current) => current && { ...current, error: 'unavailable' });
    }
  }, []);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    let active = true;
    let stopListening: (() => void) | undefined;
    void (async () => {
      try {
        const stop = await bridge.listen<unknown>(UPDATE_EVENT, ({ payload }) => {
          if (active && isUpdateStatus(payload)) setStatus(payload);
        });
        if (!active) return stop();
        stopListening = stop;
        const initial = await bridge.invoke<unknown>('update_status');
        if (!active || !isUpdateStatus(initial)) return;
        setStatus(initial);
        if (initial.supported && initial.phase === 'idle' && readCheckAtStartup()) {
          if (checkedAtStartup.current) return;
          checkedAtStartup.current = true;
          await run('update_check');
        }
      } catch {
        // An older shell has no updater; the section stays hidden.
      }
    })();
    return () => {
      active = false;
      stopListening?.();
    };
  }, [run]);

  if (!status) return null;
  return {
    status,
    blockedBy,
    checkAtStartup,
    setCheckAtStartup: (enabled) => {
      writeCheckAtStartup(enabled);
      setCheckAtStartupState(enabled);
    },
    setTestChannel: (enabled) => void run('update_set_channel', { test: enabled }),
    check: () => void run('update_check'),
    download: () => void run('update_download'),
    cancel: () => void run('update_cancel'),
    install: () => void run('update_install'),
    goBack: () => void run('update_rollback'),
  };
}
