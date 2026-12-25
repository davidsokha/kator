interface Route {
  readonly method: string;
  readonly path: RegExp;
}

const COMMAND_ROUTES: readonly Route[] = [
  { method: 'GET', path: /^\/info$/ },
  { method: 'POST', path: /^\/media$/ },
  { method: 'POST', path: /^\/export$/ },
  { method: 'GET', path: /^\/export\/[A-Za-z0-9._-]{1,64}$/ },
  { method: 'POST', path: /^\/export\/[A-Za-z0-9._-]{1,64}\/cancel$/ },
];

/** All that `kator mcp` needs: connect, then call tools. The tools themselves are allowlisted. */
const AGENT_ROUTES: readonly Route[] = [
  { method: 'POST', path: /^\/agents$/ },
  { method: 'POST', path: /^\/agents\/[A-Za-z0-9-]{1,64}\/tools\/[a-z_]{1,64}$/ },
];

function allows(routes: readonly Route[], method: string | undefined, pathname: string): boolean {
  const subPath = /^\/api\/projects\/[^/]+(\/.*)$/.exec(pathname)?.[1];
  return (
    subPath !== undefined &&
    routes.some((route) => route.method === method && route.path.test(subPath))
  );
}

/**
 * Whether the key that `kator` commands use may call this route. Everything not listed is refused,
 * so a new route stays closed: the key cannot edit, approve, restore, browse folders or sign in.
 */
export function commandMayCall(method: string | undefined, pathname: string): boolean {
  return allows(COMMAND_ROUTES, method, pathname);
}

/**
 * Whether the key that `kator mcp` uses may call this route. An agent holding it cannot accept its
 * own proposal, export, import, or see or disconnect other agents.
 */
export function agentMayCall(method: string | undefined, pathname: string): boolean {
  return allows(AGENT_ROUTES, method, pathname);
}
