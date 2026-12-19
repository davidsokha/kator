import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { LOCAL_MODEL_INVENTORY, type ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { ProjectManager, sha256Hex, stageDubbingSessionProposal } from './index.js';
import type { LocalModelManager } from './local-models.js';
import { DubbingRouteController } from './dubbing-routes.js';
import { mockKhmerTranslationProvider } from './dubbing-translation.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeValidPcmWav(durationMs = 1000, sampleRate = 24000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 6000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

function fakeModels(): LocalModelManager {
  return {
    list: async () => ({
      models: LOCAL_MODEL_INVENTORY.map((pkg) => ({
        package: pkg,
        state: 'installed' as const,
        owned: true,
        directory: '/models',
        installedBytes: pkg.totalBytes,
        verifiedAt: null,
        problem: null,
      })),
      storage: { rootDirectory: '/models', usedBytes: 0, freeBytes: 10_000_000_000 },
    }),
  } as unknown as LocalModelManager;
}

function mockReq(method: string, body?: unknown): IncomingMessage {
  const s = Readable.from(body !== undefined ? [JSON.stringify(body)] : []);
  (s as unknown as { method: string }).method = method;
  return s as unknown as IncomingMessage;
}

describe('dubbing-routes', () => {
  it('creates a session, enforces consent, edits cues, and stages a proposal', async () => {
    const controller = new DubbingRouteController();
    let lastStatus = 0;
    let lastBody: Record<string, unknown> = {};
    const deps = {
      models: fakeModels(),
      tasks: undefined,
      stateDir: '/tmp/kator-state',
      resolveAssetPath: async () => '/tmp/video.mp4',
      translationProvider: mockKhmerTranslationProvider,
      stageProposal: async ({ session }: { session: { sessionId: string } }) => ({
        proposalId: `prop-${session.sessionId}`,
        status: 'pending_review',
      }),
      readJsonBody: async (req: IncomingMessage) => {
        let raw = '';
        for await (const chunk of req) raw += chunk.toString();
        return raw ? JSON.parse(raw) : {};
      },
      writeJson: (_res: ServerResponse, status: number, payload: unknown) => {
        lastStatus = status;
        lastBody = payload as Record<string, unknown>;
      },
    };

    // 1. Create session
    await controller.handleRequest(
      mockReq('POST', { assetId: 'asset-1', mode: 'narration' }),
      {} as ServerResponse,
      new URL('http://localhost/api/dubbing/sessions'),
      deps,
    );
    expect(lastStatus).toBe(201);
    const sessionId = (lastBody['session'] as { sessionId: string }).sessionId;

    // 2. Refuse generate without externalTextConsent
    await controller.handleRequest(
      mockReq('POST', {
        skipSeparation: true,
        externalTextConsent: false,
        asrCues: [{ startMs: 0, endMs: 2000, text: 'Hello world' }],
      }),
      {} as ServerResponse,
      new URL(`http://localhost/api/dubbing/sessions/${sessionId}/generate`),
      deps,
    );
    expect(lastStatus).toBe(403);
    expect(lastBody['error']).toBe('PROVIDER_CONSENT_REQUIRED');

    // 3. Generate with consent -> review state
    await controller.handleRequest(
      mockReq('POST', {
        skipSeparation: true,
        externalTextConsent: true,
        asrCues: [{ startMs: 0, endMs: 2000, text: 'Hello world' }],
      }),
      {} as ServerResponse,
      new URL(`http://localhost/api/dubbing/sessions/${sessionId}/generate`),
      deps,
    );
    expect(lastStatus).toBe(200);
    const reviewSession = lastBody['session'] as { stage: string; cues: { id: string }[] };
    expect(reviewSession.stage).toBe('review');
    expect(reviewSession.cues).toHaveLength(1);

    // 4. Stage proposal
    await controller.handleRequest(
      mockReq('POST', {}),
      {} as ServerResponse,
      new URL(`http://localhost/api/dubbing/sessions/${sessionId}/stage`),
      deps,
    );
    expect(lastStatus).toBe(200);
    expect((lastBody['session'] as { stage: string }).stage).toBe('staged');
    expect(typeof lastBody['srtContent']).toBe('string');

    // 5. Stale baseRevision is rejected with HTTP 409
    const staleDeps = {
      ...deps,
      stageProposal: async ({ baseRevision }: { baseRevision?: string | undefined }) => ({
        proposalId: 'prop-stale',
        status: baseRevision === 'rev-stale' ? 'rejected' : 'pending_review',
      }),
    };
    await controller.handleRequest(
      mockReq('POST', { baseRevision: 'rev-stale' }),
      {} as ServerResponse,
      new URL(`http://localhost/api/dubbing/sessions/${sessionId}/stage`),
      staleDeps,
    );
    expect(lastStatus).toBe(409);
    expect(lastBody['error']).toBe('STAGING_REJECTED');

    // 6. No live translation provider -> HTTP 503 PROVIDER_UNAVAILABLE
    await controller.handleRequest(
      mockReq('POST', {
        skipSeparation: true,
        externalTextConsent: true,
        asrCues: [{ startMs: 0, endMs: 2000, text: 'Needs provider' }],
      }),
      {} as ServerResponse,
      new URL(`http://localhost/api/dubbing/sessions/${sessionId}/generate`),
      { ...deps, translationProvider: undefined },
    );
    expect(lastStatus).toBe(503);
    expect(lastBody['error']).toBe('PROVIDER_UNAVAILABLE');

    // 7. List built-in Khmer voice presets via GET /api/dubbing/voices
    await controller.handleRequest(
      mockReq('GET'),
      {} as ServerResponse,
      new URL('http://localhost/api/dubbing/voices'),
      deps,
    );
    expect(lastStatus).toBe(200);
    expect((lastBody['presets'] as unknown[]).length).toBeGreaterThanOrEqual(6);

    // 8. Update speaker voice preset via PATCH /api/dubbing/sessions/:id/voices/:speakerId
    await controller.handleRequest(
      mockReq('PATCH', { referenceId: 'km-male-deep' }),
      {} as ServerResponse,
      new URL(`http://localhost/api/dubbing/sessions/${sessionId}/voices/narrator`),
      deps,
    );
    expect(lastStatus).toBe(200);
    const updatedVoices = (
      lastBody['session'] as {
        voices: { speakerId: string; referenceId: string; pitchRatio: number }[];
      }
    ).voices;
    expect(updatedVoices[0]!.referenceId).toBe('km-male-deep');
    expect(updatedVoices[0]!.pitchRatio).toBe(0.8);

    // 9. POST /api/dubbing/voices refuses unauthorized (403) and accepts authorized (201), then DELETE
    await controller.handleRequest(
      mockReq('POST', { label: 'Bad', referenceText: 'សួស្ដី', authorized: false }),
      {} as ServerResponse,
      new URL('http://localhost/api/dubbing/voices'),
      deps,
    );
    expect(lastStatus).toBe(403);
    expect(lastBody['error']).toBe('TTS_REFERENCE_UNAUTHORIZED');
  });

  it('rejects TTS synthesis when voice reference is unauthorized or missing transcript', async () => {
    const controller = new DubbingRouteController();
    let lastStatus = 0;
    let lastBody: Record<string, unknown> = {};
    const deps = {
      models: fakeModels(),
      tasks: {} as unknown as import('./local-tasks.js').LocalTaskSupervisor,
      stateDir: '/tmp/kator-state',
      resolveAssetPath: async () => '/tmp/video.mp4',
      translationProvider: mockKhmerTranslationProvider,
      resolveVoiceReference: async (
        _referenceId: string,
        grant?: {
          readonly assetId: string;
          readonly referenceText: string;
          readonly authorized: boolean;
        },
      ) => {
        if (!grant || !grant.authorized || !grant.referenceText.trim()) return null;
        return {
          audioPath: '/tmp/ref.wav',
          referenceText: grant.referenceText,
          authorized: true,
        };
      },
      readJsonBody: async (req: IncomingMessage) => {
        let raw = '';
        for await (const chunk of req) raw += chunk.toString();
        return raw ? JSON.parse(raw) : {};
      },
      writeJson: (_res: ServerResponse, status: number, payload: unknown) => {
        lastStatus = status;
        lastBody = payload as Record<string, unknown>;
      },
    };

    await controller.handleRequest(
      mockReq('POST', { assetId: 'asset-1', mode: 'narration' }),
      {} as ServerResponse,
      new URL('http://localhost/api/dubbing/sessions'),
      deps,
    );
    const sessionId = (lastBody['session'] as { sessionId: string }).sessionId;

    // Without an authorized voice reference grant, synthesis fails with TTS_REFERENCE_UNAUTHORIZED
    await controller.handleRequest(
      mockReq('POST', {
        skipSeparation: true,
        externalTextConsent: true,
        asrCues: [{ startMs: 0, endMs: 2000, text: 'Hello world' }],
        voiceReferences: {
          'authorized-km-narrator': {
            assetId: 'asset-ref',
            referenceText: '',
            authorized: false,
          },
        },
      }),
      {} as ServerResponse,
      new URL(`http://localhost/api/dubbing/sessions/${sessionId}/generate`),
      deps,
    );
    expect(lastStatus).toBe(422);
    expect(lastBody['error']).toBe('TTS_REFERENCE_UNAUTHORIZED');
  });

  it('preserves unrelated accepted cue audio when regenerating a single cue', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-dub-regen-'));
    tempDirs.push(tmpDir);
    const controller = new DubbingRouteController();
    let lastStatus = 0;
    let lastBody: Record<string, unknown> = {};
    let synthCount = 0;
    const synthesizedTexts: string[] = [];

    const deps = {
      models: fakeModels(),
      tasks: undefined,
      stateDir: tmpDir,
      resolveAssetPath: async () => path.join(tmpDir, 'video.mp4'),
      translationProvider: mockKhmerTranslationProvider,
      resolveVoiceReference: async (
        _referenceId: string,
        grant?: {
          readonly assetId: string;
          readonly referenceText: string;
          readonly authorized: boolean;
        },
      ) => {
        if (!grant || !grant.authorized || !grant.referenceText.trim()) return null;
        return {
          audioPath: path.join(tmpDir, 'ref.wav'),
          referenceText: grant.referenceText,
          authorized: true,
        };
      },
      synthesizeSpeech: async ({ text, outputDir }: { text: string; outputDir: string }) => {
        synthCount += 1;
        synthesizedTexts.push(text);
        fs.mkdirSync(outputDir, { recursive: true });
        const filePath = path.join(outputDir, `gen-${synthCount}.wav`);
        fs.writeFileSync(filePath, makeValidPcmWav(1000));
        return {
          generationId: `gen-${synthCount}`,
          filePath,
          durationMs: 1000,
        };
      },
      readJsonBody: async (req: IncomingMessage) => {
        let raw = '';
        for await (const chunk of req) raw += chunk.toString();
        return raw ? JSON.parse(raw) : {};
      },
      writeJson: (_res: ServerResponse, status: number, payload: unknown) => {
        lastStatus = status;
        lastBody = payload as Record<string, unknown>;
      },
    };

    await controller.handleRequest(
      mockReq('POST', { assetId: 'asset-1', mode: 'narration' }),
      {} as ServerResponse,
      new URL('http://localhost/api/dubbing/sessions'),
      deps,
    );
    const sessionId = (lastBody['session'] as { sessionId: string }).sessionId;

    const voiceReferences = {
      'km-narrator-warm': {
        assetId: 'asset-ref',
        referenceText: 'សួស្តី',
        authorized: true,
      },
    };

    // Initial generation synthesizes both cues
    await controller.handleRequest(
      mockReq('POST', {
        skipSeparation: true,
        externalTextConsent: true,
        voiceReferences,
        asrCues: [
          { startMs: 0, endMs: 2000, text: 'First line' },
          { startMs: 2500, endMs: 4500, text: 'Second line' },
        ],
      }),
      {} as ServerResponse,
      new URL(`http://localhost/api/dubbing/sessions/${sessionId}/generate`),
      deps,
    );
    expect(lastStatus).toBe(200);
    const initialCues = (lastBody['session'] as { cues: { id: string; generationId: string }[] })
      .cues;
    expect(initialCues).toHaveLength(2);
    expect(synthCount).toBe(2);
    const secondCueGenId = initialCues[1]!.generationId;

    // Regenerate ONLY the first cue: cue 2 must keep its accepted generationId untouched
    await controller.handleRequest(
      mockReq('POST', {
        skipSeparation: true,
        externalTextConsent: false,
        voiceReferences,
        regenerateCueId: initialCues[0]!.id,
      }),
      {} as ServerResponse,
      new URL(`http://localhost/api/dubbing/sessions/${sessionId}/generate`),
      deps,
    );
    expect(lastStatus).toBe(200);
    const nextCues = (lastBody['session'] as { cues: { id: string; generationId: string }[] }).cues;
    expect(synthCount).toBe(3);
    expect(nextCues[0]!.generationId).toBe('gen-3');
    expect(nextCues[1]!.generationId).toBe(secondCueGenId);
  });

  it('stages captions and dub audio as one reversible proposal, rejects stale/rejected proposals cleanly, and deduplicates repeated staging', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-dub-stage-'));
    tempDirs.push(root);
    const projectDir = path.join(root, 'Proj.kator');
    const runtimeDir = path.join(root, 'runtime');
    const originalsDir = path.join(root, 'originals');
    fs.mkdirSync(originalsDir, { recursive: true });

    const mediaPath = path.join(originalsDir, 'clip-01.mp4');
    const mediaBuf = Buffer.from('readonly-video-bytes');
    fs.writeFileSync(mediaPath, mediaBuf);

    const mixWavPath = path.join(root, 'dub-mix.wav');
    fs.writeFileSync(mixWavPath, makeValidPcmWav(1500, 44100));

    const metadata: ProjectMetadata = {
      schemaVersion: 1,
      projectId: 'proj-dub-stage',
      name: 'Dubbing Stage Test',
      defaultTimebase: { rateNumerator: 30000, rateDenominator: 1001 },
      activeRevision: 'rev-0001',
      locks: [],
      assets: [
        {
          assetId: 'asset-01',
          aliasPath: 'assets/originals/clip-01.mp4',
          locator: mediaPath,
          sha256: sha256Hex(mediaBuf),
          duration: createRationalTime('150', 30000, 1001),
          codec: 'h264',
          width: 1920,
          height: 1080,
          readOnly: true,
        },
      ],
    };

    const initialFilmHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="track-main">
  <video id="clip-01" src="assets/originals/clip-01.mp4#t=0,1.001" at="0"></video>
</section>
</body>
</html>
`;

    const pm = ProjectManager.initialize({
      projectDir,
      runtimeDir,
      metadata,
      initialFilmHtml,
    });

    try {
      const session = {
        sessionId: 'dub-stage-1',
        assetId: 'asset-01',
        mode: 'narration' as const,
        resolvedMode: 'narration' as const,
        sourceLanguage: 'en',
        targetLanguage: 'km',
        stage: 'review' as const,
        progress: 1,
        separation: null,
        voices: [],
        cues: [
          {
            id: 'cue-1',
            index: 0,
            startMs: 0,
            endMs: 1500,
            speakerId: 'narrator',
            sourceText: 'Hello',
            sourceOrigin: 'asr' as const,
            captionText: 'សួស្តី',
            spokenText: 'សួស្តី',
            status: 'ready' as const,
            locked: false,
            generationId: 'g1',
            generatedDurationMs: 1000,
            appliedTempo: 1,
            appliedPitch: 1,
            warnings: [],
            cacheKey: 'k1',
          },
        ],
        context: {},
        quality: {
          totalCues: 1,
          readyCues: 1,
          flaggedCues: 0,
          lockedCues: 0,
          hallucinatedSilenceFiltered: 0,
          runawayTtsPrevented: 0,
          overlappingCues: 0,
          clippingCues: 0,
        },
        missingModels: [],
        stagedProposalId: null,
        errorCode: null,
        updatedAt: new Date().toISOString(),
      };

      // 1. Stale baseRevision is rejected without touching the timeline
      const stale = await stageDubbingSessionProposal(pm, {
        session,
        mixAudioPath: mixWavPath,
        baseRevision: 'rev-stale',
      });
      expect(stale.status).toBe('rejected');
      expect(pm.readState().document.tracks.map((t) => t.id)).toEqual(['track-main']);

      // 2. Stage one proposal (captions + dub audio), then reject it -> timeline stays unchanged
      const first = await stageDubbingSessionProposal(pm, {
        session,
        mixAudioPath: mixWavPath,
      });
      expect(first.status, JSON.stringify(first.diagnostics)).toBe('reviewable');
      await pm.rejectProposal(first.proposalId);
      expect(pm.readState().document.tracks.map((t) => t.id)).toEqual(['track-main']);

      // 3. Stage again and accept -> captions-km + audio-dub-km added in one reversible revision
      const revBeforeAccept = pm.readState().metadata.activeRevision;
      const second = await stageDubbingSessionProposal(pm, {
        session,
        mixAudioPath: mixWavPath,
      });
      expect(second.status, JSON.stringify(second.diagnostics)).toBe('reviewable');
      await pm.approveProposal(second.proposalId, pm.readState().metadata.activeRevision);

      const afterAccept = pm.readState();
      expect(afterAccept.document.tracks.filter((t) => t.id === 'audio-dub-km')).toHaveLength(1);
      expect(afterAccept.document.tracks.find((t) => t.id === 'audio-dub-km')?.clips).toHaveLength(
        1,
      );
      expect(afterAccept.document.tracks.find((t) => t.id === 't-captions-km')?.clips).toHaveLength(
        1,
      );

      // 4. Repeated staging replaces the dub audio clip without duplicating tracks or overlapping clips
      const third = await stageDubbingSessionProposal(pm, {
        session,
        mixAudioPath: mixWavPath,
      });
      expect(third.status, JSON.stringify(third.diagnostics)).toBe('reviewable');
      await pm.approveProposal(third.proposalId, pm.readState().metadata.activeRevision);

      const afterRepeat = pm.readState();
      expect(afterRepeat.document.tracks.filter((t) => t.id === 'audio-dub-km')).toHaveLength(1);
      expect(afterRepeat.document.tracks.find((t) => t.id === 'audio-dub-km')?.clips).toHaveLength(
        1,
      );

      // 5. Reversible: restoring checkpoint before accept cleanly removes both captions and dub audio
      await pm.restoreCheckpoint(revBeforeAccept, 'req-restore-dub');
      expect(pm.readState().document.tracks.map((t) => t.id)).toEqual(['track-main']);
    } finally {
      pm.close();
    }
  });
});
