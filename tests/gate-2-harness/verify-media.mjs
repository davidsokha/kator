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
  let verifyVfrExportPath = null;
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
    } else if (arg === '--verify-vfr-export' && argv[i + 1]) {
      verifyVfrExportPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--expected-fps' && argv[i + 1]) {
      expectedFps = Number(argv[i + 1]);
      i += 1;
    }
  }
  if (!manifestPath && !verifySyncPath && !verifyVfrPath && !verifyVfrExportPath && !exportPath) {
    throw new Error(
      'Missing required --manifest <path>, --export <path>, --verify-sync <path>, or --verify-vfr <path>',
    );
  }
  if (verifyVfrExportPath && !verifyVfrPath) {
    throw new Error('--verify-vfr-export requires --verify-vfr <srcPath>');
  }
  return {
    manifestPath,
    exportPath,
    expectedDuration,
    verifySyncPath,
    verifyVfrPath,
    verifyVfrExportPath,
    expectedFps,
  };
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

function readFramePts(mediaPath) {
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
  return ptsCsv
    .trim()
    .split(/\r?\n/)
    .map((line) => line.replace(/,/g, '').trim())
    .filter(Boolean)
    .map((line) => Number(line))
    .filter(Number.isFinite);
}

function decodeBitBarFrameIndex(rawGrayBuffer, frameOffset, width = 1280) {
  let decoded = 0;
  for (let bit = 0; bit < 8; bit += 1) {
    const cx = bit * 160 + 80;
    const cy = 660;
    if (rawGrayBuffer[frameOffset + cy * width + cx] > 128) {
      decoded |= 1 << bit;
    }
  }
  return decoded;
}

/** Verifies that a file genuinely exhibits variable frame-to-frame PTS deltas. */
export function verifyVfrStream(mediaPath) {
  const framePts = readFramePts(mediaPath);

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

/**
 * Verifies every rendered frame of a CFR VFR-sourced export decodes the source frame corresponding
 * to its presentation timestamp (and diverges meaningfully from naive linear CFR frame indexing).
 */
export function verifyVfrFrameMapping(srcPath, exportPath) {
  if (!fs.existsSync(exportPath)) {
    throw new Error(`Missing VFR export file: ${exportPath}`);
  }
  execFileSync('ffmpeg', ['-v', 'error', '-i', exportPath, '-f', 'null', '-'], {
    stdio: 'pipe',
  });

  const srcPts = readFramePts(srcPath);
  const outPts = readFramePts(exportPath);
  if (srcPts.length < 5 || outPts.length < 5) {
    throw new Error(
      `Insufficient frames for VFR mapping check: src=${String(srcPts.length)}, out=${String(outPts.length)}`,
    );
  }

  const w = 1280;
  const h = 720;
  const frameBytes = w * h;

  const srcGray = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      srcPath,
      '-fps_mode',
      'passthrough',
      '-vf',
      'format=gray',
      '-f',
      'rawvideo',
      '-',
    ],
    { maxBuffer: 128 * 1024 * 1024 },
  );
  if (srcGray.length < srcPts.length * frameBytes) {
    throw new Error(`Incomplete decoded source VFR frames in ${srcPath}`);
  }
  for (let s = 0; s < srcPts.length; s += 1) {
    const tag = decodeBitBarFrameIndex(srcGray, s * frameBytes, w);
    if (tag !== s) {
      throw new Error(
        `Source VFR frame ${String(s)} bit-bar tag mismatch in ${srcPath}: decoded=${String(tag)}`,
      );
    }
  }

  const outGray = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      exportPath,
      '-vf',
      `scale=${String(w)}:${String(h)},format=gray`,
      '-f',
      'rawvideo',
      '-',
    ],
    { maxBuffer: 128 * 1024 * 1024 },
  );
  if (outGray.length < outPts.length * frameBytes) {
    throw new Error(`Incomplete decoded exported VFR frames in ${exportPath}`);
  }

  const totalSrcDuration = srcPts[srcPts.length - 1] || 1;
  let exactHoldMatches = 0;
  let withinOneSourceFrameMatches = 0;
  let outOfToleranceCount = 0;
  let divergentLinearCount = 0;
  let vfrMatchedOnDivergent = 0;
  let maxTimestampErrorMs = 0;
  const badSamples = [];
  const sampledCheckpoints = [];

  for (let j = 0; j < outPts.length; j += 1) {
    const t = outPts[j];
    const decIdx = decodeBitBarFrameIndex(outGray, j * frameBytes, w);
    let holdIdx = 0;
    for (let k = 0; k < srcPts.length; k += 1) {
      if (srcPts[k] <= t + 0.002) {
        holdIdx = k;
      } else {
        break;
      }
    }

    const validTag = decIdx >= 0 && decIdx < srcPts.length;
    const decPts = validTag ? srcPts[decIdx] : -1;
    const errMs = validTag ? Math.abs(decPts - t) * 1000 : Number.POSITIVE_INFINITY;
    if (Number.isFinite(errMs) && errMs > maxTimestampErrorMs) {
      maxTimestampErrorMs = errMs;
    }

    if (decIdx === holdIdx) exactHoldMatches += 1;
    if (validTag && Math.abs(decIdx - holdIdx) <= 1) {
      withinOneSourceFrameMatches += 1;
    } else {
      outOfToleranceCount += 1;
      if (badSamples.length < 5) {
        badSamples.push({
          outFrame: j,
          outPtsSec: Number(t.toFixed(4)),
          decodedSrcFrame: decIdx,
          decodedSrcPtsSec: validTag ? Number(decPts.toFixed(4)) : null,
          expectedHoldSrcFrame: holdIdx,
          expectedHoldPtsSec: Number(srcPts[holdIdx].toFixed(4)),
        });
      }
    }

    const naiveLinearIdx = Math.min(
      srcPts.length - 1,
      Math.round((t / totalSrcDuration) * (srcPts.length - 1)),
    );
    if (Math.abs(naiveLinearIdx - holdIdx) >= 2) {
      divergentLinearCount += 1;
      if (validTag && Math.abs(decIdx - holdIdx) <= 1) {
        vfrMatchedOnDivergent += 1;
      }
    }

    if (j % 15 === 0 || j === outPts.length - 1) {
      sampledCheckpoints.push({
        outFrame: j,
        outPtsSec: Number(t.toFixed(3)),
        decodedSrcFrame: decIdx,
        decodedSrcPtsSec: validTag ? Number(decPts.toFixed(3)) : null,
        expectedHoldSrcFrame: holdIdx,
        expectedHoldPtsSec: Number(srcPts[holdIdx].toFixed(3)),
      });
    }
  }

  if (divergentLinearCount < 8) {
    throw new Error(
      `VFR fixture failed to diverge sufficiently from uniform rate indexing (divergentFrames=${String(divergentLinearCount)}).`,
    );
  }
  if (outOfToleranceCount > 0) {
    throw new Error(
      `VFR source-frame PTS mapping failed (${String(outOfToleranceCount)}/${String(outPts.length)} frames mismatched): ${JSON.stringify(badSamples)}`,
    );
  }

  return {
    passed: true,
    srcFrameCount: srcPts.length,
    outFrameCount: outPts.length,
    exactHoldMatches,
    withinOneSourceFrameMatches,
    outOfToleranceCount,
    divergentLinearCount,
    vfrMatchedOnDivergent,
    maxTimestampErrorMs: Number(maxTimestampErrorMs.toFixed(2)),
    sampledCheckpoints,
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
  const {
    manifestPath,
    exportPath,
    expectedDuration,
    verifySyncPath,
    verifyVfrPath,
    verifyVfrExportPath,
    expectedFps,
  } = parseArgs(process.argv.slice(2));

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
    if (verifyVfrExportPath) {
      const mappingReport = verifyVfrFrameMapping(verifyVfrPath, verifyVfrExportPath);
      console.log(
        `VFR PTS frame mapping verification passed (${verifyVfrExportPath}):`,
        JSON.stringify({
          srcFrameCount: mappingReport.srcFrameCount,
          outFrameCount: mappingReport.outFrameCount,
          exactHoldMatches: mappingReport.exactHoldMatches,
          outOfToleranceCount: mappingReport.outOfToleranceCount,
          divergentLinearCount: mappingReport.divergentLinearCount,
          maxTimestampErrorMs: mappingReport.maxTimestampErrorMs,
        }),
      );
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
