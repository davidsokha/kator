import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Automated runs must not send usage stats, and the first-run notice would cover the page.
process.env['KATOR_TELEMETRY_ENABLED'] = 'false';

/**
 * Gate 6 / Track B1 (PERF-02) reproducible real-Chromium before/after benchmark harness.
 *
 * Drives real Chrome via CDP against a production build (`apps/web/dist`) and real Kator
 * server (`apps/server/dist/kator.js`) using 3 synthesized 10-second 1080p 30fps H.264 MP4 clips.
 *
 * Usage:
 *   node tests/gate-6-harness/run-b1-chromium-bench.mjs \
 *     --repo <repo-dir> --label <name> --media-dir <dir> \
 *     --trials 1 --seeks 200 --drag-sec 300
 */

const DEFAULT_CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const args = process.argv.slice(2);
function getArg(name, fallback) {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const CHROME_PATH = getArg('--chrome', DEFAULT_CHROME_PATH);
const REPO_DIR = path.resolve(getArg('--repo', process.cwd()));
const LABEL = getArg('--label', 'candidate');
const MEDIA_DIR = path.resolve(getArg('--media-dir', path.join(os.tmpdir(), 'kator-gate6-media')));
const DRAG_SECONDS = Number(getArg('--drag-sec', '300'));
const SEEDED_SEEKS = Number(getArg('--seeks', '200'));
const TRIALS = Number(getArg('--trials', '1'));
const API_PORT = Number(getArg('--api-port', '4273'));
const WEB_PORT = Number(getArg('--web-port', '5273'));
const CDP_PORT = Number(getArg('--cdp-port', '9322'));
const OUT_FILE = getArg('--out', '');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

function ensureFixtures(mediaDir) {
  fs.mkdirSync(mediaDir, { recursive: true });
  const specs = [
    { name: 'clip-1.mp4', vsrc: 'testsrc2=duration=10:size=1920x1080:rate=30', freq: 440 },
    { name: 'clip-2.mp4', vsrc: 'smptebars=duration=10:size=1920x1080:rate=30', freq: 554 },
    { name: 'clip-3.mp4', vsrc: 'testsrc=duration=10:size=1920x1080:rate=30', freq: 659 },
  ];
  for (const spec of specs) {
    const outPath = path.join(mediaDir, spec.name);
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 10_000) continue;
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        spec.vsrc,
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=${String(spec.freq)}:duration=10`,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-g',
        '150',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        outPath,
      ],
      { stdio: 'pipe' },
    );
  }
}

function mimeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.js') return 'application/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.json') return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function startStaticWebServer(distDir, connectionPayload, port) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/__kator-dev-server/connection.json') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(connectionPayload));
        return;
      }
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const target = path.join(distDir, rel);
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        res.writeHead(200, { 'content-type': mimeFor(target) });
        fs.createReadStream(target).pipe(res);
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      fs.createReadStream(indexHtml).pipe(res);
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

/**
 * Samples Windows private resident memory (PrivateMemorySize64 in decimal MB) across the
 * dedicated Chrome process tree rooted at `rootPid` (browser + renderer + GPU + utility).
 */
function sampleProcessTreeMemoryMb(rootPid) {
  if (!rootPid) return null;
  try {
    const ps = `
      $all = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'";
      $byParent = @{};
      $byId = @{};
      foreach ($p in $all) {
        $byId[[int]$p.ProcessId] = $p;
        $pp = [int]$p.ParentProcessId;
        if (-not $byParent.ContainsKey($pp)) { $byParent[$pp] = @() }
        $byParent[$pp] += [int]$p.ProcessId;
      }
      $queue = New-Object System.Collections.Generic.Queue[int];
      $seen = New-Object System.Collections.Generic.HashSet[int];
      $queue.Enqueue(${String(rootPid)});
      while ($queue.Count -gt 0) {
        $cur = $queue.Dequeue();
        if (-not $seen.Add($cur)) { continue }
        if ($byParent.ContainsKey($cur)) {
          foreach ($child in $byParent[$cur]) { $queue.Enqueue($child) }
        }
      }
      $total = 0.0; $renderer = 0.0; $gpu = 0.0; $count = 0;
      foreach ($pidVal in $seen) {
        $gp = Get-Process -Id $pidVal -ErrorAction SilentlyContinue;
        if ($gp) {
          $mb = [math]::Round($gp.PrivateMemorySize64 / 1000000.0, 1);
          $total += $mb; $count += 1;
          $cmd = $byId[$pidVal].CommandLine;
          if ($cmd -like '*--type=gpu-process*') { $gpu += $mb }
          elseif ($cmd -like '*--type=renderer*') { $renderer += $mb }
        }
      }
      Write-Output "$count,$([math]::Round($total,1)),$([math]::Round($renderer,1)),$([math]::Round($gpu,1))"
    `;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    const [count, totalMb, rendererMb, gpuMb] = out.split(',').map(Number);
    if (!count) return null;
    return { count, totalMb, rendererMb, gpuMb };
  } catch {
    return null;
  }
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Eval exception');
    }
    return res.result?.value;
  }
  close() {
    this.ws.close();
  }
}

async function connectCdp(port) {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.addEventListener('open', resolve, { once: true });
          ws.addEventListener('error', reject, { once: true });
        });
        return new CdpClient(ws);
      }
    } catch {
      // retry
    }
    await sleep(250);
  }
  throw new Error('Failed to connect to Chrome CDP');
}

async function runTrial(trialIndex, connectionPayload) {
  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `kator-chrome-${LABEL}-t${trialIndex}-`),
  );
  const webServer = await startStaticWebServer(
    path.join(REPO_DIR, 'apps', 'web', 'dist'),
    connectionPayload,
    WEB_PORT,
  );
  const chrome = spawn(
    CHROME_PATH,
    [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1440,900',
      `http://127.0.0.1:${WEB_PORT}/`,
    ],
    { stdio: 'ignore' },
  );

  let browserCrashed = false;
  chrome.on('exit', (code) => {
    if (code !== null && code !== 0) browserCrashed = true;
  });

  const memSamples = [];
  let cdp = null;
  try {
    cdp = await connectCdp(CDP_PORT);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    await sleep(600);
    await cdp.eval(`(() => {
      const conn = ${JSON.stringify(connectionPayload)};
      const setNative = (el, val) => {
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const inputs = Array.from(document.querySelectorAll('input'));
      const urlInput = inputs.find((i) => (i.value || '').includes('127.0.0.1') || (i.placeholder || '').includes('http'));
      const projInput = inputs.find((i) => (i.placeholder || '').toLowerCase().includes('proj') || i.name === 'projectId' || i.id?.includes('project'));
      const tokInput = inputs.find((i) => i.type === 'password' || (i.placeholder || '').toLowerCase().includes('token'));
      if (urlInput) setNative(urlInput, conn.serverUrl);
      if (projInput) setNative(projInput, conn.projectId);
      if (tokInput) setNative(tokInput, conn.token);
      const btn = Array.from(document.querySelectorAll('button')).find((b) => /connect|refresh/i.test(b.textContent || ''));
      if (btn) btn.click();
      return true;
    })()`);

    let rulerRect = null;
    for (let i = 0; i < 60; i += 1) {
      rulerRect = await cdp.eval(`(() => {
        const r = document.querySelector('.kator-timeline-ruler__lane');
        const v = document.querySelector('video');
        if (!r || !v) return null;
        const b = r.getBoundingClientRect();
        return { left: b.left, top: b.top, width: b.width, height: b.height };
      })()`);
      if (rulerRect && rulerRect.width > 100) break;
      await sleep(250);
    }
    if (!rulerRect) throw new Error('Editor ruler or video did not mount');

    // Instrument non-no-op seeks, presented-frame latency (requestVideoFrameCallback), and media errors.
    await cdp.eval(`(() => {
      window.__katorBench = {
        videoMounts: document.querySelectorAll('video').length,
        currentTimeWrites: 0,
        nonNoOpSeeks: 0,
        noOpWrites: 0,
        canceledSeeks: 0,
        mediaErrors: 0,
        seekedCount: 0,
        presentedFrames: 0,
        overlayAppearances: 0,
        presentedLatenciesMs: [],
        seekedLatenciesMs: [],
        pendingSeekStart: 0,
        lastPresentedMediaTime: null,
      };
      const getActiveVideo = () =>
        document.querySelector('video:not([data-preview-preload="next"])');
      const origDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      if (origDesc && origDesc.set) {
        Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
          configurable: true,
          get: origDesc.get,
          set(val) {
            if (this !== getActiveVideo()) return origDesc.set.call(this, val);
            const prev = origDesc.get.call(this);
            window.__katorBench.currentTimeWrites += 1;
            if (Math.abs(val - prev) <= 0.015) {
              window.__katorBench.noOpWrites += 1;
            } else {
              if (window.__katorBench.pendingSeekStart > 0) {
                window.__katorBench.canceledSeeks += 1;
              }
              window.__katorBench.nonNoOpSeeks += 1;
              window.__katorBench.pendingSeekStart = performance.now();
            }
            return origDesc.set.call(this, val);
          },
        });
      }
      const hookVideo = (v) => {
        if (v.__benchHooked) return;
        v.__benchHooked = true;
        v.addEventListener('error', () => {
          if (v === getActiveVideo()) window.__katorBench.mediaErrors += 1;
        });
        v.addEventListener('seeked', () => {
          if (v !== getActiveVideo()) return;
          window.__katorBench.seekedCount += 1;
          const start = window.__katorBench.pendingSeekStart;
          if (start > 0) {
            const dt = performance.now() - start;
            if (dt >= 0 && dt < 10000) window.__katorBench.seekedLatenciesMs.push(dt);
          }
          if (typeof v.requestVideoFrameCallback === 'function') {
            v.requestVideoFrameCallback((_now, meta) => {
              if (v !== getActiveVideo()) return;
              window.__katorBench.presentedFrames += 1;
              window.__katorBench.lastPresentedMediaTime = Number(meta.mediaTime.toFixed(3));
              if (start > 0) {
                const dt = performance.now() - start;
                if (dt >= 0 && dt < 10000) window.__katorBench.presentedLatenciesMs.push(dt);
              }
              window.__katorBench.pendingSeekStart = 0;
            });
          } else {
            window.__katorBench.pendingSeekStart = 0;
          }
        });
      };
      document.querySelectorAll('video').forEach(hookVideo);
      const mo = new MutationObserver((muts) => {
        for (const m of muts) {
          for (const n of m.addedNodes) {
            if (n.nodeName === 'VIDEO') {
              window.__katorBench.videoMounts += 1;
              hookVideo(n);
            } else if (n.querySelectorAll) {
              if (n.getAttribute?.('data-contact-sheet-overlay') === 'true') {
                window.__katorBench.overlayAppearances += 1;
              }
              n.querySelectorAll('video').forEach((v) => {
                window.__katorBench.videoMounts += 1;
                hookVideo(v);
              });
            }
          }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
      return true;
    })()`);

    const rand = mulberry32(0x6a70_0001 + trialIndex);
    const y = Math.round(rulerRect.top + rulerRect.height / 2);
    const minX = Math.round(rulerRect.left + 20);
    const maxX = Math.round(rulerRect.left + Math.min(rulerRect.width - 20, 900));

    // Sample initial memory
    const initMem = sampleProcessTreeMemoryMb(chrome.pid);
    if (initMem) memSamples.push(initMem);

    // 1. Seeded cross-asset seeks
    for (let i = 0; i < SEEDED_SEEKS; i += 1) {
      const x = Math.round(minX + rand() * (maxX - minX));
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        clickCount: 1,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        clickCount: 1,
      });
      if (i % 50 === 0) {
        const m = sampleProcessTreeMemoryMb(chrome.pid);
        if (m) memSamples.push(m);
      }
      await sleep(15);
    }

    // 2. Continuous cross-asset dragging with direction reversals
    const startDrag = Date.now();
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: minX,
      y,
      button: 'left',
      clickCount: 1,
    });
    let step = 0;
    let lastMemSample = Date.now();
    while (Date.now() - startDrag < DRAG_SECONDS * 1000) {
      const phase = (step % 60) / 60;
      const tri = phase < 0.5 ? phase * 2 : (1 - phase) * 2;
      const x = Math.round(minX + tri * (maxX - minX));
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 1 });
      step += 1;
      if (Date.now() - lastMemSample >= 5000) {
        lastMemSample = Date.now();
        const m = sampleProcessTreeMemoryMb(chrome.pid);
        if (m) memSamples.push(m);
      }
      await sleep(16);
    }
    const finalX = Math.round(minX + 0.5 * (maxX - minX));
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: finalX,
      y,
      button: 'left',
      clickCount: 1,
    });
    await sleep(1500);

    const stats = await cdp.eval(`(() => {
      const v = document.querySelector('video:not([data-preview-preload="next"])');
      return {
        ...window.__katorBench,
        liveVideoCount: document.querySelectorAll('video').length,
        preloadAttr: v ? v.getAttribute('preload') : null,
        usingProxySrc: v ? String(v.getAttribute('src') || '').includes('/proxy?') : false,
        finalCurrentTime: v ? Number(v.currentTime.toFixed(3)) : null,
        finalReadyState: v ? v.readyState : null,
      };
    })()`);

    const finalMem = sampleProcessTreeMemoryMb(chrome.pid);
    if (finalMem) memSamples.push(finalMem);

    return {
      trial: trialIndex,
      browserCrashed,
      dragSeconds: DRAG_SECONDS,
      seededSeeks: SEEDED_SEEKS,
      dragMoves: step,
      videoMounts: stats.videoMounts,
      liveVideoCount: stats.liveVideoCount,
      preloadAttr: stats.preloadAttr,
      usingProxySrc: stats.usingProxySrc,
      overlayAppearances: stats.overlayAppearances,
      currentTimeWrites: stats.currentTimeWrites,
      nonNoOpSeeks: stats.nonNoOpSeeks,
      noOpWrites: stats.noOpWrites,
      canceledSeeks: stats.canceledSeeks,
      seekedCount: stats.seekedCount,
      presentedFrames: stats.presentedFrames,
      mediaErrors: stats.mediaErrors,
      seekedLatencyP50Ms: percentile(stats.seekedLatenciesMs, 50),
      seekedLatencyP95Ms: percentile(stats.seekedLatenciesMs, 95),
      presentedLatencyP50Ms: percentile(stats.presentedLatenciesMs, 50),
      presentedLatencyP95Ms: percentile(stats.presentedLatenciesMs, 95),
      finalCurrentTime: stats.finalCurrentTime,
      lastPresentedMediaTime: stats.lastPresentedMediaTime,
      finalReadyState: stats.finalReadyState,
      memSampleCount: memSamples.length,
      peakTotalChromeMb: memSamples.length ? Math.max(...memSamples.map((m) => m.totalMb)) : null,
      peakRendererMb: memSamples.length ? Math.max(...memSamples.map((m) => m.rendererMb)) : null,
      peakGpuProcessMb: memSamples.length ? Math.max(...memSamples.map((m) => m.gpuMb)) : null,
      finalTotalChromeMb: memSamples.length ? memSamples[memSamples.length - 1].totalMb : null,
    };
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    webServer.close();
    await sleep(500);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function main() {
  ensureFixtures(MEDIA_DIR);
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), `kator-bench-proj-${LABEL}-`));
  const katorJs = path.join(REPO_DIR, 'apps', 'server', 'dist', 'kator.js');
  const kator = spawn(
    process.execPath,
    [
      katorJs,
      projectDir,
      '--media',
      MEDIA_DIR,
      '--port',
      String(API_PORT),
      '--web-port',
      String(WEB_PORT),
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let connectionFile = null;
  const ready = new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Kator server startup timed out')), 15000);
    kator.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const m =
        buf.match(/Connection file:\s*(.+)/) ||
        buf.match(/KATOR_CONNECTION_FILE='([^']+)'/) ||
        buf.match(/KATOR_CONNECTION_FILE=(\S+)/);
      if (m) {
        connectionFile = m[1].trim();
        clearTimeout(timer);
        resolve();
      }
    });
    kator.stderr.on('data', (chunk) => {
      buf += chunk.toString('utf8');
    });
    kator.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Kator exited early (${code}): ${buf}`));
    });
  });

  try {
    await ready;
    const connectionPayload = JSON.parse(fs.readFileSync(connectionFile, 'utf8'));
    const results = [];
    for (let t = 1; t <= TRIALS; t += 1) {
      const r = await runTrial(t, connectionPayload);
      results.push(r);
      console.log(JSON.stringify(r));
    }
    if (OUT_FILE) {
      fs.writeFileSync(
        OUT_FILE,
        JSON.stringify({ label: LABEL, repoDir: REPO_DIR, results }, null, 2),
      );
    }
  } finally {
    kator.kill();
    await sleep(500);
    try {
      fs.rmSync(projectDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
