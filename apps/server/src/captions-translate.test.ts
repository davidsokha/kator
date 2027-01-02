import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { buildCaptionTranslationPrompt, translateTimedCaptions } from './dubbing-translation.js';
import {
  MockProviderAdapter,
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  startLocalServer,
} from './index.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function startFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-cap-translate-'));
  tempDirs.push(root);
  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'proj-cap-tr',
    name: 'Caption Translate',
    defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
    activeRevision: 'rev-0001',
    locks: [],
    assets: [],
  };
  const pm = ProjectManager.initialize({
    projectDir: path.join(root, 'Cap.kator'),
    runtimeDir: path.join(root, 'runtime'),
    metadata,
    initialFilmHtml:
      '<!doctype html><html><head><meta name="viewport" content="width=1080, height=1920"></head><body><section id="v1"></section></body></html>',
  });
  const sm = new SessionManager(pm, { adapters: [new MockProviderAdapter()] });
  const cfg = createDefaultServerConfig(0, 'test-token-1234567890');
  const server = await startLocalServer(cfg, { projectManager: pm, sessionManager: sm });
  return { server, cfg, pm };
}

describe('caption translation endpoint', () => {
  it('shows each batch the lines before it, with their translation', async () => {
    const prompts: string[] = [];
    const cues = Array.from({ length: 27 }, (_, i) => ({
      id: `c${String(i)}`,
      durationMs: 2000,
      text: `Line ${String(i)}.`,
    }));
    const result = await translateTimedCaptions({
      targetLanguage: 'km',
      cues,
      sessionManager: {
        runTextTranslationTurn: async ({ prompt }) => {
          prompts.push(prompt);
          const input = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as { id: string }[];
          return {
            provider: 'codex',
            model: 'test',
            message: JSON.stringify({
              cues: input.map(({ id }) => ({ id, captionText: `km-${id}`, spokenText: 'x' })),
            }),
          } as Awaited<ReturnType<SessionManager['runTextTranslationTurn']>>;
        },
      },
    });
    expect(result.cues.map((cue) => cue.text)).toEqual(cues.map((cue) => `km-${cue.id}`));
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('{"source":"Line 21.","translation":"km-c21"}');
    expect(prompts[1]).toContain('{"source":"Line 24.","translation":"km-c24"}');
    expect(prompts[1]).not.toContain('Line 20.');
  });

  it('builds accurate prompts for Khmer and English targets', () => {
    const km = buildCaptionTranslationPrompt({
      sourceLanguage: 'en',
      targetLanguage: 'km',
      cues: [{ id: 'c1', durationMs: 2000, text: 'The king had three daughters.' }],
    });
    expect(km).toContain('from en to Khmer');
    expect(km).toContain('"id":"c1"');
    expect(km).toContain('curly braces or backslashes');
    expect(km).toContain('"maxChars":32');
    expect(km).toContain('a sentence often runs over several');
    expect(km).not.toContain('Lines just before these');

    const en = buildCaptionTranslationPrompt({
      sourceLanguage: 'km',
      targetLanguage: 'en',
      cues: [{ id: 'k1', durationMs: 1800, text: 'សួស្តីព្រះនាង' }],
    });
    expect(en).toContain('from km to English');
    expect(en).toContain('"id":"k1"');
  });

  it('requires consent and reports missing live translation provider cleanly', async () => {
    const { server, cfg, pm } = await startFixture();
    try {
      const url = `${server.url}/api/projects/proj-cap-tr/captions/translate`;
      const headers = {
        authorization: `Bearer ${cfg.capabilityToken}`,
        'content-type': 'application/json',
      };
      const noConsent = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          targetLanguage: 'km',
          cues: [{ id: 'c1', startMs: 0, endMs: 1500, text: 'Hello' }],
        }),
      });
      expect(noConsent.status).toBe(403);

      const badTarget = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          consentGranted: true,
          targetLanguage: 'fr',
          cues: [{ id: 'c1', startMs: 0, endMs: 1500, text: 'Hello' }],
        }),
      });
      expect(badTarget.status).toBe(400);

      const noProvider = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          consentGranted: true,
          targetLanguage: 'km',
          cues: [{ id: 'c1', startMs: 0, endMs: 1500, text: 'Hello' }],
        }),
      });
      expect(noProvider.status).toBe(503);
      expect(await noProvider.json()).toMatchObject({ error: 'NO_TRANSLATION_PROVIDER' });
      expect(createRationalTime('0', 30, 1).ticks).toBe('0');
    } finally {
      await server.close();
      pm.close();
    }
  });
});
