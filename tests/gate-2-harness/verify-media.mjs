#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  let manifestPath = null;
  let exportPath = null;
  let expectedDuration = null;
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
    }
  }
  if (!manifestPath) {
    throw new Error('Missing required --manifest <path>');
  }
  return { manifestPath, exportPath, expectedDuration };
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function probeFile(filePath) {
  const stdout = execFileSync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { encoding: 'utf8' },
  );
  return JSON.parse(stdout);
}

function main() {
  const { manifestPath, exportPath, expectedDuration } = parseArgs(process.argv.slice(2));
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

  if (exportPath) {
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
    if (expectedDuration !== null) {
      const actualDuration = Number(probe.format.duration);
      const tolerance = 1 / 30 + 0.002;
      if (Math.abs(actualDuration - expectedDuration) > tolerance) {
        throw new Error(
          `Duration ${String(actualDuration)}s outside tolerance of ${String(expectedDuration)}s`,
        );
      }
    }
    execFileSync('ffmpeg', ['-v', 'error', '-i', exportPath, '-f', 'null', '-'], {
      stdio: 'inherit',
    });
    console.log(`Export media verification passed: ${exportPath}`);
  }
}

main();
