import os from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type { ProviderAdapter } from './agent/provider-adapter.js';
import { SessionManager } from './agent/session-manager.js';
import type { ProjectManager } from './project/project-manager.js';
import {
  buildDubbingTranslationPrompt,
  createSessionTranslationProvider,
  mockKhmerTranslationProvider,
  parseDubbingTranslationResponse,
  reconcileAsrAndOcrCues,
  translateDubbingCues,
} from './dubbing-translation.js';

describe('dubbing-translation', () => {
  it('filters hallucinated dialogue during drama silence (75-115s) and preserves silence', () => {
    const res = reconcileAsrAndOcrCues({
      asrCues: [
        { startMs: 71800, endMs: 74600, text: 'I will change the groom right now!' },
        // Hallucinated lines inside 75-115s silence window
        { startMs: 80000, endMs: 83000, text: 'Thank you for watching' },
        { startMs: 86000, endMs: 89000, text: 'Thank you for watching' },
        { startMs: 92000, endMs: 95000, text: 'Thank you for watching' },
        { startMs: 116200, endMs: 118450, text: 'Wanqing, what do we do?' },
      ],
      ocrCues: [],
      silenceIntervals: [{ startMs: 75000, endMs: 115000 }],
    });
    expect(res.hallucinatedSilenceFiltered).toBe(3);
    expect(res.cues).toHaveLength(2);
    expect(res.cues[0]!.startMs).toBe(71800);
    expect(res.cues[1]!.startMs).toBe(116200);
  });

  it('corrects wrong ASR names using burned-in Chinese OCR captions', () => {
    const res = reconcileAsrAndOcrCues({
      asrCues: [{ startMs: 24650, endMs: 26200, text: '江书白！', speakerId: 'f' }],
      ocrCues: [{ startMs: 24650, endMs: 26200, text: '江舒白！' }],
    });
    expect(res.detectedLanguage).toBe('zh');
    expect(res.cues).toHaveLength(1);
    expect(res.cues[0]!.sourceOrigin).toBe('reconciled');
    expect(res.cues[0]!.sourceText).toBe('江舒白！');
  });

  it('enforces explicit external text consent and applies glossary with mock provider', async () => {
    const reconciled = reconcileAsrAndOcrCues({
      asrCues: [{ startMs: 0, endMs: 2000, text: '江舒白', speakerId: 'f' }],
      ocrCues: [],
    });

    await expect(
      translateDubbingCues({
        cues: reconciled.cues,
        sourceLanguage: 'zh',
        targetLanguage: 'km',
        context: { glossary: [{ source: '江舒白', target: 'ជាំង ស៊ូប៉ៃ' }] },
        externalTextConsent: false,
        provider: mockKhmerTranslationProvider,
      }),
    ).rejects.toThrow('PROVIDER_CONSENT_REQUIRED');

    const translated = await translateDubbingCues({
      cues: reconciled.cues,
      sourceLanguage: 'zh',
      targetLanguage: 'km',
      context: { glossary: [{ source: '江舒白', target: 'ជាំង ស៊ូប៉ៃ' }] },
      externalTextConsent: true,
      provider: mockKhmerTranslationProvider,
    });
    expect(translated[0]!.captionText).toBe('[KM] ជាំង ស៊ូប៉ៃ');
    expect(translated[0]!.spokenText).toBe('ជាំង ស៊ូប៉ៃ');
  });

  it('builds context-aware prompt and parses fenced JSON responses cleanly', () => {
    const prompt = buildDubbingTranslationPrompt({
      sourceLanguage: 'zh',
      targetLanguage: 'km',
      context: {
        title: 'Wedding Drama',
        genre: 'melodrama',
        relationships: 'Bride and groom',
        sceneNotes: 'Tense confrontation before wedding',
        glossary: [{ source: '江舒白', target: 'ជាំង ស៊ូប៉ៃ', note: 'groom' }],
      },
      cues: [{ id: 'c1', speakerId: 'f', durationMs: 1800, sourceText: '江舒白！' }],
    });
    expect(prompt).toContain('Wedding Drama');
    expect(prompt).toContain('江舒白 -> ជាំង ស៊ូប៉ៃ (groom)');
    expect(prompt).toContain('"durationMs":1800');

    const parsed = parseDubbingTranslationResponse(
      '```json\n{"cues":[{"id":"c1","captionText":"ជាំង ស៊ូប៉ៃ!","spokenText":"ជាំង ស៊ូប៉ៃ!"}]}\n```',
      ['c1'],
    );
    expect(parsed).toEqual([{ id: 'c1', captionText: 'ជាំង ស៊ូប៉ៃ!', spokenText: 'ជាំង ស៊ូប៉ៃ!' }]);

    expect(() => parseDubbingTranslationResponse('not json at all', ['c1'])).toThrow(
      'TRANSLATION_INVALID_RESPONSE',
    );
  });

  it('runs a hermetic codex translation turn via AgentSessionManager and refuses tools / unconsented / mock-only', async () => {
    let capturedPrompt = '';
    let toolError: unknown = null;
    const codexStub: ProviderAdapter = {
      kind: 'codex',
      async runTurn(input) {
        capturedPrompt = input.prompt;
        // Attempt a tool call inside translation turn -> must be refused with PERMISSION_DENIED
        try {
          await input.callTool('get_project_summary', {});
        } catch (err) {
          toolError = err;
        }
        return {
          threadId: 'stub-codex-1',
          message: JSON.stringify({
            cues: [
              {
                id: 'dub-cue-1',
                captionText: 'ជាំង ស៊ូប៉ៃ!|ឈប់ភ្លាម!',
                spokenText: 'ជាំង ស៊ូប៉ៃ ឈប់ភ្លាម!',
              },
            ],
          }),
          usage: {
            available: false,
            inputTokens: null,
            outputTokens: null,
            estimatedCostUsd: null,
            latencyMs: 1,
          },
        };
      },
    };

    const fakePm = {
      runtimeDir: os.tmpdir(),
      setProposalTransitionListener: () => undefined,
      readState: () => ({ metadata: { projectId: 'proj-test' } }),
      store: { listSessions: () => [] },
    } as unknown as ProjectManager;
    const manager = new SessionManager(fakePm, {
      adapters: [codexStub],
      policy: {
        allowLiveExecution: true,
      },
    });
    expect(manager.hasLiveTranslationProvider()).toBe(true);

    const reconciled = reconcileAsrAndOcrCues({
      asrCues: [{ startMs: 0, endMs: 2000, text: '江舒白，停下！', speakerId: 'f' }],
      ocrCues: [],
    });

    const provider = createSessionTranslationProvider(manager);
    const translated = await translateDubbingCues({
      cues: reconciled.cues,
      sourceLanguage: 'zh',
      targetLanguage: 'km',
      context: { glossary: [{ source: '江舒白', target: 'ជាំង ស៊ូប៉ៃ' }] },
      externalTextConsent: true,
      provider,
    });

    expect(capturedPrompt).toContain('ជាំង ស៊ូប៉ៃ');
    expect(toolError).toBeTruthy();
    expect(translated[0]!.captionText).toBe('ជាំង ស៊ូប៉ៃ!|ឈប់ភ្លាម!');
    expect(translated[0]!.spokenText).toBe('ជាំង ស៊ូប៉ៃ ឈប់ភ្លាម!');

    // Negative: allowLiveExecution: false or mock-only -> hasLiveTranslationProvider() is false
    const mockOnlyManager = new SessionManager(fakePm, {
      adapters: [{ kind: 'mock', runTurn: vi.fn() }],
      policy: {
        allowLiveExecution: false,
      },
    });
    expect(mockOnlyManager.hasLiveTranslationProvider()).toBe(false);
  });
});
