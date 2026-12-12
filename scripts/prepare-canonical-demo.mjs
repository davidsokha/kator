#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v']);

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg?.startsWith('--')) continue;
    const key = arg.slice(2);
    const val = argv[i + 1];
    if (val && !val.startsWith('--')) {
      out[key] = val;
      i += 1;
    } else {
      out[key] = 'true';
    }
  }
  return out;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function probeMedia(filePath) {
  const raw = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,sample_rate,nb_read_frames:format=duration,size',
      '-count_frames',
      '-of',
      'json',
      filePath,
    ],
    { encoding: 'utf8' },
  );
  return JSON.parse(raw);
}

async function main() {
  const args = parseArgs(process.argv);
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const mediaDir = path.resolve(
    args['media-dir'] ?? path.join(process.env['HOME'] ?? '.', 'kator-media', 'canonical-demo'),
  );
  const projectDir = path.resolve(
    args['project-dir'] ?? path.join(path.dirname(mediaDir), 'canonical-demo.kator'),
  );

  if (args['verify-output']) {
    const manifestPath = path.join(projectDir, 'demo-provenance.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Missing provenance manifest at ${manifestPath}. Run preparation first.`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const outMp4 = path.resolve(args['verify-output']);
    if (!fs.existsSync(outMp4)) {
      throw new Error(`Exported MP4 not found: ${outMp4}`);
    }
    const probed = probeMedia(outMp4);
    const video = probed.streams?.find((s) => s.codec_type === 'video');
    const audio = probed.streams?.find((s) => s.codec_type === 'audio');
    const hashChecks = manifest.sources.map((src) => ({
      file: src.fileName,
      expectedSha256: src.sha256,
      actualSha256: sha256File(src.path),
      unchanged: sha256File(src.path) === src.sha256,
    }));
    const allUnchanged = hashChecks.every((h) => h.unchanged);
    console.log(
      JSON.stringify(
        {
          exportedMp4: outMp4,
          durationSec: Number(probed.format?.duration ?? 0),
          video: video
            ? {
                codec: video.codec_name,
                width: video.width,
                height: video.height,
                frames: Number(video.nb_read_frames ?? 0),
              }
            : null,
          audio: audio ? { codec: audio.codec_name, sampleRate: audio.sample_rate } : null,
          originalsUnchanged: allUnchanged,
          hashChecks,
        },
        null,
        2,
      ),
    );
    if (!allUnchanged || !video) {
      process.exitCode = 1;
    }
    return;
  }

  if (!fs.existsSync(mediaDir)) {
    throw new Error(
      `Media directory does not exist: ${mediaDir}\n` +
        'Place three permitted real video clips (.mp4/.mov/.mkv) in an external directory and pass --media-dir <path>.',
    );
  }

  const files = fs
    .readdirSync(mediaDir)
    .filter((name) => VIDEO_EXTS.has(path.extname(name).toLowerCase()))
    .sort()
    .map((name) => path.join(mediaDir, name));

  if (files.length < 3) {
    throw new Error(
      `Expected at least 3 video clips in ${mediaDir}, found ${String(files.length)}.`,
    );
  }

  const sources = files.map((filePath) => {
    const probed = probeMedia(filePath);
    const video = probed.streams?.find((s) => s.codec_type === 'video');
    const audio = probed.streams?.find((s) => s.codec_type === 'audio');
    return {
      fileName: path.basename(filePath),
      path: filePath,
      sizeBytes: fs.statSync(filePath).size,
      sha256: sha256File(filePath),
      durationSec: Number(probed.format?.duration ?? 0),
      video: video
        ? {
            codec: video.codec_name,
            width: video.width,
            height: video.height,
            rFrameRate: video.r_frame_rate,
            avgFrameRate: video.avg_frame_rate,
          }
        : null,
      audio: audio ? { codec: audio.codec_name, sampleRate: audio.sample_rate } : null,
    };
  });

  const launchModulePath = path.join(repoRoot, 'apps/server/dist/project-launch.js');
  if (!fs.existsSync(launchModulePath)) {
    throw new Error('Build the workspace first with `pnpm build`.');
  }
  const { createProjectFromMedia, isExistingProject } = await import(
    pathToFileURL(launchModulePath).href
  );
  if (isExistingProject(projectDir)) {
    throw new Error(
      `Project already exists at ${projectDir}. Remove it or pass a fresh --project-dir.`,
    );
  }
  const stateDir = path.resolve(
    args['state-dir'] ?? path.join(path.dirname(projectDir), 'kator-state'),
  );

  const { manager, metadata } = createProjectFromMedia({
    projectDir,
    mediaDir,
    stateDir,
  });
  manager.close();

  const provenance = {
    preparedAt: new Date().toISOString(),
    projectDir,
    mediaDir,
    projectId: metadata.projectId,
    activeRevision: metadata.activeRevision,
    recommendedLiveBudget: {
      provider: 'codex',
      model: 'gpt-6.2-sol',
      reasoningEffort: 'low',
      auth: 'native_sign_in',
      sessions: 1,
      maxTurns: 2,
      turnTimeoutMs: 25000,
      retries: 0,
      modelFallback: null,
    },
    sources,
    importedAssets: metadata.assets.map((a) => ({
      assetId: a.assetId,
      aliasPath: a.aliasPath,
      sha256: a.sha256,
      duration: a.duration,
      width: a.width,
      height: a.height,
      codec: a.codec,
    })),
  };

  fs.writeFileSync(
    path.join(projectDir, 'demo-provenance.json'),
    JSON.stringify(provenance, null, 2) + '\n',
    'utf8',
  );

  console.log(
    JSON.stringify(
      {
        status: 'PREPARED',
        projectDir,
        mediaDir,
        importedCount: metadata.assets.length,
        manifest: path.join(projectDir, 'demo-provenance.json'),
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
