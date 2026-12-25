import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPackagedRuntime, resolveRuntimeRoot } from './runtime-tools.js';

/** Names the project the desktop app should open when `kator mcp <folder>` starts it. */
export const OPEN_PROJECT_ENV = 'KATOR_OPEN_PROJECT';

const quoted = (value: string) => (/\s/.test(value) ? `"${value}"` : value);

/** The full command for an agent's MCP settings. It works whether or not `kator` is on `PATH`. */
export function mcpCommandLine(): string {
  if (isPackagedRuntime()) {
    const launcher = path.join(resolveRuntimeRoot(), 'bin', 'kator.cmd');
    if (fs.existsSync(launcher)) return `${quoted(launcher)} mcp`;
  }
  const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), 'kator.js');
  return `${quoted(process.execPath)} ${quoted(entry)} mcp`;
}

/**
 * Starts the installed app, or brings it to the front when it is already running. Returns false
 * where there is no app to start: a copy run from source has no window of its own.
 */
export function startInstalledKator(projectDir: string | undefined): boolean {
  if (process.platform !== 'win32' || process.env['KATOR_INSTALLED_COMMAND'] !== '1') return false;
  const app = path.join(resolveRuntimeRoot(), '..', 'kator-desktop.exe');
  if (!fs.existsSync(app)) return false;
  const env: NodeJS.ProcessEnv = { ...process.env, KATOR_APP: app };
  delete env['KATOR_INSTALLED_COMMAND'];
  if (projectDir) env[OPEN_PROJECT_ENV] = projectDir;
  // `start` leaves the app without a parent, so an agent that ends its MCP servers with all their
  // child processes does not close the user's editor.
  spawn('cmd.exe', ['/d', '/s', '/c', '"start "" "%KATOR_APP%""'], {
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
  })
    .on('error', () => {})
    .unref();
  return true;
}
