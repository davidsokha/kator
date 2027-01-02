import type {
  DubbingContext,
  DubbingCue,
  DubbingMode,
  ProviderKind,
  TranslationProviderKind,
} from '@kator/contracts';
import type { SessionManager } from './agent/session-manager.js';
import { computeCueBudgetMs } from './dubbing-tts.js';

export interface TimedTextCue {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly speakerId?: string | undefined;
  readonly confidence?: number | undefined;
}

export interface SilenceInterval {
  readonly startMs: number;
  readonly endMs: number;
}

export interface ReconcileResult {
  readonly cues: readonly DubbingCue[];
  readonly hallucinatedSilenceFiltered: number;
  readonly detectedLanguage: string;
  readonly resolvedMode: 'narration' | 'dialogue';
}

export interface TranslationProviderRequest {
  readonly onTextDelta?: ((length: number) => void) | undefined;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly context: DubbingContext;
  readonly signal?: AbortSignal | undefined;
  readonly mode?: 'translate' | 'rephrase_overflow' | undefined;
  readonly cues: readonly {
    readonly id: string;
    readonly speakerId: string;
    readonly durationMs: number;
    readonly sourceText: string;
    readonly currentSpokenText?: string | undefined;
    readonly currentCaptionText?: string | undefined;
    readonly actualDurationMs?: number | undefined;
  }[];
}

export interface TranslationProviderCue {
  readonly id: string;
  readonly captionText: string;
  readonly spokenText: string;
}

export type TranslationProvider = (
  request: TranslationProviderRequest,
) => Promise<readonly TranslationProviderCue[]>;

export function detectSourceLanguage(texts: readonly string[]): string {
  const joined = texts.join(' ');
  const cjk = (joined.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const khmer = (joined.match(/[\u1780-\u17ff]/g) ?? []).length;
  const latin = (joined.match(/[A-Za-z]/g) ?? []).length;
  const total = cjk + khmer + latin;
  if (total === 0) return 'unknown';
  if (cjk / total >= 0.25) return 'zh';
  if (khmer / total >= 0.25) return 'km';
  if (latin / total >= 0.4) return 'en';
  return 'unknown';
}

function isInsideSilence(
  cue: Pick<TimedTextCue, 'startMs' | 'endMs'>,
  silences: readonly SilenceInterval[],
): boolean {
  const mid = (cue.startMs + cue.endMs) / 2;
  return silences.some((s) => mid >= s.startMs && mid <= s.endMs);
}

function overlapMs(a: TimedTextCue, b: TimedTextCue): number {
  return Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs));
}

function normalizeForRepeatCheck(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, '')
    .trim();
}

/**
 * Reconciles ASR cues with burned-in OCR captions while preserving silence:
 * 1. Drops ASR cues that fall inside verified silence intervals (prevents hallucinated dialogue in silence).
 * 2. Drops consecutive repeated ASR hallucinations (>= 3 identical normalized lines in a row without OCR support).
 * 3. When OCR overlaps ASR, prefers OCR text (corrects proper names in Chinese dramas) while keeping clean timing.
 * 4. Enforces strictly non-overlapping cue intervals.
 */
export function reconcileAsrAndOcrCues(input: {
  readonly asrCues: readonly TimedTextCue[];
  readonly ocrCues: readonly TimedTextCue[];
  readonly silenceIntervals?: readonly SilenceInterval[] | undefined;
  readonly mode?: DubbingMode | undefined;
}): ReconcileResult {
  const silences = input.silenceIntervals ?? [];
  let hallucinatedSilenceFiltered = 0;

  // Step 1: Filter ASR hallucinations in silence and consecutive repetition loops
  const filteredAsr: TimedTextCue[] = [];
  let repeatCount = 0;
  let lastNorm = '';

  for (const cue of input.asrCues) {
    const trimmed = cue.text.trim();
    if (!trimmed) continue;

    const hasOcrSupport = input.ocrCues.some((o) => overlapMs(cue, o) > 150);
    if (!hasOcrSupport && isInsideSilence(cue, silences)) {
      hallucinatedSilenceFiltered += 1;
      continue;
    }

    const norm = normalizeForRepeatCheck(trimmed);
    if (norm && norm === lastNorm) {
      repeatCount += 1;
    } else {
      lastNorm = norm;
      repeatCount = 1;
    }

    if (!hasOcrSupport && repeatCount >= 3) {
      hallucinatedSilenceFiltered += 1;
      continue;
    }

    filteredAsr.push({ ...cue, text: trimmed });
  }

  // Step 2: Reconcile ASR with OCR (prefer OCR text for overlapping cues to fix names)
  const usedOcr = new Set<number>();
  const merged: Array<{
    startMs: number;
    endMs: number;
    speakerId: string;
    sourceText: string;
    sourceOrigin: 'asr' | 'ocr' | 'reconciled';
  }> = [];

  for (const asr of filteredAsr) {
    let bestIdx = -1;
    let bestOverlap = 0;
    for (let j = 0; j < input.ocrCues.length; j++) {
      if (usedOcr.has(j)) continue;
      const ov = overlapMs(asr, input.ocrCues[j]!);
      if (ov > bestOverlap) {
        bestOverlap = ov;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0 && bestOverlap >= 150) {
      usedOcr.add(bestIdx);
      const ocr = input.ocrCues[bestIdx]!;
      merged.push({
        startMs: Math.min(asr.startMs, ocr.startMs),
        endMs: Math.max(asr.endMs, ocr.endMs),
        speakerId: asr.speakerId ?? 'narrator',
        sourceText: ocr.text.trim() || asr.text,
        sourceOrigin: 'reconciled',
      });
    } else {
      merged.push({
        startMs: asr.startMs,
        endMs: asr.endMs,
        speakerId: asr.speakerId ?? 'narrator',
        sourceText: asr.text,
        sourceOrigin: 'asr',
      });
    }
  }

  // Add remaining OCR cues that ASR missed
  for (let j = 0; j < input.ocrCues.length; j++) {
    if (usedOcr.has(j)) continue;
    const ocr = input.ocrCues[j]!;
    const trimmed = ocr.text.trim();
    if (!trimmed) continue;
    merged.push({
      startMs: ocr.startMs,
      endMs: ocr.endMs,
      speakerId: ocr.speakerId ?? 'narrator',
      sourceText: trimmed,
      sourceOrigin: 'ocr',
    });
  }

  merged.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  // Step 3: Enforce non-overlapping readable subtitle intervals (minimum 40 ms gap)
  for (let i = 0; i < merged.length - 1; i++) {
    const cur = merged[i]!;
    const next = merged[i + 1]!;
    if (cur.endMs > next.startMs - 40) {
      cur.endMs = Math.max(cur.startMs + 200, next.startMs - 40);
      if (next.startMs < cur.endMs + 40) {
        next.startMs = cur.endMs + 40;
        if (next.endMs <= next.startMs) next.endMs = next.startMs + 200;
      }
    }
  }

  const distinctSpeakers = new Set(merged.map((m) => m.speakerId));
  const resolvedMode: 'narration' | 'dialogue' =
    input.mode === 'narration'
      ? 'narration'
      : input.mode === 'dialogue'
        ? 'dialogue'
        : distinctSpeakers.size > 1
          ? 'dialogue'
          : 'narration';

  const cues: DubbingCue[] = merged.map((item, idx) => ({
    id: `dub-cue-${idx + 1}`,
    index: idx,
    startMs: Math.round(item.startMs),
    endMs: Math.round(item.endMs),
    speakerId: resolvedMode === 'narration' ? 'narrator' : item.speakerId,
    sourceText: item.sourceText,
    sourceOrigin: item.sourceOrigin,
    captionText: '',
    spokenText: '',
    status: 'pending',
    locked: false,
    generationId: null,
    generatedDurationMs: null,
    appliedTempo: null,
    appliedPitch: null,
    warnings: [],
    cacheKey: null,
  }));

  return {
    cues,
    hallucinatedSilenceFiltered,
    detectedLanguage: detectSourceLanguage(cues.map((c) => c.sourceText)),
    resolvedMode,
  };
}

/**
 * Context-aware Khmer translation with explicit external-text consent gating.
 * Produces separate `captionText` (readable Khmer subtitle) and `spokenText` (natural spoken Khmer).
 * Respects `locked` cues.
 */
export async function translateDubbingCues(input: {
  readonly cues: readonly DubbingCue[];
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly context: DubbingContext;
  readonly externalTextConsent: boolean;
  readonly provider: TranslationProvider;
  readonly totalDurationMs?: number | undefined;
  readonly onTextDelta?: ((length: number) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<readonly DubbingCue[]> {
  if (!input.externalTextConsent) {
    throw new Error('PROVIDER_CONSENT_REQUIRED');
  }

  const unlockedWithIdx = input.cues
    .map((cue, index) => ({ cue, index }))
    .filter(({ cue }) => !cue.locked && (!cue.captionText.trim() || !cue.spokenText.trim()));
  if (unlockedWithIdx.length === 0) return input.cues;

  const translated = await input.provider({
    mode: 'translate',
    onTextDelta: input.onTextDelta,
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    context: input.context,
    signal: input.signal,
    cues: unlockedWithIdx.map(({ cue, index }) => ({
      id: cue.id,
      speakerId: cue.speakerId,
      durationMs: computeCueBudgetMs(input.cues, index, input.totalDurationMs),
      sourceText: cue.sourceText,
    })),
  });

  const byId = new Map(translated.map((t) => [t.id, t]));
  if (
    byId.size !== translated.length ||
    translated.length !== unlockedWithIdx.length ||
    unlockedWithIdx.some(({ cue }) => !byId.get(cue.id)?.captionText.trim())
  )
    throw new Error('TRANSLATION_INVALID_RESPONSE');
  return input.cues.map((cue) => {
    if (cue.locked || (cue.captionText.trim() && cue.spokenText.trim())) return cue;
    const hit = byId.get(cue.id);
    if (!hit) return cue;
    return {
      ...cue,
      captionText: hit.captionText.trim(),
      spokenText: hit.spokenText.trim() || hit.captionText.replace(/\|/g, ' ').trim(),
      status: 'needs_review',
    };
  });
}

/**
 * Targeted rephrase pass for ONLY unlocked cues whose synthesized audio overflowed their
 * available speaking window (`flagged_duration`). Ready and locked cues are preserved untouched
 * so their cached audio is never regenerated.
 */
export async function rephraseOverflowingCues(input: {
  readonly cues: readonly DubbingCue[];
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly context: DubbingContext;
  readonly externalTextConsent: boolean;
  readonly provider: TranslationProvider;
  readonly totalDurationMs?: number | undefined;
  readonly onTextDelta?: ((length: number) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<{ readonly cues: readonly DubbingCue[]; readonly rephrasedIds: readonly string[] }> {
  if (!input.externalTextConsent) {
    throw new Error('PROVIDER_CONSENT_REQUIRED');
  }

  const overflowing = input.cues
    .map((cue, index) => ({ cue, index }))
    .filter(
      ({ cue }) =>
        !cue.locked &&
        cue.status === 'flagged_duration' &&
        cue.generatedDurationMs !== null &&
        cue.spokenText.trim().length > 0,
    );

  if (overflowing.length === 0) {
    return { cues: input.cues, rephrasedIds: [] };
  }

  const rephrased = await input.provider({
    mode: 'rephrase_overflow',
    onTextDelta: input.onTextDelta,
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    context: input.context,
    signal: input.signal,
    cues: overflowing.map(({ cue, index }) => ({
      id: cue.id,
      speakerId: cue.speakerId,
      durationMs: computeCueBudgetMs(input.cues, index, input.totalDurationMs),
      sourceText: cue.sourceText,
      currentSpokenText: cue.spokenText,
      currentCaptionText: cue.captionText,
      actualDurationMs: cue.generatedDurationMs ?? undefined,
    })),
  });

  const byId = new Map(rephrased.map((t) => [t.id, t]));
  const rephrasedIds: string[] = [];
  const nextCues = input.cues.map((cue) => {
    if (cue.locked || cue.status !== 'flagged_duration') return cue;
    const hit = byId.get(cue.id);
    if (!hit) return cue;
    const nextSpoken = hit.spokenText.trim();
    if (!nextSpoken || nextSpoken === cue.spokenText.trim()) return cue;
    rephrasedIds.push(cue.id);
    return {
      ...cue,
      captionText: hit.captionText.trim() || cue.captionText,
      spokenText: nextSpoken,
      status: 'needs_review' as const,
      cacheKey: null,
    };
  });

  return { cues: nextCues, rephrasedIds };
}

function estimateTargetSpokenChars(durationMs: number): number {
  // Natural spoken Khmer averages ~7.5 non-space characters per second in VoxPocket.
  return Math.max(4, Math.floor((durationMs / 1000) * 7.5));
}

/** Source lines mostly come from speech recognition. */
const MISHEARD_SOURCE =
  'A source word that makes no sense there was probably misheard by a speech recognizer: translate what was most likely said.';

/**
 * Builds a compact, context-aware translation prompt requesting strict JSON with separate
 * readable subtitles (`captionText`) and natural spoken dialogue (`spokenText`).
 */
export function buildDubbingTranslationPrompt(request: TranslationProviderRequest): string {
  const ctxLines: string[] = [];
  if (request.context.title) ctxLines.push(`Title: ${request.context.title}`);
  if (request.context.genre) ctxLines.push(`Genre/Tone: ${request.context.genre}`);
  if (request.context.relationships) {
    ctxLines.push(`Character relationships: ${request.context.relationships}`);
  }
  if (request.context.sceneNotes) ctxLines.push(`Scene context: ${request.context.sceneNotes}`);
  if (request.context.glossary && request.context.glossary.length > 0) {
    const entries = request.context.glossary
      .map((g) => `${g.source} -> ${g.target}${g.note ? ` (${g.note})` : ''}`)
      .join('; ');
    ctxLines.push(`Glossary (use these exact names/terms): ${entries}`);
  }

  if (request.mode === 'rephrase_overflow') {
    const payload = request.cues.map((c) => {
      const currentChars = Math.max(1, (c.currentSpokenText ?? '').replace(/\s+/g, '').length);
      const ratio =
        c.actualDurationMs && c.actualDurationMs > 0
          ? Math.min(0.95, Math.max(0.35, c.durationMs / c.actualDurationMs))
          : 0.75;
      const targetSpokenChars = Math.max(4, Math.floor(currentChars * ratio * 0.92));
      return {
        id: c.id,
        speakerId: c.speakerId,
        budgetMs: c.durationMs,
        actualDurationMs: c.actualDurationMs,
        targetSpokenChars,
        sourceText: c.sourceText,
        currentCaptionText: c.currentCaptionText,
        currentSpokenText: c.currentSpokenText,
      };
    });

    return [
      `Shorten ONLY the overflowing spoken ${request.targetLanguage} lines below so each fits comfortably within budgetMs at natural speaking speed.`,
      'Return every input id exactly once, unchanged. Never combine, omit or renumber cues.',
      'For each cue:',
      '- "captionText": keep the subtitle accurate and readable (preserve or tighten currentCaptionText).',
      '- "spokenText": rephrase currentSpokenText into tighter, natural conversational spoken Khmer around targetSpokenChars characters, cutting filler words while preserving core meaning, tone, and character names.',
      'Do not call any tools.',
      ...(ctxLines.length > 0 ? ['Context:', ...ctxLines] : []),
      'Return ONLY valid JSON matching this exact schema:',
      '{"cues":[{"id":"...","captionText":"...","spokenText":"..."}]}',
      'Overflowing cues:',
      JSON.stringify(payload),
    ].join('\n');
  }

  const payload = request.cues.map((c) => ({
    id: c.id,
    speakerId: c.speakerId,
    durationMs: c.durationMs,
    targetSpokenChars: estimateTargetSpokenChars(c.durationMs),
    sourceText: c.sourceText,
  }));

  return [
    `Translate the following timed video cues from ${request.sourceLanguage} to ${request.targetLanguage}.`,
    'Return every input id exactly once, unchanged. Never combine, omit or renumber cues.',
    'For each cue, produce:',
    '- "captionText": concise, readable Khmer subtitle text (use "|" for an optional line break when helpful).',
    '- "spokenText": concise, natural conversational spoken Khmer sized to fit within durationMs (aim for around targetSpokenChars non-space characters or fewer; avoid wordy literal expansion or formal filler so the voice does not rush or overflow).',
    MISHEARD_SOURCE,
    'Preserve character names, tone, and speaker relationships. Do not call any tools.',
    ...(ctxLines.length > 0 ? ['Context:', ...ctxLines] : []),
    'Return ONLY valid JSON matching this exact schema:',
    '{"cues":[{"id":"...","captionText":"...","spokenText":"..."}]}',
    'Input cues:',
    JSON.stringify(payload),
  ].join('\n');
}

/**
 * Most characters a translated subtitle should have: what is read in its time, and no more than
 * three lines of a vertical video at full size.
 */
function readableCaptionChars(durationMs: number): number {
  return Math.round(Math.min(75, Math.max(18, (durationMs / 1000) * 16)));
}

export function buildCaptionTranslationPrompt(input: {
  readonly sourceLanguage: string;
  readonly targetLanguage: 'km' | 'en';
  readonly cues: readonly {
    readonly id: string;
    readonly durationMs: number;
    readonly text: string;
  }[];
  /** The lines just before these, already translated. */
  readonly previous?: readonly { readonly source: string; readonly translation: string }[];
}): string {
  const targetName = input.targetLanguage === 'km' ? 'Khmer' : 'English';
  const payload = input.cues.map((c) => ({
    id: c.id,
    durationMs: c.durationMs,
    maxChars: readableCaptionChars(c.durationMs),
    sourceText: c.text,
  }));
  return [
    `Translate the following timed video subtitles from ${input.sourceLanguage} to ${targetName}.`,
    'Return every input id exactly once, unchanged. Never combine, omit, or renumber cues.',
    'The cues follow each other and a sentence often runs over several of them. Understand the whole sentence first, then give each cue the part that is said in it, ending between phrases and never inside a word. Keep names, terms and forms of address the same throughout.',
    MISHEARD_SOURCE,
    'Keep each subtitle natural and within maxChars characters, so that it can be read in durationMs. Shorten the wording when needed, but never stop in the middle of a thought that the next cue does not continue.',
    ...(input.targetLanguage === 'km'
      ? [
          'Write everyday spoken Khmer in standard spelling, not a word-for-word translation. Put a space only between phrases, not between words.',
        ]
      : []),
    `Use "|" for an optional line break inside "captionText". Do not use curly braces or backslashes.`,
    `Put the translated subtitle in both "captionText" and "spokenText". Do not call any tools.`,
    'Return ONLY valid JSON matching this exact schema:',
    '{"cues":[{"id":"...","captionText":"...","spokenText":"..."}]}',
    ...(input.previous?.length
      ? [
          'Lines just before these, for context only. Do not return them:',
          JSON.stringify(input.previous),
        ]
      : []),
    'Input cues:',
    JSON.stringify(payload),
  ].join('\n');
}

export async function translateTimedCaptions(input: {
  readonly sessionManager: Pick<SessionManager, 'runTextTranslationTurn'>;
  readonly targetLanguage: 'km' | 'en';
  readonly cues: readonly {
    readonly id: string;
    readonly durationMs: number;
    readonly text: string;
  }[];
  readonly provider?: TranslationProviderKind | undefined;
  readonly model?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly validateText?: ((text: string) => string | null) | undefined;
}): Promise<{
  readonly sourceLanguage: string;
  readonly targetLanguage: 'km' | 'en';
  readonly provider: TranslationProviderKind;
  readonly model: string;
  readonly cues: readonly { readonly id: string; readonly text: string }[];
}> {
  const sourceLanguage = detectSourceLanguage(input.cues.map((c) => c.text));
  const translated: { id: string; text: string }[] = [];
  let usedProvider: TranslationProviderKind | undefined;
  let usedModel = input.model ?? '';
  const batchSize = 25;
  for (let i = 0; i < input.cues.length; i += batchSize) {
    if (input.signal?.aborted) {
      throw new Error('TRANSLATION_CANCELLED');
    }
    const batch = input.cues.slice(i, i + batchSize);
    const prompt = buildCaptionTranslationPrompt({
      sourceLanguage,
      targetLanguage: input.targetLanguage,
      cues: batch,
      previous: input.cues.slice(Math.max(0, i - 4), i).map((cue, index, lines) => ({
        source: cue.text,
        translation: translated[translated.length - lines.length + index]!.text,
      })),
    });
    const turn = await input.sessionManager.runTextTranslationTurn({
      prompt,
      consentGranted: true,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    usedProvider = turn.provider;
    usedModel = turn.model;
    const parsed = parseDubbingTranslationResponse(
      turn.message,
      batch.map((c) => c.id),
    );
    const byId = new Map(parsed.map((item) => [item.id, item]));
    for (const cue of batch) {
      const out = byId.get(cue.id);
      if (!out) throw new Error('TRANSLATION_INVALID_RESPONSE');
      const cleaned = out.captionText
        .replace(/\|/g, '\n')
        .replace(/[{}]/g, '')
        .replace(/\\/g, '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
        .filter(Boolean)
        .join('\n');
      const problem = input.validateText?.(cleaned) ?? null;
      if (problem) {
        throw new Error(`TRANSLATION_TEXT_INVALID:${problem}`);
      }
      translated.push({ id: cue.id, text: cleaned });
    }
  }
  return {
    sourceLanguage,
    targetLanguage: input.targetLanguage,
    provider: usedProvider ?? input.provider ?? 'codex',
    model: usedModel,
    cues: translated,
  };
}

/**
 * Parses and validates a provider's JSON translation response (handling optional markdown fences).
 * Throws `Error('TRANSLATION_INVALID_RESPONSE')` on malformed JSON or missing/empty fields.
 */
export function parseDubbingTranslationResponse(
  rawMessage: string,
  expectedIds: readonly string[],
): readonly TranslationProviderCue[] {
  const trimmed = rawMessage.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new Error('TRANSLATION_INVALID_RESPONSE');
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as { cues?: unknown }).cues)
  ) {
    throw new Error('TRANSLATION_INVALID_RESPONSE');
  }

  const expectedSet = new Set(expectedIds);
  const seen = new Set<string>();
  const result: TranslationProviderCue[] = [];

  for (const item of (parsed as { cues: unknown[] }).cues) {
    if (!item || typeof item !== 'object') {
      throw new Error('TRANSLATION_INVALID_RESPONSE');
    }
    const obj = item as Record<string, unknown>;
    const id = typeof obj['id'] === 'string' ? obj['id'].trim() : '';
    const captionText = typeof obj['captionText'] === 'string' ? obj['captionText'].trim() : '';
    const spokenText = typeof obj['spokenText'] === 'string' ? obj['spokenText'].trim() : '';
    if (!id || !captionText || !spokenText) {
      throw new Error('TRANSLATION_INVALID_RESPONSE');
    }
    if ((expectedSet.size > 0 && !expectedSet.has(id)) || seen.has(id))
      throw new Error('TRANSLATION_INVALID_RESPONSE');
    seen.add(id);
    result.push({ id, captionText, spokenText });
  }

  if (expectedSet.size > 0 && result.length !== expectedSet.size) {
    throw new Error('TRANSLATION_INVALID_RESPONSE');
  }
  return result;
}

/**
 * Creates a `TranslationProvider` backed by Kator's existing `AgentSessionManager`
 * (`codex`/`claude` read-only, tool-disabled text translation turn).
 */
export function createSessionTranslationProvider(
  sessionManager: Pick<SessionManager, 'runTextTranslationTurn'>,
  options?: {
    readonly model?: string;
    readonly reasoningEffort?: string | undefined;
    readonly provider?: TranslationProviderKind | undefined;
  },
): TranslationProvider {
  return async (request) => {
    const prompt = buildDubbingTranslationPrompt(request);
    const turn = await sessionManager.runTextTranslationTurn({
      prompt,
      consentGranted: true,
      onTextDelta: request.onTextDelta,
      provider: options?.provider,
      model: options?.model,
      reasoningEffort: options?.reasoningEffort,
      signal: request.signal,
    });
    return parseDubbingTranslationResponse(
      turn.message,
      request.cues.map((c) => c.id),
    );
  };
}

/** Deterministic offline mock translator for routine CI tests (no network, no spend). */
export const mockKhmerTranslationProvider: TranslationProvider = async (req) => {
  const glossaryMap = new Map((req.context.glossary ?? []).map((g) => [g.source, g.target]));
  return req.cues.map((cue) => {
    let text = cue.sourceText;
    for (const [src, dst] of glossaryMap.entries()) {
      text = text.split(src).join(dst);
    }
    return {
      id: cue.id,
      captionText: `[KM] ${text}`,
      spokenText: text,
    };
  });
};
