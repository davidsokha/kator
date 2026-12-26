export interface DesktopBridge {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, handler: (event: { readonly payload: T }) => void): Promise<() => void>;
}

interface TauriGlobal {
  readonly core?: {
    readonly invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
  readonly event?: {
    readonly listen?: (
      event: string,
      handler: (event: { readonly payload: unknown }) => void,
    ) => Promise<() => void>;
  };
}

/**
 * Returns the trusted Tauri global bridge only when the built editor is running inside the
 * Kator desktop shell. Browser builds return null and keep their existing flows.
 */
export function getDesktopBridge(
  source: unknown = typeof window !== 'undefined' ? window : undefined,
): DesktopBridge | null {
  if (!source || typeof source !== 'object') return null;
  const tauri = (source as Record<string, unknown>)['__TAURI__'];
  if (!tauri || typeof tauri !== 'object') return null;
  const typed = tauri as TauriGlobal;
  const invoke = typed.core?.invoke;
  const listen = typed.event?.listen;
  if (typeof invoke !== 'function' || typeof listen !== 'function') return null;
  return {
    invoke: <T>(command: string, args?: Record<string, unknown>) =>
      invoke.call(typed.core, command, args) as Promise<T>,
    listen: <T>(event: string, handler: (event: { readonly payload: T }) => void) =>
      listen.call(typed.event, event, handler as (event: { readonly payload: unknown }) => void),
  };
}

export function isDesktopShell(source?: unknown): boolean {
  return getDesktopBridge(source) !== null;
}

export async function invokeDesktop<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const bridge = getDesktopBridge();
  if (!bridge)
    throw new Error('This native desktop feature is only available in the Kator desktop shell.');
  return bridge.invoke<T>(command, args);
}

/** Whether files are being dragged over the desktop window. Returns a stop. */
export function onNativeDrag(handler: (active: boolean) => void): () => void {
  return listenDesktop<boolean>('kator://native-drag', (active) => handler(active === true));
}

/** Media files dropped on the desktop window, as paths the shell has granted. Returns a stop. */
export function onNativeDrop(
  handler: (paths: readonly string[]) => void,
  /** The shell saw a drop but could not grant any of its files. */
  onRefused: () => void,
): () => void {
  return listenDesktop<string[]>('kator://native-drop', (payload) => {
    const paths = Array.isArray(payload) ? payload.filter((item) => typeof item === 'string') : [];
    if (paths.length > 0) handler(paths);
    else onRefused();
  });
}

/** Listens to a shell event until stopped; does nothing outside the desktop app. */
function listenDesktop<T>(name: string, handler: (payload: T) => void): () => void {
  const bridge = getDesktopBridge();
  if (!bridge) return () => {};
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void bridge
    .listen<T>(name, (event) => {
      if (!disposed) handler(event.payload);
    })
    .then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    })
    .catch(() => {});
  return () => {
    disposed = true;
    unlisten?.();
  };
}
