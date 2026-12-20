import { buildNativeTurnResult } from './agent/cli-runner.js';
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
  rephraseOverflowingCues,
  translateDubbingCues,
} from './dubbing-translation.js';

describe('dubbing-translation', () => {
  it('preserves 46 translated cues beyond the chat preview limit', () => {
    const cues = Array.from({ length: 46 }, (_, i) => ({
      id: 'dub-cue-' + i,
      captionText: 'មានព្រះនាងបីអង្គ',
      spokenText: 'មានព្រះនាងបីអង្គ',
    }));
    const input = {
      message: JSON.stringify({ cues }),
      providerSessionRef: 'test',
      state: { toolCalls: 0 },
      exitCode: 0,
      latencyMs: 1,
      inputTokens: null,
      outputTokens: null,
      resumable: false,
    };
    expect(buildNativeTurnResult(input).message).toHaveLength(2000);
    const reply = buildNativeTurnResult({ ...input, translationOnly: true });
    expect(
      parseDubbingTranslationResponse(
        reply.message,
        cues.map((c) => c.id),
      ),
    ).toEqual(cues);
    expect(() => parseDubbingTranslationResponse(reply.message, ['dub-cue-0'])).toThrow(
      'TRANSLATION_INVALID_RESPONSE',
    );
  });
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
    expect(prompt).toContain('"targetSpokenChars":13');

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
    let capturedEffort: string | undefined;
    let capturedModel: string | undefined;
    let toolError: unknown = null;
    const codexStub: ProviderAdapter = {
      kind: 'codex',
      async runTurn(input) {
        expect(input.translationOnly).toBe(true);
        capturedPrompt = input.prompt;
        capturedModel = input.model;
        capturedEffort = input.reasoningEffort;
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
      providerCatalog: [
        {
          provider: 'codex',
          models: ['default', 'chosen'].map((id) => ({ id, label: id, reasoningEfforts: [] })),
        },
      ],
      policy: {
        allowLiveExecution: true,
      },
    });
    expect(manager.hasLiveTranslationProvider()).toBe(true);

    const reconciled = reconcileAsrAndOcrCues({
      asrCues: [{ startMs: 0, endMs: 2000, text: '江舒白，停下！', speakerId: 'f' }],
      ocrCues: [],
    });

    const provider = createSessionTranslationProvider(manager, {
      provider: 'codex',
      model: 'chosen',
      reasoningEffort: 'high',
    });
    const translated = await translateDubbingCues({
      cues: reconciled.cues,
      sourceLanguage: 'zh',
      targetLanguage: 'km',
      context: { glossary: [{ source: '江舒白', target: 'ជាំង ស៊ូប៉ៃ' }] },
      externalTextConsent: true,
      provider,
    });

    expect(capturedModel).toBe('chosen');
    expect(capturedEffort).toBe('high');
    await expect(
      manager.runTextTranslationTurn({
        prompt: 'test',
        consentGranted: true,
        provider: 'codex',
        model: '--unsafe',
      }),
    ).rejects.toThrow(/Translation model unavailable/);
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

  it('rephrases ONLY unlocked flagged_duration cues while preserving ready and locked cues', async () => {
    const cues = reconcileAsrAndOcrCues({
      asrCues: [
        { startMs: 0, endMs: 2000, text: 'Line one', speakerId: 'narrator' },
        { startMs: 2100, endMs: 4100, text: 'Line two is way too long', speakerId: 'narrator' },
        { startMs: 4200, endMs: 6200, text: 'Line three is locked', speakerId: 'narrator' },
      ],
      ocrCues: [],
    }).cues.map((c, idx) =>
      idx === 0
        ? {
            ...c,
            captionText: 'បន្ទាត់ទី១',
            spokenText: 'បន្ទាត់ទី១',
            status: 'ready' as const,
            generatedDurationMs: 1400,
            cacheKey: 'keep-1',
          }
        : idx === 1
          ? {
              ...c,
              captionText: 'បន្ទាត់ទី២វែងពេក',
              spokenText: 'បន្ទាត់ទី២វែងពេកសម្រាប់ពេលខ្លីនេះ',
              status: 'flagged_duration' as const,
              generatedDurationMs: 3600,
              cacheKey: 'old-2',
            }
          : {
              ...c,
              captionText: 'បន្ទាត់ទី៣',
              spokenText: 'បន្ទាត់ទី៣វែងតែជាប់សោ',
              status: 'flagged_duration' as const,
              locked: true,
              generatedDurationMs: 3600,
              cacheKey: 'keep-3',
            },
    );

    let capturedMode: string | undefined;
    let capturedIds: string[] = [];
    let capturedPrompt = '';

    const result = await rephraseOverflowingCues({
      cues,
      sourceLanguage: 'en',
      targetLanguage: 'km',
      context: {},
      externalTextConsent: true,
      provider: async (req) => {
        capturedMode = req.mode;
        capturedIds = req.cues.map((c) => c.id);
        capturedPrompt = buildDubbingTranslationPrompt(req);
        return req.cues.map((c) => ({
          id: c.id,
          captionText: c.currentCaptionText ?? c.sourceText,
          spokenText: 'បន្ទាត់ទី២ខ្លី',
        }));
      },
    });

    expect(capturedMode).toBe('rephrase_overflow');
    expect(capturedIds).toEqual(['dub-cue-2']);
    expect(capturedPrompt).toContain('"actualDurationMs":3600');
    expect(capturedPrompt).toContain('Shorten ONLY the overflowing spoken');
    expect(result.rephrasedIds).toEqual(['dub-cue-2']);
    expect(result.cues[0]!.cacheKey).toBe('keep-1');
    expect(result.cues[0]!.status).toBe('ready');
    expect(result.cues[1]!.spokenText).toBe('បន្ទាត់ទី២ខ្លី');
    expect(result.cues[1]!.cacheKey).toBeNull();
    expect(result.cues[1]!.status).toBe('needs_review');
    expect(result.cues[2]!.cacheKey).toBe('keep-3');
    expect(result.cues[2]!.locked).toBe(true);
  });
});
