import type { AgentEventRecord } from '@kator/contracts';

/**
 * Groups streamed assistant deltas into readable notes. Deltas often arrive token by token;
 * showing each as its own line turns one paragraph into a tower of single words. Any other event
 * (a tool call, a permission request) starts a new group.
 */
export function groupAssistantDeltas(events: readonly AgentEventRecord[]): string[] {
  const notes: string[] = [];
  let pending = '';
  const flush = () => {
    const text = pending.trim();
    if (text) notes.push(text);
    pending = '';
  };
  for (const event of events) {
    if (event.type === 'assistant.delta' && typeof event.payload['text'] === 'string') {
      pending += event.payload['text'];
    } else {
      flush();
    }
  }
  flush();
  return notes;
}
