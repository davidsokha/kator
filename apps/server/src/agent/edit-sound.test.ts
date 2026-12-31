import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EditCommand } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { SessionManager } from '../index.js';
import { createProjectFromMedia } from '../project-launch.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import {
  KATOR_NATIVE_TOOLS,
  callNativeKatorTool,
  chatInstructions,
  nativeTools,
  type NativeToolOutcome,
} from './cli-runner.js';
import { codexToolResult } from './codex-adapter.js';
import { MAX_LISTEN_SECONDS, type EditSoundResult } from './edit-sound.js';
import type { ProviderAdapter, ProviderTurnContext } from './provider-adapter.js';
import { ScopedProjectToolRouter } from './tool-router.js';

const time = (frames: number) => createRationalTime(frames, 30, 1);
const ffmpeg = resolveRuntimeTool('ffmpeg');

describe('listen_to_edit', () => {
  let dir: string;
  let project: ReturnType<typeof createProjectFromMedia>;
  let router: ScopedProjectToolRouter;
  const sessionManagers: SessionManager[] = [];

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-edit-sound-test-'));
    const media = path.join(dir, 'media');
    fs.mkdirSync(media);
    // Two seconds with a tone, two seconds without any sound, then a long tone.
    const clip = (name: string, seconds: number, tone: string | null) =>
      execFileSync(ffmpeg, [
        ...['-v', 'error', '-y', '-f', 'lavfi'],
        ...['-i', `color=red:s=320x180:r=30:d=${String(seconds)}`],
        ...(tone ? ['-f', 'lavfi', '-i', `${tone}:d=${String(seconds)}`, '-shortest'] : []),
        ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
        path.join(media, `${name}.mp4`),
      ]);
    clip('a_tone', 2, 'sine=f=440');
    clip('b_silent', 2, null);
    clip('c_long', 70, 'sine=f=880');
    project = createProjectFromMedia({
      projectDir: path.join(dir, 'p.kator'),
      mediaDir: media,
      stateDir: path.join(dir, 'state'),
    });
    router = new ScopedProjectToolRouter(project.manager);
  }, 60_000);
  afterAll(async () => {
    while (sessionManagers.length > 0) {
      const sm = sessionManagers.pop()!;
      sm.diagnostics.stopIdleRetention();
      await sm.diagnostics.flush();
    }
    project.manager.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const listen = async (args: Record<string, unknown>, sessionId = 's') =>
    (
      await router.execute({
        sessionId,
        toolName: 'listen_to_edit',
        args,
        permissionApproved: true,
      })
    ).result as EditSoundResult;
  /** Loudness of the reply in dB, or of what is left of it after `filter`. */
  const level = (sound: EditSoundResult, filter = 'anull') => {
    const file = path.join(dir, 'heard.mp3');
    fs.writeFileSync(file, Buffer.from(sound.audio!.base64, 'base64'));
    const pcm = execFileSync(
      ffmpeg,
      ['-v', 'error', '-i', file, '-af', filter, '-ac', '1', '-f', 'f32le', '-'],
      { maxBuffer: 1e8 },
    );
    const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
    const mean = samples.reduce((sum, x) => sum + x * x, 0) / samples.length;
    return { db: 10 * Math.log10(mean + 1e-12), seconds: samples.length / 48_000 };
  };

  it('plays the asked part, with its place and clips', async () => {
    const part = await listen({ startSeconds: 1, endSeconds: 5 });
    expect(part.legend).toMatchObject({ playing: 'project', startSeconds: 1, endSeconds: 5 });
    expect(part.legend['clips']).toEqual([
      expect.objectContaining({
        name: expect.stringContaining('a_tone') as string,
        fromSeconds: 1,
        toSeconds: 2,
      }),
      expect.objectContaining({ fromSeconds: 4, toSeconds: 5 }),
    ]);
    expect(part.audio?.mimeType).toBe('audio/mpeg');
    expect(level(part).seconds).toBeCloseTo(4, 0);
    expect(level(part, 'atrim=0:0.9').db).toBeGreaterThan(-30);
    expect(level(part, 'atrim=1.2:2.8').db).toBeLessThan(-60);
  }, 30_000);

  it('sends no sound for a silent part, and never more than the longest part', async () => {
    const silent = await listen({ startSeconds: 2.2, endSeconds: 3.8 });
    expect(silent.audio).toBeUndefined();
    expect(silent.legend).toMatchObject({ clips: [], note: expect.stringContaining('Nothing') });
    const long = await listen({});
    expect(long.legend).toMatchObject({ startSeconds: 0, endSeconds: MAX_LISTEN_SECONDS });
    // A reply is one line of the provider's protocol.
    expect(long.audio!.base64.length).toBeLessThan(1_100_000);
  }, 30_000);

  it('refuses times that make no sense, and a call without permission', async () => {
    for (const args of [
      { startSeconds: 500 },
      { startSeconds: 2, endSeconds: 1 },
      { startSeconds: '1' },
      { endSeconds: Number.NaN },
    ]) {
      await expect(listen(args)).rejects.toMatchObject({ code: 'INVALID_TIME_BASE' });
    }
    await expect(listen({ edit: 'waiting' })).rejects.toMatchObject({ code: 'MISSING_ASSET' });
    await expect(
      router.execute({ sessionId: 's', toolName: 'listen_to_edit', args: {} }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('plays the waiting edit: titles are not drawn, and too much sound is reported', async () => {
    const { document } = project.manager.readState();
    const tone = document.tracks.flatMap((track) => track.clips).find((c) => c.at.ticks === '0')!;
    const asset = project.manager
      .readState()
      .metadata.assets.find(({ aliasPath }) => aliasPath.includes('a_tone'))!;
    const same = (clipId: string, trackId: string): EditCommand[] => [
      { kind: 'addTrack', trackId, trackKind: 'audio' },
      {
        ...{ kind: 'insertClip', clipId, mediaId: asset.assetId, trackId, at: time(0) },
        ...{ sourceIn: time(0), sourceOut: time(60) },
      } as EditCommand,
    ];
    await router.execute({
      sessionId: 'mine',
      toolName: 'propose_revision',
      permissionApproved: true,
      args: {
        summary: 'Louder',
        commands: [
          // A tone is at -21 dB in stereo: fourteen of them in step are over the limit.
          ...Array.from({ length: 13 }, (_, i) =>
            same(`t${String(i)}`, `a${String(i + 5)}`),
          ).flat(),
          { kind: 'addTrack', trackId: 'v9', trackKind: 'video' },
          {
            ...{ kind: 'applyTemplate', trackId: 'v9', clipId: 'title', version: 1 },
            ...{ templateId: 'editorial_title', props: { text: 'Hi' } },
            ...{ at: time(0), duration: time(60) },
          },
        ],
      },
    });
    const waiting = await listen({ endSeconds: 1 }, 'mine');
    expect(waiting.legend).toMatchObject({ playing: 'waiting edit' });
    expect(waiting.legend['clips']).toHaveLength(14);
    expect(waiting.legend['peakDb']).toBeGreaterThan(0);
    expect(waiting.legend['problem']).toContain('distorts');
    const before = await listen({ endSeconds: 1, edit: 'project' }, 'mine');
    expect(before.legend).not.toHaveProperty('problem');
    expect((before.legend['clips'] as { clipId: string }[])[0]!.clipId).toBe(tone.id);
  }, 30_000);

  it('is offered only to a model that can hear, and reaches Codex as sound', () => {
    const names = (hears?: boolean) => nativeTools(hears).map(({ name }) => name);
    expect(names()).toEqual([...KATOR_NATIVE_TOOLS.map(({ name }) => name), 'install_local_model']);
    expect(names()).not.toContain('listen_to_edit');
    expect(names(true)).toEqual([...names(), 'listen_to_edit']);
    const speech = (hears: boolean) =>
      nativeTools(hears).find(({ name }) => name === 'make_speech')!.description;
    expect(speech(false)).toContain('You cannot hear the result');
    expect(speech(true)).not.toContain('cannot hear');
    expect(chatInstructions(false)).not.toContain('listen_to_edit');
    expect(chatInstructions(true)).toContain('listen_to_edit');
    const audio = { mimeType: 'audio/mpeg' as const, base64: 'AAAA' };
    expect(codexToolResult({ isError: false, text: '{}', audio })).toEqual({
      success: true,
      contentItems: [
        { type: 'inputText', text: '{}' },
        { type: 'inputAudio', audioUrl: 'data:audio/mpeg;base64,AAAA' },
      ],
    });
  });

  it('asks once in each chat before sound is sent', async () => {
    const outcomes: NativeToolOutcome[] = [];
    const turn = async (ctx: ProviderTurnContext) => {
      for (let call = 0; call < 2; call += 1) {
        outcomes.push(
          await callNativeKatorTool(ctx, { toolCalls: 0 }, 'listen_to_edit', { endSeconds: 1 }),
        );
      }
      return {
        ...{ threadId: 't', message: 'ok', providerResumable: true, providerSessionRef: 'ref' },
        usage: { available: false, inputTokens: null, outputTokens: null, estimatedCostUsd: null },
      };
    };
    const adapter = {
      ...{ kind: 'mock', supportsNativeResume: true, runTurn: turn, resumeTurn: turn },
    } as unknown as ProviderAdapter;
    const model = (id: string) => ({ id, label: id, reasoningEfforts: [] });
    const sm = new SessionManager(project.manager, {
      adapters: [adapter],
      // As in the app, where the edit card is the approval of everything else.
      autoApprovePermissions: true,
      providerCatalog: [
        { provider: 'mock', models: [{ ...model('ears'), hearsAudio: true }, model('deaf')] },
      ],
    });
    sessionManagers.push(sm);
    const { store } = project.manager;
    const answer = async (sessionId: string, approved: boolean) => {
      const asked = await vi.waitFor(() => {
        const [found] = store.listPendingPermissionsForSession(sessionId);
        if (!found) throw new Error('not asked yet');
        return found;
      });
      expect(asked).toMatchObject({ toolName: 'listen_to_edit', scope: 'read' });
      sm.resolvePermission(asked.permissionId, approved);
    };
    const start = (id: string) =>
      sm.startSession({ provider: 'mock', model: id, prompt: 'x', consentGranted: true }).sessionId;
    const take = () => outcomes.splice(0).map(({ isError, audio }) => [isError, Boolean(audio)]);

    const first = start('ears');
    await answer(first, true);
    await sm.waitForSessionSettled(first);
    sm.resumeSession(first, { prompt: 'again', consentGranted: true });
    await sm.waitForSessionSettled(first);
    expect(take()).toEqual(Array(4).fill([false, true]));

    // A new chat asks again, and a refusal sends nothing.
    const second = start('ears');
    await answer(second, false);
    await answer(second, false);
    await sm.waitForSessionSettled(second);
    expect(take()).toEqual(Array(2).fill([true, false]));

    const deaf = start('deaf');
    await sm.waitForSessionSettled(deaf);
    expect(outcomes.map(({ text }) => text)).toEqual(Array(2).fill('Tool unavailable'));
    sm.close();
  }, 30_000);
});
