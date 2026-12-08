#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function parseArgs(argv) {
  let manifestPath = null;
  let exportPath = null;
  let expectedDuration = null;
  let verifySyncPath = null;
  let verifyVfrPath = null;
  let expectedFps = 30;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--manifest' && argv[i + 1]) {
      manifestPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--export' && argv[i + 1]) {
      exportPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--expected-duration' && argv[i + 1]) {
      expectedDuration = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--verify-sync' && argv[i + 1]) {
      verifySyncPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--verify-vfr' && argv[i + 1]) {
      verifyVfrPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--expected-fps' && argv[i + 1]) {
      expectedFps = Number(argv[i + 1]);
      i += 1;
    }
  }
  if (!manifestPath && !verifySyncPath && !verifyVfrPath && !exportPath) {
    throw new Error(
      'Missing required --manifest <path>, --export <path>, --verify-sync <path>, or --verify-vfr <path>',
    );
  }
  return { manifestPath, exportPath, expectedDuration, verifySyncPath, verifyVfrPath, expectedFps };
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export function probeFile(filePath) {
  const stdout = execFileSync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { encoding: 'utf8' },
  );
  return JSON.parse(stdout);
}

function parseRate(rateExpr) {
  if (!rateExpr || typeof rateExpr !== 'string') return null;
  const parts = rateExpr.split('/');
  if (parts.length !== 2) return Number(rateExpr) || null;
  const num = Number(parts[0]);
  const den = Number(parts[1]);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
}

/** Verifies that a file genuinely exhibits variable frame-to-frame PTS deltas. */
export function verifyVfrStream(mediaPath) {
  const ptsCsv = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'frame=pts_time',
      '-of',
      'csv=p=0',
      mediaPath,
    ],
    { encoding: 'utf8' },
  );
  const framePts = ptsCsv
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => Number(line.trim()))
    .filter(Number.isFinite);

  if (framePts.length < 5) {
    throw new Error(`Expected >=5 frames for VFR verification, found ${String(framePts.length)}`);
  }

  const deltas = [];
  for (let i = 1; i < framePts.length; i += 1) {
    deltas.push(framePts[i] - framePts[i - 1]);
  }
  const minDelta = Math.min(...deltas);
  const maxDelta = Math.max(...deltas);
  if (!(minDelta > 0) || maxDelta / minDelta < 1.2) {
    throw new Error(
      `Expected variable PTS deltas in ${mediaPath}, got min=${String(minDelta)}s max=${String(maxDelta)}s`,
    );
  }
  return {
    frameCount: framePts.length,
    minDeltaMs: Number((minDelta * 1000).toFixed(2)),
    maxDeltaMs: Number((maxDelta * 1000).toFixed(2)),
  };
}

/** Measures visual flash frame PTS vs 1 kHz audio impulse sample onset in a sync fixture. */
export function measureAvSync(mediaPath, expectedFps = 30) {
  const ptsCsv = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'frame=pts_time',
      '-of',
      'csv=p=0',
      mediaPath,
    ],
    { encoding: 'utf8' },
  );
  const framePts = ptsCsv
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => Number(line.trim()));

  const rawGray = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', mediaPath, '-vf', 'scale=16:9,format=gray', '-f', 'rawvideo', '-'],
    { maxBuffer: 64 * 1024 * 1024 },
  );

  const frameSize = 16 * 9;
  const flashTimes = [];
  let inFlash = false;
  for (let idx = 0; idx < framePts.length; idx += 1) {
    const offset = idx * frameSize;
    if (offset + frameSize > rawGray.length) break;
    let sum = 0;
    for (let p = 0; p < frameSize; p += 1) {
      sum += rawGray[offset + p];
    }
    const meanLuma = sum / frameSize;
    if (meanLuma >= 180) {
      if (!inFlash) {
        flashTimes.push(framePts[idx]);
        inFlash = true;
      }
    } else {
      inFlash = false;
    }
  }

  const rawPcm = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', mediaPath, '-ac', '1', '-ar', '48000', '-f', 's16le', '-'],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const audioOnsets = [];
  const sampleCount = Math.floor(rawPcm.length / 2);
  let cooldownSamples = 0;
  for (let s = 0; s < sampleCount; s += 1) {
    if (cooldownSamples > 0) {
      cooldownSamples -= 1;
      continue;
    }
    const sample = rawPcm.readInt16LE(s * 2);
    if (Math.abs(sample) >= 8000) {
      audioOnsets.push(s / 48000);
      cooldownSamples = 48000 * 0.25;
    }
  }

  if (flashTimes.length < 2 || audioOnsets.length < 2) {
    throw new Error(
      `Expected >=2 flash/audio sync markers, found ${String(flashTimes.length)} video flashes and ${String(audioOnsets.length)} audio pulses.`,
    );
  }
  if (flashTimes.length !== audioOnsets.length) {
    throw new Error(
      `Mismatched flash/audio marker counts: ${String(flashTimes.length)} video flashes vs ${String(audioOnsets.length)} audio pulses.`,
    );
  }

  const maxAllowedDelta = 1 / expectedFps + 0.001;
  const pairs = [];
  for (let i = 0; i < flashTimes.length; i += 1) {
    const deltaSec = Math.abs(flashTimes[i] - audioOnsets[i]);
    pairs.push({
      markerIndex: i,
      videoPtsSec: flashTimes[i],
      audioOnsetSec: audioOnsets[i],
      deltaMs: Number((deltaSec * 1000).toFixed(2)),
    });
    if (deltaSec > maxAllowedDelta) {
      throw new Error(
        `A/V sync drift at marker ${String(i)}: video=${String(flashTimes[i])}s, audio=${String(audioOnsets[i])}s, delta=${String((deltaSec * 1000).toFixed(2))}ms > ${String((maxAllowedDelta * 1000).toFixed(2))}ms`,
      );
    }
  }
  return { maxAllowedDeltaMs: Number((maxAllowedDelta * 1000).toFixed(2)), markers: pairs };
}

export function verifyExportFile(exportPath, expectedDuration = null, expectedFps = 30) {
  if (!fs.existsSync(exportPath)) {
    throw new Error(`Missing export file: ${exportPath}`);
  }
  const probe = probeFile(exportPath);
  const videoStream = probe.streams.find((s) => s.codec_type === 'video');
  const audioStream = probe.streams.find((s) => s.codec_type === 'audio');
  if (!videoStream || !audioStream) {
    throw new Error('Export must contain both video and audio streams.');
  }
  if (videoStream.width !== 1920 || videoStream.height !== 1080) {
    throw new Error(
      `Expected 1920x1080 export, got ${String(videoStream.width)}x${String(videoStream.height)}`,
    );
  }
  const actualFps = parseRate(videoStream.r_frame_rate ?? videoStream.avg_frame_rate);
  if (actualFps === null || Math.abs(actualFps - expectedFps) > 0.05) {
    throw new Error(
      `Expected ~${String(expectedFps)} fps, got r_frame_rate=${String(videoStream.r_frame_rate)} avg_frame_rate=${String(videoStream.avg_frame_rate)}`,
    );
  }
  const actualDuration = Number(probe.format.duration);
  if (!Number.isFinite(actualDuration) || actualDuration <= 0) {
    throw new Error(`Invalid export duration: ${String(probe.format.duration)}`);
  }
  if (expectedDuration !== null) {
    const tolerance = 1 / expectedFps + 0.002;
    if (Math.abs(actualDuration - expectedDuration) > tolerance) {
      throw new Error(
        `Duration ${String(actualDuration)}s outside tolerance of ${String(expectedDuration)}s (+/-${String(tolerance.toFixed(4))}s)`,
      );
    }
  }
  execFileSync('ffmpeg', ['-v', 'error', '-i', exportPath, '-f', 'null', '-'], {
    stdio: 'inherit',
  });
  return {
    durationSec: actualDuration,
    fps: actualFps,
    r_frame_rate: videoStream.r_frame_rate,
    avg_frame_rate: videoStream.avg_frame_rate,
    videoCodec: videoStream.codec_name,
    audioCodec: audioStream.codec_name,
  };
}

function main() {
  const { manifestPath, exportPath, expectedDuration, verifySyncPath, verifyVfrPath, expectedFps } =
    parseArgs(process.argv.slice(2));

  if (manifestPath) {
    const manifestDir = path.dirname(manifestPath);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    for (const fixture of manifest.fixtures) {
      const fullPath = path.join(manifestDir, fixture.file);
      if (!fs.existsSync(fullPath)) {
        throw new Error(`Missing source fixture: ${fullPath}`);
      }
      const actualHash = sha256File(fullPath);
      if (actualHash !== fixture.sha256) {
        throw new Error(
          `Source hash changed for ${fixture.file}: expected ${fixture.sha256}, got ${actualHash}`,
        );
      }
    }
    console.log(`Verified ${String(manifest.fixtures.length)} unmodified source fixture hashes.`);
  }

  if (exportPath) {
    const report = verifyExportFile(exportPath, expectedDuration, expectedFps);
    console.log(`Export media verification passed (${exportPath}):`, JSON.stringify(report));
  }

  if (verifySyncPath) {
    const syncReport = measureAvSync(verifySyncPath, expectedFps);
    console.log(`A/V sync verification passed (${verifySyncPath}):`, JSON.stringify(syncReport));
  }

  if (verifyVfrPath) {
    const vfrReport = verifyVfrStream(verifyVfrPath);
    console.log(`VFR stream verification passed (${verifyVfrPath}):`, JSON.stringify(vfrReport));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
