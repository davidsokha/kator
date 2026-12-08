/**
 * Guards the Vite dev-only routes (connection details and local media). These routes hand out the
 * dev server's capability token and read media files, so they answer only same-origin requests
 * addressed to the loopback dev server. That rejects other websites (cross-site fetches and media
 * embeds) and DNS-rebinding hosts. It does not stop other local processes, which this
 * development shortcut does not try to isolate; production media access goes through the server.
 */
export interface DevRequestHeaders {
  readonly host?: string | undefined;
  readonly origin?: string | undefined;
  readonly 'sec-fetch-site'?: string | undefined;
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isAllowedDevRequest(headers: DevRequestHeaders, port: number): boolean {
  const host = headers.host?.trim().toLowerCase();
  if (!host) return false;
  const separator = host.lastIndexOf(':');
  if (separator <= 0) return false;
  const hostname = host.slice(0, separator);
  if (!LOOPBACK_HOSTNAMES.has(hostname) || host.slice(separator + 1) !== String(port)) {
    return false;
  }
  const origin = headers.origin?.trim().toLowerCase();
  if (origin && origin !== `http://${host}`) return false;
  const fetchSite = headers['sec-fetch-site']?.trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  return true;
}
