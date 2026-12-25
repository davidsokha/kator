import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalTaskSupervisor } from './local-tasks.js';

/**
 * The packaged VoxPocket runtime keeps its build in `workers/voxpocket/cpu/`. These tests stand
 * Node in for that build (a fake voxcpm_tts script) and check that it is found in a runtime folder
 * and run on the CPU backend, and that a runtime without it is reported missing.
 */
const tempDirs: string[] = [];
const exeName = process.platform === 'win32' ? 'voxcpm_tts.exe' : 'voxcpm_tts';

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    // Windows can keep the program locked for a moment after it exits.
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

const FAKE_TTS = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
const variant = path.basename(path.dirname(process.execPath));
const root = path.dirname(path.dirname(process.execPath));
fs.appendFileSync(path.join(root, 'calls.log'), variant + ' ' + value('--backend') + '\n');
fs.writeFileSync(value('--output'), 'RIFF');
`;

function makeRuntime(withCpuBuild: boolean) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-vox-runtime-'));
  tempDirs.push(root);
  if (withCpuBuild) {
    const dir = path.join(root, 'cpu');
    fs.mkdirSync(dir);
    const target = path.join(dir, exeName);
    try {
      fs.linkSync(process.execPath, target);
    } catch {
      fs.copyFileSync(process.execPath, target);
    }
  }
  const script = path.join(root, 'fake-tts.cjs');
  fs.writeFileSync(script, FAKE_TTS);
  const input = path.join(root, 'input.bin');
  fs.writeFileSync(input, 'x');
  return { root, script, input };
}

describe('VoxPocket runtime lookup', () => {
  it('runs the cpu/ build from a runtime folder on the CPU backend', async () => {
    const runtime = makeRuntime(true);
    const tasks = new LocalTaskSupervisor({
      taskDir: path.join(runtime.root, 'tasks'),
      voxpocketRuntimeRoots: [runtime.root],
      voxpocketPrefixArgs: [runtime.script],
    });
    try {
      expect(tasks.ttsWorkerAvailability()).toEqual({ available: true, problem: null });
      const handle = tasks.submitTts({
        assetId: 'tts-test',
        text: 'សួស្តី',
        modelPath: runtime.input,
        referenceAudioPath: runtime.input,
        referenceText: 'សួស្តី',
      });
      const outcome = await handle.settled;
      expect(outcome.ok).toBe(true);
      const calls = fs
        .readFileSync(path.join(runtime.root, 'calls.log'), 'utf8')
        .trim()
        .split('\n');
      expect(calls).toEqual(['cpu cpu']);
    } finally {
      await tasks.close();
    }
  });

  it('reports the runtime missing when the folder has no cpu/ build', () => {
    const runtime = makeRuntime(false);
    const tasks = new LocalTaskSupervisor({
      taskDir: path.join(runtime.root, 'tasks'),
      voxpocketRuntimeRoots: [runtime.root],
    });
    expect(tasks.ttsWorkerAvailability()).toEqual({ available: false, problem: 'worker-missing' });
  });
});
