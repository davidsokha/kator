#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT_DIR = path.join(__dirname, '.out');

function parseArgs(argv) {
  let outDir = DEFAULT_OUT_DIR;
  let quick = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir' && argv[i + 1]) {
      outDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--quick') {
      quick = true;
    }
  }
  return { outDir, quick };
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

function runFfmpeg(args) {
  execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    stdio: 'inherit',
  });
}

function generateCfrClip(filePath, durationSec, fpsExpr, toneHz, colorHue) {
  runFfmpeg([
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=1920x1080:rate=${fpsExpr}:duration=${String(durationSec)}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${String(toneHz)}:sample_rate=48000:duration=${String(durationSec)}`,
    '-vf',
    `hue=h=${String(colorHue)}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    filePath,
  ]);
}

function generateSyncFlashClip(filePath, durationSec) {
  const secondPulse = durationSec - 1.0;
  const flashFilter = `geq=lum='if(lt(abs(T-0.5)\\,0.017)+lt(abs(T-${String(secondPulse)})\\,0.017)\\,255\\,16)':cb=128:cr=128`;
  const audioExpr = `sin(2*PI*1000*t)*(between(t\\,0.5\\,0.533)+between(t\\,${String(secondPulse)}\\,${String(secondPulse + 0.033)}))*0.8`;
  runFfmpeg([
    '-f',
    'lavfi',
    '-i',
    `color=c=black:size=1920x1080:rate=30:duration=${String(durationSec)}`,
    '-f',
    'lavfi',
    '-i',
    `aevalsrc='${audioExpr}':s=48000:d=${String(durationSec)}`,
    '-vf',
    flashFilter,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    filePath,
  ]);
}

function generateVfrClip(filePath, durationSec) {
  // Concatenate discrete frame-rate segments onto a shared 1200 Hz timebase so every source frame
  // has strictly monotonic multi-rate VFR PTS deltas, and burn an 8-bit frame index bar along the
  // bottom band (y in [620, 700)) so render outputs can verify exact VFR PTS frame mapping.
  const segments =
    durationSec <= 2
      ? [
          { rate: '15', dur: '1' },
          { rate: '30', dur: '0.5' },
          { rate: '10', dur: '0.5' },
        ]
      : [
          { rate: '15', dur: '1' },
          { rate: '30', dur: '1' },
          { rate: '10', dur: '1' },
          { rate: '24', dur: '1' },
        ];

  const inputArgs = [];
  const tbSetup = [];
  const concatInputs = [];
  for (let i = 0; i < segments.length; i += 1) {
    inputArgs.push(
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=1280x720:rate=${segments[i].rate}:duration=${segments[i].dur}`,
    );
    tbSetup.push(`[${String(i)}:v]settb=1/1200[v${String(i)}]`);
    concatInputs.push(`[v${String(i)}]`);
  }

  const bitBand =
    "geq=lum='if(gte(Y,620)*lt(Y,700),if(gte(mod(floor(N/pow(2,floor(X/160))),2),1),235,16),lum(X,Y))':cb='if(gte(Y,620)*lt(Y,700),128,cb(X,Y))':cr='if(gte(Y,620)*lt(Y,700),128,cr(X,Y))'";
  const filterGraph = `${tbSetup.join(';')};${concatInputs.join('')}concat=n=${String(segments.length)}:v=1:a=0,${bitBand}[out]`;

  runFfmpeg([
    ...inputArgs,
    '-filter_complex',
    filterGraph,
    '-map',
    '[out]',
    '-fps_mode',
    'vfr',
    '-video_track_timescale',
    '1200',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-an',
    filePath,
  ]);
}

function writeSamplePages(outDir, clipSec) {
  const titleHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; width: 1920px; height: 1080px; background: transparent; overflow: hidden; }
  .card {
    position: absolute; left: 80px; top: 80px; padding: 24px 32px;
    background: #171916; color: #f0f2e9; font: 600 54px/1.1 sans-serif;
    border: 2px solid #d3ef8d;
  }
</style>
</head>
<body>
  <div id="title" class="card" data-kator-id="opening-title">Kator Gate 2 Fixture</div>
  <script>
    window.film = {
      width: 1920,
      height: 1080,
      duration: 3,
      frame(t) {
        const clamped = Math.max(0, Math.min(3, Number(t) || 0));
        const el = document.getElementById('title');
        el.style.opacity = clamped < 0.5 ? String(clamped / 0.5) : '1';
      },
    };
  </script>
</body>
</html>
`;

  const filmHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="track-overlay" locked data-kator-track="overlay">
  <iframe id="opening-title" src="title.html#t=0,3" at="0" data-kator-role="title"></iframe>
</section>
<section id="track-video" data-kator-track="main">
  <video id="clip-01" src="clip-01.mp4#t=0,${String(clipSec)}" at="0" data-kator-slot="1"></video>
  <video id="clip-02" src="clip-02.mp4#t=0,${String(clipSec)}" at="${String(clipSec)}" data-kator-slot="2"></video>
  <video id="clip-03" src="clip-03.mp4#t=0,${String(clipSec)}" at="${String(clipSec * 2)}" data-kator-slot="3"></video>
</section>
<section id="track-disabled" data-kator-track="disabled-track">
  <video id="clip-disabled" src="clip-01.mp4#t=0,1" at="0" disabled data-kator-preserved="disabled-flag"></video>
</section>
</body>
</html>
`;

  fs.writeFileSync(path.join(outDir, 'title.html'), titleHtml, 'utf8');
  fs.writeFileSync(path.join(outDir, 'film.html'), filmHtml, 'utf8');
}

function main() {
  const { outDir, quick } = parseArgs(process.argv.slice(2));
  fs.mkdirSync(outDir, { recursive: true });

  const clipSec = quick ? 2 : 10;
  const specs = [
    { name: 'clip-01.mp4', kind: 'cfr', run: (p) => generateCfrClip(p, clipSec, '30', 440, 0) },
    { name: 'clip-02.mp4', kind: 'cfr', run: (p) => generateCfrClip(p, clipSec, '30', 554, 90) },
    { name: 'clip-03.mp4', kind: 'cfr', run: (p) => generateCfrClip(p, clipSec, '30', 659, 180) },
    {
      name: 'clip-2997.mp4',
      kind: 'ntsc-2997',
      run: (p) => generateCfrClip(p, quick ? 2 : 5, '30000/1001', 330, 45),
    },
    {
      name: 'sync-flash.mp4',
      kind: 'av-sync',
      run: (p) => generateSyncFlashClip(p, quick ? 3 : 6),
    },
    { name: 'clip-vfr.mp4', kind: 'vfr', run: (p) => generateVfrClip(p, quick ? 2 : 4) },
  ];

  const entries = [];
  for (const spec of specs) {
    const target = path.join(outDir, spec.name);
    spec.run(target);
    const probe = probeFile(target);
    entries.push({
      file: spec.name,
      kind: spec.kind,
      bytes: fs.statSync(target).size,
      sha256: sha256File(target),
      durationSec: Number(probe.format.duration),
      streams: probe.streams.map((s) => ({
        codec_type: s.codec_type,
        codec_name: s.codec_name,
        width: s.width ?? null,
        height: s.height ?? null,
        r_frame_rate: s.r_frame_rate ?? null,
        avg_frame_rate: s.avg_frame_rate ?? null,
        sample_rate: s.sample_rate ?? null,
      })),
    });
  }

  writeSamplePages(outDir, clipSec);
  const manifest = {
    generatedAt: new Date().toISOString(),
    quick,
    totalShowcaseSeconds: clipSec * 3,
    fixtures: entries,
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Generated ${String(entries.length)} Gate 2 fixtures in ${outDir}`);
}

main();
