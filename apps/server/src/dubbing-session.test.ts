import { describe, expect, it } from 'vitest';
import { LOCAL_MODEL_INVENTORY } from '@kator/contracts';
import type { LocalModelManager } from './local-models.js';
import {
  createDubbingSession,
  inspectMissingDubbingModels,
  updateDubbingCueInSession,
} from './dubbing-session.js';

function fakeModels(installedIds: readonly string[]): LocalModelManager {
  return {
    list: async () => ({
      models: LOCAL_MODEL_INVENTORY.map((pkg) => ({
        package: pkg,
        state: installedIds.includes(pkg.id) ? 'installed' : 'not-installed',
        owned: installedIds.includes(pkg.id),
        directory: '/models',
        installedBytes: installedIds.includes(pkg.id) ? pkg.totalBytes : 0,
        verifiedAt: null,
        problem: null,
      })),
      storage: { rootDirectory: '/models', usedBytes: 0, freeBytes: 10_000_000_000 },
    }),
  } as unknown as LocalModelManager;
}

describe('dubbing-session', () => {
  it('accepts VoxCPM2 without requiring VoxPocket', async () => {
    const missing = await inspectMissingDubbingModels(
      fakeModels(['voxcpm2', 'htdemucs', 'whisper-large-v3-turbo']),
      'narration',
    );
    expect(missing.filter((m) => m.required)).toEqual([]);
  });
  it('lists missing models with exact sizes and reasons', async () => {
    const missing = await inspectMissingDubbingModels(fakeModels(['voxpocket-v6.3']), 'dialogue');
    const ids = missing.map((m) => m.id);
    expect(ids).toContain('htdemucs');
    expect(ids).toContain('whisper-large-v3-turbo');
    expect(ids).toContain('pyannote-campplus');
    expect(ids).not.toContain('voxpocket-v6.3');
    expect(missing.find((m) => m.id === 'htdemucs')!.totalBytes).toBe(316_446_953);
  });

  it('invalidates cache only for edited cue while preserving unaffected cues', () => {
    const base = createDubbingSession({ assetId: 'asset-1', mode: 'narration' });
    const session = {
      ...base,
      cues: [
        {
          id: 'c1',
          index: 0,
          startMs: 0,
          endMs: 2000,
          speakerId: 'narrator',
          sourceText: 'Hello',
          sourceOrigin: 'asr' as const,
          captionText: 'សួស្ដី',
          spokenText: 'សួស្ដី',
          status: 'ready' as const,
          locked: false,
          generationId: 'g1',
          generatedDurationMs: 1200,
          appliedTempo: 1,
          appliedPitch: 1,
          warnings: [],
          cacheKey: 'key-1',
        },
        {
          id: 'c2',
          index: 1,
          startMs: 2500,
          endMs: 4500,
          speakerId: 'narrator',
          sourceText: 'World',
          sourceOrigin: 'asr' as const,
          captionText: 'ពិភពលោក',
          spokenText: 'ពិភពលោក',
          status: 'ready' as const,
          locked: false,
          generationId: 'g2',
          generatedDurationMs: 1300,
          appliedTempo: 1,
          appliedPitch: 1,
          warnings: [],
          cacheKey: 'key-2',
        },
      ],
    };

    const updated = updateDubbingCueInSession(session, 'c1', { spokenText: 'សួស្ដីអ្នកទាំងអស់គ្នា' });
    expect(updated.cues[0]!.cacheKey).toBeNull();
    expect(updated.cues[0]!.status).toBe('needs_review');
    expect(updated.cues[1]!.cacheKey).toBe('key-2');
    expect(updated.cues[1]!.status).toBe('ready');
  });
});
