import { chatHandoffBytes } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import type { ChatTurnMessage } from './AgentChatPanel.js';
import { chatHandoffReceipt, selectChatHandoff } from './chat-handoff.js';

const message = (
  role: 'user' | 'assistant',
  text: string,
  extra: Partial<ChatTurnMessage> = {},
): ChatTurnMessage => ({ id: text, role, text, timestamp: '2026-12-25T10:00:00Z', ...extra });
const tool = (name: string) => ({ name, seq: 1, state: 'done' }) as const;

describe('chat handoff', () => {
  it('shares words, errors and tool names, but not notes or empty turns', () => {
    expect(selectChatHandoff([])).toBeNull();
    expect(
      selectChatHandoff([
        message('user', 'fix the subtitles'),
        message('assistant', 'Fixed 3 cues.', {
          activity: [
            { kind: 'note', seq: 0, text: 'private note' },
            {
              kind: 'tools',
              seq: 1,
              calls: [tool('propose_revision'), tool('propose_revision'), tool('rm -rf ~')],
            },
          ],
        }),
        message('user', 'still bad'),
        message('assistant', '', { notice: 'agent.turnWithoutReply' }),
        message('assistant', 'Stopped.', { failed: true }),
      ]),
    ).toEqual({
      messages: [
        { role: 'user', text: 'fix the subtitles' },
        { role: 'assistant', text: 'Fixed 3 cues.', tools: ['propose_revision'] },
        { role: 'user', text: 'still bad' },
        { role: 'assistant', text: 'Stopped.', failed: true },
      ],
      omitted: 0,
    });
  });

  it('keeps the newest exchange and the first request whole when space is short', () => {
    const chat = [
      message('user', 'first request'),
      message('assistant', 'x'.repeat(400)),
      message('user', 'ចំណងជើង'),
      message('assistant', 'latest reply'),
    ];
    const cost = [0, 2, 3].reduce(
      (sum, index) => sum + chatHandoffBytes({ role: chat[index]!.role, text: chat[index]!.text }),
      0,
    );
    const texts = (budget: number) => selectChatHandoff(chat, budget)?.messages.map((m) => m.text);
    expect(texts(cost)).toEqual(['first request', 'ចំណងជើង', 'latest reply']);
    expect(selectChatHandoff(chat, cost)?.omitted).toBe(1);
    // The first request is the next to go.
    expect(texts(cost - 1)).toEqual(['ចំណងជើង', 'latest reply']);
    expect(selectChatHandoff(chat, 10)).toBeNull();
  });

  it('measures UTF-8', () => {
    const text = 'aé ខ្មែរ 😀';
    const line = JSON.stringify({ role: 'user', text });
    expect(chatHandoffBytes({ role: 'user', text })).toBe(
      new TextEncoder().encode(line).length + 1,
    );
  });

  it('reads the receipt from the session start only', () => {
    const event = (type: 'session.started' | 'session.resumed', payload: object) => ({
      eventId: 'e',
      sessionId: 's',
      seq: 1,
      type,
      payload: payload as Record<string, unknown>,
      timestamp: '2026-12-25T10:00:00Z',
    });
    const handoff = { included: 2, omitted: 1 };
    expect(chatHandoffReceipt([event('session.started', { handoff })])).toEqual(handoff);
    expect(chatHandoffReceipt([event('session.started', {})])).toBeNull();
    expect(chatHandoffReceipt([event('session.resumed', { handoff })])).toBeNull();
  });
});
