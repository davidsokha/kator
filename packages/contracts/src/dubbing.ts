export const DUBBING_MODES = ['auto', 'narration', 'dialogue'] as const;
export type DubbingMode = (typeof DUBBING_MODES)[number];

export const DUBBING_STAGES = [
  'idle',
  'separating',
  'extracting_cues',
  'translating',
  'synthesizing',
  'mixing',
  'review',
  'staged',
  'failed',
  'cancelled',
] as const;
export type DubbingStage = (typeof DUBBING_STAGES)[number];

export const SEPARATION_WORKER_PROBLEMS = ['worker-missing', 'ffmpeg-missing'] as const;
export type SeparationWorkerProblem = (typeof SEPARATION_WORKER_PROBLEMS)[number];

export interface SeparationReadiness {
  readonly modelInstalled: boolean;
  readonly workerAvailable: boolean;
  readonly workerProblem: SeparationWorkerProblem | null;
}

export const SEPARATION_ERROR_CODES = [
  'SEPARATION_MODEL_NOT_INSTALLED',
  'SEPARATION_WORKER_UNAVAILABLE',
  'SEPARATION_SOURCE_UNSUPPORTED',
  'SEPARATION_QUEUE_FULL',
  'SEPARATION_TIMEOUT',
  'SEPARATION_CANCELLED',
  'SEPARATION_INVALID_OUTPUT',
  'SEPARATION_FAILED',
  'SEPARATION_STORAGE_UNAVAILABLE',
] as const;
export type SeparationErrorCode = (typeof SEPARATION_ERROR_CODES)[number];

export interface SeparationResult {
  readonly separationId: string;
  readonly assetId: string;
  readonly durationMs: number;
  readonly sampleRate: number;
  readonly channels: number;
  readonly activeDevice: string;
  readonly fallbackTriggered: boolean;
  readonly dialogueSha256: string;
  readonly meBedSha256: string;
}

export const DUBBING_SPEAKER_ROLES = ['narrator', 'female', 'male', 'child', 'other'] as const;
export type DubbingSpeakerRole = (typeof DUBBING_SPEAKER_ROLES)[number];

export interface DubbingVoiceAssignment {
  readonly speakerId: string;
  readonly label: string;
  readonly role: DubbingSpeakerRole;
  /** ID of an authorized local voice reference; never an actor clip. */
  readonly referenceId: string;
  readonly referenceAuthorized: boolean;
  /** Gentle pitch multiplier (1.0 = neutral). */
  readonly pitchRatio: number;
}

export interface DubbingGlossaryEntry {
  readonly source: string;
  readonly target: string;
  readonly note?: string | undefined;
}

export interface DubbingContext {
  readonly title?: string | undefined;
  readonly genre?: string | undefined;
  readonly relationships?: string | undefined;
  readonly sceneNotes?: string | undefined;
  readonly glossary?: readonly DubbingGlossaryEntry[] | undefined;
}

export const DUBBING_CUE_ORIGINS = [
  'asr',
  'ocr',
  'reconciled',
  'imported',
  'manual',
] as const;
export type DubbingCueOrigin = (typeof DUBBING_CUE_ORIGINS)[number];

export const DUBBING_CUE_STATUSES = [
  'pending',
  'ready',
  'needs_review',
  'flagged_duration',
  'flagged_quality',
  'locked',
  'failed',
] as const;
export type DubbingCueStatus = (typeof DUBBING_CUE_STATUSES)[number];

export const DUBBING_CUE_WARNINGS = [
  'runaway_tts',
  'duration_overflow',
  'duration_underflow',
  'repetition_suspected',
  'clipping_detected',
  'overlap_detected',
  'silence_hallucination_filtered',
  'short_audio',
  'worker_retry',
] as const;
export type DubbingCueWarning = (typeof DUBBING_CUE_WARNINGS)[number];

export interface DubbingCue {
  readonly id: string;
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly speakerId: string;
  readonly sourceText: string;
  readonly sourceOrigin: DubbingCueOrigin;
  /** Readable Khmer subtitle (may contain `|` or `\n` for line breaks). */
  readonly captionText: string;
  /** Natural spoken Khmer for TTS synthesis. */
  readonly spokenText: string;
  readonly status: DubbingCueStatus;
  readonly locked: boolean;
  readonly generationId: string | null;
  readonly generatedDurationMs: number | null;
  readonly appliedTempo: number | null;
  readonly appliedPitch: number | null;
  readonly warnings: readonly DubbingCueWarning[];
  readonly cacheKey: string | null;
}

export interface DubbingQualitySummary {
  readonly totalCues: number;
  readonly readyCues: number;
  readonly flaggedCues: number;
  readonly lockedCues: number;
  readonly hallucinatedSilenceFiltered: number;
  readonly runawayTtsPrevented: number;
  readonly overlappingCues: number;
  readonly clippingCues: number;
}

export interface DubbingMissingModel {
  readonly id: string;
  readonly name: string;
  readonly totalBytes: number;
  readonly required: boolean;
  readonly reason: string;
}

export interface DubbingSession {
  readonly sessionId: string;
  readonly assetId: string;
  readonly mode: DubbingMode;
  readonly resolvedMode: 'narration' | 'dialogue';
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly stage: DubbingStage;
  readonly progress: number | null;
  readonly separation: SeparationResult | null;
  readonly voices: readonly DubbingVoiceAssignment[];
  readonly cues: readonly DubbingCue[];
  readonly context: DubbingContext;
  readonly quality: DubbingQualitySummary;
  readonly missingModels: readonly DubbingMissingModel[];
  readonly stagedProposalId: string | null;
  readonly errorCode: string | null;
  readonly updatedAt: string;
}
