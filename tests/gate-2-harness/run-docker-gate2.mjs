#!/usr/bin/env node
/**
 * Host orchestrator for Kator's isolated Phase 0 Gate 2 Docker verification.
 *
 * 1. Detects Docker installation, active context, and whether Docker Desktop / Docker VMM is active.
 * 2. Builds the reproducible Gate 2 test image (online build step separated from offline runtime).
 * 3. Generates synthetic test media on host and runs an ephemeral container with:
 *      --network none
 *      non-root UID/GID
 *      --cap-drop=ALL
 *      --security-opt=no-new-privileges:true
 *      --read-only
 *      scoped tmpfs (/tmp, /dev/shm, /work/run) and scoped bind mounts (/work/originals:ro, /work/exports)
 *    with zero host credentials or Docker socket mounts.
 * 4. Extracts container logs, inspect state, and gate-2-evidence.json from the stopped container,
 *    runs host-side verify-media.mjs independently, and removes the stopped container.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMAGE_TAG = 'kator-gate2-harness:phase0';

export function detectDockerEnvironment() {
  const versionOut = execFileSync('docker', ['version', '--format', '{{json .}}'], {
    encoding: 'utf8',
  });
  const version = JSON.parse(versionOut);

  const contextsRaw = execFileSync('docker', ['context', 'ls', '--format', '{{json .}}'], {
    encoding: 'utf8',
  });
  const contexts = contextsRaw
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  const infoOut = execFileSync('docker', ['info', '--format', '{{json .}}'], {
    encoding: 'utf8',
  });
  const info = JSON.parse(infoOut);

  const activeContext = contexts.find((c) => c.Current) ?? contexts[0] ?? null;
  const platformName = info.ClientInfo?.Platform?.Name ?? '';
  const isDockerDesktop =
    /Docker Desktop/i.test(platformName) ||
    /desktop-linux/i.test(activeContext?.Name ?? '') ||
    /docker-desktop/i.test(info.OperatingSystem ?? '');

  let vmmStatus = 'not_applicable_docker_engine';
  const home = process.env.HOME;
  if (home) {
    for (const candidate of [
      path.join(home, '.docker', 'desktop', 'settings-store.json'),
      path.join(home, '.docker', 'desktop', 'settings.json'),
    ]) {
      if (fs.existsSync(candidate)) {
        try {
          const settings = JSON.parse(fs.readFileSync(candidate, 'utf8'));
          if (typeof settings.useVirtualizationFramework === 'boolean' || 'vmm' in settings) {
            vmmStatus = JSON.stringify(settings);
          } else {
            vmmStatus = 'docker_desktop_settings_present_vmm_unknown';
          }
        } catch {
          vmmStatus = 'docker_desktop_settings_unreadable';
        }
        break;
      }
    }
  }

  return {
    preferredBackend: 'Docker Desktop with Docker VMM',
    dockerDesktopDetected: isDockerDesktop,
    vmmStatus,
    activeContext: activeContext?.Name ?? null,
    activeEndpoint: activeContext?.DockerEndpoint ?? null,
    clientVersion: version.Client?.Version ?? null,
    serverVersion: version.Server?.Version ?? null,
    platformName,
    defaultRuntime: info.DefaultRuntime ?? null,
    osType: info.OSType ?? null,
    operatingSystem: info.OperatingSystem ?? null,
    kernelVersion: info.KernelVersion ?? null,
    architecture: info.Architecture ?? null,
    securityOptions: info.SecurityOptions ?? [],
    linuxContainersAvailable: info.OSType === 'linux',
  };
}

function resolveContainerUidGid() {
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  if (typeof uid === 'number' && uid > 0 && typeof gid === 'number' && gid > 0) {
    return { uid, gid };
  }
  return { uid: 10001, gid: 10001 };
}

function main() {
  const fullDuration = process.argv.includes('--full');
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const runRoot = path.join(__dirname, '.out', `docker-run-${runId}`);
  const originalsDir = path.join(runRoot, 'originals');
  const exportsDir = path.join(runRoot, 'exports');

  for (const dir of [originalsDir, exportsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const dockerEnv = detectDockerEnvironment();
  console.log('Detected Docker environment:', JSON.stringify(dockerEnv, null, 2));
  if (!dockerEnv.linuxContainersAvailable) {
    throw new Error('Linux containers are required for Gate 2 harness execution.');
  }

  // 1. Build reproducible Gate 2 test image (online dependency installation isolated to build stage).
  console.log(`Building Docker image ${IMAGE_TAG}...`);
  execFileSync('docker', ['build', '-t', IMAGE_TAG, __dirname], {
    stdio: 'inherit',
  });

  // 2. Generate synthetic test media on host.
  const genArgs = [path.join(__dirname, 'generate-fixtures.mjs'), '--out-dir', originalsDir];
  if (!fullDuration) {
    genArgs.push('--quick');
  }
  execFileSync(process.execPath, genArgs, { stdio: 'inherit' });

  // 3. Create and run hardened --network none container.
  const { uid, gid } = resolveContainerUidGid();
  const containerName = `kator-gate2-${runId.toLowerCase()}`;
  const tmpfsOpts = `rw,nosuid,nodev,uid=${String(uid)},gid=${String(gid)}`;
  const createArgs = [
    'create',
    '--name',
    containerName,
    '--network',
    'none',
    '--user',
    `${String(uid)}:${String(gid)}`,
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--read-only',
    '--tmpfs',
    `/tmp:${tmpfsOpts},size=1024m`,
    '--tmpfs',
    `/dev/shm:${tmpfsOpts},size=512m`,
    '--tmpfs',
    `/work/run:${tmpfsOpts},size=1024m`,
    '--mount',
    `type=bind,src=${originalsDir},dst=/work/originals,readonly`,
    '--mount',
    `type=bind,src=${exportsDir},dst=/work/exports`,
    IMAGE_TAG,
  ];

  let containerCreated = false;
  let exitCode = 1;
  try {
    execFileSync('docker', createArgs, { stdio: 'inherit' });
    containerCreated = true;

    const startRes = spawnSync('docker', ['start', '-a', containerName], {
      stdio: 'inherit',
    });
    exitCode = startRes.status ?? 1;

    // 4. Extract logs & inspection state from the stopped container before removing it.
    const containerLogs = execFileSync('docker', ['logs', containerName], {
      encoding: 'utf8',
    });
    fs.writeFileSync(path.join(runRoot, 'container.log'), containerLogs, 'utf8');

    const inspectOut = execFileSync('docker', ['inspect', containerName], {
      encoding: 'utf8',
    });
    fs.writeFileSync(path.join(runRoot, 'container-inspect.json'), inspectOut, 'utf8');

    const evidenceFile = path.join(exportsDir, 'gate-2-evidence.json');
    const innerEvidence = fs.existsSync(evidenceFile)
      ? JSON.parse(fs.readFileSync(evidenceFile, 'utf8'))
      : null;

    // 5. Independently verify originals hashes & showcase/sync exports from host side as well.
    let hostVerifyPassed = false;
    if (innerEvidence?.verdict === 'GO') {
      execFileSync(
        process.execPath,
        [
          path.join(__dirname, 'verify-media.mjs'),
          '--manifest',
          path.join(originalsDir, 'manifest.json'),
          '--export',
          path.join(exportsDir, 'showcase.mp4'),
          '--expected-duration',
          fullDuration ? '30' : '6',
          '--verify-sync',
          path.join(exportsDir, 'sync-export.mp4'),
          '--verify-vfr',
          path.join(originalsDir, 'clip-vfr.mp4'),
        ],
        { stdio: 'inherit' },
      );
      hostVerifyPassed = true;
    }

    const hostSummary = {
      dockerEnvironment: dockerEnv,
      containerName,
      imageTag: IMAGE_TAG,
      containerUser: `${String(uid)}:${String(gid)}`,
      containerExitCode: exitCode,
      hostVerifyPassed,
      innerEvidence,
    };
    fs.writeFileSync(
      path.join(runRoot, 'host-gate2-summary.json'),
      `${JSON.stringify(hostSummary, null, 2)}\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(__dirname, '.out', 'latest-gate2-summary.json'),
      `${JSON.stringify(hostSummary, null, 2)}\n`,
      'utf8',
    );
    console.log(`Extracted Gate 2 evidence and logs into ${runRoot}`);
  } finally {
    if (containerCreated) {
      execFileSync('docker', ['rm', '-f', containerName], { stdio: 'inherit' });
      console.log(`Removed stopped container ${containerName}.`);
    }
  }

  process.exitCode = exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
