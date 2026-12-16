import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stageProviderCredential } from './provider-credential.js';

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) {
    fs.rmSync(roots.pop()!, { recursive: true, force: true });
  }
});

function fixture(kind: 'codex' | 'claude' = 'claude') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-credential-'));
  roots.push(root);
  const profileDir = path.join(root, 'profile');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(profileDir);
  fs.mkdirSync(configDir);
  const name = kind === 'codex' ? 'auth.json' : '.credentials.json';
  const host = path.join(profileDir, name);
  fs.writeFileSync(host, '{"token":"original"}');
  fs.writeFileSync(path.join(profileDir, 'history.jsonl'), 'other project history');
  return {
    profile: { kind, configDir: profileDir },
    profileDir,
    configDir,
    host,
    staged: path.join(configDir, name),
  };
}

describe('staged provider credential', () => {
  it.each(['codex', 'claude'] as const)('copies only the %s sign-in file', (kind) => {
    const f = fixture(kind);
    const credential = stageProviderCredential(f.profile, f.configDir);
    expect(fs.readdirSync(f.configDir)).toEqual([path.basename(f.host)]);
    expect(fs.readFileSync(f.staged, 'utf8')).toBe('{"token":"original"}');
    credential.release();
    expect(fs.readdirSync(f.configDir)).toEqual([]);
  });

  it('returns a token refreshed during the turn and leaves no temporary file', () => {
    const f = fixture();
    const credential = stageProviderCredential(f.profile, f.configDir);
    fs.writeFileSync(f.staged, '{"token":"refreshed"}');
    credential.release();
    expect(fs.readFileSync(f.host, 'utf8')).toBe('{"token":"refreshed"}');
    expect(fs.readdirSync(f.profileDir).sort()).toEqual(['.credentials.json', 'history.jsonl']);
  });

  it('keeps a sign-in made on the host during the turn', () => {
    const f = fixture();
    const credential = stageProviderCredential(f.profile, f.configDir);
    fs.writeFileSync(f.staged, '{"token":"refreshed"}');
    fs.writeFileSync(f.host, '{"token":"signed-in-again"}');
    credential.release();
    expect(fs.readFileSync(f.host, 'utf8')).toBe('{"token":"signed-in-again"}');
  });

  it.each([
    ['truncated JSON', '{"token":'],
    ['an empty file', ''],
    ['a non-object', '"token"'],
  ])('keeps the host sign-in when the copy becomes %s', (_label, content) => {
    const f = fixture();
    const credential = stageProviderCredential(f.profile, f.configDir);
    fs.writeFileSync(f.staged, content);
    credential.release();
    expect(fs.readFileSync(f.host, 'utf8')).toBe('{"token":"original"}');
  });

  it('does not take a credential from a hard link to another file', () => {
    const f = fixture();
    const credential = stageProviderCredential(f.profile, f.configDir);
    const other = path.join(path.dirname(f.configDir), 'other.json');
    fs.writeFileSync(other, '{"token":"planted"}');
    fs.rmSync(f.staged);
    fs.linkSync(other, f.staged);
    credential.release();
    expect(fs.readFileSync(f.host, 'utf8')).toBe('{"token":"original"}');
    expect(fs.readFileSync(other, 'utf8')).toBe('{"token":"planted"}');
  });

  it('replaces whatever an earlier turn left at the credential name', () => {
    const f = fixture();
    const other = path.join(path.dirname(f.configDir), 'other.json');
    fs.writeFileSync(other, 'untouched');
    fs.linkSync(other, f.staged);
    stageProviderCredential(f.profile, f.configDir).release();
    expect(fs.readFileSync(other, 'utf8')).toBe('untouched');
  });

  it('releases only once', () => {
    const f = fixture();
    const credential = stageProviderCredential(f.profile, f.configDir);
    credential.release();
    fs.writeFileSync(f.staged, '{"token":"late"}');
    credential.release();
    expect(fs.readFileSync(f.host, 'utf8')).toBe('{"token":"original"}');
  });

  it('fails closed when the profile has no sign-in file', () => {
    const f = fixture();
    fs.rmSync(f.host);
    expect(() => stageProviderCredential(f.profile, f.configDir)).toThrow(
      /sign-in file is missing/,
    );
    expect(fs.readdirSync(f.configDir)).toEqual([]);
  });
});
