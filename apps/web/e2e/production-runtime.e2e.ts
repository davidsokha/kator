import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { generateSyntheticMedia } from './media.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const KATOR_SERVER = path.join(REPO_ROOT, 'apps', 'server', 'dist', 'kator.js');
const WEB_INDEX = path.join(REPO_ROOT, 'apps', 'web', 'dist', 'index.html');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate a loopback port'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const force = setTimeout(() => {
      child.kill('SIGKILL');
    }, 5000);
    child.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    child.kill();
  });
}

test('accepts the Tauri-injected connection with HTTP bootstrap disabled', async ({ page }) => {
  if (!fs.existsSync(KATOR_SERVER) || !fs.existsSync(WEB_INDEX)) {
    throw new Error('Build the workspace with "pnpm build" before running the production E2E test');
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-desktop-handoff-e2e-'));
  const stateDir = path.join(root, 'state');
  const port = await freePort();
  let child: ChildProcess | null = null;
  try {
    child = spawn(
      process.execPath,
      [KATOR_SERVER, '--port', String(port), '--editor', '--no-connection-bootstrap'],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          KATOR_STATE_DIR: stateDir,
          KATOR_PROJECTS_DIR: path.join(root, 'projects'),
          KATOR_MEDIA_ROOTS: path.join(root, 'projects'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const editorUrl = await new Promise<string>((resolve, reject) => {
      let stdout = '';
      const timer = setTimeout(() => reject(new Error(`Startup timed out: ${stderr}`)), 20_000);
      child!.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
        const match = /Open the editor at (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
        if (match?.[1]) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child!.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Kator exited early (${String(code)}): ${stderr}`));
      });
    });
    const connection = JSON.parse(
      fs.readFileSync(path.join(stateDir, 'connection.json'), 'utf8'),
    ) as { serverUrl: string; projectId: string; token: string };
    expect((await fetch(`${editorUrl}/__kator-dev-server/connection.json`)).status).toBe(404);

    await page.addInitScript((injected) => {
      (window as unknown as { __KATOR_BOOTSTRAP__?: unknown }).__KATOR_BOOTSTRAP__ = injected;
    }, connection);
    await page.goto(editorUrl);
    await expect(page.getByRole('button', { name: 'Add videos or photos' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose a blank video shape' })).toBeVisible();
  } finally {
    if (child) await stopChild(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('serves the built editor from the local server and edits a project', async ({ page }) => {
  if (!fs.existsSync(KATOR_SERVER) || !fs.existsSync(WEB_INDEX)) {
    throw new Error('Build the workspace with "pnpm build" before running the production E2E test');
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-production-e2e-'));
  const mediaDir = path.join(root, 'media');
  const projectDir = path.join(root, 'Production Runtime.kator');
  const stateDir = path.join(root, 'state');
  const port = await freePort();
  generateSyntheticMedia(mediaDir);

  let child: ChildProcess | null = null;
  let stderr = '';
  try {
    child = spawn(
      process.execPath,
      [KATOR_SERVER, projectDir, '--media', mediaDir, '--port', String(port), '--editor'],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          KATOR_STATE_DIR: stateDir,
          KATOR_PROJECTS_DIR: path.join(root, 'projects'),
          KATOR_MEDIA_ROOTS: mediaDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const startup = await new Promise<{
      editorUrl: string;
      connectionFile: string;
    }>((resolve, reject) => {
      let stdout = '';
      const timer = setTimeout(() => {
        reject(new Error(`Kator production startup timed out: ${stderr.trim()}`));
      }, 20_000);
      child!.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
        const editor = /Open the editor at (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
        const connection = /Connection file: (.+)/.exec(stdout);
        if (editor?.[1] && connection?.[1]) {
          clearTimeout(timer);
          resolve({ editorUrl: editor[1], connectionFile: connection[1].trim() });
        }
      });
      child!.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Kator production server exited early (${String(code)}): ${stderr}`));
      });
    });

    const connection = JSON.parse(fs.readFileSync(startup.connectionFile, 'utf8')) as {
      serverUrl: string;
      projectId: string;
      token: string;
    };
    const response = await page.goto(startup.editorUrl);
    expect(response?.status()).toBe(200);
    expect(response?.url()).not.toContain('__kator-dev-media');
    await expect(page.getByRole('button', { name: /^bars a on /i })).toBeVisible();
    await expect(page.locator('.kator-project-status__state--saved')).toBeVisible();

    const snapshot = async () => {
      const res = await fetch(
        `${startup.editorUrl}/api/projects/${encodeURIComponent(connection.projectId)}`,
        { headers: { authorization: `Bearer ${connection.token}` } },
      );
      if (!res.ok) throw new Error(`Snapshot failed: ${String(res.status)}`);
      return (await res.json()) as {
        metadata: { activeRevision: string };
        document: { tracks: readonly { clips: readonly unknown[] }[] };
      };
    };
    const before = await snapshot();
    const beforeClips = before.document.tracks.reduce((sum, track) => sum + track.clips.length, 0);
    await page.getByRole('button', { name: /^bars a on /i }).click();
    await page.keyboard.press('Delete');
    await expect
      .poll(async () => (await snapshot()).metadata.activeRevision)
      .not.toBe(before.metadata.activeRevision);
    const after = await snapshot();
    const afterClips = after.document.tracks.reduce((sum, track) => sum + track.clips.length, 0);
    expect(afterClips).toBe(beforeClips - 1);
    await expect(page.locator('.kator-project-status__state--saved')).toBeVisible();
  } finally {
    if (child) await stopChild(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
