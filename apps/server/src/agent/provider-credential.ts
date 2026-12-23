import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ServerOperationError } from '../project/project-manager.js';
import type { LocalProviderProfile } from './provider-adapter.js';

/** The one file each CLI needs from its own profile to stay signed in. */
const CREDENTIAL_FILES = { codex: 'auth.json', claude: '.credentials.json' } as const;
const MAX_CREDENTIAL_BYTES = 1024 * 1024;

export interface StagedProviderCredential {
  /**
   * Returns a token the CLI refreshed during the turn to the host profile, then removes the copy.
   * Idempotent and never throws.
   */
  release(): void;
}

/**
 * Copies only the sign-in file into a Kator-owned config directory. A Windows AppContainer is
 * granted that directory instead of the host profile, which also holds other projects' history.
 */
export function stageProviderCredential(
  profile: LocalProviderProfile,
  configDir: string,
): StagedProviderCredential {
  if (profile.kind !== 'codex' && profile.kind !== 'claude') {
    throw new ServerOperationError(
      'PROVIDER_UNAVAILABLE',
      `Credential staging is not supported for "${profile.kind}"`,
      400,
    );
  }
  const name = CREDENTIAL_FILES[profile.kind];
  const staged = path.join(configDir, name);
  let source: string;
  let original: Buffer;
  try {
    source = fs.realpathSync(path.join(profile.configDir, name));
    original = fs.readFileSync(source);
    // The config directory outlives a turn and was writable by the provider: never write through
    // whatever it may have left at this name.
    fs.rmSync(staged, { recursive: true, force: true });
    fs.writeFileSync(staged, original, { flag: 'wx', mode: 0o600 });
  } catch {
    throw new ServerOperationError(
      'PROVIDER_UNAVAILABLE',
      'Local provider sign-in file is missing or cannot be read',
      400,
    );
  }

  let released = false;
  return {
    release(): void {
      if (released) return;
      released = true;
      try {
        const stat = fs.lstatSync(staged);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_CREDENTIAL_BYTES) return;
        const updated = fs.readFileSync(staged);
        if (updated.equals(original)) return;
        const parsed: unknown = JSON.parse(updated.toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        // A sign-in or refresh made on the host during the turn wins.
        if (!fs.readFileSync(source).equals(original)) return;
        const replacement = `${source}.kator-${randomUUID()}`;
        try {
          fs.writeFileSync(replacement, updated, { flag: 'wx', mode: 0o600 });
          fs.renameSync(replacement, source);
        } finally {
          fs.rmSync(replacement, { force: true });
        }
      } catch {
        // An unreadable or malformed copy leaves the host sign-in as it was.
      } finally {
        try {
          fs.rmSync(staged, { recursive: true, force: true });
        } catch {
          // Best effort; the next turn replaces the copy.
        }
      }
    },
  };
}
