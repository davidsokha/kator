import type { AgentEventRecord } from '@kator/contracts';

export interface TurnToolCall {
  readonly name: string;
  readonly seq: number;
  readonly state: 'running' | 'done' | 'failed' | 'stopped';
  readonly detail?: string | undefined;
}

/** What the agent said and did, in order. Actions with no words between them share one block. */
export type TurnActivity =
  | { readonly kind: 'note'; readonly seq: number; readonly text: string }
  | { readonly kind: 'tools'; readonly seq: number; readonly calls: readonly TurnToolCall[] };

/** Replies stream token by token, so neighbouring deltas are joined into one readable note. */
export function buildTurnActivity(events: readonly AgentEventRecord[]): TurnActivity[] {
  const finished = new Map<unknown, boolean>();
  for (const { type, payload } of events) {
    if (type === 'tool.finished') finished.set(payload['callSeq'], payload['ok'] === true);
  }
  const blocks: TurnActivity[] = [];
  let note = '';
  let noteSeq = 0;
  const flush = () => {
    const text = note.trim();
    if (text) blocks.push({ kind: 'note', seq: noteSeq, text });
    note = '';
  };
  for (const { type, payload, seq } of events) {
    if (type === 'assistant.delta' && typeof payload['text'] === 'string') {
      if (!note) noteSeq = seq;
      note += payload['text'];
      continue;
    }
    // An action can end while the agent is still talking; that must not split the sentence.
    if (type === 'tool.finished') continue;
    flush();
    if (type !== 'tool.called' || typeof payload['toolName'] !== 'string') continue;
    const ok = finished.get(seq);
    const detail =
      typeof payload['detail'] === 'string' && payload['detail'].trim()
        ? payload['detail'].trim()
        : undefined;
    const call: TurnToolCall = {
      name: payload['toolName'],
      seq,
      state: ok === undefined ? 'running' : ok ? 'done' : 'failed',
      ...(detail ? { detail } : {}),
    };
    const last = blocks[blocks.length - 1];
    if (last?.kind === 'tools') {
      blocks[blocks.length - 1] = { ...last, calls: [...last.calls, call] };
    } else {
      blocks.push({ kind: 'tools', seq, calls: [call] });
    }
  }
  flush();
  return blocks;
}

/** The record kept once a turn ends: nothing is running, and the reply is not repeated as a note. */
export function settleTurnActivity(
  activity: readonly TurnActivity[],
  replyText: string,
): TurnActivity[] {
  const settled = activity.map((block) =>
    block.kind === 'note'
      ? block
      : {
          ...block,
          calls: block.calls.map((call) =>
            call.state === 'running' ? { ...call, state: 'stopped' as const } : call,
          ),
        },
  );
  const last = settled[settled.length - 1];
  if (last?.kind === 'note' && last.text === replyText.trim()) settled.pop();
  return settled;
}

export function activityNotes(activity: readonly TurnActivity[]): string[] {
  return activity.flatMap((block) => (block.kind === 'note' ? [block.text] : []));
}

export function activityToolNames(activity: readonly TurnActivity[]): string[] {
  return activity.flatMap((block) =>
    block.kind === 'tools' ? block.calls.map(({ name }) => name) : [],
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseBlock(raw: unknown): TurnActivity | null {
  if (!isRecord(raw) || typeof raw['seq'] !== 'number') return null;
  const seq = raw['seq'];
  if (raw['kind'] === 'note') {
    return typeof raw['text'] === 'string' ? { kind: 'note', seq, text: raw['text'] } : null;
  }
  if (raw['kind'] !== 'tools' || !Array.isArray(raw['calls'])) return null;
  const calls = (raw['calls'] as unknown[]).flatMap((call): TurnToolCall[] =>
    isRecord(call) && typeof call['name'] === 'string' && typeof call['seq'] === 'number'
      ? [
          {
            name: call['name'],
            seq: call['seq'],
            state:
              call['state'] === 'failed' || call['state'] === 'stopped' ? call['state'] : 'done',
            ...(typeof call['detail'] === 'string' && call['detail'].trim()
              ? { detail: call['detail'].trim() }
              : {}),
          },
        ]
      : [],
  );
  return calls.length > 0 ? { kind: 'tools', seq, calls } : null;
}

/** Reads saved activity, including chats saved before notes and actions were kept in order. */
export function parseTurnActivity(record: Readonly<Record<string, unknown>>): TurnActivity[] {
  const raw: unknown[] = Array.isArray(record['activity'])
    ? record['activity']
    : [
        ...(Array.isArray(record['thinkingSteps']) ? record['thinkingSteps'] : []).map(
          (text: unknown, index: number) => ({ kind: 'note', seq: index - 1_000, text }),
        ),
        { kind: 'tools', seq: 0, calls: record['toolCalls'] },
      ];
  return raw.map(parseBlock).filter((block) => block !== null);
}
