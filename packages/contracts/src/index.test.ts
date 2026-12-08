import { describe, expect, it } from 'vitest';
import { KATOR_ERROR_CODES, PHASE_0_PROJECT_SCHEMA_VERSION, type EditCommand } from './index.js';

describe('@kator/contracts', () => {
  it('defines Phase 0 schema version and Gate 1-3 diagnostic codes', () => {
    expect(PHASE_0_PROJECT_SCHEMA_VERSION).toBe(1);
    expect(KATOR_ERROR_CODES).toContain('SOURCE_RANGE_OUT_OF_BOUNDS');
    expect(KATOR_ERROR_CODES).toContain('STALE_REVISION');
    expect(KATOR_ERROR_CODES).toContain('LOCKED_PROPERTY');
    expect(KATOR_ERROR_CODES).toContain('ASSET_FINGERPRINT_MISMATCH');
    expect(KATOR_ERROR_CODES).toContain('UNRECONCILED_RECOVERY_STATE');
    expect(KATOR_ERROR_CODES).toContain('PROVIDER_CONSENT_REQUIRED');

    const sample: EditCommand = {
      kind: 'trim',
      clipId: 'clip-01',
      sourceIn: { ticks: '0', rateNumerator: 30000, rateDenominator: 1001 },
      sourceOut: { ticks: '30', rateNumerator: 30000, rateDenominator: 1001 },
    };
    expect(sample.kind).toBe('trim');
  });
});
