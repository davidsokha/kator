import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  computeRulerViewportMapping,
  distributeTimelineTargets,
  evaluatePerf09Checks,
  percentile,
  renderPerf09MarkdownReport,
} from './perf09-evaluator.mjs';

// Automated runs must not send usage stats, and the first-run notice would cover the page.
process.env['KATOR_TELEMETRY_ENABLED'] = 'false';

/**
 * Gate 6 / PERF-09 — Physical Reference-Hardware Acceptance Harness
 *
 * Reconciled against integrated main (PR #31, #49, #50, #51).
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
const ENDURANCE_SECONDS = Number(getArg('--endurance-sec', MODE === 'quick' ? '0' : '7200'));
const API_PORT = Number(getArg('--api-port', '4373'));
const WEB_PORT = Number(getArg('--web-port', '5373'));
const CDP_PORT = Number(getArg('--cdp-port', '9422'));
const HEADLESS =
  args.includes('--headless') || (process.platform === 'linux' && !process.env.DISPLAY);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sha256File(filePath) {
  try {
    return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return 'unavailable';
  }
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

function collectHostProvenance(chromeFlags, fixtureHashes) {
  const gitSha = (() => {
    try {
      return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_DIR, encoding: 'utf8' }).trim();
    } catch {
      return 'unavailable';
    }
  })();
  const gitDirty = (() => {
    try {
      return (
        execFileSync('git', ['status', '--porcelain'], { cwd: REPO_DIR, encoding: 'utf8' }).trim()
          .length > 0
      );
    } catch {
      return null;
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
    gitDirty,
    lockfileSha256: sha256File(path.join(REPO_DIR, 'pnpm-lock.yaml')),
    fixtureHashes,
    repoDir: REPO_DIR,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    ffmpegVersion,
    chromeVersion: null,
    chromeArgs: chromeFlags,
    hardware,
  };
}

function ensureFixtures(mediaDir) {
  fs.mkdirSync(mediaDir, { recursive: true });
  const hashes = {};
  const videoSpecs = [
    { name: 'clip-1.mp4', vsrc: 'testsrc2=duration=10:size=960x540:rate=25', freq: 440, dur: 10 },
    { name: 'clip-2.mp4', vsrc: 'smptebars=duration=10:size=960x540:rate=25', freq: 554, dur: 10 },
    { name: 'clip-3.mp4', vsrc: 'testsrc=duration=10:size=960x540:rate=25', freq: 659, dur: 10 },
    {
      name: 'clip-long-65s.mp4',
      vsrc: 'testsrc2=duration=65:size=960x540:rate=30',
      freq: 440,
      dur: 65,
    },
    {
      name: 'clip-long-v2-65s.mp4',
      vsrc: 'smptebars=duration=65:size=960x540:rate=30',
      freq: 554,
      dur: 65,
    },
  ];
  for (const spec of videoSpecs) {
    const outPath = path.join(mediaDir, spec.name);
    if (!fs.existsSync(outPath) || fs.statSync(outPath).size <= 10_000) {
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
          `sine=frequency=${String(spec.freq)}:duration=${String(spec.dur)}`,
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
    hashes[spec.name] = sha256File(outPath);
  }
  for (const [name, freq, dur] of [
    ['tone-440.wav', 440, 10],
    ['tone-880.wav', 880, 10],
    ['tone-440-65s.wav', 440, 65],
    ['tone-880-65s.wav', 880, 65],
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
          `sine=frequency=${String(freq)}:duration=${String(dur)}`,
          extraAudio,
        ],
        { stdio: 'pipe' },
      );
    }
    hashes[name] = sha256File(extraAudio);
  }
  return hashes;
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
    // Convert kB (* 1024 bytes) to decimal MB (/ 1_000_000) to match Win32 WorkingSetPrivate decimal MB.
    const readPrivateMb = (pid) => {
      try {
        const txt = fs.readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8');
        const cleanKb = Number(txt.match(/^Private_Clean:\s+(\d+)/m)?.[1] ?? 0);
        const dirtyKb = Number(txt.match(/^Private_Dirty:\s+(\d+)/m)?.[1] ?? 0);
        return ((cleanKb + dirtyKb) * 1024) / 1_000_000;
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
      source: 'linux_proc_smaps_rollup_decimal_mb',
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

async function seedComposition(conn, preset) {
  const snapRes = await apiJson(conn, '');
  if (snapRes.status !== 200) throw new Error(`Snapshot failed: ${snapRes.status}`);
  const snap = snapRes.body;
  const assets = snap.metadata?.assets ?? [];
  const byName = (name) => assets.find((a) => a.aliasPath.endsWith(name));
  const clip1 = byName('clip-1.mp4');
  const clip2 = byName('clip-2.mp4');
  const clip3 = byName('clip-3.mp4');
  const clipLong1 = byName('clip-long-65s.mp4');
  const clipLong2 = byName('clip-long-v2-65s.mp4');
  const audio1 = byName('tone-440.wav');
  const audio2 = byName('tone-880.wav');
  const audioLong1 = byName('tone-440-65s.wav');
  const audioLong2 = byName('tone-880-65s.wav');
  if (
    !clip1 ||
    !clip2 ||
    !clip3 ||
    !clipLong1 ||
    !clipLong2 ||
    !audio1 ||
    !audio2 ||
    !audioLong1 ||
    !audioLong2
  ) {
    throw new Error('Missing expected PERF-09 media assets in project snapshot');
  }
  const at = (frames) => ({ ticks: String(frames), rateNumerator: 30, rateDenominator: 1 });
  const removeCmds = (snap.document?.tracks ?? []).flatMap((tr) =>
    (tr.clips ?? []).map((c) => ({ kind: 'removeClip', clipId: c.id })),
  );
  const commands = [...removeCmds, { kind: 'setStage', width: 960, height: 540 }];

  if (preset === 'seekStress') {
    const at25 = (frames) => ({ ticks: String(frames), rateNumerator: 25, rateDenominator: 1 });
    commands.push(
      {
        kind: 'insertClip',
        clipId: 'p09-v1-a',
        mediaId: clip1.assetId,
        trackId: 'v1',
        at: at25(0),
        sourceIn: at25(0),
        sourceOut: at25(250),
      },
      {
        kind: 'insertClip',
        clipId: 'p09-v1-b',
        mediaId: clip2.assetId,
        trackId: 'v1',
        at: at25(250),
        sourceIn: at25(0),
        sourceOut: at25(250),
      },
      {
        kind: 'insertClip',
        clipId: 'p09-v1-c',
        mediaId: clip3.assetId,
        trackId: 'v1',
        at: at25(500),
        sourceIn: at25(0),
        sourceOut: at25(250),
      },
      {
        kind: 'insertClip',
        clipId: 'p09-v2',
        mediaId: clip2.assetId,
        trackId: 'v2',
        at: at25(0),
        sourceIn: at25(0),
        sourceOut: at25(250),
      },
      {
        kind: 'insertClip',
        clipId: 'p09-a1',
        mediaId: audio1.assetId,
        trackId: 'a1',
        at: at25(0),
        sourceIn: at25(0),
        sourceOut: at25(250),
      },
      {
        kind: 'insertClip',
        clipId: 'p09-a2',
        mediaId: audio2.assetId,
        trackId: 'a2',
        at: at25(0),
        sourceIn: at25(0),
        sourceOut: at25(250),
      },
    );
  } else if (preset === 'startup') {
    commands.push({
      kind: 'insertClip',
      clipId: 'p09-startup-v1',
      mediaId: clip1.assetId,
      trackId: 'v1',
      at: at(0),
      sourceIn: at(0),
      sourceOut: at(240),
    });
  } else if (preset === 'singleTrack60s') {
    commands.push(
      {
        kind: 'insertClip',
        clipId: 'p09-s-v1',
        mediaId: clipLong1.assetId,
        trackId: 'v1',
        at: at(0),
        sourceIn: at(0),
        sourceOut: at(1950),
      },
      {
        kind: 'insertClip',
        clipId: 'p09-s-a1',
        mediaId: audioLong1.assetId,
        trackId: 'a1',
        at: at(0),
        sourceIn: at(0),
        sourceOut: at(1950),
      },
    );
  } else if (preset === 'multiTrack60s') {
    commands.push(
      {
        kind: 'insertClip',
        clipId: 'p09-m-v1',
        mediaId: clipLong1.assetId,
        trackId: 'v1',
        at: at(0),
        sourceIn: at(0),
        sourceOut: at(1950),
      },
      {
        kind: 'insertClip',
        clipId: 'p09-m-v2',
        mediaId: clipLong2.assetId,
        trackId: 'v2',
        at: at(0),
        sourceIn: at(0),
        sourceOut: at(1950),
      },
      {
        kind: 'insertClip',
        clipId: 'p09-m-a1',
        mediaId: audioLong1.assetId,
        trackId: 'a1',
        at: at(0),
        sourceIn: at(0),
        sourceOut: at(1950),
      },
      {
        kind: 'insertClip',
        clipId: 'p09-m-a2',
        mediaId: audioLong2.assetId,
        trackId: 'a2',
        at: at(0),
        sourceIn: at(0),
        sourceOut: at(1950),
      },
    );
  }

  const editRes = await apiJson(conn, '/commands', {
    method: 'POST',
    body: JSON.stringify({
      projectId: conn.projectId,
      baseRevision: snap.metadata.activeRevision,
      requestId: `perf09-${String(Date.now())}`,
      actor: 'human',
      commands,
    }),
  });
  if (editRes.status !== 200) {
    throw new Error(
      `Failed to seed PERF-09 composition (${preset}): ${editRes.status} ${JSON.stringify(editRes.body)}`,
    );
  }
  return {
    clip1Id: clip1.assetId,
    clip2Id: clip2.assetId,
    clip3Id: clip3.assetId,
  };
}

async function prepareProjectForStartup(projectDir) {
  const initRun = await startKatorServer([
    projectDir,
    '--media',
    MEDIA_DIR,
    '--port',
    String(API_PORT),
    '--web-port',
    String(WEB_PORT),
  ]);
  await stopProcess(initRun.proc);
  const filmPath = path.join(projectDir, 'film.html');
  const filmHtml = fs.readFileSync(filmPath, 'utf8');
  if (!filmHtml.includes('id="v2"')) {
    fs.writeFileSync(
      filmPath,
      filmHtml.replace('</body>', '<section id="v2"></section><section id="a2"></section></body>'),
      'utf8',
    );
  }
  const prepRun = await startKatorServer([
    projectDir,
    '--port',
    String(API_PORT),
    '--web-port',
    String(WEB_PORT),
  ]);
  try {
    const connection = prepRun.connectionPayload;
    const assetIds = await seedComposition(connection, 'startup');
    const assetId = assetIds.clip1Id;
    let result = await apiJson(connection, '/proxy-prepare', {
      method: 'POST',
      body: JSON.stringify({ assetId }),
    });
    const deadline = performance.now() + 60_000;
    while (
      result.status === 200 &&
      ['queued', 'preparing', 'generating', 'verifying'].includes(result.body?.state) &&
      performance.now() < deadline
    ) {
      await sleep(200);
      result = await apiJson(connection, '/proxy-status?assetId=' + encodeURIComponent(assetId));
    }
    if (result.status !== 200 || result.body?.state !== 'ready') {
      throw new Error('The startup fixture did not have a verified proxy before timing');
    }
    return assetIds;
  } finally {
    await stopProcess(prepRun.proc);
  }
}

async function waitForEditorReady(cdp, connectionPayload, profile) {
  let submitted = false;
  const deadline = performance.now() + 75 * 150;
  for (let i = 0; profile ? performance.now() < deadline : i < 75; i += 1) {
    const state = await cdp.eval(`(() => {
      const dialog = document.querySelector('.kator-settings-dialog');
      const r = document.querySelector('.kator-timeline-ruler__lane');
      const v = document.querySelector('video.kator-preview-video');
      if (r && v) {
        if (!performance.getEntriesByName('perf09-preview-mounted').length) {
          performance.mark('perf09-preview-mounted');
        }
        if (dialog) {
          dialog.querySelector('button[aria-label="Close"]')?.click();
          return null;
        }
        const b = r.getBoundingClientRect();
        return { left: b.left, top: b.top, width: b.width, height: b.height };
      }
      if (${submitted}) return null;
      if (!dialog) {
        const settings = document.querySelector('button[aria-label="Connection settings"], button[aria-label="Settings"]');
        if (!settings) return null;
        performance.mark('perf09-settings-open');
        settings.click();
        return 'app-mounted';
      }
      const inputs = ['Server URL', 'Project ID', 'Capability token'].map((label) =>
        dialog.querySelector('input[aria-label="' + label + '"]'),
      );
      if (inputs.some((input) => !input)) {
        Array.from(dialog.querySelectorAll('nav[aria-label="Preferences"] button'))
          .find((button) => button.textContent.trim() === 'Agents')?.click();
        return null;
      }
      const conn = ${JSON.stringify(connectionPayload)};
      if (${Boolean(profile?.traceEnabled)}) {
        const snapshot = conn.serverUrl + '/api/projects/' + encodeURIComponent(conn.projectId);
        const json = Response.prototype.json;
        Response.prototype.json = async function () {
          if (this.url !== snapshot) return json.call(this);
          Response.prototype.json = json;
          performance.mark('perf09-snapshot-json-start');
          try {
            return await json.call(this);
          } finally {
            performance.mark('perf09-snapshot-json-ready');
          }
        };
      }
      const values = [conn.serverUrl, conn.projectId, conn.token];
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      inputs.forEach((input, index) => {
        setter.call(input, values[index]);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      setTimeout(() => {
        performance.mark('perf09-connect-submit');
        inputs[0].form.requestSubmit();
      }, 0);
      return 'submitted';
    })()`);
    if (state === 'app-mounted' && profile) profile.appMountedAtMs ??= performance.now();
    if (state === 'submitted') {
      submitted = true;
      if (profile) profile.connectSubmittedAtMs = performance.now();
    } else if (state && state.width > 100) return state;
    await sleep(profile ? 16 : 150);
  }
  throw new Error('Editor ruler or primary video did not mount');
}

async function reloadEditor(cdp) {
  const previous = await cdp.send('Page.getFrameTree');
  await cdp.send('Page.reload', { ignoreCache: true });
  for (let attempt = 0; attempt < 75; attempt += 1) {
    const current = await cdp.send('Page.getFrameTree');
    if (current.frameTree.frame.loaderId !== previous.frameTree.frame.loaderId) return;
    await sleep(150);
  }
  throw new Error('Editor reload did not commit a new document');
}

async function verifyStartupEditorInput(cdp) {
  const target = await cdp.eval(`(() => {
    const project = document.querySelector('.kator-project-status__name');
    const clip = document.querySelector('.kator-timeline-clip[data-clip-id][aria-selected="false"]');
    if (!project?.textContent.trim() || !project.getClientRects().length || !clip) return null;
    const rect = clip.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (!clip.contains(document.elementFromPoint(x, y))) return null;
    return { x, y, id: clip.dataset.clipId };
  })()`);
  if (!target)
    throw new Error('Project metadata and an interactive timeline clip were not visible');
  const { x, y, id } = target;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
  const deadline = performance.now() + 75 * 150;
  do {
    const selected = await cdp.eval(
      `Array.from(document.querySelectorAll('.kator-timeline-clip[aria-selected="true"]')).some(clip => clip.dataset.clipId === ${JSON.stringify(id)})`,
    );
    if (selected) {
      await cdp.eval('performance.mark("perf09-editor-input-handled")');
      return;
    }
    await sleep(16);
  } while (performance.now() < deadline);
  throw new Error('Editor did not handle the startup timeline selection');
}

async function waitForPrimaryMediaReady(cdp) {
  for (let w = 0; w < 150; w += 1) {
    const ready = await cdp.eval(
      `(() => (document.querySelector('video.kator-preview-video')?.readyState ?? 0) >= 2)()`,
    );
    if (ready) return;
    await sleep(200);
  }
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
      lastCompletedOp: null,
      pendingCommitStart: null,
      pendingPlayheadInput: null,
      activePlayheadProbe: null,
      latestPlayheadSeq: 0,
      coldSeekLatenciesMs: [],
      warmIntraLatenciesMs: [],
      warmCrossLatenciesMs: [],
      playheadFeedbackMs: [],
      playheadPointerToMutationMs: [],
      playheadInputDelayMs: [],
      playheadCdpToRafMs: [],
      playheadAccounting: {
        dispatched: 0,
        verified: 0,
        noOpTargets: 0,
        supersededDragTargets: 0,
        mismatchedAtRaf: 0,
        offRuler: 0,
        invalidCoordinates: 0,
        failedFinalTargets: 0,
      },
      stuckSeeks: 0,
      mediaErrors: 0,
      usingProxySrc: false,
    };

    const getPrimaryVideo = () => document.querySelector('video.kator-preview-video');
    const readScrubFrame = () => {
      const slider = document.querySelector('.kator-scrub-slider');
      if (!slider) return null;
      const v = Number(slider.value);
      const step = Number(slider.step);
      if (!Number.isFinite(v)) return null;
      const frameStep = Number.isFinite(step) && step > 0 ? step : 0.04;
      return { sec: v, frame: Math.round(v / frameStep), frameStep };
    };

    const onPointerInput = (event) => {
      const pending = window.__perf09.pendingPlayheadInput;
      if (!pending) return;
      window.__perf09.pendingPlayheadInput = null;
      const handlerArrivalMs = performance.now();
      const eventTimeStamp = typeof event.timeStamp === 'number' ? event.timeStamp : handlerArrivalMs;
      const targetEl = event.target instanceof Element ? event.target : null;
      const onRuler = Boolean(
        targetEl?.closest(
          '.kator-timeline-ruler, .kator-timeline-ruler__lane, .kator-timeline-playhead-cap, .kator-timeline-playhead',
        ),
      );
      if (!onRuler) {
        window.__perf09.playheadAccounting.offRuler += 1;
        if (pending.isFinalTarget) window.__perf09.playheadAccounting.failedFinalTargets += 1;
        return;
      }
      const cur = readScrubFrame();
      if (cur !== null && cur.frame === Math.round(pending.expectedSec / cur.frameStep)) {
        window.__perf09.playheadAccounting.noOpTargets += 1;
        return;
      }
      if (window.__perf09.activePlayheadProbe) {
        window.__perf09.playheadAccounting.supersededDragTargets += 1;
      }
      window.__perf09.activePlayheadProbe = {
        ...pending,
        eventTimeStamp,
        handlerArrivalMs,
        inputDelayMs: Math.max(0, handlerArrivalMs - eventTimeStamp),
      };
    };
    window.addEventListener('pointerdown', onPointerInput, { capture: true });
    window.addEventListener('pointermove', onPointerInput, { capture: true });
    window.addEventListener('pointerup', onPointerInput, { capture: true });

    const observePlayhead = () => {
      const cap = document.querySelector('.kator-timeline-playhead-cap, .kator-timeline-playhead');
      const lane = document.querySelector('.kator-timeline-ruler__lane');
      for (const target of [cap, lane].filter(Boolean)) {
        if (target.__perf09Observed) continue;
        target.__perf09Observed = true;
        const obs = new MutationObserver(() => {
          const probe = window.__perf09.activePlayheadProbe;
          if (!probe) return;
          const actual = readScrubFrame();
          if (actual !== null && actual.frame !== Math.round(probe.expectedSec / actual.frameStep)) {
            return;
          }
          const mutatedAtMs = performance.now();
          const pointerToMutationMs = Math.max(0, mutatedAtMs - probe.eventTimeStamp);
          window.__perf09.activePlayheadProbe = null;
          requestAnimationFrame(() => {
            const rafMs = performance.now();
            const rafActual = readScrubFrame();
            if (window.__perf09.latestPlayheadSeq !== probe.seq) {
              window.__perf09.playheadAccounting.supersededDragTargets += 1;
              return;
            }
            if (
              rafActual !== null &&
              rafActual.frame !== Math.round(probe.expectedSec / rafActual.frameStep)
            ) {
              window.__perf09.playheadAccounting.mismatchedAtRaf += 1;
              if (probe.isFinalTarget) window.__perf09.playheadAccounting.failedFinalTargets += 1;
              return;
            }
            window.__perf09.playheadAccounting.verified += 1;
            window.__perf09.playheadFeedbackMs.push(Math.max(0, rafMs - probe.eventTimeStamp));
            window.__perf09.playheadPointerToMutationMs.push(pointerToMutationMs);
            window.__perf09.playheadInputDelayMs.push(probe.inputDelayMs);
            window.__perf09.playheadCdpToRafMs.push(Math.max(0, rafMs - probe.tBeforeCdp));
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
            const startedAt = window.__perf09.pendingCommitStart ?? performance.now();
            window.__perf09.pendingCommitStart = null;
            const capturedOpId = window.__perf09.nextOpId++;
            const op = {
              opId: capturedOpId,
              src,
              target: val,
              cohort,
              startedAt,
              presented: false,
              presentedMediaTime: null,
              intermediateMediaTimes: [],
            };
            window.__perf09.activeOp = op;
            const res = origDesc.set.call(this, val);
            if (typeof this.requestVideoFrameCallback === 'function') {
              const videoEl = this;
              const onPresented = (_now, meta) => {
                if (videoEl !== getPrimaryVideo()) return;
                if (!window.__perf09.activeOp || window.__perf09.activeOp.opId !== capturedOpId) return;
                if (videoEl.seeking && Math.abs(meta.mediaTime - op.target) > 0.02) {
                  op.intermediateMediaTimes.push(meta.mediaTime);
                  videoEl.requestVideoFrameCallback(onPresented);
                  return;
                }
                const dt = performance.now() - op.startedAt;
                op.presented = true;
                op.presentedMediaTime = meta.mediaTime;
                if (dt >= 0 && dt < 10000) {
                  if (op.cohort === 'cold') window.__perf09.coldSeekLatenciesMs.push(dt);
                  else if (op.cohort === 'cross') window.__perf09.warmCrossLatenciesMs.push(dt);
                  else window.__perf09.warmIntraLatenciesMs.push(dt);
                }
                window.__perf09.lastCompletedOp = op;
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

function expectedSourceForTimelineFrames(frames, assetIds) {
  if (frames < 250) return { assetId: assetIds.clip1Id, sourceSec: frames / 25 };
  if (frames < 500) return { assetId: assetIds.clip2Id, sourceSec: (frames - 250) / 25 };
  return { assetId: assetIds.clip3Id, sourceSec: (frames - 500) / 25 };
}

async function getRulerMapper(cdp, rulerRect) {
  const layout = await cdp.eval(`(() => {
    const lane = document.querySelector('.kator-timeline-ruler__lane');
    const ruler = document.querySelector('.kator-timeline-ruler');
    const meter = document.querySelector('.kator-audio-meter');
    const r = lane ? lane.getBoundingClientRect() : null;
    const rr = ruler ? ruler.getBoundingClientRect() : null;
    const mr = meter ? meter.getBoundingClientRect() : null;
    const ticks = Array.from(document.querySelectorAll('.kator-timeline-tick--major')).map((el) => {
      const label = el.querySelector('.kator-timeline-tick__label')?.textContent ?? '';
      const leftPx = parseFloat(el.style.left || '0');
      const parts = label.split(':').map(Number);
      const sec = parts.length === 2 ? parts[0] * 60 + parts[1] : NaN;
      return { sec, leftPx };
    }).filter((t) => Number.isFinite(t.sec));
    const maxHitRight = Math.min(
      window.innerWidth,
      rr ? rr.right : window.innerWidth,
      mr && r && mr.left > r.left ? mr.left - 2 : window.innerWidth,
    );
    return {
      viewportWidth: maxHitRight,
      laneRect: r ? { left: r.left, right: r.right, top: r.top, height: r.height, width: r.width } : null,
      ticks,
    };
  })()`);
  return computeRulerViewportMapping({
    rulerRect: layout?.laneRect ?? rulerRect,
    viewportWidth: layout?.viewportWidth ?? 1440,
    ticks: layout?.ticks ?? [],
  });
}

async function flushPageTelemetry(cdp, acc, { recordCohorts }) {
  const stats = await cdp.eval(`(() => {
    const s = window.__perf09;
    if (!s) return null;
    const snap = {
      coldSeekLatenciesMs: [...s.coldSeekLatenciesMs],
      warmIntraLatenciesMs: [...s.warmIntraLatenciesMs],
      warmCrossLatenciesMs: [...s.warmCrossLatenciesMs],
      playheadFeedbackMs: [...s.playheadFeedbackMs],
      playheadPointerToMutationMs: [...s.playheadPointerToMutationMs],
      playheadInputDelayMs: [...s.playheadInputDelayMs],
      playheadCdpToRafMs: [...s.playheadCdpToRafMs],
      playheadAccounting: { ...s.playheadAccounting },
      stuckSeeks: s.stuckSeeks,
      mediaErrors: s.mediaErrors,
      usingProxySrc: s.usingProxySrc,
    };
    s.coldSeekLatenciesMs = [];
    s.warmIntraLatenciesMs = [];
    s.warmCrossLatenciesMs = [];
    s.playheadFeedbackMs = [];
    s.playheadPointerToMutationMs = [];
    s.playheadInputDelayMs = [];
    s.playheadCdpToRafMs = [];
    for (const k of Object.keys(s.playheadAccounting)) {
      s.playheadAccounting[k] = 0;
    }
    s.stuckSeeks = 0;
    s.mediaErrors = 0;
    return snap;
  })()`);
  if (!stats) return;
  if (recordCohorts) {
    acc.coldSeekLatenciesMs.push(...stats.coldSeekLatenciesMs);
    acc.warmIntraLatenciesMs.push(...stats.warmIntraLatenciesMs);
    acc.warmCrossLatenciesMs.push(...stats.warmCrossLatenciesMs);
  }
  acc.playheadFeedbackMs.push(...(stats.playheadFeedbackMs || []));
  acc.playheadPointerToMutationMs.push(...(stats.playheadPointerToMutationMs || []));
  acc.playheadInputDelayMs.push(...(stats.playheadInputDelayMs || []));
  acc.playheadCdpToRafMs.push(...(stats.playheadCdpToRafMs || []));
  if (stats.playheadAccounting) {
    for (const k of Object.keys(acc.playheadAccounting)) {
      acc.playheadAccounting[k] += stats.playheadAccounting[k] || 0;
    }
  }
  acc.stuckSeeks += stats.stuckSeeks;
  acc.mediaErrors += stats.mediaErrors;
  if (stats.usingProxySrc) acc.usingProxySrc = true;
}

/**
 * Shared committed-seek identity verifier used by cohort seeks, final stress click,
 * final continuous drag release, and post-reopen lifecycle verification.
 * Does NOT excuse adjacent-frame differences as same-frame operations.
 */
async function verifyCommittedSeek(cdp, assetIds, acc, { prevOpId, prevTimelineFrames }) {
  let settledOp = null;
  for (let w = 0; w < 80; w += 1) {
    const state = await cdp.eval(`(() => ({
      activeOp: window.__perf09.activeOp,
      lastCompletedOp: window.__perf09.lastCompletedOp,
      nextOpId: window.__perf09.nextOpId,
      playheadSec: Number(document.querySelector('input[aria-label="Scrub playhead"]')?.value ?? NaN)
    }))()`);
    if (
      state.activeOp === null &&
      state.nextOpId > prevOpId &&
      state.lastCompletedOp?.opId >= prevOpId
    ) {
      settledOp = state;
      break;
    }
    await sleep(50);
  }

  if (!settledOp || !settledOp.lastCompletedOp?.presented) {
    const playheadSec = await cdp.eval(
      `(() => Number(document.querySelector('input[aria-label="Scrub playhead"]')?.value ?? NaN))()`,
    );
    const curFrames = Number.isFinite(playheadSec) ? Math.round(playheadSec * 25) : null;
    if (curFrames !== null && prevTimelineFrames !== null && curFrames === prevTimelineFrames) {
      return curFrames; // Exact same frame only; adjacent frame is never excused.
    }
    acc.undispatchedCommits += 1;
    await cdp.eval(`(() => {
      if (window.__perf09.activeOp !== null) {
        window.__perf09.stuckSeeks += 1;
        window.__perf09.activeOp = null;
      }
    })()`);
    return curFrames;
  }

  if (!Number.isFinite(settledOp.playheadSec)) {
    acc.undispatchedCommits += 1;
    return prevTimelineFrames;
  }
  const timelineFrames = Math.round(settledOp.playheadSec * 25);
  const expected = expectedSourceForTimelineFrames(timelineFrames, assetIds);
  const op = settledOp.lastCompletedOp;
  if (!op.src.includes(`/media/${expected.assetId}/proxy`)) {
    acc.assetMismatchCount += 1;
  }
  acc.presentedFrameErrorsSec.push(Math.abs(op.presentedMediaTime - expected.sourceSec));
  return timelineFrames;
}

async function measureDisplayRefreshHz(cdp) {
  return cdp.eval(`new Promise((resolve) => {
    const times = [];
    const step = (ts) => {
      times.push(ts);
      if (times.length >= 21) {
        const deltas = [];
        for (let i = 1; i < times.length; i += 1) deltas.push(times[i] - times[i - 1]);
        deltas.sort((a, b) => a - b);
        const med = deltas[Math.floor(deltas.length / 2)];
        resolve(med > 0 ? Number((1000 / med).toFixed(1)) : null);
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  })`);
}

async function preparePlayheadProbe(
  cdp,
  mapper,
  targetSec,
  { kind = 'seek', isFinalTarget = false } = {},
) {
  const xPos = mapper.secToX(targetSec);
  if (xPos === null) {
    await cdp.eval(`(() => {
      if (window.__perf09?.playheadAccounting) {
        window.__perf09.playheadAccounting.invalidCoordinates += 1;
        if (${isFinalTarget ? 'true' : 'false'}) {
          window.__perf09.playheadAccounting.failedFinalTargets += 1;
        }
      }
    })()`);
    return null;
  }
  await cdp.eval(`(() => {
    const now = performance.now();
    const seq = ++window.__perf09.latestPlayheadSeq;
    window.__perf09.playheadAccounting.dispatched += 1;
    window.__perf09.pendingPlayheadInput = {
      seq,
      kind: ${JSON.stringify(kind)},
      expectedSec: ${Number(targetSec.toFixed(3))},
      tBeforeCdp: now,
      isFinalTarget: ${isFinalTarget ? 'true' : 'false'},
    };
    window.__perf09.pendingCommitStart = now;
  })()`);
  return xPos;
}

async function runCohortSeeks(cdp, rulerRect, assetIds, acc, { crossRounds, intraCount }) {
  const mapper = await getRulerMapper(cdp, rulerRect);
  const y = Math.round(rulerRect.top + rulerRect.height / 2);
  const crossRange = distributeTimelineTargets(
    mapper.minReachableSec,
    mapper.maxReachableSec,
    3,
    25,
  );
  const crossSecs = [
    crossRange.minSec,
    Number(((crossRange.minSec + crossRange.maxSec) / 2).toFixed(2)),
    crossRange.maxSec,
  ];

  let prevTimelineFrames = null;
  const clickAndSettle = async (sec) => {
    const prevOpId = await cdp.eval(`(() => window.__perf09.nextOpId)()`);
    const xPos = await preparePlayheadProbe(cdp, mapper, sec, { kind: 'cohort' });
    if (xPos === null) return;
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
    prevTimelineFrames = await verifyCommittedSeek(cdp, assetIds, acc, {
      prevOpId,
      prevTimelineFrames,
    });
  };

  for (let r = 0; r < crossRounds; r += 1) {
    for (const sec of crossSecs) {
      await clickAndSettle(sec);
    }
  }
  const intraRange = distributeTimelineTargets(
    mapper.minReachableSec,
    mapper.maxReachableSec,
    2.0,
    8.0,
  );
  const intraSecs = [0, 0.2, 0.4, 0.6, 0.8, 1.0].map((frac) =>
    Number((intraRange.minSec + frac * (intraRange.maxSec - intraRange.minSec)).toFixed(2)),
  );
  for (let k = 0; k < intraCount; k += 1) {
    await clickAndSettle(intraSecs[k % intraSecs.length]);
  }
}

async function runPlaybackWorkload(cdp, durationSec, { checkMultiTrackSync, onSampleMemory }) {
  await cdp.eval(`(() => {
    const jump = document.querySelector('button[aria-label="Jump to start"]');
    if (jump) jump.click();
    return true;
  })()`);
  for (let i = 0; i < 150; i += 1) {
    const ready = await cdp.eval(`((multi) => {
      const v = document.querySelector('video.kator-preview-video');
      if (!v || v.readyState < 2) return false;
      if (!multi) return true;
      const overlays = Array.from(document.querySelectorAll('video[data-preview-layer="overlay"]'));
      const audios = Array.from(document.querySelectorAll('.kator-preview-stage audio'));
      return overlays.length >= 1 && audios.length >= 2 && [...overlays, ...audios].every((el) => el.readyState >= 2);
    })(${JSON.stringify(checkMultiTrackSync)})`);
    if (ready) break;
    await sleep(200);
  }

  const setup = await cdp.eval(`(() => {
    const btn = document.querySelector('button[aria-label="Play preview"]');
    if (!btn) return null;
    const primary = document.querySelector('video.kator-preview-video');
    const overlays = Array.from(document.querySelectorAll('video[data-preview-layer="overlay"]'));
    const isElementVisible = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0 && r.width > 0 && r.height > 0;
    };
    const parseZ = (el) => {
      const z = Number(getComputedStyle(el).zIndex);
      return Number.isFinite(z) ? z : 0;
    };
    let visibleLayer = primary;
    let primaryOccluded = false;
    let occludedBy = null;
    if (primary && isElementVisible(primary)) {
      const pr = primary.getBoundingClientRect();
      const pz = parseZ(primary);
      for (const ov of overlays) {
        if (!isElementVisible(ov)) continue;
        const oz = parseZ(ov);
        const or = ov.getBoundingClientRect();
        const covers =
          or.left <= pr.left + 1 &&
          or.right >= pr.right - 1 &&
          or.top <= pr.top + 1 &&
          or.bottom >= pr.bottom - 1;
        if (oz >= pz && covers) {
          primaryOccluded = true;
          occludedBy = 'video[data-preview-layer="overlay"]';
          visibleLayer = ov;
        }
      }
    }
    const readQuality = (el) => {
      if (!el || !el.getVideoPlaybackQuality) return null;
      const q = el.getVideoPlaybackQuality();
      return {
        total: q.totalVideoFrames,
        dropped: q.droppedVideoFrames,
        corrupted: q.corruptedVideoFrames ?? 0,
      };
    };
    const attachRvfc = (el) => {
      const state = {
        startPresented: null,
        steadyStartPresented: null,
        steadyStartTimeMs: null,
        lastPresented: null,
        lastTimeMs: null,
        steadyCallbacks: 0,
      };
      if (!el || typeof el.requestVideoFrameCallback !== 'function') return state;
      const onFrame = (now, meta) => {
        const pf = typeof meta?.presentedFrames === 'number' ? meta.presentedFrames : null;
        if (state.startPresented === null && pf !== null) state.startPresented = pf;
        if (pf !== null) state.lastPresented = pf;
        state.lastTimeMs = now;
        if (el.currentTime >= 0.6) {
          if (state.steadyStartPresented === null && pf !== null) {
            state.steadyStartPresented = pf;
            state.steadyStartTimeMs = now;
          }
          state.steadyCallbacks += 1;
        }
        if (window.__perf09RvfcActive) {
          el.requestVideoFrameCallback(onFrame);
        }
      };
      el.requestVideoFrameCallback(onFrame);
      return state;
    };
    window.__perf09RvfcActive = true;
    window.__perf09PlayStartPrimary = primary;
    window.__perf09PlayStartVisible = visibleLayer;
    window.__perf09PrimaryOccluded = primaryOccluded;
    window.__perf09OccludedBy = occludedBy;
    window.__perf09VisibleThroughout = Boolean(visibleLayer && isElementVisible(visibleLayer));
    window.__perf09BeforePrimary = readQuality(primary);
    window.__perf09BeforeVisible = readQuality(visibleLayer);
    window.__perf09BeforeTimeMs = performance.now();
    window.__perf09RvfcVisible = attachRvfc(visibleLayer);
    window.__perf09RvfcPrimary = primaryOccluded ? attachRvfc(primary) : null;
    btn.click();
    return true;
  })()`);
  if (!setup) throw new Error('Play preview button not found');

  const syncDriftsMs = [];
  let skippedFollowerSamples = 0;
  let skippedMasterAfterSettle = 0;
  let settled = false;
  let lastMemAt = 0;
  const endMs = Date.now() + durationSec * 1000;
  while (Date.now() < endMs) {
    await sleep(250);
    if (onSampleMemory && Date.now() - lastMemAt >= 5000) {
      lastMemAt = Date.now();
      onSampleMemory();
    }
    const poll = await cdp.eval(`(() => {
      const vis = window.__perf09PlayStartVisible;
      const stage = document.querySelector('.kator-preview-stage');
      if (document.visibilityState !== 'visible' || (!${HEADLESS ? 'true' : 'false'} && !document.hasFocus())) {
        window.__perf09PlaybackInterrupted = true;
      }
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0 && r.width > 0 && r.height > 0;
      };
      let visibleNow = isVisible(vis);
      if (visibleNow && stage) {
        const vr = vis.getBoundingClientRect();
        const vzRaw = Number(getComputedStyle(vis).zIndex);
        const vz = Number.isFinite(vzRaw) ? vzRaw : 0;
        const otherVideos = Array.from(stage.querySelectorAll('video')).filter((v) => v !== vis);
        for (const ov of otherVideos) {
          if (!isVisible(ov)) continue;
          const ozRaw = Number(getComputedStyle(ov).zIndex);
          const oz = Number.isFinite(ozRaw) ? ozRaw : 0;
          const or = ov.getBoundingClientRect();
          const covers =
            or.left <= vr.left + 1 &&
            or.right >= vr.right - 1 &&
            or.top <= vr.top + 1 &&
            or.bottom >= vr.bottom - 1;
          if (oz > vz && covers) {
            visibleNow = false;
            break;
          }
        }
      }
      if (!visibleNow) window.__perf09VisibleThroughout = false;
      if (!${checkMultiTrackSync ? 'true' : 'false'}) return null;
      const master = document.querySelector('video.kator-preview-video');
      if (!master || master.paused || master.readyState < 2) return { masterUnavailable: true };
      const t = master.currentTime;
      if (t < 0.6) return { settle: true };
      const overlays = Array.from(document.querySelectorAll('video[data-preview-layer="overlay"]'));
      const audios = Array.from(document.querySelectorAll('.kator-preview-stage audio'));
      const followers = [...overlays, ...audios];
      if (followers.length < 3) return { missingFollowers: true };
      const drifts = [];
      let skipped = 0;
      for (const f of followers) {
        if (f.paused || f.readyState < 2) skipped += 1;
        else drifts.push(Math.abs(f.currentTime - t) * 1000);
      }
      return { drifts, skipped };
    })()`);
    if (checkMultiTrackSync && poll) {
      if (poll.masterUnavailable) {
        if (settled) skippedMasterAfterSettle += 1;
      } else if (!poll.settle) {
        settled = true;
        if (poll.missingFollowers) skippedFollowerSamples += 1;
        else {
          skippedFollowerSamples += poll.skipped;
          syncDriftsMs.push(...poll.drifts);
        }
      }
    }
  }

  const after = await cdp.eval(`(() => {
    window.__perf09RvfcActive = false;
    const primary = document.querySelector('video.kator-preview-video');
    const samePrimary = primary === window.__perf09PlayStartPrimary;
    const visibleLayer = window.__perf09PlayStartVisible;
    const readQuality = (el) => {
      if (!el || !el.getVideoPlaybackQuality) return null;
      const q = el.getVideoPlaybackQuality();
      return {
        total: q.totalVideoFrames,
        dropped: q.droppedVideoFrames,
        corrupted: q.corruptedVideoFrames ?? 0,
      };
    };
    const afterPrimary = readQuality(primary);
    const afterVisible = readQuality(visibleLayer);
    const afterTimeMs = performance.now();
    const pauseBtn = document.querySelector('button[aria-label="Pause preview"]');
    if (pauseBtn) pauseBtn.click();

    const computeRvfcFps = (state) => {
      if (!state || state.steadyStartPresented === null || state.lastPresented === null) return null;
      const dtSec = (state.lastTimeMs - state.steadyStartTimeMs) / 1000;
      const df = state.lastPresented - state.steadyStartPresented;
      return dtSec > 0 ? Number((df / dtSec).toFixed(2)) : null;
    };

    const elapsedSec = (afterTimeMs - window.__perf09BeforeTimeMs) / 1000;
    const buildLayerMetrics = (beforeQ, afterQ, rvfcState, occluded, occludedBy, visibleThroughout) => {
      if (!beforeQ || !afterQ) return null;
      const total = afterQ.total - beforeQ.total;
      const dropped = afterQ.dropped - beforeQ.dropped;
      return {
        elapsedSec: Number(elapsedSec.toFixed(2)),
        totalFrames: total,
        droppedFrames: dropped,
        corruptedFrames: afterQ.corrupted - beforeQ.corrupted,
        droppedPct: total > 0 ? Number(((dropped / total) * 100).toFixed(2)) : 0,
        fps: elapsedSec > 0 ? Number(((total - dropped) / elapsedSec).toFixed(2)) : 0,
        compositorFps: computeRvfcFps(rvfcState),
        steadyCallbacks: rvfcState?.steadyCallbacks ?? null,
        occluded: Boolean(occluded),
        occludedBy: occludedBy ?? null,
        visibleThroughout: Boolean(visibleThroughout),
        interrupted: Boolean(window.__perf09PlaybackInterrupted),
      };
    };

    return {
      samePrimary,
      primaryOccluded: Boolean(window.__perf09PrimaryOccluded),
      visible: buildLayerMetrics(
        window.__perf09BeforeVisible,
        afterVisible,
        window.__perf09RvfcVisible,
        false,
        null,
        window.__perf09VisibleThroughout,
      ),
      primary: buildLayerMetrics(
        window.__perf09BeforePrimary,
        afterPrimary,
        window.__perf09PrimaryOccluded ? window.__perf09RvfcPrimary : window.__perf09RvfcVisible,
        window.__perf09PrimaryOccluded,
        window.__perf09OccludedBy,
        !window.__perf09PrimaryOccluded && window.__perf09VisibleThroughout,
      ),
    };
  })()`);

  let playback = {
    elapsedSec: durationSec,
    totalFrames: null,
    droppedFrames: null,
    droppedPct: null,
    fps: null,
    compositorFps: null,
    occluded: false,
    visibleThroughout: false,
    interrupted: false,
    sameElement: false,
  };
  if (after && after.samePrimary && after.visible) {
    playback = {
      ...after.visible,
      sameElement: true,
      visibleLayer: after.visible,
      ...(after.primaryOccluded && after.primary ? { occludedPrimary: after.primary } : {}),
    };
  }
  return {
    playback,
    sync: checkMultiTrackSync
      ? {
          sampleCount: syncDriftsMs.length,
          skippedFollowerSamples,
          skippedMasterAfterSettle,
          maxAbsDriftMs: syncDriftsMs.length ? Number(Math.max(...syncDriftsMs).toFixed(2)) : null,
          p95DriftMs: percentile(syncDriftsMs, 95),
        }
      : null,
  };
}

function writeReportFiles(report, { partial = false } = {}) {
  const jsonPath = path.join(OUT_DIR, `perf09-${MODE}-report${partial ? '-partial' : ''}.json`);
  const mdPath = path.join(OUT_DIR, `perf09-${MODE}-report${partial ? '-partial' : ''}.md`);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(mdPath, renderPerf09MarkdownReport(report));
  return { jsonPath, mdPath };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const fixtureHashes = ensureFixtures(MEDIA_DIR);

  const chromeFlags = [
    ...(HEADLESS ? ['--headless=new', '--no-sandbox'] : []),
    `--remote-debugging-port=${CDP_PORT}`,
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
  ];
  const provenance = collectHostProvenance(chromeFlags, fixtureHashes);

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-perf09-proj-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-perf09-chrome-'));

  const assetIds = await prepareProjectForStartup(projectDir);

  const connectionRef = { current: null };
  const webServer = await startStaticWebServer(
    path.join(REPO_DIR, 'apps', 'web', 'dist'),
    connectionRef,
    WEB_PORT,
  );

  const coldStartupRunsMs = [];
  const startupProfiles = [];
  const cohortRunStats = [];
  const telemetryAcc = {
    coldSeekLatenciesMs: [],
    warmIntraLatenciesMs: [],
    warmCrossLatenciesMs: [],
    presentedFrameErrorsSec: [],
    playheadFeedbackMs: [],
    playheadPointerToMutationMs: [],
    playheadInputDelayMs: [],
    playheadCdpToRafMs: [],
    playheadAccounting: {
      dispatched: 0,
      verified: 0,
      noOpTargets: 0,
      supersededDragTargets: 0,
      mismatchedAtRaf: 0,
      offRuler: 0,
      invalidCoordinates: 0,
      failedFinalTargets: 0,
    },
    stuckSeeks: 0,
    mediaErrors: 0,
    undispatchedCommits: 0,
    assetMismatchCount: 0,
    usingProxySrc: false,
  };
  const idleSamples = [];
  const postSeekIdleSamples = [];
  const singleTrackEditSamples = [];
  const multiTrackEditSamples = [];
  const postCloseSamples = [];
  const postReopenSamples = [];
  const interruptedWorkloads = new Set();
  let memorySource = 'unavailable';

  const isPageUninterrupted = async (client) => {
    if (!client) return false;
    try {
      return Boolean(
        await client.eval(
          `document.visibilityState === 'visible' && (${HEADLESS ? 'true' : 'false'} || document.hasFocus())`,
        ),
      );
    } catch {
      return false;
    }
  };

  let katorRun = null;
  let chrome = null;
  let cdp = null;
  let browserCrashed = false;
  let completedNormally = false;
  const observedGpuPids = new Set();

  const crossRoundsPerRun = MODE === 'quick' ? 2 : 12; // 12 * 3 * 3 = 108 cross seeks
  const intraCountPerRun = MODE === 'quick' ? 6 : 34; // 34 * 3 = 102 intra seeks

  const buildPartialSnapshot = () => {
    const partial = {
      partial: true,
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
        targetCrashed: cdp?.targetCrashed ?? null,
        gpuProcessRestarts: observedGpuPids.size ? Math.max(0, observedGpuPids.size - 1) : null,
        serverExitedEarly: katorRun?.hasExitedEarly() ?? null,
      },
      startup: {
        coldStartupRunsMs,
        coldStartupMedianMs: percentile(coldStartupRunsMs, 50),
        startupProfiles,
      },
      cohortRuns: cohortRunStats,
      memoryPrivateWorkingSetMb: {
        source: memorySource,
        idleMedianMb: percentile(idleSamples, 50),
        singleTrackEditPeakMb: singleTrackEditSamples.length
          ? Math.max(...singleTrackEditSamples.map((s) => s.totalPrivateWsMb))
          : null,
        multiTrackEditPeakMb: multiTrackEditSamples.length
          ? Math.max(...multiTrackEditSamples.map((s) => s.totalPrivateWsMb))
          : null,
      },
      seeks: {
        ...telemetryAcc,
        presentedFrameCount: telemetryAcc.presentedFrameErrorsSec.length,
        presentedFrameMaxErrorSec: telemetryAcc.presentedFrameErrorsSec.length
          ? Number(Math.max(...telemetryAcc.presentedFrameErrorsSec).toFixed(4))
          : null,
      },
    };
    partial.evaluation = evaluatePerf09Checks(partial);
    return partial;
  };

  try {
    let rulerRect = null;
    for (let run = 0; run < STARTUP_RUNS; run += 1) {
      const startedAtMs = performance.now();
      katorRun = await startKatorServer([
        projectDir,
        '--port',
        String(API_PORT),
        '--web-port',
        String(WEB_PORT),
      ]);
      connectionRef.current = katorRun.connectionPayload;
      const serverReadyAtMs = performance.now();

      const traceFile = args.includes('--startup-trace')
        ? path.join(OUT_DIR, `perf09-startup-${run + 1}.json`)
        : null;
      const traceFlags = traceFile
        ? [
            '--trace-startup=devtools.timeline,blink.user_timing,loading',
            '--trace-startup-format=json',
            '--trace-startup-duration=8',
            `--trace-startup-file=${traceFile}`,
          ]
        : [];
      chrome = spawn(
        CHROME_PATH,
        [
          ...chromeFlags,
          ...traceFlags,
          `--user-data-dir=${userDataDir}`,
          `http://127.0.0.1:${WEB_PORT}/`,
        ],
        { stdio: 'ignore' },
      );
      chrome.on('exit', (code) => {
        if (code !== null && code !== 0) browserCrashed = true;
      });
      cdp = await connectCdp(CDP_PORT);
      const browserReadyAtMs = performance.now();
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Inspector.enable');
      if (!provenance.chromeVersion) {
        try {
          const ver = await cdp.send('Browser.getVersion');
          provenance.chromeVersion = ver.product || null;
        } catch {
          // ignore
        }
      }
      const profile = { traceEnabled: Boolean(traceFile) };
      rulerRect = await waitForEditorReady(cdp, katorRun.connectionPayload, profile);
      await verifyStartupEditorInput(cdp);
      const editorReadyAtMs = performance.now();
      coldStartupRunsMs.push(Math.round(editorReadyAtMs - startedAtMs));
      await waitForPrimaryMediaReady(cdp);
      await cdp.eval('performance.mark("perf09-primary-media-ready")');
      const { serverUrl, projectId } = katorRun.connectionPayload;
      const snapshotUrl = `${serverUrl}/api/projects/${encodeURIComponent(projectId)}`;
      const pageProfile = await cdp.eval(`(() => {
        const navigation = performance.getEntriesByType('navigation')[0];
        const snapshot = performance.getEntriesByName(${JSON.stringify(snapshotUrl)}).at(-1);
        return {
          navigationDomInteractiveMs: navigation?.domInteractive ?? null,
          navigationDomContentLoadedMs: navigation?.domContentLoadedEventEnd ?? null,
          snapshotRequestMs: snapshot?.duration ?? null,
          pageMilestonesMs: Object.fromEntries([
            ...performance.getEntriesByType('paint'),
            ...performance.getEntriesByType('mark').filter((entry) => entry.name.startsWith('perf09-')),
          ].map((entry) => [entry.name, entry.startTime])),
        };
      })()`);
      startupProfiles.push({
        trace: traceFile ? path.basename(traceFile) : null,
        serverReadinessMs: serverReadyAtMs - startedAtMs,
        browserLaunchToCdpMs: browserReadyAtMs - serverReadyAtMs,
        cdpToAppMountMs:
          profile.appMountedAtMs == null ? null : profile.appMountedAtMs - browserReadyAtMs,
        appMountToConnectMs:
          profile.connectSubmittedAtMs == null || profile.appMountedAtMs == null
            ? null
            : profile.connectSubmittedAtMs - profile.appMountedAtMs,
        connectToEditorReadyMs:
          profile.connectSubmittedAtMs == null
            ? null
            : editorReadyAtMs - profile.connectSubmittedAtMs,
        ...pageProfile,
      });
      if (run === STARTUP_RUNS - 1) {
        // Measure initial idle memory on the specified small paused project (no active jobs, before seek cohorts).
        await seedComposition(katorRun.connectionPayload, 'singleTrack60s');
        await reloadEditor(cdp);
        await waitForEditorReady(cdp, katorRun.connectionPayload);
        await waitForPrimaryMediaReady(cdp);
        await sleep(IDLE_STABILIZE_SEC * 1000);
        const initialIdleEnd = Date.now() + IDLE_SAMPLE_SEC * 1000;
        while (Date.now() < initialIdleEnd) {
          if (!(await isPageUninterrupted(cdp))) {
            interruptedWorkloads.add('idle');
          }
          const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
          if (m) {
            memorySource = m.source;
            idleSamples.push(m.totalPrivateWsMb);
            for (const gp of m.gpuPids || []) observedGpuPids.add(gp);
          }
          await sleep(2000);
        }
      }

      await seedComposition(katorRun.connectionPayload, 'seekStress');
      await reloadEditor(cdp);
      rulerRect = await waitForEditorReady(cdp, katorRun.connectionPayload);
      await waitForPrimaryMediaReady(cdp);

      await installTelemetryHooks(cdp);
      if (provenance.displayRefreshHz === undefined) {
        provenance.displayRefreshHz = await measureDisplayRefreshHz(cdp);
      }
      const beforeIntra = telemetryAcc.warmIntraLatenciesMs.length;
      const beforeCross = telemetryAcc.warmCrossLatenciesMs.length;
      const beforeStuck = telemetryAcc.stuckSeeks;
      await runCohortSeeks(cdp, rulerRect, assetIds, telemetryAcc, {
        crossRounds: crossRoundsPerRun,
        intraCount: intraCountPerRun,
      });
      await flushPageTelemetry(cdp, telemetryAcc, { recordCohorts: true });

      const runIntra = telemetryAcc.warmIntraLatenciesMs.slice(beforeIntra);
      const runCross = telemetryAcc.warmCrossLatenciesMs.slice(beforeCross);
      cohortRunStats.push({
        run: run + 1,
        warmIntraCount: runIntra.length,
        warmIntraP95Ms: percentile(runIntra, 95),
        warmCrossCount: runCross.length,
        warmCrossP95Ms: percentile(runCross, 95),
        stuckSeeks: telemetryAcc.stuckSeeks - beforeStuck,
      });

      if (run < STARTUP_RUNS - 1) {
        await seedComposition(katorRun.connectionPayload, 'startup');
        if (traceFile) {
          // Give Chrome's bounded eight-second trace time to flush outside the startup measurement.
          await sleep(Math.max(0, 8250 - (performance.now() - serverReadyAtMs)));
        }
        cdp.close();
        cdp = null;
        await stopProcess(chrome);
        chrome = null;
        await stopProcess(katorRun.proc);
        katorRun = null;
      }
    }

    // Post-seek idle memory stabilization & sampling (retained separately as resource-retention evidence)
    await sleep(IDLE_STABILIZE_SEC * 1000);
    const idleEnd = Date.now() + IDLE_SAMPLE_SEC * 1000;
    while (Date.now() < idleEnd) {
      if (!(await isPageUninterrupted(cdp))) {
        interruptedWorkloads.add('postSeekIdle');
      }
      const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
      if (m) {
        memorySource = m.source;
        postSeekIdleSamples.push(m.totalPrivateWsMb);
        for (const gp of m.gpuPids || []) observedGpuPids.add(gp);
      }
      await sleep(2000);
    }

    // Reset page telemetry before multi-track stress burst
    await cdp.eval(`(() => {
      window.__perf09.coldSeekLatenciesMs = [];
      window.__perf09.warmIntraLatenciesMs = [];
      window.__perf09.warmCrossLatenciesMs = [];
      window.__perf09.playheadFeedbackMs = [];
      window.__perf09.playheadPointerToMutationMs = [];
      window.__perf09.playheadInputDelayMs = [];
      window.__perf09.playheadCdpToRafMs = [];
      for (const k of Object.keys(window.__perf09.playheadAccounting)) {
        window.__perf09.playheadAccounting[k] = 0;
      }
      window.__perf09.stuckSeeks = 0;
      window.__perf09.mediaErrors = 0;
    })()`);

    const rand = mulberry32(0x6a70_0009);
    const stressMapper = await getRulerMapper(cdp, rulerRect);
    const y = Math.round(rulerRect.top + rulerRect.height / 2);
    const stressRange = distributeTimelineTargets(
      stressMapper.minReachableSec,
      stressMapper.maxReachableSec,
      1,
      28,
    );

    for (let i = 0; i < SEEDED_SEEKS; i += 1) {
      const targetSec = Number(
        (stressRange.minSec + rand() * (stressRange.maxSec - stressRange.minSec)).toFixed(2),
      );
      const isFinalStressClick = i === SEEDED_SEEKS - 1;
      const prevOpId = isFinalStressClick
        ? await cdp.eval(`(() => window.__perf09.nextOpId)()`)
        : 0;
      const x = await preparePlayheadProbe(cdp, stressMapper, targetSec, {
        kind: 'stress',
        isFinalTarget: isFinalStressClick,
      });
      if (x !== null) {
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
      }
      if (isFinalStressClick) {
        await verifyCommittedSeek(cdp, assetIds, telemetryAcc, {
          prevOpId,
          prevTimelineFrames: null,
        });
      }
      if (i % 50 === 0) {
        const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
        if (m) {
          memorySource = m.source;
          multiTrackEditSamples.push(m);
          for (const gp of m.gpuPids || []) observedGpuPids.add(gp);
        }
      }
      await sleep(15);
    }

    const dragStart = Date.now();
    const dragStartX = await preparePlayheadProbe(cdp, stressMapper, stressRange.minSec, {
      kind: 'dragStart',
    });
    if (dragStartX !== null) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: dragStartX,
        y,
        button: 'left',
        clickCount: 1,
      });
    }
    let step = 0;
    let lastMem = Date.now();
    while (Date.now() - dragStart < DRAG_SECONDS * 1000) {
      const phase = (step % 60) / 60;
      const tri = phase < 0.5 ? phase * 2 : (1 - phase) * 2;
      const dragSec = Number(
        (stressRange.minSec + tri * (stressRange.maxSec - stressRange.minSec)).toFixed(2),
      );
      const x = await preparePlayheadProbe(cdp, stressMapper, dragSec, { kind: 'dragMove' });
      if (x !== null) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 1 });
      }
      step += 1;
      if (Date.now() - lastMem >= 5000) {
        lastMem = Date.now();
        const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
        if (m) {
          multiTrackEditSamples.push(m);
          for (const gp of m.gpuPids || []) observedGpuPids.add(gp);
        }
      }
      await sleep(16);
    }
    const finalDragPrevOpId = await cdp.eval(`(() => window.__perf09.nextOpId)()`);
    const finalDragSec = Number(((stressRange.minSec + stressRange.maxSec) / 2).toFixed(2));
    const finalX = await preparePlayheadProbe(cdp, stressMapper, finalDragSec, {
      kind: 'dragEnd',
      isFinalTarget: true,
    });
    if (finalX !== null) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: finalX,
        y,
        button: 'left',
        clickCount: 1,
      });
    }
    await verifyCommittedSeek(cdp, assetIds, telemetryAcc, {
      prevOpId: finalDragPrevOpId,
      prevTimelineFrames: null,
    });
    await flushPageTelemetry(cdp, telemetryAcc, { recordCohorts: false });

    // Dedicated 60 s single-track 540p/30fps workload + separated single-track memory accounting
    await seedComposition(katorRun.connectionPayload, 'singleTrack60s');
    await reloadEditor(cdp);
    await waitForEditorReady(cdp, katorRun.connectionPayload);
    await installTelemetryHooks(cdp);
    const singleTrackResult = await runPlaybackWorkload(cdp, PLAYBACK_SECONDS, {
      checkMultiTrackSync: false,
      onSampleMemory: () => {
        const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
        if (m) singleTrackEditSamples.push(m);
      },
    });
    if (singleTrackResult.playback.interrupted) {
      interruptedWorkloads.add('singleTrackPlayback');
    }
    const mSingleEnd = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
    if (mSingleEnd) singleTrackEditSamples.push(mSingleEnd);
    await flushPageTelemetry(cdp, telemetryAcc, { recordCohorts: false });

    // Dedicated 60 s multi-track 540p/30fps playback & sync workload
    await seedComposition(katorRun.connectionPayload, 'multiTrack60s');
    await reloadEditor(cdp);
    await waitForEditorReady(cdp, katorRun.connectionPayload);
    await installTelemetryHooks(cdp);
    const multiTrackResult = await runPlaybackWorkload(cdp, PLAYBACK_SECONDS, {
      checkMultiTrackSync: true,
      onSampleMemory: () => {
        const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
        if (m) multiTrackEditSamples.push(m);
      },
    });
    if (multiTrackResult.playback.interrupted) {
      interruptedWorkloads.add('multiTrackPlayback');
    }
    await flushPageTelemetry(cdp, telemetryAcc, { recordCohorts: false });

    // Optional 2-hour endurance loop with <= 5 s timestamped sampling & minutes 10-20 vs 110-120 windows
    const earlyWindowSamples = [];
    const lateWindowSamples = [];
    const enduranceTimestampedSamples = [];
    let enduranceStats = {
      configuredSec: ENDURANCE_SECONDS,
      actualDurationSec: 0,
      cyclesCompleted: 0,
      sampleCount: 0,
      failures: 0,
      crashes: 0,
      earlyWindowMedianMb: null,
      lateWindowMedianMb: null,
      memoryGrowthMb: null,
      timestampedSamples: enduranceTimestampedSamples,
    };
    if (ENDURANCE_SECONDS > 0) {
      const enduranceStartMs = Date.now();
      const enduranceEndMs = enduranceStartMs + ENDURANCE_SECONDS * 1000;
      let currentPhase = 'cycle_playback';
      const memSampler = setInterval(() => {
        const elapsedSec = Number(((Date.now() - enduranceStartMs) / 1000).toFixed(1));
        const m = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
        if (!m) return;
        enduranceStats.sampleCount += 1;
        enduranceTimestampedSamples.push({
          elapsedSec,
          phase: currentPhase,
          totalPrivateWsMb: m.totalPrivateWsMb,
        });
        if (elapsedSec >= 600 && elapsedSec <= 1200) {
          earlyWindowSamples.push(m.totalPrivateWsMb);
        } else if (elapsedSec >= 6600 && elapsedSec <= 7200) {
          lateWindowSamples.push(m.totalPrivateWsMb);
        }
      }, 5000);

      try {
        while (Date.now() < enduranceEndMs) {
          currentPhase = 'cycle_playback';
          const res = await runPlaybackWorkload(cdp, 15, { checkMultiTrackSync: true });
          if (res.sync.skippedFollowerSamples > 0 || (res.sync.maxAbsDriftMs ?? 999) >= 60) {
            enduranceStats.failures += 1;
          }
          if (browserCrashed || cdp.targetCrashed || katorRun.hasExitedEarly()) {
            enduranceStats.crashes += 1;
          }
          enduranceStats.cyclesCompleted += 1;
        }
      } finally {
        clearInterval(memSampler);
      }
      enduranceStats.actualDurationSec = Number(
        ((Date.now() - enduranceStartMs) / 1000).toFixed(1),
      );
      enduranceStats.earlyWindowMedianMb = percentile(earlyWindowSamples, 50);
      enduranceStats.lateWindowMedianMb = percentile(lateWindowSamples, 50);
      if (
        enduranceStats.earlyWindowMedianMb !== null &&
        enduranceStats.lateWindowMedianMb !== null
      ) {
        enduranceStats.memoryGrowthMb = Number(
          (enduranceStats.lateWindowMedianMb - enduranceStats.earlyWindowMedianMb).toFixed(1),
        );
      }
      await flushPageTelemetry(cdp, telemetryAcc, { recordCohorts: false });
    }

    // Lifecycle recovery: stop server, sample post-close memory, reopen in Chromium, verify frame presentation
    await seedComposition(katorRun.connectionPayload, 'seekStress');
    let lifecycleFailures = 0;
    let lifecycleCompleted = 0;
    for (let c = 0; c < LIFECYCLE_CYCLES; c += 1) {
      try {
        await stopProcess(katorRun.proc);
        const mPostClose = samplePrivateMemoryMb(chrome.pid, null);
        if (!mPostClose) {
          lifecycleFailures += 1;
          continue;
        }
        postCloseSamples.push(mPostClose.totalPrivateWsMb);

        katorRun = await startKatorServer([
          projectDir,
          '--port',
          String(API_PORT),
          '--web-port',
          String(WEB_PORT),
        ]);
        connectionRef.current = katorRun.connectionPayload;
        const snap = await apiJson(katorRun.connectionPayload, '');
        if (snap.status !== 200 || !(snap.body?.metadata?.assets ?? []).length) {
          lifecycleFailures += 1;
          continue;
        }

        await reloadEditor(cdp);
        const reopenedRuler = await waitForEditorReady(cdp, katorRun.connectionPayload);
        await waitForPrimaryMediaReady(cdp);
        await installTelemetryHooks(cdp);
        if (provenance.displayRefreshHz === undefined) {
          provenance.displayRefreshHz = await measureDisplayRefreshHz(cdp);
        }

        const reopenMapper = await getRulerMapper(cdp, reopenedRuler);
        const reopenRange = distributeTimelineTargets(
          reopenMapper.minReachableSec,
          reopenMapper.maxReachableSec,
          4,
          4,
        );
        const reopenY = Math.round(reopenedRuler.top + reopenedRuler.height / 2);
        const prevOpId = await cdp.eval(`(() => window.__perf09.nextOpId)()`);
        const reopenX = await preparePlayheadProbe(cdp, reopenMapper, reopenRange.minSec, {
          kind: 'reopen',
          isFinalTarget: true,
        });
        if (reopenX !== null) {
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: reopenX,
            y: reopenY,
            button: 'left',
            clickCount: 1,
          });
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: reopenX,
            y: reopenY,
            button: 'left',
            clickCount: 1,
          });
        }
        const beforeMismatch = telemetryAcc.assetMismatchCount;
        const beforeUndispatched = telemetryAcc.undispatchedCommits;
        await verifyCommittedSeek(cdp, assetIds, telemetryAcc, {
          prevOpId,
          prevTimelineFrames: null,
        });
        if (
          telemetryAcc.assetMismatchCount > beforeMismatch ||
          telemetryAcc.undispatchedCommits > beforeUndispatched
        ) {
          lifecycleFailures += 1;
          continue;
        }

        const mReopen = samplePrivateMemoryMb(chrome.pid, katorRun.proc.pid);
        if (mReopen) {
          postReopenSamples.push(mReopen.totalPrivateWsMb);
        }
        if (!mReopen || mReopen.totalPrivateWsMb > 1000) {
          lifecycleFailures += 1;
          continue;
        }
        lifecycleCompleted += 1;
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
        startupProfiles,
      },
      cohortRuns: cohortRunStats,
      memoryPrivateWorkingSetMb: {
        source: memorySource,
        idleMedianMb: percentile(idleSamples, 50),
        postSeekIdleMedianMb: percentile(postSeekIdleSamples, 50),
        singleTrackEditPeakMb: singleTrackEditSamples.length
          ? Math.max(...singleTrackEditSamples.map((s) => s.totalPrivateWsMb))
          : null,
        multiTrackEditPeakMb: multiTrackEditSamples.length
          ? Math.max(...multiTrackEditSamples.map((s) => s.totalPrivateWsMb))
          : null,
        postCloseMedianMb: percentile(postCloseSamples, 50),
        postReopenMedianMb: percentile(postReopenSamples, 50),
      },
      interruptedWorkloads: Array.from(interruptedWorkloads),
      seeks: {
        usingProxySrc: telemetryAcc.usingProxySrc,
        mediaErrors: telemetryAcc.mediaErrors,
        stuckSeeks: telemetryAcc.stuckSeeks,
        undispatchedCommits: telemetryAcc.undispatchedCommits,
        assetMismatchCount: telemetryAcc.assetMismatchCount,
        playheadFeedbackCount: telemetryAcc.playheadFeedbackMs.length,
        playheadFeedbackP50Ms: percentile(telemetryAcc.playheadFeedbackMs, 50),
        playheadFeedbackP95Ms: percentile(telemetryAcc.playheadFeedbackMs, 95),
        playheadPointerToMutationP50Ms: percentile(telemetryAcc.playheadPointerToMutationMs, 50),
        playheadPointerToMutationP95Ms: percentile(telemetryAcc.playheadPointerToMutationMs, 95),
        playheadInputDelayP50Ms: percentile(telemetryAcc.playheadInputDelayMs, 50),
        playheadInputDelayP95Ms: percentile(telemetryAcc.playheadInputDelayMs, 95),
        playheadCdpToRafP50Ms: percentile(telemetryAcc.playheadCdpToRafMs, 50),
        playheadCdpToRafP95Ms: percentile(telemetryAcc.playheadCdpToRafMs, 95),
        playheadAccounting: {
          ...telemetryAcc.playheadAccounting,
          missingObservations: Math.max(
            0,
            telemetryAcc.playheadAccounting.dispatched -
              telemetryAcc.playheadAccounting.verified -
              telemetryAcc.playheadAccounting.noOpTargets -
              telemetryAcc.playheadAccounting.supersededDragTargets -
              telemetryAcc.playheadAccounting.mismatchedAtRaf -
              telemetryAcc.playheadAccounting.offRuler -
              telemetryAcc.playheadAccounting.invalidCoordinates,
          ),
        },
        coldSeekCount: telemetryAcc.coldSeekLatenciesMs.length,
        coldSeekP95Ms: percentile(telemetryAcc.coldSeekLatenciesMs, 95),
        warmIntraCount: telemetryAcc.warmIntraLatenciesMs.length,
        warmIntraP50Ms: percentile(telemetryAcc.warmIntraLatenciesMs, 50),
        warmIntraP95Ms: percentile(telemetryAcc.warmIntraLatenciesMs, 95),
        warmCrossCount: telemetryAcc.warmCrossLatenciesMs.length,
        warmCrossP50Ms: percentile(telemetryAcc.warmCrossLatenciesMs, 50),
        warmCrossP95Ms: percentile(telemetryAcc.warmCrossLatenciesMs, 95),
        presentedFrameCount: telemetryAcc.presentedFrameErrorsSec.length,
        presentedFrameMaxErrorSec: telemetryAcc.presentedFrameErrorsSec.length
          ? Number(Math.max(...telemetryAcc.presentedFrameErrorsSec).toFixed(4))
          : null,
      },
      playbackSingleTrack: singleTrackResult.playback,
      playbackMultiTrack: multiTrackResult.playback,
      sync: multiTrackResult.sync,
      lifecycleRecovery: {
        cyclesRequested: LIFECYCLE_CYCLES,
        cyclesCompleted: lifecycleCompleted,
        failures: lifecycleFailures,
      },
      endurance: enduranceStats,
    };
    report.evaluation = evaluatePerf09Checks(report);

    const { jsonPath, mdPath } = writeReportFiles(report);
    completedNormally = true;
    console.log(JSON.stringify(report, null, 2));
    console.log(`\nWrote PERF-09 evidence to: ${jsonPath} and ${mdPath}`);
    if (report.evaluation.overall === 'FAIL') {
      process.exitCode = 1;
    }
  } finally {
    if (!completedNormally) {
      try {
        writeReportFiles(buildPartialSnapshot(), { partial: true });
      } catch {
        // ignore partial write error
      }
    }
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
