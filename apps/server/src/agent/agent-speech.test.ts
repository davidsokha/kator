import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LOCAL_MODEL_INVENTORY,
  type ProjectMetadata,
  KOKORO_DEFAULT_VOICE_ID,
} from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectManager } from '../index.js';
import { LocalModelManager } from '../local-models.js';
import type { KokoroTtsWorkerRequest, LocalTaskSupervisor } from '../local-tasks.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { TtsGenerationError, validateWavBuffer } from '../tts-generation.js';
import type { AgentMediaToolsHost } from './agent-media-tools.js';
import {
  AGENT_VOICES,
  AgentSpeechMaker,
  localSpeech,
  levelSpeech,
  localVoice,
  surroundWithQuiet,
  trimQuiet,
  type HearLine,
  type SpeakLine,
} from './agent-speech.js';
import { ScopedProjectToolRouter } from './tool-router.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
});
const f = (frames: number) => createRationalTime(String(frames), 30, 1);
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-speech-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const HELLO = 'សួស្តី';
const BYE = 'លាហើយ';
const voiceId = AGENT_VOICES[0]!.id;

function project(speech: AgentSpeechMaker) {
  const root = temp();
  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'proj-speech',
    name: 'Speech',
    defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
    activeRevision: 'rev-0001',
    locks: [],
    assets: [],
  };
  const pm = ProjectManager.initialize({
    projectDir: path.join(root, 'Speech.kator'),
    runtimeDir: path.join(root, 'runtime'),
    metadata,
    initialFilmHtml:
      '<!doctype html><html><head><meta name="viewport" content="width=320, height=180"></head><body>\n<section id="v1"></section>\n</body></html>',
  });
  cleanups.push(
    () => pm.close(),
    () => speech.close(),
  );
  const router = new ScopedProjectToolRouter(pm, undefined, {
    speech,
  } as unknown as AgentMediaToolsHost);
  const run = async (toolName: string, args: Record<string, unknown>, signal?: AbortSignal) =>
    (await router.execute({ sessionId: 's', toolName, args, permissionApproved: true, signal }))
      .result as Record<string, unknown>;
  return { pm, router, run };
}

/** A tone in place of a voice: a quarter of a second for each character. */
function standIn(waitMs?: number, delayMs = 0, hear?: HearLine) {
  const spoken: string[] = [];
  const speak: SpeakLine = async ({ text, outputDir, signal }) => {
    spoken.push(text);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    signal.throwIfAborted();
    if (text.includes('ខូច')) throw new TtsGenerationError('TTS_INVALID_OUTPUT');
    const file = path.join(outputDir, 'take.wav');
    const tone = `sine=f=${String(200 + 10 * text.length)}:r=24000:d=${String(text.length / 4)}`;
    execFileSync(resolveRuntimeTool('ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', tone, file]);
    return file;
  };
  const dir = temp();
  return { spoken, dir, maker: new AgentSpeechMaker(dir, speak, undefined, waitMs, hear) };
}

interface Line {
  readonly mediaId: string;
  readonly seconds: number;
  readonly sourceOutTicks: string;
  readonly tempo?: number;
  readonly problem?: string;
}
const linesOf = (result: Record<string, unknown>) => result['lines'] as Line[];

describe('make_speech', () => {
  it('speaks lines that join the project with an edit, named by their words', async () => {
    const { maker, dir } = standIn();
    const { pm, run } = project(maker);
    const made = await run('make_speech', {
      lines: [
        { text: HELLO, voiceId },
        { text: BYE, voiceId },
      ],
    });
    expect(made).toMatchObject({ status: 'completed' });
    const [hello, bye] = linesOf(made);
    expect(hello).toMatchObject({ seconds: HELLO.length / 4 });
    expect(hello).not.toHaveProperty('problem');
    expect(hello!.sourceOutTicks).toBe(String(Math.floor((HELLO.length / 4) * 30)));
    // Nothing of the work is left behind, and nothing is in the project yet.
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(pm.readState().metadata.assets).toEqual([]);

    const insert = (clipId: string, line: Line, at: number, cut = 0) => ({
      ...{ kind: 'insertClip', clipId, mediaId: line.mediaId, trackId: 'a1', at: f(at) },
      ...{ sourceIn: f(0), sourceOut: f(Number(line.sourceOutTicks) - cut) },
    });
    const track = { kind: 'addTrack', trackId: 'a1', trackKind: 'audio' };
    const propose = (...commands: object[]) =>
      run('propose_revision', { summary: 'Say it', commands: [track, ...commands] });
    const warnings = (result: Record<string, unknown>) =>
      (result['diff'] as { diagnostics: { code: string }[] }).diagnostics.map(({ code }) => code);

    expect(warnings(await propose(insert('a', hello!, 0, 15)))).toEqual(['SPEECH_CUT_OFF']);
    const proposal = await propose(insert('a', hello!, 0), insert('b', bye!, 60));
    expect(proposal['status'], JSON.stringify(proposal['diff'])).toBe('reviewable');
    expect(warnings(proposal)).toEqual([]);
    await pm.approveProposal(String(proposal['proposalId']), 'rev-0001');
    expect(pm.readState().metadata.assets.map(({ displayName }) => displayName)).toEqual([
      HELLO,
      BYE,
    ]);
  }, 30_000);

  it('is checked with quiet around it, and stays as it was itself', async () => {
    const dir = temp();
    const [file, copy] = [path.join(dir, 'line.wav'), path.join(dir, 'quiet.wav')];
    const ffmpeg = resolveRuntimeTool('ffmpeg');
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=r=48000:d=1', file]);
    const before = fs.readFileSync(file);
    await surroundWithQuiet(file, copy);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    const raw = execFileSync(ffmpeg, ['-v', 'error', '-i', copy, '-f', 's16le', '-']);
    const samples = new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2);
    const loudest = (from: number, to: number) =>
      samples
        .subarray(from * 48_000, to * 48_000)
        .reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
    expect(samples.length / 48_000).toBeCloseTo(1.8, 2);
    expect(loudest(0, 0.39)).toBe(0);
    expect(loudest(0.4, 1.4)).toBeGreaterThan(1000);
    expect(loudest(1.41, 1.8)).toBe(0);
  });

  it('reads a line again for another take, and says what was heard in it', async () => {
    const { maker, spoken } = standIn(undefined, 0, async ({ displayName }) =>
      displayName === HELLO ? BYE : undefined,
    );
    const { run } = project(maker);
    const say = async (line: object) =>
      linesOf(await run('make_speech', { lines: [{ text: HELLO, voiceId, ...line }] }))[0]!;
    expect(await say({})).toMatchObject({ heard: BYE });
    await say({});
    expect(spoken).toHaveLength(1);
    await say({ take: 2 });
    expect(spoken).toHaveLength(2);
    expect(await say({ text: BYE })).not.toHaveProperty('heard');
    await expect(say({ take: 0 })).rejects.toThrow(/take/);
  }, 30_000);

  it('speaks all lines before it checks them, and checks each once', async () => {
    const order: string[] = [];
    const { maker, spoken } = standIn(undefined, 0, async ({ displayName }) => {
      order.push(`${String(spoken.length)} spoken, checks ${displayName ?? ''}`);
      return displayName;
    });
    const { run } = project(maker);
    const lines = [
      { text: HELLO, voiceId },
      { text: BYE, voiceId },
    ];
    const made = await run('make_speech', { lines });
    expect(linesOf(made)).toMatchObject([{ heard: HELLO }, { heard: BYE }]);
    expect(order).toEqual([`2 spoken, checks ${HELLO}`, `2 spoken, checks ${BYE}`]);
    const again = await run('make_speech', { lines: [...lines].reverse() });
    expect(linesOf(again)).toMatchObject([{ heard: BYE }, { heard: HELLO }]);
    expect(order).toHaveLength(2);
  }, 30_000);

  it('makes only the lines that changed, and tries one that failed again', async () => {
    const { maker, spoken } = standIn();
    const { run } = project(maker);
    const failing = `${HELLO} ខូច`;
    const lines = [HELLO, failing].map((text) => ({ text, voiceId }));
    const first = linesOf(await run('make_speech', { lines }));
    expect(first[1]).toEqual({ problem: expect.stringContaining('Word it differently') as string });
    const second = linesOf(await run('make_speech', { lines: [...lines, { text: BYE, voiceId }] }));
    expect(second[0]).toEqual(first[0]);
    expect(spoken).toEqual([HELLO, failing, failing, BYE]);
  }, 30_000);

  it('speaks a line faster to fit its time, but only as fast as sounds natural', async () => {
    const { maker } = standIn();
    const { run } = project(maker);
    const natural = HELLO.length / 4;
    const say = async (maxSeconds: number) =>
      linesOf(await run('make_speech', { lines: [{ text: HELLO, voiceId, maxSeconds }] }))[0]!;
    expect(await say(natural)).toMatchObject({ seconds: natural });
    const fits = await say(natural / 1.2);
    expect(fits.tempo).toBe(1.2);
    expect(Math.abs(fits.seconds - natural / 1.2)).toBeLessThan(0.05);
    expect(fits.problem).toBeUndefined();
    const over = await say(natural / 2);
    expect(over.tempo).toBe(1.3);
    expect(over.problem).toMatch(/Too long/);
  }, 30_000);

  it('can be waited for in several calls, and stops with the turn', async () => {
    const { maker, spoken } = standIn(20, 150);
    const { run } = project(maker);
    let reply = await run('make_speech', { lines: [{ text: HELLO, voiceId }] });
    expect(reply).toMatchObject({ status: 'running', jobId: expect.any(String) as string });
    const { jobId } = reply;
    for (let left = 400; reply['status'] === 'running' && left > 0; left -= 1) {
      reply = await run('make_speech', { jobId });
    }
    expect(reply).toMatchObject({ status: 'completed' });
    await expect(run('make_speech', { jobId: 'unknown' })).rejects.toMatchObject({
      code: 'MISSING_ASSET',
    });

    const turn = new AbortController();
    const waiting = new AgentSpeechMaker(temp(), async ({ signal }) => {
      spoken.push('stopping');
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }),
      );
    });
    const stopped = project(waiting).run(
      'make_speech',
      { lines: [{ text: BYE, voiceId }] },
      turn.signal,
    );
    await expect.poll(() => spoken.at(-1)).toBe('stopping');
    turn.abort();
    await expect(stopped).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  }, 30_000);

  it.each([
    [[]],
    [[{ text: ' ', voiceId }]],
    [[{ text: 'Hello there', voiceId }]],
    [[{ text: HELLO }]],
    // A voice of a person: one the user saved, and one of the private pack.
    [[{ text: HELLO, voiceId: 'uv-0123456789ab' }]],
    [[{ text: HELLO, voiceId: 'km-drama-female-lead' }]],
    [[{ text: HELLO, voiceId, maxSeconds: 0 }]],
    [[{ text: HELLO.repeat(100), voiceId }]],
    [Array.from({ length: 41 }, () => ({ text: HELLO, voiceId }))],
  ])('refuses request %#', async (lines) => {
    const { maker, spoken } = standIn();
    const { run } = project(maker);
    await expect(run('make_speech', { lines })).rejects.toMatchObject({
      code: 'UNSUPPORTED_MUTATION',
    });
    expect(spoken).toEqual([]);
  });

  it('needs the session permission, and says what is missing on this computer', async () => {
    const models = new LocalModelManager({ modelsDir: temp() });
    const args = { lines: [{ text: HELLO, voiceId }] };
    const withEngine = (available: boolean) =>
      project(
        localSpeech({
          ...{ stateDir: temp(), models },
          tasks: {
            ttsWorkerAvailability: () => ({ available, problem: null }),
          } as unknown as LocalTaskSupervisor,
        }),
      );
    const { router, run } = withEngine(true);
    await expect(
      router.execute({ sessionId: 's', toolName: 'make_speech', args }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(run('make_speech', args)).rejects.toThrow(/Settings → Local AI/);
    await expect(withEngine(false).run('make_speech', args)).rejects.toThrow(/no voice engine/);
  });

  it('speaks English with its own voice, and each language only with a voice for it', async () => {
    const heard: string[] = [];
    const { maker, spoken } = standIn(undefined, 0, async (_recording, voice) => {
      heard.push(voice);
      return undefined;
    });
    const { run } = project(maker);
    const say = (...lines: object[]) => run('make_speech', { lines });
    const english = { text: 'Hello', voiceId: KOKORO_DEFAULT_VOICE_ID };
    const made = await say(english, { text: HELLO, voiceId });
    expect(linesOf(made).map(({ mediaId }) => Boolean(mediaId))).toEqual([true, true]);
    expect(spoken).toEqual(['Hello', HELLO]);
    expect(heard).toEqual([KOKORO_DEFAULT_VOICE_ID, voiceId]);
    await expect(say({ ...english, voiceId })).rejects.toThrow(/not Khmer.*en-kokoro-heart/);
    await expect(say({ ...english, text: HELLO })).rejects.toThrow(/not English/);
    // A dub is Khmer.
    expect(AGENT_VOICES.map(({ id }) => id)).not.toContain(KOKORO_DEFAULT_VOICE_ID);
  }, 30_000);

  it('needs only the engine and model of the language that is spoken', async () => {
    const say = (engines: { khmer: boolean; english: boolean }, voice: string, text: string) =>
      project(
        localSpeech({
          ...{ stateDir: temp(), models: new LocalModelManager({ modelsDir: temp() }) },
          tasks: {
            ttsWorkerAvailability: () => ({ available: engines.khmer, problem: null }),
            kokoroWorkerAvailability: () => ({ available: engines.english, problem: null }),
          } as unknown as LocalTaskSupervisor,
        }),
      ).run('make_speech', { lines: [{ text, voiceId: voice }] });
    const english = [KOKORO_DEFAULT_VOICE_ID, 'Hello'] as const;
    await expect(say({ khmer: false, english: true }, ...english)).rejects.toThrow(/Kokoro-82M/);
    await expect(say({ khmer: true, english: false }, ...english)).rejects.toThrow(
      /no voice engine/,
    );
    await expect(say({ khmer: true, english: false }, voiceId, HELLO)).rejects.toThrow(/VoxCPM2/);
  });

  it('takes the quiet around English words away, but not the pauses between them', async () => {
    const dir = temp();
    const ffmpeg = resolveRuntimeTool('ffmpeg');
    const [file, trimmed] = [path.join(dir, 'a.wav'), path.join(dir, 'b.wav')];
    // Quiet, a word, a pause, a word, quiet.
    const sound = 'between(t,0.4,0.9)+between(t,1.5,2)';
    execFileSync(ffmpeg, [
      ...['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=300:r=24000:d=2.6'],
      ...['-af', `volume='${sound}':eval=frame`, file],
    ]);
    await trimQuiet(file, trimmed);
    const { durationMs } = validateWavBuffer(fs.readFileSync(trimmed));
    expect(durationMs).toBeGreaterThan(1600);
    expect(durationMs).toBeLessThan(1850);
  });

  it('makes quiet and loud speech equally loud, without clipping or moving it', async () => {
    const directory = temp();
    const made = async (volume: string, seconds: number) => {
      const [file, copy] = [path.join(directory, 'in.wav'), path.join(directory, 'out.wav')];
      // Loud and soft in turn, as syllables are.
      execFileSync('ffmpeg', [
        ...['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=300:r=24000:d=${String(seconds)}`],
        ...['-af', `volume='${volume}*(0.2+0.8*lt(mod(t,0.2),0.03))':eval=frame`, file],
      ]);
      await levelSpeech(file, copy);
      const [before, after] = [file, copy].map((name) => validateWavBuffer(fs.readFileSync(name)));
      expect(after!.durationMs).toBe(before!.durationMs);
      const { stderr } = spawnSync(
        'ffmpeg',
        [
          ...['-hide_banner', '-nostats', '-stream_loop', '3', '-i', copy],
          ...['-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'],
        ],
        { encoding: 'utf8' },
      );
      expect(
        Number(/Peak:\s*(\S+) dBFS/.exec(stderr)?.[1]?.replace('inf', 'Infinity') ?? 0),
      ).toBeLessThan(-0.5);
      return Number(/\bI:\s*(\S+) LUFS/.exec(stderr)?.[1]);
    };
    for (const [volume, seconds] of [
      ['1', 2],
      ['6', 2],
      // One short word.
      ['1', 0.3],
    ] as const) {
      const loudness = await made(volume, seconds);
      expect(loudness, `${volume} ${String(seconds)}`).toBeGreaterThan(-18.5);
      expect(loudness, `${volume} ${String(seconds)}`).toBeLessThan(-15);
    }
    // Silence stays silence.
    expect(await made('0', 1)).toBeLessThan(-60);
  });

  it('speaks with the English voice that is asked for, once it is installed', async () => {
    const directory = temp();
    const status = (id: string, state: string) => ({
      ...{ state, owned: true, directory },
      package: LOCAL_MODEL_INVENTORY.find((model) => model.id === id),
    });
    let voices = 'not-installed';
    const models = {
      list: async () => ({
        models: [status('kokoro-82m', 'installed'), status('kokoro-voices-en', voices)],
      }),
    } as unknown as LocalModelManager;
    const used: string[] = [];
    const tasks = {
      kokoroWorkerAvailability: () => ({ available: true, problem: null }),
      submitKokoroTts: (request: KokoroTtsWorkerRequest) => {
        used.push(path.relative(directory, request.voicePath));
        return {
          task: { taskId: 't' },
          settled: Promise.resolve({ ok: false, errorCode: 'LOCAL_TASK_WORKER_FAILED' }),
        };
      },
    } as unknown as LocalTaskSupervisor;
    const voice = localVoice({ stateDir: temp(), models, tasks });
    await expect(voice.ready(['en-kokoro-emma'])).rejects.toThrow(/Kokoro English voices/);
    await voice.ready([KOKORO_DEFAULT_VOICE_ID]);
    voices = 'installed';
    await voice.ready(['en-kokoro-emma']);
    for (const voiceId of ['en-kokoro-emma', KOKORO_DEFAULT_VOICE_ID]) {
      const signal = new AbortController().signal;
      await expect(
        voice.speak({ ...{ text: 'Hello', voiceId, signal }, outputDir: temp() }),
      ).rejects.toThrow();
    }
    expect(used).toEqual(['kokoro-voice-bf_emma.gguf', 'kokoro-voice-af_heart.gguf']);
  });

  it('asks the English engine for another pace with each take', async () => {
    const models = {
      list: async () => ({
        models: [
          {
            ...{ state: 'installed', owned: true, directory: temp() },
            package: LOCAL_MODEL_INVENTORY.find(({ id }) => id === 'kokoro-82m'),
          },
        ],
      }),
    } as unknown as LocalModelManager;
    const speeds: (number | undefined)[] = [];
    const tasks = {
      kokoroWorkerAvailability: () => ({ available: true, problem: null }),
      asrWorkerAvailability: () => ({ available: false, problem: null }),
      submitKokoroTts: (request: KokoroTtsWorkerRequest) => {
        speeds.push(request.speed);
        const wavPath = path.join(temp(), 'out.wav');
        const tone = `sine=f=${String(200 + 50 * speeds.length)}:r=24000:d=1`;
        execFileSync(resolveRuntimeTool('ffmpeg'), [
          ...['-v', 'error', '-f', 'lavfi', '-i', tone, wavPath],
        ]);
        return {
          task: { taskId: 't' },
          settled: Promise.resolve(request.confirmOutput?.(wavPath)).then(() => ({
            ...{ ok: true, output: { wavPath } },
          })),
        };
      },
    } as unknown as LocalTaskSupervisor;
    const { run } = project(localSpeech({ stateDir: temp(), models, tasks }));
    const lines = [undefined, 2, 3].map((take) => ({
      ...{ text: 'Hello there', voiceId: KOKORO_DEFAULT_VOICE_ID },
      ...(take ? { take } : {}),
    }));
    const made = linesOf(await run('make_speech', { lines }));
    expect(new Set(speeds)).toHaveLength(3);
    expect(speeds[0]).toBe(1);
    expect(made.every(({ mediaId }) => mediaId)).toBe(true);
    // Speech recognition is not installed.
    expect(made[0]).not.toHaveProperty('heard');
  }, 30_000);

  it('refuses a recording that was not made here, and one that changed', async () => {
    const { pm, run } = project(standIn().maker);
    const hash = 'a'.repeat(64);
    const insert = {
      summary: 'x',
      commands: [
        { kind: 'addTrack', trackId: 'a1', trackKind: 'audio' },
        {
          ...{ kind: 'insertClip', clipId: 'c', mediaId: `generated-${hash}`, trackId: 'a1' },
          ...{ at: f(0), sourceIn: f(0), sourceOut: f(5) },
        },
      ],
    };
    await expect(run('propose_revision', insert)).rejects.toMatchObject({ code: 'MISSING_ASSET' });
    const dir = path.join(pm.madeMediaDir, 'generated-audio');
    fs.mkdirSync(dir, { recursive: true });
    const tone = ['-f', 'lavfi', '-i', 'sine=d=1', path.join(dir, `${hash}.wav`)];
    execFileSync(resolveRuntimeTool('ffmpeg'), ['-v', 'error', ...tone]);
    await expect(run('propose_revision', insert)).rejects.toMatchObject({ code: 'MISSING_ASSET' });
  }, 20_000);
});
