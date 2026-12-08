import { describe, expect, it } from 'vitest';
import { KATOR_ERROR_CODES, PHASE_0_PROJECT_SCHEMA_VERSION } from './index.js';

describe('@kator/contracts', () => {
  it('defines Phase 0 schema version and core diagnostic codes', () => {
    expect(PHASE_0_PROJECT_SCHEMA_VERSION).toBe(1);
    expect(KATOR_ERROR_CODES).toContain('SOURCE_RANGE_OUT_OF_BOUNDS');
    expect(KATOR_ERROR_CODES).toContain('STALE_REVISION');
    expect(KATOR_ERROR_CODES).toContain('LOCKED_PROPERTY');
  });
});
