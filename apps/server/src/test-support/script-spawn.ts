import type * as ChildProcess from 'node:child_process';
import fs from 'node:fs';

/** True for a file that starts with the Node shebang line the test stubs use. */
function isNodeScript(command: unknown): command is string {
  if (typeof command !== 'string' || !fs.existsSync(command)) return false;
  const marker = '#!/usr/bin/env node';
  const fd = fs.openSync(command, 'r');
  try {
    const head = Buffer.alloc(marker.length);
    fs.readSync(fd, head, 0, head.length, 0);
    return head.toString('latin1') === marker;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Windows cannot start a `#!` script directly. This wraps `node:child_process` so a stub script
 * runs through Node there, as the same direct child process it is on Linux and macOS. Use with
 * `vi.mock('node:child_process', async (original) => withScriptSpawn(await original()))`.
 */
export function withScriptSpawn(original: typeof ChildProcess): typeof ChildProcess {
  if (process.platform !== 'win32') return original;
  const wrap = (fn: (...args: never[]) => unknown) =>
    ((command: unknown, args: unknown, ...rest: unknown[]) =>
      isNodeScript(command)
        ? fn(...([process.execPath, [command, ...(args as string[])], ...rest] as never[]))
        : fn(...([command, args, ...rest] as never[]))) as unknown;
  return {
    ...original,
    spawn: wrap(original.spawn) as typeof original.spawn,
    execFile: wrap(original.execFile) as typeof original.execFile,
    execFileSync: wrap(original.execFileSync) as typeof original.execFileSync,
  };
}
