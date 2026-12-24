import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { buildCleanAcpEnv } from './acp-provider.js';
import type { LiveProviderKind } from './provider-descriptors.js';

/*
 * Each vendor's own published install command, run unmodified when a person asks for it. Follows
 * T3 Code's design (packages/shared/src/vendorCliInstall.ts and
 * apps/server/src/provider/VendorCliInstallation.ts; MIT License, Copyright (c) 2026 T3 Tools
 * Inc.). Kator does not bundle, download or change a provider itself. None of these needs sudo.
 */
const INSTALL_COMMANDS: Record<
  LiveProviderKind,
  { readonly posix: string; readonly windows: string }
> = {
  codex: {
    posix: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    windows: 'irm https://chatgpt.com/codex/install.ps1 | iex',
  },
  claude: {
    posix: 'curl -fsSL https://claude.ai/install.sh | bash',
    windows: 'irm https://claude.ai/install.ps1 | iex',
  },
  opencode: {
    posix: 'curl -fsSL https://opencode.ai/v2/install | bash',
    // OpenCode publishes no PowerShell installer.
    windows: 'npm install -g @opencode/cli@latest',
  },
  antigravity: {
    posix: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    windows: 'irm https://antigravity.google/cli/install.ps1 | iex',
  },
};

/** What the installers read besides the CLI environment: the shell to set up, proxies, the CPU. */
const INSTALLER_ENV_KEYS = [
  'SHELL',
  'USER',
  'LOGNAME',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_ARCHITEW6432',
  'PROCESSOR_IDENTIFIER',
  'ProgramData',
  'ProgramFiles',
  'USERNAME',
  'OS',
] as const;

/** The command shown to the person, which is also the one that runs. */
export function providerInstallCommand(
  provider: LiveProviderKind,
  platform: NodeJS.Platform = process.platform,
): string {
  return INSTALL_COMMANDS[provider][platform === 'win32' ? 'windows' : 'posix'];
}

/**
 * Where those installers put a CLI. A program that is already running does not see the PATH they
 * set up, so Kator also looks here.
 */
export function providerInstallDirectories(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  if (platform !== 'win32') {
    const home = env['HOME']?.trim();
    return home
      ? [path.posix.join(home, '.local/bin'), path.posix.join(home, '.opencode/bin')]
      : [];
  }
  const profile = env['USERPROFILE']?.trim();
  const local =
    env['LOCALAPPDATA']?.trim() || (profile && path.win32.join(profile, 'AppData', 'Local'));
  const roaming =
    env['APPDATA']?.trim() || (profile && path.win32.join(profile, 'AppData', 'Roaming'));
  return [
    ...(profile ? [path.win32.join(profile, '.local', 'bin')] : []),
    ...(local
      ? [
          path.win32.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
          path.win32.join(local, 'agy', 'bin'),
        ]
      : []),
    ...(roaming ? [path.win32.join(roaming, 'npm')] : []),
  ];
}

/** Starts the vendor's installer. It has no terminal and no input, so it cannot stop to ask. */
export function startProviderInstaller(
  provider: LiveProviderKind,
  source: NodeJS.ProcessEnv,
): ChildProcess {
  const env = buildCleanAcpEnv(source);
  for (const key of INSTALLER_ENV_KEYS) {
    const value = source[key];
    if (value) env[key] = value;
  }
  env['CODEX_NON_INTERACTIVE'] = '1';
  const command = providerInstallCommand(provider);
  const [program, args] =
    process.platform === 'win32'
      ? [
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
        ]
      : ['/bin/sh', ['-c', command]];
  return spawn(program as string, args as string[], {
    cwd: source['HOME'] || os.homedir(),
    env,
    stdio: 'ignore',
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
}
