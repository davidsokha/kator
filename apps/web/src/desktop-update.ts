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
  /** Check at startup and download by itself; installing still waits for the user. */
  readonly autoUpdate: boolean;
  readonly setAutoUpdate: (enabled: boolean) => void;
  /** Switches to test versions, which arrive before everyone gets them. */
  readonly setTestChannel: (enabled: boolean) => void;
  readonly check: () => void;
  readonly download: () => void;
  readonly cancel: () => void;
  /** Restarts into the new version. Resolves to false when something stopped the restart. */
  readonly install: () => Promise<boolean>;
  readonly goBack: () => void;
}

/**
 * A new key, because the old one (`kator.settings.checkForUpdates`) only allowed a check: turning
 * that on was not consent to downloads.
 */
export const AUTO_UPDATE_STORAGE_KEY = 'kator.settings.autoUpdate';
const UPDATE_EVENT = 'kator://update';

/** Off unless the user turned it on: Kator makes no unrequested network calls. */
export function readAutoUpdate(): boolean {
  try {
    return window.localStorage.getItem(AUTO_UPDATE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeAutoUpdate(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_UPDATE_STORAGE_KEY, String(enabled));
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
  const [autoUpdate, setAutoUpdateState] = useState(readAutoUpdate);
  const checkedAtStartup = useRef(false);
  /** Versions already downloaded automatically, so a failure or a cancel is not retried. */
  const autoDownloaded = useRef(new Set<string>());

  /** Resolves to false when the command failed or running work blocked it. */
  const run = useCallback(async (command: string, args?: Record<string, unknown>) => {
    const bridge = getDesktopBridge();
    if (!bridge) return false;
    setBlockedBy([]);
    try {
      const result = await bridge.invoke<unknown>(command, args);
      if (isUpdateStatus(result)) {
        setStatus(result);
        return !result.error;
      }
      if (typeof result === 'object' && result !== null && 'blockedBy' in result) {
        const install = result as { blockedBy: ServerActivityKind[]; status: UpdateStatus };
        setBlockedBy(install.blockedBy);
        setStatus(install.status);
        return install.blockedBy.length === 0 && !install.status.error;
      }
      return true;
    } catch {
      setStatus((current) => current && { ...current, error: 'unavailable' });
      return false;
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
        if (initial.supported && initial.phase === 'idle' && readAutoUpdate()) {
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

  // With automatic updates on, a found update downloads at once; only the restart waits.
  const foundVersion =
    status?.supported && status.phase === 'available' && !status.error ? status.version : null;
  useEffect(() => {
    if (!autoUpdate || !foundVersion || autoDownloaded.current.has(foundVersion)) return;
    autoDownloaded.current.add(foundVersion);
    void run('update_download');
  }, [autoUpdate, foundVersion, run]);

  // Stable, so the memoized editor header does not redraw during playback.
  const download = useCallback(() => void run('update_download'), [run]);
  const install = useCallback(() => run('update_install'), [run]);

  if (!status) return null;
  return {
    status,
    blockedBy,
    autoUpdate,
    setAutoUpdate: (enabled) => {
      writeAutoUpdate(enabled);
      setAutoUpdateState(enabled);
      if (enabled && status.supported && status.phase === 'idle') void run('update_check');
    },
    setTestChannel: (enabled) => void run('update_set_channel', { test: enabled }),
    check: () => void run('update_check'),
    download,
    cancel: () => void run('update_cancel'),
    install,
    goBack: () => void run('update_rollback'),
  };
}
