/** Strictly restricts the ?gallery=1 playground to development mode. */
export function isDevGalleryRequested(search: string, isDev: boolean): boolean {
  if (!isDev) return false;
  return new URLSearchParams(search).get('gallery') === '1';
}
