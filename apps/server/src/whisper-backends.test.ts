import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalTaskSupervisor } from './local-tasks.js';

/**
 * Accurate transcription picks its backend automatically: the Vulkan build on the selected GPU,
 * the CPU build otherwise, and the CPU build again when the GPU run fails. Node stands in for the
 * speech worker (a script that answers `gpu-devices` and `whisper`) and for both whisper-cli
 * builds; FFmpeg extracts the audio as it does for real.
 */
const tempDirs: string[] = [];
const exeName = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const FAKE_SPEECH_WORKER = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
const log = (line) => fs.appendFileSync(path.join(root, 'calls.log'), line + '\n');
if (args[0] === 'gpu-devices') {
  log('gpu-devices');
  process.stdout.write(fs.readFileSync(path.join(root, 'gpu.json'), 'utf8'));
  process.exit(0);
}
if (args[0] !== 'whisper') process.exit(2);
const backend = value('--backend');
const build = path.basename(path.dirname(value('--whisper-bin')));
log(['whisper', backend, args.includes('--vulkan-device') ? value('--vulkan-device') : '-', build].join(' '));
if (backend === 'vulkan' && fs.existsSync(path.join(root, 'fail-vulkan'))) process.exit(5);
fs.writeFileSync(value('--output'), JSON.stringify({
  schema_version: 1,
  contract: 'kator-transcript-draft',
  engine: 'whisper-large-v3-turbo-q5_0-' + backend,
  device: backend,
  segments: [{ start_ms: 0, end_ms: 500, text: 'hello', language: 'en' }],
}));
`;

const HYBRID_LAPTOP = {
  contract: 'kator-gpu-devices',
  vulkanAvailable: true,
  devices: [
    {
      index: 0,
      name: 'Integrated',
      kind: 'integrated',
      vendorId: 4098,
      apiVersion: '1.3.260',
      deviceLocalBytes: 536870912,
    },
    {
      index: 1,
      name: 'Discrete',
      kind: 'discrete',
      vendorId: 4318,
      apiVersion: '1.4.357',
      deviceLocalBytes: 8405385216,
    },
  ],
};

function linkExecutable(target: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.linkSync(process.execPath, target);
  } catch {
    fs.copyFileSync(process.execPath, target);
  }
}

function makeRuntime({ vulkanBuild, gpu }: { vulkanBuild: boolean; gpu: unknown }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-whisper-runtime-'));
  tempDirs.push(root);
  const whisperRoot = path.join(root, 'whisper');
  linkExecutable(path.join(whisperRoot, 'cpu', exeName));
  if (vulkanBuild) linkExecutable(path.join(whisperRoot, 'vulkan', exeName));
  const script = path.join(root, 'fake-speech-worker.cjs');
  fs.writeFileSync(script, FAKE_SPEECH_WORKER);
  fs.writeFileSync(path.join(root, 'gpu.json'), JSON.stringify(gpu));
  const media = path.join(root, 'speech.wav');
  const made = spawnSync('ffmpeg', [
    ...['-hide_banner', '-loglevel', 'error', '-y'],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=16000'],
    media,
  ]);
  expect(made.status).toBe(0);
  const model = path.join(root, 'model.bin');
  fs.writeFileSync(model, 'model');
  const tasks = new LocalTaskSupervisor({
    taskDir: path.join(root, 'tasks'),
    speechWorkerBin: process.execPath,
    speechWorkerPrefixArgs: [script],
    whisperRuntimeRoots: [whisperRoot],
  });
  const transcribe = () =>
    tasks.submitAsr({
      assetId: 'asset-1',
      inputPath: media,
      durationSeconds: 1,
      mode: 'accurate',
      language: 'en',
      model: { id: 'whisper-large-v3-turbo', model: { path: model, sha256: 'a'.repeat(64) } },
    }).settled;
  const calls = () =>
    fs.readFileSync(path.join(root, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean);
  return { root, tasks, transcribe, calls };
}

describe.skipIf(!hasFfmpeg)('Whisper backend selection', () => {
  it('transcribes on the discrete GPU of a hybrid laptop', async () => {
    const runtime = makeRuntime({ vulkanBuild: true, gpu: HYBRID_LAPTOP });
    try {
      expect(runtime.tasks.asrWorkerAvailability('accurate')).toEqual({
        available: true,
        problem: null,
      });
      const outcome = await runtime.transcribe();
      expect(outcome).toMatchObject({ ok: true, output: { device: 'vulkan' } });
      expect(runtime.calls()).toEqual(['gpu-devices', 'whisper vulkan 1 vulkan']);
    } finally {
      await runtime.tasks.close();
    }
  });

  it('falls back to the CPU build when the GPU run fails, and stays there', async () => {
    const runtime = makeRuntime({ vulkanBuild: true, gpu: HYBRID_LAPTOP });
    fs.writeFileSync(path.join(runtime.root, 'fail-vulkan'), '');
    try {
      const first = await runtime.transcribe();
      expect(first).toMatchObject({ ok: true, output: { device: 'cpu' } });
      const second = await runtime.transcribe();
      expect(second).toMatchObject({ ok: true, output: { device: 'cpu' } });
      // The GPU is probed once and not retried after it failed.
      expect(runtime.calls()).toEqual([
        'gpu-devices',
        'whisper vulkan 1 vulkan',
        'whisper cpu - cpu',
        'whisper cpu - cpu',
      ]);
    } finally {
      await runtime.tasks.close();
    }
  });

  it('uses the CPU build when no Vulkan driver is available', async () => {
    const runtime = makeRuntime({
      vulkanBuild: true,
      gpu: { contract: 'kator-gpu-devices', vulkanAvailable: false, devices: [] },
    });
    try {
      const outcome = await runtime.transcribe();
      expect(outcome).toMatchObject({ ok: true, output: { device: 'cpu' } });
      expect(runtime.calls()).toEqual(['gpu-devices', 'whisper cpu - cpu']);
    } finally {
      await runtime.tasks.close();
    }
  });

  it('does not probe for a GPU when only the CPU build is present', async () => {
    const runtime = makeRuntime({ vulkanBuild: false, gpu: HYBRID_LAPTOP });
    try {
      const outcome = await runtime.transcribe();
      expect(outcome).toMatchObject({ ok: true, output: { device: 'cpu' } });
      expect(runtime.calls()).toEqual(['whisper cpu - cpu']);
    } finally {
      await runtime.tasks.close();
    }
  });

  it('reports whisper missing when the runtime has no CPU build', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-whisper-runtime-'));
    tempDirs.push(root);
    linkExecutable(path.join(root, 'whisper', 'vulkan', exeName));
    const tasks = new LocalTaskSupervisor({
      taskDir: path.join(root, 'tasks'),
      speechWorkerBin: process.execPath,
      whisperRuntimeRoots: [path.join(root, 'whisper')],
    });
    expect(tasks.asrWorkerAvailability('accurate')).toEqual({
      available: false,
      problem: 'whisper-cli-missing',
    });
  });
});
