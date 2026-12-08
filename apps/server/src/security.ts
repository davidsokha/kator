import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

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

function resolveDeepestExistingRealPath(targetPath: string): {
  existingRealPath: string;
  remainingSegments: string[];
} {
  const remainingSegments: string[] = [];
  let cursor = path.resolve(targetPath);

  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new Error(`No existing ancestor directory for path "${targetPath}".`);
    }
    remainingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }

  return {
    existingRealPath: fs.realpathSync(cursor),
    remainingSegments,
  };
}

/**
 * Resolves a candidate path inside an approved root and rejects traversal or symlink escapes.
 * Works both for existing files and for not-yet-created descendants under approved folders.
 */
export function resolveContainedPath(approvedRoot: string, candidatePath: string): string {
  if (candidatePath.includes('\0') || approvedRoot.includes('\0')) {
    throw new Error('Path contains invalid NUL byte.');
  }
  if (!candidatePath.trim()) {
    throw new Error('Candidate path must not be empty.');
  }

  const realRoot = fs.realpathSync(path.resolve(approvedRoot));
  const resolvedCandidate = path.resolve(realRoot, candidatePath);
  const { existingRealPath, remainingSegments } = resolveDeepestExistingRealPath(resolvedCandidate);
  const canonicalCandidate = path.join(existingRealPath, ...remainingSegments);

  const relative = path.relative(realRoot, canonicalCandidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Path "${candidatePath}" escapes approved root.`);
  }

  return canonicalCandidate;
}
