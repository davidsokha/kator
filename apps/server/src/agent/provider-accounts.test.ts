import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findSignInUrl,
  parseClaudeAuthStatus,
  parseCodexAccount,
  parseOpenCodeConnections,
  ProviderAccountManager,
} from './provider-accounts.js';

describe('provider account reports', () => {
  it('reads who each CLI is signed in as', () => {
    expect(
      parseClaudeAuthStatus('{"loggedIn":true,"email":"a@example.com","subscriptionType":"pro"}'),
    ).toEqual({ status: 'signed_in', email: 'a@example.com', plan: 'Pro', services: [] });
    expect(parseClaudeAuthStatus('{"loggedIn":false}').status).toBe('signed_out');
    expect(parseClaudeAuthStatus('unknown command').status).toBe('unknown');

    expect(
      parseCodexAccount({ account: { type: 'chatgpt', email: 'b@example.com', planType: 'plus' } }),
    ).toEqual({ status: 'signed_in', email: 'b@example.com', plan: 'Plus', services: [] });
    expect(parseCodexAccount({ account: { type: 'apiKey' } }).plan).toBe('API key');
    expect(parseCodexAccount({ account: null }).status).toBe('signed_out');
    expect(parseCodexAccount(null).status).toBe('unknown');

    expect(
      parseOpenCodeConnections(
        '[{"name":"OpenCode Go","connections":[{"id":"x"}]},{"name":"Other","connections":[]}]',
      ),
    ).toMatchObject({ status: 'signed_in', services: ['OpenCode Go'] });
    expect(parseOpenCodeConnections('[]').status).toBe('signed_out');
    expect(parseOpenCodeConnections('error').status).toBe('unknown');
  });

  it("accepts only the provider's own HTTPS sign-in page", () => {
    const page = 'https://claude.ai/oauth/authorize?x=1';
    expect(findSignInUrl('claude', `visit:\n\u001b[4m${page}\u001b[0m\n`)).toBe(page);
    expect(findSignInUrl('claude', 'https://claude.ai.evil.example/oauth')).toBeNull();
    expect(findSignInUrl('claude', 'https://user:pw@claude.ai/oauth')).toBeNull();
    expect(findSignInUrl('codex', 'http://auth.openai.com/oauth')).toBeNull();
    expect(findSignInUrl('codex', 'https://auth.openai.com/oauth')).not.toBeNull();
    const google = 'https://accounts.google.com/o/oauth2/auth?redirect_uri=';
    expect(findSignInUrl('antigravity', `${google}https%3A%2F%2Fevil.example`)).toBeNull();
    expect(
      findSignInUrl('antigravity', `${google}https%3A%2F%2Fantigravity.google%2Foauth-callback`),
    ).not.toBeNull();
  });
});

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'account');
const args = process.argv.slice(2).join(' ');
if (process.env.ANTHROPIC_API_KEY) process.exit(9);
if (args === '--version') console.log('2.1.0 (Claude Code)');
else if (args === 'auth status --json') {
  const email = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  console.log(JSON.stringify({ loggedIn: Boolean(email), email }));
  process.exit(email ? 0 : 1);
} else if (args === 'auth logout') fs.rmSync(file, { force: true });
else if (args === 'auth login --claudeai') {
  if (fs.existsSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'finish-alone')))
    setTimeout(() => { fs.writeFileSync(file, 'new@example.com'); process.exit(0); }, 300);
  console.log('Visit:\\nhttps://claude.ai/oauth/authorize?state=1');
  process.stdin.once('data', (code) => {
    if (String(code) !== 'good-code\\n') process.exit(1);
    fs.writeFileSync(file, 'new@example.com');
    process.exit(0);
  });
}
`;

const FAKE_CODEX = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(process.env.CODEX_HOME, 'account');
if (process.argv[2] === '--version') { console.log('codex-cli 0.180.0'); process.exit(0); }
const send = (message) => console.log(JSON.stringify(message));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: {} });
  if (method === 'account/read')
    send({ id, result: { account: fs.existsSync(file) ? { type: 'chatgpt', email: 'c@example.com', planType: 'plus' } : null } });
  if (method === 'account/logout') { fs.rmSync(file, { force: true }); send({ id, result: {} }); }
  if (method === 'account/login/start') {
    send({ id, result: { type: 'chatgpt', loginId: '1', authUrl: 'https://auth.openai.com/oauth/authorize' } });
    setTimeout(() => {
      fs.writeFileSync(file, 'x');
      send({ method: 'account/login/completed', params: { loginId: '1', success: true } });
    }, 100);
  }
});
`;

// The fake CLIs are scripts with a shebang, which Windows cannot start directly.
describe.skipIf(process.platform === 'win32')('ProviderAccountManager', () => {
  let root: string;
  let manager: ProviderAccountManager;
  // Detection as the launcher does it: a CLI is usable once its sign-in file exists.
  let available: string[] = [];
  const onChanged = vi.fn(async () => {
    available = fs.existsSync(path.join(root, 'account')) ? ['claude', 'codex'] : [];
  });
  const openUrl = vi.fn();
  /** What the replaced vendor installer does; null when this computer cannot run providers. */
  let installScript: string | null = null;

  beforeEach(() => {
    onChanged.mockClear();
    available = [];
    openUrl.mockClear();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-accounts-'));
    const executables = { claude: path.join(root, 'claude'), codex: path.join(root, 'codex') };
    const agy = path.join(root, 'agy');
    installScript = null;
    fs.writeFileSync(executables.claude, FAKE_CLAUDE, { mode: 0o755 });
    fs.writeFileSync(executables.codex, FAKE_CODEX, { mode: 0o755 });
    manager = new ProviderAccountManager({
      executables: () => (fs.existsSync(agy) ? { ...executables, antigravity: agy } : executables),
      hasModels: () => false,
      canInstall: () => installScript !== null,
      startInstaller: () =>
        spawn('/bin/sh', ['-c', installScript ?? 'exit 1'], { detached: true, stdio: 'ignore' }),
      isAvailable: (kind) => available.includes(kind),
      onChanged,
      openUrl,
      env: {
        PATH: process.env['PATH'],
        HOME: root,
        CLAUDE_CONFIG_DIR: root,
        CODEX_HOME: root,
        ANTHROPIC_API_KEY: 'must-not-reach-the-cli',
      },
    });
  });
  afterEach(() => {
    manager.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const account = async (provider: string) =>
    (await manager.list()).accounts.find((entry) => entry.provider === provider);
  const phase = (provider: string, expected: string | undefined) =>
    vi.waitFor(async () => expect((await account(provider))?.signIn?.phase).toBe(expected), {
      timeout: 5_000,
    });

  it('signs in to Claude Code with a pasted code, then signs out', async () => {
    expect(await account('claude')).toMatchObject({ version: '2.1.0', status: 'signed_out' });
    manager.startSignIn('claude');
    await phase('claude', 'waiting');
    expect((await account('claude'))?.signIn).toEqual({
      phase: 'waiting',
      url: 'https://claude.ai/oauth/authorize?state=1',
      needsCode: true,
      error: null,
    });
    manager.openPage('claude');
    expect(openUrl).toHaveBeenCalledWith('https://claude.ai/oauth/authorize?state=1');
    expect(() => manager.submitCode('claude', 'two words')).toThrow('not valid');
    manager.submitCode('claude', ' good-code ');
    await phase('claude', undefined);
    expect(await account('claude')).toMatchObject({
      status: 'signed_in',
      email: 'new@example.com',
      canSignOut: true,
    });
    expect(onChanged).toHaveBeenCalledOnce();

    await manager.signOut('claude');
    expect((await account('claude'))?.status).toBe('signed_out');
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it('reports a refused code and lets the person try again or cancel', async () => {
    manager.startSignIn('claude');
    await phase('claude', 'waiting');
    manager.submitCode('claude', 'bad-code');
    await phase('claude', 'failed');
    expect((await account('claude'))?.signIn?.error).toBe('rejected');
    expect(onChanged).not.toHaveBeenCalled();
    manager.startSignIn('claude');
    await phase('claude', 'waiting');
    manager.cancelSignIn('claude');
    expect((await account('claude'))?.signIn).toBeNull();
    expect(() => manager.submitCode('claude', 'good-code')).toThrow('No sign-in is waiting');
  });

  it('signs in to Codex without a code, then signs out', async () => {
    expect(await account('codex')).toMatchObject({ version: '0.180.0', status: 'signed_out' });
    manager.startSignIn('codex');
    await vi.waitFor(async () => expect((await account('codex'))?.status).toBe('signed_in'), {
      timeout: 5_000,
    });
    expect(await account('codex')).toMatchObject({ email: 'c@example.com', plan: 'Plus' });
    await manager.signOut('codex');
    expect((await account('codex'))?.status).toBe('signed_out');
  });

  it('accepts a sign-in the CLI finishes without a pasted code', async () => {
    fs.writeFileSync(path.join(root, 'finish-alone'), '');
    manager.startSignIn('claude');
    await phase('claude', 'waiting');
    await phase('claude', undefined);
    expect((await account('claude'))?.status).toBe('signed_in');
  });

  it('picks up a sign-in made outside Kator, once', async () => {
    await manager.list(true);
    expect(onChanged).not.toHaveBeenCalled();
    fs.writeFileSync(path.join(root, 'account'), 'outside@example.com');
    await manager.list(true);
    expect(onChanged).toHaveBeenCalledOnce();
    expect(available).toContain('claude');
    fs.rmSync(path.join(root, 'account'));
    await manager.list(true);
    expect(onChanged).toHaveBeenCalledTimes(2);
    expect(available).toEqual([]);
  });

  it('detects providers again on request, even when no account changed', async () => {
    await manager.list(true);
    expect(onChanged).not.toHaveBeenCalled();
    const { accounts } = await manager.checkAgain();
    expect(onChanged).toHaveBeenCalledOnce();
    expect(accounts.map((entry) => entry.provider)).toEqual(['codex', 'claude']);
  });

  it('knows what is installed before any CLI has answered', async () => {
    installScript = 'exit 0';
    const shown = () =>
      manager.preview().accounts.map((entry) => `${entry.provider} ${entry.status}`);
    expect(shown()).toEqual([
      'codex checking',
      'claude checking',
      'opencode not_installed',
      'antigravity not_installed',
    ]);
    await manager.list();
    expect(shown().slice(0, 2)).toEqual(['codex signed_out', 'claude signed_out']);
  });

  it('does not keep re-detecting a sign-in Kator cannot use', async () => {
    fs.writeFileSync(path.join(root, 'account'), 'outside@example.com');
    onChanged.mockImplementationOnce(async () => {});
    await manager.list(true);
    await manager.list(true);
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('shows the signed-out account even when detection fails afterwards', async () => {
    fs.writeFileSync(path.join(root, 'account'), 'a@example.com');
    expect((await account('claude'))?.status).toBe('signed_in');
    onChanged.mockRejectedValueOnce(new Error('detection failed'));
    await expect(manager.signOut('claude')).rejects.toThrow('detection failed');
    expect((await account('claude'))?.status).toBe('signed_out');
  });

  it('installs a missing provider, and reports one that did not install', async () => {
    expect(await account('antigravity')).toBeUndefined();
    expect(() => manager.install('antigravity')).toThrow('cannot be installed');

    installScript = 'exit 0';
    await manager.list(true);
    expect(await account('antigravity')).toMatchObject({
      status: 'not_installed',
      install: { phase: 'idle', command: expect.stringContaining('https://antigravity.google/') },
    });
    expect(() => manager.install('claude')).toThrow('already is');
    const install = (expected: string | undefined) =>
      vi.waitFor(
        async () => expect((await account('antigravity'))?.install?.phase).toBe(expected),
        { timeout: 5_000 },
      );
    // The script succeeded, but left no program behind.
    manager.install('antigravity');
    await install('failed');
    expect(onChanged).not.toHaveBeenCalled();

    const agy = path.join(root, 'agy');
    installScript = `printf '#!/bin/sh\\necho 1.2.3\\n' > '${agy}'; chmod +x '${agy}'`;
    manager.install('antigravity');
    await install(undefined);
    expect(await account('antigravity')).toMatchObject({ version: '1.2.3', status: 'unknown' });
    expect(onChanged).toHaveBeenCalled();
  });

  it('stops an installer that is cancelled', async () => {
    const marker = path.join(root, 'late');
    installScript = `sleep 1; touch '${marker}'`;
    await manager.list(true);
    manager.install('antigravity');
    expect((await account('antigravity'))?.install?.phase).toBe('running');
    manager.cancelInstall('antigravity');
    expect((await account('antigravity'))?.install?.phase).toBe('idle');
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('refuses a provider that is not installed', () => {
    expect(() => manager.startSignIn('antigravity')).toThrow('not installed');
  });
});
