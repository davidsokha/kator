// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProposalRecord } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionSnapshotResponse } from '../agent-client.js';
import {
  AgentChatPanel,
  formatWorkedDuration,
  formatUsage,
  formatWorkedSummary,
  turnReply,
  type AgentChatPanelProps,
  type ChatTurnMessage,
} from './AgentChatPanel.js';

afterEach(() => cleanup());

const proposal = (overrides: Partial<ProposalRecord> = {}): ProposalRecord =>
  ({
    proposalId: 'prop-1',
    sessionId: 'sess-1',
    status: 'reviewable',
    baseRevision: 'rev-0003',
    diff: {
      baseRevision: 'rev-0003',
      affectedClipIds: ['clip-01', 'clip-02'],
      beforeDuration: createRationalTime('300', 30, 1),
      afterDuration: createRationalTime('264', 30, 1),
      deltaSeconds: -1.2,
      diagnostics: [],
    },
    ...overrides,
  }) as ProposalRecord;

const MESSAGES: ChatTurnMessage[] = [
  { id: 'u1', role: 'user', text: 'Trim the intro', timestamp: '2026-12-09T10:00:00Z' },
  {
    id: 'a1',
    role: 'assistant',
    text: 'I trimmed the intro to 5 seconds.',
    toolCalls: [
      { name: 'get_project_summary', seq: 2, timestamp: '2026-12-09T10:00:01Z' },
      { name: 'propose_revision', seq: 3, timestamp: '2026-12-09T10:00:02Z' },
    ],
    durationMs: 3100,
    proposalId: 'prop-1',
    timestamp: '2026-12-09T10:00:03Z',
  },
];

function renderPanel(overrides: Partial<AgentChatPanelProps> = {}) {
  const props: AgentChatPanelProps = {
    providerOptions: [
      { value: 'mock', label: 'Mock (CI)' },
      { value: 'claude', label: 'Claude Code CLI' },
    ],
    provider: 'mock',
    model: 'mock-v1',
    prompt: '',
    connected: true,
    activeRevision: 'rev-0003',
    hasUnreconciled: false,
    sessionSnap: null,
    proposals: [proposal()],
    messages: [],
    liveEvents: [],
    turnStartedAtMs: null,
    rpcError: null,
    onProviderChange: vi.fn(),
    onModelChange: vi.fn(),
    onPromptChange: vi.fn(),
    onRefreshProject: vi.fn(),
    onSendMessage: vi.fn(),
    onCancelSession: vi.fn(),
    onNewChat: vi.fn(),
    onReviewProposal: vi.fn(),
    onRejectProposal: vi.fn(),
    ...overrides,
  };
  render(<AgentChatPanel {...props} />);
  return props;
}

describe('worked summary', () => {
  it('formats durations and never invents one', () => {
    expect(formatWorkedDuration(41_200)).toBe('41s');
    expect(formatWorkedDuration(186_000)).toBe('3m 06s');
    expect(formatWorkedDuration(undefined)).toBeNull();
    expect(formatWorkedSummary(undefined, 3)).toBe('Worked · 3 steps');
    expect(formatWorkedSummary(3100, 1)).toBe('Worked 3s · 1 step');
  });

  it('shows cached prompt tokens apart from new ones, compactly', () => {
    const usage = { available: true, estimatedCostUsd: null, latencyMs: null };
    expect(
      formatUsage({ ...usage, inputTokens: 56_336, cachedInputTokens: 37_454, outputTokens: 125 }),
    ).toBe('Tokens: 19k new + 37k cached in, 125 out');
    expect(
      formatUsage({ ...usage, inputTokens: 1_234, cachedInputTokens: 0, outputTokens: 640 }),
    ).toBe('Tokens: 1.2k in, 640 out');
    // Records written before cached tokens were reported keep the plain total.
    expect(formatUsage({ ...usage, inputTokens: 900, outputTokens: null })).toBe(
      'Tokens: 900 in, unavailable out',
    );
    expect(formatUsage({ ...usage, available: false, inputTokens: null, outputTokens: null })).toBe(
      'Token usage unavailable',
    );
  });
});

describe('turn reply', () => {
  it('shows a failed turn as its error, never as its last progress note', () => {
    expect(
      turnReply({
        status: 'failed',
        errorMessage: 'Tool "bash" is not allowed',
        completionText: '',
        notes: ['Inspected project summary and revision state.'],
      }),
    ).toEqual({ text: 'Tool "bash" is not allowed', failed: true });
    expect(turnReply({ status: 'failed', completionText: '', notes: ['note'] })).toEqual({
      text: 'Agent turn failed.',
      failed: true,
    });
    expect(turnReply({ status: 'completed', completionText: '', notes: ['a', 'b'] })).toEqual({
      text: 'b',
      failed: false,
    });
    expect(turnReply({ status: 'cancelled', completionText: '', notes: [] }).text).toBe(
      'Session cancelled.',
    );
  });

  it('renders a failed turn as an error', () => {
    renderPanel({
      messages: [
        { id: 'u1', role: 'user', text: 'Do it', timestamp: '2026-12-09T10:00:00Z' },
        {
          id: 'a1',
          role: 'assistant',
          text: 'Tool "bash" is not allowed',
          failed: true,
          thinkingSteps: ['Inspected project summary and revision state.'],
          timestamp: '2026-12-09T10:00:05Z',
        },
      ],
    });
    const error = screen.getByText('Tool "bash" is not allowed');
    expect(error.className).toContain('kator-chat-error');
  });
});

describe('AgentChatPanel', () => {
  it('shows the conversation as bubbles and replies, with the work folded into one line', () => {
    renderPanel({ messages: MESSAGES });
    expect(screen.getByText('Trim the intro', { selector: '.kator-chat-bubble' })).toBeTruthy();
    expect(screen.getByText('I trimmed the intro to 5 seconds.')).toBeTruthy();
    expect(screen.getByText('Worked 3s · 2 steps')).toBeTruthy();
    // Tool steps read as actions; the raw tool name is only a tooltip.
    expect(screen.getByText('Read the project').closest('li')?.getAttribute('title')).toBe(
      'get_project_summary',
    );
  });

  it('presents a proposal in plain words and routes review or rejection', () => {
    const props = renderPanel({ messages: MESSAGES });
    const card = screen.getByRole('region', { name: 'Proposed edit' });
    expect(card.textContent).toContain('Ready to review');
    expect(card.textContent).toContain('Changes 2 clips · length −1.2s');
    expect(card.textContent).not.toContain('prop-1');
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(props.onReviewProposal).toHaveBeenCalledWith('prop-1');
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(props.onRejectProposal).toHaveBeenCalledWith('prop-1');
  });

  it('explains why an out-of-date proposal cannot be accepted while still allowing review', () => {
    renderPanel({ messages: MESSAGES, activeRevision: 'rev-0004' });
    const card = screen.getByRole('region', { name: 'Proposed edit' });
    expect(card.textContent).toContain('Out of date');
    expect(card.textContent).toContain('The project changed after this was proposed');
    expect(
      (screen.getByRole('button', { name: 'Review changes' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('says why an invalid proposal cannot be applied instead of counting warnings', () => {
    renderPanel({
      messages: MESSAGES,
      proposals: [
        proposal({
          status: 'invalid',
          diff: {
            ...proposal().diff,
            affectedClipIds: [],
            diagnostics: [{ code: 'SOURCE_RANGE_OUT_OF_BOUNDS', message: 'sourceOut exceeds' }],
          },
        }),
      ],
    });
    const card = screen.getByRole('region', { name: 'Proposed edit' });
    expect(card.textContent).toContain('Not valid');
    expect(card.textContent).toContain("goes past the end of a clip's source media");
    expect(card.textContent).not.toContain('warning');
    expect(screen.queryByRole('button', { name: 'Review changes' })).toBeNull();
  });

  it('offers Allow and Decline when a tool permission request is pending', () => {
    const onResolvePermission = vi.fn();
    renderPanel({
      pendingPermission: {
        permissionId: 'perm-1',
        toolName: 'propose_revision',
        summary: 'claude: Trim the intro',
      },
      onResolvePermission,
    });
    expect(screen.getByRole('group', { name: 'Agent permission request' })).toBeTruthy();
    expect(screen.getByText('claude: Trim the intro')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(onResolvePermission).toHaveBeenCalledWith('perm-1', true);
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(onResolvePermission).toHaveBeenCalledWith('perm-1', false);
  });

  it('sends without a separate permission step and names where messages go', () => {
    const props = renderPanel({
      provider: 'claude',
      model: 'claude-sonnet-4-5',
      prompt: 'hi',
    });
    expect(screen.queryByRole('group', { name: 'Agent permission' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(props.onSendMessage).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Model: claude-sonnet-4-5' }));
    expect(screen.getByText(/go to Claude Code CLI/)).toBeTruthy();
  });

  it('sends on Enter, keeps Shift+Enter for a new line', () => {
    const props = renderPanel({ prompt: 'Cut a 15-second version' });
    const box = screen.getByRole('textbox', { name: 'Message the agent' });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(props.onSendMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(props.onSendMessage).toHaveBeenCalledTimes(1);
  });

  it('shows real progress while the agent works and offers Stop instead of Send', () => {
    const running = {
      session: { status: 'running', usage: { available: false } },
    } as unknown as SessionSnapshotResponse;
    const props = renderPanel({
      messages: [MESSAGES[0]!],
      sessionSnap: running,
      turnStartedAtMs: Date.now() - 2000,
      liveEvents: [
        {
          seq: 1,
          type: 'tool.called',
          payload: { toolName: 'find_shots' },
          timestamp: '2026-12-09T10:00:00Z',
        } as never,
      ],
    });
    const status = screen.getByRole('status');
    expect(status.textContent).toMatch(/Working 2s · 1 step/);
    expect(status.textContent).toContain('Looked through the shots');
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop the agent' }));
    expect(props.onCancelSession).toHaveBeenCalled();
  });

  it('offers suggestions only when connected, and fills the composer with one', () => {
    const props = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Make the intro shorter' }));
    expect(props.onPromptChange).toHaveBeenCalledWith('Make the intro shorter');
    cleanup();
    renderPanel({ connected: false });
    expect(screen.getByRole('heading', { name: 'No project open' })).toBeTruthy();
    expect(screen.getByText('Open or create a project from Home to start a session.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Message the agent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make the intro shorter' })).toBeNull();
  });

  it('names the provider and model the first message will use', () => {
    renderPanel({ provider: 'claude', model: 'claude-sonnet-4-5' });
    expect(screen.getByText('Claude Code CLI · claude-sonnet-4-5')).toBeTruthy();
  });

  it('keeps the composer out of the panel when no provider is available', () => {
    const props = renderPanel({
      provider: null,
      model: '',
      onOpenAgentSettings: vi.fn(),
    });
    expect(screen.getByRole('heading', { name: 'No agent providers available' })).toBeTruthy();
    expect(
      screen.getByText(
        'No signed-in Claude Code or Codex CLI is available to this server. You can keep editing manually.',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Provider settings' }));
    expect(props.onOpenAgentSettings).toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: 'Message the agent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('sends with the provider default when no model is chosen', () => {
    const props = renderPanel({
      provider: 'claude',
      model: '',
      prompt: 'Trim the intro',
    });
    expect(screen.getByRole('button', { name: 'Model: default' })).toBeTruthy();
    expect(screen.getByText('Claude Code CLI · Default model')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(props.onSendMessage).toHaveBeenCalledTimes(1);
  });

  it('changes the model from the composer without leaving the chat', () => {
    const props = renderPanel({ provider: 'claude', model: 'claude-sonnet-4-5' });
    fireEvent.click(screen.getByRole('button', { name: 'Model: claude-sonnet-4-5' }));
    const input = screen.getByRole('textbox', { name: 'Model name' }) as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'claude-opus-4-1' } });
    fireEvent.change(input, { target: { value: 'claude-opus-4-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use model' }));
    expect(props.onModelChange).toHaveBeenCalledWith('claude-opus-4-1');
  });

  it('sends attached project media as name and ID references', () => {
    const props = renderPanel({
      prompt: 'Cut this down',
      mediaOptions: [
        { id: 'asset-1', name: 'intro.mp4' },
        { id: 'asset-2', name: 'outro.mp4' },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Attach project media' }));
    fireEvent.click(screen.getByRole('button', { name: 'intro.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'outro.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove outro.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(props.onSendMessage).toHaveBeenCalledWith(
      'Cut this down\n\nAttached project media:\n- intro.mp4 (asset-1)',
    );
    expect(screen.queryByRole('list', { name: 'Attached media' })).toBeNull();
  });

  it('says so when there is no project media to attach', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Attach project media' }));
    expect(screen.getByText(/No media in this project yet/)).toBeTruthy();
  });

  it('switches provider from the icon rail in the model popover', () => {
    const props = renderPanel({ provider: 'claude', model: 'claude-sonnet-4-5' });
    fireEvent.click(screen.getByRole('button', { name: 'Model: claude-sonnet-4-5' }));
    const rail = within(screen.getByRole('group', { name: 'Agent provider' }));
    const other = rail
      .getAllByRole('button')
      .find((button) => button.getAttribute('aria-pressed') !== 'true');
    fireEvent.click(other!);
    expect(props.onProviderChange).toHaveBeenCalledTimes(1);
    expect(props.onProviderChange).not.toHaveBeenCalledWith('claude');
  });

  it('returns to the provider default from the model popover', () => {
    const props = renderPanel({ provider: 'claude', model: 'claude-sonnet-4-5' });
    fireEvent.click(screen.getByRole('button', { name: 'Model: claude-sonnet-4-5' }));
    fireEvent.click(screen.getByRole('button', { name: /Provider default/ }));
    expect(props.onModelChange).toHaveBeenCalledWith('');
  });

  it('shows catalog models and reasoning levels in the picker', () => {
    const onReasoningChange = vi.fn();
    const props = renderPanel({
      provider: 'claude',
      model: 'claude-opus-5-5',
      modelOptions: [
        {
          id: 'claude-opus-5-5',
          label: 'Claude Opus 5.5',
          isDefault: true,
          defaultReasoningEffort: 'medium',
          reasoningEfforts: [
            { id: 'low', label: 'Low' },
            { id: 'medium', label: 'Medium' },
            { id: 'high', label: 'High' },
          ],
        },
        {
          id: 'claude-sonnet-5-5',
          label: 'Claude Sonnet 5.5',
          defaultReasoningEffort: 'high',
          reasoningEfforts: [
            { id: 'low', label: 'Low' },
            { id: 'high', label: 'High' },
          ],
        },
      ],
      reasoningEffort: 'medium',
      onReasoningChange,
    });
    expect(
      screen.getByRole('button', { name: 'Model: Claude Opus 5.5, reasoning Medium' }),
    ).toBeTruthy();
    expect(screen.getByText('Claude Code CLI · Claude Opus 5.5 · Medium')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: 'Model: Claude Opus 5.5, reasoning Medium' }),
    );
    const search = screen.getByRole('searchbox', { name: 'Search models' });
    fireEvent.change(search, { target: { value: 'sonnet' } });
    fireEvent.input(search, { target: { value: 'sonnet' } });
    expect(screen.queryByRole('button', { name: 'Claude Opus 5.5' })).toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.input(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Claude Sonnet 5.5' }));
    expect(props.onModelChange).toHaveBeenCalledWith('claude-sonnet-5-5');
    fireEvent.click(screen.getByRole('button', { name: 'High' }));
    expect(onReasoningChange).toHaveBeenCalledWith('high');

    fireEvent.click(screen.getByRole('button', { name: /Custom model/ }));
    const input = screen.getByRole('textbox', { name: 'Model name' }) as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'claude-custom' } });
    fireEvent.change(input, { target: { value: 'claude-custom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use model' }));
    expect(props.onModelChange).toHaveBeenCalledWith('claude-custom');
  });

  it('says that changing provider starts a new session', () => {
    const idle = {
      session: { status: 'idle', provider: 'claude', usage: { available: false } },
    } as unknown as SessionSnapshotResponse;
    renderPanel({ provider: 'mock', sessionSnap: idle });
    const note = screen.getByRole('note').textContent ?? '';
    expect(note).toContain('starts a new Mock (CI) session');
    expect(note).toContain('stays with Claude Code CLI');
  });

  it('copies a reply and confirms it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    renderPanel({ messages: MESSAGES });
    fireEvent.click(screen.getByRole('button', { name: 'Copy reply' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('I trimmed the intro to 5 seconds.'),
    );
    expect(screen.getByRole('status').textContent).toBe('Copied');
  });
});
