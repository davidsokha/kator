#!/usr/bin/env node
import fs from 'node:fs';
import net from 'node:net';
import { isPublicIpv4 } from './address-policy.mjs';

const effectiveCapabilities = fs
  .readFileSync('/proc/self/status', 'utf8')
  .match(/^CapEff:\s+([0-9a-f]+)$/m)?.[1];
if (effectiveCapabilities !== '0000000000000000') {
  throw new Error('egress gateway retained Linux capabilities after firewall setup');
}

const providerHosts = new Set([
  'api.openai.com',
  'api.anthropic.com',
  'auth.openai.com',
  'chatgpt.com',
  'platform.claude.com',
]);
const ALLOWED_ADDRESSES = new Map(
  Object.entries(JSON.parse(process.env.KATOR_EGRESS_ADDRESSES ?? '{}')),
);
for (const [host, addresses] of ALLOWED_ADDRESSES) {
  if (
    !providerHosts.has(host) ||
    !Array.isArray(addresses) ||
    !addresses.length ||
    !addresses.every(isPublicIpv4)
  ) {
    throw new Error('Invalid gateway destination configuration');
  }
}

function reject(socket, status, message) {
  socket.end(
    `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`,
  );
}

const server = net.createServer((client) => {
  client.setTimeout(5000, () => client.destroy());
  let request = '';
  client.on('data', async (chunk) => {
    request += chunk.toString('ascii');
    if (request.length > 8192) {
      reject(client, '400 Bad Request', 'request too large');
      return;
    }
    if (!request.includes('\r\n\r\n')) return;
    client.removeAllListeners('data');
    const [line] = request.split('\r\n');
    const match = /^CONNECT ([a-z0-9.-]+):([0-9]+) HTTP\/1\.[01]$/i.exec(line ?? '');
    const hostname = match?.[1]?.toLowerCase();
    const port = Number(match?.[2]);
    if (!match || !hostname || port !== 443 || !ALLOWED_ADDRESSES.has(hostname)) {
      reject(client, '403 Forbidden', 'destination denied');
      return;
    }

    try {
      const addresses = ALLOWED_ADDRESSES.get(hostname) ?? [];
      if (addresses.length === 0 || addresses.some((address) => !isPublicIpv4(address))) {
        reject(client, '403 Forbidden', 'destination address denied');
        return;
      }
      const upstream = net.connect({ host: addresses[0], port, family: 4 });
      upstream.once('error', () => reject(client, '502 Bad Gateway', 'upstream unavailable'));
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        client.setTimeout(0);
        upstream.setTimeout(0);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      client.once('close', () => upstream.destroy());
      client.once('error', () => upstream.destroy());
    } catch {
      reject(client, '502 Bad Gateway', 'destination resolution failed');
    }
  });
});

server.listen(3128, '0.0.0.0');
