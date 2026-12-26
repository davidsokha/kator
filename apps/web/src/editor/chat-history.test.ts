// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { ChatTurnMessage } from './AgentChatPanel.js';
import {
  deleteChat,
  FIRST_CHAT,
  readChatHistory,
  readChats,
  renameChat,
  saveChat,
  saveChatHistory,
} from './chat-history.js';

const messages: ChatTurnMessage[] = [
  { id: 'u1', role: 'user', text: 'Trim the intro', timestamp: '2026-12-16T10:00:00Z' },
  {
    id: 'a1',
    role: 'assistant',
    text: 'Done.',
    timestamp: '2026-12-16T10:00:02Z',
    durationMs: 2000,
    activity: [
      { kind: 'note', seq: 1, text: 'I will read the project.' },
      { kind: 'tools', seq: 2, calls: [{ name: 'get_project_summary', seq: 2, state: 'done' }] },
    ],
    proposalId: 'prop-1',
  },
  {
    id: 'u2',
    role: 'user',
    text: 'And the outro',
    timestamp: '2026-12-16T10:01:00Z',
    sharedHistory: { included: 2, omitted: 0, provider: 'antigravity' },
  },
];

describe('chat history', () => {
  it('keeps messages apart by project and chat, and deletes only one chat', () => {
    window.localStorage.clear();
    saveChatHistory('proj-1', messages);
    saveChatHistory('proj-2', [messages[0]!]);
    expect(readChatHistory('proj-1')).toEqual(messages);
    expect(readChatHistory('proj-2')).toHaveLength(1);
    saveChatHistory('proj-1', [messages[1]!], 'chat-b');
    deleteChat('proj-1', FIRST_CHAT);
    expect(readChatHistory('proj-1')).toEqual([]);
    expect(readChatHistory('proj-1', 'chat-b')).toEqual([messages[1]]);
    expect(readChatHistory('proj-2')).toHaveLength(1);
  });

  it('still shows the work in chats saved before it was kept in order', () => {
    const { activity: _, ...reply } = messages[1]!;
    const saved = {
      ...reply,
      thinkingSteps: ['Reading'],
      toolCalls: [{ name: 'find_shots', seq: 2, timestamp: '2026-12-16T10:00:01Z' }],
    };
    window.localStorage.setItem('kator.chat.history.proj-old', JSON.stringify([saved]));
    expect(readChatHistory('proj-old')[0]?.activity).toMatchObject([
      { kind: 'note', text: 'Reading' },
      { kind: 'tools', calls: [{ name: 'find_shots', state: 'done' }] },
    ]);
  });

  it('turns media references saved as text into attached media', () => {
    const text = 'Cut this\n\nAttached project media:\n- a (1).mp4 (asset-1)';
    window.localStorage.setItem(
      'kator.chat.history.proj-old',
      JSON.stringify([{ ...messages[0], text }]),
    );
    expect(readChatHistory('proj-old')[0]).toMatchObject({
      text: 'Cut this',
      media: [{ id: 'asset-1', name: 'a (1).mp4' }],
    });
  });

  it('ignores malformed entries and never empties a saved chat', () => {
    window.localStorage.clear();
    window.localStorage.setItem(
      'kator.chat.history.proj-1',
      JSON.stringify([
        { id: 1, role: 'user', text: 'bad' },
        { id: 'u1', role: 'user', text: 'ok', timestamp: 'now' },
      ]),
    );
    expect(readChatHistory('proj-1')).toEqual([
      { id: 'u1', role: 'user', text: 'ok', timestamp: 'now' },
    ]);
    saveChatHistory('proj-1', []);
    expect(readChatHistory('proj-1')).toHaveLength(1);
  });
});

describe('the list of chats', () => {
  const content = { messages, draft: '', draftMedia: [] };

  it('lists the chat a project had before it could have several', () => {
    window.localStorage.clear();
    saveChatHistory('p', messages);
    expect(readChats('p')).toEqual({
      activeId: FIRST_CHAT,
      chats: [{ id: FIRST_CHAT, title: 'Trim the intro', updatedAt: '2026-12-16T10:01:00.000Z' }],
    });
    saveChat('p', 'b', { ...content, messages: [messages[0]!] });
    expect(readChats('p').activeId).toBe('b');
    expect(readChats('p').chats.map(({ id }) => id)).toEqual([FIRST_CHAT, 'b']);
    deleteChat('p', FIRST_CHAT);
    expect(readChats('p').chats.map(({ id }) => id)).toEqual(['b']);
  });

  it('keeps a given name, the session and the draft, and forgets a chat with nothing in it', () => {
    window.localStorage.clear();
    const session = { id: 'sess-1', seq: 4 };
    saveChat('p', 'b', { ...content, session });
    renameChat('p', 'b', 'Teaser');
    saveChat('p', 'b', { ...content, draft: 'and then', draftMedia: ['asset-1'] });
    expect(readChats('p').chats).toEqual([
      {
        id: 'b',
        name: 'Teaser',
        title: 'Trim the intro',
        updatedAt: messages[2]!.timestamp,
        session,
        draft: 'and then',
        draftMedia: ['asset-1'],
      },
    ]);
    saveChat('p', 'c', { messages: [], draft: '  ', draftMedia: [] });
    expect(readChats('p')).toMatchObject({ activeId: 'c', chats: [{ id: 'b' }] });
  });

  it('says when there is no room, and survives an unreadable list', () => {
    window.localStorage.clear();
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    } as unknown as Storage;
    expect(saveChatHistory('p', messages, 'b', full)).toBe(false);
    expect(saveChat('p', 'b', content, full)).toBe(false);
    window.localStorage.setItem('kator.chat.index.p', '{"chats":[{"id":1},null]}');
    expect(readChats('p')).toEqual({ activeId: null, chats: [] });
    window.localStorage.setItem('kator.chat.index.p', 'null');
    expect(readChats('p').chats).toEqual([]);
  });
});
