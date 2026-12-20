import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createDubbingSession } from './dubbing-session.js';
import { dubbingScope, saveDub, restoreDub, type DubbingRecord } from './dubbing-checkpoint.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-dub-restart-'));
  roots.push(root);
  const scope = dubbingScope('project', 'clip', 'original');
  const record: DubbingRecord = {
    session: {
      ...createDubbingSession({ assetId: 'clip', mode: 'dialogue' }),
      stage: 'extracting_cues',
      activity: 'ocr',
    },
    scope,
    dialoguePath: null,
    meBedPath: null,
    mixAudioPath: null,
    abortController: null,
    cueAudioPaths: new Map(),
    asr: { mode: 'accurate', cues: [{ startMs: 0, endMs: 1000, text: 'line' }] },
  };
  return { root, scope, record };
}

it('recovers interrupted work as paused and isolates projects and source files', () => {
  const { root, scope, record } = setup();
  saveDub(root, record);
  expect(restoreDub(root, scope, 'clip')).toMatchObject({
    session: {
      stage: 'failed',
      mode: 'dialogue',
      failedStep: 'extracting_cues',
      errorCode: 'DUBBING_INTERRUPTED',
    },
    asr: record.asr,
    abortController: null,
  });
  expect(restoreDub(root, dubbingScope('other', 'clip', 'original'), 'clip')).toBeNull();
  expect(restoreDub(root, dubbingScope('project', 'clip', 'changed'), 'clip')).toBeNull();
  record.session = { ...record.session, stage: 'translating' };
  saveDub(root, record);
  expect(restoreDub(root, scope, 'clip')?.session.failedStep).toBe('translating');
});

it('refuses damaged or path-traversing checkpoint data without overwriting it', () => {
  const { root, scope, record } = setup();
  saveDub(root, record);
  const file = path.join(root, 'dubbing', 'checkpoints', scope + '.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.session.sessionId = '../outside';
  for (const value of [JSON.stringify(data), '{']) {
    fs.writeFileSync(file, value);
    expect(() => restoreDub(root, scope, 'clip')).toThrow('DUBBING_CHECKPOINT_INVALID');
    expect(fs.readFileSync(file, 'utf8')).toBe(value);
  }
});
