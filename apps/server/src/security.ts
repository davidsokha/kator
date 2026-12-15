import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const MAX_SYMLINK_HOPS = 40;

/** Normalizes and validates that a bind host targets loopback only. */
export function assertLoopbackHost(host: string): string {
  const normalized = host.trim().toLowerCase();
  if (!LOOPBACK_HOSTS.has(normalized)) {
    throw new Error(
      `Refusing non-loopback bind host "${host}" during Phase 0; use 127.0.0.1, localhost, or ::1.`,
    );
  }
  return normalized === '[::1]' ? '::1' : normalized;
}

/** Formats a validated loopback host for HTTP/URL origin construction (brackets IPv6). */
export function formatLoopbackHostForUrl(host: string): string {
  const normalized = assertLoopbackHost(host);
  return normalized === '::1' ? '[::1]' : normalized;
}

/** Generates a 256-bit ephemeral capability token for loopback RPC/HTTP calls. */
export function createLoopbackCapabilityToken(): string {
  return randomBytes(32).toString('base64url');
}

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Constant-time verification of an Authorization: Bearer <token> header. */
export function verifyCapabilityToken(
  authorizationHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authorizationHeader || !expectedToken) {
    return false;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  if (!match?.[1]) {
    return false;
  }
  return timingSafeEqual(sha256Digest(match[1]), sha256Digest(expectedToken));
}

/** Constant-time verification for a shared opaque secret header. */
export function verifyOpaqueSecret(
  provided: string | undefined,
  expected: string | undefined,
): boolean {
  if (!provided || !expected) return false;
  return timingSafeEqual(sha256Digest(provided), sha256Digest(expected));
}

/** Rejects DNS-rebinding Host headers that do not match a local loopback host and expected port. */
export function isAllowedHostHeader(hostHeader: string | undefined, expectedPort: number): boolean {
  if (!hostHeader) {
    return false;
  }
  const trimmed = hostHeader.trim().toLowerCase();
  const portSuffix = `:${String(expectedPort)}`;
  return (
    trimmed === `127.0.0.1${portSuffix}` ||
    trimmed === `localhost${portSuffix}` ||
    trimmed === `[::1]${portSuffix}`
  );
}

/**
 * Validates Origin on browser-originated requests to block cross-site local RPC access.
 * Requests without an Origin header (e.g. local CLI/process clients) still require a valid token.
 */
export function isAllowedOriginHeader(
  originHeader: string | undefined,
  allowedPorts: readonly number[],
): boolean {
  if (originHeader === undefined) {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(hostname)) {
    return false;
  }
  const port = parsed.port === '' ? 80 : Number(parsed.port);
  return allowedPorts.includes(port);
}

function isSubpathOrEqual(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function splitRelativeSegments(rootDir: string, targetPath: string): string[] {
  const rel = path.relative(rootDir, targetPath);
  if (rel === '') {
    return [];
  }
  return rel.split(path.sep).filter((seg) => seg.length > 0 && seg !== '.');
}

/**
 * Resolves a candidate path inside an approved root and rejects traversal or symlink escapes
 * for both existing and nonexistent (dangling) symlink targets.
 *
 * Security limitation (TOCTOU): this validates path containment via `lstatSync`/`readlinkSync`
 * before a subsequent filesystem call. If an untrusted process has concurrent write access to
 * intermediate directories inside `approvedRoot`, a directory/symlink swap could occur between
 * validation and open/write. Gates 3 and 6 require OS-level isolation (`O_NOFOLLOW`/read-only
 * mounts/unprivileged process boundaries) alongside path validation.
 */
export function resolveContainedPath(approvedRoot: string, candidatePath: string): string {
  if (candidatePath.includes('\0') || approvedRoot.includes('\0')) {
    throw new Error('Path contains invalid NUL byte.');
  }
  if (!candidatePath.trim()) {
    throw new Error('Candidate path must not be empty.');
  }

  const realRoot = fs.realpathSync(path.resolve(approvedRoot));
  const initialTarget = path.resolve(realRoot, candidatePath);
  if (!isSubpathOrEqual(realRoot, initialTarget)) {
    throw new Error(`Path "${candidatePath}" escapes approved root.`);
  }

  let currentDir = realRoot;
  let queue = splitRelativeSegments(realRoot, initialTarget);
  let hops = 0;

  while (queue.length > 0) {
    const segment = queue.shift();
    if (!segment || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (currentDir === realRoot) {
        throw new Error(`Path "${candidatePath}" escapes approved root.`);
      }
      currentDir = path.dirname(currentDir);
      continue;
    }

    const nextPath = path.join(currentDir, segment);
    let stat: fs.Stats | undefined;
    try {
      stat = fs.lstatSync(nextPath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') {
        throw error;
      }
    }

    if (stat?.isSymbolicLink()) {
      hops += 1;
      if (hops > MAX_SYMLINK_HOPS) {
        throw new Error(`Too many symbolic link hops resolving "${candidatePath}".`);
      }
      const linkTarget = fs.readlinkSync(nextPath);
      const resolvedLink = path.resolve(currentDir, linkTarget);
      if (!isSubpathOrEqual(realRoot, resolvedLink)) {
        throw new Error(`Symlink target for "${candidatePath}" escapes approved root.`);
      }
      const linkSegments = splitRelativeSegments(realRoot, resolvedLink);
      currentDir = realRoot;
      queue = [...linkSegments, ...queue];
      continue;
    }

    currentDir = nextPath;
  }

  if (!isSubpathOrEqual(realRoot, currentDir)) {
    throw new Error(`Path "${candidatePath}" escapes approved root.`);
  }
  return currentDir;
}

const SECRET_ASSIGNMENT_RE =
  /\b([A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|PASS|AUTH|CREDENTIAL)[A-Z0-9_]*)\s*=\s*([^\s"']+|"[^"]*"|'[^']*')/gi;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi;
const API_KEY_PREFIX_RE = /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,})\b/g;

/** Redacts secret assignments, bearer tokens, API key tokens, and optional local path prefixes from logs/events. */
export function redactSensitiveText(
  text: string,
  extraSecrets: readonly string[] = [],
  pathPrefixes: readonly string[] = [],
): string {
  let out = String(text)
    .replace(BEARER_RE, '$1[REDACTED]')
    .replace(API_KEY_PREFIX_RE, '[REDACTED_KEY]')
    .replace(SECRET_ASSIGNMENT_RE, '$1=[REDACTED]');

  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      out = out.replaceAll(secret, '[REDACTED]');
    }
  }
  for (const prefix of pathPrefixes) {
    if (prefix) {
      out = out.replaceAll(prefix, '<root>');
    }
  }
  return out;
}
