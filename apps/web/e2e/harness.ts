import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page } from '@playwright/test';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const LAUNCHER = path.join(REPO_ROOT, 'apps/server/dist/e2e-server.js');

/** Fonts the screenshots are pinned to; checked by global setup. */
export const REQUIRED_FONTS = ['DejaVu Sans', 'DejaVu Sans Mono'] as const;

export function runDir(): string {
  const dir = process.env['KATOR_E2E_RUN_DIR'];
  if (!dir) throw new Error('KATOR_E2E_RUN_DIR is set by playwright.config.ts');
  return dir;
}

export function sharedMediaDir(): string {
  return path.join(runDir(), 'media');
}

export function connectionFile(): string {
  return path.join(runDir(), 'connection.json');
}

interface Connection {
  readonly serverUrl: string;
  readonly projectId: string;
  readonly token: string;
}

export interface ProjectSnapshot {
  readonly metadata: {
    readonly projectId: string;
    readonly name: string;
    readonly activeRevision: string;
    readonly locks: readonly { clipId: string; property: string }[];
    readonly assets: readonly { assetId: string; aliasPath: string; sha256: string }[];
  };
  readonly document: {
    readonly tracks: readonly {
      readonly id: string;
      readonly locked?: boolean;
      readonly clips: readonly {
        readonly id: string;
        readonly at: { ticks: string };
        readonly sourceIn: { ticks: string };
        readonly sourceOut: { ticks: string };
        readonly tag: string;
        readonly attrs: Readonly<Record<string, string | true>>;
      }[];
    }[];
  };
}

/**
 * One real Kator server for one project folder, started through the test launcher
 * (apps/server/src/e2e-server.ts), which uses the same create/open functions as `kator`.
 */
export class KatorProject {
  private child: ChildProcess | null = null;
  private conn: Connection | null = null;

  constructor(
    readonly projectDir: string,
    readonly mediaDir: string,
    private readonly stateDir: string,
  ) {}

  async start(): Promise<void> {
    fs.rmSync(connectionFile(), { force: true });
    const child = spawn(
      process.execPath,
      [
        LAUNCHER,
        '--project',
        this.projectDir,
        '--media',
        this.mediaDir,
        '--state',
        this.stateDir,
        '--port',
        process.env['KATOR_E2E_SERVER_PORT'] ?? '47173',
        '--web-port',
        process.env['KATOR_E2E_WEB_PORT'] ?? '47174',
        '--connection-file',
        connectionFile(),
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, KATOR_STATE_DIR: this.stateDir },
      },
    );
    this.child = child;
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    await new Promise<void>((resolve, reject) => {
      let stdout = '';
      const onExit = (code: number | null) =>
        reject(new Error(`Kator server exited (${String(code)}): ${stderr.trim()}`));
      child.once('exit', onExit);
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
        if (stdout.includes('"ready":true')) {
          child.off('exit', onExit);
          resolve();
        }
      });
    });
    this.conn = JSON.parse(fs.readFileSync(connectionFile(), 'utf8')) as Connection;
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.conn = null;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      // The server's close waits for open connections, and a page that is still open can hold
      // a media request. Give a clean shutdown a few seconds, then stop the process.
      const force = setTimeout(() => child.kill('SIGKILL'), 3000);
      child.once('exit', () => {
        clearTimeout(force);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  /** The server's authoritative project state, read directly over the loopback API. */
  async snapshot(): Promise<ProjectSnapshot> {
    if (!this.conn) throw new Error('Server is not running');
    const res = await fetch(
      `${this.conn.serverUrl}/api/projects/${encodeURIComponent(this.conn.projectId)}`,
      { headers: { authorization: `Bearer ${this.conn.token}` } },
    );
    if (!res.ok) throw new Error(`Snapshot failed: ${String(res.status)}`);
    return (await res.json()) as ProjectSnapshot;
  }

  /** The project's machine-local runtime folder (database, caches, transcript reviews). */
  runtimeDir(): string {
    const find = (dir: string, depth: number): string | null => {
      if (fs.existsSync(path.join(dir, 'runtime.sqlite'))) return dir;
      if (depth === 0) return null;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const found = find(path.join(dir, entry.name), depth - 1);
        if (found) return found;
      }
      return null;
    };
    const dir = find(this.stateDir, 4);
    if (!dir) throw new Error('No runtime folder found');
    return dir;
  }

  /**
   * A direct call to this project's loopback API, with the capability token. `path` is relative
   * to the project, for example `/transcripts`. Returns the status and the parsed JSON body.
   */
  async api(
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<{ readonly status: number; readonly body: unknown }> {
    if (!this.conn) throw new Error('Server is not running');
    const res = await fetch(
      `${this.conn.serverUrl}/api/projects/${encodeURIComponent(this.conn.projectId)}${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${this.conn.token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null };
  }

  /** Submits a human edit straight to the server, as the editor does. Returns the HTTP status. */
  async postEdit(baseRevision: string, commands: readonly unknown[]): Promise<number> {
    if (!this.conn) throw new Error('Server is not running');
    const res = await fetch(
      `${this.conn.serverUrl}/api/projects/${encodeURIComponent(this.conn.projectId)}/commands`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${this.conn.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId: this.conn.projectId,
          baseRevision,
          requestId: `e2e-${String(Date.now())}`,
          actor: 'human',
          commands,
        }),
      },
    );
    await res.text();
    return res.status;
  }

  /**
   * Starts a mock-agent session straight over the loopback API, bound to `uiClientId`, and
   * returns its completion message once it settles. Used to reach a window that is gone.
   */
  async runSession(prompt: string, uiClientId: string): Promise<string> {
    if (!this.conn) throw new Error('Server is not running');
    const base = `${this.conn.serverUrl}/api/projects/${encodeURIComponent(this.conn.projectId)}`;
    const headers = {
      authorization: `Bearer ${this.conn.token}`,
      'content-type': 'application/json',
    };
    const res = await fetch(`${base}/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ provider: 'mock', prompt, consentGranted: true, uiClientId }),
    });
    if (res.status !== 201) throw new Error(`Session start failed: ${String(res.status)}`);
    const { sessionId } = (await res.json()) as { sessionId: string };
    for (let i = 0; i < 200; i += 1) {
      const snap = await fetch(`${base}/sessions/${encodeURIComponent(sessionId)}`, { headers });
      const body = (await snap.json()) as {
        events: readonly { type: string; payload: Record<string, unknown> }[];
      };
      const done = body.events.find((event) => event.type === 'session.completed');
      if (done) return String(done.payload['message']);
      const failed = body.events.find((event) => event.type === 'session.failed');
      if (failed) throw new Error(`Session failed: ${JSON.stringify(failed.payload)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Session did not settle');
  }

  async revision(): Promise<string> {
    return (await this.snapshot()).metadata.activeRevision;
  }

  /** Exports the current project revision via the server and returns the output MP4 path. */
  async exportMp4(outputFilename = `e2e-export-${String(Date.now())}.mp4`): Promise<string> {
    if (!this.conn) throw new Error('Server is not running');
    const base = `${this.conn.serverUrl}/api/projects/${encodeURIComponent(this.conn.projectId)}`;
    const headers = {
      authorization: `Bearer ${this.conn.token}`,
      'content-type': 'application/json',
    };
    const baseRevision = await this.revision();
    const res = await fetch(`${base}/export`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ baseRevision, outputFilename }),
    });
    if (res.status !== 202) {
      throw new Error(`Export start failed (${String(res.status)}): ${await res.text()}`);
    }
    const { jobId } = (await res.json()) as { jobId: string };
    for (let i = 0; i < 300; i += 1) {
      const statusRes = await fetch(`${base}/export/${encodeURIComponent(jobId)}`, { headers });
      const job = (await statusRes.json()) as {
        status: string;
        outputPath?: string;
        error?: string;
      };
      if (job.status === 'completed' && job.outputPath) return job.outputPath;
      if (job.status === 'failed' || job.status === 'cancelled') {
        throw new Error(`Export ${job.status}: ${job.error ?? 'unknown'}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Export did not settle');
  }

  async clip(clipId: string) {
    const snap = await this.snapshot();
    for (const track of snap.document.tracks) {
      const clip = track.clips.find((c) => c.id === clipId);
      if (clip) return clip;
    }
    throw new Error(`No clip ${clipId}`);
  }
}

/** Revision ids are `rev-0001`, `rev-0002`, …; returns the numeric part. */
export function revisionNumber(revision: string): number {
  const match = /(\d+)$/.exec(revision);
  if (!match) throw new Error(`Unexpected revision id ${revision}`);
  return Number(match[1]);
}

let projectCounter = 0;

/** A fresh project folder linking `mediaDir` (default: the shared synthetic media). */
export function newProject(mediaDir: string = sharedMediaDir()): KatorProject {
  projectCounter += 1;
  const root = fs.mkdtempSync(path.join(runDir(), `p${String(projectCounter)}-`));
  return new KatorProject(path.join(root, 'E2E.kator'), mediaDir, path.join(root, 'state'));
}

/** A private copy of the synthetic media, for tests that remove an original. */
export function copyOfSharedMedia(): string {
  const dir = fs.mkdtempSync(path.join(runDir(), 'media-copy-'));
  for (const name of fs.readdirSync(sharedMediaDir())) {
    fs.copyFileSync(path.join(sharedMediaDir(), name), path.join(dir, name));
  }
  return dir;
}

/**
 * Determinism for screenshots: pinned fonts, no transitions/animations, no caret, and no
 * smooth scrolling. Injected by the test only; app styles are not changed.
 */
const STABILIZE_CSS = `
:root {
  --kator-font-sans: 'DejaVu Sans', sans-serif !important;
}
*, *::before, *::after {
  transition: none !important;
  animation: none !important;
  caret-color: transparent !important;
  scroll-behavior: auto !important;
}
`;

export async function openEditor(
  page: Page,
  { expectProject = true, stabilize = true } = {},
): Promise<void> {
  await page.goto('/');
  if (stabilize) await page.addStyleTag({ content: STABILIZE_CSS });
  await page.evaluate(() => document.fonts.ready);
  if (expectProject) {
    await expect(page.getByRole('button', { name: /^bars a on /i })).toBeVisible();
  }
}

/**
 * Waits until media-dependent drawing has settled: every image loaded and every video has a
 * decoded frame. Without this, thumbnails and the preview frame race the screenshot.
 */
export async function waitForMediaSettled(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const images = Array.from(document.images);
          const videos = Array.from(document.querySelectorAll('video'));
          // The synthetic video clips must finish loading their CSS sprite. Image() loads
          // are outside document.images; accepting their thumbnail fallback races screenshots.
          const videoClips = Array.from(document.querySelectorAll('.kator-timeline-clip')).filter(
            (clip) =>
              /^(bars a|bars b|pattern c) on /.test(clip.getAttribute('aria-label') ?? '') &&
              !clip.classList.contains('kator-timeline-clip--missing'),
          );
          return (
            videoClips.every((clip) =>
              clip.querySelector('.kator-timeline-clip__filmstrip--tiles'),
            ) &&
            videoClips.every(
              (clip) =>
                !(clip.getAttribute('aria-label') ?? '').startsWith('bars a on ') ||
                clip.querySelector('.kator-timeline-clip__audio-strip'),
            ) &&
            images.every((img) => img.complete) &&
            // A proxy-backed clip shows a progress panel instead of a <video> until the
            // server has built its preview proxy (ADR-M1-03), so wait for that too.
            // A clip above another is left out until then, under a notice.
            !document.querySelector('.kator-preview-proxy, .kator-preview-preparing') &&
            videos.every((video) => !video.currentSrc || video.readyState >= 2)
          );
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
  // Let the last layout pass and waveform redraw land.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

/** Fixture: `project` is a started server on fresh synthetic media, stopped after the test. */
export const test = base.extend<{ project: KatorProject }>({
  project: async ({}, use) => {
    const project = newProject();
    await project.start();
    await use(project);
    await project.stop();
  },
});

export { expect };
