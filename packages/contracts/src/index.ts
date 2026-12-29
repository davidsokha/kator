export const PHASE_0_PROJECT_SCHEMA_VERSION = 1 as const;

/**
 * Format of everything Kator saves: project files, the project database and the state folder.
 * Raise it when the previous release could no longer read or safely use what this one writes. The
 * desktop app then refuses to go back to that release. New optional fields do not need a raise.
 *
 * 2: cropped and turned pictures, which 0.1.0-alpha.6 cannot open, and clip speed and linked sound,
 * which it would ignore.
 * 3: groups of clips, which 0.1.0-alpha.8 cannot open.
 */
export const DATA_FORMAT_VERSION = 3 as const;

export const KATOR_ERROR_CODES = [
  'SOURCE_RANGE_OUT_OF_BOUNDS',
  'STALE_REVISION',
  'LOCKED_PROPERTY',
  'MISSING_ASSET',
  'ASSET_FINGERPRINT_MISMATCH',
  'TEMPLATE_PROPS_INVALID',
  'UNSUPPORTED_SCHEMA_VERSION',
  'UNSUPPORTED_MUTATION',
  'INVALID_TIME_BASE',
  'UNRECONCILED_RECOVERY_STATE',
  'PERMISSION_DENIED',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_CONSENT_REQUIRED',
  'IDEMPOTENCY_MISMATCH',
  'SESSION_CANCELLED',
  'PROVIDER_RESUMPTION_UNSUPPORTED',
  'UI_CLIENT_UNAVAILABLE',
  'UI_COMMAND_REJECTED',
  'TIMELINE_OVERLAP',
  'DURATION_MISMATCH',
  'TIMELINE_GAP',
  'VERY_SHORT_CLIP',
  'DUPLICATE_SHOT_USE',
  'TEMPLATE_OUTSIDE_COMPOSITION',
  'REPAIR_APPLIED',
  'FRAME_NOT_FILLED',
  'SHAPE_MISSING',
  'BLENDS_WITH_NOTHING',
  'SPEECH_CUT_OFF',
  'SPEECH_OVERLAPS',
  'TEXT_TOO_SMALL',
  'MODEL_NOT_FOUND',
  'MODEL_UNAVAILABLE',
  'MODEL_INVALID',
  'MODEL_HASH_MISMATCH',
  'MODEL_BUSY',
  'MODEL_UNOWNED',
  'MODEL_CANCELLED',
  'EXPORT_FFMPEG_FAILED',
  'EXPORT_FILE_EXISTS',
  'EXPORT_OUTPUT_VALIDATION_FAILED',
  'EXPORT_FAILED',
  'PROJECT_IN_USE',
  'AGENT_DISCONNECTED',
] as const;

export type KatorErrorCode = (typeof KATOR_ERROR_CODES)[number];

/** Rational time expressed as integer ticks * rateDenominator / rateNumerator seconds. */
export interface RationalTime {
  readonly ticks: string;
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface ServerHealth {
  readonly status: 'ready';
  readonly schemaVersion: typeof PHASE_0_PROJECT_SCHEMA_VERSION;
  readonly bindHost: string;
  readonly phase: 'phase-0';
}

export * from './diagnostics.js';
export * from './gate3.js';
export * from './source-transcript.js';
export * from './stream-inventory.js';
export * from './audio-artifact.js';
export * from './local-tasks.js';
export * from './ui-transport.js';
export * from './hardware.js';
export * from './preview-storage.js';
export * from './local-models.js';
export * from './uploads.js';
export * from './provider-accounts.js';
export * from './translation-provider.js';
export * from './chat-handoff.js';
export * from './dubbing.js';
export * from './kokoro-voices.js';

export {
  SOUND_EFFECTS,
  SOUND_EFFECT_GROUPS,
  isSoundEffectId,
  type SoundEffectGroup,
  type SoundEffectId,
} from './sound-effects.js';
