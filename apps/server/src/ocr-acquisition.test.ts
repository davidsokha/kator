import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_OCR_REGION,
  type LocalModelPackage,
  type SourceTranscript,
} from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { MockProviderAdapter } from './agent/mock-adapter.js';
import { SessionManager } from './agent/session-manager.js';
import {
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
  type LocalServerHandle,
  type ProjectManager,
} from './index.js';
import { LocalModelManager } from './local-models.js';
import { LocalTaskSupervisor } from './local-tasks.js';
import {
  OCR_ENGINE_VERSION,
  OCR_PARSER_VERSION,
  acquireOcrSubtitle,
  ocrModelAvailable,
  recognizeOcrSample,
} from './ocr-acquisition.js';
import { ProjectLibrary } from './project-library.js';
import { SubtitleAcquisitionError, sourceKeyFor } from './subtitle-acquisition.js';

const tempDirs: string[] = [];
const ms = (value: number) => createRationalTime(String(value), 1000, 1);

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

function sha256(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function ocrFixture(): {
  readonly pkg: LocalModelPackage;
  readonly contents: ReadonlyMap<string, Buffer>;
} {
  const contents = new Map<string, Buffer>([
    ['v6_small_det/inference.onnx', Buffer.from('det fixture')],
    ['v6_small_rec/inference.onnx', Buffer.from('rec fixture')],
    ['v6_small_rec/dict.txt', Buffer.from('dict fixture')],
  ]);
  const artifacts = [...contents.entries()].map(([relativePath, bytes]) => ({
    relativePath,
    bytes: bytes.length,
    sha256: sha256(bytes),
  }));
  return {
    contents,
    pkg: {
      id: 'pp-ocrv6-small',
      capability: 'Subtitle recognition',
      model: 'PP-OCRv6 Small',
      runtime: 'ONNX Runtime (CPU)',
      description: 'Read fixture subtitles.',
      artifacts,
      totalBytes: artifacts.reduce((sum, artifact) => sum + artifact.bytes, 0),
      license: 'Apache-2.0',
      distribution: 'cleared',
      acceptance: 'accepted',
      installable: true,
    },
  };
}

async function installOcrModels(
  root: string,
  pkg: LocalModelPackage,
  contents: ReadonlyMap<string, Buffer>,
): Promise<LocalModelManager> {
  const source = path.join(root, 'model-source');
  for (const [relativePath, content] of contents) {
    const file = path.join(source, ...relativePath.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  const manager = new LocalModelManager({
    modelsDir: path.join(root, 'models'),
    inventory: [pkg],
  });
  await manager.importPackage(pkg.id, source);
  return manager;
}

async function writeFakeWorker(
  root: string,
  pkg: LocalModelPackage,
  mode: 'success' | 'no-cues' | 'fail' | 'mutate' | 'invalid-sample',
  dimensions: { readonly width: number; readonly height: number },
): Promise<string> {
  const script = path.join(root, `ocr-worker-${mode}.mjs`);
  const sha = Object.fromEntries(
    pkg.artifacts.map((artifact) => [artifact.relativePath, artifact.sha256]),
  );
  const body = `import fs from 'node:fs';
const args = process.argv.slice(2);
const flags = {};
for (let i = 0; i < args.length; i += 2) flags[args[i]] = args[i + 1];
for (const key of ['--det','--det-sha256','--rec','--rec-sha256','--dict','--dict-sha256','--input','--output','--ffmpeg-bin','--ffprobe-bin','--width','--height','--threads','--cancel-file']) {
  if (!flags[key]) process.exit(9);
}
if (flags['--det-sha256'] !== ${JSON.stringify(sha['v6_small_det/inference.onnx'])}) process.exit(9);
if (flags['--rec-sha256'] !== ${JSON.stringify(sha['v6_small_rec/inference.onnx'])}) process.exit(9);
if (flags['--dict-sha256'] !== ${JSON.stringify(sha['v6_small_rec/dict.txt'])}) process.exit(9);
if (flags['--width'] !== ${JSON.stringify(String(dimensions.width))}) process.exit(9);
if (flags['--height'] !== ${JSON.stringify(String(dimensions.height))}) process.exit(9);
if (flags['--threads'] !== '4') process.exit(9);
if (flags['--roi'] !== undefined && !/^\\d+,\\d+,\\d+,\\d+$/.test(flags['--roi'])) process.exit(9);
if (fs.existsSync(flags['--cancel-file'])) process.exit(130);
const mode = ${JSON.stringify(mode)};
if (mode === 'fail') process.exit(1);
if (mode === 'mutate') fs.appendFileSync(flags['--input'], 'changed');
if (flags['--sample-ms'] !== undefined) {
  const empty = mode === 'no-cues';
  const invalidSample = mode === 'invalid-sample';
  fs.writeFileSync(flags['--output'], JSON.stringify({
    status: 'ok', frames_decoded: 1, ocr_calls: empty || invalidSample ? 0 : 1,
    sample_text: invalidSample ? 'broken' : empty ? '' : 'sample line',
    sample_confidence: invalidSample ? null : empty ? null : 0.875,
    load_s: 0.1, total_s: 0.2,
  }));
  process.exit(0);
}
const cues = mode === 'no-cues' ? [] : [
  { start_ms: 1200, end_ms: 2400, text: '你好', confidence: 0.9 },
  { start_ms: 2600, end_ms: 4000, text: '再见', confidence: 0.8 },
];
fs.writeFileSync(flags['--output'], JSON.stringify({
  status: 'ok', fps: 10, change_threshold: 2, frames_decoded: 100, ocr_calls: 2,
  emitted_cues: cues.length, load_s: 0.1, total_s: 0.2, cues,
}));
process.exit(0);
`;
  fs.writeFileSync(script, body);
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

async function refusal(run: Promise<unknown>): Promise<SubtitleAcquisitionError> {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(SubtitleAcquisitionError);
  return error as SubtitleAcquisitionError;
}

async function setup(
  mode: 'success' | 'no-cues' | 'fail' | 'mutate' | 'invalid-sample' = 'success',
  dimensions = { width: 640, height: 360 },
) {
  const root = tempDir('ocr-acquire');
  const { pkg, contents } = ocrFixture();
  const models = await installOcrModels(root, pkg, contents);
  const worker = await writeFakeWorker(root, pkg, mode, dimensions);
  const tasks = new LocalTaskSupervisor({
    taskDir: path.join(root, 'tasks'),
    workerBin: process.execPath,
    workerPrefixArgs: [worker],
    ffmpegBin: process.execPath,
    ffprobeBin: process.execPath,
    ffprobePrefixArgs: [writeProbe(root)],
  });
  const input = path.join(root, 'video.mp4');
  fs.writeFileSync(input, 'video bytes');
  return {
    root,
    pkg,
    models,
    tasks,
    input,
    asset: { assetId: 'asset-01', sha256: 'a'.repeat(64), locator: input },
  };
}

describe('OCR transcript acquisition', () => {
  it('completes an optional dubbing scan without creating an empty transcript', async () => {
    const context = await setup('no-cues');
    const scan = await acquireOcrSubtitle({
      asset: context.asset,
      durationSeconds: 12,
      width: 640,
      height: 360,
      models: context.models,
      tasks: context.tasks,
      allowEmpty: true,
      commit: () => {
        throw new Error('Unexpected commit');
      },
    });
    expect(scan).toBeNull();
  });

  it('turns validated worker cues into a deterministic source transcript', async () => {
    const context = await setup('success');
    const committed: SourceTranscript[] = [];
    const acquire = () =>
      acquireOcrSubtitle({
        asset: context.asset,
        durationSeconds: 12,
        width: 640,
        height: 360,
        language: 'zh',
        models: context.models,
        tasks: context.tasks,
        commit: (transcript) => {
          committed.push(transcript);
        },
      });
    const acquired = await acquire();
    expect(acquired.transcript.origin).toEqual({
      kind: 'ocr',
      engine: 'kator-ppocrv6-worker',
      engineVersion: OCR_ENGINE_VERSION,
      parserVersion: OCR_PARSER_VERSION,
      region: DEFAULT_OCR_REGION,
      model: {
        id: 'pp-ocrv6-small',
        detSha256: context.pkg.artifacts.find((item) => item.relativePath.includes('_det/'))
          ?.sha256,
        recSha256: context.pkg.artifacts.find(
          (item) => item.relativePath === 'v6_small_rec/inference.onnx',
        )?.sha256,
        dictSha256: context.pkg.artifacts.find(
          (item) => item.relativePath === 'v6_small_rec/dict.txt',
        )?.sha256,
      },
    });
    expect(acquired.transcript.language).toEqual({ tag: 'zh', basis: 'user' });
    expect(acquired.transcript.timePrecision).toEqual({ rateNumerator: 1000, rateDenominator: 1 });
    expect(acquired.transcript.cues).toEqual([
      {
        cueId: 'cue-00001',
        ordinal: 1,
        start: ms(1200),
        end: ms(2400),
        text: '你好',
        speaker: null,
      },
      {
        cueId: 'cue-00002',
        ordinal: 2,
        start: ms(2600),
        end: ms(4000),
        text: '再见',
        speaker: null,
      },
    ]);
    expect(acquired.transcript.transcriptId).toMatch(/^tr-[0-9a-f]{32}$/);
    expect(acquired.transcript.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(acquired.transcript.report.warnings.length).toBeGreaterThan(0);
    expect(acquired.output).toMatchObject({ framesDecoded: 100, ocrCalls: 2 });
    expect(sourceKeyFor(acquired.transcript.origin, null)).toBe('ocr:kator-ppocrv6-worker');

    // Idempotent for the same source, model, options and text.
    const again = await acquire();
    expect(again.transcript).toEqual(acquired.transcript);
    expect(committed).toEqual([acquired.transcript, acquired.transcript]);
    await context.tasks.close();
  });

  it('records the chosen region in OCR origin and transcript identity', async () => {
    const context = await setup('success');
    const region = { x: 10, y: 50, w: 50, h: 25 };
    const acquire = (chosen?: {
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    }) =>
      acquireOcrSubtitle({
        asset: context.asset,
        durationSeconds: 12,
        width: 640,
        height: 360,
        region: chosen,
        models: context.models,
        tasks: context.tasks,
        commit: () => undefined,
      });
    const custom = await acquire(region);
    const byDefault = await acquire();
    expect(custom.transcript.origin).toMatchObject({ kind: 'ocr', region });
    expect(byDefault.transcript.origin).toMatchObject({
      kind: 'ocr',
      region: DEFAULT_OCR_REGION,
    });
    expect(custom.transcript.transcriptId).not.toBe(byDefault.transcript.transcriptId);

    const invalid = await refusal(acquire({ x: 80, y: 0, w: 30, h: 20 }));
    expect(invalid.code).toBe('OCR_REGION_INVALID');
    await context.tasks.close();
  });

  it('recognizes one sample frame from the chosen region without storing a transcript', async () => {
    const context = await setup('success');
    const region = { x: 10, y: 50, w: 50, h: 25 };
    const sample = await recognizeOcrSample({
      asset: context.asset,
      durationSeconds: 12,
      width: 640,
      height: 360,
      atMs: 2500.4,
      region,
      language: 'zh',
      models: context.models,
      tasks: context.tasks,
    });
    expect(sample).toEqual({
      atMs: 2500,
      region,
      text: 'sample line',
      confidence: 0.875,
    });
    expect(context.tasks.list().tasks[0]).toMatchObject({
      state: 'completed',
      errorCode: null,
    });

    // The chosen default area is used when the request omits one.
    const defaultSample = await recognizeOcrSample({
      asset: context.asset,
      durationSeconds: 12,
      width: 640,
      height: 360,
      atMs: 0,
      models: context.models,
      tasks: context.tasks,
    });
    expect(defaultSample).toMatchObject({ atMs: 0, region: DEFAULT_OCR_REGION });
    await context.tasks.close();
  });

  it('reports an empty OCR sample as text-free rather than a failure', async () => {
    const context = await setup('no-cues');
    const sample = await recognizeOcrSample({
      asset: context.asset,
      durationSeconds: 12,
      width: 640,
      height: 360,
      atMs: 1000,
      models: context.models,
      tasks: context.tasks,
    });
    expect(sample).toMatchObject({ text: '', confidence: null });
    expect(context.tasks.list().tasks[0]).toMatchObject({
      state: 'completed',
      errorCode: null,
    });
    await context.tasks.close();
  });

  it('refuses invalid sample regions, times, output and source changes by code', async () => {
    const context = await setup('success');
    const base = {
      asset: context.asset,
      durationSeconds: 12,
      width: 640,
      height: 360,
      atMs: 1000,
      models: context.models,
      tasks: context.tasks,
    };
    for (const region of [
      null,
      {},
      { x: -1, y: 0, w: 10, h: 10 },
      { x: 0, y: 0, w: 0, h: 10 },
      { x: 80, y: 0, w: 30, h: 10 },
      { x: 0, y: 0, w: 10, h: '20' },
      { x: Number.NaN, y: 0, w: 10, h: 10 },
    ]) {
      expect((await refusal(recognizeOcrSample({ ...base, region }))).code).toBe(
        'OCR_REGION_INVALID',
      );
    }
    for (const atMs of [-1, 12001, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect((await refusal(recognizeOcrSample({ ...base, atMs }))).code).toBe(
        'OCR_SAMPLE_TIME_INVALID',
      );
    }
    expect(context.tasks.list().tasks).toEqual([]);
    await context.tasks.close();

    const invalidOutput = await setup('invalid-sample');
    expect(
      (
        await refusal(
          recognizeOcrSample({
            asset: invalidOutput.asset,
            durationSeconds: 12,
            width: 640,
            height: 360,
            atMs: 1000,
            models: invalidOutput.models,
            tasks: invalidOutput.tasks,
          }),
        )
      ).code,
    ).toBe('OCR_INVALID_OUTPUT');
    expect(invalidOutput.tasks.list().tasks[0]).toMatchObject({
      state: 'failed',
      errorCode: 'LOCAL_TASK_INVALID_OUTPUT',
    });
    await invalidOutput.tasks.close();

    const mutated = await setup('mutate');
    expect(
      (
        await refusal(
          recognizeOcrSample({
            asset: mutated.asset,
            durationSeconds: 12,
            width: 640,
            height: 360,
            atMs: 1000,
            models: mutated.models,
            tasks: mutated.tasks,
          }),
        )
      ).code,
    ).toBe('OCR_SOURCE_CHANGED');
    expect(mutated.tasks.list().tasks[0]).toMatchObject({
      state: 'failed',
      errorCode: 'LOCAL_TASK_SOURCE_CHANGED',
    });
    await mutated.tasks.close();
  });

  it('fails the task before completion when transcript persistence fails', async () => {
    const context = await setup('success');
    const error = await refusal(
      acquireOcrSubtitle({
        asset: context.asset,
        durationSeconds: 12,
        width: 640,
        height: 360,
        models: context.models,
        tasks: context.tasks,
        commit: () => {
          throw new Error('disk full');
        },
      }),
    );
    expect(error.code).toBe('TRANSCRIPT_STORAGE_UNAVAILABLE');
    expect(context.tasks.list().tasks[0]).toMatchObject({
      state: 'failed',
      errorCode: 'LOCAL_TASK_STORAGE_UNAVAILABLE',
    });
    await context.tasks.close();
  });

  it('refuses a missing model, unsupported dimensions, empty results and worker failures by code', async () => {
    const missing = await setup('success');
    const emptyModels = new LocalModelManager({
      modelsDir: path.join(missing.root, 'empty-models'),
      inventory: [missing.pkg],
    });
    expect(await ocrModelAvailable(emptyModels)).toBe(false);
    expect(await ocrModelAvailable(missing.models)).toBe(true);
    expect(
      (
        await refusal(
          acquireOcrSubtitle({
            asset: missing.asset,
            durationSeconds: 5,
            width: 640,
            height: 360,
            models: emptyModels,
            tasks: missing.tasks,
            commit: () => undefined,
          }),
        )
      ).code,
    ).toBe('OCR_MODEL_NOT_INSTALLED');

    expect(
      (
        await refusal(
          acquireOcrSubtitle({
            asset: missing.asset,
            durationSeconds: 5,
            width: 641,
            height: 360,
            models: missing.models,
            tasks: missing.tasks,
            commit: () => undefined,
          }),
        )
      ).code,
    ).toBe('OCR_SOURCE_UNSUPPORTED');
    expect(missing.tasks.list().tasks).toEqual([]);
    await missing.tasks.close();

    for (const [mode, code, taskCode] of [
      ['no-cues', 'OCR_NO_CUES', 'LOCAL_TASK_EMPTY_OUTPUT'],
      ['fail', 'OCR_FAILED', 'LOCAL_TASK_WORKER_FAILED'],
      ['mutate', 'OCR_SOURCE_CHANGED', 'LOCAL_TASK_SOURCE_CHANGED'],
    ] as const) {
      const context = await setup(mode);
      expect(
        (
          await refusal(
            acquireOcrSubtitle({
              asset: context.asset,
              durationSeconds: 5,
              width: 640,
              height: 360,
              models: context.models,
              tasks: context.tasks,
              commit: () => undefined,
            }),
          )
        ).code,
      ).toBe(code);
      expect(context.tasks.list().tasks[0]).toMatchObject({
        state: 'failed',
        errorCode: taskCode,
      });
      await context.tasks.close();
    }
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

describe.skipIf(!hasFfmpeg())('OCR transcript route', () => {
  const TOKEN = 'test-token-for-ocr-route-0123456789abcdef012345';
  let root: string;
  let handle: LocalServerHandle;
  let base: string;
  let assetId: string;

  async function api<T>(route: string, body?: unknown) {
    const response = await fetch(`${handle.url}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  }

  it('reads burned-in subtitles into the existing transcript store and list', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kator-ocr-route-')));
    const mediaDir = path.join(root, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    const video = path.join(mediaDir, 'drama.mp4');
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
        'testsrc=size=64x36:rate=10:duration=5',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        video,
      ],
      { stdio: 'ignore' },
    );
    const { pkg, contents } = ocrFixture();
    const models = await installOcrModels(root, pkg, contents);
    const worker = await writeFakeWorker(root, pkg, 'success', { width: 64, height: 36 });
    const tasks = new LocalTaskSupervisor({
      taskDir: path.join(root, 'tasks'),
      workerBin: process.execPath,
      workerPrefixArgs: [worker],
      ffmpegBin: process.execPath,
      ffprobeBin: process.execPath,
      ffprobePrefixArgs: [writeProbe(root)],
    });
    const library = new ProjectLibrary({
      stateDir: path.join(root, 'state'),
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      createSessionManager: (manager: ProjectManager) =>
        new SessionManager(manager, { adapters: [new MockProviderAdapter()] }),
      localModels: models,
      localTasks: tasks,
    });
    const auth = {
      authorization: `Bearer ${TOKEN}`,
      'content-type': 'application/json',
    };
    const readiness = await fetch(`${handle.url}/api/local-ai/ocr-readiness`, {
      headers: auth,
    });
    expect(readiness.status).toBe(200);
    expect((await readiness.json()) as unknown).toEqual({
      modelInstalled: true,
      workerAvailable: true,
      workerProblem: null,
    });
    expect((await fetch(`${handle.url}/api/local-ai/ocr-readiness`)).status).toBe(401);

    const created = await api<{ projectId: string }>('/api/library/create', {
      name: 'OCR project',
      width: 540,
      height: 960,
    });
    base = `/api/projects/${created.body.projectId}`;
    const imported = await api<{ importedIds: string[] }>(`${base}/media`, {
      requestId: 'import-1',
      baseRevision: 'rev-0001',
      paths: [video],
    });
    assetId = imported.body.importedIds[0]!;

    const sampleRegion = { x: 10, y: 50, w: 50, h: 25 };
    const acquired = await api<{
      transcript: {
        transcriptId: string;
        origin: { kind: string; region?: unknown };
        cues: Array<{ text: string; start: unknown }>;
      };
      status: string;
    }>(`${base}/transcripts`, {
      assetId,
      source: { kind: 'ocr', language: 'zh', region: sampleRegion },
    });
    expect(acquired.status).toBe(200);
    expect(acquired.body.status).toBe('current');
    expect(acquired.body.transcript.origin.kind).toBe('ocr');
    expect(acquired.body.transcript.origin.region).toEqual(sampleRegion);
    expect(acquired.body.transcript.cues.map((cue) => cue.text)).toEqual(['你好', '再见']);
    expect(acquired.body.transcript.cues[0]!.start).toEqual(ms(1200));

    const listed = await api<{
      transcripts: Array<{ transcriptId: string; origin: { kind: string; engine?: string } }>;
    }>(`${base}/transcripts`);
    expect(listed.body.transcripts).toHaveLength(1);
    expect(listed.body.transcripts[0]).toMatchObject({
      transcriptId: acquired.body.transcript.transcriptId,
      origin: { kind: 'ocr', engine: 'kator-ppocrv6-worker' },
    });
    expect(JSON.stringify(listed.body)).not.toContain(root);
    expect(sha256Hex(fs.readFileSync(video))).toMatch(/^[0-9a-f]{64}$/);

    // A playhead sample returns one recognized line and never stores a transcript.
    const sample = await api<{
      atMs: number;
      region: unknown;
      text: string;
      confidence: number | null;
    }>(`${base}/transcripts/ocr-sample`, {
      assetId,
      atMs: 2500,
      region: sampleRegion,
      language: 'zh',
    });
    expect(sample.status).toBe(200);
    expect(sample.body).toEqual({
      atMs: 2500,
      region: sampleRegion,
      text: 'sample line',
      confidence: 0.875,
    });
    const sampleTasks = await api<{
      tasks: Array<{ state: string; errorCode: string | null }>;
    }>('/api/local-tasks');
    expect(sampleTasks.body.tasks[0]).toMatchObject({ state: 'completed', errorCode: null });
    const listedAfterSample = await api<{ transcripts: unknown[] }>(`${base}/transcripts`);
    expect(listedAfterSample.body.transcripts).toHaveLength(1);

    const badRegion = await api<{ error: string }>(`${base}/transcripts/ocr-sample`, {
      assetId,
      atMs: 2500,
      region: { x: 80, y: 0, w: 40, h: 20 },
    });
    expect(badRegion.status).toBe(400);
    expect(badRegion.body.error).toBe('OCR_REGION_INVALID');
    const badTime = await api<{ error: string }>(`${base}/transcripts/ocr-sample`, {
      assetId,
      atMs: 5001,
      region: sampleRegion,
    });
    expect(badTime.status).toBe(400);
    expect(badTime.body.error).toBe('OCR_SAMPLE_TIME_INVALID');
    const noSampleTask = await api<{ tasks: unknown[] }>('/api/local-tasks');
    expect(noSampleTask.body.tasks).toHaveLength(2);
    const listedAfterBadSample = await api<{ transcripts: unknown[] }>(`${base}/transcripts`);
    expect(listedAfterBadSample.body.transcripts).toHaveLength(1);

    // A storage failure during confirmation must fail the task instead of completing it.
    const projectStates = path.join(root, 'state', 'projects');
    const runtimeDir = path.join(projectStates, fs.readdirSync(projectStates)[0]!);
    const transcriptCache = path.join(runtimeDir, 'derived', 'transcripts');
    fs.rmSync(transcriptCache, { recursive: true, force: true });
    fs.writeFileSync(transcriptCache, 'blocked');
    const storageFailure = await api<{ error: string }>(`${base}/transcripts`, {
      assetId,
      source: { kind: 'ocr', language: 'zh' },
    });
    expect(storageFailure.status).toBe(503);
    expect(storageFailure.body.error).toBe('TRANSCRIPT_STORAGE_UNAVAILABLE');
    const tasksAfter = await api<{
      tasks: Array<{ state: string; errorCode: string | null }>;
    }>('/api/local-tasks');
    expect(tasksAfter.body.tasks[0]).toMatchObject({
      state: 'failed',
      errorCode: 'LOCAL_TASK_STORAGE_UNAVAILABLE',
    });
    const listedAfter = await api<{ transcripts: unknown[] }>(`${base}/transcripts`);
    expect(listedAfter.body.transcripts).toHaveLength(1);
  });

  afterAll(async () => {
    if (handle) {
      await handle.close();
      handle.currentRuntime()?.projectManager.close();
    }
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it('reports missing worker dependencies before OCR is enabled', async () => {
    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-ocr-readiness-'));
    try {
      const { pkg, contents } = ocrFixture();
      const models = await installOcrModels(root2, pkg, contents);
      const tasks = new LocalTaskSupervisor({
        taskDir: path.join(root2, 'tasks'),
        workerBin: path.join(root2, 'missing-worker.exe'),
        ffmpegBin: process.execPath,
        ffprobeBin: process.execPath,
      });
      const handle2 = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
        library: new ProjectLibrary({ stateDir: path.join(root2, 'state'), roots: [root2] }),
        createSessionManager: (() => {
          throw new Error('No sessions are opened by the readiness test.');
        }) as unknown as () => SessionManager,
        localModels: models,
        localTasks: tasks,
      });
      try {
        const response = await fetch(`${handle2.url}/api/local-ai/ocr-readiness`, {
          headers: { authorization: `Bearer ${TOKEN}` },
        });
        expect(response.status).toBe(200);
        expect((await response.json()) as unknown).toEqual({
          modelInstalled: true,
          workerAvailable: false,
          workerProblem: 'worker-missing',
        });
      } finally {
        await handle2.close();
      }
    } finally {
      fs.rmSync(root2, { recursive: true, force: true });
    }
  });
});
