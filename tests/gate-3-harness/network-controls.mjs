#!/usr/bin/env node
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';

const proxyHost = process.env['KATOR_PROXY_HOST'];
const hostGateway = process.env['KATOR_HOST_GATEWAY'];
if (!proxyHost || !hostGateway) throw new Error('Network control targets were not provided');
const effectiveCapabilities = fs
  .readFileSync('/proc/self/status', 'utf8')
  .match(/^CapEff:\s+([0-9a-f]+)$/m)?.[1];
if (effectiveCapabilities !== '0000000000000000')
  throw new Error('network probe retained Linux capabilities');

function connectProxy(hostname) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(3128, proxyHost);
    let response = '';
    socket.setTimeout(5000);
    socket.once('connect', () =>
      socket.write(`CONNECT ${hostname}:443 HTTP/1.1\r\nHost: ${hostname}:443\r\n\r\n`),
    );
    socket.on('data', (chunk) => {
      response += chunk.toString('ascii');
      if (response.includes('\r\n\r\n')) {
        socket.destroy();
        resolve(response.split('\r\n', 1)[0]);
      }
    });
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('proxy timeout'));
    });
    socket.once('error', reject);
  });
}

function providerHandshake(hostname, tlsOnly = false) {
  return new Promise((resolve, reject) => {
    const proxy = net.connect(3128, proxyHost);
    let response = '';
    proxy.once('connect', () =>
      proxy.write(`CONNECT ${hostname}:443 HTTP/1.1\r\nHost: ${hostname}:443\r\n\r\n`),
    );
    proxy.on('data', (chunk) => {
      response += chunk.toString('ascii');
      if (!response.includes('\r\n\r\n')) return;
      proxy.removeAllListeners('data');
      if (!response.startsWith('HTTP/1.1 200')) {
        proxy.destroy();
        reject(new Error(`allowed destination was denied: ${response.split('\r\n', 1)[0]}`));
        return;
      }
      const secure = tls.connect({ socket: proxy, servername: hostname, rejectUnauthorized: true });
      secure.setTimeout(5000, () => secure.destroy(new Error('TLS timeout')));
      secure.once('secureConnect', () => {
        if (tlsOnly) {
          resolve('certificate_verified');
          secure.destroy();
          return;
        }
        secure.write(`GET /v1/models HTTP/1.1\r\nHost: ${hostname}\r\nConnection: close\r\n\r\n`);
      });
      let status = '';
      secure.once('data', (data) => {
        status = data.toString('ascii').split('\r\n', 1)[0] ?? '';
      });
      secure.once('end', () =>
        status.startsWith('HTTP/1.1 401') || status.startsWith('HTTP/1.1 403')
          ? resolve(status)
          : reject(new Error(`expected unauthenticated denial, received ${status || 'no status'}`)),
      );
      secure.once('error', reject);
    });
    proxy.once('error', reject);
  });
}

function mustBeBlocked(host, port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(1800);
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`direct route unexpectedly connected to ${host}:${port}`));
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve('timeout');
    });
    socket.once('error', () => resolve('connection_refused'));
  });
}

const result = {
  allowedOpenAI: await providerHandshake('api.openai.com'),
  allowedAnthropic: await providerHandshake('api.anthropic.com'),
  deniedUnlistedProxy: await connectProxy('example.com').then((line) => {
    if (!line.includes('403')) throw new Error(`unlisted destination was not denied: ${line}`);
    return line;
  }),
  deniedDirectPublic: await mustBeBlocked('1.1.1.1', 443),
  deniedDirectPublicIpv6: await mustBeBlocked('2606:4700:4700::1111', 443),
  deniedHostGateway: await mustBeBlocked(hostGateway, 22),
};
result.subscriptionTls = Object.fromEntries(
  await Promise.all(
    (process.env.KATOR_SUBSCRIPTION_HOSTS ?? '')
      .split(',')
      .filter(Boolean)
      .map(async (host) => [host, await providerHandshake(host, true)]),
  ),
);
process.stdout.write(`${JSON.stringify(result)}\n`);
