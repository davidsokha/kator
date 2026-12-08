import { PHASE_0_PROJECT_SCHEMA_VERSION } from '@kator/contracts';
import { createRationalTime, rationalTimeToSeconds } from '@kator/core';

export interface WorkspaceSummary {
  readonly schemaVersion: number;
  readonly projectName: string | null;
  readonly clipCount: number;
  readonly playheadTimecode: string;
  readonly statusMessage: string;
}

/** Formats non-negative rational seconds into a minimal deterministic HH:MM:SS.mmm readout. */
export function createEmptyWorkspaceSummary(): WorkspaceSummary {
  const zero = createRationalTime('0', 30000, 1001);
  const seconds = rationalTimeToSeconds(zero);
  return {
    schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
    projectName: null,
    clipCount: 0,
    playheadTimecode: `${seconds.toFixed(3)}s`,
    statusMessage: 'No project open — Phase 0 Gate 1 shell ready',
  };
}
