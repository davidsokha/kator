export const PHASE_0_PROJECT_SCHEMA_VERSION = 1 as const;

export const KATOR_ERROR_CODES = [
  'SOURCE_RANGE_OUT_OF_BOUNDS',
  'STALE_REVISION',
  'LOCKED_PROPERTY',
  'MISSING_ASSET',
  'TEMPLATE_PROPS_INVALID',
  'UNSUPPORTED_SCHEMA_VERSION',
  'UNSUPPORTED_MUTATION',
  'INVALID_TIME_BASE',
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
