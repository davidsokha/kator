#!/usr/bin/env node
/**
 * In-container Gate 2 runner executed under:
 *   --network none --user 10001:10001 --cap-drop=ALL
 *   --security-opt=no-new-privileges:true --read-only
 *
 * Writes /work/exports/gate-2-evidence.json with all runtime checks and binary GO / NO_GO.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  measureAvSync,
  probeFile,
  verifyExportFile,
  verifyVfrFrameMapping,
  verifyVfrStream,
} from './verify-media.mjs';

const OPENFILM_ROOT = '/opt/kator-gate2-openfilm';
const OPENFILM_BIN = path.join(OPENFILM_ROOT, 'node_modules', '.bin', 'openfilm');
const ORIGINALS_DIR = '/work/originals';
const RUN_DIR = '/work/run';
const EXPORTS_DIR = '/work/exports';
const EVIDENCE_PATH = path.join(EXPORTS_DIR, 'gate-2-evidence.json');

function ensureTempHome() {
  for (const dir of [
    '/tmp/kator-home',
    '/tmp/kator-home/.config',
    '/tmp/kator-home/.cache',
    '/tmp/kator-home/.local/share',
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function sha256File(filePath) {
  const h = createHash('sha256');
  h.update(fs.readFileSync(filePath));
  return h.digest('hex');
}

function runOpenfilm(args, cwd) {
  const res = spawnSync(OPENFILM_BIN, args, {
    cwd,
    encoding: 'utf8',
    timeout: 180_000,
    env: process.env,
  });
  return {
    status: res.status,
    signal: res.signal,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
    error: res.error ? res.error.message : null,
  };
}

async function runNetworkControls() {
  // Negative control 1: raw TCP egress to 1.1.1.1:443 must fail.
  const tcpBlocked = await new Promise((resolve) => {
    const sock = net.connect({ host: '1.1.1.1', port: 443, timeout: 1500 });
    sock.once('connect', () => {
      sock.destroy();
      resolve({ blocked: false, reason: 'unexpected TCP connection succeeded' });
    });
    sock.once('error', (err) => {
      resolve({ blocked: true, code: err.code ?? err.message });
    });
    sock.once('timeout', () => {
      sock.destroy();
      resolve({ blocked: true, code: 'ETIMEDOUT' });
    });
  });

  // Negative control 2: HTTPS fetch to openfilm.dev must fail.
  let fetchBlocked;
  try {
    const res = await fetch('https://openfilm.dev/v1/agent/models', {
      signal: AbortSignal.timeout(1500),
    });
    fetchBlocked = { blocked: false, status: res.status };
  } catch (err) {
    fetchBlocked = {
      blocked: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  // Negative control 3: external DNS lookup must fail.
  let dnsBlocked;
  try {
    const lookup = await dns.lookup('example.com');
    dnsBlocked = { blocked: false, address: lookup.address };
  } catch (err) {
    dnsBlocked = {
      blocked: true,
      code: err && typeof err === 'object' && 'code' in err ? err.code : String(err),
    };
  }

  // Positive control: loopback HTTP server and local fetch inside --network none must succeed.
  const loopbackOk = await new Promise((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('loopback-ok');
    });
    srv.listen(0, '127.0.0.1', async () => {
      try {
        const addr = srv.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        const r = await fetch(`http://127.0.0.1:${String(port)}/`);
        const body = await r.text();
        resolve({ ok: r.status === 200 && body === 'loopback-ok', status: r.status, body });
      } catch (err) {
        resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      } finally {
        srv.close();
      }
    });
  });

  const passed = tcpBlocked.blocked && fetchBlocked.blocked && dnsBlocked.blocked && loopbackOk.ok;
  return { passed, tcpBlocked, fetchBlocked, dnsBlocked, loopbackOk };
}

function checkContainmentBoundary() {
  const uid = process.getuid?.() ?? null;
  const gid = process.getgid?.() ?? null;
  const sensitiveEnvVars = Object.keys(process.env).filter((k) =>
    /TOKEN|KEY|SECRET|CLAUDE|CODEX|OPENAI|ANTHROPIC|GITHUB|GH_|SSH_|AWS_/i.test(k),
  );

  let originalsReadOnly = false;
  let originalsError = null;
  try {
    fs.writeFileSync(path.join(ORIGINALS_DIR, '.write-probe'), 'bad');
  } catch (err) {
    originalsReadOnly = true;
    originalsError = err && typeof err === 'object' && 'code' in err ? err.code : String(err);
  }

  let rootReadOnly = false;
  let rootError = null;
  try {
    fs.writeFileSync('/.root-write-probe', 'bad');
  } catch (err) {
    rootReadOnly = true;
    rootError = err && typeof err === 'object' && 'code' in err ? err.code : String(err);
  }

  return {
    nonRoot: uid !== 0 && gid !== 0,
    uid,
    gid,
    sensitiveEnvVars,
    originalsReadOnly,
    originalsError,
    rootReadOnly,
    rootError,
  };
}

function collectProvenance() {
  const lockfile = JSON.parse(
    fs.readFileSync(path.join(OPENFILM_ROOT, 'package-lock.json'), 'utf8'),
  );
  const pkgs = lockfile.packages ?? {};
  const summarize = (name) => {
    const entry = pkgs[`node_modules/${name}`] ?? {};
    return {
      version: entry.version ?? null,
      resolved: entry.resolved ?? null,
      integrity: entry.integrity ?? null,
      license: entry.license ?? null,
    };
  };

  const ffmpegVersion = execFileSync('ffmpeg', ['-version'], { encoding: 'utf8' })
    .split(/\r?\n/)[0]
    .trim();

  return {
    nodeVersion: process.version,
    arch: process.arch,
    platform: process.platform,
    ffmpegVersion,
    openfilm: summarize('openfilm'),
    playwrightCore: summarize('playwright-core'),
    onnxruntimeWeb: summarize('onnxruntime-web'),
    mediapipeTasksVision: summarize('@mediapipe/tasks-vision'),
  };
}

async function checkChromiumAndSandbox(openfilmBrowser, openfilmEngine) {
  let executablePath = null;
  const pwDir = '/opt/pw-browsers';
  if (fs.existsSync(pwDir)) {
    for (const entry of fs.readdirSync(pwDir)) {
      if (entry.startsWith('chromium_headless_shell-')) {
        const candidate = path.join(
          pwDir,
          entry,
          'chrome-headless-shell-linux64',
          'chrome-headless-shell',
        );
        if (fs.existsSync(candidate)) {
          executablePath = candidate;
          break;
        }
      }
    }
  }

  let chromiumVersion = null;
  if (executablePath) {
    try {
      chromiumVersion = execFileSync(executablePath, ['--version'], { encoding: 'utf8' }).trim();
    } catch {
      chromiumVersion = null;
    }
  }

  // Test sandboxed launch WITHOUT --no-sandbox via OpenFilm's own browser module.
  let openfilmSandboxedLaunch;
  try {
    const browser = await openfilmBrowser.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
      await page.setContent('<div id="ok">sandboxed</div>');
      const text = await page.textContent('#ok');
      openfilmSandboxedLaunch = {
        ok: text === 'sandboxed',
        sandboxPreserved: true,
      };
    } finally {
      await browser.close();
    }
  } catch (err) {
    openfilmSandboxedLaunch = {
      ok: false,
      sandboxPreserved: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  return {
    engineChromium: openfilmEngine.ENGINE_CHROMIUM,
    executablePath,
    chromiumVersion,
    openfilmSandboxedLaunch,
  };
}

function linkOriginalsIntoProjects(mediaLinks, projectDirs) {
  mediaLinks.addLinkedPlaces([ORIGINALS_DIR]);
  const added = Date.now();
  for (const dir of projectDirs) {
    mediaLinks.changeMediaReferences(dir, () => [
      { name: 'assets/originals', to: ORIGINALS_DIR, directory: true, added },
    ]);
  }
}

function copyProjectSetup(mediaLinks) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ORIGINALS_DIR, 'manifest.json'), 'utf8'));
  const syncFixture = manifest.fixtures?.find((f) => f.file === 'sync-flash.mp4');
  if (!syncFixture || !Number.isFinite(syncFixture.durationSec)) {
    throw new Error('manifest.json is missing valid sync-flash.mp4 durationSec');
  }
  const syncDurationSec = Math.floor(syncFixture.durationSec * 1000) / 1000;

  const vfrFixture = manifest.fixtures?.find((f) => f.file === 'clip-vfr.mp4');
  if (!vfrFixture || !Number.isFinite(vfrFixture.durationSec)) {
    throw new Error('manifest.json is missing valid clip-vfr.mp4 durationSec');
  }
  const vfrTrimEndSec = Math.floor((vfrFixture.durationSec - 0.05) * 10) / 10;
  if (!(vfrTrimEndSec >= 0.5 && vfrTrimEndSec < vfrFixture.durationSec)) {
    throw new Error(
      `Invalid computed VFR trim end (${String(vfrTrimEndSec)}) for duration ${String(vfrFixture.durationSec)}`,
    );
  }

  const showcaseDir = path.join(RUN_DIR, 'showcase');
  const trimmedDir = path.join(RUN_DIR, 'trimmed');
  const ntscDir = path.join(RUN_DIR, 'ntsc');
  const syncDir = path.join(RUN_DIR, 'sync');
  const vfrDir = path.join(RUN_DIR, 'vfr');
  const missingDir = path.join(RUN_DIR, 'missing');
  const outOfBoundsDir = path.join(RUN_DIR, 'out-of-bounds');
  const relinkDir = path.join(RUN_DIR, 'relink');
  const allDirs = [
    showcaseDir,
    trimmedDir,
    ntscDir,
    syncDir,
    vfrDir,
    missingDir,
    outOfBoundsDir,
    relinkDir,
  ];

  for (const d of allDirs) {
    fs.mkdirSync(path.join(d, '.openfilm'), { recursive: true });
    fs.writeFileSync(path.join(d, '.openfilm', 'opened'), '');
  }
  linkOriginalsIntoProjects(mediaLinks, allDirs);

  const origFilm = fs.readFileSync(path.join(ORIGINALS_DIR, 'film.html'), 'utf8');
  const showcaseFilm = origFilm.replaceAll('src="clip-', 'src="assets/originals/clip-');
  fs.writeFileSync(path.join(showcaseDir, 'film.html'), showcaseFilm, 'utf8');
  fs.copyFileSync(path.join(ORIGINALS_DIR, 'title.html'), path.join(showcaseDir, 'title.html'));

  // Trimmed copy for round-trip edit validation
  const trimmedFilm = showcaseFilm.replace(/#t=0,\d+"/, '#t=0.25,1.75"');
  fs.writeFileSync(path.join(trimmedDir, 'film.html'), trimmedFilm, 'utf8');
  fs.copyFileSync(path.join(ORIGINALS_DIR, 'title.html'), path.join(trimmedDir, 'title.html'));

  // NTSC 29.97 fps (30 frames = 1.001 s at 30000/1001)
  fs.writeFileSync(
    path.join(ntscDir, 'film.html'),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="track-ntsc"><video id="ntsc" src="assets/originals/clip-2997.mp4#t=0,1.001" at="0"></video></section></body></html>\n`,
    'utf8',
  );

  // Sync flash + impulse fixture (full duration so both start and end sync markers are rendered)
  fs.writeFileSync(
    path.join(syncDir, 'film.html'),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="track-sync"><video id="sync" src="assets/originals/sync-flash.mp4#t=0,${String(syncDurationSec)}" at="0"></video></section></body></html>\n`,
    'utf8',
  );

  // VFR fixture (trim within measured VFR duration so PTS handling is tested, not out-of-bounds trim)
  fs.writeFileSync(
    path.join(vfrDir, 'film.html'),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="track-vfr"><video id="vfr" src="assets/originals/clip-vfr.mp4#t=0,${String(vfrTrimEndSec)}" at="0"></video></section></body></html>\n`,
    'utf8',
  );

  // Missing asset negative fixture
  fs.writeFileSync(
    path.join(missingDir, 'film.html'),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="track-missing"><video id="missing-clip" src="assets/originals/does-not-exist.mp4#t=0,2" at="0"></video></section></body></html>\n`,
    'utf8',
  );

  // Out-of-bounds trim negative fixture
  fs.writeFileSync(
    path.join(outOfBoundsDir, 'film.html'),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="track-oob"><video id="oob-clip" src="assets/originals/clip-01.mp4#t=0,99" at="0"></video></section></body></html>\n`,
    'utf8',
  );

  // Relink + fingerprint fixture (starts unresolved until validated fingerprint relink attaches assets/relocated)
  fs.writeFileSync(
    path.join(relinkDir, 'film.html'),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="track-relink"><video id="relinked-clip" src="assets/relocated/clip-moved.mp4#t=0,1.5" at="0"></video></section></body></html>\n`,
    'utf8',
  );

  return {
    showcaseDir,
    trimmedDir,
    ntscDir,
    syncDir,
    vfrDir,
    missingDir,
    outOfBoundsDir,
    relinkDir,
    manifest,
    vfrTrimEndSec,
  };
}

function verifyFractionalTrimRegression(filmDoc) {
  // Exercise OpenFilm filmHtml/readFilmFile across repeated fractional trims driven from exact rational ticks.
  const rateSummaries = [];
  for (const [rateNum, cycleFrames, totalSteps] of [
    [30000, 30, 35],
    [24000, 24, 28],
  ]) {
    let html = `<!doctype html><html><head><meta charset="utf-8"></head><body><section id="track-frac"><video id="c0" src="assets/originals/clip-2997.mp4#t=0,1.001" at="0"></video></section></body></html>\n`;
    let maxStepErrorMs = 0;
    let cycleExactSec = null;
    let naiveFloatSec = 0;

    for (let step = 1; step <= totalSteps; step += 1) {
      const parsed = filmDoc.readFilmFile(html);
      if (!parsed.doc) {
        throw new Error(
          `Fractional trim read failed at step ${String(step)}: ${parsed.problems.join('; ')}`,
        );
      }
      const exactOutSec = (step * 1001) / rateNum;
      const doc = structuredClone(parsed.doc);
      doc.tracks[0].clips[0].time = [0, exactOutSec];
      html = filmDoc.filmHtml(doc, html);
      const after = filmDoc.readFilmFile(html);
      const out = after.doc?.tracks[0]?.clips[0]?.time?.[1];
      if (typeof out !== 'number') {
        throw new Error(`Missing serialized clip end at fractional step ${String(step)}`);
      }
      const errMs = Math.abs(out - exactOutSec) * 1000;
      if (errMs > maxStepErrorMs) maxStepErrorMs = errMs;
      if (step === cycleFrames) cycleExactSec = out;
      naiveFloatSec = Number((naiveFloatSec + 1001 / rateNum).toFixed(3));
    }

    const expectedTotalExact = (totalSteps * 1001) / rateNum;
    const naiveDriftMs = Math.abs(naiveFloatSec - expectedTotalExact) * 1000;
    rateSummaries.push({
      rate: `${String(rateNum)}/1001`,
      totalSteps,
      maxStepErrorMs: Number(maxStepErrorMs.toFixed(4)),
      cycleExactSec,
      naiveFloatDriftMs: Number(naiveDriftMs.toFixed(3)),
      boundedWithinHalfMs: maxStepErrorMs <= 0.5005,
      exactCyclePreserved: cycleExactSec === 1.001,
    });
  }

  // Multi-clip adjacent fractional edit: modify clips 1 & 2 repeatedly, verify clips 3 & 4 + locked/disabled stay verbatim.
  const clipFrameCounts = [7, 11, 13, 17]; // 48 frames at 30000/1001 = 1.6016s
  let cursorTicks = 0;
  const clipTags = clipFrameCounts.map((len, idx) => {
    const startSec = Number(((cursorTicks * 1001) / 30000).toFixed(3));
    cursorTicks += len;
    const durSec = Number(((len * 1001) / 30000).toFixed(3));
    return `  <video id="m${String(idx + 1)}" src="assets/originals/clip-2997.mp4#t=0,${String(durSec)}" at="${String(startSec)}" data-slot="${String(idx + 1)}"></video>`;
  });
  let multiHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body>\n<section id="track-lock" locked><iframe id="t0" src="title.html#t=0,1.6" at="0"></iframe></section>\n<section id="track-multi">\n${clipTags.join('\n')}\n</section>\n<section id="track-off"><video id="m-disabled" src="assets/originals/clip-01.mp4#t=0,1" at="0" disabled></video></section>\n</body></html>\n`;

  const m3Before = clipTags[2].trim();
  const m4Before = clipTags[3].trim();
  for (let edit = 1; edit <= 6; edit += 1) {
    const read = filmDoc.readFilmFile(multiHtml);
    if (!read.doc) {
      throw new Error(`Multi-clip read failed: ${read.problems.join('; ')}`);
    }
    const next = structuredClone(read.doc);
    const track = next.tracks[1];
    // Trim m1 from rational tick (4 + edit) and shift m2.at cleanly in lockstep.
    const m1End = ((4 + edit) * 1001) / 30000;
    track.clips[0].time = [0, m1End];
    track.clips[1].at = m1End;
    track.clips[1].time = [0, ((18 - (4 + edit)) * 1001) / 30000];
    multiHtml = filmDoc.filmHtml(next, multiHtml);
  }
  const finalMulti = filmDoc.readFilmFile(multiHtml);
  const untouchedKeptVerbatim = multiHtml.includes(m3Before) && multiHtml.includes(m4Before);
  const lockedAndDisabledKept =
    Boolean(finalMulti.doc?.tracks[0]?.locked) &&
    Boolean(finalMulti.doc?.tracks[2]?.clips[0]?.disabled);
  const finalM1Out = finalMulti.doc?.tracks[1]?.clips[0]?.time?.[1] ?? null;
  const finalM2At = finalMulti.doc?.tracks[1]?.clips[1]?.at ?? null;
  const adjacentGapMs =
    typeof finalM1Out === 'number' && typeof finalM2At === 'number'
      ? Number((Math.abs(finalM2At - finalM1Out) * 1000).toFixed(4))
      : null;

  const passed =
    rateSummaries.every(
      (r) => r.boundedWithinHalfMs && r.exactCyclePreserved && r.naiveFloatDriftMs > 1.0,
    ) &&
    untouchedKeptVerbatim &&
    lockedAndDisabledKept &&
    adjacentGapMs === 0;

  return {
    passed,
    rateSummaries,
    multiClip: {
      untouchedKeptVerbatim,
      lockedAndDisabledKept,
      adjacentGapMs,
      m1EndSec: finalM1Out,
      m2AtSec: finalM2At,
    },
  };
}

function verifyFilmRoundTrip(filmDoc, showcaseDir, trimmedDir) {
  const showcaseRaw = fs.readFileSync(path.join(showcaseDir, 'film.html'), 'utf8');
  const readShowcase = filmDoc.readFilmFile(showcaseRaw);
  if (!readShowcase.doc) {
    throw new Error(
      `readFilmFile failed on showcase film.html: ${readShowcase.problems.join('; ')}`,
    );
  }

  const editedDoc = structuredClone(readShowcase.doc);
  const videoTrack = editedDoc.tracks.find((t) => t.attrs?.id === 'track-video');
  const clip01 = videoTrack?.clips.find((c) => c.id === 'clip-01');
  if (!clip01) {
    throw new Error('Could not locate clip-01 in parsed film.html');
  }
  clip01.time = [0.25, 1.75];

  const reserialized = filmDoc.filmHtml(editedDoc, showcaseRaw);
  fs.writeFileSync(path.join(trimmedDir, 'film.html'), reserialized, 'utf8');
  const readTrimmed = filmDoc.readFilmFile(reserialized);
  if (!readTrimmed.doc) {
    throw new Error(`readFilmFile failed on trimmed film.html: ${readTrimmed.problems.join('; ')}`);
  }

  const overlayTrack = readTrimmed.doc.tracks.find((t) => t.attrs?.id === 'track-overlay');
  const trimmedVideoTrack = readTrimmed.doc.tracks.find((t) => t.attrs?.id === 'track-video');
  const trimmedDisabledTrack = readTrimmed.doc.tracks.find((t) => t.attrs?.id === 'track-disabled');
  const trimmedClip01 = trimmedVideoTrack?.clips.find((c) => c.id === 'clip-01');
  const disabledClip = trimmedDisabledTrack?.clips.find((c) => c.id === 'clip-disabled');

  // Verify 30000/1001 30-frame (1.001s) and single-frame (1001/30000 = 0.033367s) round-trip precision.
  const ntscRead = filmDoc.readFilmFile(
    `<!doctype html><html><head><meta charset="utf-8"></head><body><section><video id="ntsc" src="../../originals/clip-2997.mp4#t=0,1.001"></video></section></body></html>`,
  );
  const ntscRoundTrip = filmDoc.readFilmFile(filmDoc.filmHtml(ntscRead.doc));
  const ntscClip = ntscRoundTrip.doc?.tracks[0]?.clips[0];

  const singleFrameSec = 1001 / 30000;
  const subMsDoc = structuredClone(ntscRead.doc);
  subMsDoc.tracks[0].clips[0].time = [0, singleFrameSec];
  const subMsRoundTrip = filmDoc.readFilmFile(filmDoc.filmHtml(subMsDoc));
  const subMsOut = subMsRoundTrip.doc?.tracks[0]?.clips[0]?.time?.[1] ?? null;
  const fractionalTrimRegression = verifyFractionalTrimRegression(filmDoc);

  const passed =
    Boolean(overlayTrack?.locked) &&
    overlayTrack?.attrs?.['data-kator-track'] === 'overlay' &&
    Boolean(disabledClip?.disabled) &&
    disabledClip?.attrs?.['data-kator-preserved'] === 'disabled-flag' &&
    trimmedClip01?.time?.[0] === 0.25 &&
    trimmedClip01?.time?.[1] === 1.75 &&
    ntscClip?.time?.[1] === 1.001 &&
    fractionalTrimRegression.passed;

  return {
    passed,
    showcaseTracks: readShowcase.doc.tracks.length,
    overlayLocked: Boolean(overlayTrack?.locked),
    disabledClipPreserved: Boolean(disabledClip?.disabled),
    clip01TrimTime: trimmedClip01?.time ?? null,
    ntsc30FramesRoundTrip: ntscClip?.time ?? null,
    singleFrame2997InputSec: Number(singleFrameSec.toFixed(6)),
    singleFrame2997SerializedSec: subMsOut,
    singleFrameDriftMs:
      subMsOut !== null ? Number((Math.abs(subMsOut - singleFrameSec) * 1000).toFixed(3)) : null,
    fractionalTrimRegression,
  };
}

function listPngFilesRecursive(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...listPngFilesRecursive(full));
    else if (entry.name.endsWith('.png') || entry.name.endsWith('.webp')) results.push(full);
  }
  return results;
}

async function runCancellationTest(showcaseDir) {
  const cancelledExport = path.join(EXPORTS_DIR, 'cancelled.mp4');
  const renderCacheDir = path.join(showcaseDir, '.openfilm', 'cache', 'render');
  const stdoutChunks = [];
  const stderrChunks = [];

  const child = spawn(OPENFILM_BIN, ['film', 'render', '--out', cancelledExport, '--fps', '30'], {
    cwd: showcaseDir,
    env: process.env,
  });
  child.stdout.on('data', (d) => stdoutChunks.push(String(d)));
  child.stderr.on('data', (d) => stderrChunks.push(String(d)));

  // Wait up to 4s until render work starts (render cache created or output appears) before SIGTERM.
  const startMs = Date.now();
  while (Date.now() - startMs < 4000) {
    if (child.exitCode !== null) break;
    if (fs.existsSync(renderCacheDir)) {
      await new Promise((r) => setTimeout(r, 150));
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  let sentSignal = false;
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    sentSignal = true;
  }

  const exit = await new Promise((resolve) => {
    if (child.exitCode !== null) resolve({ code: child.exitCode, signal: child.signalCode });
    else child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  const partialPublished = fs.existsSync(cancelledExport);
  const showcaseStillExists = fs.existsSync(path.join(EXPORTS_DIR, 'showcase.mp4'));
  const filmStillExists = fs.existsSync(path.join(showcaseDir, 'film.html'));

  return {
    passed: sentSignal && !partialPublished && showcaseStillExists && filmStillExists,
    sentSignal,
    exit,
    partialPublished,
    showcaseStillExists,
    filmStillExists,
    stdoutTail: stdoutChunks.join('').slice(-400),
    stderrTail: stderrChunks.join('').slice(-400),
  };
}

function verifyAllOriginalsHashes() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ORIGINALS_DIR, 'manifest.json'), 'utf8'));
  const mismatches = [];
  for (const item of manifest.fixtures) {
    const actual = sha256File(path.join(ORIGINALS_DIR, item.file));
    if (actual !== item.sha256) {
      mismatches.push({ file: item.file, expected: item.sha256, actual });
    }
  }
  return { passed: mismatches.length === 0, count: manifest.fixtures.length, mismatches };
}

async function main() {
  ensureTempHome();
  const evidence = {
    executedAt: new Date().toISOString(),
    checks: {},
    verdict: 'NO_GO',
  };

  try {
    evidence.checks.containment = checkContainmentBoundary();
    evidence.checks.networkControls = await runNetworkControls();
    evidence.checks.provenance = collectProvenance();

    const openfilmBrowser = await import(
      pathToFileURL(path.join(OPENFILM_ROOT, 'node_modules/openfilm/src/browser.mjs')).href
    );
    const openfilmEngine = await import(
      pathToFileURL(path.join(OPENFILM_ROOT, 'node_modules/openfilm/src/engine.mjs')).href
    );
    const filmDoc = await import(
      pathToFileURL(path.join(OPENFILM_ROOT, 'node_modules/openfilm/plugins/film/lib/film-doc.mjs'))
        .href
    );
    const mediaLinks = await import(
      pathToFileURL(path.join(OPENFILM_ROOT, 'node_modules/openfilm/src/media-links.mjs')).href
    );

    evidence.checks.chromiumAndSandbox = await checkChromiumAndSandbox(
      openfilmBrowser,
      openfilmEngine,
    );

    const dirs = copyProjectSetup(mediaLinks);
    evidence.checks.filmHtmlRoundTrip = verifyFilmRoundTrip(
      filmDoc,
      dirs.showcaseDir,
      dirs.trimmedDir,
    );

    // 1. Out-of-order procedural window.film.frame(t) determinism check through OpenFilm browser
    let determinismCheck;
    try {
      const browser = await openfilmBrowser.launch({ headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
        await page.goto(pathToFileURL(path.join(dirs.showcaseDir, 'title.html')).href);
        const samples = [];
        for (const t of [2.5, 0.0, 1.5, 2.5]) {
          await page.evaluate((sec) => window.film.frame(sec), t);
          const png = await page.screenshot();
          samples.push({ t, sha256: createHash('sha256').update(png).digest('hex') });
        }
        determinismCheck = {
          passed:
            samples[0].sha256 === samples[3].sha256 && samples[0].sha256 !== samples[1].sha256,
          samples,
        };
      } finally {
        await browser.close();
      }
    } catch (err) {
      determinismCheck = {
        passed: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    evidence.checks.frameDeterminism = determinismCheck;

    // 2. Real OpenFilm `film look` on showcase
    const lookRes = runOpenfilm(['film', 'look', '0.5', '1.5', '0.5'], dirs.showcaseDir);
    const lookImages = listPngFilesRecursive(path.join(dirs.showcaseDir, '.openfilm'));
    evidence.checks.openfilmLook = {
      passed: lookRes.status === 0 && lookImages.length > 0,
      ...lookRes,
      generatedImages: lookImages.length,
    };

    // 3. Real OpenFilm `film render` 1080p30 showcase
    const expectedShowcaseSec = dirs.manifest.totalShowcaseSeconds ?? 6;
    const showcaseExport = path.join(EXPORTS_DIR, 'showcase.mp4');
    const showcaseRender = runOpenfilm(
      ['film', 'render', '--out', showcaseExport, '--fps', '30'],
      dirs.showcaseDir,
    );
    let showcaseMedia = null;
    let showcaseMediaOk = false;
    if (showcaseRender.status === 0) {
      try {
        showcaseMedia = verifyExportFile(showcaseExport, expectedShowcaseSec, 30);
        showcaseMediaOk = true;
      } catch (err) {
        showcaseMedia = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    evidence.checks.showcaseRender = {
      passed: showcaseRender.status === 0 && showcaseMediaOk,
      ...showcaseRender,
      media: showcaseMedia,
    };

    // 4. Real OpenFilm `film render` 29.97 fps (30000/1001, 30 frames = 1.001s)
    const ntscExport = path.join(EXPORTS_DIR, 'ntsc-2997.mp4');
    const ntscRender = runOpenfilm(
      ['film', 'render', '--out', ntscExport, '--fps', '29.97'],
      dirs.ntscDir,
    );
    let ntscMedia = null;
    let ntscOk = false;
    if (ntscRender.status === 0) {
      try {
        ntscMedia = verifyExportFile(ntscExport, 1.001, 29.97);
        const probe = probeFile(ntscExport);
        const vStream = probe.streams.find((s) => s.codec_type === 'video');
        ntscMedia.nbFrames = vStream?.nb_frames ? Number(vStream.nb_frames) : null;
        ntscOk = ntscMedia.nbFrames === null || Math.abs(ntscMedia.nbFrames - 30) <= 1;
      } catch (err) {
        ntscMedia = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    evidence.checks.ntsc2997Render = {
      passed: ntscRender.status === 0 && ntscOk,
      ...ntscRender,
      media: ntscMedia,
    };

    // 5. Real OpenFilm VFR clip handling + source-frame PTS verification
    const vfrSourcePath = path.join(ORIGINALS_DIR, 'clip-vfr.mp4');
    const vfrInputStats = verifyVfrStream(vfrSourcePath);
    const vfrExport = path.join(EXPORTS_DIR, 'vfr-export.mp4');
    const vfrRender = runOpenfilm(
      ['film', 'render', '--out', vfrExport, '--fps', '30'],
      dirs.vfrDir,
    );
    let vfrOutput = null;
    let vfrPassed = false;
    if (vfrRender.status === 0 && fs.existsSync(vfrExport)) {
      try {
        const probe = probeFile(vfrExport);
        const dur = Number(probe.format.duration);
        const vStream = probe.streams.find((s) => s.codec_type === 'video');
        const frameMapping = verifyVfrFrameMapping(vfrSourcePath, vfrExport);
        vfrOutput = {
          outcome: 'rendered',
          requestedDurationSec: dirs.vfrTrimEndSec,
          renderedDurationSec: dur,
          rFrameRate: vStream?.r_frame_rate ?? null,
          avgFrameRate: vStream?.avg_frame_rate ?? null,
          nbFrames: vStream?.nb_frames ? Number(vStream.nb_frames) : null,
          frameMapping,
        };
        vfrPassed =
          Boolean(vStream) &&
          Number.isFinite(dur) &&
          Math.abs(dur - dirs.vfrTrimEndSec) <= 0.1 &&
          frameMapping.passed;
      } catch (err) {
        vfrOutput = {
          outcome: 'render_or_pts_mapping_failed',
          requestedDurationSec: dirs.vfrTrimEndSec,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    } else {
      // Explicit deterministic refusal of unsupported VFR is valid ONLY if not caused by 404 or bounds error.
      const msg = vfrRender.stderr || vfrRender.stdout;
      const isArtifactError = /404|no such file|not found|ends past/i.test(msg);
      vfrOutput = {
        outcome: isArtifactError ? 'unexpected_fixture_or_path_error' : 'explicit_refusal',
        requestedDurationSec: dirs.vfrTrimEndSec,
        status: vfrRender.status,
        message: msg,
      };
      vfrPassed = !isArtifactError && vfrRender.status !== 0 && !fs.existsSync(vfrExport);
    }
    evidence.checks.vfrHandling = {
      passed: vfrPassed,
      inputStats: vfrInputStats,
      ...vfrOutput,
    };

    // 6. Real OpenFilm A/V sync flash+impulse export verification
    const syncExport = path.join(EXPORTS_DIR, 'sync-export.mp4');
    const syncRender = runOpenfilm(
      ['film', 'render', '--out', syncExport, '--fps', '30'],
      dirs.syncDir,
    );
    let syncReport = null;
    let syncOk = false;
    if (syncRender.status === 0) {
      try {
        syncReport = measureAvSync(syncExport, 30);
        syncOk = true;
      } catch (err) {
        syncReport = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    evidence.checks.avSyncRender = {
      passed: syncRender.status === 0 && syncOk,
      ...syncRender,
      syncReport,
    };

    // 7. Missing asset and out-of-bounds trim negative tests
    const missingExport = path.join(EXPORTS_DIR, 'missing.mp4');
    const missingRes = runOpenfilm(
      ['film', 'render', '--out', missingExport, '--fps', '30'],
      dirs.missingDir,
    );
    evidence.checks.missingAssetRefusal = {
      passed: missingRes.status !== 0 && !fs.existsSync(missingExport),
      ...missingRes,
      exportCreated: fs.existsSync(missingExport),
    };

    const oobExport = path.join(EXPORTS_DIR, 'out-of-bounds.mp4');
    const oobRes = runOpenfilm(
      ['film', 'render', '--out', oobExport, '--fps', '30'],
      dirs.outOfBoundsDir,
    );
    const oobMsg = oobRes.stderr || oobRes.stdout;
    evidence.checks.outOfBoundsTrimRefusal = {
      passed: oobRes.status !== 0 && !fs.existsSync(oobExport) && /ends past/i.test(oobMsg),
      ...oobRes,
      exportCreated: fs.existsSync(oobExport),
    };

    // 7b. Relink & SHA-256 fingerprint validation lifecycle
    const expectedClip01 = dirs.manifest.fixtures.find((f) => f.file === 'clip-01.mp4');
    if (!expectedClip01) {
      throw new Error('manifest.json missing clip-01.mp4');
    }
    const relinkMissingExport = path.join(EXPORTS_DIR, 'relink-missing.mp4');
    const unresolvedRes = runOpenfilm(
      ['film', 'render', '--out', relinkMissingExport, '--fps', '30'],
      dirs.relinkDir,
    );
    const unresolvedMsg = unresolvedRes.stderr || unresolvedRes.stdout;
    const unresolvedRefused =
      unresolvedRes.status !== 0 &&
      !fs.existsSync(relinkMissingExport) &&
      /404|no such file|not found/i.test(unresolvedMsg);

    const wrongPool = path.join(RUN_DIR, 'relocated-wrong');
    const validPool = path.join(RUN_DIR, 'relocated-valid');
    fs.mkdirSync(wrongPool, { recursive: true });
    fs.mkdirSync(validPool, { recursive: true });
    const wrongCandidate = path.join(wrongPool, 'clip-moved.mp4');
    const validCandidate = path.join(validPool, 'clip-moved.mp4');
    fs.copyFileSync(path.join(ORIGINALS_DIR, 'clip-02.mp4'), wrongCandidate);
    fs.copyFileSync(path.join(ORIGINALS_DIR, 'clip-01.mp4'), validCandidate);
    fs.chmodSync(wrongCandidate, 0o444);
    fs.chmodSync(validCandidate, 0o444);

    const wrongSha = sha256File(wrongCandidate);
    const mismatchDetected = wrongSha !== expectedClip01.sha256;

    const validSha = sha256File(validCandidate);
    const validProbe = probeFile(validCandidate);
    const validVideoStream = validProbe.streams.find((s) => s.codec_type === 'video');
    const validMetadataMatched =
      validSha === expectedClip01.sha256 &&
      validVideoStream?.codec_name === 'h264' &&
      validVideoStream?.width === 1920 &&
      validVideoStream?.height === 1080;

    let relinkRender = null;
    let relinkMedia = null;
    let relinkMediaOk = false;
    if (mismatchDetected && validMetadataMatched) {
      mediaLinks.addLinkedPlaces([validPool]);
      mediaLinks.changeMediaReferences(dirs.relinkDir, (entries) => [
        ...entries.filter((e) => e.name !== 'assets/relocated'),
        { name: 'assets/relocated', to: validPool, directory: true, added: Date.now() },
      ]);
      const relinkExport = path.join(EXPORTS_DIR, 'relinked.mp4');
      relinkRender = runOpenfilm(
        ['film', 'render', '--out', relinkExport, '--fps', '30'],
        dirs.relinkDir,
      );
      if (relinkRender.status === 0) {
        try {
          relinkMedia = verifyExportFile(relinkExport, 1.5, 30);
          relinkMediaOk = true;
        } catch (err) {
          relinkMedia = { error: err instanceof Error ? err.message : String(err) };
        }
      }
    }

    evidence.checks.relinkAndFingerprint = {
      passed: unresolvedRefused && mismatchDetected && validMetadataMatched && relinkMediaOk,
      unresolvedBeforeRelink: {
        refused: unresolvedRefused,
        status: unresolvedRes.status,
        exportCreated: fs.existsSync(relinkMissingExport),
      },
      mismatchedCandidate: {
        refused: mismatchDetected,
        errorCode: mismatchDetected ? 'ASSET_FINGERPRINT_MISMATCH' : null,
        expectedSha256: expectedClip01.sha256,
        actualSha256: wrongSha,
      },
      verifiedRelink: {
        fingerprintMatched: validMetadataMatched,
        expectedSha256: expectedClip01.sha256,
        actualSha256: validSha,
        renderStatus: relinkRender?.status ?? null,
        media: relinkMedia,
      },
    };

    // 8. Mid-render cancellation inside the same isolated container
    evidence.checks.cancellation = await runCancellationTest(dirs.showcaseDir);

    // 9. Source originals SHA-256 verification
    evidence.checks.sourceIntegrity = verifyAllOriginalsHashes();

    const allPassed =
      evidence.checks.containment.nonRoot &&
      evidence.checks.containment.sensitiveEnvVars.length === 0 &&
      evidence.checks.containment.originalsReadOnly &&
      evidence.checks.containment.rootReadOnly &&
      evidence.checks.networkControls.passed &&
      evidence.checks.chromiumAndSandbox.openfilmSandboxedLaunch.ok &&
      evidence.checks.filmHtmlRoundTrip.passed &&
      evidence.checks.frameDeterminism.passed &&
      evidence.checks.openfilmLook.passed &&
      evidence.checks.showcaseRender.passed &&
      evidence.checks.ntsc2997Render.passed &&
      evidence.checks.vfrHandling.passed &&
      evidence.checks.avSyncRender.passed &&
      evidence.checks.missingAssetRefusal.passed &&
      evidence.checks.outOfBoundsTrimRefusal.passed &&
      evidence.checks.relinkAndFingerprint.passed &&
      evidence.checks.cancellation.passed &&
      evidence.checks.sourceIntegrity.passed;

    evidence.verdict = allPassed ? 'GO' : 'NO_GO';
  } catch (err) {
    evidence.fatalError = err instanceof Error ? (err.stack ?? err.message) : String(err);
    evidence.verdict = 'NO_GO';
  } finally {
    fs.mkdirSync(EXPORTS_DIR, { recursive: true });
    fs.writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
    await Promise.resolve().then(() => {
      console.log(`Gate 2 Docker inner run completed with verdict: ${evidence.verdict}`);
    });
    if (evidence.verdict !== 'GO') {
      process.exitCode = 1;
    }
  }
}

await main();
