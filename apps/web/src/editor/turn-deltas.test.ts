import type { AgentEventRecord } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import { groupAssistantDeltas } from './turn-deltas.js';

function event(seq: number, type: AgentEventRecord['type'], payload: Record<string, unknown>) {
  return {
    seq,
    sessionId: 's1',
    type,
    payload,
    timestamp: '2026-12-16T00:00:00Z',
  } as AgentEventRecord;
}

describe('groupAssistantDeltas', () => {
  it('joins token-sized deltas into one readable note', () => {
    const notes = groupAssistantDeltas([
      event(1, 'session.started', { provider: 'codex' }),
      event(2, 'assistant.delta', { text: "I'll " }),
      event(3, 'assistant.delta', { text: 'review ' }),
      event(4, 'assistant.delta', { text: 'the project.' }),
      event(5, 'session.completed', { message: "I'll review the project." }),
    ]);
    expect(notes).toEqual(["I'll review the project."]);
  });

  it('keeps commentary before and after a tool call as separate notes', () => {
    const notes = groupAssistantDeltas([
      event(1, 'assistant.delta', { text: 'Checking shots. ' }),
      event(2, 'tool.called', { toolName: 'find_shots' }),
      event(3, 'assistant.delta', { text: 'Building ' }),
      event(4, 'assistant.delta', { text: 'the reel.' }),
    ]);
    expect(notes).toEqual(['Checking shots.', 'Building the reel.']);
  });

  it('drops blank deltas and non-string payloads', () => {
    const notes = groupAssistantDeltas([
      event(1, 'assistant.delta', { text: '   ' }),
      event(2, 'assistant.delta', { text: 42 }),
      event(3, 'assistant.delta', { text: 'Done.' }),
    ]);
    expect(notes).toEqual(['Done.']);
  });
});
