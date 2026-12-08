import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { PHASE_0_PROJECT_SCHEMA_VERSION, type ServerHealth } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import {
  assertLoopbackHost,
  createLoopbackCapabilityToken,
  formatLoopbackHostForUrl,
  isAllowedHostHeader,
  isAllowedOriginHeader,
  resolveContainedPath,
  verifyCapabilityToken,
} from './security.js';

export {
  assertLoopbackHost,
  createLoopbackCapabilityToken,
  formatLoopbackHostForUrl,
  isAllowedHostHeader,
  isAllowedOriginHeader,
  resolveContainedPath,
  verifyCapabilityToken,
};

export interface ServerRuntimeConfig {
  readonly host: string;
  readonly port: number;
  readonly capabilityToken: string;
  readonly allowedOriginsPorts: readonly number[];
}

export interface LocalServerHandle {
  readonly url: string;
  readonly port: number;
  readonly host: string;
  close: () => Promise<void>;
}

export function createDefaultServerConfig(
  port = 4173,
  capabilityToken = createLoopbackCapabilityToken(),
  allowedOriginsPorts: readonly number[] = [port, 5173],
): ServerRuntimeConfig {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid TCP port: ${String(port)}`);
  }
  return {
    host: '127.0.0.1',
    port,
    capabilityToken,
    allowedOriginsPorts,
  };
}

export function createServerHealthPayload(config: Pick<ServerRuntimeConfig, 'host'>): ServerHealth {
  const bindHost = assertLoopbackHost(config.host);
  createRationalTime('0', 30000, 1001);
  return {
    status: 'ready',
    schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
    bindHost,
    phase: 'phase-0',
  };
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  });
  res.end(payload);
}

/** Handles HTTP requests with loopback Host/Origin checks and bearer capability enforcement. */
export function handleLocalRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: ServerRuntimeConfig,
  actualPort: number,
): void {
  if (!isAllowedHostHeader(req.headers.host, actualPort)) {
    writeJson(res, 403, { error: 'FORBIDDEN_HOST' });
    return;
  }

  const allowedPorts = config.allowedOriginsPorts.includes(actualPort)
    ? config.allowedOriginsPorts
    : [actualPort, ...config.allowedOriginsPorts];
  if (!isAllowedOriginHeader(req.headers.origin, allowedPorts)) {
    writeJson(res, 403, { error: 'FORBIDDEN_ORIGIN' });
    return;
  }

  if (!verifyCapabilityToken(req.headers.authorization, config.capabilityToken)) {
    writeJson(res, 401, { error: 'UNAUTHORIZED' });
    return;
  }

  const baseOrigin = `http://${formatLoopbackHostForUrl(config.host)}:${String(actualPort)}`;
  const rawUrl = req.url ?? '/';
  let url: URL;
  try {
    url = new URL(rawUrl, baseOrigin);
  } catch {
    writeJson(res, 400, { error: 'BAD_REQUEST' });
    return;
  }

  // Reject absolute-form proxy requests targeting an unexpected origin.
  if (url.origin !== baseOrigin) {
    writeJson(res, 400, { error: 'BAD_REQUEST' });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    writeJson(res, 200, createServerHealthPayload(config));
    return;
  }

  writeJson(res, 404, { error: 'NOT_FOUND' });
}

/** Starts a loopback-only Phase 0 health server with zero external egress. */
export async function startLocalServer(config: ServerRuntimeConfig): Promise<LocalServerHandle> {
  const bindHost = assertLoopbackHost(config.host);
  let actualPort = config.port;

  const server = http.createServer((req, res) => {
    handleLocalRequest(req, res, config, actualPort);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, bindHost, () => {
      server.off('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Expected TCP address from local HTTP server.'));
        return;
      }
      actualPort = address.port;
      resolve();
    });
  });

  const formattedHost = formatLoopbackHostForUrl(bindHost);
  return {
    host: bindHost,
    port: actualPort,
    url: `http://${formattedHost}:${String(actualPort)}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}
