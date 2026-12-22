import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { rationalTimeToSeconds } from '@kator/core';
import { acquireAsrTranscript } from './asr-acquisition.js';
import { LocalModelManager } from './local-models.js';
import { LocalTaskSupervisor } from './local-tasks.js';
import { sourceKeyFor, TranscriptStore } from './subtitle-acquisition.js';

const locator = process.env['KATOR_KRAMA_SMOKE_MEDIA'];
it.skipIf(!locator)(
  'transcribes a local Khmer speech range and reloads the reviewed-source draft',
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-krama-smoke-'));
    // KATOR_KRAMA_SMOKE_MODELS: a models folder with a managed krama-km install (native worker).
    const modelsDir = process.env['KATOR_KRAMA_SMOKE_MODELS'] || path.join(root, 'models');
    const models = new LocalModelManager({ modelsDir });
    const tasks = new LocalTaskSupervisor({
      taskDir: path.join(root, 'tasks'),
      kramaRoot: models.directoryFor('krama-km'),
    });
    const cacheDir = path.join(root, 'transcripts');
    const store = new TranscriptStore({ cacheDir });
    const seen = new Set<number>();
    const watch = setInterval(() => {
      for (const task of tasks.list().tasks) if (task.progress !== null) seen.add(task.progress);
    }, 20);
    try {
      expect(tasks.kramaAvailable()).toBe(true);
      const hash = createHash('sha256');
      for await (const bytes of fs.createReadStream(locator!)) hash.update(bytes);
      const { transcript } = await acquireAsrTranscript({
        asset: { assetId: 'asset-1', locator: locator!, sha256: hash.digest('hex') },
        durationSeconds: null,
        range: { startMs: 2000, endMs: 11000 },
        mode: 'accurate',
        language: 'km',
        models,
        tasks,
        commit: (t) =>
          store.put({ transcript: t, sourceKey: sourceKeyFor(t.origin, null), locator: null })
            .transcript,
      });
      // The worker reports measured progress between extraction (0.35) and result checks (0.9).
      expect([...seen].some((value) => value > 0.35 && value < 0.9)).toBe(true);
      const restored = new TranscriptStore({ cacheDir }).get(transcript.transcriptId)?.transcript;
      expect(restored?.origin.kind).toBe('asr');
      if (restored?.origin.kind !== 'asr') throw new Error('missing draft');
      expect(restored.origin.model.id).toBe('krama-km');
      expect(restored.cues.length).toBeGreaterThan(0);
      let last = 2;
      for (const cue of restored.cues) {
        const start = rationalTimeToSeconds(cue.start),
          end = rationalTimeToSeconds(cue.end);
        expect(start).toBeGreaterThanOrEqual(last);
        expect(end).toBeGreaterThan(start);
        expect(end).toBeLessThanOrEqual(11);
        last = end;
      }
      expect(restored.cues.some((c) => /[ក-៿]/u.test(c.text))).toBe(true);
    } finally {
      clearInterval(watch);
      await tasks.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  120000,
);
