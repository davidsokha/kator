/** A refused RPC call, keeping the server's error code and HTTP status. */
export class KatorRpcError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'KatorRpcError';
  }
}

let reachable = true;
const listeners = new Set<() => void>();

function setReachable(next: boolean): void {
  if (reachable === next) return;
  reachable = next;
  for (const listener of listeners) listener();
}

/** Whether the last call reached the local server; background polling keeps it current. */
export const serverReachability = {
  get: () => reachable,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/** `fetch` for the local server. No answer at all becomes a clear error, not "Failed to fetch". */
export async function serverFetch(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    const response = await fetch(url, init);
    setReachable(true);
    return response;
  } catch (error) {
    if (init.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw error;
    }
    setReachable(false);
    throw new KatorRpcError(
      'SERVER_UNREACHABLE',
      0,
      'Kator’s local server is not responding. Restart Kator.',
    );
  }
}

/** The JSON body, or a clear error when the server answered with something else. */
export async function readServerJson(
  response: Response,
  signal?: AbortSignal | null,
): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await response.json();
    if (parsed !== null && typeof parsed === 'object') return parsed as Record<string, unknown>;
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  throw new KatorRpcError(
    'INVALID_RESPONSE',
    response.status,
    `Kator’s local server sent an unreadable answer (${String(response.status)}). Try again.`,
  );
}
