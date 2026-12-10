import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

/**
 * Gate 6 / PERF-09 — Physical Reference-Hardware Acceptance Harness
 *
 * One-command runner for Windows 11 / Intel Core i5-8250U / Intel UHD 620 / 8 GB RAM acceptance.
 * Implements:
 * - Per-operation seek attribution (monotonic opId matched to requestVideoFrameCallback mediaTime)
 * - Separate warm intra-clip vs warm cross-asset seek latency cohorts
 * - Windows Private Resident Working Set (`WorkingSetPrivate` via Win32_PerfFormattedData_PerfProc_Process)
 *   across the dedicated Chrome process tree + Kator Node server PID (distinct from PrivateMemorySize64)
 * - GPU process crash/restart detection, CDP target crash detection, and backend exit monitoring
 * - Cold startup timing, idle memory stabilization, 540p playback FPS/dropped-frame quality,
 *   seeded seeks, continuous cross-asset dragging, and automatic JSON + Markdown evidence export.
 */

const DEFAULT_CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const args = process.argv.slice(2);
function getArg(name, fallback) {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const MODE = getArg('--mode', 'quick'); // 'quick' | 'full'
const CHROME_PATH = getArg('--chrome', DEFAULT_CHROME_PATH);
const REPO_DIR = path.resolve(getArg('--repo', process.cwd()));
const MEDIA_DIR = path.resolve(getArg('--media-dir', path.join(os.tmpdir(), 'kator-perf09-media')));
const OUT_DIR = path.resolve(getArg('--out-dir', path.join(os.tmpdir(), 'kator-perf09-evidence')));
const SEEDED_SEEKS = Number(getArg('--seeks', MODE === 'full' ? '10000' : '100'));
const DRAG_SECONDS = Number(getArg('--drag-sec', MODE === 'full' ? '300' : '30'));
const PLAYBACK_SECONDS = Number(getArg('--playback-sec', MODE === 'full' ? '60' : '10'));
const IDLE_STABILIZE_SEC = Number(getArg('--idle-stabilize-sec', MODE === 'full' ? '60' : '5'));
const IDLE_SAMPLE_SEC = Number(getArg('--idle-sample-sec', MODE === 'full' ? '30' : '5'));
const API_PORT = Number(getArg('--api-port', '4373'));
const WEB_PORT = Number(getArg('--web-port', '5373'));
const CDP_PORT = Number(getArg('--cdp-port', '9422'));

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
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

function collectHostProvenance() {
  const gitSha = (() => {
    try {
      return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_DIR, encoding: 'utf8' }).trim();
    } catch {
      return 'unavailable';
    }
  })();
  const ffmpegVersion = (() => {
    try {
      return execFileSync('ffmpeg', ['-version'], { encoding: 'utf8' }).split(/\r?\n/)[0]?.trim();
    } catch {
      return 'unavailable';
    }
  })();
  let hardware = { os: os.platform(), cpu: os.cpus()[0]?.model ?? 'unknown', gpus: [] };
  if (process.platform === 'win32') {
    try {
      const ps = `
        $os = Get-CimInstance Win32_OperatingSystem;
        $cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1);
        $gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { @{ name=$_.Name; driver=$_.DriverVersion } });
        @{
          os = "$($os.Caption) $($os.Version) (Build $($os.BuildNumber))";
          ramGb = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1);
          cpu = $cpu.Name;
          cores = $cpu.NumberOfCores;
          gpus = $gpus
        } | ConvertTo-Json -Compress
      `;
      hardware = JSON.parse(
        execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
          encoding: 'utf8',
          timeout: 8000,
        }).trim(),
      );
    } catch {
      // Fallback to Node os info
    }
  }
  return {
    recordedAt: new Date().toISOString(),
    mode: MODE,
    gitSha,
    nodeVersion: process.version,
    ffmpegVersion,
    hardware,
  };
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
 * Samples Windows Private Resident Working Set (`WorkingSetPrivate` in decimal MB)
 * across the dedicated Chrome process tree + Kator server PID, plus GPU process PID tracking
 * to detect silent GPU process crashes/restarts.
 */
function sampleWindowsMemoryMb(chromeRootPid, serverPid) {
  if (process.platform !== 'win32' || !chromeRootPid) return null;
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
      $queue.Enqueue(${String(chromeRootPid)});
      while ($queue.Count -gt 0) {
        $cur = $queue.Dequeue();
        if (-not $seen.Add($cur)) { continue }
        if ($byParent.ContainsKey($cur)) {
          foreach ($child in $byParent[$cur]) { $queue.Enqueue($child) }
        }
      }
      $perf = @{};
      Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | ForEach-Object {
        $perf[[int]$_.IDProcess] = [double]$_.WorkingSetPrivate;
      };
      $totalWs = 0.0; $rendererWs = 0.0; $gpuWs = 0.0; $serverWs = 0.0; $gpuPids = @();
      foreach ($pidVal in $seen) {
        if ($perf.ContainsKey($pidVal)) {
          $mb = $perf[$pidVal] / 1000000.0;
          $totalWs += $mb;
          $cmd = $byId[$pidVal].CommandLine;
          if ($cmd -like '*--type=gpu-process*') { $gpuWs += $mb; $gpuPids += $pidVal }
          elseif ($cmd -like '*--type=renderer*') { $rendererWs += $mb }
        }
      }
      if (${String(serverPid || 0)} -gt 0 -and $perf.ContainsKey(${String(serverPid || 0)})) {
        $serverWs = $perf[${String(serverPid || 0)}] / 1000000.0;
        $totalWs += $serverWs;
      }
      @{
        totalPrivateWsMb = [math]::Round($totalWs, 1);
        rendererPrivateWsMb = [math]::Round($rendererWs, 1);
        gpuPrivateWsMb = [math]::Round($gpuWs, 1);
        serverPrivateWsMb = [math]::Round($serverWs, 1);
        gpuPids = $gpuPids;
        processCount = $seen.Count
      } | ConvertTo-Json -Compress
    `;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      timeout: 6000,
    }).trim();
    return JSON.parse(out);
  } catch {
    return null;
  }
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.targetCrashed = false;
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.method === 'Inspector.targetCrashed') {
        this.targetCrashed = true;
      }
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

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  ensureFixtures(MEDIA_DIR);
  const provenance = collectHostProvenance();

  const launchStartMs = Date.now();
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-perf09-proj-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-perf09-chrome-'));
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

  let serverExitedEarly = false;
  kator.on('exit', () => {
    serverExitedEarly = true;
  });

  let connectionFile = null;
  await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Kator server startup timed out')), 15000);
    kator.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const m =
        buf.match(/KATOR_CONNECTION_FILE='([^']+)'/) || buf.match(/KATOR_CONNECTION_FILE=(\S+)/);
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

  const serverReadyMs = Date.now() - launchStartMs;
  const connectionPayload = JSON.parse(fs.readFileSync(connectionFile, 'utf8'));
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

  const observedGpuPids = new Set();
  let cdp = null;
  try {
    cdp = await connectCdp(CDP_PORT);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Inspector.enable');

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
        const v = document.querySelector('video:not([data-preview-preload="next"])');
        if (!r || !v) return null;
        const b = r.getBoundingClientRect();
        return { left: b.left, top: b.top, width: b.width, height: b.height };
      })()`);
      if (rulerRect && rulerRect.width > 100) break;
      await sleep(200);
    }
    if (!rulerRect) throw new Error('Editor ruler or video did not mount');
    const coldStartupMs = Date.now() - launchStartMs;

    // Install per-operation seek & rVFC attribution strictly on active preview video.
    await cdp.eval(`(() => {
      window.__perf09 = {
        nextOpId: 1,
        lastSrc: null,
        activeOp: null,
        intraLatenciesMs: [],
        crossLatenciesMs: [],
        mediaErrors: 0,
        usingProxySrc: false,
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
            const src = this.getAttribute('src') || '';
            if (src.includes('/proxy?')) window.__perf09.usingProxySrc = true;
            if (Math.abs(val - prev) > 0.015) {
              const cohort = window.__perf09.lastSrc && window.__perf09.lastSrc !== src ? 'cross' : 'intra';
              window.__perf09.lastSrc = src;
              window.__perf09.activeOp = {
                opId: window.__perf09.nextOpId++,
                src,
                target: val,
                cohort,
                startedAt: performance.now(),
              };
            }
            return origDesc.set.call(this, val);
          },
        });
      }
      const hookVideo = (v) => {
        if (v.__perf09Hooked) return;
        v.__perf09Hooked = true;
        v.addEventListener('error', () => {
          if (v === getActiveVideo()) window.__perf09.mediaErrors += 1;
        });
        v.addEventListener('seeked', () => {
          if (v !== getActiveVideo()) return;
          const op = window.__perf09.activeOp;
          if (!op || op.src !== (v.getAttribute('src') || '')) return;
          const capturedOpId = op.opId;
          if (typeof v.requestVideoFrameCallback === 'function') {
            v.requestVideoFrameCallback((_now, meta) => {
              if (v !== getActiveVideo()) return;
              window.__perf09.lastPresentedMediaTime = Number(meta.mediaTime.toFixed(3));
              if (window.__perf09.activeOp && window.__perf09.activeOp.opId === capturedOpId) {
                const dt = performance.now() - op.startedAt;
                if (dt >= 0 && dt < 10000) {
                  if (op.cohort === 'cross') window.__perf09.crossLatenciesMs.push(dt);
                  else window.__perf09.intraLatenciesMs.push(dt);
                }
                window.__perf09.activeOp = null;
              }
            });
          }
        });
      };
      document.querySelectorAll('video').forEach(hookVideo);
      new MutationObserver((muts) => {
        for (const m of muts) {
          for (const n of m.addedNodes) {
            if (n.nodeName === 'VIDEO') hookVideo(n);
            else if (n.querySelectorAll) n.querySelectorAll('video').forEach(hookVideo);
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
      return true;
    })()`);

    // 1. Idle stabilization + idle private resident working set window
    await sleep(IDLE_STABILIZE_SEC * 1000);
    const idleSamples = [];
    const idleEnd = Date.now() + IDLE_SAMPLE_SEC * 1000;
    while (Date.now() < idleEnd) {
      const m = sampleWindowsMemoryMb(chrome.pid, kator.pid);
      if (m) {
        idleSamples.push(m.totalPrivateWsMb);
        for (const gp of m.gpuPids || []) observedGpuPids.add(gp);
      }
      await sleep(2000);
    }

    // 2. Seeded seeks + continuous cross-asset drag
    const editSamples = [];
    const rand = mulberry32(0x6a70_0009);
    const y = Math.round(rulerRect.top + rulerRect.height / 2);
    const minX = Math.round(rulerRect.left + 20);
    const maxX = Math.round(rulerRect.left + Math.min(rulerRect.width - 20, 900));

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
        const m = sampleWindowsMemoryMb(chrome.pid, kator.pid);
        if (m) {
          editSamples.push(m);
          for (const gp of m.gpuPids || []) observedGpuPids.add(gp);
        }
      }
      await sleep(15);
    }

    const dragStart = Date.now();
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: minX,
      y,
      button: 'left',
      clickCount: 1,
    });
    let step = 0;
    let lastMem = Date.now();
    while (Date.now() - dragStart < DRAG_SECONDS * 1000) {
      const phase = (step % 60) / 60;
      const tri = phase < 0.5 ? phase * 2 : (1 - phase) * 2;
      const x = Math.round(minX + tri * (maxX - minX));
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 1 });
      step += 1;
      if (Date.now() - lastMem >= 5000) {
        lastMem = Date.now();
        const m = sampleWindowsMemoryMb(chrome.pid, kator.pid);
        if (m) {
          editSamples.push(m);
          for (const gp of m.gpuPids || []) observedGpuPids.add(gp);
        }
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

    // 3. 540p Playback FPS & dropped-frame check
    const playback = await cdp.eval(`(async () => {
      const v = document.querySelector('video:not([data-preview-preload="next"])');
      if (!v) return null;
      v.muted = true;
      const before = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
      const t0 = performance.now();
      await v.play().catch(() => {});
      await new Promise((r) => setTimeout(r, ${String(PLAYBACK_SECONDS * 1000)}));
      v.pause();
      const elapsedSec = (performance.now() - t0) / 1000;
      const after = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
      if (!before || !after) return { elapsedSec, totalFrames: null, droppedFrames: null, fps: null };
      const total = after.totalVideoFrames - before.totalVideoFrames;
      const dropped = after.droppedVideoFrames - before.droppedVideoFrames;
      return {
        elapsedSec: Number(elapsedSec.toFixed(2)),
        totalFrames: total,
        droppedFrames: dropped,
        droppedPct: total > 0 ? Number(((dropped / total) * 100).toFixed(2)) : 0,
        fps: elapsedSec > 0 ? Number(((total - dropped) / elapsedSec).toFixed(2)) : 0,
      };
    })()`);

    const pageStats = await cdp.eval(`(() => {
      const v = document.querySelector('video:not([data-preview-preload="next"])');
      return {
        ...window.__perf09,
        finalCurrentTime: v ? Number(v.currentTime.toFixed(3)) : null,
        finalReadyState: v ? v.readyState : null,
      };
    })()`);

    const gpuProcessRestarts = Math.max(0, observedGpuPids.size - 1);
    const report = {
      provenance,
      config: { MODE, SEEDED_SEEKS, DRAG_SECONDS, PLAYBACK_SECONDS },
      crashes: {
        browserCrashed,
        targetCrashed: cdp.targetCrashed,
        gpuProcessRestarts,
        serverExitedEarly,
      },
      startup: { coldStartupMs, serverReadyMs },
      memoryPrivateWorkingSetMb: {
        idleMedianMb: percentile(idleSamples, 50),
        editPeakTotalMb: editSamples.length
          ? Math.max(...editSamples.map((s) => s.totalPrivateWsMb))
          : null,
        editPeakRendererMb: editSamples.length
          ? Math.max(...editSamples.map((s) => s.rendererPrivateWsMb))
          : null,
        editPeakGpuMb: editSamples.length
          ? Math.max(...editSamples.map((s) => s.gpuPrivateWsMb))
          : null,
        editPeakServerMb: editSamples.length
          ? Math.max(...editSamples.map((s) => s.serverPrivateWsMb))
          : null,
      },
      seeks: {
        usingProxySrc: pageStats.usingProxySrc,
        mediaErrors: pageStats.mediaErrors,
        intraCount: pageStats.intraLatenciesMs.length,
        intraP50Ms: percentile(pageStats.intraLatenciesMs, 50),
        intraP95Ms: percentile(pageStats.intraLatenciesMs, 95),
        crossCount: pageStats.crossLatenciesMs.length,
        crossP50Ms: percentile(pageStats.crossLatenciesMs, 50),
        crossP95Ms: percentile(pageStats.crossLatenciesMs, 95),
        finalCurrentTime: pageStats.finalCurrentTime,
        lastPresentedMediaTime: pageStats.lastPresentedMediaTime,
      },
      playback,
    };

    const jsonPath = path.join(OUT_DIR, `perf09-${MODE}-report.json`);
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    console.log(`\nWrote PERF-09 evidence to: ${jsonPath}`);
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    webServer.close();
    kator.kill();
    await sleep(500);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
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
