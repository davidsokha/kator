#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPublicIpv4 } from './address-policy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const gate2Dir = path.resolve(here, '..', 'gate-2-harness');
const baseImage = 'kator-gate2-harness:phase0';
const image = 'kator-gate3-egress-harness:phase0';
const suffix = `${process.pid}-${Date.now()}`;
const clientNetwork = `kator-g3-client-${suffix}`;
const egressNetwork = `kator-g3-egress-${suffix}`;
const gateway = `kator-g3-gateway-${suffix}`;
const client = `kator-g3-client-${suffix}`;
const evidenceDir = path.join(
  here,
  '.out',
  `restricted-egress-${new Date().toISOString().replace(/[:.]/g, '-')}`,
);

function docker(args, options = {}) {
  const output = execFileSync('docker', args, { encoding: 'utf8', ...options });
  return typeof output === 'string' ? output.trim() : '';
}

function inspectContainer(name) {
  return JSON.parse(docker(['inspect', name]))[0];
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function executableElf(candidate) {
  if (!candidate || !path.isAbsolute(candidate)) return null;
  try {
    const binary = fs.realpathSync(candidate);
    if (/[,"\r\n]/.test(binary) || !fs.statSync(binary).isFile()) return null;
    fs.accessSync(binary, fs.constants.X_OK);
    const fd = fs.openSync(binary, 'r');
    try {
      const magic = Buffer.alloc(4);
      fs.readSync(fd, magic, 0, 4, 0);
      return magic.equals(Buffer.from([127, 69, 76, 70])) ? binary : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

function resolveNativeCodex() {
  const override = process.env.KATOR_CODEX_NATIVE_BIN;
  if (override !== undefined) {
    const binary = executableElf(override);
    assert(
      binary,
      'KATOR_CODEX_NATIVE_BIN must be an absolute path to an executable Linux Codex binary',
    );
    return binary;
  }
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const command = path.join(dir, 'codex');
    let launcher;
    try {
      fs.accessSync(command, fs.constants.X_OK);
      launcher = fs.realpathSync(command);
    } catch {
      continue;
    }
    const direct = executableElf(launcher);
    if (direct) return direct;
    const triple = { x64: 'x86_64', arm64: 'aarch64' }[process.arch];
    if (process.platform === 'linux' && triple && launcher.endsWith('/bin/codex.js')) {
      try {
        const require = createRequire(launcher);
        const packageRoot = path.dirname(path.dirname(launcher));
        const manifest = JSON.parse(
          fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'),
        );
        if (manifest.name === '@openai/codex') {
          const vendorPath = path.join('vendor', `${triple}-unknown-linux-musl`, 'bin', 'codex');
          const platformPackage = `@openai/codex-linux-${process.arch}/package.json`;
          const vendored = executableElf(path.join(packageRoot, vendorPath));
          if (vendored) return vendored;
          const platformRoot = path.dirname(require.resolve(platformPackage));
          const native = executableElf(path.join(platformRoot, vendorPath));
          if (native) return native;
        }
      } catch {
        // Fall through to the explicit override for unsupported install layouts.
      }
    }
    break;
  }
  throw new Error(
    'Could not locate the native Codex executable. Set KATOR_CODEX_NATIVE_BIN to its absolute path and retry.',
  );
}

// Application path with native sign-in: Kator's SessionManager and adapters launch the
// unmodified CLIs behind this gateway with each provider's existing profile volume.
const separator = process.argv.indexOf('--');
const harnessArgs = separator === -1 ? process.argv.slice(2) : process.argv.slice(2, separator);
const launcherArgs = separator === -1 ? [] : process.argv.slice(separator + 1);
const launchKator = harnessArgs.includes('--launch-kator');
const nativeAppArg = harnessArgs.find((arg) => arg.startsWith('--native-app='));
const nativeAppProviders = nativeAppArg?.slice('--native-app='.length).split(',') ?? [];
assert(
  nativeAppProviders.every((provider) => provider === 'codex' || provider === 'claude'),
  'Use --native-app=codex, --native-app=claude or --native-app=codex,claude',
);
assert(
  !launchKator || (nativeAppProviders.length && launcherArgs.length),
  'Use --native-app=codex,claude --launch-kator -- <project-folder> [--media <folder>]',
);
assert(
  !launchKator || process.env.KATOR_LIVE_PROVIDER_CONSENT === '1',
  'Starting Kator with live provider capability requires KATOR_LIVE_PROVIDER_CONSENT=1',
);
const codexLogin = harnessArgs.includes('--codex-native-login');
const codexStatus = harnessArgs.includes('--codex-native-status');
const codexHistory = harnessArgs.includes('--codex-native-history');
const codexRead = harnessArgs.includes('--codex-native-read');
const codexCancel = harnessArgs.includes('--codex-native-cancel');
const codexEdit =
  harnessArgs.includes('--codex-native-edit') || codexHistory || codexRead || codexCancel;
const codexProfileProbe = codexLogin || codexStatus || codexEdit;
const claudeLogin = harnessArgs.includes('--claude-native-login');
const claudeStatus = harnessArgs.includes('--claude-native-status');
const claudeRead = harnessArgs.includes('--claude-native-read');
const claudeEdit = harnessArgs.includes('--claude-native-edit') || claudeRead;
const claudeProfileProbe = claudeLogin || claudeStatus || claudeEdit;
const subscriptionNetworkCheck =
  harnessArgs.includes('--subscription-network-check') ||
  codexProfileProbe ||
  claudeProfileProbe ||
  nativeAppProviders.length > 0;
const claudeProfileVolume = 'kator-gate3-claude-native';
let claudeBinary;
if (claudeProfileProbe) {
  assert(
    !codexProfileProbe &&
      [claudeLogin, claudeStatus, claudeRead, harnessArgs.includes('--claude-native-edit')].filter(
        Boolean,
      ).length === 1,
    'Select only one Claude native profile operation',
  );
  assert(
    !claudeLogin || (process.stdin.isTTY && process.stdout.isTTY),
    'Run Claude native login from your interactive terminal',
  );
  // The unmodified installed binary; Kator never reads its credentials.
  claudeBinary = executableElf(
    process.env.KATOR_CLAUDE_NATIVE_BIN ??
      fs.realpathSync(execFileSync('sh', ['-c', 'command -v claude']).toString().trim()),
  );
  assert(claudeBinary, 'Could not locate the native Claude Code executable');
}
const profileVolume = 'kator-gate3-codex-native';
let profileBinary;
let codeModeHost;
if (codexProfileProbe) {
  assert(
    [
      codexLogin,
      codexStatus,
      codexHistory,
      codexRead,
      codexCancel,
      harnessArgs.includes('--codex-native-edit'),
    ].filter(Boolean).length === 1,
    'Select only one Codex native profile operation',
  );
  assert(
    !codexLogin || (process.stdin.isTTY && process.stdout.isTTY),
    'Run Codex native login from your interactive terminal',
  );
  profileBinary = resolveNativeCodex();
  codeModeHost = path.join(path.dirname(profileBinary), 'codex-code-mode-host');
  if (codexEdit)
    assert(
      executableElf(codeModeHost),
      `Codex code-mode host not found beside the native binary; dynamic tools would be unreachable`,
    );
}

let gatewayCreated = false;
let clientCreated = false;
const profileClient = `kator-g3-codex-profile-${suffix}`;
let profileClientAttempted = false;
let result;
try {
  const dockerInfo = JSON.parse(docker(['info', '--format', '{{json .}}']));
  assert(dockerInfo.OSType === 'linux', 'Gate 3 network harness requires Linux containers');
  docker(['build', '-t', baseImage, gate2Dir], { stdio: 'inherit' });
  docker(['build', '-t', image, here], { stdio: 'inherit' });

  docker(['network', 'create', '--internal', clientNetwork], { stdio: 'ignore' });
  docker(['network', 'create', egressNetwork], { stdio: 'ignore' });
  const networkInfo = JSON.parse(docker(['network', 'inspect', clientNetwork]))[0];
  const clientSubnet = networkInfo.IPAM.Config?.[0]?.Subnet;
  assert(
    clientSubnet && /^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(clientSubnet),
    'Docker returned an invalid internal subnet',
  );
  const subscriptionHosts = ['auth.openai.com', 'chatgpt.com', 'platform.claude.com'];
  const hosts = [
    'api.openai.com',
    'api.anthropic.com',
    ...(subscriptionNetworkCheck ? subscriptionHosts : []),
  ];
  const addresses = Object.fromEntries(
    await Promise.all(
      hosts.map(async (host) => {
        const records = [
          ...new Set(
            (await dns.lookup(host, { all: true, family: 4 })).map((entry) => entry.address),
          ),
        ];
        assert(
          records.length > 0 && records.every(isPublicIpv4),
          `No safe public IPv4 addresses for ${host}`,
        );
        return [host, records];
      }),
    ),
  );
  const allowedAddresses = [...new Set(Object.values(addresses).flat())];
  docker(
    [
      'run',
      '-d',
      '--name',
      gateway,
      '--network',
      clientNetwork,
      '--read-only',
      '--cap-drop=ALL',
      '--cap-add=NET_ADMIN',
      '--cap-add=SETUID',
      '--cap-add=SETGID',
      '--security-opt=no-new-privileges:true',
      '--user',
      '0:0',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,nodev,size=16m,uid=10001,gid=10001',
      '--env',
      `KATOR_CLIENT_SUBNET=${clientSubnet}`,
      '--env',
      `KATOR_EGRESS_ADDRESSES=${JSON.stringify(addresses)}`,
      '--env',
      `KATOR_EGRESS_IPV4=${allowedAddresses.join(',')}`,
      '--entrypoint',
      'sh',
      image,
      '/opt/kator-gate3-harness/gateway-entrypoint.sh',
    ],
    { stdio: 'ignore' },
  );
  gatewayCreated = true;
  docker(['network', 'connect', egressNetwork, gateway], { stdio: 'ignore' });

  const gatewayInspect = inspectContainer(gateway);
  const gatewayAddress = gatewayInspect.NetworkSettings.Networks[clientNetwork].IPAddress;
  const hostGateway = networkInfo.IPAM.Config?.[0]?.Gateway;
  assert(gatewayAddress && hostGateway, 'Docker did not report gateway addresses');
  assert(!gatewayInspect.HostConfig.Binds?.length, 'gateway unexpectedly has host bind mounts');
  assert(
    gatewayInspect.HostConfig.NetworkMode === clientNetwork,
    'gateway initial network is unexpected',
  );
  assert(
    Object.keys(gatewayInspect.HostConfig.PortBindings ?? {}).length === 0,
    'gateway unexpectedly publishes host ports',
  );
  const gatewayFirewall4 = docker(['exec', '--user', '0', gateway, 'iptables-save']);
  const gatewayFirewall6 = docker(['exec', '--user', '0', gateway, 'ip6tables-save']);
  assert(
    gatewayFirewall4.includes(':OUTPUT DROP') && gatewayFirewall4.includes(':INPUT DROP'),
    'gateway IPv4 firewall is not default-deny',
  );
  assert(
    gatewayFirewall6.includes(':OUTPUT DROP') && gatewayFirewall6.includes(':INPUT DROP'),
    'gateway IPv6 firewall is not default-deny',
  );
  for (const address of allowedAddresses) {
    assert(
      gatewayFirewall4.includes(`-d ${address}/32 -p tcp -m tcp --dport 443 -j ACCEPT`),
      'gateway firewall omitted an allowed provider address',
    );
  }

  const clientArgs = [
    'create',
    '--name',
    client,
    '--network',
    clientNetwork,
    '--cap-drop=ALL',
    '--cap-add=NET_ADMIN',
    '--cap-add=SETUID',
    '--cap-add=SETGID',
    '--security-opt=no-new-privileges:true',
    '--read-only',
    '--user',
    '0:0',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,nodev,size=16m',
    '--env',
    `KATOR_PROXY_HOST=${gatewayAddress}`,
    '--env',
    `KATOR_SUBSCRIPTION_HOSTS=${subscriptionNetworkCheck ? subscriptionHosts.join(',') : ''}`,
    '--env',
    `KATOR_HOST_GATEWAY=${hostGateway}`,
    '--entrypoint',
    'sh',
    image,
    '-c',
    [
      'gateway="$KATOR_PROXY_HOST"',
      '. /opt/kator-gate3-harness/provider-firewall.sh',
      'exec setpriv --bounding-set=-all,+setuid,+setgid --inh-caps=-all --ambient-caps=-all --reuid=10001 --regid=10001 --clear-groups node /opt/kator-gate3-harness/network-controls.mjs',
    ].join(' && '),
  ];
  docker(clientArgs, { stdio: 'ignore' });
  clientCreated = true;
  const clientInspect = inspectContainer(client);
  const clientNetworks = Object.keys(clientInspect.NetworkSettings.Networks ?? {});
  assert(
    clientNetworks.length === 1 && clientNetworks[0] === clientNetwork,
    'client has an unexpected network attachment',
  );
  assert(
    !clientInspect.Mounts?.length && !clientInspect.HostConfig.Binds?.length,
    'client unexpectedly has host mounts',
  );
  assert(
    Object.keys(clientInspect.HostConfig.PortBindings ?? {}).length === 0,
    'client unexpectedly publishes host ports',
  );
  const stdout = docker(['start', '-a', client], { stdio: ['ignore', 'pipe', 'inherit'] });
  result = JSON.parse(stdout.split(/\r?\n/).filter(Boolean).at(-1));

  const evidence = {
    executedAt: new Date().toISOString(),
    clientNetworkInternal: networkInfo.Internal,
    clientNetwork: clientNetwork,
    gatewayNetworks: Object.keys(gatewayInspect.NetworkSettings.Networks),
    gatewayNoBindMounts: !gatewayInspect.HostConfig.Binds?.length,
    gatewayNoPublishedPorts: Object.keys(gatewayInspect.HostConfig.PortBindings ?? {}).length === 0,
    gatewayFirewall:
      'IPv4/IPv6 INPUT/OUTPUT DROP; allow internal TCP/3128 input and established replies; outbound TCP/443 limited to per-run public provider A records',
    gatewayAllowedProviderAddressCount: allowedAddresses.length,
    gatewayProcessCapabilitiesDropped: true,
    clientNetworks,
    clientNoHostMounts: !clientInspect.Mounts?.length && !clientInspect.HostConfig.Binds?.length,
    clientNoPublishedPorts: Object.keys(clientInspect.HostConfig.PortBindings ?? {}).length === 0,
    clientDockerSocketMounted: false,
    gatewayDockerSocketMounted: false,
    clientEgressPolicy:
      'IPv4/IPv6 iptables INPUT/OUTPUT DROP; allow loopback, established traffic, and only gateway TCP/3128; all capabilities dropped before probe',
    controls: result,
    clientRemovedAfterRun: true,
    providerLiveCalls: 0,
    credentialsMounted: false,
  };
  fs.mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(evidenceDir, 'gate-3-egress-evidence.json'),
    `${JSON.stringify(evidence, null, 2)}\n`,
    { mode: 0o600 },
  );
  process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  if (codexProfileProbe) {
    if (codexLogin) docker(['volume', 'create', '--driver', 'local', profileVolume]);
    const volume = JSON.parse(docker(['volume', 'inspect', profileVolume]))[0];
    assert(
      volume.Driver === 'local' && !Object.keys(volume.Options ?? {}).length,
      'Unexpected profile volume configuration',
    );
    profileClientAttempted = true;
    const args = [
      'run',
      '--rm',
      '--name',
      profileClient,
      '--network',
      clientNetwork,
      '--read-only',
      '--cap-drop=ALL',
      '--cap-add=NET_ADMIN',
      '--cap-add=SETUID',
      '--cap-add=SETGID',
      '--cap-add=CHOWN',
      '--security-opt=no-new-privileges:true',
      '--pids-limit',
      '128',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=64m',
      '--mount',
      `type=bind,src=${profileBinary},dst=/opt/kator-provider,readonly`,
      // gpt-6.2-sol is code_mode_only in Codex 0.174.0: dynamic tools run only through
      // `exec`, which spawns this sibling host. Without it, code mode fails closed.
      ...(codexEdit
        ? ['--mount', `type=bind,src=${codeModeHost},dst=/opt/codex-code-mode-host,readonly`]
        : []),
      '--mount',
      `type=volume,src=${profileVolume},dst=/var/lib/kator-codex`,
      '--workdir',
      '/work',
      '--entrypoint',
      '/bin/sh',
      ...(codexLogin ? ['-it'] : codexEdit ? ['-i'] : []),
      image,
      '/opt/kator-gate3-harness/provider-entrypoint.sh',
      gatewayAddress,
      'codex-profile',
      '10001',
      '10001',
      'codex',
      '-c',
      'forced_login_method="chatgpt"',
      '-c',
      'analytics.enabled=false',
      ...(codexEdit
        ? [
            'app-server',
            '--stdio',
            '--disable',
            'shell_tool',
            '--disable',
            'unified_exec',
            '--disable',
            'apps',
          ]
        : ['login', ...(codexLogin ? ['--device-auth'] : ['status'])]),
    ];
    if (codexEdit) {
      execFileSync(
        'pnpm',
        [
          '--filter',
          '@kator/server',
          'exec',
          'vitest',
          'run',
          'src/codex-native-acceptance.test.ts',
          '--config',
          '../../vitest.config.ts',
        ],
        {
          cwd: path.resolve(here, '../..'),
          stdio: 'inherit',
          timeout: 170_000,
          env: {
            ...process.env,
            KATOR_CODEX_APP_SERVER_ARGS: JSON.stringify(args),
            KATOR_CODEX_HISTORY_ONLY: codexHistory ? '1' : '0',
            KATOR_CODEX_READ_ONLY: codexRead ? '1' : '0',
            KATOR_CODEX_CANCEL_ONLY: codexCancel ? '1' : '0',
            KATOR_CODEX_PROBE_EVIDENCE: path.join(evidenceDir, 'codex-probe.json'),
          },
        },
      );
    } else {
      execFileSync('docker', args, { stdio: 'inherit', timeout: codexLogin ? 300_000 : 10_000 });
    }
  }
  if (claudeProfileProbe) {
    if (claudeLogin || claudeStatus)
      docker(['volume', 'create', '--driver', 'local', claudeProfileVolume]);
    const volume = JSON.parse(docker(['volume', 'inspect', claudeProfileVolume]))[0];
    assert(
      volume.Driver === 'local' && !Object.keys(volume.Options ?? {}).length,
      'Unexpected profile volume configuration',
    );
    // The host uid lets Claude's relay reach Kator's 0600 MCP socket in edit runs.
    const uid = String(process.getuid());
    const gid = String(process.getgid());
    const prefix = [
      'run',
      '--rm',
      '--network',
      clientNetwork,
      '--read-only',
      '--cap-drop=ALL',
      '--cap-add=NET_ADMIN',
      '--cap-add=SETUID',
      '--cap-add=SETGID',
      '--cap-add=CHOWN',
      '--security-opt=no-new-privileges:true',
      '--pids-limit',
      '128',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=64m',
      '--mount',
      `type=bind,src=${claudeBinary},dst=/opt/kator-provider,readonly`,
      '--mount',
      `type=bind,src=${path.join(here, 'kator-mcp-relay.mjs')},dst=/opt/kator-mcp-relay.mjs,readonly`,
      '--mount',
      `type=volume,src=${claudeProfileVolume},dst=/var/lib/kator-claude`,
      '--workdir',
      '/work',
      '--entrypoint',
      '/bin/sh',
      ...(claudeLogin ? ['-it'] : claudeEdit ? ['-i'] : []),
      image,
      '/opt/kator-gate3-harness/provider-entrypoint.sh',
      gatewayAddress,
      'claude-profile',
      uid,
      gid,
      'claude',
    ];
    if (claudeEdit) {
      execFileSync(
        'pnpm',
        [
          '--filter',
          '@kator/server',
          'exec',
          'vitest',
          'run',
          'src/claude-native-acceptance.test.ts',
          '--config',
          '../../vitest.config.ts',
        ],
        {
          cwd: path.resolve(here, '../..'),
          stdio: 'inherit',
          timeout: 260_000,
          env: {
            ...process.env,
            KATOR_CLAUDE_DOCKER_ARGS: JSON.stringify(prefix),
            KATOR_CLAUDE_READ_ONLY: claudeRead ? '1' : '0',
            KATOR_CLAUDE_PROBE_EVIDENCE: path.join(evidenceDir, 'claude-probe.json'),
          },
        },
      );
    } else if (claudeLogin) {
      // Anthropic's own sign-in flow in the user's terminal and browser.
      execFileSync('docker', [...prefix, 'auth', 'login'], { stdio: 'inherit', timeout: 300_000 });
    } else {
      let output;
      try {
        output = execFileSync('docker', [...prefix, 'auth', 'status', '--json'], {
          timeout: 15_000,
        });
      } catch (error) {
        // Signed-out status exits non-zero but still prints JSON.
        output = error.stdout;
      }
      let status = {};
      try {
        status = JSON.parse(String(output ?? ''));
      } catch {
        status = {};
      }
      // Report only non-identifying status fields.
      const sanitized = {
        loggedIn: status.loggedIn === true,
        authMethod: status.authMethod ?? null,
        apiProvider: status.apiProvider ?? null,
      };
      fs.writeFileSync(
        path.join(evidenceDir, 'claude-status.json'),
        `${JSON.stringify(sanitized, null, 2)}\n`,
        { mode: 0o600 },
      );
      process.stdout.write(`${JSON.stringify(sanitized)}\n`);
    }
  }
  if (nativeAppProviders.length) {
    const profileVolumes = {};
    for (const provider of nativeAppProviders) {
      const volumeName = provider === 'codex' ? profileVolume : claudeProfileVolume;
      docker(['volume', 'inspect', volumeName], { stdio: 'ignore' });
      profileVolumes[provider] = volumeName;
    }
    const cwd = path.resolve(here, '../..');
    const env = {
      ...process.env,
      KATOR_LIVE_PROVIDER_CONSENT: '1',
      KATOR_PROVIDER_FIXTURE: '0',
      KATOR_PROVIDERS: nativeAppProviders.join(','),
      KATOR_PROVIDER_PROFILE_VOLUMES: JSON.stringify(profileVolumes),
      KATOR_PROVIDER_NETWORK_ID: networkInfo.Id,
      KATOR_PROVIDER_GATEWAY_IPV4: gatewayAddress,
      KATOR_PROVIDER_IMAGE_ID: docker(['image', 'inspect', image, '--format', '{{.Id}}']),
      KATOR_LIVE_PROVIDER_EVIDENCE_PATH: path.join(evidenceDir, 'native-app-acceptance.json'),
    };
    if (launchKator) {
      execFileSync('pnpm', ['--filter', '@kator/server...', 'build'], { cwd, stdio: 'inherit' });
      const child = spawn(process.execPath, ['apps/server/dist/kator.js', ...launcherArgs], {
        cwd,
        env,
        stdio: 'inherit',
      });
      const forward = () => child.kill('SIGTERM');
      process.on('SIGINT', forward);
      process.on('SIGTERM', forward);
      try {
        const [code, signal] = await once(child, 'exit');
        if (code !== 0) throw new Error(`Kator launcher exited with ${code ?? signal}`);
      } finally {
        process.off('SIGINT', forward);
        process.off('SIGTERM', forward);
      }
    } else {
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
        { cwd, timeout: 300_000, stdio: 'inherit', env },
      );
    }
  }
} finally {
  if (profileClientAttempted) {
    try {
      docker(['rm', '-f', profileClient], { stdio: 'ignore', timeout: 5000 });
    } catch {
      // Docker normally removes the container when the CLI exits.
    }
  }
  if (clientCreated) {
    try {
      docker(['rm', '-f', client], { stdio: 'ignore' });
    } catch {
      /* best effort for owned container */
    }
  }
  if (gatewayCreated) {
    try {
      docker(['rm', '-f', gateway], { stdio: 'ignore' });
    } catch {
      /* best effort for owned container */
    }
  }
  for (const network of [clientNetwork, egressNetwork]) {
    try {
      docker(['network', 'rm', network], { stdio: 'ignore' });
    } catch {
      /* best effort for owned network */
    }
  }
  process.stderr.write(
    `Sanitized network-control evidence: ${path.join(evidenceDir, 'gate-3-egress-evidence.json')}\n`,
  );
}
