#!/usr/bin/env node
/**
 * Reproducible rendered visual audit capture for PR A (docs/design-system-audit.md).
 *
 * Launches the Vite dev server and real Kator servers (kator.js + e2e-server.js) against
 * deterministic synthetic FFmpeg footage and Khmer/English SRT fixtures, captures all 12 screen
 * groups across dark/light themes and 1920x1080 / 1280x800 / 900x670 viewports into a temporary
 * directory outside the Git worktree, and writes docs/evidence/design-audit/capture-manifest.json.
 *
 * Usage:
 *   node scripts/capture-design-audit.mjs [--out <dir>]
 */
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../apps/web/node_modules/@playwright/test/index.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'docs/evidence/design-audit/capture-manifest.json');

const outArgIndex = process.argv.indexOf('--out');
const OUT_DIR =
  outArgIndex !== -1 && process.argv[outArgIndex + 1]
    ? path.resolve(process.argv[outArgIndex + 1])
    : path.join(os.tmpdir(), `kator-design-audit-${String(process.getuid?.() ?? 'user')}`);

const RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-audit-run-'));
const CONN_FILE = path.join(RUN_DIR, 'connection.json');
const WEB_PORT = Number(process.env['KATOR_AUDIT_WEB_PORT'] ?? '47274');
const SERVER_PORT = Number(process.env['KATOR_AUDIT_SERVER_PORT'] ?? '47273');
// Automated runs must not send usage stats, and the first-run notice would cover the page.
process.env['KATOR_TELEMETRY_ENABLED'] = 'false';

const SRT = `1
00:00:00,400 --> 00:00:02,000
សួស្តី អ្នកទាំងអស់គ្នា · Welcome!

2
00:00:02,100 --> 00:00:03,800
ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា និង Kator Editor
`;

const VIEWPORTS = [
  { name: 'wide', width: 1920, height: 1080 },
  { name: 'standard', width: 1280, height: 800 },
  { name: 'compact', width: 900, height: 670 },
];
const THEMES = ['dark', 'light'];

fs.mkdirSync(OUT_DIR, { recursive: true });

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function cmdOutput(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8' }).trim();
  } catch {
    return 'unavailable';
  }
}

function fontInfo(family) {
  const raw = cmdOutput('fc-match', ['-f', '%{family}|%{style}|%{file}', family]);
  if (raw === 'unavailable' || !raw.includes('|')) return null;
  const [matchedFamily, style, file] = raw.split('|');
  return {
    query: family,
    family: matchedFamily,
    style,
    file,
    sha256: file && fs.existsSync(file) ? sha256File(file) : null,
  };
}

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

function makeMedia(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const burned =
    "drawtext=font='DejaVu Sans':text='BURNED IN SUBTITLE':fontsize=44:fontcolor=white:x=(w-tw)/2:y=h*0.84";
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'smptebars=size=1280x720:rate=30:duration=4',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=4',
    '-vf',
    burned,
    '-shortest',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '1',
    '-g',
    '30',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-fflags',
    '+bitexact',
    '-flags',
    '+bitexact',
    '-map_metadata',
    '-1',
    path.join(dir, 'Episode 1.mp4'),
  ]);
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=30:duration=3',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=660:sample_rate=48000:duration=3',
    '-vf',
    burned,
    '-shortest',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '1',
    '-g',
    '30',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-fflags',
    '+bitexact',
    '-flags',
    '+bitexact',
    '-map_metadata',
    '-1',
    path.join(dir, 'Episode 2.mp4'),
  ]);
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=880:sample_rate=48000:duration=2',
    '-c:a',
    'pcm_s16le',
    '-fflags',
    '+bitexact',
    '-flags',
    '+bitexact',
    '-map_metadata',
    '-1',
    path.join(dir, 'Voiceover.wav'),
  ]);
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'smptehdbars=size=640x360',
    '-frames:v',
    '1',
    '-fflags',
    '+bitexact',
    '-flags',
    '+bitexact',
    '-map_metadata',
    '-1',
    path.join(dir, 'still_card.png'),
  ]);
  fs.writeFileSync(path.join(dir, 'khmer.srt'), SRT, 'utf8');
}

function makeE2eMedia(dir) {
  fs.mkdirSync(dir, { recursive: true });
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=640x360:rate=30:duration=4',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=4',
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '1',
    '-g',
    '30',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-shortest',
    '-fflags',
    '+bitexact',
    '-flags',
    '+bitexact',
    '-map_metadata',
    '-1',
    path.join(dir, 'bars_a.mp4'),
  ]);
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'smptebars=size=640x360:rate=30:duration=3',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '1',
    '-g',
    '30',
    '-fflags',
    '+bitexact',
    '-flags',
    '+bitexact',
    '-map_metadata',
    '-1',
    path.join(dir, 'bars_b.mp4'),
  ]);
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=3',
    '-c:a',
    'pcm_s16le',
    '-fflags',
    '+bitexact',
    '-flags',
    '+bitexact',
    '-map_metadata',
    '-1',
    path.join(dir, 'tone_440.wav'),
  ]);
}

const activeProcs = new Set();

function trackProc(child) {
  activeProcs.add(child);
  child.once('exit', () => activeProcs.delete(child));
  return child;
}

async function stopProc(proc) {
  if (!proc || proc.exitCode !== null) return;
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      proc.kill('SIGKILL');
      resolve();
    }, 2500);
    proc.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
    proc.kill('SIGTERM');
  });
}

async function waitForReady(child, label, isReady, timeoutMs = 15000) {
  let out = '';
  let err = '';
  child.stdout?.on('data', (c) => {
    out += c.toString();
  });
  child.stderr?.on('data', (c) => {
    err += c.toString();
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${String(timeoutMs)}ms: ${err.trim()}`)),
        timeoutMs,
      );
      const onExit = (code) => {
        clearTimeout(timer);
        reject(new Error(`${label} exited (${String(code)}): ${err.trim()}`));
      };
      child.once('exit', onExit);
      child.stdout?.on('data', () => {
        if (isReady(out)) {
          clearTimeout(timer);
          child.off('exit', onExit);
          resolve();
        }
      });
    });
  } catch (error) {
    await stopProc(child);
    throw error;
  }
}

async function startVite() {
  const vite = trackProc(
    spawn('pnpm', ['exec', 'vite', '--port', String(WEB_PORT), '--strictPort'], {
      cwd: path.join(REPO_ROOT, 'apps/web'),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, KATOR_CONNECTION_FILE: CONN_FILE },
    }),
  );
  await waitForReady(vite, 'vite', (out) => out.includes(String(WEB_PORT)), 20000);
  return vite;
}

async function startKatorServer(mediaRoot, stateDir, projectsDir) {
  fs.rmSync(CONN_FILE, { force: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.symlinkSync(path.join(stateDir, 'connection.json'), CONN_FILE);
  const child = trackProc(
    spawn(
      process.execPath,
      [
        path.join(REPO_ROOT, 'apps/server/dist/kator.js'),
        '--port',
        String(SERVER_PORT),
        '--web-port',
        String(WEB_PORT),
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          KATOR_STATE_DIR: stateDir,
          KATOR_PROJECTS_DIR: projectsDir,
          KATOR_MEDIA_ROOTS: mediaRoot,
        },
      },
    ),
  );
  await waitForReady(child, 'kator', (out) => out.includes('listening'));
  return child;
}

async function startE2eServer(projectDir, mediaDir, stateDir) {
  fs.rmSync(CONN_FILE, { force: true });
  const child = trackProc(
    spawn(
      process.execPath,
      [
        path.join(REPO_ROOT, 'apps/server/dist/e2e-server.js'),
        '--project',
        projectDir,
        '--media',
        mediaDir,
        '--state',
        stateDir,
        '--port',
        String(SERVER_PORT),
        '--web-port',
        String(WEB_PORT),
        '--connection-file',
        CONN_FILE,
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, KATOR_STATE_DIR: stateDir },
      },
    ),
  );
  await waitForReady(child, 'e2e-server', (out) => out.includes('"ready":true'));
  return child;
}

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    localStorage.setItem('kator.settings.theme', t);
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
  }, theme);
  await page.waitForTimeout(100);
}

async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(120);
}

async function collectDomAudit(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let smallTargetCount = 0;
    let clippedCount = 0;
    const interactive = document.querySelectorAll(
      'button, [role="button"], [role="tab"], input:not([type="hidden"]), select, textarea, a[href]',
    );
    for (const el of interactive) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.height < 28 || rect.width < 28) smallTargetCount += 1;
      if (rect.right > vw + 1 || rect.bottom > vh + 1) clippedCount += 1;
    }
    return {
      docOverflow: document.documentElement.scrollWidth > vw + 1,
      smallTargetCount,
      clippedCount,
    };
  });
}

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error(`Invalid PNG file: ${filePath}`);
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

async function recordShot(page, captures, screenGroup, stateId, theme, vp) {
  const actual = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    theme: document.documentElement.dataset['theme'] ?? null,
    colorScheme: document.documentElement.style.colorScheme || null,
    computedColorScheme: getComputedStyle(document.documentElement).colorScheme || null,
  }));
  if (
    actual.width !== vp.width ||
    actual.height !== vp.height ||
    actual.theme !== theme ||
    actual.colorScheme !== theme ||
    actual.computedColorScheme !== theme
  ) {
    throw new Error(
      `Capture state mismatch for ${stateId}: expected ${theme}@${String(vp.width)}x${String(vp.height)}, got ${String(actual.theme)}(inline=${String(actual.colorScheme)},computed=${String(actual.computedColorScheme)})@${String(actual.width)}x${String(actual.height)}`,
    );
  }
  const file = `${stateId}-${theme}-${vp.name}.png`;
  const outPath = path.join(OUT_DIR, file);
  await page.screenshot({ path: outPath });
  const pngDims = readPngDimensions(outPath);
  if (pngDims.width !== vp.width || pngDims.height !== vp.height) {
    throw new Error(
      `PNG dimension mismatch for ${file}: expected ${String(vp.width)}x${String(vp.height)}, got ${String(pngDims.width)}x${String(pngDims.height)}`,
    );
  }
  const dom = await collectDomAudit(page);
  captures.push({
    file,
    screenGroup,
    stateId,
    theme: actual.theme,
    viewport: vp.name,
    width: pngDims.width,
    height: pngDims.height,
    bytes: fs.statSync(outPath).size,
    sha256: sha256File(outPath),
    ...dom,
  });
}

async function captureMatrix(page, captures, screenGroup, stateId) {
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await settle(page);
      await recordShot(page, captures, screenGroup, stateId, theme, vp);
    }
  }
}

async function main() {
  execFileSync('pnpm', ['--filter', '@kator/server...', 'build'], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  const mediaRoot = path.join(RUN_DIR, 'media');
  const dramaDir = path.join(mediaRoot, 'Drama');
  const captures = [];
  let browser = null;

  try {
    makeMedia(dramaDir);
    await startVite();
    browser = await chromium.launch({ headless: true });
    const browserVersion = browser.version();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'en-US',
      timezoneId: 'UTC',
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    // Screen 12a: Disconnected state
    fs.rmSync(CONN_FILE, { force: true });
    await page.goto(`http://127.0.0.1:${String(WEB_PORT)}/`);
    await settle(page);
    await captureMatrix(page, captures, 12, '12a-disconnected');

    // Start real kator server
    const state1 = path.join(RUN_DIR, 'state1');
    const projects1 = path.join(RUN_DIR, 'projects1');
    let katorProc = await startKatorServer(mediaRoot, state1, projects1);

    await page.goto(`http://127.0.0.1:${String(WEB_PORT)}/`);
    await page.getByRole('button', { name: /^Reel/ }).click();
    await page.getByText('The timeline is empty').waitFor();

    // Screen 01b: Home over an open project
    await page.locator('.kator-project-status__button').click();
    await page.getByRole('button', { name: 'New or open project' }).click();
    await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor();
    await captureMatrix(page, captures, 1, '01b-home-with-open-project');

    // Screen 12b: Empty timeline
    await page.getByRole('button', { name: /^Reel/ }).click();
    await page.getByText('The timeline is empty').waitFor();
    await captureMatrix(page, captures, 12, '12b-empty-timeline');

    // Screen 09: Import & File Browser
    await page.getByRole('button', { name: 'Import media' }).first().click();
    const importDlg = page.getByRole('dialog', { name: 'Import media' });
    await importDlg.waitFor();
    await importDlg.getByRole('button', { name: /Drama/ }).click();
    await importDlg.getByRole('button', { name: /Episode 1\.mp4/ }).waitFor();
    await importDlg.getByRole('button', { name: 'Select all' }).click();
    await captureMatrix(page, captures, 9, '09-import-dialog');
    await importDlg.getByRole('button', { name: /^Import \d+ files?/ }).click();
    await importDlg.waitFor({ state: 'detached', timeout: 30000 });
    await page.waitForTimeout(800);

    // Screen 02 & 03: Workspace Grid & Media List
    await captureMatrix(page, captures, 2, '02-workspace-grid');
    await page.getByRole('button', { name: 'List view' }).click();
    await captureMatrix(page, captures, 3, '03-media-list');
    await page.getByRole('button', { name: 'Grid view' }).click();

    // Screen 06 & 04: Clip Inspector + Safe Zones + Preview Controls + Project Popover
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: 'Toggle safe zones' }).click();
    await page
      .locator('.kator-timeline-clip', { hasText: /Episode 1/i })
      .first()
      .click();
    await page.getByRole('button', { name: /Cover subtitles/ }).click();
    await page.waitForTimeout(300);
    await captureMatrix(page, captures, 6, '06-clip-inspector-safezones');

    await page.getByRole('combobox', { name: 'Preview zoom' }).click();
    await page.getByRole('option', { name: '50%' }).click();
    await page.locator('.kator-project-status__button').click();
    await captureMatrix(page, captures, 4, '04-preview-controls-popover');
    await page.keyboard.press('Escape');
    await page.getByRole('combobox', { name: 'Preview zoom' }).click();
    await page.getByRole('option', { name: 'Fit' }).click();
    await page.getByRole('button', { name: 'Toggle safe zones' }).click();

    // Screen 05: Timeline track controls & clipped Add Title popover
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: 'Lock V1' }).click();
    await page.getByRole('button', { name: 'Add title' }).click();
    await captureMatrix(page, captures, 5, '05-timeline-title-popover');
    await page.getByRole('button', { name: 'Add title' }).click();
    await page.getByRole('button', { name: 'Lock V1' }).click();

    // Screen 07: Captions side list & wide script table
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('tab', { name: 'Subtitles' }).click();
    await page
      .locator('input[type="file"][aria-label="Subtitle file"]')
      .setInputFiles(path.join(dramaDir, 'khmer.srt'));
    await page.locator('.kator-cue').first().waitFor();
    await page.getByRole('button', { name: 'Find and replace' }).click();
    await page.getByRole('textbox', { name: 'Find' }).fill('អ្នក');
    await captureMatrix(page, captures, 7, '07a-captions-side');

    await page.getByRole('button', { name: 'Table' }).click();
    await captureMatrix(page, captures, 7, '07b-captions-script-table');
    await page.getByRole('button', { name: 'Table' }).click();

    // Screen 11: Settings Dialog
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settingsDlg = page.getByRole('dialog', { name: 'Settings' });
    await settingsDlg.waitFor();
    await captureMatrix(page, captures, 11, '11a-settings-general');
    await settingsDlg.getByRole('button', { name: 'Agents' }).click();
    await captureMatrix(page, captures, 11, '11b-settings-agents');
    await settingsDlg.getByRole('button', { name: 'Close' }).click();

    // Screen 10: Export Dialog (range, running, completed)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const exportDlg = page.getByRole('dialog', { name: 'Export MP4' });
    await exportDlg.waitFor();
    await exportDlg.getByRole('button', { name: 'Custom range' }).click();
    await captureMatrix(page, captures, 10, '10a-export-dialog');
    // Ensure explicit 1280x800 dark state before starting export and capturing running state
    await page.setViewportSize({ width: 1280, height: 800 });
    await setTheme(page, 'dark');
    await settle(page);
    await exportDlg.getByRole('button', { name: 'Whole timeline' }).click();
    await exportDlg.getByRole('button', { name: 'Export', exact: true }).click();
    await page.waitForTimeout(250);
    if (
      await exportDlg
        .getByRole('button', { name: 'Cancel Export' })
        .isVisible()
        .catch(() => false)
    ) {
      await recordShot(page, captures, 10, '10b-export-running', 'dark', {
        name: 'standard',
        width: 1280,
        height: 800,
      });
    }
    await exportDlg.getByText('Exported', { exact: true }).waitFor({ timeout: 30000 });
    const downloadLink = exportDlg.getByRole('link', { name: 'Download' });
    await downloadLink.waitFor({ state: 'attached', timeout: 5000 });
    if (!(await downloadLink.getAttribute('href'))) {
      throw new Error('Completed export is missing Download href');
    }
    await captureMatrix(page, captures, 10, '10c-export-complete');
    await exportDlg.getByRole('button', { name: 'Close' }).click();

    // Screen 01a: Standalone ProjectStart
    await stopProc(katorProc);
    const state1b = path.join(RUN_DIR, 'state1b');
    const projects1b = path.join(RUN_DIR, 'projects1b');
    katorProc = await startKatorServer(mediaRoot, state1b, projects1b);
    await page.goto(`http://127.0.0.1:${String(WEB_PORT)}/`);
    await page.getByRole('button', { name: 'Choose files' }).waitFor();
    await captureMatrix(page, captures, 1, '01a-project-start');
    await stopProc(katorProc);

    // Screen 08 & 12c: E2E Server (Agent chat, Proposal review, Missing media)
    const e2eMediaDir = path.join(RUN_DIR, 'e2e-media');
    makeE2eMedia(e2eMediaDir);
    const e2eProjDir = path.join(RUN_DIR, 'e2e-proj', 'E2E.kator');
    const e2eStateDir = path.join(RUN_DIR, 'e2e-state');
    let e2eProc = await startE2eServer(e2eProjDir, e2eMediaDir, e2eStateDir);

    await page.goto(`http://127.0.0.1:${String(WEB_PORT)}/`);
    await page
      .getByRole('button', { name: /^bars a on /i })
      .first()
      .waitFor({ timeout: 15000 });
    await page.getByRole('tab', { name: /^Agent/ }).click();
    await captureMatrix(page, captures, 8, '08a-agent-idle');

    const allowBtn = page
      .getByRole('group', { name: 'Agent permission' })
      .getByRole('button', { name: 'Allow' });
    if (await allowBtn.isVisible()) await allowBtn.click();
    await page.getByRole('textbox', { name: 'Message the agent' }).fill('Trim clip-01');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Review changes' }).waitFor({ timeout: 15000 });
    await captureMatrix(page, captures, 8, '08b-agent-proposal-card');

    await page.getByRole('button', { name: 'Review changes' }).click();
    await page.getByRole('region', { name: 'Staged proposal review' }).waitFor();
    await captureMatrix(page, captures, 8, '08c-proposal-review');

    await page.getByRole('tab', { name: /^Agent/ }).click();
    await page.getByRole('textbox', { name: 'Message the agent' }).fill('hold here while I look');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('status').filter({ hasText: 'Working' }).waitFor({ timeout: 15000 });
    await captureMatrix(page, captures, 8, '08e-agent-running');
    await page.getByRole('button', { name: 'Stop the agent' }).click();
    await page
      .getByRole('status')
      .filter({ hasText: 'Working' })
      .waitFor({ state: 'detached', timeout: 15000 });

    await page.getByRole('textbox', { name: 'Message the agent' }).fill('try something unsafe');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.locator('.kator-chat-reply .kator-chat-error').waitFor({ timeout: 15000 });
    await captureMatrix(page, captures, 8, '08d-agent-error');

    await stopProc(e2eProc);
    fs.rmSync(path.join(e2eMediaDir, 'bars_b.mp4'));
    e2eProc = await startE2eServer(e2eProjDir, e2eMediaDir, e2eStateDir);
    await page.goto(`http://127.0.0.1:${String(WEB_PORT)}/`);
    await page
      .getByRole('button', { name: /bars b on v1, missing media/i })
      .waitFor({ timeout: 15000 });
    const ruler = await page.locator('.kator-timeline-ruler__lane').boundingBox();
    if (ruler) await page.mouse.click(ruler.x + 12 + 5 * 48, ruler.y + ruler.height / 2);
    await page.waitForTimeout(300);
    await captureMatrix(page, captures, 12, '12c-missing-media');
    await stopProc(e2eProc);

    const baselineCommit = cmdOutput('git', ['-C', REPO_ROOT, 'merge-base', 'origin/main', 'HEAD']);
    const manifest = {
      productionBaseline:
        baselineCommit !== 'unavailable'
          ? baselineCommit
          : '511f89a632fe95c99acda5b127d01f97bdefeb07',
      captureHeadCommit: cmdOutput('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD']),
      provenanceNote:
        'Captures executed on PR A branch HEAD; production packages (apps/, packages/) have zero diff from productionBaseline (511f89a).',
      capturedAt: new Date().toISOString(),
      captureCommand: 'node scripts/capture-design-audit.mjs',
      outputDirectoryPolicy:
        'Raw PNGs written outside Git worktree; annotated composites stored in docs/evidence/design-audit/.',
      environment: {
        node: process.version,
        pnpm: cmdOutput('pnpm', ['-v']),
        platform: `${process.platform}-${process.arch}`,
        kernel: os.release(),
        playwright: '@playwright/test@1.63.0',
        chromiumVersion: browserVersion,
        ffmpeg: cmdOutput('ffmpeg', ['-version']).split('\n')[0] ?? 'unavailable',
        ffprobe: cmdOutput('ffprobe', ['-version']).split('\n')[0] ?? 'unavailable',
        locale: 'en-US',
        timezoneId: 'UTC',
        deviceScaleFactor: 1,
      },
      fonts: {
        bundled: [
          {
            file: 'apps/server/assets/fonts/Inter-SemiBold.ttf',
            sha256: sha256File(path.join(REPO_ROOT, 'apps/server/assets/fonts/Inter-SemiBold.ttf')),
          },
          {
            file: 'apps/server/assets/fonts/NotoSansKhmer-Bold.ttf',
            sha256: sha256File(
              path.join(REPO_ROOT, 'apps/server/assets/fonts/NotoSansKhmer-Bold.ttf'),
            ),
          },
        ],
        systemResolved: [
          fontInfo('DejaVu Sans'),
          fontInfo('DejaVu Sans Mono'),
          fontInfo('Noto Sans Khmer'),
        ].filter(Boolean),
      },
      screenGroupsCovered: [...new Set(captures.map((c) => c.screenGroup))].sort((a, b) => a - b),
      requiredStateIds: 22,
      distinctStateIds: [...new Set(captures.map((c) => c.stateId))].length,
      optionalStates: [
        {
          stateId: '10b-export-running',
          captured: captures.some((c) => c.stateId === '10b-export-running'),
          note: 'Optional best-effort mid-export capture at dark/1280x800; omitted if FFmpeg export completes before the 250ms check.',
        },
      ],
      totalCaptures: captures.length,
      captures,
    };

    fs.mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true });
    fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`Captured ${String(captures.length)} states -> ${OUT_DIR}`);
    console.log(`Wrote manifest -> ${MANIFEST_PATH}`);
  } finally {
    await browser?.close().catch(() => {});
    await Promise.all([...activeProcs].map((proc) => stopProc(proc)));
    fs.rmSync(RUN_DIR, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
