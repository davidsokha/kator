export interface InjectedDesktopConnection {
  readonly serverUrl: string;
  readonly projectId: string | null;
  readonly token: string;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Reads the trusted connection object injected by the Tauri shell before page scripts run.
 * The native shell reads the user-only connection file written by its supervised sidecar and
 * passes it through the WebView initialization script; no unauthenticated HTTP bootstrap is
 * needed in that mode.
 */
export function readInjectedConnection(source: unknown): InjectedDesktopConnection | null {
  if (!source || typeof source !== 'object') return null;
  const bootstrap = (source as Record<string, unknown>)['__KATOR_BOOTSTRAP__'];
  if (!bootstrap || typeof bootstrap !== 'object' || Array.isArray(bootstrap)) return null;
  const record = bootstrap as Record<string, unknown>;
  const serverUrl = nonEmptyString(record['serverUrl']);
  const token = nonEmptyString(record['token']);
  if (!serverUrl || !token) return null;
  const projectId = record['projectId'];
  return {
    serverUrl,
    projectId: typeof projectId === 'string' ? projectId : null,
    token,
  };
}
