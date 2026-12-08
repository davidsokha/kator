import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tag = 'kator-gate3-egress-harness:phase0';
const name = `kator-app-fixture-${randomUUID()}`;
const docker = (args, timeout = 5000) =>
  execFileSync('docker', args, {
    timeout,
    encoding: 'utf8',
  }).trim();

for (const provider of ['CODEX', 'CLAUDE']) {
  for (const field of ['BINARY', 'MODEL', 'EFFORT']) {
    const key = `KATOR_${provider}_${field}`;
    if (!process.env[key]) throw new Error(`Missing ${key}`);
  }
}
// Rebuild so the fixture and entrypoint match this checkout (cached when unchanged).
execFileSync('docker', ['build', '-q', '-t', tag, here], { stdio: 'ignore', timeout: 300_000 });
const imageId = docker(['image', 'inspect', tag, '-f', '{{.Id}}']);
const networkId = docker(['network', 'create', '--internal', name]);
try {
  docker([
    'run',
    '-d',
    '--name',
    name,
    '--network',
    networkId,
    '--read-only',
    '--user',
    '10001:10001',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--entrypoint',
    'node',
    imageId,
    '/opt/kator-gate3-harness/provider-fixture.mjs',
  ]);
  const gatewayIpv4 = docker([
    'inspect',
    name,
    '-f',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
  ]);
  const evidenceDir = path.join(here, '.out');
  fs.mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });
  const evidencePath = path.join(evidenceDir, `${name}.json`);
  execFileSync(
    'pnpm',
    [
      '--filter',
      '@kator/server',
      'exec',
      'vitest',
      'run',
      'src/live-provider-acceptance.test.ts',
      '--config',
      '../../vitest.config.ts',
    ],
    {
      cwd: path.resolve(here, '../..'),
      timeout: 90_000,
      stdio: 'inherit',
      env: {
        ...process.env,
        KATOR_LIVE_PROVIDER_CONSENT: '0',
        KATOR_PROVIDER_FIXTURE: '1',
        KATOR_PROVIDER_NETWORK_ID: networkId,
        KATOR_PROVIDER_GATEWAY_IPV4: gatewayIpv4,
        KATOR_PROVIDER_IMAGE_ID: imageId,
        KATOR_LIVE_PROVIDER_EVIDENCE_PATH: evidencePath,
      },
    },
  );
  console.log(evidencePath);
} finally {
  // The fixture logs only request kinds and planned tool names.
  if (process.env.KATOR_FIXTURE_LOG === '1') {
    try {
      console.log(docker(['logs', name]));
    } catch {
      console.error('Fixture log unavailable');
    }
  }
  for (const args of [
    ['rm', '-f', name],
    ['network', 'rm', networkId],
  ]) {
    try {
      docker(args);
    } catch {
      console.error('Failed to remove an offline acceptance Docker resource');
    }
  }
}
