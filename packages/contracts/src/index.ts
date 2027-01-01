export const PHASE_0_PROJECT_SCHEMA_VERSION = 1 as const;

/** Maximum commands in one edit batch or staged proposal. */
export const MAX_EDIT_COMMANDS = 500 as const;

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

export { KATOR_ERROR_CODES, type KatorErrorCode } from './error-codes.js';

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
export * from './telemetry.js';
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
  MUSIC_TRACKS,
  MUSIC_TRACK_GROUPS,
  isMusicTrackId,
  type MusicTrackGroup,
  type MusicTrackId,
} from './music-tracks.js';

export {
  SOUND_EFFECTS,
  SOUND_EFFECT_GROUPS,
  isSoundEffectId,
  type SoundEffectGroup,
  type SoundEffectId,
} from './sound-effects.js';
