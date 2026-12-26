import type { AgentEventRecord } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import { buildTurnActivity, settleTurnActivity } from './turn-activity.js';

function event(seq: number, type: AgentEventRecord['type'], payload: Record<string, unknown>) {
  return {
    seq,
    sessionId: 's1',
    type,
    payload,
    timestamp: '2026-12-16T00:00:00Z',
  } as AgentEventRecord;
}

describe('buildTurnActivity', () => {
  it('joins token-sized deltas into one readable note', () => {
    const activity = buildTurnActivity([
      event(1, 'session.started', { provider: 'codex' }),
      event(2, 'assistant.delta', { text: "I'll " }),
      event(3, 'assistant.delta', { text: 'review ' }),
      event(4, 'assistant.delta', { text: 'the project.' }),
    ]);
    expect(activity).toEqual([{ kind: 'note', seq: 2, text: "I'll review the project." }]);
  });

  it('keeps notes and actions in order, and neighbouring actions together', () => {
    const activity = buildTurnActivity([
      event(1, 'assistant.delta', { text: 'Checking shots. ' }),
      event(2, 'tool.called', { toolName: 'find_shots' }),
      event(3, 'tool.finished', { toolName: 'find_shots', callSeq: 2, ok: true }),
      event(4, 'tool.called', { toolName: 'get_contact_sheet' }),
      event(5, 'tool.finished', { toolName: 'get_contact_sheet', callSeq: 4, ok: false }),
      event(6, 'assistant.delta', { text: 'Building the reel.' }),
      event(7, 'tool.called', { toolName: 'propose_revision' }),
    ]);
    expect(activity).toEqual([
      { kind: 'note', seq: 1, text: 'Checking shots.' },
      {
        kind: 'tools',
        seq: 2,
        calls: [
          { name: 'find_shots', seq: 2, state: 'done' },
          { name: 'get_contact_sheet', seq: 4, state: 'failed' },
        ],
      },
      { kind: 'note', seq: 6, text: 'Building the reel.' },
      {
        kind: 'tools',
        seq: 7,
        calls: [{ name: 'propose_revision', seq: 7, state: 'running' }],
      },
    ]);
  });

  it('does not split a sentence when an action ends in the middle of it', () => {
    const activity = buildTurnActivity([
      event(1, 'tool.called', { toolName: 'find_shots' }),
      event(2, 'assistant.delta', { text: 'Still ' }),
      event(3, 'tool.finished', { toolName: 'find_shots', callSeq: 1, ok: true }),
      event(4, 'assistant.delta', { text: 'looking.' }),
    ]);
    expect(activity.at(-1)).toEqual({ kind: 'note', seq: 2, text: 'Still looking.' });
  });

  it('drops blank deltas and non-string payloads', () => {
    const activity = buildTurnActivity([
      event(1, 'assistant.delta', { text: '   ' }),
      event(2, 'assistant.delta', { text: 42 }),
      event(3, 'assistant.delta', { text: 'Done.' }),
    ]);
    expect(activity).toEqual([{ kind: 'note', seq: 3, text: 'Done.' }]);
  });
});

describe('settleTurnActivity', () => {
  it('leaves nothing running and does not repeat the reply', () => {
    const settled = settleTurnActivity(
      buildTurnActivity([
        event(1, 'tool.called', { toolName: 'find_shots' }),
        event(2, 'assistant.delta', { text: 'Here is the reel.' }),
      ]),
      'Here is the reel. ',
    );
    expect(settled).toEqual([
      { kind: 'tools', seq: 1, calls: [{ name: 'find_shots', seq: 1, state: 'stopped' }] },
    ]);
  });
});
