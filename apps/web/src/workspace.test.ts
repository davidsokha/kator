import { describe, expect, it } from 'vitest';
import { PHASE_0_PROJECT_SCHEMA_VERSION } from '@kator/contracts';
import { createEmptyWorkspaceSummary } from './workspace.js';

describe('@kator/web initial workspace state', () => {
  it('reports an empty project state without fabricated media or progress', () => {
    const summary = createEmptyWorkspaceSummary();
    expect(summary.schemaVersion).toBe(PHASE_0_PROJECT_SCHEMA_VERSION);
    expect(summary.projectName).toBeNull();
    expect(summary.clipCount).toBe(0);
    expect(summary.playheadTimecode).toBe('0.000s');
  });
});
