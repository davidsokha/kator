const COMMAND_ROUTES: readonly { readonly method: string; readonly path: RegExp }[] = [
  { method: 'GET', path: /^\/info$/ },
  { method: 'POST', path: /^\/media$/ },
  { method: 'POST', path: /^\/export$/ },
  { method: 'GET', path: /^\/export\/[A-Za-z0-9._-]{1,64}$/ },
  { method: 'POST', path: /^\/export\/[A-Za-z0-9._-]{1,64}\/cancel$/ },
];

/**
 * Whether the key that `kator` commands use may call this route. Everything not listed is refused,
 * so a new route stays closed: the key cannot edit, approve, restore, browse folders or sign in.
 */
export function commandMayCall(method: string | undefined, pathname: string): boolean {
  const subPath = /^\/api\/projects\/[^/]+(\/.*)$/.exec(pathname)?.[1];
  return (
    subPath !== undefined &&
    COMMAND_ROUTES.some((route) => route.method === method && route.path.test(subPath))
  );
}
