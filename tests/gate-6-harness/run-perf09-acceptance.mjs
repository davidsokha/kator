import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

/**
 * Gate 6 / PERF-09 — Physical Reference-Hardware Acceptance Harness
 *
 * Reconciled against integrated main (PR #31, #49, #50, #51).
 * Covers:
 * - Repeated cold-startup timing (median <= 2,000 ms)
 * - Private resident memory accounting (Win32 WorkingSetPrivate / Linux smaps_rollup)
 *   across Chrome process tree + Kator server PID (idle <= 300 MB, editing peak <= 1,024 MB)
 * - Playhead UI feedback latency (p95 <= 33 ms)
 * - Per-operation presented-frame seek attribution (opId -> seeked -> requestVideoFrameCallback)
 *   with warm/cold separation (warm intra <= 250 ms, warm cross <= 500 ms, stuck seeks = 0)
 * - Seeded seeks (10,000 in full) and continuous cross-asset scrubbing (300 s in full)
 * - Editor-driven 540p/30fps playback (fps >= 29, dropped <= 1%) + sustained multi-layer
 *   synchronization (v2, a1, a2 drift < 60 ms vs primary v1)
 * - Repeated project open/close lifecycle recovery + 2-hour endurance mode
 * - Explicit PASS / FAIL / UNAVAILABLE reporting + complete hardware provenance
 */

const DEFAULT_CHROME_PATH =
  process.platform === 'win32'
    ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    : 'google-chrome';

const args = process.argv.slice(2);
function getArg(name, fallback) {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const MODE = getArg('--mode', 'quick'); // 'quick' | 'full' | 'endurance'
if (!['quick', 'full', 'endurance'].includes(MODE)) {
  throw new Error(`Invalid --mode "${MODE}" (expected quick | full | endurance)`);
}

const CHROME_PATH = getArg('--chrome', DEFAULT_CHROME_PATH);
const REPO_DIR = path.resolve(getArg('--repo', process.cwd()));
const MEDIA_DIR = path.resolve(getArg('--media-dir', path.join(os.tmpdir(), 'kator-perf09-media')));
const OUT_DIR = path.resolve(getArg('--out-dir', path.join(os.tmpdir(), 'kator-perf09-evidence')));
const SEEDED_SEEKS = Number(getArg('--seeks', MODE === 'quick' ? '100' : '10000'));
const DRAG_SECONDS = Number(getArg('--drag-sec', MODE === 'quick' ? '20' : '300'));
const PLAYBACK_SECONDS = Number(getArg('--playback-sec', MODE === 'quick' ? '8' : '60'));
const IDLE_STABILIZE_SEC = Number(getArg('--idle-stabilize-sec', MODE === 'quick' ? '3' : '60'));
const IDLE_SAMPLE_SEC = Number(getArg('--idle-sample-sec', MODE === 'quick' ? '4' : '30'));
const STARTUP_RUNS = Number(getArg('--startup-runs', MODE === 'quick' ? '1' : '3'));
const LIFECYCLE_CYCLES = Number(getArg('--lifecycle-cycles', MODE === 'quick' ? '1' : '3'));
const ENDURANCE_SECONDS = Number(getArg('--endurance-sec', MODE === 'endurance' ? '7200' : '0'));
const API_PORT = Number(getArg('--api-port', '4373'));
const WEB_PORT = Number(getArg('--web-port', '5373'));
const CDP_PORT = Number(getArg('--cdp-port', '9422'));
const HEADLESS =
  args.includes('--headless') || (process.platform === 'linux' && !process.env.DISPLAY);

const THRESHOLDS = {
  coldStartupMedianMs: 2000,
  idleMemoryMb: 300,
  editPeakMemoryMb: 1024,
  playheadFeedbackP95Ms: 33,
  warmIntraSeekP95Ms: 250,
  warmCrossSeekP95Ms: 500,
  playbackMinFps: 29,
  playbackMaxDroppedPct: 1,
  syncMaxAbsDriftMs: 60,
  minWarmIntraSamples: MODE === 'quick' ? 5 : 20,
  minWarmCrossSamples: MODE === 'quick' ? 1 : 5,
  minPlayheadSamples: MODE === 'quick' ? 5 : 20,
  minSyncSamples: MODE === 'quick' ? 5 : 20,
};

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
  let hardware = {
    os: `${os.platform()} ${os.release()}`,
    ramGb: Number((os.totalmem() / 1e9).toFixed(1)),
    cpu: os.cpus()[0]?.model ?? 'unknown',
    cores: os.cpus().length,
    gpus: [],
  };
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
      // Keep Node os fallback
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
    { name: 'clip-1.mp4', vsrc: 'testsrc2=duration=10:size=960x540:rate=30', freq: 440 },
    { name: 'clip-2.mp4', vsrc: 'smptebars=duration=10:size=960x540:rate=30', freq: 554 },
    { name: 'clip-3.mp4', vsrc: 'testsrc=duration=10:size=960x540:rate=30', freq: 659 },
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
        '60',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        outPath,
      ],
      { stdio: 'pipe' },
    );
  }
  for (const [name, freq] of [
    ['tone-440.wav', 440],
    ['tone-880.wav', 880],
  ]) {
    const extraAudio = path.join(mediaDir, name);
    if (!fs.existsSync(extraAudio) || fs.statSync(extraAudio).size < 10_000) {
      execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          `sine=frequency=${String(freq)}:duration=10`,
          extraAudio,
        ],
        { stdio: 'pipe' },
      );
    }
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

function startStaticWebServer(distDir, connectionRef, port) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/__kator-dev-server/connection.json') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(connectionRef.current));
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

function sampleLinuxMemoryMb(chromeRootPid, serverPid) {
  try {
    const psOut = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], {
      encoding: 'utf8',
      timeout: 3000,
    });
    const byParent = new Map();
    const argsByPid = new Map();
    for (const line of psOut.split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!m) continue;
      const pid = Number(m[1]);
      const ppid = Number(m[2]);
      argsByPid.set(pid, m[3]);
      if (!byParent.has(ppid)) byParent.set(ppid, []);
      byParent.get(ppid).push(pid);
    }
    const queue = [chromeRootPid];
    const seen = new Set();
    while (queue.length > 0) {
      const cur = queue.shift();
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const child of byParent.get(cur) ?? []) queue.push(child);
    }
    const readPrivateMb = (pid) => {
      try {
        const txt = fs.readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8');
        const clean = Number(txt.match(/^Private_Clean:\s+(\d+)/m)?.[1] ?? 0);
        const dirty = Number(txt.match(/^Private_Dirty:\s+(\d+)/m)?.[1] ?? 0);
        return (clean + dirty) / 1024;
      } catch {
        return null;
      }
    };
    let total = 0;
    let renderer = 0;
    let gpu = 0;
    const gpuPids = [];
    let readAny = false;
    for (const pid of seen) {
      const mb = readPrivateMb(pid);
      if (mb === null) continue;
      readAny = true;
      total += mb;
      const cmd = argsByPid.get(pid) ?? '';
      if (cmd.includes('--type=gpu-process')) {
        gpu += mb;
        gpuPids.push(pid);
      } else if (cmd.includes('--type=renderer')) {
        renderer += mb;
      }
    }
    let serverMb = 0;
    if (serverPid) {
      const mb = readPrivateMb(serverPid);
      if (mb !== null) {
        readAny = true;
        serverMb = mb;
        total += mb;
      }
    }
    if (!readAny) return null;
    return {
      source: 'linux_proc_smaps_rollup',
      totalPrivateWsMb: Number(total.toFixed(1)),
      rendererPrivateWsMb: Number(renderer.toFixed(1)),
      gpuPrivateWsMb: Number(gpu.toFixed(1)),
      serverPrivateWsMb: Number(serverMb.toFixed(1)),
      gpuPids,
      processCount: seen.size,
    };
  } catch {
    return null;
  }
}

/**
 * Samples Private Resident Memory across Chrome process tree + Kator server PID.
 */
function samplePrivateMemoryMb(chromeRootPid, serverPid) {
  if (!chromeRootPid) return null;
  if (process.platform === 'linux') return sampleLinuxMemoryMb(chromeRootPid, serverPid);
  if (process.platform !== 'win32') return null;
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
        source = 'win32_WorkingSetPrivate';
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

async function startKatorServer(katorArgs) {
  const katorJs = path.join(REPO_DIR, 'apps', 'server', 'dist', 'kator.js');
  const kator = spawn(process.execPath, [katorJs, ...katorArgs], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let exitedEarly = false;
  kator.on('exit', () => {
    exitedEarly = true;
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

  const connectionPayload = JSON.parse(fs.readFileSync(connectionFile, 'utf8'));
  return {
    proc: kator,
    connectionPayload,
    hasExitedEarly: () => exitedEarly,
  };
}

async function stopProcess(proc) {
  if (!proc || proc.exitCode !== null) return;
  proc.kill('SIGTERM');
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

async function apiJson(conn, pathSuffix, init = {}) {
  const res = await fetch(
    `${conn.serverUrl}/api/projects/${encodeURIComponent(conn.projectId)}${pathSuffix}`,
    {
      ...init,
      headers: {
        authorization: `Bearer ${conn.token}`,
        'content-type': 'application/json',
        ...(init.headers ?? {}),
      },
    },
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitForEditorReady(cdp, connectionPayload) {
  await sleep(400);
  await cdp.eval(`(() => {
    const conn = ${JSON.stringify(connectionPayload)};
    const inputs = Array.from(document.querySelectorAll('input'));
    if (inputs.length >= 3) {
      const setNative = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const urlInput = inputs.find((i) => (i.value || '').includes('127.0.0.1') || (i.placeholder || '').includes('http'));
      const projInput = inputs.find((i) => (i.placeholder || '').toLowerCase().includes('proj') || i.name === 'projectId' || i.id?.includes('project'));
      const tokInput = inputs.find((i) => i.type === 'password' || (i.placeholder || '').toLowerCase().includes('token'));
      if (urlInput) setNative(urlInput, conn.serverUrl);
      if (projInput) setNative(projInput, conn.projectId);
      if (tokInput) setNative(tokInput, conn.token);
      const btn = Array.from(document.querySelectorAll('button')).find((b) => /connect|refresh/i.test(b.textContent || ''));
      if (btn) btn.click();
    }
    return true;
  })()`);

  for (let i = 0; i < 75; i += 1) {
    const rect = await cdp.eval(`(() => {
      const r = document.querySelector('.kator-timeline-ruler__lane');
      const v = document.querySelector('video.kator-preview-video');
      if (!r || !v) return null;
      const b = r.getBoundingClientRect();
      return { left: b.left, top: b.top, width: b.width, height: b.height };
    })()`);
    if (rect && rect.width > 100) return rect;
    await sleep(200);
  }
  throw new Error('Editor ruler or primary video did not mount');
}

async function installTelemetryHooks(cdp) {
  await cdp.eval(`(() => {
    if (window.__perf09Installed) return true;
    window.__perf09Installed = true;
    window.__perf09 = {
      nextOpId: 1,
      lastSrc: null,
      seenSrcs: new Set(),
      activeOp: null,
      coldSeekLatenciesMs: [],
      warmIntraLatenciesMs: [],
      warmCrossLatenciesMs: [],
      presentedFrameErrorsSec: [],
      playheadFeedbackMs: [],
      pendingPlayheadStart: null,
      stuckSeeks: 0,
      mediaErrors: 0,
      usingProxySrc: false,
      lastPresentedMediaTime: null,
    };

    const getPrimaryVideo = () => document.querySelector('video.kator-preview-video');

    // Playhead feedback observer (input timestamp -> timeline playhead DOM/aria update)
    const observePlayhead = () => {
      const cap = document.querySelector('.kator-timeline-playhead-cap, .kator-timeline-playhead');
      const lane = document.querySelector('.kator-timeline-ruler__lane');
      const targets = [cap, lane].filter(Boolean);
      for (const target of targets) {
        if (target.__perf09Observed) continue;
        target.__perf09Observed = true;
        const obs = new MutationObserver(() => {
          const startedAt = window.__perf09.pendingPlayheadStart;
          if (startedAt === null) return;
          window.__perf09.pendingPlayheadStart = null;
          requestAnimationFrame(() => {
            window.__perf09.playheadFeedbackMs.push(performance.now() - startedAt);
          });
        });
        obs.observe(target, { attributes: true, attributeFilter: ['style', 'aria-valuenow', 'data-scrubbing'] });
      }
    };
    observePlayhead();

    const origDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    if (origDesc && origDesc.set) {
      Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
        configurable: true,
        get: origDesc.get,
        set(val) {
          if (this !== getPrimaryVideo()) return origDesc.set.call(this, val);
          const prev = origDesc.get.call(this);
          const src = this.getAttribute('src') || '';
          if (src.includes('/proxy?')) window.__perf09.usingProxySrc = true;
          if (Math.abs(val - prev) > 0.015) {
            const isWarm = window.__perf09.seenSrcs.has(src);
            const cohort = !isWarm
              ? 'cold'
              : window.__perf09.lastSrc && window.__perf09.lastSrc !== src
                ? 'cross'
                : 'intra';
            window.__perf09.seenSrcs.add(src);
            window.__perf09.lastSrc = src;
            const capturedOpId = window.__perf09.nextOpId++;
            const op = {
              opId: capturedOpId,
              src,
              target: val,
              cohort,
              startedAt: performance.now(),
            };
            window.__perf09.activeOp = op;
            const res = origDesc.set.call(this, val);
            if (typeof this.requestVideoFrameCallback === 'function') {
              const videoEl = this;
              const onPresented = (_now, meta) => {
                if (videoEl !== getPrimaryVideo()) return;
                if (!window.__perf09.activeOp || window.__perf09.activeOp.opId !== capturedOpId) return;
                if (videoEl.seeking) {
                  videoEl.requestVideoFrameCallback(onPresented);
                  return;
                }
                window.__perf09.lastPresentedMediaTime = Number(meta.mediaTime.toFixed(3));
                const dt = performance.now() - op.startedAt;
                if (dt >= 0 && dt < 10000) {
                  if (op.cohort === 'cold') window.__perf09.coldSeekLatenciesMs.push(dt);
                  else if (op.cohort === 'cross') window.__perf09.warmCrossLatenciesMs.push(dt);
                  else window.__perf09.warmIntraLatenciesMs.push(dt);
                  window.__perf09.presentedFrameErrorsSec.push(Math.abs(meta.mediaTime - op.target));
                }
                window.__perf09.activeOp = null;
              };
              videoEl.requestVideoFrameCallback(onPresented);
            }
            return res;
          }
          return origDesc.set.call(this, val);
        },
      });
    }

    const hookVideo = (v) => {
      if (v.__perf09Hooked) return;
      v.__perf09Hooked = true;
      v.addEventListener('error', () => {
        if (v === getPrimaryVideo()) window.__perf09.mediaErrors += 1;
      });
    };

    document.querySelectorAll('video').forEach(hookVideo);
    new MutationObserver((muts) => {
      observePlayhead();
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n.nodeName === 'VIDEO') hookVideo(n);
          else if (n.querySelectorAll) n.querySelectorAll('video').forEach(hookVideo);
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
    return true;
  })()`);
}

async function seedMultiTrackComposition(conn) {
  const snapRes = await apiJson(conn, '');
  if (snapRes.status !== 200) throw new Error(`Snapshot failed: ${snapRes.status}`);
  const snap = snapRes.body;
  const assets = snap.metadata?.assets ?? [];
  const clip1 = assets.find((a) => a.aliasPath.endsWith('clip-1.mp4'));
  const clip2 = assets.find((a) => a.aliasPath.endsWith('clip-2.mp4'));
  const clip3 = assets.find((a) => a.aliasPath.endsWith('clip-3.mp4'));
  const audio1 = assets.find((a) => a.aliasPath.endsWith('tone-440.wav'));
  const audio2 = assets.find((a) => a.aliasPath.endsWith('tone-880.wav'));
  if (!clip1 || !clip2 || !clip3 || !audio1 || !audio2) {
    throw new Error('Missing expected PERF-09 media assets in project snapshot');
  }
  const at = (frames) => ({ ticks: String(frames), rateNumerator: 30, rateDenominator: 1 });
  const removeCmds = (snap.document?.tracks ?? []).flatMap((tr) =>
    (tr.clips ?? []).map((c) => ({ kind: 'removeClip', clipId: c.id })),
  );
  const editRes = await apiJson(conn, '/commands', {
    method: 'POST',
    body: JSON.stringify({
      projectId: conn.projectId,
      baseRevision: snap.metadata.activeRevision,
      requestId: `perf09-${String(Date.now())}`,
      actor: 'human',
      commands: [
        ...removeCmds,
        { kind: 'setStage', width: 960, height: 540 },
        {
          kind: 'insertClip',
          clipId: 'p09-v1-a',
          mediaId: clip1.assetId,
          trackId: 'v1',
          at: at(0),
          sourceIn: at(0),
          sourceOut: at(300),
        },
        {
          kind: 'insertClip',
          clipId: 'p09-v1-b',
          mediaId: clip2.assetId,
          trackId: 'v1',
          at: at(300),
          sourceIn: at(0),
          sourceOut: at(300),
        },
        {
          kind: 'insertClip',
          clipId: 'p09-v1-c',
          mediaId: clip3.assetId,
          trackId: 'v1',
          at: at(600),
          sourceIn: at(0),
          sourceOut: at(300),
        },
        {
          kind: 'insertClip',
          clipId: 'p09-v2',
          mediaId: clip2.assetId,
          trackId: 'v2',
          at: at(0),
          sourceIn: at(0),
          sourceOut: at(300),
        },
        {
          kind: 'insertClip',
          clipId: 'p09-a1',
          mediaId: audio1.assetId,
          trackId: 'a1',
          at: at(0),
          sourceIn: at(0),
          sourceOut: at(300),
        },
        {
          kind: 'insertClip',
          clipId: 'p09-a2',
          mediaId: audio2.assetId,
          trackId: 'a2',
          at: at(0),
          sourceIn: at(0),
          sourceOut: at(300),
        },
      ],
    }),
  });
  if (editRes.status !== 200) {
    throw new Error(
      `Failed to seed multi-track PERF-09 composition: ${editRes.status} ${JSON.stringify(editRes.body)}`,
    );
  }
}

async function runPlaybackAndSyncCheck(cdp, durationSec) {
  await cdp.eval(`(() => {
    const jump = document.querySelector('button[aria-label="Jump to start"]');
    if (jump) jump.click();
    return true;
  })()`);
  await sleep(500);

  const started = await cdp.eval(`(() => {
    const btn = document.querySelector('button[aria-label="Play preview"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!started) throw new Error('Play preview button not found');

  const before = await cdp.eval(`(() => {
    const v = document.querySelector('video.kator-preview-video');
    if (!v || !v.getVideoPlaybackQuality) return null;
    const q = v.getVideoPlaybackQuality();
    return { t: performance.now(), total: q.totalVideoFrames, dropped: q.droppedVideoFrames };
  })()`);

  const syncDriftsMs = [];
  let skippedFollowerSamples = 0;
  const endMs = Date.now() + durationSec * 1000;
  while (Date.now() < endMs) {
    await sleep(250);
    const sample = await cdp.eval(`(() => {
      const master = document.querySelector('video.kator-preview-video');
      if (!master || master.paused || master.readyState < 2) return null;
      const t = master.currentTime;
      if (t < 0.6 || t > 9.5) return { settle: true };
      const overlays = Array.from(document.querySelectorAll('video[data-preview-layer="overlay"]'));
      const audios = Array.from(document.querySelectorAll('.kator-preview-stage audio'));
      const followers = [...overlays, ...audios];
      if (followers.length === 0) return { missingFollowers: true };
      const drifts = [];
      let skipped = 0;
      for (const f of followers) {
        if (f.paused || f.readyState < 2) skipped += 1;
        else drifts.push(Math.abs(f.currentTime - t) * 1000);
      }
      return { drifts, skipped };
    })()`);
    if (sample && !sample.settle) {
      if (sample.missingFollowers) skippedFollowerSamples += 1;
      else {
        skippedFollowerSamples += sample.skipped;
        syncDriftsMs.push(...sample.drifts);
      }
    }
  }

  const after = await cdp.eval(`(() => {
    const v = document.querySelector('video.kator-preview-video');
    const q = v && v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
    const pauseBtn = document.querySelector('button[aria-label="Pause preview"]');
    if (pauseBtn) pauseBtn.click();
    return q ? { t: performance.now(), total: q.totalVideoFrames, dropped: q.droppedVideoFrames } : null;
  })()`);

  let playback = {
    elapsedSec: durationSec,
    totalFrames: null,
    droppedFrames: null,
    droppedPct: null,
    fps: null,
  };
  if (before && after) {
    const elapsedSec = (after.t - before.t) / 1000;
    const total = after.total - before.total;
    const dropped = after.dropped - before.dropped;
    playback = {
      elapsedSec: Number(elapsedSec.toFixed(2)),
      totalFrames: total,
      droppedFrames: dropped,
      droppedPct: total > 0 ? Number(((dropped / total) * 100).toFixed(2)) : 0,
      fps: elapsedSec > 0 ? Number(((total - dropped) / elapsedSec).toFixed(2)) : 0,
    };
  }
  return {
    playback,
    sync: {
      sampleCount: syncDriftsMs.length,
      skippedFollowerSamples,
      maxAbsDriftMs: syncDriftsMs.length ? Number(Math.max(...syncDriftsMs).toFixed(2)) : null,
      p95DriftMs: percentile(syncDriftsMs, 95),
    },
  };
}

function evaluateChecks(report) {
  const checks = {};
  const evalMax = (actual, limit, countOk = true) => {
    if (actual === null || actual === undefined || !countOk) return 'UNAVAILABLE';
    return actual <= limit ? 'PASS' : 'FAIL';
  };
  const evalMin = (actual, limit, countOk = true) => {
    if (actual === null || actual === undefined || !countOk) return 'UNAVAILABLE';
    return actual >= limit ? 'PASS' : 'FAIL';
  };

  checks.coldStartupMedianMs = evalMax(
    report.startup.coldStartupMedianMs,
    THRESHOLDS.coldStartupMedianMs,
  );
  checks.idleMemoryMb = evalMax(
    report.memoryPrivateWorkingSetMb.idleMedianMb,
    THRESHOLDS.idleMemoryMb,
  );
  checks.editPeakMemoryMb = evalMax(
    report.memoryPrivateWorkingSetMb.editPeakTotalMb,
    THRESHOLDS.editPeakMemoryMb,
  );
  checks.playheadFeedbackP95Ms = evalMax(
    report.seeks.playheadFeedbackP95Ms,
    THRESHOLDS.playheadFeedbackP95Ms,
    report.seeks.playheadFeedbackCount >= THRESHOLDS.minPlayheadSamples,
  );
  checks.warmIntraSeekP95Ms = evalMax(
    report.seeks.warmIntraP95Ms,
    THRESHOLDS.warmIntraSeekP95Ms,
    report.seeks.warmIntraCount >= THRESHOLDS.minWarmIntraSamples,
  );
  checks.warmCrossSeekP95Ms = evalMax(
    report.seeks.warmCrossP95Ms,
    THRESHOLDS.warmCrossSeekP95Ms,
    report.seeks.warmCrossCount >= THRESHOLDS.minWarmCrossSamples,
  );
  checks.playbackFps = evalMin(report.playback.fps, THRESHOLDS.playbackMinFps);
  checks.playbackDroppedPct = evalMax(report.playback.droppedPct, THRESHOLDS.playbackMaxDroppedPct);
  checks.syncMaxAbsDriftMs =
    report.sync.skippedFollowerSamples > 0
      ? 'FAIL'
      : evalMax(
          report.sync.maxAbsDriftMs,
          THRESHOLDS.syncMaxAbsDriftMs,
          report.sync.sampleCount >= THRESHOLDS.minSyncSamples,
        );
  checks.zeroCrashesAndStuckSeeks =
    report.crashes.browserCrashed ||
    report.crashes.targetCrashed ||
    report.crashes.gpuProcessRestarts > 0 ||
    report.crashes.serverExitedEarly ||
    report.seeks.stuckSeeks > 0
      ? 'FAIL'
      : 'PASS';
  checks.lifecycleRecovery =
    report.lifecycleRecovery.cyclesCompleted === LIFECYCLE_CYCLES &&
    report.lifecycleRecovery.failures === 0
      ? 'PASS'
      : 'FAIL';

  const statuses = Object.values(checks);
  const overall = statuses.includes('FAIL')
    ? 'FAIL'
    : MODE !== 'quick' && statuses.includes('UNAVAILABLE')
      ? 'FAIL'
      : statuses.includes('UNAVAILABLE')
        ? 'INCOMPLETE'
        : 'PASS';

  return { checks, overall };
}

function renderMarkdownReport(report) {
  const rows = Object.entries(report.evaluation.checks)
    .map(([k, v]) => `| \`${k}\` | **${v}** |`)
    .join('\n');
  return `# Gate 6 / PERF-09 Acceptance Report (${report.provenance.mode})

- **Recorded At:** ${report.provenance.recordedAt}
- **Git SHA:** \`${report.provenance.gitSha}\`
- **OS / CPU / RAM:** ${report.provenance.hardware.os} / ${report.provenance.hardware.cpu} / ${report.provenance.hardware.ramGb} GB
- **Overall Result:** **${report.evaluation.overall}**

| Check | Status |
| --- | --- |
${rows}
`;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  ensureFixtures(MEDIA_DIR);
  const provenance = collectHostProvenance();

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-perf09-proj-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-perf09-chrome-'));
  const connectionRef = { current: null };
  const webServer = await startStaticWebServer(
    path.join(REPO_DIR, 'apps', 'web', 'dist'),
    connectionRef,
    WEB_PORT,
  );

  const coldStartupRunsMs = [];
  let katorRun = null;
  let chrome = null;
  let cdp = null;
  let browserCrashed = false;
  const observedGpuPids = new Set();

  try {
    // 1. Cold startup runs (creates project on first run, opens existing on subsequent runs)
    for (let run = 0; run < STARTUP_RUNS; run += 1) {
      const t0 = Date.now();
      const katorArgs =
        run === 0
          ? [
              projectDir,
              '--media',
              MEDIA_DIR,
              '--port',
              String(API_PORT),
              '--web-port',
              String(WEB_PORT),
            ]
          : [projectDir, '--port', String(API_PORT), '--web-port', String(WEB_PORT)];
      katorRun = await startKatorServer(katorArgs);
      connectionRef.current = katorRun.connectionPayload;

      if (run === 0) {
        await stopProcess(katorRun.proc);
        const filmPath = path.join(projectDir, 'film.html');
        const filmHtml = fs.readFileSync(filmPath, 'utf8');
        if (!filmHtml.includes('id="v2"')) {
          fs.writeFileSync(
            filmPath,
            filmHtml.replace(
              '</body>',
              '<section id="v2"></section><section id="a2"></section></body>',
            ),
            'utf8',
          );
        }
        katorRun = await startKatorServer([
          projectDir,
          '--port',
          String(API_PORT),
          '--web-port',
          String(WEB_PORT),
        ]);
        await seedMultiTrackComposition(katorRun.connectionPayload);
        connectionRef.current = katorRun.connectionPayload;
      }

      chrome = spawn(
        CHROME_PATH,
        [
          ...(HEADLESS ? ['--headless=new', '--no-sandbox'] : []),
          `--remote-debugging-port=${CDP_PORT}`,
          `--user-data-dir=${userDataDir}`,
          '--autoplay-policy=no-user-gesture-required',
          '--no-first-run',
          '--no-default-browser-check',
          '--window-size=1440,900',
          `http://127.0.0.1:${WEB_PORT}/`,
        ],
        { stdio: 'ignore' },
      );
      chrome.on('exit', (code) => {
        if (code !== null && code !== 0) browserCrashed = true;
      });
      cdp = await connectCdp(CDP_PORT);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Inspector.enable');
      const rulerRect = await waitForEditorReady(cdp, katorRun.connectionPayload);
      coldStartupRunsMs.push(Date.now() - t0);

      if (run < STARTUP_RUNS - 1) {
        cdp.close();
        cdp = null;
        await stopProcess(chrome);
        chrome = null;
        await stopProcess(katorRun.proc);
        katorRun = null;
      } else {
        await installTelemetryHooks(cdp);
        // 2. Idle memory stabilization & sampling
        await sleep(IDLE_STABILIZE_SEC * 1000);
        const idleSamples = [];
        let memorySource = 'unavailable';
        const idleEnd = Date.now() + IDLE_SAMPLE_SEC * 1000;
        while (Date.now() < idleEnd) {
          const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
          if (m) {
            memorySource = m.source;
            idleSamples.push(m.totalPrivateWsMb);
            for (const gp of m.gpuPids || []) observedGpuPids.add(gp);
          }
          await sleep(2000);
        }

        // 3a. Dedicated settled cohort seeks (cold first-asset, warm intra-clip, warm cross-asset)
        const minX = Math.round(rulerRect.left + 20);
        const maxX = Math.round(rulerRect.left + rulerRect.width - 20);
        const y = Math.round(rulerRect.top + rulerRect.height / 2);
        const span = maxX - minX;
        const clickAndSettle = async (xPos) => {
          await cdp.eval(`(() => { window.__perf09.pendingPlayheadStart = performance.now(); })()`);
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: xPos,
            y,
            button: 'left',
            clickCount: 1,
          });
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: xPos,
            y,
            button: 'left',
            clickCount: 1,
          });
          for (let w = 0; w < 40; w += 1) {
            const settled = await cdp.eval(`(() => window.__perf09.activeOp === null)()`);
            if (settled) return;
            await sleep(50);
          }
          await cdp.eval(`(() => {
            if (window.__perf09.activeOp !== null) {
              window.__perf09.stuckSeeks += 1;
              window.__perf09.activeOp = null;
            }
          })()`);
        };

        // Cross-asset sequence across 30s timeline (0..10s = clip1, 10..20s = clip2, 20..30s = clip3)
        const crossXs = [
          Math.round(minX + span * 0.15),
          Math.round(minX + span * 0.5),
          Math.round(minX + span * 0.85),
        ];
        const cohortRounds = MODE === 'quick' ? 2 : 4;
        for (let r = 0; r < cohortRounds; r += 1) {
          for (const cx of crossXs) {
            await clickAndSettle(cx);
          }
        }
        // Intra-clip sequence within clip1 (10%..25% of timeline)
        const intraCount = MODE === 'quick' ? 6 : 22;
        for (let k = 0; k < intraCount; k += 1) {
          const ix = Math.round(minX + span * (0.08 + (k % 5) * 0.04));
          await clickAndSettle(ix);
        }

        // 3b. Seeded seeks + continuous cross-asset drag stress
        const editSamples = [];
        const rand = mulberry32(0x6a70_0009);

        for (let i = 0; i < SEEDED_SEEKS; i += 1) {
          const x = Math.round(minX + rand() * (maxX - minX));
          await cdp.eval(`(() => { window.__perf09.pendingPlayheadStart = performance.now(); })()`);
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
            const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
            if (m) {
              memorySource = m.source;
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
            const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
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

        // Wait up to 2000 ms for the final committed seek to present; otherwise record stuck seek.
        for (let w = 0; w < 40; w += 1) {
          const settled = await cdp.eval(`(() => window.__perf09.activeOp === null)()`);
          if (settled) break;
          await sleep(50);
        }
        await cdp.eval(
          `(() => { if (window.__perf09.activeOp !== null) window.__perf09.stuckSeeks += 1; })()`,
        );

        // 4. 540p Playback + sustained multi-layer sync
        const { playback, sync } = await runPlaybackAndSyncCheck(cdp, PLAYBACK_SECONDS);

        // 5. Optional 2-hour endurance loop
        let enduranceStats = { configuredSec: ENDURANCE_SECONDS, cyclesCompleted: 0, failures: 0 };
        if (ENDURANCE_SECONDS > 0) {
          const enduranceEnd = Date.now() + ENDURANCE_SECONDS * 1000;
          while (Date.now() < enduranceEnd) {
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
            const res = await runPlaybackAndSyncCheck(cdp, 15);
            if (res.sync.skippedFollowerSamples > 0 || (res.sync.maxAbsDriftMs ?? 999) >= 60) {
              enduranceStats.failures += 1;
            }
            const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
            if (m) editSamples.push(m);
            enduranceStats.cyclesCompleted += 1;
          }
        }

        const pageStats = await cdp.eval(`(() => ({
          ...window.__perf09,
          seenSrcsCount: window.__perf09.seenSrcs.size,
        }))()`);

        // 6. Repeated project open/close lifecycle recovery
        let lifecycleFailures = 0;
        let lifecycleCompleted = 0;
        for (let c = 0; c < LIFECYCLE_CYCLES; c += 1) {
          try {
            await stopProcess(katorRun.proc);
            katorRun = await startKatorServer([
              projectDir,
              '--port',
              String(API_PORT),
              '--web-port',
              String(WEB_PORT),
            ]);
            connectionRef.current = katorRun.connectionPayload;
            const snap = await apiJson(katorRun.connectionPayload, '');
            if (snap.status !== 200) lifecycleFailures += 1;
            else lifecycleCompleted += 1;
          } catch {
            lifecycleFailures += 1;
          }
        }

        const report = {
          provenance,
          config: {
            MODE,
            SEEDED_SEEKS,
            DRAG_SECONDS,
            PLAYBACK_SECONDS,
            STARTUP_RUNS,
            LIFECYCLE_CYCLES,
            ENDURANCE_SECONDS,
          },
          crashes: {
            browserCrashed,
            targetCrashed: cdp.targetCrashed,
            gpuProcessRestarts: Math.max(0, observedGpuPids.size - 1),
            serverExitedEarly: katorRun?.hasExitedEarly() ?? false,
          },
          startup: {
            coldStartupRunsMs,
            coldStartupMedianMs: percentile(coldStartupRunsMs, 50),
          },
          memoryPrivateWorkingSetMb: {
            source: memorySource,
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
            stuckSeeks: pageStats.stuckSeeks,
            playheadFeedbackCount: pageStats.playheadFeedbackMs.length,
            playheadFeedbackP50Ms: percentile(pageStats.playheadFeedbackMs, 50),
            playheadFeedbackP95Ms: percentile(pageStats.playheadFeedbackMs, 95),
            coldSeekCount: pageStats.coldSeekLatenciesMs.length,
            coldSeekP95Ms: percentile(pageStats.coldSeekLatenciesMs, 95),
            warmIntraCount: pageStats.warmIntraLatenciesMs.length,
            warmIntraP50Ms: percentile(pageStats.warmIntraLatenciesMs, 50),
            warmIntraP95Ms: percentile(pageStats.warmIntraLatenciesMs, 95),
            warmCrossCount: pageStats.warmCrossLatenciesMs.length,
            warmCrossP50Ms: percentile(pageStats.warmCrossLatenciesMs, 50),
            warmCrossP95Ms: percentile(pageStats.warmCrossLatenciesMs, 95),
            presentedFrameMaxErrorSec: pageStats.presentedFrameErrorsSec.length
              ? Number(Math.max(...pageStats.presentedFrameErrorsSec).toFixed(4))
              : null,
          },
          playback,
          sync,
          lifecycleRecovery: {
            cyclesRequested: LIFECYCLE_CYCLES,
            cyclesCompleted: lifecycleCompleted,
            failures: lifecycleFailures,
          },
          endurance: enduranceStats,
        };
        report.evaluation = evaluateChecks(report);

        const jsonPath = path.join(OUT_DIR, `perf09-${MODE}-report.json`);
        const mdPath = path.join(OUT_DIR, `perf09-${MODE}-report.md`);
        fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
        fs.writeFileSync(mdPath, renderMarkdownReport(report));
        console.log(JSON.stringify(report, null, 2));
        console.log(`\nWrote PERF-09 evidence to: ${jsonPath} and ${mdPath}`);
        if (report.evaluation.overall === 'FAIL') {
          process.exitCode = 1;
        }
      }
    }
  } finally {
    if (cdp) cdp.close();
    await stopProcess(chrome);
    webServer.close();
    if (katorRun) await stopProcess(katorRun.proc);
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
