// @vitest-environment jsdom
import type { CheckpointRecord } from '@kator/contracts';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/index.js';
import { formatUsage } from './AgentChatPanel.js';
import { CheckpointList, describeCheckpoint, describeCheckpointTime } from './CheckpointList.js';

afterEach(cleanup);

function checkpoint(summary: string, authorKind: CheckpointRecord['authorKind'] = 'human') {
  return { summary, authorKind } as CheckpointRecord;
}

describe('agent and history surfaces in Khmer', () => {
  it('describes checkpoints in the active language', () => {
    expect(describeCheckpoint(checkpoint('Imported 3 media file(s)'), 'km')).toBe('បាននាំចូលឯកសារ 3');
    expect(describeCheckpoint(checkpoint('Restored checkpoint rev-4'), 'km')).toBe('បានស្ដារ rev-4');
    expect(describeCheckpoint(checkpoint(''), 'km')).toBe('ការកែសម្រួល');
    const now = Date.parse('2026-12-16T12:00:00Z');
    expect(describeCheckpointTime('2026-12-16T11:55:00Z', now, 'km')).toBe('5 នាទីមុន');
    expect(describeCheckpointTime('not a date', now, 'km')).toBeNull();
  });

  it('labels token usage in the active language, including missing counts', () => {
    const usage = { available: true, inputTokens: null, outputTokens: 640 };
    const text = formatUsage(usage as Parameters<typeof formatUsage>[0], 'km');
    expect(text).toContain('ថូខឹន');
    expect(text).not.toMatch(/Tokens|unavailable|\bout\b/);
  });

  it.each([
    ['km', 'ប្រវត្តិ', 'History'],
    ['en', 'History', 'ប្រវត្តិ'],
  ] as const)('renders the history panel in %s', (locale, shown, hidden) => {
    render(
      <I18nProvider locale={locale}>
        <CheckpointList
          checkpoints={[
            {
              ...checkpoint('Imported 1 media file(s)'),
              revisionId: 'rev-1',
              createdAt: '2026-12-16T11:55:00Z',
            } as CheckpointRecord,
          ]}
          activeRevision="rev-1"
          disabled={false}
          onRestore={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText(shown)).toBeTruthy();
    expect(screen.queryByText(hidden)).toBeNull();
  });
});
