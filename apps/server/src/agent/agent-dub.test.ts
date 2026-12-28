import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DubbingSession, EditCommand } from '@kator/contracts';
import {
  clipDuckOthers,
  clipTimelineDuration,
  clipVolume,
  rationalTimeToSeconds,
  type ParsedClip,
} from '@kator/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioSeparationError } from '../audio-separation.js';
import { agentDubSignature, resolveDubPlacement } from '../dub-placement.js';
import { dubSaved, dubbingScope } from '../dubbing-checkpoint.js';
import { DubbingRouteController, type DubbingRouteDeps } from '../dubbing-routes.js';
import {
  SessionManager,
  createDefaultServerConfig,
  stageDubbingSessionProposal,
  startLocalServer,
} from '../index.js';
import { LocalModelManager } from '../local-models.js';
import { createProjectFromMedia } from '../project-launch.js';
import { ProjectLibrary } from '../project-library.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { TtsGenerationError } from '../tts-generation.js';
import { AgentDubber } from './agent-dub.js';
import type { AgentMediaToolsHost } from './agent-media-tools.js';
import { AGENT_VOICES, type HearLine } from './agent-speech.js';
import { MockProviderAdapter } from './mock-adapter.js';
import { ScopedProjectToolRouter } from './tool-router.js';

const ffmpeg = resolveRuntimeTool('ffmpeg');
const HELLO = 'សួស្តី';
const BYE = 'លាហើយ';
const THANKS = 'អរគុណ';
const [she, he] = [AGENT_VOICES[0]!.id, AGENT_VOICES[4]!.id];

interface Reply {
  readonly status: string;
  readonly jobId?: string;
  readonly lines: { readonly line?: number; readonly problem?: string; readonly heard?: string }[];
  readonly commands?: EditCommand[];
  readonly note?: string;
}

describe('dub_clip', () => {
  let media: string;
  beforeAll(() => {
    media = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-dub-media-'));
    execFileSync(ffmpeg, [
      ...['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=320x180:r=30:d=8'],
      ...['-f', 'lavfi', '-i', 'sine=f=440:d=8', '-shortest', '-c:v', 'libx264'],
      ...['-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(media, 'talk.mp4')],
    ]);
  });
  afterAll(() => fs.rmSync(media, { recursive: true, force: true }));

  let dir: string;
  let project: ReturnType<typeof createProjectFromMedia>;
  let controller: DubbingRouteController;
  let dubber: AgentDubber;
  let spoken: { text: string; voiceId: string; take: number | undefined }[];
  let hear: HearLine;
  /** How long the stand-in voice takes for a text, in seconds. */
  let seconds: (text: string) => number;
  let delayMs: number;
  let recordings = 0;
  /** Parts of the source that the stand-in separator worked on, and what it answers. */
  let separated: object[];
  let modelInstalled: boolean;
  let separationFails: boolean;
  let waitMs: number | undefined;

  const newDubber = () =>
    new AgentDubber({
      stateDir: path.join(dir, 'state'),
      dubs: controller,
      // As for the panel, which finds no models here.
      premium: async () => false,
      waitMs,
      music: {
        ready: async () => ({ modelInstalled, workerAvailable: true, workerProblem: null }),
        separate: async ({ assetId, outputRootDir, range }) => {
          if (separationFails) throw new AudioSeparationError('SEPARATION_FAILED');
          separated.push(range!);
          const separationId = `sep-${String(separated.length).padStart(16, '0')}`;
          const folder = path.join(outputRootDir, separationId);
          fs.mkdirSync(folder, { recursive: true });
          const [dialoguePath, meBedPath] = ['dialogue', 'me_bed'].map((name) => {
            const file = path.join(folder, `${name}.wav`);
            const tone = `sine=f=300:r=44100:d=${String(range!.durationMs / 1000)}`;
            execFileSync(ffmpeg, [...['-v', 'error', '-f', 'lavfi', '-i', tone, '-ac', '2', file]]);
            return file;
          }) as [string, string];
          return {
            ...{ separationId, dialoguePath, meBedPath },
            result: {
              ...{ separationId, assetId, durationMs: range!.durationMs, sampleRate: 44_100 },
              ...{ channels: 2, activeDevice: 'cpu', fallbackTriggered: false },
              ...{ dialogueSha256: 'a', meBedSha256: 'b' },
            },
          };
        },
      },
      voice: {
        ready: async () => undefined,
        hear: (recording, voiceId) => hear(recording, voiceId),
        speak: async ({ text, voiceId, take, outputDir, signal }) => {
          spoken.push({ text, voiceId, take });
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          signal.throwIfAborted();
          if (text.includes('ខូច')) throw new TtsGenerationError('TTS_INVALID_OUTPUT');
          if (text.includes('គ្មាន')) throw new TtsGenerationError('TTS_WORKER_UNAVAILABLE');
          const file = path.join(outputDir, `tts-${String((recordings += 1))}.wav`);
          const tone = `sine=f=1500:r=24000:d=${String(seconds(text))}`;
          execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', tone, file]);
          return file;
        },
      },
    });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-dub-'));
    project = createProjectFromMedia({
      projectDir: path.join(dir, 'p.kator'),
      mediaDir: media,
      stateDir: path.join(dir, 'state'),
    });
    controller = new DubbingRouteController();
    spoken = [];
    hear = async () => undefined;
    seconds = () => 0.8;
    delayMs = 0;
    separated = [];
    modelInstalled = true;
    separationFails = false;
    waitMs = undefined;
    dubber = newDubber();
  }, 30_000);
  afterEach(() => {
    dubber.close();
    project.manager.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const state = () => project.manager.readState();
  const clip = () => state().document.tracks[0]!.clips[0]!;
  const call = async (args: Record<string, unknown>, permissionApproved = true) =>
    (
      await new ScopedProjectToolRouter(project.manager, undefined, {
        dubber,
      } as unknown as AgentMediaToolsHost).execute({
        ...{ sessionId: 's', toolName: 'dub_clip', args, permissionApproved },
      })
    ).result as Reply;
  const line = (startMs: number, endMs: number, text: string, voiceId = she, take?: number) => ({
    ...{ startMs, endMs, text, voiceId },
    ...(take ? { take } : {}),
  });
  const dub = (lines: unknown, times = 'source') => call({ clipId: clip().id, times, lines });
  let request = 0;
  const accept = async (commands: readonly EditCommand[]) => {
    const { metadata } = state();
    request += 1;
    const proposal = await project.manager.stageProposal({
      ...{ sessionId: null, summary: 'Dub' },
      request: {
        requestId: `dub-test-${String(request)}`,
        projectId: metadata.projectId,
        ...{ actor: 'agent', baseRevision: metadata.activeRevision, commands },
      },
    });
    expect(proposal.status, JSON.stringify(proposal.diff.diagnostics)).toBe('reviewable');
    await project.manager.approveProposal(proposal.proposalId, metadata.activeRevision);
    return proposal;
  };
  const dubClips = () =>
    state().document.tracks.find(({ id }) => id === 'audio-dub-km')?.clips as ParsedClip[];
  const scope = () => {
    const { metadata } = state();
    const asset = metadata.assets.find(({ aliasPath }) => aliasPath === clip().sourcePath)!;
    const place = resolveDubPlacement(
      ...([state(), asset.assetId, clip().id, metadata.activeRevision] as const),
    )!;
    return {
      ...{ asset, place },
      scope: dubbingScope(
        metadata.projectId,
        asset.assetId,
        `${asset.sha256}:${agentDubSignature(clip().id, place.inMs, place.durationMs)}`,
      ),
    };
  };
  const saved = () =>
    controller.findDub(path.join(dir, 'state'), scope().scope, scope().asset.assetId)!;
  /** Loudness of the placed recording from one time to another, in dB. */
  const level = (from: number, to: number) => {
    const file = saved().mixAudioPath!;
    const pcm = execFileSync(ffmpeg, [
      ...['-v', 'error', '-i', file, '-af', `atrim=${String(from)}:${String(to)}`],
      ...['-ac', '1', '-f', 'f32le', '-'],
    ]);
    const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
    return 10 * Math.log10(samples.reduce((sum, x) => sum + x * x, 0) / samples.length + 1e-12);
  };

  /** What the Dub panel does, with the same stand-in voice. */
  const panel = async (method: string, route: string, body: unknown) => {
    const { asset, place } = scope();
    const target = {
      ...{ clipId: clip().id, revision: state().metadata.activeRevision, source: 'agent' },
    };
    let reply: { status: number; body: { session?: DubbingSession; error?: string } } | undefined;
    const deps: DubbingRouteDeps = {
      models: new LocalModelManager({ modelsDir: path.join(dir, 'no-models') }),
      ...{ tasks: undefined, stateDir: path.join(dir, 'state') },
      checkpointIdentity: () => ({
        ...{ projectId: state().metadata.projectId, fingerprint: asset.sha256 },
      }),
      placement: () => ({
        ...{ target, lines: [] },
        placement: {
          ...{ atMs: place.atMs, inMs: place.inMs, durationMs: place.durationMs },
          options: [{ value: 'agent', label: 'Agent’s dub' }],
          signature: agentDubSignature(clip().id, place.inMs, place.durationMs),
        },
      }),
      resolveAssetPath: async () => asset.locator,
      resolveVoiceReference: async () => ({
        ...{ audioPath: 'unused', referenceText: HELLO, authorized: true },
      }),
      synthesizeSpeech: async ({ text, outputDir }) => {
        spoken.push({ text, voiceId: 'panel', take: undefined });
        fs.mkdirSync(outputDir, { recursive: true });
        const generationId = `tts-panel${String((recordings += 1))}`;
        const filePath = path.join(outputDir, `${generationId}.wav`);
        execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=900:d=0.8', filePath]);
        return { generationId, filePath, durationMs: 800 };
      },
      readJsonBody: async () => body,
      writeJson: (_res, status, payload) => {
        reply = { status, body: payload as { session?: DubbingSession } };
      },
    };
    await controller.handleRequest(
      { method } as IncomingMessage,
      {} as ServerResponse,
      new URL(`http://localhost/api/dubbing/sessions${route}`),
      deps,
    );
    return reply!;
  };
  const openPanel = async () =>
    (
      await panel('POST', '', {
        ...{ assetId: scope().asset.assetId, resume: true },
        target: { clipId: clip().id, revision: state().metadata.activeRevision, source: 'agent' },
      })
    ).body.session!;

  it('speaks each line at its time and places the dub over the clip', async () => {
    const made = await dub([line(1000, 2500, HELLO), line(4000, 5500, BYE, he)]);
    expect(made).toMatchObject({ status: 'completed', lines: [] });
    expect(spoken).toEqual([
      { text: HELLO, voiceId: she, take: 1 },
      { text: BYE, voiceId: he, take: 1 },
    ]);
    expect(made.commands!.map(({ kind }) => kind)).toEqual([
      'addTrack',
      'insertClip',
      'setClipAudio',
    ]);
    // Nothing is in the project before the edit is.
    expect(dubClips()).toBeUndefined();
    const proposal = await accept(made.commands!);
    expect(proposal.diff.diagnostics?.filter(({ severity }) => severity === 'warning')).toEqual([]);
    const [placed] = dubClips();
    expect(placed!.at).toEqual(clip().at);
    expect(rationalTimeToSeconds(clipTimelineDuration(placed!))).toBeCloseTo(8, 1);
    expect(clipDuckOthers(placed!)).toBe(20);
    expect(level(1.1, 1.7)).toBeGreaterThan(-30);
    expect(level(4.1, 4.7)).toBeGreaterThan(-30);
    expect(level(2.2, 3.9)).toBeLessThan(-80);
    expect(level(5, 7.9)).toBeLessThan(-80);
  }, 30_000);

  it('opens in the panel after the edit, where changing one line speaks only that one', async () => {
    const made = await dub([line(1000, 2500, HELLO), line(4000, 5500, BYE, he)]);
    await accept(made.commands!);
    // Kator was closed in between.
    controller = new DubbingRouteController();
    const session = await openPanel();
    expect(session).toMatchObject({ stage: 'review', mixAvailable: true });
    expect(session.target?.revision).toBe(state().metadata.activeRevision);
    expect(session.cues.map(({ spokenText }) => spokenText)).toEqual([HELLO, BYE]);

    const cueId = session.cues[1]!.id;
    const route = `/${session.sessionId}`;
    await panel('PATCH', `${route}/cues/${cueId}`, { spokenText: THANKS });
    spoken = [];
    const again = await panel('POST', `${route}/generate`, { externalTextConsent: false });
    expect(again).toMatchObject({ status: 200, body: { session: { mixAvailable: true } } });
    expect(spoken.map(({ text }) => text)).toEqual([THANKS]);

    // The new dub takes the place of the old one, with the volume the user gave that.
    const [old] = dubClips();
    await accept([{ kind: 'setClipAudio', clipId: old!.id, volume: 90, duckOthers: 45 }]);
    const reopened = await openPanel();
    const staged = await stageDubbingSessionProposal(project.manager, {
      session: reopened,
      mixAudioPath: saved().mixAudioPath,
    });
    expect(staged.status, JSON.stringify(staged.diagnostics)).toBe('reviewable');
    await project.manager.approveProposal(staged.proposalId, state().metadata.activeRevision);
    expect(dubClips()).toHaveLength(1);
    expect(dubClips()[0]!.sourcePath).not.toBe(old!.sourcePath);
    expect(clipDuckOthers(dubClips()[0]!)).toBe(45);

    // The agent sees what the user wrote.
    dubber = newDubber();
    expect(await call({ clipId: clip().id, times: 'source' })).toMatchObject({
      lines: [
        { startMs: 1000, endMs: 2500, text: HELLO, voiceId: she },
        { startMs: 4000, endMs: 5500, text: THANKS, voiceId: he },
      ],
    });
  }, 60_000);

  it('is the first source the server offers for its clip, also in a later revision', async () => {
    vi.stubEnv('KATOR_STATE_DIR', path.join(dir, 'state'));
    const { manager } = project;
    const createSessionManager = () =>
      new SessionManager(manager, { adapters: [new MockProviderAdapter()] });
    const token = 'dub-test-token-1234567890';
    const server = await startLocalServer(
      createDefaultServerConfig(0, token),
      { projectManager: manager, sessionManager: createSessionManager() },
      {
        library: new ProjectLibrary({
          ...{ stateDir: path.join(dir, 'state'), projectsDir: dir, roots: [dir] },
        }),
        createSessionManager,
      },
    );
    try {
      const open = async (source: string) => {
        const response = await fetch(`${server.url}/api/dubbing/sessions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            ...{ assetId: scope().asset.assetId, resume: true },
            target: { clipId: clip().id, revision: state().metadata.activeRevision, source },
          }),
        });
        return (await response.json()) as { session?: DubbingSession; error?: string };
      };
      expect((await open('auto')).session?.target?.source).toBe('speech');
      expect(await open('agent')).toEqual({ error: 'DUBBING_SOURCE_CHANGED' });
      const made = await dub([line(1000, 2500, HELLO)]);
      await accept(made.commands!);
      const { session } = await open('auto');
      expect(session).toMatchObject({
        ...{ sessionId: saved().session.sessionId, stage: 'review', mixAvailable: true },
        target: { source: 'agent', revision: state().metadata.activeRevision },
      });
      expect(session?.placement?.options.map(({ value }) => value)).toEqual(['agent', 'speech']);
      expect((await open('speech')).session?.cues).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await server.close();
    }
  }, 30_000);

  it('speaks a line again in another reading when the panel regenerates it', async () => {
    await dub([line(1000, 2500, HELLO)]);
    const session = await openPanel();
    const regenerate = async () =>
      (
        await panel('POST', `/${session.sessionId}/generate`, {
          regenerateCueId: session.cues[0]!.id,
        })
      ).body.session!.cues[0]!.take;
    expect(await regenerate()).toBe(2);
    expect(await regenerate()).toBe(3);
  }, 30_000);

  it('speaks only new lines when an agent sends its dub again', async () => {
    const first = await dub([line(1000, 2500, HELLO), line(4000, 5500, BYE, he)]);
    await accept(first.commands!);
    spoken = [];
    // One line moved, one is new, and one has another reading.
    const second = await dub([
      line(500, 2000, HELLO),
      line(3000, 3900, THANKS),
      line(4000, 5500, BYE, he, 2),
    ]);
    expect(spoken).toEqual([
      { text: THANKS, voiceId: she, take: 1 },
      { text: BYE, voiceId: he, take: 2 },
    ]);
    expect(second.commands!.map(({ kind }) => kind)).toEqual([
      'removeClip',
      'insertClip',
      'setClipAudio',
    ]);
    await accept(second.commands!);
    expect(dubClips()).toHaveLength(1);
    expect(level(0.6, 1.2)).toBeGreaterThan(-30);
    expect(level(1.5, 2.9)).toBeLessThan(-80);
  }, 30_000);

  it('gives no recording until every line fits its time', async () => {
    seconds = (text) => (text === HELLO ? 3 : 0.8);
    const lines = [line(1000, 2000, HELLO), line(2100, 3500, BYE)];
    const tooLong = await dub(lines);
    expect(tooLong.commands).toBeUndefined();
    expect(tooLong.note).toMatch(/no recording/);
    expect(tooLong.lines).toEqual([
      { line: 1, problem: expect.stringContaining('Too long') as string },
    ]);
    expect(saved().session.mixAvailable).toBe(false);
    spoken = [];
    const fits = await dub([line(1000, 2000, THANKS), lines[1]]);
    expect(spoken.map(({ text }) => text)).toEqual([THANKS]);
    expect(fits.commands).toHaveLength(3);
  }, 30_000);

  it('names a line that cannot be spoken, and stops when the engine is gone', async () => {
    const bad = await dub([line(1000, 2500, HELLO), line(4000, 5500, `${BYE} ខូច`)]);
    expect(bad.commands).toBeUndefined();
    expect(bad.lines).toEqual([
      { line: 2, problem: expect.stringContaining('could not speak') as string },
    ]);
    // Every attempt asks for another reading.
    expect(spoken.slice(1).map(({ take }) => take)).toEqual([1, 2, 3]);
    spoken = [];
    await expect(dub([line(1000, 2500, `${HELLO} គ្មាន`)])).rejects.toThrow(/no voice engine/);
    expect(spoken).toHaveLength(1);
    expect(saved().abortController).toBeNull();
  }, 30_000);

  it('tells what was heard only where it differs, and hears each recording once', async () => {
    let heard = 0;
    hear = async () => {
      heard += 1;
      return heard === 1 ? `${HELLO.slice(0, 3)} ${HELLO.slice(3)}` : THANKS;
    };
    const lines = [line(1000, 2500, `${HELLO}។`), line(4000, 5500, BYE)];
    expect((await dub(lines)).lines).toEqual([{ line: 2, heard: THANKS }]);
    expect((await dub(lines)).lines).toEqual([{ line: 2, heard: THANKS }]);
    expect(heard).toBe(2);
    expect(spoken).toHaveLength(2);
  }, 30_000);

  it('keeps locked lines and voices the user chose', async () => {
    const lines = [line(1000, 2500, HELLO), line(4000, 5500, BYE, he)];
    await dub(lines);
    const { sessionId, cues } = await openPanel();
    await panel('PATCH', `/${sessionId}/cues/${cues[0]!.id}`, { locked: true });
    await expect(dub([line(1000, 2500, THANKS), lines[1]])).rejects.toThrow(/locked/);
    await expect(dub([lines[1]])).rejects.toThrow(/1000 to 2500/);
    expect((await call({ clipId: clip().id, times: 'source' })).lines[0]).toMatchObject({
      locked: true,
    });
    spoken = [];
    expect((await dub([lines[0], line(4000, 5500, THANKS, he)])).commands).toBeDefined();
    expect(spoken.map(({ text }) => text)).toEqual([THANKS]);
    expect(saved().session.cues[0]).toMatchObject({ locked: true, status: 'locked' });

    await panel('PATCH', `/${sessionId}/voices/${he}`, {
      ...{ referenceId: 'uv-0123456789ab', referenceAuthorized: true },
    });
    await expect(dub(lines)).rejects.toThrow(/voice of their own/);
  }, 30_000);

  it('goes on in the background, and stops from the panel', async () => {
    delayMs = 400;
    waitMs = 100;
    dubber.close();
    dubber = newDubber();
    const lines = [line(1000, 2500, HELLO), line(4000, 5500, BYE)];
    let reply = await dub(lines);
    expect(reply).toMatchObject({ status: 'running' });
    while (reply.status === 'running') reply = await call({ jobId: reply.jobId });
    expect(reply.commands).toBeDefined();

    const next = await dub([lines[0], line(4000, 5500, THANKS)]);
    expect(next.status).toBe('running');
    await expect.poll(() => spoken.length).toBe(3);
    const { session } = saved();
    expect(session.stage).toBe('synthesizing');
    await panel('POST', `/${session.sessionId}/cancel`, {});
    await expect(
      (async () => {
        for (;;) await call({ jobId: next.jobId });
      })(),
    ).rejects.toThrow(/stopped/);
    expect(saved().session.stage).toBe('cancelled');
    // What was spoken before is still there.
    expect(saved().cueAudioPaths.size).toBe(1);
  }, 30_000);

  it('takes times of the film or of the source', async () => {
    const { rateNumerator, rateDenominator } = clip().sourceIn;
    const ticks = (value: number) => ({
      ...{ ticks: String(value * 30), rateNumerator, rateDenominator },
    });
    expect([rateNumerator, rateDenominator]).toEqual([30, 1]);
    await accept([
      { kind: 'trim', clipId: clip().id, sourceIn: ticks(2), sourceOut: ticks(6) },
      { kind: 'move', clipId: clip().id, trackId: state().document.tracks[0]!.id, at: ticks(3) },
    ] as EditCommand[]);
    const made = await dub([line(2500, 3500, HELLO)]);
    expect(saved().session.cues[0]).toMatchObject({ startMs: 500, endMs: 1500 });
    expect(made.commands).toContainEqual(expect.objectContaining({ at: clip().at }));
    spoken = [];
    await dub([line(3500, 4500, HELLO)], 'timeline');
    expect(saved().session.cues[0]).toMatchObject({ startMs: 500, endMs: 1500 });
    expect(spoken).toEqual([]);
    // Up to a tenth of a second over the edge is rounding.
    await dub([line(1950, 3000, HELLO)]);
    expect(saved().session.cues[0]!.startMs).toBe(0);
    await expect(dub([line(1000, 3000, HELLO)])).rejects.toThrow(/2000 to 6000 ms/);
  }, 30_000);

  it('keeps the music of the clip, and plays it instead of the original sound', async () => {
    const lines = [line(1000, 2500, HELLO), line(4000, 5500, BYE, he)];
    const music = (value: unknown, sent: unknown = lines) =>
      call({ clipId: clip().id, times: 'source', lines: sent, keepMusic: value });
    /** What is heard of the clip itself, apart from the dub. */
    const original = () =>
      state()
        .document.tracks.filter(({ id }) => id !== 'audio-dub-km')
        .flatMap(({ clips }) => clips)
        .filter((item) => item.tag === 'audio' || item.attrs['data-kator-audio'] !== 'off')
        .map(clipVolume);
    expect(original()).toEqual([100]);
    // A line that does not fit costs no separation.
    seconds = () => 9;
    expect((await music(true)).commands).toBeUndefined();
    expect(separated).toEqual([]);
    seconds = () => 0.8;
    const other = [line(1000, 2500, THANKS), lines[1]];
    await music(true, [other[0], line(4000, 5500, HELLO, he)]);
    const made = await music(true, other.slice(0, 1));
    expect(made.note).toContain('music and effects are in the dub');
    expect(separated).toEqual([{ startMs: 0, durationMs: 8000, streamIndex: undefined }]);
    await accept(made.commands!);
    expect(original()).toEqual([0]);
    expect(clipDuckOthers(dubClips()[0]!)).toBeNull();
    // The music plays on where nobody speaks.
    expect(level(5, 7.9)).toBeGreaterThan(-40);

    // Left out, it stays, and the panel keeps it as well.
    const read = await call({ clipId: clip().id, times: 'source' });
    expect(read).toMatchObject({ keepMusic: true });
    await music(undefined, [line(1000, 2500, HELLO, he)]);
    controller = new DubbingRouteController();
    dubber = newDubber();
    const session = await openPanel();
    const { body } = await panel('POST', `/${session.sessionId}/generate`, {
      regenerateCueId: session.cues[0]!.id,
    });
    expect(body.session).toMatchObject({ mixAvailable: true });
    expect(separated).toHaveLength(1);
    expect(level(5, 7.9)).toBeGreaterThan(-40);
    const staged = await stageDubbingSessionProposal(project.manager, {
      ...{ session: body.session!, mixAudioPath: saved().mixAudioPath },
    });
    await project.manager.approveProposal(staged.proposalId, state().metadata.activeRevision);
    expect(original()).toEqual([0]);

    // Without it, the original sound is back under the dub.
    await accept((await music(false, [line(1000, 2500, THANKS)])).commands!);
    expect(original()).toEqual([100]);
    expect(dubClips().map(clipDuckOthers)).toEqual([20]);
    expect(level(5, 7.9)).toBeLessThan(-80);
  }, 60_000);

  it('switches off the linked sound of a picture, and leaves other sound alone', async () => {
    const video = clip();
    const asset = state().metadata.assets.find(({ aliasPath }) => aliasPath === video.sourcePath)!;
    const sound = (clipId: string, trackId: string, linkId?: string) => ({
      ...{ kind: 'insertClip', clipId, trackId, mediaId: asset.assetId, at: video.at },
      ...{ sourceIn: video.sourceIn, sourceOut: video.sourceOut },
      ...(linkId ? { linkId } : {}),
    });
    // As the editor places a video, and the same recording once more as a sound of its own.
    await project.manager.applyHumanEdit({
      ...{ requestId: 'separate', projectId: state().metadata.projectId, actor: 'human' },
      baseRevision: state().metadata.activeRevision,
      commands: [
        { kind: 'addTrack', trackId: 'a2', trackKind: 'audio' },
        { kind: 'addTrack', trackId: 'a3', trackKind: 'audio' },
        sound('linked', 'a2', 'pair'),
        sound('alone', 'a3'),
        { kind: 'setLink', clipIds: [video.id, 'linked'], linkId: 'pair' },
        { kind: 'setEmbeddedAudio', clipId: video.id, enabled: false },
        { kind: 'setClipAudio', clipId: 'linked', volume: 70, duckOthers: 40 },
      ],
    } as never);
    const made = await call({
      ...{ clipId: video.id, times: 'source', keepMusic: true },
      lines: [line(1000, 2500, HELLO)],
    });
    expect(made.commands!.filter(({ kind }) => kind === 'setClipAudio')).toEqual([
      { kind: 'setClipAudio', clipId: 'linked', volume: 0, duckOthers: null },
      expect.objectContaining({ volume: 100, duckOthers: null }),
    ]);
    await accept(made.commands!);
  }, 30_000);

  it('says why it cannot keep the music, before it speaks', async () => {
    const music = () =>
      call({
        ...{ clipId: clip().id, times: 'source', keepMusic: true },
        lines: [line(1000, 2500, HELLO)],
      });
    modelInstalled = false;
    await expect(music()).rejects.toThrow(/Settings -> Local AI/);
    modelInstalled = true;
    const track = (locked: boolean) =>
      project.manager.applyHumanEdit({
        requestId: `lock-${String(locked)}`,
        projectId: state().metadata.projectId,
        ...{ actor: 'human', baseRevision: state().metadata.activeRevision },
        commands: state().document.tracks.map(({ id }) => ({
          ...{ kind: 'setTrack', trackId: id, locked },
        })),
      } as never);
    await track(true);
    await expect(music()).rejects.toThrow(/locked/);
    await track(false);
    expect(spoken).toEqual([]);
    // The spoken lines are not lost when the separation fails.
    separationFails = true;
    await expect(music()).rejects.toThrow(/could not separate/);
    expect(saved().session).toMatchObject({ stage: 'failed', errorCode: 'SEPARATION_FAILED' });
    separationFails = false;
    expect((await music()).commands).toBeDefined();
    expect(spoken).toHaveLength(1);
  }, 30_000);

  it('refuses what it cannot dub', async () => {
    for (const [lines, message] of [
      [[], /1 to 60 lines/],
      [[line(1000, 2000, 'Hello')], /not Khmer/],
      [[line(1000, 2000, HELLO, 'km-drama-elder-male')], /voiceId/],
      [[line(1000, 2000, HELLO, she, 10)], /take/],
      [[line(2000, 1000, HELLO)], /must end after/],
      [[line(1000, 2000, HELLO), line(1500, 3000, BYE)], /Line 2 starts before/],
      [[{ text: HELLO, voiceId: she }], /outside the clip/],
    ] as const) {
      await expect(dub(lines)).rejects.toThrow(message);
    }
    await expect(dub([line(1000, 2000, HELLO)], 'frames')).rejects.toThrow(/times/);
    await expect(call({ clipId: 'nothing', times: 'source' })).rejects.toThrow(/clipId/);
    await expect(call({ clipId: clip().id, times: 'source' }, false)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(spoken).toEqual([]);
    expect(dubSaved(path.join(dir, 'state'), scope().scope)).toBe(false);
  }, 30_000);
});
