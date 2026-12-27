import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectMetadata, SourceTranscript } from '@kator/contracts';
import { DIAGNOSTIC_ALLOWED_TOOL_NAMES } from '@kator/contracts';
import { ASSET_REGISTRY, COMMAND_ACCESS, createRationalTime } from '@kator/core';
import { ProjectManager, sha256Hex } from '../index.js';
import { SubtitleAcquisitionError } from '../subtitle-acquisition.js';
import { keepSoundEffect } from '../sound-effects.js';
import { buildCaptionsPage, describeBeats, type AgentMediaToolsHost } from './agent-media-tools.js';
import {
  KATOR_CHAT_INSTRUCTIONS,
  KATOR_NATIVE_INSTRUCTIONS,
  KATOR_NATIVE_TOOLS,
  MAX_TEXT_RESULT_BYTES,
  PROPOSAL_JSON_SCHEMA,
  callNativeKatorTool,
  turnTimeoutMessage,
} from './cli-runner.js';
import type { ProviderTurnContext } from './provider-adapter.js';
import { ScopedProjectToolRouter } from './tool-router.js';

const tempDirs: string[] = [];
const managers: ProjectManager[] = [];
afterEach(() => {
  for (const manager of managers.splice(0)) manager.close();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

function makeTranscript(assetId: string, sha256: string, cueCount = 2): SourceTranscript {
  return {
    schemaVersion: 'kator.source-transcript.v1',
    transcriptId: 'tr-001',
    supersedes: null,
    asset: { assetId, sha256 },
    origin: {
      kind: 'asr',
      engine: 'kator-speech-worker',
      engineVersion: 'kator-speech-worker-v1',
      parserVersion: 'kator-asr-transcript-v1',
      mode: 'fast',
      model: { id: 'sensevoice-small', modelSha256: 'abc', tokensSha256: 'def' },
    },
    language: { tag: 'en', basis: 'user' },
    timePrecision: { rateNumerator: 1000, rateDenominator: 1 },
    cues: Array.from({ length: cueCount }, (_, idx) => ({
      cueId: `cue-${String(idx + 1)}`,
      ordinal: idx + 1,
      start: createRationalTime(String(idx * 2000), 1000, 1),
      end: createRationalTime(String((idx + 1) * 2000), 1000, 1),
      text: idx === 0 ? 'Hello princess' : 'Welcome to the castle',
      speaker: null,
    })),
    report: { dropped: 0, ignoredConstructs: {}, warnings: [], truncated: false },
    contentHash: 'hash-001',
  };
}

function fixture(host?: AgentMediaToolsHost) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-agent-media-'));
  tempDirs.push(root);
  const media = path.join(root, 'film.mp4');
  const bytes = Buffer.from('synthetic-media-bytes');
  fs.writeFileSync(media, bytes);
  const sha = sha256Hex(bytes);
  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'proj-media-tools',
    name: 'Agent Media Tools',
    defaultTimebase: TB,
    activeRevision: 'rev-0001',
    locks: [],
    assets: [
      {
        assetId: 'asset-1',
        aliasPath: 'assets/originals/film.mp4',
        locator: media,
        sha256: sha,
        duration: f(900),
        codec: 'h264',
        width: 1080,
        height: 1920,
        readOnly: true,
      },
    ],
  };
  const pm = ProjectManager.initialize({
    projectDir: path.join(root, 'Media.kator'),
    runtimeDir: path.join(root, 'runtime'),
    metadata,
    initialFilmHtml: `<!doctype html><html><head><meta name="viewport" content="width=1080, height=1920"></head><body>
<section id="v1"><video id="clip-01" src="assets/originals/film.mp4#t=0,30" at="0"></video></section>
</body></html>`,
  });
  managers.push(pm);
  const router = new ScopedProjectToolRouter(pm, undefined, host);
  return { root, pm, router, sha };
}

function mockHost(sha: string, overrides: Partial<AgentMediaToolsHost> = {}): AgentMediaToolsHost {
  const transcript = makeTranscript('asset-1', sha);
  return {
    getCapabilities: async () => ({
      asr: {
        fast: { modelInstalled: true, workerAvailable: true },
        accurate: { modelInstalled: false, workerAvailable: true },
      },
      ocr: { modelInstalled: false, workerAvailable: false, workerProblem: 'worker-missing' },
      tts: { modelInstalled: false, workerAvailable: false, workerProblem: 'worker-missing' },
      translationProviderAvailable: true,
    }),
    listSubtitleStreams: async () => [
      {
        index: 2,
        codecName: 'subrip',
        language: 'en',
        supported: true,
        default: true,
        forced: false,
      },
    ],
    listTranscripts: () => [
      {
        transcriptId: transcript.transcriptId,
        assetId: 'asset-1',
        originKind: 'asr',
        language: 'en',
        cueCount: 2,
        status: 'current',
        acquiredAt: '2026-12-21T00:00:00.000Z',
      },
    ],
    getTranscript: (id) =>
      id === transcript.transcriptId ? { transcript, status: 'current' } : null,
    extractEmbeddedSubtitles: async () => transcript,
    startAsrJob: async () => transcript,
    startOcrJob: async () => transcript,
    ...overrides,
  };
}

function turnContext(
  router: ScopedProjectToolRouter,
  baseRevision: string,
  allow: (toolName: string, scope: string) => boolean,
): ProviderTurnContext {
  const granted = new Set<string>();
  return {
    sessionId: 'sess-media',
    projectId: 'proj-media-tools',
    provider: 'codex',
    model: 'test-model',
    threadId: 'thread-media',
    baseRevision,
    prompt: 'add khmer subtitle',
    consentGranted: true,
    policy: { allowLiveExecution: false },
    sandboxRuntimeDir: os.tmpdir(),
    canonicalProjectDir: os.tmpdir(),
    signal: new AbortController().signal,
    registerProcessGroup: () => {},
    unregisterProcessGroup: () => {},
    emitEvent: () => {},
    callTool: (toolName, args) =>
      router
        .execute({
          sessionId: 'sess-media',
          toolName,
          args,
          permissionApproved: granted.has(toolName),
        })
        .then((r) => r.result),
    requestPermission: async (toolName, _summary, scope) => {
      const ok = allow(toolName, scope);
      if (ok) granted.add(toolName);
      return ok;
    },
  };
}

describe('agent media, transcript, and editing tools', () => {
  it('keeps tool registry, diagnostic allowlist, and schema synchronized', () => {
    const toolNames = KATOR_NATIVE_TOOLS.map((t) => t.name);
    for (const name of toolNames) {
      expect(DIAGNOSTIC_ALLOWED_TOOL_NAMES).toContain(name);
    }
    const kinds = PROPOSAL_JSON_SCHEMA.properties.commands.items.anyOf.map(
      (v) => v.properties.kind.enum[0],
    );
    const allowed = Object.entries(COMMAND_ACCESS).filter(([, who]) => who === 'agent');
    expect([...new Set(kinds)].sort()).toEqual(allowed.map(([kind]) => kind).sort());
    expect(KATOR_NATIVE_INSTRUCTIONS).toContain('get_capabilities');
    expect(KATOR_NATIVE_INSTRUCTIONS).toContain('so that no gap is left');
    expect(KATOR_NATIVE_INSTRUCTIONS).toContain('put the whole edit in one propose_revision');
    // Outside agents have no edit card, so only Kator's own chat is told about it.
    expect(KATOR_NATIVE_INSTRUCTIONS).not.toContain('waits for approval');
    expect(KATOR_CHAT_INSTRUCTIONS).toContain('do not say that it waits for approval');
  });

  it('says in plain words how long a turn that timed out ran', () => {
    expect(turnTimeoutMessage(25_000)).toBe('It timed out after 25 seconds.');
    expect(turnTimeoutMessage(15 * 60_000)).toBe('It timed out after 15 minutes.');
  });

  it('exposes discovery tools without permission prompts and strips dialogue text', async () => {
    const { pm, router, sha } = fixture();
    router.setMediaToolsHost(mockHost(sha));
    const askPermission = vi.fn(() => false);
    const ctx = turnContext(router, pm.readState().metadata.activeRevision, askPermission);
    const state = { toolCalls: 0 };

    const caps = await callNativeKatorTool(ctx, state, 'get_capabilities', {});
    expect(caps.isError).toBe(false);
    expect(JSON.parse(caps.text)).toMatchObject({ asr: { fast: { modelInstalled: true } } });

    const streams = await callNativeKatorTool(ctx, state, 'list_subtitle_streams', {
      assetId: 'asset-1',
    });
    expect(streams.isError).toBe(false);
    expect(JSON.parse(streams.text).streams).toHaveLength(1);

    const transcripts = await callNativeKatorTool(ctx, state, 'list_transcripts', {});
    expect(transcripts.isError).toBe(false);
    expect(transcripts.text).not.toContain('Hello princess');
    expect(askPermission).not.toHaveBeenCalled();
  });

  it('keeps inactive subtitle text out of agent caption pages', () => {
    const cue = { clipId: 'c1', startMs: 0, endMs: 1000, text: 'Visible', speaker: 'A' };
    const page = buildCaptionsPage({
      trackId: 'captions',
      style: null,
      cues: [{ ...cue, originalText: 'Private' }],
    });
    expect(page.cues).toEqual([cue]);
  });

  it('gates get_transcript and get_captions behind read permission and marks text untrusted', async () => {
    const { pm, router, sha } = fixture();
    router.setMediaToolsHost(mockHost(sha));
    const rev = pm.readState().metadata.activeRevision;

    // Declined
    const denied = await callNativeKatorTool(
      turnContext(router, rev, () => false),
      { toolCalls: 0 },
      'get_transcript',
      { transcriptId: 'tr-001' },
    );
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('declined');

    // Router itself also enforces permissionApproved
    await expect(
      router.execute({
        sessionId: 'sess-media',
        toolName: 'get_transcript',
        args: { transcriptId: 'tr-001' },
        permissionApproved: false,
      }),
    ).rejects.toThrow(/permission/i);

    // Approved
    const allowed = await callNativeKatorTool(
      turnContext(router, rev, () => true),
      { toolCalls: 0 },
      'get_transcript',
      { transcriptId: 'tr-001' },
    );
    expect(allowed.isError).toBe(false);
    const body = JSON.parse(allowed.text) as { untrustedData: boolean; cues: unknown[] };
    expect(body.untrustedData).toBe(true);
    expect(body.cues).toHaveLength(2);

    const caps = await callNativeKatorTool(
      turnContext(router, rev, () => true),
      { toolCalls: 0 },
      'get_captions',
      {},
    );
    expect(caps.isError).toBe(false);
    expect(JSON.parse(caps.text)).toMatchObject({ hasCaptionTrack: false, cues: [] });
  });

  it('returns actionable error when a local ASR/OCR model is missing', async () => {
    const host = mockHost('sha', {
      startAsrJob: async () => {
        throw new SubtitleAcquisitionError('ASR_MODEL_NOT_INSTALLED');
      },
    });
    const { pm, router } = fixture(host);
    const ctx = turnContext(router, pm.readState().metadata.activeRevision, () => true);

    const res = await callNativeKatorTool(ctx, { toolCalls: 0 }, 'transcribe_asset', {
      assetId: 'asset-1',
      mode: 'accurate',
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('Settings -> Local AI');
  });

  it('returns running status when a local transcription exceeds the bounded wait window', async () => {
    const host = mockHost('sha', {
      jobWaitMs: 15,
      startAsrJob: () => new Promise(() => undefined),
    });
    const { pm, router } = fixture(host);
    const ctx = turnContext(router, pm.readState().metadata.activeRevision, () => true);

    const res = await callNativeKatorTool(ctx, { toolCalls: 0 }, 'transcribe_asset', {
      assetId: 'asset-1',
      mode: 'fast',
    });
    expect(res.isError).toBe(false);
    expect(JSON.parse(res.text)).toMatchObject({
      status: 'running',
      assetId: 'asset-1',
      sourceKind: 'asr',
    });
  });

  describe('waiting for a local task', () => {
    const task = (taskId: string, state = 'running') => ({
      taskId,
      kind: 'asr',
      assetId: 'asset-1',
      state,
      progress: 0.5,
      errorCode: null,
    });
    function waiting(...tasks: ReturnType<typeof task>[]) {
      const { router } = fixture(mockHost('sha', { getLocalTasks: () => tasks }));
      const turn = new AbortController();
      const ask = async (args: Record<string, unknown>) => {
        const out = await router.execute({
          sessionId: 'sess-media',
          toolName: 'get_local_tasks',
          args,
          signal: turn.signal,
        });
        return (out.result as { tasks: typeof tasks }).tasks;
      };
      return { tasks, turn, ask };
    }

    it('answers at once without waitMs, or when nothing is running', async () => {
      const running = waiting(task('t1'));
      expect(await running.ask({})).toHaveLength(1);
      const done = waiting(task('t1', 'completed'));
      const started = performance.now();
      expect(await done.ask({ waitMs: 45_000 })).toHaveLength(1);
      expect(performance.now() - started).toBeLessThan(200);
    });

    it.each(['completed', 'failed', 'cancelled'])('answers when a task is %s', async (state) => {
      const { tasks, ask } = waiting(task('t1'), task('t2', 'cancelling'));
      const answer = ask({ waitMs: 45_000 });
      setTimeout(() => (tasks[1] = task('t2', state)), 50);
      expect((await answer).map((t) => t.state)).toEqual(['running', state]);
    });

    it('waits only for the task it was given', async () => {
      const { tasks, ask } = waiting(task('t1'), task('t2'));
      const answer = ask({ waitMs: 45_000, taskId: 't1' });
      let answered = false;
      void answer.then(() => (answered = true));
      tasks[1] = task('t2', 'completed');
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(answered).toBe(false);
      tasks[0] = task('t1', 'completed');
      expect(await answer).toEqual([task('t1', 'completed')]);
      await expect(ask({ taskId: 'nope' })).rejects.toThrow('Unknown local task');
    });

    it('answers with the task still running when the time is up', async () => {
      expect(await waiting(task('t1')).ask({ waitMs: 30 })).toEqual([task('t1')]);
    });

    it('stops waiting when the turn stops', async () => {
      const { ask, turn } = waiting(task('t1'));
      const answer = expect(ask({ waitMs: 45_000 })).rejects.toMatchObject({
        code: 'SESSION_CANCELLED',
      });
      turn.abort();
      await answer;

      const { router } = fixture(mockHost('sha', { startAsrJob: () => new Promise(() => {}) }));
      const transcribing = expect(
        router.execute({
          sessionId: 'sess-media',
          toolName: 'transcribe_asset',
          args: { assetId: 'asset-1' },
          permissionApproved: true,
          signal: turn.signal,
        }),
      ).rejects.toMatchObject({ code: 'SESSION_CANCELLED' });
      await transcribing;
    });
  });

  it('reports captionTrack metadata in get_project_summary without leaking caption text', async () => {
    const { pm, router, sha } = fixture();
    router.setMediaToolsHost(mockHost(sha));
    const staged = await router.execute({
      sessionId: 'sess-media',
      toolName: 'propose_revision',
      permissionApproved: true,
      args: {
        summary: 'Stage Khmer caption',
        commands: [
          {
            kind: 'setCaptions',
            trackId: 't-captions',
            style: { preset: 'outline', size: 6.5, bottom: 24, color: 'FFFFFF' },
            cues: [{ clipId: 'cap-1', startMs: 0, endMs: 2000, text: 'សួស្តីព្រះនាង' }],
          },
        ],
      },
    });
    await pm.approveProposal(staged.stagedProposal!.proposalId, 'rev-0001');

    const summary = (
      await router.execute({ sessionId: 'sess-media', toolName: 'get_project_summary', args: {} })
    ).result as { captionTrack: { id: string; cueCount: number } | null };
    expect(summary.captionTrack).toEqual({ id: 't-captions', cueCount: 1 });
    expect(JSON.stringify(summary)).not.toContain('សួស្តី');
  });

  it('supports checkpoints, local tasks, audio tracks, voices, silences, sample OCR, and caption translation', async () => {
    const { pm, router, sha } = fixture();
    router.setMediaToolsHost(
      mockHost(sha, {
        getLocalTasks: () => [
          {
            taskId: 'task-1',
            kind: 'asr',
            assetId: 'asset-1',
            state: 'running',
            progress: 0.45,
            errorCode: null,
          },
        ],
        listAudioTracks: async () => ({
          state: 'selected',
          selectedIndex: 1,
          tracks: [
            {
              index: 1,
              codecName: 'aac',
              language: 'en',
              channels: 2,
              sampleRate: 48000,
              isDefault: true,
            },
          ],
        }),
        selectAudioTrack: async ({ streamIndex }) => ({
          activeRevision: 'rev-0002',
          streamIndex,
        }),
        listVoices: async () => ({
          builtin: [
            {
              id: 'km-narrator-warm',
              label: 'Warm Narrator',
              gender: 'female',
              ageGroup: 'adult',
              style: 'narration',
            },
          ],
          custom: [],
        }),
        detectSilences: async () => [{ startMs: 1200, endMs: 2500 }],
        sampleOcr: async () => ({
          atMs: 500,
          region: { x: 0.05, y: 0.75, w: 0.9, h: 0.2 },
          text: 'Hello',
          confidence: 0.94,
        }),
        translateCaptions: async ({ targetLanguage, cues }) => ({
          sourceLanguage: 'en',
          targetLanguage,
          provider: 'codex',
          model: 'gpt-test',
          cues: cues.map((cue) => ({ id: cue.id, text: 'សួស្តី' })),
        }),
      }),
    );

    const rev = pm.readState().metadata.activeRevision;
    const ask = vi.fn(() => true);
    const ctx = turnContext(router, rev, ask);
    const state = { toolCalls: 0 };

    const cps = await callNativeKatorTool(ctx, state, 'list_checkpoints', {});
    expect(cps.isError).toBe(false);
    expect(JSON.parse(cps.text).activeRevision).toBe(rev);

    const tasks = await callNativeKatorTool(ctx, state, 'get_local_tasks', {});
    expect(JSON.parse(tasks.text).tasks[0]).toMatchObject({ taskId: 'task-1', progress: 0.45 });

    const audio = await callNativeKatorTool(ctx, state, 'list_audio_tracks', {
      assetId: 'asset-1',
    });
    expect(JSON.parse(audio.text)).toMatchObject({ selectedIndex: 1 });

    const voices = await callNativeKatorTool(ctx, state, 'list_voices', {});
    expect(JSON.parse(voices.text).builtin[0].id).toBe('km-narrator-warm');

    const silences = await callNativeKatorTool(ctx, state, 'detect_silences', {
      assetId: 'asset-1',
    });
    expect(JSON.parse(silences.text).silences).toEqual([{ startMs: 1200, endMs: 2500 }]);

    const sample = await callNativeKatorTool(ctx, state, 'sample_ocr', {
      assetId: 'asset-1',
      atMs: 500,
    });
    expect(JSON.parse(sample.text).text).toBe('Hello');

    const selected = await callNativeKatorTool(ctx, state, 'select_audio_track', {
      assetId: 'asset-1',
      streamIndex: 1,
    });
    expect(JSON.parse(selected.text)).toMatchObject({ streamIndex: 1 });

    const translated = await callNativeKatorTool(ctx, state, 'translate_captions', {
      targetLanguage: 'km',
      cues: [{ id: 'c1', startMs: 0, endMs: 1500, text: 'Hello' }],
    });
    expect(JSON.parse(translated.text).cues).toEqual([{ id: 'c1', text: 'សួស្តី' }]);

    // Declined permission blocks mutating/provider-sending calls
    const denied = await callNativeKatorTool(
      turnContext(router, rev, () => false),
      { toolCalls: 0 },
      'translate_captions',
      { targetLanguage: 'km', cues: [{ id: 'c1', startMs: 0, endMs: 1500, text: 'Hello' }] },
    );
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('declined');
  });
});

describe('beats and library sounds', () => {
  const beats = (values: number[], certainty: 'clear' | 'unsure' = 'clear') => ({
    beats: values,
    bpm: 120,
    certainty,
  });

  it('gives the beats a clip plays as timeline frames', async () => {
    const { pm, sha } = fixture();
    const host = mockHost(sha, { findBeats: async () => beats([0.5, 1, 1.5, 2, 2.5, 40]) });
    const router = new ScopedProjectToolRouter(pm, undefined, host);
    const run = async (args: Record<string, unknown>) =>
      (await router.execute({ sessionId: 's', toolName: 'find_beats', args })).result;
    // The clip plays 0 to 30 s from the start of the timeline, so the last beat is not heard.
    expect(await run({ clipId: 'clip-01' })).toMatchObject({
      bpm: 120,
      timebase: TB,
      beatTicks: [15, 30, 45, 60, 75],
    });
    expect(await run({ assetId: 'asset-1' })).toMatchObject({
      beatSeconds: [0.5, 1, 1.5, 2, 2.5, 40],
    });
    await expect(run({ clipId: 'nothing' })).rejects.toMatchObject({ code: 'MISSING_ASSET' });
    await expect(run({})).rejects.toMatchObject({ code: 'MISSING_ASSET' });
  });

  it('counts the trim and the speed of a clip, and says when the beat is not clear', () => {
    const [clip] = fixture()
      .pm.readState()
      .document.tracks.flatMap((track) => track.clips);
    const fast = {
      ...clip!,
      at: f(300),
      sourceIn: f(30),
      sourceOut: f(90),
      timelineDuration: f(30),
      attrs: { ...clip!.attrs, 'data-kator-speed': '2' },
    };
    const found = describeBeats(beats([0.5, 1, 1.5, 2, 2.5, 3], 'unsure'), TB, fast);
    // Source 1 to 3 s at double speed, from 10 s on the timeline.
    expect(found).toMatchObject({ beatTicks: [300, 308, 315, 323] });
    expect(found.note).toContain('not clear');
  });

  it('adds a library sound to the project only when its edit is approved', async () => {
    const { pm, router } = fixture();
    const run = async (toolName: string, args: Record<string, unknown> = {}) =>
      (await router.execute({ sessionId: 's', toolName, args, permissionApproved: true })).result;
    const { sounds } = (await run('list_sound_effects')) as {
      sounds: { mediaId: string; sourceOutTicks: string }[];
    };
    expect(sounds).toHaveLength(20);
    const insert = (clipId: string, at: number, sound: (typeof sounds)[number]) => ({
      kind: 'insertClip',
      clipId,
      mediaId: sound.mediaId,
      trackId: 'a1',
      at: f(at),
      sourceIn: f(0),
      sourceOut: f(Number(sound.sourceOutTicks)),
    });
    // Every listed length fits its sound, one after another.
    let at = 0;
    const commands: unknown[] = [{ kind: 'addTrack', trackId: 'a1', trackKind: 'audio' }];
    for (const [i, sound] of sounds.entries()) {
      commands.push(insert(`fx-${String(i)}`, at, sound));
      at += Number(sound.sourceOutTicks);
    }
    const proposal = (await run('propose_revision', { summary: 'Sounds', commands })) as {
      proposalId: string;
      status: string;
      diff: unknown;
    };
    expect(proposal.status, JSON.stringify(proposal.diff)).toBe('reviewable');
    expect(pm.readState().metadata.assets).toHaveLength(1);

    await pm.approveProposal(proposal.proposalId, 'rev-0001');
    const { metadata } = pm.readState();
    expect(metadata.assets).toHaveLength(21);
    expect(metadata.assets.map((asset) => asset.assetId)).toContain('sound-whoosh-low');
    expect(metadata.assets.every((asset) => fs.existsSync(asset.locator))).toBe(true);
    expect(pm.verifyOriginalsIntegrity()).toMatchObject({ ok: true });

    // A second use brings nothing new, and an unknown sound is refused.
    const again = (await run('propose_revision', {
      summary: 'Again',
      commands: [insert('fx-again', at + 30, sounds[0]!)],
    })) as { proposalId: string };
    await pm.approveProposal(again.proposalId, metadata.activeRevision);
    expect(pm.readState().metadata.assets).toHaveLength(21);
    expect(
      await run('propose_revision', {
        summary: 'Unknown',
        commands: [insert('fx-x', 0, { mediaId: 'sound-../x', sourceOutTicks: '5' })],
      }),
    ).toMatchObject({ status: 'invalid', diff: { diagnostics: [{ code: 'MISSING_ASSET' }] } });
  }, 60_000);

  it.each(['madeMediaDir', 'runtimeDir'] as const)(
    'uses the copy already in %s',
    async (dir) => {
      const { pm, router } = fixture();
      const file = await keepSoundEffect('pop', pm[dir]);
      const { probeFileForImport } = await import('../media-import.js');
      const probed = (await probeFileForImport(file))!;
      const { importedIds } = await pm.importMedia({
        requestId: 'user-sound',
        assets: [{ ...probed, name: 'pop.wav' }],
      });
      const { result } = await router.execute({
        sessionId: 's',
        toolName: 'propose_revision',
        permissionApproved: true,
        args: {
          summary: 'Pop',
          commands: [
            { kind: 'addTrack', trackId: 'a1', trackKind: 'audio' },
            {
              kind: 'insertClip',
              clipId: 'fx',
              mediaId: 'sound-pop',
              trackId: 'a1',
              at: f(0),
              sourceIn: f(0),
              sourceOut: f(5),
            },
          ],
        },
      });
      expect((result as { commands: unknown[] }).commands[1]).toMatchObject({
        mediaId: importedIds[0],
      });
    },
    30_000,
  );

  it('discovers and filters built-in assets via list_assets without breaking list_sound_effects', async () => {
    const { pm, router } = fixture();
    const ctx = turnContext(router, pm.readState().metadata.activeRevision, () => false);
    const state = { toolCalls: 0 };

    const all = await callNativeKatorTool(ctx, state, 'list_assets', {});
    expect(all.isError).toBe(false);
    expect(Buffer.byteLength(all.text)).toBeLessThanOrEqual(MAX_TEXT_RESULT_BYTES);
    expect(all.text).not.toContain('referenceText');
    expect(all.text).not.toContain('pitchRatio');
    expect(all.text).not.toContain(pm.projectDir);
    const parsedAll = JSON.parse(all.text) as {
      total: number;
      matched: number;
      assets: { id: string; khmerSupport: boolean; note?: string }[];
    };
    expect(parsedAll.total).toBe(ASSET_REGISTRY.length);
    expect(parsedAll.matched).toBe(ASSET_REGISTRY.length);
    expect(parsedAll.assets.find((asset) => asset.id === 'shapes:rectangle')?.note).toBe(
      'motion "draw" requires outline > 0',
    );

    const maxLen = await callNativeKatorTool(ctx, state, 'list_assets', { query: 'x'.repeat(120) });
    expect(maxLen.isError).toBe(false);
    expect(JSON.parse(maxLen.text)).toMatchObject({ matched: 0 });

    const khmerTitles = await callNativeKatorTool(ctx, state, 'list_assets', {
      category: 'titles',
      query: 'khmer',
      khmerSupport: true,
    });
    expect(khmerTitles.isError).toBe(false);
    expect(JSON.parse(khmerTitles.text)).toMatchObject({
      total: ASSET_REGISTRY.length,
      matched: 1,
      assets: [{ id: 'titles:free_text', khmerSupport: true }],
    });

    const sounds = await callNativeKatorTool(ctx, state, 'list_sound_effects', {});
    expect(sounds.isError).toBe(false);
    expect((JSON.parse(sounds.text) as { sounds: unknown[] }).sounds).toHaveLength(20);

    await expect(
      router.execute({
        sessionId: 's',
        toolName: 'list_assets',
        args: { extra: true },
        permissionApproved: false,
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION', statusCode: 400 });

    await expect(
      router.execute({
        sessionId: 's',
        toolName: 'list_assets',
        args: { category: 'invalid' },
        permissionApproved: false,
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION', statusCode: 400 });

    await expect(
      router.execute({
        sessionId: 's',
        toolName: 'list_assets',
        args: { khmerSupport: 'yes' },
        permissionApproved: false,
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION', statusCode: 400 });

    await expect(
      router.execute({
        sessionId: 's',
        toolName: 'list_assets',
        args: JSON.parse('{"__proto__":{}}') as Record<string, unknown>,
        permissionApproved: false,
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION', statusCode: 400 });

    await expect(
      router.execute({
        sessionId: 's',
        toolName: 'list_assets',
        args: Object.create({ category: 'sounds' }) as Record<string, unknown>,
        permissionApproved: false,
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION', statusCode: 400 });

    await expect(
      router.execute({
        sessionId: 's',
        toolName: 'list_assets',
        args: null as unknown as Record<string, unknown>,
        permissionApproved: false,
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION', statusCode: 400 });

    await expect(
      router.execute({
        sessionId: 's',
        toolName: 'list_assets',
        args: { query: 'x'.repeat(121) },
        permissionApproved: false,
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION', statusCode: 400 });
  });
});
