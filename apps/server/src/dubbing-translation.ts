import type { DubbingContext, DubbingCue, DubbingMode, ProviderKind } from '@kator/contracts';
import type { SessionManager } from './agent/session-manager.js';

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
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly context: DubbingContext;
  readonly signal?: AbortSignal | undefined;
  readonly cues: readonly {
    readonly id: string;
    readonly speakerId: string;
    readonly durationMs: number;
    readonly sourceText: string;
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
  readonly signal?: AbortSignal | undefined;
}): Promise<readonly DubbingCue[]> {
  if (!input.externalTextConsent) {
    throw new Error('PROVIDER_CONSENT_REQUIRED');
  }

  const unlocked = input.cues.filter((c) => !c.locked);
  if (unlocked.length === 0) return input.cues;

  const translated = await input.provider({
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    context: input.context,
    signal: input.signal,
    cues: unlocked.map((c) => ({
      id: c.id,
      speakerId: c.speakerId,
      durationMs: Math.max(100, c.endMs - c.startMs),
      sourceText: c.sourceText,
    })),
  });

  const byId = new Map(translated.map((t) => [t.id, t]));
  return input.cues.map((cue) => {
    if (cue.locked) return cue;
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

  const payload = request.cues.map((c) => ({
    id: c.id,
    speakerId: c.speakerId,
    durationMs: c.durationMs,
    sourceText: c.sourceText,
  }));

  return [
    `Translate the following timed video cues from ${request.sourceLanguage} to ${request.targetLanguage}.`,
    'For each cue, produce:',
    '- "captionText": concise, readable Khmer subtitle text (use "|" for an optional line break when helpful).',
    '- "spokenText": natural, conversational spoken Khmer sized to fit within durationMs without rushing.',
    'Preserve character names, tone, and speaker relationships. Do not call any tools.',
    ...(ctxLines.length > 0 ? ['Context:', ...ctxLines] : []),
    'Return ONLY valid JSON matching this exact schema:',
    '{"cues":[{"id":"...","captionText":"...","spokenText":"..."}]}',
    'Input cues:',
    JSON.stringify(payload),
  ].join('\n');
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
    if (expectedSet.size > 0 && !expectedSet.has(id)) {
      continue;
    }
    if (seen.has(id)) continue;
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
  options?: { readonly provider?: Exclude<ProviderKind, 'mock'> | undefined },
): TranslationProvider {
  return async (request) => {
    const prompt = buildDubbingTranslationPrompt(request);
    const turn = await sessionManager.runTextTranslationTurn({
      prompt,
      consentGranted: true,
      provider: options?.provider,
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
