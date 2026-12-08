import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const inputs = [
  [
    'codex',
    process.env.KATOR_CODEX_NATIVE_BIN,
    process.env.KATOR_CODEX_MODEL,
    process.env.KATOR_CODEX_EFFORT,
  ],
  [
    'claude',
    process.env.KATOR_CLAUDE_NATIVE_BIN,
    process.env.KATOR_CLAUDE_MODEL,
    process.env.KATOR_CLAUDE_EFFORT,
  ],
];
const probe = fileURLToPath(new URL('./probe-provider-runtime.mjs', import.meta.url));
let failed = false;
for (const [provider, binary, model, effort] of inputs) {
  if (!binary || !model || !effort) {
    throw new Error(`Configure the native binary, model and effort for ${provider}`);
  }
  const executable = fs.realpathSync(binary);
  const descriptor = fs.openSync(executable, 'r');
  try {
    const magic = Buffer.alloc(4);
    fs.readSync(descriptor, magic, 0, magic.length, 0);
    if (!magic.equals(Buffer.from([127, 69, 76, 70]))) {
      throw new Error('Expected a native Linux CLI binary');
    }
  } finally {
    fs.closeSync(descriptor);
  }
  if ([executable, probe].some((file) => /[",\r\n]/.test(file))) {
    throw new Error('Unsupported character in Docker bind source');
  }

  const name = `kator-provider-probe-${randomUUID()}`;
  try {
    execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '--name',
        name,
        '--network',
        'none',
        '--read-only',
        '--user',
        '10001:10001',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges:true',
        '--pids-limit',
        '128',
        '--tmpfs',
        '/tmp:rw,nosuid,nodev,size=128m,uid=10001,gid=10001',
        '--mount',
        `type=bind,source=${executable},target=/opt/kator-provider,readonly`,
        '--mount',
        `type=bind,source=${probe},target=/opt/probe.mjs,readonly`,
        '--entrypoint',
        'node',
        'kator-gate2-harness:phase0',
        '/opt/probe.mjs',
        provider,
        model,
        effort,
      ],
      { stdio: 'inherit', timeout: 35_000 },
    );
  } catch {
    console.error(`${provider} offline runtime verification failed`);
    failed = true;
    try {
      execFileSync('docker', ['container', 'rm', '-f', name], { stdio: 'ignore', timeout: 10_000 });
    } catch {
      // Docker may already have removed the container.
    }
  }
}
if (failed) process.exitCode = 1;
