import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { LOCAL_MODEL_INVENTORY } from '@kator/contracts';
import type { LocalModelManager } from './local-models.js';
import { DubbingRouteController } from './dubbing-routes.js';
import { mockKhmerTranslationProvider } from './dubbing-translation.js';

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
});
