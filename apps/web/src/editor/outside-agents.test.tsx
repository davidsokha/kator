// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CheckpointRecord, OutsideAgentsResponse } from '@kator/contracts';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { CheckpointList } from './CheckpointList.js';
import {
  ConnectAgentSettings,
  ConnectedAgents,
  useOutsideAgents,
  type OutsideAgentsApi,
} from './OutsideAgents.js';

beforeAll(() => {
  Element.prototype.checkVisibility ??= () => true;
});
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const COMMAND = '"C:\\Program Files\\Kator\\runtime\\bin\\kator.cmd" mcp';
const answer = (changes: number, ...names: string[]): OutsideAgentsResponse => ({
  command: COMMAND,
  changes,
  agents: names.map((name) => ({
    agentId: `agent-${name}`,
    name,
    connectedAt: '2026-12-25T10:00:00.000Z',
  })),
});

function setup(first: OutsideAgentsResponse, onChange = vi.fn(() => true)) {
  const list = vi.fn<OutsideAgentsApi['list']>().mockResolvedValue(first);
  const disconnect = vi.fn<OutsideAgentsApi['disconnect']>().mockResolvedValue(answer(0));
  const api = { list, disconnect };
  function Host() {
    const state = useOutsideAgents(api, 'proj-1', onChange);
    return (
      <>
        <ConnectedAgents state={state} />
        <ConnectAgentSettings state={state} />
      </>
    );
  }
  render(<Host />);
  return { list, disconnect, onChange };
}
const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

it('shows the command and what an agent can read before one connects', async () => {
  setup(answer(0));
  await wait();
  expect(screen.getByText(COMMAND)).toBeTruthy();
  expect(screen.getByText(/may send them to its own provider/)).toBeTruthy();
  expect(screen.getByText(/No agent is connected/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Disconnect/ })).toBeNull();
});

it('names a connected agent and disconnects it', async () => {
  const { disconnect, list } = setup(answer(0, 'Claude Code'));
  await wait();
  expect(screen.getByText('Claude Code is connected')).toBeTruthy();
  const [button] = screen.getAllByRole('button', { name: 'Disconnect Claude Code' });
  list.mockResolvedValue(answer(0));
  fireEvent.click(button!);
  await wait();
  expect(disconnect).toHaveBeenCalledExactlyOnceWith('agent-Claude Code');
  expect(screen.queryByText('Claude Code is connected')).toBeNull();
});

it('says when disconnecting failed', async () => {
  const { disconnect } = setup(answer(0, 'Claude Code'));
  disconnect.mockRejectedValue(new Error('offline'));
  await wait();
  fireEvent.click(screen.getAllByRole('button', { name: 'Disconnect Claude Code' })[0]!);
  await wait();
  expect(screen.getByText('Could not disconnect the agent. Try again.')).toBeTruthy();
});

it('reports each change once, and again when the editor was busy', async () => {
  const onChange = vi.fn(() => true);
  const { list } = setup(answer(0, 'A'), onChange);
  await wait();
  expect(onChange).not.toHaveBeenCalled();
  list.mockResolvedValue(answer(1, 'A'));
  onChange.mockReturnValueOnce(false);
  await wait(3000);
  await wait(3000);
  await wait(3000);
  expect(onChange).toHaveBeenCalledTimes(2);
  // Kator was restarted and counts from the start.
  list.mockResolvedValue(answer(0));
  await wait(3000);
  list.mockResolvedValue(answer(1, 'A'));
  await wait(3000);
  expect(onChange).toHaveBeenCalledTimes(3);
});

it('lets an agent in the page find Disconnect, but not press it alone', async () => {
  const { disconnect } = setup(answer(0, 'Claude Code'));
  await wait();
  const agent = createAgent();
  expect(JSON.stringify(agent.snapshot())).toContain('Disconnect Claude Code');
  const [button] = screen.getAllByRole('button', { name: 'Disconnect Claude Code' });
  expect(button!.getAttribute('data-agent-confirm')).toContain('Claude Code');
  expect(disconnect).not.toHaveBeenCalled();
});

it('shows in the history which agent made an edit', () => {
  const checkpoint = (n: number, sourceId: string): CheckpointRecord => ({
    checkpointId: `cp-${String(n)}`,
    revisionId: `rev-000${String(n)}`,
    parentRevisionId: null,
    gitCommitSha: 'abc',
    authorKind: 'agent',
    sourceId,
    summary: `Applied proposal ${sourceId}: Edit ${String(n)}`,
    createdAt: new Date().toISOString(),
  });
  render(
    <CheckpointList
      checkpoints={[checkpoint(1, 'prop-own'), checkpoint(2, 'prop-outside')]}
      agentNames={new Map([['prop-outside', 'Claude Code']])}
      activeRevision="rev-0002"
      disabled={false}
      onRestore={() => {}}
    />,
  );
  expect(screen.getByText(/rev-0002 · Claude Code/)).toBeTruthy();
  expect(screen.getByText(/rev-0001/).textContent).not.toContain('Claude Code');
});
