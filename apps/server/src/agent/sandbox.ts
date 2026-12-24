import {
  CODEX_PROFILE_UID,
  assertProviderDockerRuntime,
  dockerCommand,
  dockerEnv,
  type ProviderDockerRuntime,
} from './docker-provider.js';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProviderKind } from '@kator/contracts';
import { ServerOperationError } from '../project/project-manager.js';
import { stageProviderCredential, type StagedProviderCredential } from './provider-credential.js';
import {
  buildScrubbedProviderEnv,
  type LocalProviderProfile,
  type OsSandboxMode,
} from './provider-adapter.js';
import { getLiveProviderDescriptor } from './provider-descriptors.js';

export interface SandboxLaunchSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly containedWithOsSandbox: boolean;
  /** Bubblewrap currently shares the host network namespace; this is never an egress allowlist. */
  readonly networkEgressRestricted: boolean;
  readonly isolatedHomeDir: string;
  readonly workspaceDir: string;
}

/** A host path Kator owns, exposed to the provider at a fixed sandbox path. */
export interface SandboxMount {
  readonly source: string;
  readonly target: string;
  readonly writable?: boolean;
}

export interface SandboxLaunchOptions {
  /** Windows AppContainer MCP bridge: host pipe belongs to the server; container pipe is created by the helper. */
  readonly windowsPipeBridge?:
    { readonly hostPipe: string; readonly containerPipe: string } | undefined;
}

export interface PreparedProviderSandbox {
  readonly useOsSandbox: boolean;
  readonly hostRootDir: string;
  readonly hostWorkspaceDir: string;
  readonly containerHomeDir: string;
  readonly containerConfigDir: string;
  readonly containerFilesDir: string;
  readonly containerWorkspaceDir: string;
  writeReadOnlyFile(filename: string, content: string): string;
  /** The path the provider sees for a mount target: the target when contained, else the source. */
  pathFor(target: string): string;
  buildLaunchSpec(
    executable: string,
    args: readonly string[],
    options?: SandboxLaunchOptions,
  ): SandboxLaunchSpec;
  cleanup(): void;
}

let cachedBwrapSupport: boolean | null = null;

function appendRootMounts(args: string[]): void {
  args.push('--ro-bind', '/usr', '/usr');
  for (const top of ['/bin', '/lib', '/lib64', '/sbin']) {
    try {
      const st = fs.lstatSync(top);
      if (st.isSymbolicLink()) {
        args.push('--symlink', fs.readlinkSync(top), top);
      } else if (st.isDirectory()) {
        args.push('--ro-bind', top, top);
      }
    } catch {
      // Optional root path absent on host distro.
    }
  }
}

/**
 * Verifies real bubblewrap user/PID namespace usability (including AppArmor constraints)
 * rather than trusting binary presence or --version alone.
 */
export function detectBubblewrapSupport(forceRefresh = false): boolean {
  if (!forceRefresh && cachedBwrapSupport !== null) {
    return cachedBwrapSupport;
  }
  try {
    const probeArgs: string[] = [];
    appendRootMounts(probeArgs);
    probeArgs.push('--tmpfs', '/tmp', '--unshare-pid', '--die-with-parent', '--', 'true');
    execFileSync('bwrap', probeArgs, { stdio: 'ignore', timeout: 3000 });
    cachedBwrapSupport = true;
  } catch {
    cachedBwrapSupport = false;
  }
  return cachedBwrapSupport;
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

export function resolveExecutableOnPath(
  command: string,
  pathEnv: string | undefined,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly pathExt?: string | undefined;
  } = {},
): string | null {
  const platform = options.platform ?? process.platform;
  const win32 = platform === 'win32';
  if (path.isAbsolute(command) || command.includes(path.sep) || (win32 && command.includes('/'))) {
    return fs.existsSync(command) ? path.resolve(command) : null;
  }
  const entries = (pathEnv ?? (win32 ? '' : '/usr/local/bin:/usr/bin:/bin'))
    .split(win32 ? ';' : ':')
    .map((entry) => (win32 ? entry.replace(/^"|"$/g, '') : entry))
    .filter(Boolean);
  const extensions = win32
    ? [
        '',
        ...(options.pathExt ?? '.COM;.EXE;.BAT;.CMD')
          .split(';')
          .map((ext) => ext.trim())
          .filter(Boolean),
      ]
    : [''];
  for (const dir of entries) {
    for (const extension of extensions) {
      const candidate = path.join(dir, `${command}${extension}`);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile()) return candidate;
      } catch {
        // Try next candidate or PATH entry.
      }
    }
  }
  return null;
}

function findNodePackageRoot(realScriptPath: string): { pkgRoot: string; relEntry: string } | null {
  const marker = `${path.sep}node_modules${path.sep}`;
  const idx = realScriptPath.lastIndexOf(marker);
  if (idx === -1) return null;
  const after = realScriptPath.slice(idx + marker.length);
  const parts = after.split(path.sep);
  const pkgName =
    parts[0]?.startsWith('@') && parts[1] ? `${parts[0]}/${parts[1]}` : (parts[0] ?? '');
  if (!pkgName) return null;
  const pkgRoot = path.join(realScriptPath.slice(0, idx + marker.length), pkgName);
  const relEntry = path.relative(pkgRoot, realScriptPath);
  if (!relEntry || relEntry.startsWith('..')) return null;
  return { pkgRoot, relEntry };
}

/** OpenAI's own installer unpacks Codex with helper programs it needs beside it. */
function findCodexPackageRoot(realExec: string): string | null {
  const root = path.dirname(path.dirname(realExec));
  return path.basename(path.dirname(realExec)) === 'bin' &&
    fs.existsSync(path.join(root, 'codex-package.json'))
    ? root
    : null;
}

function sanitizeAssetSummary(shots: unknown): unknown {
  if (!shots || typeof shots !== 'object') return shots;
  const record = shots as Record<string, unknown>;
  if (!Array.isArray(record['assets'])) return shots;
  return {
    assets: record['assets'].map((item) => {
      if (!item || typeof item !== 'object') return item;
      const asset = { ...(item as Record<string, unknown>) };
      delete asset['locator'];
      return asset;
    }),
  };
}

function sanitizeProjectSummary(summary: unknown): unknown {
  if (!summary || typeof summary !== 'object') return summary;
  const copy = { ...(summary as Record<string, unknown>) };
  delete copy['projectDir'];
  delete copy['runtimeDir'];
  return copy;
}

/**
 * Prepares an isolated per-turn sandbox with:
 * - private ephemeral HOME & TMPDIR (never inheriting unrestricted host HOME)
 * - read-only sanitized workspace snapshot (never exposing canonical projectDir)
 * - explicit provider API-key environment support
 * - bubblewrap OS mount/PID namespace containment on Linux, or an AppContainer for locally
 *   signed-in CLIs on Windows (fail-closed when required)
 */
export function prepareProviderSandbox(input: {
  readonly runtimeDir: string;
  readonly projectDir: string;
  readonly sessionId: string;
  readonly provider: Exclude<ProviderKind, 'mock'>;
  readonly projectSummary: unknown;
  readonly shotsSummary: unknown;
  readonly passProviderAuthEnv: boolean;
  readonly osSandboxMode: OsSandboxMode;
  readonly allowLiveExecution: boolean;
  readonly hostEnv?: NodeJS.ProcessEnv;
  readonly dockerRuntime?: ProviderDockerRuntime | undefined;
  readonly localProfile?: LocalProviderProfile | undefined;
  readonly acceptProviderBillingRisk?: boolean | undefined;
  readonly mounts?: readonly SandboxMount[] | undefined;
  /** Windows AppContainer launcher staged in the runtime or built from the checkout. */
  readonly windowsSandboxExecutable?: string | undefined;
  /**
   * Persistent per-session provider state outside Docker (Docker uses the profile volume).
   * Kator owns it; cleanup leaves it so the native conversation can resume.
   */
  readonly stateDir?: string | undefined;
}): PreparedProviderSandbox {
  const hostEnv = input.hostEnv ?? process.env;
  const isWindows = process.platform === 'win32';
  const docker = input.dockerRuntime;
  const localProfile = input.localProfile;
  const mounts = input.mounts ?? [];
  for (const mount of mounts) {
    if (
      !path.isAbsolute(mount.source) ||
      !/^\/(?:opt|run)\/kator-[a-z0-9-]+(?:\.[a-z]+)?$/.test(mount.target) ||
      /[,"\r\n]/.test(mount.source)
    ) {
      throw new ServerOperationError('PERMISSION_DENIED', 'Invalid sandbox mount', 400);
    }
  }
  // Native sign-in: the provider's own profile volume. API-key mode stays an explicit opt-in.
  const profileVolume =
    input.provider === 'codex' || input.provider === 'claude'
      ? docker?.profileVolumes?.[input.provider]
      : undefined;
  const nativeProfile = Boolean(profileVolume);
  if ((nativeProfile || localProfile) && input.passProviderAuthEnv) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Native sign-in never forwards a provider API key',
      403,
    );
  }
  if (localProfile) {
    if (docker) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'A local provider profile cannot be combined with the Docker gateway',
        403,
      );
    }
    if (localProfile.kind !== input.provider) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'Local provider profile does not match the provider',
        403,
      );
    }
    if (!path.isAbsolute(localProfile.configDir) || !isDirectory(localProfile.configDir)) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'Local provider sign-in folder is missing',
        400,
      );
    }
    if (
      localProfile.configFile !== undefined &&
      (!path.isAbsolute(localProfile.configFile) || !isFile(localProfile.configFile))
    ) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'Local provider configuration file is missing',
        400,
      );
    }
  }
  if (
    input.allowLiveExecution &&
    !localProfile &&
    (!docker ||
      docker.offlineFixture ||
      (!nativeProfile && (!input.acceptProviderBillingRisk || !input.passProviderAuthEnv)))
  ) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Live provider execution is disabled until the CLI is launched inside the destination-restricted Docker gateway harness',
      403,
    );
  }
  if (docker) assertProviderDockerRuntime(docker);
  const credentialName = getLiveProviderDescriptor(input.provider).apiKeyEnvVar;
  if (input.allowLiveExecution && !nativeProfile && !localProfile && !hostEnv[credentialName]) {
    throw new ServerOperationError(
      'PROVIDER_CONSENT_REQUIRED',
      'Dedicated provider API key required',
      403,
    );
  }
  let useOsSandbox = Boolean(docker);
  let useAppContainer = false;
  const windowsHelper =
    isWindows &&
    input.windowsSandboxExecutable !== undefined &&
    path.isAbsolute(input.windowsSandboxExecutable) &&
    isFile(input.windowsSandboxExecutable)
      ? input.windowsSandboxExecutable
      : undefined;
  if (!docker && (input.osSandboxMode === 'required' || input.allowLiveExecution)) {
    if (isWindows) {
      if (!localProfile || !windowsHelper) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Windows AppContainer containment is unavailable; refusing uncontained provider execution',
          403,
        );
      }
      useAppContainer = true;
    } else {
      if (!detectBubblewrapSupport()) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'OS-level sandbox containment (bubblewrap) is unavailable; refusing uncontained provider execution',
          403,
        );
      }
      useOsSandbox = true;
    }
  } else if (!docker && input.osSandboxMode === 'auto') {
    if (isWindows) {
      useAppContainer = Boolean(localProfile && windowsHelper);
    } else {
      useOsSandbox = detectBubblewrapSupport();
    }
  }
  if (localProfile && !useOsSandbox && !useAppContainer) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Local provider profiles require OS-level sandbox containment',
      403,
    );
  }

  const sandboxParent = path.join(input.runtimeDir, 'sandboxes');
  fs.mkdirSync(sandboxParent, { recursive: true, mode: 0o700 });
  const hostRootDir = path.join(sandboxParent, `${input.sessionId}-${randomUUID().slice(0, 8)}`);
  const hostHomeDir = path.join(hostRootDir, 'home');
  const hostTmpDir = path.join(hostRootDir, 'tmp');
  const hostConfigDir =
    input.stateDir && !docker ? input.stateDir : path.join(hostRootDir, 'config');
  const hostFilesDir = path.join(hostRootDir, 'files');
  // Claude Code finds a session to resume by its working directory, so an AppContainer session
  // keeps one workspace path across turns. Bubblewrap gets the same effect from its mount target.
  const externalWorkspaceDir =
    useAppContainer && input.stateDir ? `${input.stateDir}-workspace` : undefined;
  const hostWorkspaceDir = externalWorkspaceDir ?? path.join(hostRootDir, 'workspace');
  // One profile per turn: concurrent turns must not share, or revoke, each other's grants.
  const appContainerName = `Kator.Provider.${randomUUID().replaceAll('-', '')}`;
  let credential: StagedProviderCredential | undefined;
  let windowsSpecPath: string | undefined;

  try {
    if (externalWorkspaceDir) fs.rmSync(externalWorkspaceDir, { recursive: true, force: true });
    for (const dir of [
      hostRootDir,
      hostHomeDir,
      hostTmpDir,
      hostConfigDir,
      hostFilesDir,
      hostWorkspaceDir,
    ]) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  } catch (error) {
    fs.rmSync(hostRootDir, { recursive: true, force: true });
    throw error;
  }

  let dockerContainer: string | undefined;
  const removeSandboxRoot = (): void => {
    const restore = (dir: string): void => {
      try {
        const st = fs.lstatSync(dir);
        if (!st.isDirectory() || st.isSymbolicLink()) return;
        // Recursive rm only needs writable parent directories; changing file
        // modes is unnecessary and chmod would follow any symlink entry.
        fs.chmodSync(dir, 0o700);
        for (const entry of fs.readdirSync(dir)) {
          const full = path.join(dir, entry);
          const st = fs.lstatSync(full);
          if (st.isDirectory() && !st.isSymbolicLink()) restore(full);
        }
      } catch {
        // Best effort before removal.
      }
    };
    try {
      restore(hostRootDir);
      fs.rmSync(hostRootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      if (externalWorkspaceDir) {
        fs.rmSync(externalWorkspaceDir, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      }
    } catch {
      // Cleanup must not replace the original setup or provider error.
    }
  };

  if (
    path.resolve(hostWorkspaceDir) === path.resolve(input.projectDir) ||
    path.resolve(hostWorkspaceDir).startsWith(path.resolve(input.projectDir) + path.sep)
  ) {
    fs.rmSync(hostRootDir, { recursive: true, force: true });
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Sandbox workspace cannot overlap canonical projectDir',
      500,
    );
  }

  if (useAppContainer && localProfile) {
    try {
      fs.mkdirSync(path.join(hostHomeDir, 'AppData', 'Roaming'), { recursive: true });
      // Windows points an AppContainer's TEMP here, under the LOCALAPPDATA it was given.
      fs.mkdirSync(
        path.join(hostHomeDir, 'AppData', 'Local', 'Packages', appContainerName, 'AC', 'Temp'),
        { recursive: true },
      );
      credential = stageProviderCredential(localProfile, hostConfigDir);
    } catch (error) {
      removeSandboxRoot();
      throw error;
    }
  }

  try {
    const summaryPath = path.join(hostWorkspaceDir, 'project-summary.json');
    const shotsPath = path.join(hostWorkspaceDir, 'shots.json');
    const readOnlyFileMode = isWindows ? 0o666 : 0o444;
    fs.writeFileSync(
      summaryPath,
      `${JSON.stringify(sanitizeProjectSummary(input.projectSummary), null, 2)}\n`,
      { encoding: 'utf8', mode: readOnlyFileMode },
    );
    fs.writeFileSync(
      shotsPath,
      `${JSON.stringify(sanitizeAssetSummary(input.shotsSummary), null, 2)}\n`,
      { encoding: 'utf8', mode: readOnlyFileMode },
    );
    if (!isWindows) fs.chmodSync(hostWorkspaceDir, 0o555);

    const containerHomeDir = useOsSandbox ? '/sandbox/home' : hostHomeDir;
    const containerConfigDir = useOsSandbox ? '/sandbox/config' : hostConfigDir;
    const containerFilesDir = useOsSandbox ? '/sandbox/files' : hostFilesDir;
    const containerWorkspaceDir = useOsSandbox ? '/sandbox/workspace' : hostWorkspaceDir;
    const containerTmpDir = useOsSandbox ? '/tmp' : hostTmpDir;
    let finalized = false;

    const restoreWritableForCleanup = (dir: string): void => {
      let dirStat: fs.Stats;
      try {
        dirStat = fs.lstatSync(dir);
      } catch {
        return;
      }
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return;
      try {
        // Leave files and links untouched. Only directory write permission is
        // needed to unlink their entries during recursive cleanup.
        if (!isWindows) fs.chmodSync(dir, 0o700);
        for (const entry of fs.readdirSync(dir)) {
          const full = path.join(dir, entry);
          try {
            const st = fs.lstatSync(full);
            if (st.isDirectory() && !st.isSymbolicLink()) {
              restoreWritableForCleanup(full);
            }
          } catch {
            // Best-effort permission restoration during cleanup.
          }
        }
      } catch {
        // Ignore cleanup permission restoration errors.
      }
    };

    return {
      useOsSandbox: useOsSandbox || useAppContainer,
      hostRootDir,
      hostWorkspaceDir,
      containerHomeDir,
      containerConfigDir,
      containerFilesDir,
      containerWorkspaceDir,

      writeReadOnlyFile(filename: string, content: string): string {
        if (finalized) {
          throw new Error('Cannot add sandbox files after launch spec creation');
        }
        if (!/^[a-zA-Z0-9._-]+$/.test(filename) || filename.includes('..')) {
          throw new ServerOperationError('PERMISSION_DENIED', 'Invalid sandbox filename', 400);
        }
        const target = path.join(hostFilesDir, filename);
        fs.writeFileSync(target, content, {
          encoding: 'utf8',
          mode: isWindows ? 0o666 : 0o444,
        });
        return useOsSandbox
          ? path.posix.join(containerFilesDir, filename)
          : path.join(hostFilesDir, filename);
      },

      pathFor(target: string): string {
        const mount = mounts.find((item) => item.target === target);
        if (!mount) throw new Error('Unknown sandbox mount');
        return useOsSandbox ? mount.target : mount.source;
      },

      buildLaunchSpec(
        executable: string,
        finalArgs: readonly string[],
        options: SandboxLaunchOptions = {},
      ): SandboxLaunchSpec {
        if (!finalized) {
          if (!isWindows) fs.chmodSync(hostFilesDir, 0o555);
          finalized = true;
        }

        const windowsResolvedExecutable = useAppContainer
          ? resolveExecutableOnPath(executable, hostEnv['PATH'], {
              pathExt: hostEnv['PATHEXT'],
            })
          : null;
        if (
          useAppContainer &&
          (!windowsResolvedExecutable || !path.isAbsolute(windowsResolvedExecutable))
        ) {
          throw new ServerOperationError(
            'PROVIDER_UNAVAILABLE',
            `Configured "${input.provider}" executable "${executable}" could not be resolved`,
            400,
          );
        }
        const windowsRealExec = windowsResolvedExecutable
          ? fs.realpathSync(windowsResolvedExecutable)
          : undefined;
        const windowsRealNode = useAppContainer ? fs.realpathSync(process.execPath) : undefined;
        const scrubbedEnv = buildScrubbedProviderEnv(
          input.provider,
          input.passProviderAuthEnv,
          hostEnv,
          {
            homeDir: containerHomeDir,
            tmpDir: containerTmpDir,
            // Bubblewrap mounts the host profile into HOME; an AppContainer gets a private one.
            ...(localProfile && !useAppContainer ? {} : { configDir: containerConfigDir }),
            pathOverride: useAppContainer
              ? path.dirname(windowsRealNode!)
              : useOsSandbox
                ? '/sandbox/bin:/sandbox/node/bin:/usr/local/bin:/usr/bin:/bin'
                : undefined,
          },
        );

        if (docker) {
          const resolved = resolveExecutableOnPath(executable, hostEnv['PATH']);
          if (!resolved || !path.isAbsolute(resolved)) {
            throw new ServerOperationError(
              'PROVIDER_UNAVAILABLE',
              'Native Linux provider executable required',
              400,
            );
          }
          const binary = fs.realpathSync(resolved);
          const fd = fs.openSync(binary, 'r');
          try {
            const magic = Buffer.alloc(4);
            fs.readSync(fd, magic, 0, 4, 0);
            if (!magic.equals(Buffer.from([127, 69, 76, 70]))) {
              throw new ServerOperationError(
                'PROVIDER_UNAVAILABLE',
                'Native Linux provider executable required',
                400,
              );
            }
          } finally {
            fs.closeSync(fd);
          }
          const bind = (source: string, target: string): string => {
            if (/[,"\r\n]/.test(source)) throw new Error('Invalid Docker bind path');
            return `type=bind,source=${source},target=${target},readonly`;
          };
          // Codex profiles belong to the harness login uid; Claude runs as the host uid so its
          // MCP relay can reach Kator's 0600 socket.
          const codexProfile = nativeProfile && input.provider === 'codex';
          const uid = codexProfile ? CODEX_PROFILE_UID : process.getuid!();
          const gid = codexProfile ? CODEX_PROFILE_UID : process.getgid!();
          const extraMounts = mounts.flatMap((mount) => [
            '--mount',
            mount.writable
              ? `type=bind,source=${mount.source},target=${mount.target}`
              : bind(mount.source, mount.target),
          ]);
          // Codex code mode needs its host binary beside the executable, or it fails closed.
          const codeModeHost = path.join(path.dirname(binary), 'codex-code-mode-host');
          if (input.provider === 'codex' && fs.existsSync(codeModeHost)) {
            extraMounts.push(
              '--mount',
              bind(fs.realpathSync(codeModeHost), '/opt/codex-code-mode-host'),
            );
          }
          const name = `kator-provider-${randomUUID()}`;
          dockerContainer = name;
          return {
            command: dockerCommand,
            args: [
              'run',
              '--rm',
              '-i',
              '--name',
              name,
              '--network',
              docker.networkId,
              '--user',
              '0:0',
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
              `/tmp:rw,nosuid,nodev,size=128m,uid=${uid},gid=${gid}`,
              '--mount',
              bind(binary, '/opt/kator-provider'),
              '--mount',
              bind(hostWorkspaceDir, '/sandbox/workspace'),
              '--mount',
              bind(hostFilesDir, '/sandbox/files'),
              ...extraMounts,
              ...(nativeProfile
                ? [
                    '--mount',
                    `type=volume,source=${profileVolume},target=/var/lib/kator-${input.provider}`,
                  ]
                : ['--env', credentialName]),
              '--workdir',
              '/sandbox/workspace',
              '--entrypoint',
              '/bin/sh',
              docker.imageId,
              '/opt/kator-gate3-harness/provider-entrypoint.sh',
              docker.gatewayIpv4,
              nativeProfile
                ? `${input.provider}-profile`
                : docker.offlineFixture
                  ? 'fixture'
                  : 'gateway',
              String(uid),
              String(gid),
              input.provider,
              ...finalArgs,
            ],
            cwd: hostWorkspaceDir,
            env: {
              ...dockerEnv,
              ...(input.allowLiveExecution && !nativeProfile
                ? { [credentialName]: hostEnv[credentialName]! }
                : {}),
            },
            containedWithOsSandbox: true,
            networkEgressRestricted: true,
            isolatedHomeDir: '/tmp/provider-home',
            workspaceDir: '/sandbox/workspace',
          };
        }

        if (useAppContainer) {
          if (!windowsHelper || !windowsRealExec || !windowsRealNode || !localProfile) {
            throw new ServerOperationError(
              'PERMISSION_DENIED',
              'Windows AppContainer containment is unavailable; refusing uncontained provider execution',
              403,
            );
          }
          const grants = new Map<string, 'rx' | 'rw'>();
          const grant = (targetPath: string, access: 'rx' | 'rw'): void => {
            if (grants.get(targetPath) !== 'rw') grants.set(targetPath, access);
          };
          grant(hostHomeDir, 'rw');
          grant(hostTmpDir, 'rw');
          grant(hostConfigDir, 'rw');
          grant(hostFilesDir, 'rx');
          grant(hostWorkspaceDir, 'rx');
          grant(windowsRealExec, 'rx');
          if (input.provider === 'claude') {
            // Claude Code starts Kator's MCP relay with Node.
            grant(windowsRealNode, 'rx');
          } else {
            // Codex code mode needs its host binary beside the executable, or tool calls fail.
            const codeModeHost = path.join(
              path.dirname(windowsRealExec),
              'codex-code-mode-host.exe',
            );
            if (isFile(codeModeHost)) grant(codeModeHost, 'rx');
          }
          for (const mount of mounts) {
            grant(mount.source, mount.writable ? 'rw' : 'rx');
          }
          const specPath = path.join(hostRootDir, 'sandbox-spec.json');
          fs.writeFileSync(
            specPath,
            `${JSON.stringify(
              {
                app_container: appContainerName,
                executable: windowsRealExec,
                args: [...finalArgs],
                cwd: hostWorkspaceDir,
                env: scrubbedEnv,
                grants: [...grants.entries()].map(([grantPath, access]) => ({
                  path: grantPath,
                  access,
                })),
                ...(options.windowsPipeBridge
                  ? {
                      pipe_bridge: {
                        host_pipe: options.windowsPipeBridge.hostPipe,
                        container_pipe: options.windowsPipeBridge.containerPipe,
                      },
                    }
                  : {}),
              },
              null,
              2,
            )}\n`,
            { encoding: 'utf8', mode: 0o600 },
          );
          windowsSpecPath = specPath;
          return {
            command: windowsHelper,
            args: ['--spec', specPath],
            cwd: hostWorkspaceDir,
            env: scrubbedEnv,
            containedWithOsSandbox: true,
            networkEgressRestricted: false,
            isolatedHomeDir: hostHomeDir,
            workspaceDir: hostWorkspaceDir,
          };
        }

        if (!useOsSandbox) {
          return {
            command: executable,
            args: finalArgs,
            cwd: hostWorkspaceDir,
            env: scrubbedEnv,
            containedWithOsSandbox: false,
            networkEgressRestricted: false,
            isolatedHomeDir: containerHomeDir,
            workspaceDir: hostWorkspaceDir,
          };
        }

        const resolvedInput = resolveExecutableOnPath(executable, hostEnv['PATH']);
        if (!resolvedInput) {
          throw new ServerOperationError(
            'PROVIDER_UNAVAILABLE',
            `Configured "${input.provider}" executable "${executable}" could not be resolved`,
            400,
          );
        }

        const realExec = fs.realpathSync(resolvedInput);
        const realNode = fs.realpathSync(process.execPath);
        const bwrapArgs: string[] = [
          '--unshare-pid',
          '--unshare-ipc',
          '--unshare-uts',
          '--cap-drop',
          'ALL',
          '--die-with-parent',
          '--dev',
          '/dev',
          '--proc',
          '/proc',
          '--ro-bind',
          '/usr',
          '/usr',
        ];

        for (const top of ['/bin', '/lib', '/lib64', '/sbin']) {
          try {
            const st = fs.lstatSync(top);
            if (st.isSymbolicLink()) {
              const linkTarget = fs.readlinkSync(top);
              bwrapArgs.push('--symlink', linkTarget, top);
            } else if (st.isDirectory()) {
              bwrapArgs.push('--ro-bind', top, top);
            }
          } catch {
            // Optional top-level root symlink/dir absent on distro.
          }
        }

        for (const etcItem of [
          '/etc/ssl',
          '/etc/ca-certificates',
          '/etc/pki',
          '/etc/nsswitch.conf',
          '/etc/hosts',
          '/etc/ld.so.cache',
          '/etc/ld.so.conf',
          '/etc/ld.so.conf.d',
        ]) {
          bwrapArgs.push('--ro-bind-try', etcItem, etcItem);
        }

        try {
          if (fs.existsSync('/etc/resolv.conf')) {
            const realResolv = fs.realpathSync('/etc/resolv.conf');
            bwrapArgs.push('--ro-bind', realResolv, '/etc/resolv.conf');
          }
        } catch {
          bwrapArgs.push('--ro-bind-try', '/etc/resolv.conf', '/etc/resolv.conf');
        }

        // Bind Node runtime read-only without exposing parent user directories.
        if (!realNode.startsWith('/usr/')) {
          bwrapArgs.push('--dir', '/sandbox/node', '--dir', '/sandbox/node/bin');
          bwrapArgs.push('--ro-bind', realNode, '/sandbox/node/bin/node');
        } else {
          bwrapArgs.push('--dir', '/sandbox/node/bin');
          bwrapArgs.push('--symlink', realNode, '/sandbox/node/bin/node');
        }

        bwrapArgs.push(
          '--tmpfs',
          '/tmp',
          '--dir',
          '/sandbox',
          '--dir',
          '/sandbox/bin',
          '--bind',
          hostHomeDir,
          '/sandbox/home',
          '--bind',
          hostConfigDir,
          '/sandbox/config',
          '--ro-bind',
          hostFilesDir,
          '/sandbox/files',
          '--ro-bind',
          hostWorkspaceDir,
          '/sandbox/workspace',
        );
        for (const mount of mounts) {
          bwrapArgs.push(mount.writable ? '--bind' : '--ro-bind', mount.source, mount.target);
        }
        if (localProfile) {
          const profileDescriptor = getLiveProviderDescriptor(localProfile.kind);
          bwrapArgs.push('--bind', localProfile.configDir, profileDescriptor.sandboxProfileTarget);
          if (localProfile.configFile && profileDescriptor.sandboxConfigFileTarget) {
            bwrapArgs.push(
              '--bind',
              localProfile.configFile,
              profileDescriptor.sandboxConfigFileTarget,
            );
          }
        }

        let containerCommand = '';
        let containerArgs: readonly string[] = finalArgs;
        const pkgInfo = findNodePackageRoot(realExec);
        const codexRoot = input.provider === 'codex' ? findCodexPackageRoot(realExec) : null;
        if (codexRoot) {
          bwrapArgs.push('--ro-bind', codexRoot, '/sandbox/pkg');
          containerCommand = `/sandbox/pkg/bin/${path.basename(realExec)}`;
        } else if (pkgInfo) {
          bwrapArgs.push('--ro-bind', pkgInfo.pkgRoot, '/sandbox/pkg');
          containerCommand = '/sandbox/node/bin/node';
          containerArgs = [`/sandbox/pkg/${pkgInfo.relEntry}`, ...finalArgs];
        } else {
          const execDest = `/sandbox/bin/${path.basename(resolvedInput)}`;
          bwrapArgs.push('--ro-bind', realExec, execDest);
          containerCommand = execDest;
        }

        bwrapArgs.push('--chdir', '/sandbox/workspace', '--', containerCommand, ...containerArgs);

        return {
          command: 'bwrap',
          args: bwrapArgs,
          cwd: hostWorkspaceDir,
          env: scrubbedEnv,
          containedWithOsSandbox: true,
          networkEgressRestricted: false,
          isolatedHomeDir: '/sandbox/home',
          workspaceDir: '/sandbox/workspace',
        };
      },

      cleanup(): void {
        if (dockerContainer) {
          try {
            execFileSync(dockerCommand, ['rm', '-f', dockerContainer], {
              env: dockerEnv,
              stdio: 'ignore',
              timeout: 5000,
            });
          } catch {
            // Docker can already have removed the container on normal exit.
          }
        }
        if (windowsSpecPath && windowsHelper) {
          // A cancelled or timed-out helper is terminated before it can revoke its own grants.
          try {
            execFileSync(windowsHelper, ['--cleanup-spec', windowsSpecPath], {
              stdio: 'ignore',
              timeout: 10_000,
              windowsHide: true,
            });
          } catch {
            // The helper already cleaned up on a normal exit, or cannot run any more.
          }
        }
        credential?.release();
        restoreWritableForCleanup(hostHomeDir);
        restoreWritableForCleanup(hostTmpDir);
        restoreWritableForCleanup(hostConfigDir);
        restoreWritableForCleanup(hostFilesDir);
        restoreWritableForCleanup(hostWorkspaceDir);
        removeSandboxRoot();
      },
    };
  } catch (error) {
    credential?.release();
    removeSandboxRoot();
    throw error;
  }
}
