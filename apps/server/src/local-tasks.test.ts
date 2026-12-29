import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceSession } from './voice-session.js';
import { LocalTaskError, LocalTaskSupervisor, type OcrWorkerRequest } from './local-tasks.js';
import { withSharedMediaJobSlot } from './media-job-slot.js';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import { ProjectLibrary } from './project-library.js';
import type { SessionManager } from './agent/session-manager.js';

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kator-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 4_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for condition.');
}

async function makeRequest(
  root: string,
  overrides: Partial<OcrWorkerRequest> = {},
): Promise<OcrWorkerRequest> {
  const files = ['input.mp4', 'det.onnx', 'rec.onnx', 'dict.txt'];
  for (const name of files) await fsp.writeFile(path.join(root, name), `fixture-${name}`);
  return {
    assetId: 'asset-1',
    inputPath: path.join(root, 'input.mp4'),
    durationSeconds: 20,
    width: 1280,
    height: 720,
    threads: 2,
    models: {
      det: { path: path.join(root, 'det.onnx'), sha256: 'a'.repeat(64) },
      rec: { path: path.join(root, 'rec.onnx'), sha256: 'b'.repeat(64) },
      dict: { path: path.join(root, 'dict.txt'), sha256: 'c'.repeat(64) },
    },
    ...overrides,
  };
}

async function writeWorker(root: string, mode: string, extra = ''): Promise<string> {
  const script = path.join(root, `worker-${mode}.mjs`);
  const body = `import fs from 'node:fs';
const args = process.argv.slice(2);
const flags = {};
for (let i = 0; i < args.length; i += 2) flags[args[i]] = args[i + 1];
const output = flags['--output'];
const cancelFile = flags['--cancel-file'];
const mode = ${JSON.stringify(mode)};
${extra}
function writeOutput(cues = [{ start_ms: 1000, end_ms: 2500, text: '你好', confidence: 0.9 }]) {
  fs.writeFileSync(output, JSON.stringify({
    status: 'ok', fps: 10, change_threshold: 2, frames_decoded: 120, ocr_calls: 2,
    emitted_cues: cues.length, load_s: 0.1, total_s: 0.2, cues,
  }));
}
if (mode === 'success') {
  if (fs.existsSync(cancelFile)) process.exit(130);
  writeOutput();
  console.log(JSON.stringify({ status: 'ok' }));
  process.exit(0);
}
if (mode === 'fail') {
  console.error('ERROR: secret path C:\\\\private\\\\file');
  process.exit(1);
}
if (mode === 'invalid-output') {
  fs.writeFileSync(output, '{"status":"ok","frames_decoded":0,"ocr_calls":0,"cues":[]}');
  process.exit(0);
}
function writeSample(text, confidence, ocrCalls) {
  fs.writeFileSync(output, JSON.stringify({
    status: 'ok', frames_decoded: 1, ocr_calls: ocrCalls,
    sample_text: text, sample_confidence: confidence, load_s: 0.1, total_s: 0.2,
  }));
}
if (mode === 'sample-args') {
  if (flags['--roi'] !== '64,180,320,90') process.exit(9);
  if (flags['--sample-ms'] !== '2500') process.exit(9);
  writeSample('hello', 0.75, 1);
  process.exit(0);
}
if (mode === 'sample-empty') {
  writeSample('', null, 0);
  process.exit(0);
}
if (mode === 'sample-invalid') {
  writeSample('broken', null, 1);
  process.exit(0);
}
if (mode === 'unordered') {
  writeOutput([
    { start_ms: 2000, end_ms: 3000, text: 'second', confidence: 0.9 },
    { start_ms: 1000, end_ms: 1500, text: 'first', confidence: 0.9 },
  ]);
  process.exit(0);
}
if (mode === 'out-of-bounds') {
  writeOutput([{ start_ms: 19000, end_ms: 21000, text: 'late', confidence: 0.9 }]);
  process.exit(0);
}
if (mode === 'nonzero-absolute') {
  writeOutput([
    { start_ms: 12600, end_ms: 14600, text: '??', confidence: 0.9 },
    { start_ms: 20800, end_ms: 21400, text: '??', confidence: 0.8 },
  ]);
  process.exit(0);
}
if (mode === 'nonzero-out-of-bounds') {
  writeOutput([{ start_ms: 20500, end_ms: 21401, text: 'late', confidence: 0.9 }]);
  process.exit(0);
}
if (mode === 'slow-cancel') {
  const timer = setInterval(() => {
    if (fs.existsSync(cancelFile)) {
      clearInterval(timer);
      process.exit(130);
    }
  }, 20);
}
if (mode === 'hang') {
  setInterval(() => {}, 1000);
}
if (mode === 'progress') {
  console.log('KATOR_TASK_PROGRESS 0.5');
  const gate = ${JSON.stringify(path.join(root, 'progress-gate'))};
  const timer = setInterval(() => {
    if (fs.existsSync(gate)) {
      clearInterval(timer);
      console.log('KATOR_TASK_PROGRESS 0.9');
      writeOutput();
      process.exit(0);
    }
  }, 20);
}
`;
  await fsp.writeFile(script, body);
  return script;
}

function writeProbe(root: string, startSeconds = 0): string {
  const script = path.join(root, `probe-${String(startSeconds)}.mjs`);
  const start = JSON.stringify(startSeconds.toFixed(6));
  fs.writeFileSync(
    script,
    `process.stdout.write(JSON.stringify({ streams: [{ start_time: ${start} }], format: { start_time: ${start} } }));`,
  );
  return script;
}

function supervisorFor(
  root: string,
  workerScript: string,
  options: { timeoutMs?: number; cancelGraceMs?: number; startSeconds?: number } = {},
): LocalTaskSupervisor {
  const { startSeconds = 0, ...rest } = options;
  return new LocalTaskSupervisor({
    taskDir: path.join(root, 'tasks'),
    workerBin: process.execPath,
    workerPrefixArgs: [workerScript],
    ffmpegBin: process.execPath,
    ffprobeBin: process.execPath,
    ffprobePrefixArgs: [writeProbe(root, startSeconds)],
    ...rest,
  });
}

describe('LocalTaskSupervisor OCR worker supervision', () => {
  it('runs the OCR worker, validates its output, and removes staging files', async () => {
    const root = tempDir('task-success');
    const request = await makeRequest(root);
    const worker = await writeWorker(root, 'success');
    const supervisor = supervisorFor(root, worker);

    const handle = supervisor.submitOcr(request);
    expect(handle.task).toMatchObject({
      kind: 'ocr',
      assetId: 'asset-1',
      state: 'queued',
      progress: null,
      errorCode: null,
    });
    expect(supervisor.list().tasks[0]).toMatchObject({
      taskId: handle.task.taskId,
      state: 'running',
    });

    const outcome = await handle.settled;
    expect(outcome).toEqual({
      ok: true,
      output: {
        cues: [{ startMs: 1000, endMs: 2500, text: '你好', confidence: 0.9 }],
        framesDecoded: 120,
        ocrCalls: 2,
      },
    });
    expect(supervisor.list().tasks[0]).toMatchObject({
      taskId: handle.task.taskId,
      state: 'completed',
      progress: null,
      errorCode: null,
    });
    expect(supervisor.list().tasks[0]?.startedAt).toEqual(expect.any(String));
    expect(supervisor.list().tasks[0]?.finishedAt).toEqual(expect.any(String));
    expect(fs.existsSync(path.join(root, 'tasks', handle.task.taskId))).toBe(false);
    await supervisor.close();
  });

  it('forwards the pixel ROI and sample time and validates one-frame sample output', async () => {
    const root = tempDir('task-sample');
    const request = await makeRequest(root, {
      width: 640,
      height: 360,
      durationSeconds: 20,
      region: { x: 10, y: 50, w: 50, h: 25 },
      sampleAtMs: 2500,
    });
    const supervisor = supervisorFor(root, await writeWorker(root, 'sample-args'));
    expect(await supervisor.submitOcr(request).settled).toEqual({
      ok: true,
      output: {
        cues: [],
        framesDecoded: 1,
        ocrCalls: 1,
        sample: { text: 'hello', confidence: 0.75 },
      },
    });
    expect(supervisor.list().tasks[0]).toMatchObject({ state: 'completed', errorCode: null });
    await supervisor.close();

    const emptyRoot = tempDir('task-sample-empty');
    const emptyRequest = await makeRequest(emptyRoot, { sampleAtMs: 0 });
    const empty = supervisorFor(emptyRoot, await writeWorker(emptyRoot, 'sample-empty'));
    expect(await empty.submitOcr(emptyRequest).settled).toEqual({
      ok: true,
      output: {
        cues: [],
        framesDecoded: 1,
        ocrCalls: 0,
        sample: { text: '', confidence: null },
      },
    });
    await empty.close();

    const invalidRoot = tempDir('task-sample-invalid');
    const invalidRequest = await makeRequest(invalidRoot, { sampleAtMs: 0 });
    const invalid = supervisorFor(invalidRoot, await writeWorker(invalidRoot, 'sample-invalid'));
    expect(await invalid.submitOcr(invalidRequest).settled).toEqual({
      ok: false,
      errorCode: 'LOCAL_TASK_INVALID_OUTPUT',
    });
    expect(invalid.list().tasks[0]).toMatchObject({
      state: 'failed',
      errorCode: 'LOCAL_TASK_INVALID_OUTPUT',
    });
    await invalid.close();
  });

  it('reports progress only from real worker progress lines', async () => {
    const root = tempDir('task-progress');
    const request = await makeRequest(root);
    const worker = await writeWorker(root, 'progress');
    const supervisor = supervisorFor(root, worker);

    const handle = supervisor.submitOcr(request);
    await waitFor(() => supervisor.list().tasks[0]?.progress === 0.5);
    expect(supervisor.list().tasks[0]?.progress).toBe(0.5);
    await fsp.writeFile(path.join(root, 'progress-gate'), 'go');
    const outcome = await handle.settled;
    expect(outcome.ok).toBe(true);
    await supervisor.close();
  });

  it('rejects invalid requests and an unavailable worker before queueing', async () => {
    const root = tempDir('task-invalid');
    const request = await makeRequest(root);
    const worker = await writeWorker(root, 'success');
    const supervisor = supervisorFor(root, worker);
    expect(() => supervisor.submitOcr({ ...request, width: 1279 })).toThrow(LocalTaskError);
    for (const invalid of [
      { region: { x: -1, y: 0, w: 10, h: 10 } },
      { region: { x: 0, y: 0, w: 0, h: 10 } },
      { region: { x: 80, y: 0, w: 30, h: 10 } },
      { region: { x: 0, y: 0, w: 10, h: '10' } },
      { sampleAtMs: -1 },
      { sampleAtMs: 1.5 },
      { sampleAtMs: 20001 },
    ]) {
      expect(() =>
        supervisor.submitOcr({ ...request, ...(invalid as Partial<OcrWorkerRequest>) }),
      ).toThrow(expect.objectContaining({ code: 'LOCAL_TASK_INVALID_REQUEST' }));
    }
    try {
      supervisor.submitOcr({
        ...request,
        models: { ...request.models, det: { ...request.models.det, sha256: 'not-a-hash' } },
      });
      throw new Error('expected refusal');
    } catch (error) {
      expect(error).toMatchObject({ code: 'LOCAL_TASK_INVALID_REQUEST' });
    }
    expect(supervisor.list().tasks).toEqual([]);

    const missing = new LocalTaskSupervisor({
      taskDir: path.join(root, 'tasks-missing'),
      workerBin: path.join(root, 'missing-worker.exe'),
      ffmpegBin: process.execPath,
      ffprobeBin: process.execPath,
    });
    expect(() => missing.submitOcr(request)).toThrow(
      expect.objectContaining({ code: 'LOCAL_TASK_WORKER_UNAVAILABLE' }),
    );
    expect(missing.workerAvailability()).toEqual({ available: false, problem: 'worker-missing' });
    await missing.close();

    const noFfmpeg = new LocalTaskSupervisor({
      taskDir: path.join(root, 'tasks-no-ffmpeg'),
      workerBin: process.execPath,
      workerPrefixArgs: [worker],
      ffmpegBin: path.join(root, 'missing-ffmpeg.exe'),
      ffprobeBin: process.execPath,
    });
    expect(noFfmpeg.workerAvailability()).toEqual({
      available: false,
      problem: 'ffmpeg-missing',
    });
    await noFfmpeg.close();

    const noFfprobe = new LocalTaskSupervisor({
      taskDir: path.join(root, 'tasks-no-ffprobe'),
      workerBin: process.execPath,
      workerPrefixArgs: [worker],
      ffmpegBin: process.execPath,
      ffprobeBin: path.join(root, 'missing-ffprobe.exe'),
    });
    expect(noFfprobe.workerAvailability()).toEqual({
      available: false,
      problem: 'ffprobe-missing',
    });
    await noFfprobe.close();
    expect(supervisor.workerAvailability()).toEqual({ available: true, problem: null });
  });

  it('fails closed for worker failures and malformed output without leaking stderr', async () => {
    const root = tempDir('task-fail');
    const request = await makeRequest(root);
    const failing = supervisorFor(root, await writeWorker(root, 'fail'));
    const failed = await failing.submitOcr(request).settled;
    expect(failed).toEqual({ ok: false, errorCode: 'LOCAL_TASK_WORKER_FAILED' });
    expect(JSON.stringify(failing.list())).not.toContain('secret');
    expect(JSON.stringify(failing.list())).not.toContain('private');
    await failing.close();

    const invalid = supervisorFor(root, await writeWorker(root, 'invalid-output'));
    const invalidOutcome = await invalid.submitOcr(request).settled;
    expect(invalidOutcome).toEqual({ ok: false, errorCode: 'LOCAL_TASK_INVALID_OUTPUT' });
    expect(invalid.list().tasks[0]).toMatchObject({
      state: 'failed',
      errorCode: 'LOCAL_TASK_INVALID_OUTPUT',
    });
    await invalid.close();

    for (const mode of ['unordered', 'out-of-bounds']) {
      const malformed = supervisorFor(root, await writeWorker(root, mode));
      expect(await malformed.submitOcr(request).settled).toEqual({
        ok: false,
        errorCode: 'LOCAL_TASK_INVALID_OUTPUT',
      });
      expect(malformed.list().tasks[0]).toMatchObject({
        state: 'failed',
        errorCode: 'LOCAL_TASK_INVALID_OUTPUT',
      });
      await malformed.close();
    }
  });

  it('normalizes nonzero source PTS to source-relative cues and keeps the duration bound', async () => {
    const root = tempDir('task-nonzero');
    const request = await makeRequest(root, { durationSeconds: 10 });
    const supervisor = supervisorFor(root, await writeWorker(root, 'nonzero-absolute'), {
      startSeconds: 11.4,
    });
    expect(await supervisor.submitOcr(request).settled).toEqual({
      ok: true,
      output: {
        cues: [
          { startMs: 1200, endMs: 3200, text: '??', confidence: 0.9 },
          { startMs: 9400, endMs: 10000, text: '??', confidence: 0.8 },
        ],
        framesDecoded: 120,
        ocrCalls: 2,
      },
    });
    expect(supervisor.list().tasks[0]).toMatchObject({ state: 'completed', errorCode: null });
    await supervisor.close();

    const rejected = supervisorFor(root, await writeWorker(root, 'nonzero-out-of-bounds'), {
      startSeconds: 11.4,
    });
    expect(await rejected.submitOcr(request).settled).toEqual({
      ok: false,
      errorCode: 'LOCAL_TASK_INVALID_OUTPUT',
    });
    expect(rejected.list().tasks[0]).toMatchObject({
      state: 'failed',
      errorCode: 'LOCAL_TASK_INVALID_OUTPUT',
    });
    await rejected.close();
  });

  it('fails the task when post-worker confirmation rejects the result', async () => {
    const root = tempDir('task-confirm');
    const request = await makeRequest(root);
    const supervisor = supervisorFor(root, await writeWorker(root, 'success'));
    const outcome = await supervisor.submitOcr({
      ...request,
      confirmOutput: () => 'LOCAL_TASK_EMPTY_OUTPUT',
    }).settled;
    expect(outcome).toEqual({ ok: false, errorCode: 'LOCAL_TASK_EMPTY_OUTPUT' });
    expect(supervisor.list().tasks[0]).toMatchObject({
      state: 'failed',
      errorCode: 'LOCAL_TASK_EMPTY_OUTPUT',
    });
    await supervisor.close();
  });

  it('cancels a running worker through its cancel file and cleans staging', async () => {
    const root = tempDir('task-cancel');
    const request = await makeRequest(root);
    const supervisor = supervisorFor(root, await writeWorker(root, 'slow-cancel'));
    const handle = supervisor.submitOcr(request);
    await waitFor(() => supervisor.list().tasks[0]?.state === 'running');
    const cancelling = supervisor.cancel(handle.task.taskId);
    expect(cancelling?.state).toBe('cancelling');
    expect(await handle.settled).toEqual({ ok: false, errorCode: 'LOCAL_TASK_CANCELLED' });
    expect(supervisor.list().tasks[0]).toMatchObject({
      state: 'cancelled',
      errorCode: 'LOCAL_TASK_CANCELLED',
    });
    expect(fs.existsSync(path.join(root, 'tasks', handle.task.taskId))).toBe(false);
    await supervisor.close();
  });

  it('force-kills a worker that ignores cancellation and enforces timeouts', async () => {
    const root = tempDir('task-kill');
    const request = await makeRequest(root);
    const hangWorker = await writeWorker(root, 'hang');
    const cancelling = supervisorFor(root, hangWorker, { cancelGraceMs: 40 });
    const cancelHandle = cancelling.submitOcr(request);
    await waitFor(() => cancelling.list().tasks[0]?.state === 'running');
    cancelling.cancel(cancelHandle.task.taskId);
    expect(await cancelHandle.settled).toEqual({
      ok: false,
      errorCode: 'LOCAL_TASK_CANCELLED',
    });
    await cancelling.close();

    const timingOut = supervisorFor(root, hangWorker, { timeoutMs: 80 });
    expect(await timingOut.submitOcr(request).settled).toEqual({
      ok: false,
      errorCode: 'LOCAL_TASK_TIMEOUT',
    });
    expect(timingOut.list().tasks[0]).toMatchObject({
      state: 'failed',
      errorCode: 'LOCAL_TASK_TIMEOUT',
    });
    await timingOut.close();
  });

  it('uses the shared background slot, lets queued tasks cancel, and reports a full queue', async () => {
    const root = tempDir('task-queue');
    const request = await makeRequest(root);
    const worker = await writeWorker(root, 'success');
    const supervisor = supervisorFor(root, worker);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocker = withSharedMediaJobSlot(() => gate, { kind: 'preview' });
    const queued = supervisor.submitOcr(request);
    await waitFor(() => supervisor.list().tasks[0]?.state === 'queued');
    const cancelled = supervisor.cancel(queued.task.taskId);
    expect(cancelled?.state).toBe('cancelling');
    expect(await queued.settled).toEqual({ ok: false, errorCode: 'LOCAL_TASK_CANCELLED' });

    const fillers: Promise<void>[] = [];
    for (let index = 0; index < 16; index += 1) {
      fillers.push(withSharedMediaJobSlot(async () => {}, { kind: 'preview' }));
    }
    const overflow = supervisor.submitOcr(request);
    expect(await overflow.settled).toEqual({ ok: false, errorCode: 'LOCAL_TASK_QUEUE_FULL' });
    expect(supervisor.list().tasks[0]).toMatchObject({
      state: 'failed',
      errorCode: 'LOCAL_TASK_QUEUE_FULL',
    });
    release();
    await blocker;
    await Promise.all(fillers);
    await supervisor.close();
  });

  it('sweeps only stale owned task staging directories on startup', async () => {
    const root = tempDir('task-stale');
    const taskDir = path.join(root, 'tasks');
    const stale = path.join(taskDir, 'task-0123456789abcdef');
    const fresh = path.join(taskDir, 'task-fedcba9876543210');
    const unowned = path.join(taskDir, 'task-aaaaaaaaaaaaaaaa');
    for (const [dir, id] of [
      [stale, 'task-0123456789abcdef'],
      [fresh, 'task-fedcba9876543210'],
    ] as const) {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(
        path.join(dir, '.kator-task.json'),
        JSON.stringify({ schema: 1, taskId: id }),
      );
    }
    await fsp.mkdir(path.join(stale, 'nested'), { recursive: true });
    await fsp.writeFile(path.join(stale, 'nested', 'partial.json'), '{}');
    await fsp.mkdir(unowned, { recursive: true });
    await fsp.writeFile(path.join(unowned, 'notes.txt'), 'not owned by Kator');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await fsp.utimes(stale, old, old);
    await fsp.utimes(unowned, old, old);
    const worker = await writeWorker(root, 'success');
    const supervisor = new LocalTaskSupervisor({
      taskDir,
      workerBin: process.execPath,
      workerPrefixArgs: [worker],
      ffmpegBin: process.execPath,
      ffprobeBin: process.execPath,
    });
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.readFileSync(path.join(unowned, 'notes.txt'), 'utf8')).toBe('not owned by Kator');
    await supervisor.close();
  });

  it('protects active task directories when stale recovery runs', async () => {
    const root = tempDir('task-active-stale');
    const request = await makeRequest(root);
    const worker = await writeWorker(root, 'progress');
    const supervisor = supervisorFor(root, worker);
    const active = supervisor.submitOcr(request);
    const activeDir = path.join(root, 'tasks', active.task.taskId);
    await waitFor(() => fs.existsSync(path.join(activeDir, '.kator-task.json')));
    const staleDir = path.join(root, 'tasks', 'task-0123456789abcdef');
    await fsp.mkdir(staleDir, { recursive: true });
    await fsp.writeFile(
      path.join(staleDir, '.kator-task.json'),
      JSON.stringify({ schema: 1, taskId: 'task-0123456789abcdef' }),
    );
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await fsp.utimes(activeDir, old, old);
    await fsp.utimes(staleDir, old, old);

    const second = supervisor.submitOcr(request);
    expect(fs.existsSync(staleDir)).toBe(false);
    expect(fs.existsSync(activeDir)).toBe(true);
    await fsp.writeFile(path.join(root, 'progress-gate'), 'go');
    expect((await active.settled).ok).toBe(true);
    expect((await second.settled).ok).toBe(true);
    await supervisor.close();
  });
});

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasFfmpeg())('LocalTaskSupervisor nonzero-offset fixture', () => {
  it('accepts source PTS from the nonzero-start MPEG-TS fixture as source-relative cues', async () => {
    const root = tempDir('task-offset-fixture');
    const input = path.join(root, 'offset.ts');
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-nostdin',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=64x36:rate=10:duration=10',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-f',
        'mpegts',
        '-muxdelay',
        '0',
        '-muxpreload',
        '0',
        '-output_ts_offset',
        '11.4',
        input,
      ],
      { stdio: 'ignore' },
    );
    const request = await makeRequest(root, {
      inputPath: input,
      durationSeconds: 10,
      width: 64,
      height: 36,
    });
    const worker = await writeWorker(root, 'nonzero-absolute');
    const supervisor = new LocalTaskSupervisor({
      taskDir: path.join(root, 'tasks'),
      workerBin: process.execPath,
      workerPrefixArgs: [worker],
      ffmpegBin: process.execPath,
      ffprobeBin: 'ffprobe',
    });
    expect(await supervisor.submitOcr(request).settled).toEqual({
      ok: true,
      output: {
        cues: [
          { startMs: 1200, endMs: 3200, text: '??', confidence: 0.9 },
          { startMs: 9400, endMs: 10000, text: '??', confidence: 0.8 },
        ],
        framesDecoded: 120,
        ocrCalls: 2,
      },
    });
    expect(supervisor.list().tasks[0]).toMatchObject({ state: 'completed', errorCode: null });
    await supervisor.close();
  });
});

describe('local task routes', () => {
  it('authenticates, lists tasks and cancels a running task', async () => {
    const root = tempDir('task-route');
    const request = await makeRequest(root);
    const supervisor = supervisorFor(root, await writeWorker(root, 'slow-cancel'));
    const stateDir = tempDir('task-route-state');
    const config = createDefaultServerConfig(0);
    const handle = await startLocalServer(config, undefined, {
      library: new ProjectLibrary({ stateDir, roots: [root] }),
      createSessionManager: (() => {
        throw new Error('No sessions are opened by the task API test.');
      }) as unknown as () => SessionManager,
      localTasks: supervisor,
    });
    const auth = { authorization: `Bearer ${config.capabilityToken}` };
    try {
      expect((await fetch(`${handle.url}/api/local-tasks`)).status).toBe(401);
      const initial = await fetch(`${handle.url}/api/local-tasks`, { headers: auth });
      expect(initial.status).toBe(200);
      expect((await initial.json()) as unknown).toEqual({ tasks: [] });

      const submitted = supervisor.submitOcr(request);
      await waitFor(() => supervisor.list().tasks[0]?.state === 'running');
      const activity = async () =>
        (await (await fetch(`${handle.url}/api/activity`, { headers: auth })).json()) as unknown;
      expect((await fetch(`${handle.url}/api/activity`)).status).toBe(401);
      expect(await activity()).toEqual({ active: ['transcription'] });
      const listResponse = await fetch(`${handle.url}/api/local-tasks`, { headers: auth });
      expect(listResponse.status).toBe(200);
      const listed = (await listResponse.json()) as {
        tasks: Array<{ taskId: string; state: string }>;
      };
      expect(listed.tasks[0]).toMatchObject({
        taskId: submitted.task.taskId,
        state: 'running',
      });

      const cancelResponse = await fetch(
        `${handle.url}/api/local-tasks/${submitted.task.taskId}/cancel`,
        { method: 'POST', headers: auth },
      );
      expect(cancelResponse.status).toBe(200);
      expect(((await cancelResponse.json()) as { task: { state: string } }).task.state).toBe(
        'cancelling',
      );
      expect(await submitted.settled).toEqual({
        ok: false,
        errorCode: 'LOCAL_TASK_CANCELLED',
      });
      expect(await activity()).toEqual({ active: [] });
      const missing = await fetch(`${handle.url}/api/local-tasks/task-missing/cancel`, {
        method: 'POST',
        headers: auth,
      });
      expect(missing.status).toBe(404);
      expect(((await missing.json()) as { error: string }).error).toBe('LOCAL_TASK_NOT_FOUND');
    } finally {
      await handle.close();
    }
  });
});

it('uses CPU during a temporary Vulkan failure and returns to GPU on a later line', async () => {
  const root = tempDir('voice-retry');
  for (const backend of ['cpu', 'vulkan']) {
    fs.mkdirSync(path.join(root, backend));
    fs.writeFileSync(path.join(root, backend, 'worker'), '');
  }
  fs.writeFileSync(path.join(root, 'pipe-v1'), '1');
  let now = Date.now();
  const report = {
    contract: 'kator-gpu-devices',
    vulkanAvailable: true,
    devices: [
      {
        index: 1,
        name: 'Test',
        kind: 'discrete',
        apiVersion: '1.3',
        deviceLocalBytes: 8 * 1024 ** 3,
      },
    ],
  };
  const tasks = new LocalTaskSupervisor({
    taskDir: path.join(root, 'tasks'),
    now: () => new Date(now),
    voxpocketBin: path.join(root, 'cpu', 'worker'),
    speechWorkerBin: process.execPath,
    speechWorkerPrefixArgs: ['-e', 'console.log(' + JSON.stringify(JSON.stringify(report)) + ')'],
  });
  const backends: string[] = [];
  const run = vi
    .spyOn(VoiceSession.prototype, 'run')
    .mockResolvedValueOnce(1)
    .mockImplementation(async (job) => {
      fs.writeFileSync(job.fields[3]!, 'audio');
      return 0;
    });
  try {
    for (const elapsed of [0, 1000, 60000]) {
      now += elapsed;
      const result = await tasks.submitTts({
        assetId: 'test',
        text: 'test',
        modelPath: path.join(root, 'pipe-v1'),
        onBackend: (b) => backends.push(b),
      }).settled;
      expect(result.ok).toBe(true);
    }
    expect(backends).toEqual(['vulkan', 'cpu-fallback', 'cpu-fallback', 'vulkan']);
    expect(run.mock.calls.at(-1)?.[0].env['GGML_VK_VISIBLE_DEVICES']).toBe('1');
  } finally {
    run.mockRestore();
  }
});

it('prefers CUDA on NVIDIA discrete GPUs when available and falls back to Vulkan before CPU', async () => {
  const root = tempDir('voice-cuda');
  for (const backend of ['cpu', 'vulkan', 'cuda']) {
    fs.mkdirSync(path.join(root, backend));
    fs.writeFileSync(path.join(root, backend, 'worker'), '');
  }
  fs.writeFileSync(path.join(root, 'pipe-v1'), '1');
  let now = Date.now();
  const report = {
    contract: 'kator-gpu-devices',
    vulkanAvailable: true,
    devices: [
      {
        index: 0,
        name: 'NVIDIA GeForce RTX 3080 Laptop GPU',
        kind: 'discrete',
        apiVersion: '1.3',
        deviceLocalBytes: 8 * 1024 ** 3,
      },
    ],
  };
  const tasks = new LocalTaskSupervisor({
    taskDir: path.join(root, 'tasks'),
    now: () => new Date(now),
    voxpocketBin: path.join(root, 'cpu', 'worker'),
    speechWorkerBin: process.execPath,
    speechWorkerPrefixArgs: ['-e', 'console.log(' + JSON.stringify(JSON.stringify(report)) + ')'],
  });
  const backends: string[] = [];
  const run = vi
    .spyOn(VoiceSession.prototype, 'run')
    .mockResolvedValueOnce(1) // CUDA fails once -> should fall back to Vulkan, NOT CPU
    .mockImplementation(async (job) => {
      fs.writeFileSync(job.fields[3]!, 'audio');
      return 0;
    });
  try {
    for (const elapsed of [0, 1000, 60000]) {
      now += elapsed;
      const result = await tasks.submitTts({
        assetId: 'test',
        text: 'test',
        modelPath: path.join(root, 'pipe-v1'),
        onBackend: (b) => backends.push(b),
      }).settled;
      expect(result.ok).toBe(true);
    }
    expect(backends).toEqual(['cuda', 'vulkan', 'vulkan', 'cuda']);
  } finally {
    run.mockRestore();
  }
});

it('uses a separately installed CUDA worker and offers it only on supported NVIDIA GPUs', async () => {
  const root = tempDir('voice-cuda-addon');
  for (const backend of ['cpu', 'vulkan', 'addon']) {
    fs.mkdirSync(path.join(root, backend));
    fs.writeFileSync(path.join(root, backend, 'worker'), '');
  }
  fs.writeFileSync(path.join(root, 'pipe-v1'), '1');
  const addon = path.join(root, 'addon', 'worker');
  let installed: string | null = null;
  const supervisor = (name: string, withAddon = true) => {
    const report = {
      contract: 'kator-gpu-devices',
      vulkanAvailable: true,
      devices: [
        { index: 0, name, kind: 'discrete', apiVersion: '1.3', deviceLocalBytes: 8 * 1024 ** 3 },
      ],
    };
    return new LocalTaskSupervisor({
      taskDir: path.join(root, 'tasks'),
      voxpocketBin: path.join(root, 'cpu', 'worker'),
      speechWorkerBin: process.execPath,
      speechWorkerPrefixArgs: ['-e', 'console.log(' + JSON.stringify(JSON.stringify(report)) + ')'],
      ...(withAddon ? { installedCudaVoice: async () => installed } : {}),
    });
  };
  const rtx = supervisor('NVIDIA GeForce RTX 3080 Laptop GPU');
  expect(await rtx.cudaVoiceUnavailable()).toBeNull();
  expect(await supervisor('NVIDIA GeForce GTX 1660 Ti').cudaVoiceUnavailable()).toBeNull();
  expect(await supervisor('NVIDIA GeForce GTX 1080 Ti').cudaVoiceUnavailable()).toBe('gpu');
  expect(await supervisor('AMD Radeon RX 7900 XTX').cudaVoiceUnavailable()).toBe('gpu');
  expect(await supervisor('NVIDIA GeForce RTX 3080', false).cudaVoiceUnavailable()).toBe('windows');

  // Settings → Hardware names the card and the build that voices run on.
  expect(await rtx.hardware()).toMatchObject({
    devices: [{ name: 'NVIDIA GeForce RTX 3080 Laptop GPU' }],
    uses: { voice: 'vulkan', gpu: 'NVIDIA GeForce RTX 3080 Laptop GPU', canAddCuda: true },
  });

  const bins: string[] = [];
  const backends: string[] = [];
  const run = vi.spyOn(VoiceSession.prototype, 'run').mockImplementation(async (job) => {
    bins.push(job.bin);
    fs.writeFileSync(job.fields[3]!, 'audio');
    return 0;
  });
  const speak = async () => {
    const result = await rtx.submitTts({
      assetId: 'test',
      text: 'test',
      modelPath: path.join(root, 'pipe-v1'),
      onBackend: (b) => backends.push(b),
    }).settled;
    expect(result.ok).toBe(true);
  };
  try {
    await speak();
    installed = addon;
    await speak();
    await rtx.removingCudaVoice(addon, speak);
    expect(backends).toEqual(['vulkan', 'cuda', 'vulkan']);
    expect(bins[1]).toBe(addon);
  } finally {
    run.mockRestore();
  }

  expect((await rtx.hardware()).uses).toMatchObject({ voice: 'cuda', canAddCuda: false });
  expect((await supervisor('NVIDIA GeForce GTX 1080 Ti').hardware()).uses.canAddCuda).toBe(false);

  const release = vi.spyOn(VoiceSession.prototype, 'releaseExecutable').mockResolvedValue(false);
  const remove = vi.fn();
  try {
    await expect(rtx.removingCudaVoice(addon, remove)).rejects.toMatchObject({
      code: 'MODEL_BUSY',
    });
    expect(remove).not.toHaveBeenCalled();
  } finally {
    release.mockRestore();
  }
  // A worker bundled with the app makes the separate package redundant.
  fs.mkdirSync(path.join(root, 'cuda'));
  fs.writeFileSync(path.join(root, 'cuda', 'worker'), '');
  expect(await rtx.cudaVoiceUnavailable()).toBe('included');
});

it('uses the CPU voice worker when there is no build for the graphics card', async () => {
  const root = tempDir('voice-cpu-only');
  fs.mkdirSync(path.join(root, 'cpu'));
  fs.writeFileSync(path.join(root, 'cpu', 'worker'), '');
  fs.writeFileSync(path.join(root, 'pipe-v1'), '1');
  const tasks = new LocalTaskSupervisor({
    taskDir: path.join(root, 'tasks'),
    voxpocketBin: path.join(root, 'cpu', 'worker'),
    speechWorkerBin: path.join(root, 'missing'),
  });
  const backends: string[] = [];
  const run = vi.spyOn(VoiceSession.prototype, 'run').mockImplementation(async (job) => {
    fs.writeFileSync(job.fields[3]!, 'audio');
    return 0;
  });
  try {
    const result = await tasks.submitTts({
      assetId: 'test',
      text: 'test',
      modelPath: path.join(root, 'pipe-v1'),
      onBackend: (b) => backends.push(b),
    }).settled;
    expect(result.ok).toBe(true);
    expect(backends).toEqual(['cpu']);
    expect((await tasks.hardware()).uses).toEqual({
      transcription: null,
      voice: 'cpu',
      gpu: null,
      canAddCuda: false,
    });
  } finally {
    run.mockRestore();
  }
});

it('emits local_ai.task diagnostics for completed and failed TTS tasks without leaking text or paths', async () => {
  const root = tempDir('voice-diagnostics');
  fs.mkdirSync(path.join(root, 'cpu'));
  fs.writeFileSync(path.join(root, 'cpu', 'worker'), '');
  fs.writeFileSync(path.join(root, 'pipe-v1'), '1');
  const modelPath = path.join(root, 'voxpocket-v6.3-Q8_0.gguf');
  fs.writeFileSync(modelPath, '1');
  const events: unknown[] = [];
  const tasks = new LocalTaskSupervisor({
    taskDir: path.join(root, 'tasks'),
    voxpocketBin: path.join(root, 'cpu', 'worker'),
    speechWorkerBin: path.join(root, 'missing'),
    onDiagnostic: (event) => events.push(event),
  });
  const run = vi
    .spyOn(VoiceSession.prototype, 'run')
    .mockImplementationOnce(async (job) => {
      fs.writeFileSync(job.fields[3]!, 'audio');
      return 0;
    })
    .mockImplementationOnce(async () => 12);
  try {
    const okResult = await tasks.submitTts({
      assetId: 'secret-asset-id',
      text: 'private spoken prompt text',
      modelPath,
    }).settled;
    expect(okResult.ok).toBe(true);

    const failResult = await tasks.submitTts({
      assetId: 'secret-asset-id',
      text: 'another private prompt',
      modelPath,
    }).settled;
    expect(failResult.ok).toBe(false);

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: 'local_ai.task.completed',
      taskKind: 'tts',
      modelId: 'voxpocket-v6.3',
      backend: 'cpu',
      outcome: 'success',
    });
    expect(events[1]).toMatchObject({
      type: 'local_ai.task.failed',
      taskKind: 'tts',
      modelId: 'voxpocket-v6.3',
      backend: 'cpu',
      outcome: 'failure',
      localTaskErrorCode: 'LOCAL_TASK_WORKER_FAILED',
    });
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('private spoken prompt text');
    expect(serialized).not.toContain('secret-asset-id');
    expect(serialized).not.toContain(root);
  } finally {
    run.mockRestore();
  }
});
