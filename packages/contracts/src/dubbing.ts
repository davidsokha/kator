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

export interface KhmerVoicePreset {
  readonly id: string;
  readonly label: string;
  readonly gender: 'female' | 'male';
  readonly ageGroup: 'young' | 'adult' | 'mature';
  readonly style: string;
  readonly role: DubbingSpeakerRole;
  readonly pitchRatio: number;
  readonly referenceText: string;
  readonly provenance: string;
  readonly authorized: true;
}

export interface UserVoicePreset {
  readonly assessment?: string;
  readonly id: string;
  readonly label: string;
  readonly gender: 'female' | 'male' | 'neutral';
  readonly style: string;
  readonly pitchRatio: number;
  readonly referenceText: string;
  readonly durationMs: number;
  readonly createdAt: string;
  readonly authorized: true;
  readonly provenance: 'user-local-voice';
}

export const BUILTIN_KHMER_VOICE_PRESETS: readonly KhmerVoicePreset[] = [
  {
    id: 'km-narrator-warm',
    label: 'Warm Narrator (Female · Adult · Storyteller)',
    gender: 'female',
    ageGroup: 'adult',
    style: 'Warm Storyteller / Narration',
    role: 'narrator',
    pitchRatio: 1.0,
    referenceText: 'កាលពីព្រេងនាយ មានព្រះរាជាមួយអង្គ ទ្រង់មានព្រះរាជបុត្រីបីអង្គ។',
    provenance: 'kator-builtin-synthetic-mit',
    authorized: true,
  },
  {
    id: 'km-female-young',
    label: 'Young Female Lead (Female · Young · Romantic)',
    gender: 'female',
    ageGroup: 'young',
    style: 'Young Romantic / Lead',
    role: 'female',
    pitchRatio: 1.05,
    referenceText: 'ថ្ងៃនេះយើងរៀបការណាបង ខ្ញុំរង់ចាំថ្ងៃនេះយូរហើយ។',
    provenance: 'kator-builtin-synthetic-mit',
    authorized: true,
  },
  {
    id: 'km-female-mature',
    label: 'Mature Female (Female · Mature · Authority)',
    gender: 'female',
    ageGroup: 'mature',
    style: 'Mature Authority / Mother',
    role: 'female',
    pitchRatio: 0.94,
    referenceText: 'កូនត្រូវគិតឱ្យបានច្បាស់មុននឹងសម្រេចចិត្តធ្វើអ្វីមួយ។',
    provenance: 'kator-builtin-synthetic-mit',
    authorized: true,
  },
  {
    id: 'km-male-young',
    label: 'Young Male Lead (Male · Young · Lead)',
    gender: 'male',
    ageGroup: 'young',
    style: 'Young Lead',
    role: 'male',
    pitchRatio: 0.86,
    referenceText: 'បងនឹងត្រឡប់មកទាន់ពេល សូមអូនកុំបារម្ភឡើយ។',
    provenance: 'kator-builtin-synthetic-mit',
    authorized: true,
  },
  {
    id: 'km-male-deep',
    label: 'Deep Male (Male · Adult · Serious)',
    gender: 'male',
    ageGroup: 'adult',
    style: 'Deep Serious',
    role: 'male',
    pitchRatio: 0.8,
    referenceText: 'រឿងនេះសំខាន់ណាស់ យើងមិនអាចធ្វេសប្រហែសបានទេ។',
    provenance: 'kator-builtin-synthetic-mit',
    authorized: true,
  },
  {
    id: 'km-male-mature',
    label: 'Mature Elder (Male · Mature · Elder)',
    gender: 'male',
    ageGroup: 'mature',
    style: 'Mature Elder',
    role: 'male',
    pitchRatio: 0.76,
    referenceText: 'បទពិសោធន៍ជីវិតបានបង្រៀនយើងឱ្យចេះអត់ធ្មត់និងយល់ចិត្តគ្នា។',
    provenance: 'kator-builtin-synthetic-mit',
    authorized: true,
  },
];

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

export const DUBBING_CUE_ORIGINS = ['asr', 'ocr', 'reconciled', 'imported', 'manual'] as const;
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
  /** Which reading of the words this is, from 1 to 9. Absent for the first. */
  readonly take?: number | undefined;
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

export type DubQuality = Exclude<import('./local-tasks.js').SpeechQuality, 'draft'>;
export interface DubTarget {
  readonly clipId: string;
  readonly revision: string;
  readonly source: string;
}
export interface DubbingSession {
  /** Source text the last analysis could not use. The dub still completes without it. */
  readonly sourceNotices?: readonly ('ocr_failed' | 'edge_lines_skipped')[] | undefined;
  readonly target?: DubTarget;
  readonly placement?: {
    readonly atMs: number;
    readonly inMs: number;
    readonly durationMs: number;
    readonly options: readonly { value: string; label: string }[];
    readonly signature: string;
  };
  readonly speechInventory?: {
    readonly premiumInstalled: boolean;
    readonly pocketInstalled: boolean;
  };
  readonly speechQuality?: DubQuality;
  readonly sessionId: string;
  readonly assetId: string;
  readonly mode: DubbingMode;
  readonly resolvedMode: 'narration' | 'dialogue';
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly stage: DubbingStage;
  readonly failedStep?: DubbingStage | null;
  readonly mixAvailable?: boolean;
  readonly activity?:
    | 'decoding'
    | 'separating'
    | 'checking'
    | 'silence'
    | 'asr'
    | 'ocr'
    | 'tightening'
    | 'rendering'
    | 'verifying'
    | undefined;
  readonly speechModel?: 'VoxCPM2' | 'VoxPocket';
  readonly voiceBackend?: 'cuda' | 'vulkan' | 'cpu' | 'cpu-fallback' | null;
  readonly workFraction?: number | null;
  readonly translatedCharacters?: number;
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
