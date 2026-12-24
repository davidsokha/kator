import {
  execFile,
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ProviderAccount,
  ProviderAccountsResponse,
  ProviderInstall,
  ProviderSignInErrorCode,
  ProviderSignInFlow,
} from '@kator/contracts';
import { ServerOperationError } from '../project/project-manager.js';
import { buildCleanAcpEnv } from './acp-provider.js';
import { terminateProcessGroup } from './provider-adapter.js';
import type { LiveProviderKind } from './provider-descriptors.js';
import { providerInstallCommand, startProviderInstaller } from './provider-install.js';

/*
 * Provider sign-in follows T3 Code's design (apps/server/src/provider/ClaudeAuth.ts,
 * CodexCliAuth.ts and AntigravityAuth.ts; MIT License, Copyright (c) 2026 T3 Tools Inc.): run the
 * provider's own unmodified CLI, show the sign-in page it reports, and ask the CLI afterwards
 * whether it is signed in. Kator never reads, stores or logs a credential. The one-time code a
 * person pastes goes only to the CLI's standard input.
 */

const COMMAND_TIMEOUT_MS = 15_000;
const START_TIMEOUT_MS = 90_000;
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const INSTALL_TIMEOUT_MS = 15 * 60_000;
const MAX_OUTPUT_CHARS = 256 * 1024;
const MAX_CODE_LENGTH = 4_096;
const ORDER: readonly LiveProviderKind[] = ['codex', 'claude', 'opencode', 'antigravity'];
const ANTIGRAVITY_CODE_PAGE = 'https://antigravity.google/oauth-callback';
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-9;?]*[ -/]*[@-~])/gu;

type Identity = Pick<ProviderAccount, 'status' | 'email' | 'plan' | 'services'>;
const UNKNOWN: Identity = { status: 'unknown', email: null, plan: null, services: [] };
const SIGNED_OUT: Identity = { ...UNKNOWN, status: 'signed_out' };

const SIGN_IN_HOSTS: Partial<Record<LiveProviderKind, RegExp>> = {
  claude: /(?:^|\.)(?:claude\.ai|claude\.com|anthropic\.com)$/u,
  codex: /(?:^|\.)(?:openai\.com|chatgpt\.com)$/u,
  antigravity: /^accounts\.google\.com$/u,
};

/** The first link in CLI output that is the provider's own HTTPS sign-in page. */
export function findSignInUrl(provider: LiveProviderKind, output: string): string | null {
  const hosts = SIGN_IN_HOSTS[provider];
  if (!hosts) return null;
  for (const [token] of output.replace(ANSI_ESCAPE, '').matchAll(/https:\/\/\S+/gu)) {
    const url = URL.canParse(token) ? new URL(token) : null;
    if (!url || url.username || url.password || token.length > 16_384) continue;
    if (!hosts.test(url.hostname)) continue;
    if (
      provider === 'antigravity' &&
      url.searchParams.get('redirect_uri') !== ANTIGRAVITY_CODE_PAGE
    ) {
      continue;
    }
    return token;
  }
  return null;
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null;

/** "self_serve_business" → "Self Serve Business"; plan names come from the CLI as identifiers. */
const planName = (value: unknown): string | null =>
  text(value)
    ?.replace(/[_-]+/g, ' ')
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase()) ?? null;

export function parseClaudeAuthStatus(output: string): Identity {
  try {
    const status = JSON.parse(output) as Record<string, unknown>;
    if (status['loggedIn'] === false) return SIGNED_OUT;
    if (status['loggedIn'] !== true) return UNKNOWN;
    return {
      status: 'signed_in',
      email: text(status['email']),
      plan: planName(status['subscriptionType']),
      services: [],
    };
  } catch {
    return UNKNOWN;
  }
}

export function parseCodexAccount(result: unknown): Identity {
  if (!result || typeof result !== 'object' || !('account' in result)) return UNKNOWN;
  const account = result.account as Record<string, unknown> | null;
  if (!account) return SIGNED_OUT;
  return {
    status: 'signed_in',
    email: text(account['email']),
    plan: account['type'] === 'apiKey' ? 'API key' : planName(account['planType']),
    services: [],
  };
}

export function parseOpenCodeConnections(output: string): Identity {
  try {
    const list: unknown = JSON.parse(output);
    if (!Array.isArray(list)) return UNKNOWN;
    const services = list.flatMap((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return [];
      const { name, connections } = entry as Record<string, unknown>;
      const label = text(name);
      return label && Array.isArray(connections) && connections.length > 0 ? [label] : [];
    });
    return services.length > 0 ? { ...UNKNOWN, status: 'signed_in', services } : SIGNED_OUT;
  } catch {
    return UNKNOWN;
  }
}

interface CodexServer {
  request(method: string, params?: unknown): Promise<unknown>;
  readonly child: ChildProcessWithoutNullStreams;
}

interface ActiveFlow {
  state: ProviderSignInFlow;
  child: ChildProcessWithoutNullStreams | null;
  timer: NodeJS.Timeout | null;
  readonly directory: string;
  ended: boolean;
}

interface ActiveInstall {
  phase: 'running' | 'failed';
  child: ChildProcess | null;
  timer: NodeJS.Timeout | null;
}

type ProbedAccount = Omit<ProviderAccount, 'signIn' | 'install'>;

export interface ProviderAccountManagerOptions {
  /** Installed CLIs Kator may run; resolved by the launcher, never from a request. */
  readonly executables: () => Partial<Record<LiveProviderKind, string>>;
  /** True when the provider listed models, which Antigravity does only when signed in. */
  readonly hasModels: (provider: LiveProviderKind) => boolean;
  /** True when agent turns can currently use the provider. */
  readonly isAvailable: (provider: LiveProviderKind) => boolean;
  /** Re-detects providers after an account changed. */
  readonly onChanged: () => Promise<void>;
  readonly env?: NodeJS.ProcessEnv;
  readonly openUrl?: (url: string) => void;
  /** Whether this computer could run a provider once it is installed. */
  readonly canInstall: () => boolean;
  /** Tests replace the vendor's installer. */
  readonly startInstaller?: typeof startProviderInstaller;
}

/** Installed provider CLIs, who they are signed in as, and sign-in through the CLI itself. */
export class ProviderAccountManager {
  private readonly flows = new Map<LiveProviderKind, ActiveFlow>();
  private readonly installs = new Map<LiveProviderKind, ActiveInstall>();
  private cached: Promise<readonly ProbedAccount[]> | null = null;
  /** The last finished answer, for a page that is just opening. */
  private latest: readonly ProbedAccount[] | null = null;
  /** The last difference from the usable providers that was acted on, so it is acted on once. */
  private handledDifference = '';

  constructor(private readonly options: ProviderAccountManagerOptions) {}

  async list(refresh = false): Promise<ProviderAccountsResponse> {
    if (refresh || !this.cached) this.cached = this.probeAndSync();
    return this.respond(await this.cached);
  }

  /**
   * What is installed, at once and without running a CLI, so a page has its final layout before
   * the slower account check answers.
   */
  preview(): ProviderAccountsResponse {
    return this.respond(this.latest ?? this.installedAccounts());
  }

  private respond(accounts: readonly ProbedAccount[]): ProviderAccountsResponse {
    return {
      accounts: accounts.map((account) => ({
        ...account,
        signIn: this.flows.get(account.provider as LiveProviderKind)?.state ?? null,
        install: this.installState(account),
      })),
    };
  }

  /** Detects providers and their models again, even when no account changed. */
  async checkAgain(): Promise<ProviderAccountsResponse> {
    await this.changed();
    return this.list();
  }

  private installState({ provider, status }: ProbedAccount): ProviderInstall | null {
    if (status !== 'not_installed') return null;
    const kind = provider as LiveProviderKind;
    return {
      command: providerInstallCommand(kind),
      phase: this.installs.get(kind)?.phase ?? 'idle',
    };
  }

  /** Runs the vendor's own installer for a provider that is missing. */
  install(provider: LiveProviderKind): void {
    if (!this.options.canInstall() || this.options.executables()[provider]) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'This provider cannot be installed here, or already is',
        409,
      );
    }
    if (this.installs.get(provider)?.phase === 'running') return;
    const install: ActiveInstall = { phase: 'running', child: null, timer: null };
    this.installs.set(provider, install);
    const finish = () => void this.finishInstall(provider, install);
    try {
      const start = this.options.startInstaller ?? startProviderInstaller;
      const child = start(provider, this.options.env ?? process.env);
      install.child = child;
      child.on('error', finish);
      child.on('exit', finish);
      install.timer = setTimeout(() => {
        install.phase = 'failed';
        stop(child);
      }, INSTALL_TIMEOUT_MS);
      install.timer.unref();
    } catch {
      install.phase = 'failed';
    }
  }

  cancelInstall(provider: LiveProviderKind): void {
    const install = this.installs.get(provider);
    if (!install) return;
    this.installs.delete(provider);
    if (install.timer) clearTimeout(install.timer);
    if (install.child) stop(install.child);
  }

  /** A CLI that starts decides, not the exit code: `curl | sh` succeeds when the download fails. */
  private async finishInstall(provider: LiveProviderKind, install: ActiveInstall): Promise<void> {
    if (install.timer) clearTimeout(install.timer);
    if (install.phase !== 'running' || this.installs.get(provider) !== install) return;
    let works = false;
    try {
      const executable = this.options.executables()[provider];
      works = executable !== undefined && (await this.command(executable, ['--version'])).ok;
      if (works) {
        await this.changed();
        await this.list();
      }
    } catch {
      // The CLI may still be usable; the list below reads it again.
      this.cached = null;
    }
    if (this.installs.get(provider) !== install) return;
    if (works) this.installs.delete(provider);
    else install.phase = 'failed';
  }

  startSignIn(provider: LiveProviderKind): void {
    const executable = this.executable(provider);
    if (provider === 'opencode') {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'OpenCode signs in from its own terminal',
        400,
      );
    }
    this.cancelSignIn(provider);
    const flow: ActiveFlow = {
      state: { phase: 'starting', url: null, needsCode: provider !== 'codex', error: null },
      child: null,
      timer: null,
      directory: fs.mkdtempSync(path.join(os.tmpdir(), 'kator-sign-in-')),
      ended: false,
    };
    this.flows.set(provider, flow);
    this.expireAfter(flow, START_TIMEOUT_MS, 'start_failed');
    if (provider === 'codex') void this.runCodexSignIn(flow, executable);
    else this.runCodeSignIn(flow, provider, executable);
  }

  submitCode(provider: LiveProviderKind, value: unknown): void {
    const flow = this.flows.get(provider);
    if (!flow?.child || flow.state.phase !== 'waiting' || !flow.state.needsCode) {
      throw new ServerOperationError('PROVIDER_UNAVAILABLE', 'No sign-in is waiting', 409);
    }
    const code = typeof value === 'string' ? value.trim() : '';
    if (!code || code.length > MAX_CODE_LENGTH || /\s/u.test(code)) {
      throw new ServerOperationError('PROVIDER_UNAVAILABLE', 'The sign-in code is not valid', 400);
    }
    flow.state = { ...flow.state, phase: 'verifying' };
    flow.child.stdin.write(`${code}\n`);
  }

  /** Opens the waiting sign-in page in the person's own browser, for the desktop window. */
  openPage(provider: LiveProviderKind): void {
    const url = this.flows.get(provider)?.state.url;
    if (!url) throw new ServerOperationError('PROVIDER_UNAVAILABLE', 'No sign-in is waiting', 409);
    (this.options.openUrl ?? openInBrowser)(url);
  }

  cancelSignIn(provider: LiveProviderKind): void {
    const flow = this.flows.get(provider);
    if (!flow) return;
    this.flows.delete(provider);
    this.end(flow);
  }

  async signOut(provider: LiveProviderKind): Promise<void> {
    const executable = this.executable(provider);
    this.cancelSignIn(provider);
    if (provider === 'claude') {
      const { ok } = await this.command(executable, ['auth', 'logout']);
      if (!ok) throw signOutFailed();
    } else if (provider === 'codex') {
      const done = await this.withCodex(executable, async (server) => {
        await server.request('account/logout');
        return true;
      });
      if (!done) throw signOutFailed();
    } else {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'This provider signs out from its own app',
        400,
      );
    }
    await this.changed();
  }

  /** Stops any CLI still waiting for a sign-in, and any installer. */
  dispose(): void {
    for (const provider of [...this.flows.keys()]) this.cancelSignIn(provider);
    for (const provider of [...this.installs.keys()]) this.cancelInstall(provider);
  }

  private executable(provider: LiveProviderKind): string {
    const executable = this.options.executables()[provider];
    if (!executable) {
      throw new ServerOperationError('PROVIDER_UNAVAILABLE', 'This provider is not installed', 404);
    }
    return executable;
  }

  private env(): Record<string, string> {
    const source = this.options.env ?? process.env;
    const env = buildCleanAcpEnv(source);
    // Where the CLI keeps its sign-in. API keys are left out: Kator does not use them either.
    for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
      const value = source[key]?.trim();
      if (value) env[key] = path.resolve(value);
    }
    return env;
  }

  private command(executable: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
    return new Promise((resolve) => {
      try {
        execFile(
          executable,
          args,
          {
            env: this.env(),
            cwd: os.homedir(),
            timeout: COMMAND_TIMEOUT_MS,
            maxBuffer: MAX_OUTPUT_CHARS,
            windowsHide: true,
          },
          // A signed-out CLI may exit with an error and still print its status.
          (error, stdout) => resolve({ ok: !error, stdout }),
        ).stdin?.end();
      } catch {
        // Windows throws for a file it cannot run.
        resolve({ ok: false, stdout: '' });
      }
    });
  }

  private spawn(
    executable: string,
    args: string[],
    cwd: string,
    extra: Record<string, string> = {},
  ): ChildProcessWithoutNullStreams {
    const child = spawn(executable, args, {
      cwd,
      env: { ...this.env(), ...extra },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stderr.resume();
    return child;
  }

  /** Picks up a CLI that was installed, signed in or signed out outside Kator. */
  private async probeAndSync(): Promise<readonly ProbedAccount[]> {
    const accounts = await this.probe();
    this.latest = accounts;
    const difference = accounts
      .filter(({ provider, status }) => {
        const kind = provider as LiveProviderKind;
        if (status === 'not_installed') return this.options.isAvailable(kind);
        // OpenCode and Antigravity are offered whenever they are installed.
        if (kind === 'opencode' || kind === 'antigravity') return !this.options.isAvailable(kind);
        return status !== 'unknown' && (status === 'signed_in') !== this.options.isAvailable(kind);
      })
      .map(({ provider, status }) => `${provider}:${status}`)
      .join();
    if (difference && difference !== this.handledDifference) {
      // The account list is still correct when detection fails.
      await this.options.onChanged().catch(() => {});
    }
    this.handledDifference = difference;
    return accounts;
  }

  private installedAccounts(): readonly ProbedAccount[] {
    const executables = this.options.executables();
    const canInstall = this.options.canInstall();
    return ORDER.flatMap((provider): ProbedAccount[] => {
      if (!executables[provider] && !canInstall) return [];
      return [
        {
          ...UNKNOWN,
          provider,
          version: null,
          status: executables[provider] ? 'checking' : 'not_installed',
          canSignIn: false,
          canSignOut: false,
        },
      ];
    });
  }

  private async probe(): Promise<readonly ProbedAccount[]> {
    const executables = this.options.executables();
    return Promise.all(
      this.installedAccounts().map((account) => {
        const provider = account.provider as LiveProviderKind;
        const executable = executables[provider];
        return executable ? this.probeOne(provider, executable) : account;
      }),
    );
  }

  private async probeOne(provider: LiveProviderKind, executable: string): Promise<ProbedAccount> {
    const [version, identity] = await Promise.all([
      this.command(executable, ['--version']).then(
        ({ stdout }) => /\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?/.exec(stdout)?.[0] ?? null,
      ),
      this.identity(provider, executable),
    ]);
    return {
      provider,
      version,
      ...identity,
      canSignIn: provider !== 'opencode',
      canSignOut:
        (provider === 'codex' || provider === 'claude') && identity.status !== 'signed_out',
    };
  }

  private async identity(provider: LiveProviderKind, executable: string): Promise<Identity> {
    if (provider === 'claude') {
      return parseClaudeAuthStatus(
        (await this.command(executable, ['auth', 'status', '--json'])).stdout,
      );
    }
    if (provider === 'codex') {
      return parseCodexAccount(
        await this.withCodex(executable, (server) =>
          server.request('account/read', { refreshToken: false }),
        ),
      );
    }
    if (provider === 'opencode') {
      // Standalone: a status check must not leave OpenCode's background service running.
      return parseOpenCodeConnections(
        (await this.command(executable, ['auth', 'list', '--format', 'json', '--standalone']))
          .stdout,
      );
    }
    return this.options.hasModels(provider) ? { ...UNKNOWN, status: 'signed_in' } : UNKNOWN;
  }

  /** Runs one short Codex App Server conversation; null when Codex fails or is too slow. */
  private async withCodex<T>(
    executable: string,
    work: (server: CodexServer) => Promise<T>,
  ): Promise<T | null> {
    let server: CodexServer | null = null;
    let timer: NodeJS.Timeout | undefined;
    try {
      server = this.openCodex(executable, os.homedir());
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), COMMAND_TIMEOUT_MS);
      });
      const opened = server;
      return await Promise.race([initializeCodex(opened).then(() => work(opened)), timeout]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      if (server) stop(server.child);
    }
  }

  private openCodex(
    executable: string,
    cwd: string,
    onNotification?: (method: string, params: Record<string, unknown>) => void,
  ): CodexServer {
    const child = this.spawn(executable, ['app-server'], cwd);
    const pending = new Map<
      number,
      { resolve: (value: unknown) => void; reject: (error: Error) => void }
    >();
    let nextId = 0;
    const failAll = () => {
      for (const { reject } of pending.values()) reject(new Error('Codex stopped'));
      pending.clear();
    };
    child.on('error', failAll);
    child.on('exit', failAll);
    onLine(child, (line) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (typeof message['method'] === 'string') {
        onNotification?.(message['method'], (message['params'] ?? {}) as Record<string, unknown>);
        return;
      }
      const waiting = pending.get(message['id'] as number);
      if (!waiting) return;
      pending.delete(message['id'] as number);
      if ('error' in message) waiting.reject(new Error('Codex refused the request'));
      else waiting.resolve(message['result']);
    });
    return {
      child,
      request: (method, params) =>
        new Promise((resolve, reject) => {
          if (child.exitCode !== null || !child.stdin.writable) {
            reject(new Error('Codex stopped'));
            return;
          }
          const id = ++nextId;
          pending.set(id, { resolve, reject });
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        }),
    };
  }

  /** Codex finishes by itself: its page returns to a port the CLI listens on. */
  private async runCodexSignIn(flow: ActiveFlow, executable: string): Promise<void> {
    try {
      const completed = new Promise<boolean>((resolve) => {
        const server = this.openCodex(executable, flow.directory, (method, params) => {
          if (method === 'account/login/completed') resolve(params['success'] === true);
        });
        flow.child = server.child;
        server.child.on('error', () => this.fail(flow, 'start_failed'));
        server.child.on('exit', () => this.fail(flow, 'start_failed'));
        void initializeCodex(server)
          .then(() => server.request('account/login/start', { type: 'chatgpt' }))
          .then((started) => {
            const authUrl = (started as Record<string, unknown> | null)?.['authUrl'];
            this.showPage(flow, findSignInUrl('codex', typeof authUrl === 'string' ? authUrl : ''));
          })
          .catch(() => this.fail(flow, 'start_failed'));
      });
      if (await completed) await this.finish(flow, 'codex');
      else this.fail(flow, 'rejected');
    } catch {
      this.fail(flow, 'start_failed');
    }
  }

  /** Claude Code and Antigravity print a page that shows a code, then read the code. */
  private runCodeSignIn(
    flow: ActiveFlow,
    provider: 'claude' | 'antigravity',
    executable: string,
  ): void {
    try {
      const child =
        provider === 'claude'
          ? // BROWSER=true makes the CLI print its link; Kator opens it when the person asks.
            this.spawn(executable, ['auth', 'login', '--claudeai'], flow.directory, {
              BROWSER: 'true',
            })
          : this.spawn(executable, ['acp', '--disable-telemetry', '--login'], flow.directory);
      flow.child = child;
      let output = '';
      child.stdout.on('data', (chunk: string) => {
        if (flow.state.phase !== 'starting') return;
        output = (output + chunk).slice(-MAX_OUTPUT_CHARS);
        // Only whole lines: a link can arrive in two chunks.
        const url = findSignInUrl(provider, output.slice(0, output.lastIndexOf('\n') + 1));
        if (url) this.showPage(flow, url);
      });
      child.on('error', () => this.fail(flow, 'start_failed'));
      child.on('exit', (code) => {
        // Success without a pasted code also counts; finish() asks the CLI either way.
        if (code === 0 && flow.state.phase !== 'starting') void this.finish(flow, provider);
        else this.fail(flow, flow.state.phase === 'starting' ? 'start_failed' : 'rejected');
      });
    } catch {
      this.fail(flow, 'start_failed');
    }
  }

  private showPage(flow: ActiveFlow, url: string | null): void {
    if (flow.ended) return;
    if (!url) {
      this.fail(flow, 'start_failed');
      return;
    }
    flow.state = { ...flow.state, phase: 'waiting', url };
    this.expireAfter(flow, SIGN_IN_TIMEOUT_MS, 'expired');
  }

  private async finish(flow: ActiveFlow, provider: LiveProviderKind): Promise<void> {
    if (flow.ended) return;
    flow.state = { ...flow.state, phase: 'verifying', url: null };
    this.end(flow);
    let signedIn = false;
    try {
      await this.changed();
      // The CLI's own answer decides, not its exit code. Antigravity has no status to ask for.
      const { accounts } = await this.list();
      signedIn =
        provider === 'antigravity' ||
        accounts.some((item) => item.provider === provider && item.status === 'signed_in');
    } catch {
      // Reported below as a failed sign-in; the person can try again.
    }
    if (this.flows.get(provider) !== flow) return;
    if (signedIn) this.flows.delete(provider);
    else flow.state = { ...flow.state, phase: 'failed', error: 'rejected' };
  }

  private fail(flow: ActiveFlow, error: ProviderSignInErrorCode): void {
    if (flow.ended) return;
    flow.state = { ...flow.state, phase: 'failed', url: null, error };
    this.end(flow);
  }

  private expireAfter(flow: ActiveFlow, ms: number, error: ProviderSignInErrorCode): void {
    if (flow.timer) clearTimeout(flow.timer);
    flow.timer = setTimeout(() => this.fail(flow, error), ms);
    flow.timer.unref();
  }

  private end(flow: ActiveFlow): void {
    if (flow.ended) return;
    flow.ended = true;
    if (flow.timer) clearTimeout(flow.timer);
    const removeDirectory = () =>
      fs.rm(flow.directory, { recursive: true, force: true, maxRetries: 3 }, () => {});
    if (flow.child) stop(flow.child, removeDirectory);
    else removeDirectory();
  }

  private async changed(): Promise<void> {
    try {
      await this.options.onChanged();
    } finally {
      this.cached = null;
    }
  }
}

const signOutFailed = () =>
  new ServerOperationError('PROVIDER_UNAVAILABLE', 'The provider could not sign out', 502);

const initializeCodex = async (server: CodexServer): Promise<void> => {
  await server.request('initialize', {
    clientInfo: { name: 'kator', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  });
  server.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`);
};

function onLine(child: ChildProcessWithoutNullStreams, handle: (line: string) => void): void {
  let buffer = '';
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = (lines.pop() ?? '').slice(-MAX_OUTPUT_CHARS);
    for (const line of lines) if (line.trim()) handle(line);
  });
}

function stop(child: ChildProcess, after: () => void = () => {}): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    after();
    return;
  }
  void terminateProcessGroup(child.pid)
    .catch(() => {})
    .then(after);
}

function openInBrowser(url: string): void {
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  // Arguments are passed as a list, so nothing in the link is read by a shell.
  const child = spawn(command as string, args as string[], { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}
