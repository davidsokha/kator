import { callNativeKatorTool } from './cli-runner.js';
import { expect, it, vi } from 'vitest';
import { OutsideAgents } from './outside-agents.js';
import type { SessionManager } from './session-manager.js';

it.each(['disconnect', 'leave', 'close'] as const)(
  'ends what an agent waits for on %s, and only for that agent',
  async (how) => {
    const signals = new Map<string, AbortSignal>();
    const agents = new OutsideAgents({
      callOutsideTool: (
        { agentId }: { agentId: string },
        _tool: string,
        _args: unknown,
        signal: AbortSignal,
      ) => {
        signals.set(agentId, signal);
        return new Promise((resolve) =>
          signal.addEventListener('abort', () => resolve({ isError: true, text: 'stopped' })),
        );
      },
      releaseOutsideAgent: vi.fn(),
    } as unknown as SessionManager);
    const [gone, other] = [agents.connect('Gone', vi.fn()), agents.connect('Other', vi.fn())];
    const waiting = expect(agents.call(gone, 'get_local_tasks', { waitMs: 45_000 })).rejects;
    void agents.call(other, 'get_local_tasks', { waitMs: 45_000 }).catch(() => undefined);

    if (how === 'close') agents.close();
    else agents[how](gone);
    await waiting.toMatchObject({
      code: how === 'disconnect' ? 'AGENT_DISCONNECTED' : 'PERMISSION_DENIED',
    });
    expect(signals.get(other)?.aborted).toBe(how === 'close');
  },
);

it('refuses incremental edits from outside callers', async () => {
  const callTool = vi.fn();
  const outcome = await callNativeKatorTool(
    {
      provider: 'agent',
      sessionId: 'outside',
      baseRevision: 'r',
      callTool,
      requestPermission: async () => true,
    },
    { toolCalls: 0 },
    'propose_revision',
    { mode: 'add', summary: 'Remove', commands: [{ kind: 'removeClip', clipId: 'clip-01' }] },
  );
  expect(outcome.isError).toBe(true);
  expect(callTool).not.toHaveBeenCalled();
});
