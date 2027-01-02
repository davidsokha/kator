import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { PAGE_CLOCK_SCRIPT } from './page-clock.js';

/** The page has an address so that it has an origin of its own. Nothing ever answers there. */
const PAGE_URL = 'http://clip.invalid/';
const LOAD_TIMEOUT_MS = 20_000;
const FRAME_TIMEOUT_MS = 20_000;
const MAX_MESSAGES = 8;

/** What a page marks with this is drawn as a clip of its own, apart from the background. */
const SUBJECT = '[data-layer="subject"]';
/** Shows one layer of a page. A part that the page itself hides stays hidden. */
const LAYER_STYLE = `
html[data-kator-layer="background"] :is(${SUBJECT},${SUBJECT} *){visibility:hidden!important}
html[data-kator-layer="subject"],html[data-kator-layer="subject"] body{background:transparent!important}
html[data-kator-layer="subject"]::before,html[data-kator-layer="subject"]::after,
html[data-kator-layer="subject"] body::before,html[data-kator-layer="subject"] body::after,
html[data-kator-layer="subject"] body *:not(${SUBJECT},${SUBJECT} *){visibility:hidden!important}
:where(${SUBJECT}){visibility:visible}`;
const MAX_REPLY_BYTES = 128 * 1024 * 1024;

/** Second fence behind the refused requests: the page may only use what it carries itself. */
const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' data: blob:",
  "style-src 'unsafe-inline' data: blob:",
  'img-src data: blob:',
  'font-src data: blob:',
  'media-src data: blob:',
  'worker-src blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

export type ClipPageProblem = 'sandbox' | 'start' | 'page' | 'timeout' | 'stopped';
export class ClipPageError extends Error {
  constructor(
    readonly problem: ClipPageProblem,
    message: string,
  ) {
    super(message);
  }
}

function launchArgs(profile: string): string[] {
  return [
    '--remote-debugging-pipe',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-breakpad',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--metrics-recording-only',
    '--mute-audio',
    '--hide-scrollbars',
    '--force-color-profile=srgb',
    // Shaders run on the processor: the same picture everywhere, and no graphics driver to attack.
    '--disable-gpu',
    '--enable-unsafe-swiftshader',
    '--js-flags=--max-old-space-size=1024',
    // No network: every name fails to resolve and the only way out is a proxy that is not there.
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--proxy-server=socks5://127.0.0.1:1',
    '--proxy-bypass-list=<-loopback>',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--block-new-web-contents',
    // The Linux build ends on any WebAssembly trap unless V8 checks bounds itself.
    ...(process.platform === 'linux' ? ['--disable-features=WebAssemblyTrapHandler'] : []),
    `--user-data-dir=${profile}`,
    'about:blank',
  ];
}

/** Only what a program needs to start. Kator's own environment can hold keys. */
function launchEnv(home: string): NodeJS.ProcessEnv {
  const kept = ['PATH', 'LANG', 'SystemRoot', 'windir', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE'];
  return {
    ...Object.fromEntries(
      kept.flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])),
    ),
    ...{ HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home },
    ...{ TMPDIR: home, TEMP: home, TMP: home },
  };
}

interface Reply {
  readonly id?: number;
  readonly method?: string;
  readonly sessionId?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message?: string };
}

/** Chrome's debugging protocol over two pipes, so no port is opened. */
class Connection {
  private nextId = 1;
  private readonly waiting = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >();
  private parts: Buffer[] = [];
  private partBytes = 0;
  private ended: Error | null = null;
  onEvent: (method: string, params: Record<string, unknown>) => void = () => undefined;

  constructor(
    private readonly input: Writable,
    output: Readable,
  ) {
    // The pipes break when the browser ends; its exit then says why.
    input.on('error', () => undefined);
    output.on('error', () => undefined);
    output.on('data', (chunk: Buffer) => {
      let rest = chunk;
      for (let cut = rest.indexOf(0); cut >= 0; cut = rest.indexOf(0)) {
        const message = Buffer.concat([...this.parts, rest.subarray(0, cut)]);
        this.parts = [];
        this.partBytes = 0;
        rest = rest.subarray(cut + 1);
        this.receive(JSON.parse(message.toString('utf8')) as Reply);
      }
      this.parts.push(rest);
      this.partBytes += rest.length;
      if (this.partBytes > MAX_REPLY_BYTES) {
        this.end(new ClipPageError('page', 'The page sent too much data'));
      }
    });
  }

  private receive(reply: Reply): void {
    if (reply.id === undefined) {
      if (reply.method) this.onEvent(reply.method, reply.params ?? {});
      return;
    }
    const call = this.waiting.get(reply.id);
    this.waiting.delete(reply.id);
    if (reply.error) call?.reject(new ClipPageError('page', reply.error.message ?? 'Refused'));
    else call?.resolve(reply.result ?? {});
  }

  end(error: Error): void {
    this.ended ??= error;
    for (const call of this.waiting.values()) call.reject(this.ended);
    this.waiting.clear();
  }

  async call(
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
    timeoutMs = LOAD_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    if (this.ended) throw this.ended;
    const id = this.nextId++;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise((resolve, reject) => {
        this.waiting.set(id, { resolve, reject });
        timer = setTimeout(
          () => reject(new ClipPageError('timeout', 'The page took too long')),
          timeoutMs,
        );
        this.input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
      });
    } finally {
      clearTimeout(timer);
      this.waiting.delete(id);
    }
  }
}

export interface ClipPage {
  /** The page as it is at `ms`, as PNG. Times must not go back. */
  frame(ms: number): Promise<Buffer>;
  /**
   * From now on shows one layer: everything without the subject, or the subject alone on nothing.
   * Returns the last frame that way, or null for a page that marks no subject.
   */
  show(layer: 'background' | 'subject'): Promise<Buffer | null>;
  /** Whether the page marks a subject, as it is at the last frame. */
  hasSubject(): Promise<boolean>;
  /** Evaluates a JSON-returning expression in the page and returns its value. */
  evaluate<T = unknown>(expression: string): Promise<T>;
  /** Errors the page reported, for whoever wrote it. */
  messages(): readonly string[];
}

/**
 * Opens a page nobody has checked in a browser of its own, runs `use` and removes every trace. The
 * browser always runs in its own sandbox; where that cannot start, this fails.
 */
export async function withClipPage<T>(
  input: {
    readonly executable: string;
    readonly html: string;
    /** Run in the page before its own scripts, to give it Kator's fonts and scene kit. */
    readonly scripts?: readonly string[] | undefined;
    readonly width: number;
    readonly height: number;
    /** Below 1 to draw a large page with fewer pixels. */
    readonly scale: number;
    readonly signal?: AbortSignal | undefined;
  },
  use: (page: ClipPage) => Promise<T>,
): Promise<T> {
  input.signal?.throwIfAborted();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-clip-'));
  let child: ChildProcess | undefined;
  const stop = () => child?.kill('SIGKILL');
  try {
    child = spawn(input.executable, launchArgs(profile), {
      cwd: profile,
      env: launchEnv(profile),
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const connection = new Connection(child.stdio[3] as Writable, child.stdio[4] as Readable);
    let output = '';
    child.stderr!.on('data', (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-16_384);
    });
    let ready = false;
    const gone = new Promise<void>((resolve) => {
      const end = () => {
        const sandbox = /No usable sandbox|without --no-sandbox|[Ss]andbox.*(failed|denied)/.test(
          output,
        );
        connection.end(
          input.signal?.aborted
            ? new ClipPageError('stopped', 'Stopped')
            : ready
              ? new ClipPageError('page', 'The browser stopped while drawing the page')
              : sandbox
                ? new ClipPageError('sandbox', 'This computer blocks the browser sandbox')
                : new ClipPageError('start', 'The browser did not start'),
        );
        resolve();
      };
      child!.once('error', end);
      child!.once('close', end);
    });
    input.signal?.addEventListener('abort', stop, { once: true });

    const messages: string[] = [];
    const note = (text: unknown) => {
      if (typeof text !== 'string' || messages.length >= MAX_MESSAGES) return;
      const line = text.replace(/\s+/g, ' ').trim().slice(0, 300);
      if (line && !messages.includes(line)) messages.push(line);
    };
    let sessionId = '';
    let served = false;
    let loaded: () => void = () => undefined;
    const onLoad = new Promise<void>((resolve) => (loaded = resolve));
    connection.onEvent = (method, params) => {
      if (method === 'Fetch.requestPaused') {
        const { requestId } = params;
        const url = (params['request'] as { url?: string } | undefined)?.url;
        const answer =
          url === PAGE_URL && !served
            ? connection.call(
                'Fetch.fulfillRequest',
                {
                  requestId,
                  responseCode: 200,
                  responseHeaders: [
                    { name: 'Content-Type', value: 'text/html; charset=utf-8' },
                    { name: 'Content-Security-Policy', value: PAGE_POLICY },
                  ],
                  body: Buffer.from(input.html, 'utf8').toString('base64'),
                },
                sessionId,
              )
            : connection.call(
                'Fetch.failRequest',
                { requestId, errorReason: 'BlockedByClient' },
                sessionId,
              );
        served = true;
        if (url !== PAGE_URL) note('A request was blocked: the page has no internet or files');
        answer.catch(() => undefined);
      } else if (method === 'Page.loadEventFired') loaded();
      else if (method === 'Runtime.exceptionThrown') {
        const details = params['exceptionDetails'] as
          { text?: string; exception?: { description?: string } } | undefined;
        note(details?.exception?.description ?? details?.text);
      } else if (method === 'Runtime.consoleAPICalled' && params['type'] === 'error') {
        const args = params['args'] as readonly { value?: unknown; description?: string }[];
        note(args.map((arg) => arg.description ?? String(arg.value)).join(' '));
      } else if (method === 'Log.entryAdded') {
        const entry = params['entry'] as { level?: string; text?: string } | undefined;
        if (entry?.level === 'error') note(entry.text);
      }
    };

    const { targetId } = await connection.call('Target.createTarget', { url: 'about:blank' });
    ready = true;
    const attached = await connection.call('Target.attachToTarget', { targetId, flatten: true });
    sessionId = String(attached['sessionId']);
    const send = (method: string, params: Record<string, unknown> = {}, timeoutMs?: number) =>
      connection.call(method, params, sessionId, timeoutMs);
    await Promise.all([
      send('Page.enable'),
      send('Runtime.enable'),
      send('Log.enable'),
      send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }),
      connection.call('Browser.setDownloadBehavior', { behavior: 'deny' }),
      send('Emulation.setDeviceMetricsOverride', {
        width: input.width,
        height: input.height,
        deviceScaleFactor: input.scale,
        mobile: false,
      }),
      send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' }),
      send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_CLOCK_SCRIPT }),
      ...(input.scripts ?? []).map((source) =>
        send('Page.addScriptToEvaluateOnNewDocument', { source }),
      ),
    ]);

    let timer: NodeJS.Timeout | undefined;
    try {
      const tooLong = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new ClipPageError('timeout', 'The page took too long to load')),
          LOAD_TIMEOUT_MS,
        );
      });
      const navigated = send('Page.navigate', { url: PAGE_URL }).then((result) => {
        if (result['errorText']) throw new ClipPageError('page', 'The page did not load');
      });
      await Promise.race([Promise.all([navigated, onLoad]), tooLong, gone]);
    } finally {
      clearTimeout(timer);
    }
    const evaluate = async <T = unknown>(expression: string): Promise<T> => {
      const reply = await send(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true },
        FRAME_TIMEOUT_MS,
      );
      const thrown = reply['exceptionDetails'] as
        { text?: string; exception?: { description?: string } } | undefined;
      if (thrown) {
        const text = thrown.exception?.description ?? thrown.text ?? 'unknown error';
        throw new ClipPageError('page', `The page failed: ${text.slice(0, 400)}`);
      }
      return (reply['result'] as { value?: unknown } | undefined)?.value as T;
    };
    const shoot = async () => {
      const shot = await send(
        'Page.captureScreenshot',
        { format: 'png', optimizeForSpeed: true },
        FRAME_TIMEOUT_MS,
      );
      return Buffer.from(String(shot['data']), 'base64');
    };
    const hasSubject = async () =>
      (await evaluate(`document.querySelector(${JSON.stringify(SUBJECT)}) !== null`)) === true;
    await evaluate('document.fonts.ready.then(() => undefined)');

    return await use({
      frame: async (ms) => {
        await evaluate(`window.__katorFrame(${String(ms)})`);
        return shoot();
      },
      hasSubject,
      show: async (layer) => {
        if (!(await hasSubject())) return null;
        await evaluate(`(() => {
          const style = document.createElement('style');
          style.textContent = ${JSON.stringify(LAYER_STYLE)};
          document.head.append(style);
          document.documentElement.dataset.katorLayer = ${JSON.stringify(layer)};
        })()`);
        if (layer === 'subject') {
          await send('Emulation.setDefaultBackgroundColorOverride', {
            color: { r: 0, g: 0, b: 0, a: 0 },
          });
        }
        return shoot();
      },
      evaluate: <T = unknown>(expression: string) => evaluate<T>(expression),
      messages: () => messages,
    });
  } catch (error) {
    if (input.signal?.aborted) throw new ClipPageError('stopped', 'Stopped');
    throw error;
  } finally {
    input.signal?.removeEventListener('abort', stop);
    if (child && child.exitCode === null && child.signalCode === null && child.pid) {
      const closed = new Promise((resolve) => child!.once('close', resolve));
      stop();
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 3000).unref())]);
    }
    await fs.promises
      .rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      .catch(() => undefined);
  }
}
