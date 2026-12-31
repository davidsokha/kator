// @vitest-environment jsdom
import { createAgent } from '@ui-sdk/react/agent';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProposalRecord } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import type { ProviderKind } from '@kator/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionSnapshotResponse } from '../agent-client.js';
import {
  AgentChatPanel,
  formatWorkedDuration,
  formatUsage,
  formatWorkTitle,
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
    summary: 'Tighten the intro',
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
    activity: [
      {
        kind: 'tools',
        seq: 2,
        calls: [
          { name: 'get_project_summary', seq: 2, state: 'done' },
          { name: 'propose_revision', seq: 3, state: 'failed' },
          { name: 'propose_revision', seq: 4, state: 'done' },
        ],
      },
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
    onAcceptProposal: vi.fn(),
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
    expect(formatWorkTitle('worked', undefined)).toBe('Worked');
    expect(formatWorkTitle('worked', 63_000)).toBe('Worked for 1m 03s');
    expect(formatWorkTitle('working', 200)).toBe('Working');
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
      text: '',
      failed: true,
      notice: 'agent.turnFailed',
    });
    expect(turnReply({ status: 'completed', completionText: '', notes: ['a', 'b'] })).toEqual({
      text: 'b',
      failed: false,
    });
    expect(turnReply({ status: 'cancelled', completionText: '', notes: ['Half a'] })).toEqual({
      text: '',
      failed: false,
      notice: 'agent.sessionCancelled',
    });
    expect(turnReply({ status: 'completed', completionText: ' ', notes: [] })).toEqual({
      text: '',
      failed: false,
      notice: 'agent.turnWithoutReply',
    });
  });

  it('shows a turn without a reply in the current language', () => {
    renderPanel({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          text: '',
          notice: 'agent.turnWithoutReply',
          timestamp: '2026-12-09T10:00:00Z',
        },
      ],
    });
    expect(screen.getByText('The agent finished without writing a reply.')).toBeTruthy();
  });

  it('says which earlier messages a new provider session was given', () => {
    const message = (provider: ProviderKind, omitted: number) => ({
      id: provider,
      role: 'user' as const,
      text: provider,
      sharedHistory: { included: 4, omitted, provider },
      timestamp: '2026-12-25T10:00:00Z',
    });
    // Neither provider is available any more; both keep their name and logo.
    renderPanel({
      providerOptions: [],
      messages: [message('claude', 0), message('antigravity', 3)],
    });
    const lines = [...document.querySelectorAll('.kator-chat-shared')];
    expect(lines.map((line) => line.textContent)).toEqual([
      'Earlier messages shared with Claude Code',
      '4 of 7 earlier messages shared with Antigravity',
    ]);
    expect(lines.every((line) => line.querySelector('svg, img'))).toBe(true);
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
          activity: [{ kind: 'note', seq: 1, text: 'Inspected project summary.' }],
          timestamp: '2026-12-09T10:00:05Z',
        },
      ],
    });
    const error = screen.getByText('Tool "bash" is not allowed');
    expect(error.parentElement?.textContent).toContain('The agent could not finish.');
  });
});

describe('AgentChatPanel', () => {
  it('shows the conversation as bubbles and replies, with the work folded into one line', () => {
    renderPanel({ messages: MESSAGES });
    expect(screen.getByText('Trim the intro', { selector: '.kator-chat-bubble' })).toBeTruthy();
    expect(screen.getByText('I trimmed the intro to 5 seconds.')).toBeTruthy();
    const work = screen.getByText('Worked for 3s').closest('details')!;
    expect(work.open).toBe(false);
    expect(work.textContent).toContain('Read the project, proposed an edit · 1 failed');
  });

  it('presents a proposal in plain words and routes review or rejection', () => {
    const props = renderPanel({ messages: MESSAGES });
    const card = screen.getByRole('region', { name: 'Proposed edit' });
    expect(card.textContent).toContain('Tighten the intro');
    expect(card.textContent).toContain('Changes 2 clips · length −1.2s');
    expect(card.textContent).not.toContain('prop-1');
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(props.onReviewProposal).toHaveBeenCalledWith('prop-1');
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(props.onRejectProposal).toHaveBeenCalledWith('prop-1');
  });

  it('accepts the exact proposal without opening review', () => {
    const edit = proposal();
    const props = renderPanel({ messages: MESSAGES, proposals: [edit] });
    const accept = screen.getByRole('button', { name: 'Accept' });
    expect(accept.hasAttribute('data-agent-confirm')).toBe(true);
    fireEvent.click(accept);
    expect(props.onAcceptProposal).toHaveBeenCalledWith(edit);
    expect(props.onReviewProposal).not.toHaveBeenCalled();
  });

  it('says that the export waits for this edit, and only while it can be accepted', () => {
    const queued = 'The export starts after you accept this edit.';
    renderPanel({ messages: MESSAGES, queuedExportProposalId: 'prop-1' });
    expect(screen.getByText(queued)).toBeTruthy();
    cleanup();
    renderPanel({ messages: MESSAGES, queuedExportProposalId: 'prop-1', activeRevision: 'rev-9' });
    expect(screen.queryByText(queued)).toBeNull();
    cleanup();
    renderPanel({ messages: MESSAGES, queuedExportProposalId: 'other' });
    expect(screen.queryByText(queued)).toBeNull();
    cleanup();
    renderPanel({
      messages: MESSAGES,
      queuedExportProposalId: 'prop-1',
      applyingProposalId: 'prop-1',
    });
    expect(screen.getByText('Applying the edit. The export starts next.')).toBeTruthy();
  });

  it('requires review for warnings', () => {
    renderPanel({
      messages: MESSAGES,
      proposals: [
        proposal({
          diff: {
            ...proposal().diff,
            diagnostics: [
              { code: 'SOURCE_RANGE_OUT_OF_BOUNDS', severity: 'warning', message: 'Check timing' },
            ],
          },
        }),
      ],
    });
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy();
  });

  it('prevents duplicate decisions while a request is pending', () => {
    const props = renderPanel({ messages: MESSAGES, decisionBusy: true });
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(props.onAcceptProposal).not.toHaveBeenCalled();
    expect(props.onRejectProposal).not.toHaveBeenCalled();
  });

  it('explains why an out-of-date proposal cannot be accepted while still allowing review', () => {
    renderPanel({ messages: MESSAGES, activeRevision: 'rev-0004' });
    const card = screen.getByRole('region', { name: 'Proposed edit' });
    expect(card.textContent).toContain('Out of date');
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(card.textContent).toContain('The project changed after this was proposed');
    expect((screen.getByRole('button', { name: 'Review' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('offers to propose an out-of-date edit again, unless editing is paused', () => {
    const onProposeAgain = vi.fn();
    const props = { messages: MESSAGES, activeRevision: 'rev-0004', onProposeAgain };
    renderPanel(props);
    fireEvent.click(screen.getByRole('button', { name: 'Propose again' }));
    expect(onProposeAgain).toHaveBeenCalledWith(expect.objectContaining({ proposalId: 'prop-1' }));
    cleanup();
    renderPanel({ ...props, hasUnreconciled: true });
    expect(screen.queryByRole('button', { name: 'Propose again' })).toBeNull();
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
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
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

  it('says that sound is sent, and to whom, before an agent listens', () => {
    renderPanel({
      editMode: 'full',
      pendingPermission: {
        permissionId: 'perm-2',
        toolName: 'listen_to_edit',
        summary: 'codex: listen to the edit',
      },
    });
    const card = screen.getByRole('group', { name: 'Agent permission request' });
    expect(card.textContent).toContain('Let the agent hear this edit?');
    expect(card.textContent).toContain('including voices in your footage');
    expect(card.textContent).not.toContain('stage');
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
    expect(screen.getByTitle(/go to Claude Code CLI/)).toBeTruthy();
  });

  it('sends on Enter, keeps Shift+Enter for a new line', () => {
    const props = renderPanel({ prompt: 'Cut a 15-second version' });
    const box = screen.getByRole('textbox', { name: 'Message the agent' });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(props.onSendMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(props.onSendMessage).toHaveBeenCalledTimes(1);
  });

  describe('while the agent works', () => {
    const running = {
      session: { status: 'running', usage: { available: false } },
    } as unknown as SessionSnapshotResponse;
    const events = (...list: [string, Record<string, unknown>][]) =>
      list.map(([type, payload], index) => ({ seq: index + 1, type, payload }) as never);
    const called = (toolName: string): [string, Record<string, unknown>] => [
      'tool.called',
      { toolName },
    ];

    it('says what it is doing now and offers Stop instead of Send', () => {
      const props = renderPanel({
        messages: [MESSAGES[0]!],
        sessionSnap: running,
        turnStartedAtMs: Date.now() - 2000,
        liveEvents: events(called('find_shots')),
      });
      expect(screen.getByText('Working for 2s')).toBeTruthy();
      expect(screen.getByRole('status').textContent).toBe('Looking through the shots');
      expect(screen.queryByText('Looked through the shots')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Stop the agent' }));
      expect(props.onCancelSession).toHaveBeenCalled();
      expect(screen.getByRole('status').textContent).toBe('Stopping…');
    });

    it('thinks between actions and keeps the whole sentence it streamed', () => {
      renderPanel({
        messages: [MESSAGES[0]!],
        sessionSnap: running,
        liveEvents: events(
          ['assistant.delta', { text: "I'll look " }],
          ['assistant.delta', { text: 'at the footage.' }],
          called('find_shots'),
          ['tool.finished', { toolName: 'find_shots', callSeq: 3, ok: true }],
        ),
      });
      expect(screen.getByText("I'll look at the footage.")).toBeTruthy();
      expect(screen.getByText('Looked through the shots')).toBeTruthy();
      expect(screen.getByRole('status').textContent).toBe('Thinking');
    });

    it('thinks as soon as a message is sent', () => {
      renderPanel({ messages: [MESSAGES[0]!], turnStartedAtMs: Date.now() });
      expect(screen.getByRole('status').textContent).toBe('Thinking');
    });

    it('says a failed action failed and names an unknown tool', () => {
      renderPanel({
        messages: [MESSAGES[0]!],
        sessionSnap: running,
        liveEvents: events(called('bash'), ['tool.finished', { callSeq: 1, ok: false }]),
      });
      expect(screen.getByText('Using bash · failed')).toBeTruthy();
    });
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
    expect(screen.getByRole('button', { name: 'Model: claude-sonnet-4-5' })).toBeTruthy();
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

  it('attaches project media and shows what was sent', () => {
    const mediaOptions = [
      { id: 'asset-1', name: 'intro.mp4', kind: 'video' as const, thumbnailUrl: 'http://k/1' },
      { id: 'asset-2', name: 'outro.mp4', kind: 'video' as const },
    ];
    const props = renderPanel({
      mediaOptions,
      attachedIds: ['asset-2'],
      onAttachedChange: vi.fn(),
      messages: [{ ...MESSAGES[0]!, media: [{ id: 'asset-1', name: 'intro.mp4' }] }],
    });
    const sent = document.querySelector('.kator-chat-bubble')!;
    expect(sent.textContent).toBe('intro.mp4Trim the intro');
    expect(sent.querySelector('img')?.getAttribute('src')).toBe('http://k/1');
    fireEvent.click(screen.getByRole('button', { name: 'Attach project media' }));
    fireEvent.click(screen.getByRole('button', { name: 'intro.mp4' }));
    expect(props.onAttachedChange).toHaveBeenLastCalledWith(['asset-2', 'asset-1']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove outro.mp4' }));
    expect(props.onAttachedChange).toHaveBeenLastCalledWith([]);
  });

  it('names the clips an edit changes, or counts them when a name is missing', () => {
    const clipNames = new Map([['clip-01', 'beach']]);
    const card = () => screen.getByRole('region', { name: 'Proposed edit' }).textContent;
    renderPanel({ messages: MESSAGES, clipNames });
    expect(card()).toContain('Changes 2 clips');
    cleanup();
    renderPanel({ messages: MESSAGES, clipNames: clipNames.set('clip-02', 'harbour') });
    expect(card()).toContain('Changes beach, harbour · length −1.2s');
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

  it('keeps the composer free of a provider-switch note when switching providers', () => {
    const idle = {
      session: { status: 'idle', provider: 'claude', usage: { available: false } },
    } as unknown as SessionSnapshotResponse;
    renderPanel({ provider: 'mock', sessionSnap: idle });
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('copies a reply and confirms it', async () => {
    const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let resolveCopy!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    );
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    try {
      renderPanel({ messages: MESSAGES });
      fireEvent.click(screen.getByRole('button', { name: 'Copy reply' }));
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith('I trimmed the intro to 5 seconds.'),
      );
      expect(screen.queryByRole('status')).toBeNull();
      resolveCopy();
      expect((await screen.findByRole('status')).textContent).toBe('Copied');
    } finally {
      if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});

describe('conversation presentation', () => {
  const agent = createAgent({ allow: (step) => !step.confirm });
  it('requires user confirmation before an agent can raise edit permissions', async () => {
    const onEditModeChange = vi.fn();
    renderPanel({ onEditModeChange });
    const model = screen.getByRole('button', { name: /^Model: / });
    expect(model.title).toMatch(/Messages, project details and requested contact sheets go to/);
    fireEvent.click(model);
    const mode = screen.getByRole('button', { name: 'Edit mode: Propose edits' });
    fireEvent.pointerDown(mode);
    fireEvent.click(mode);
    // Its choices are part of the model menu, so using them leaves that open.
    fireEvent.pointerDown(screen.getByRole('button', { name: /^Auto edit/ }));
    expect(mode.isConnected).toBe(true);
    for (const ref of ['Auto edit', 'Full access']) {
      expect(agent.snapshot().some((item) => item.label === ref)).toBe(true);
      expect((await agent.act({ steps: [{ ref, action: 'press' }] })).ok).toBe(false);
    }
    expect(onEditModeChange).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: /^Auto edit/ })).toBeNull();
    expect(mode.isConnected).toBe(true);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(mode.isConnected).toBe(false);
  });

  it('formats Khmer lists and keeps external resources inert', () => {
    renderPanel({
      messages: [
        {
          ...MESSAGES[1]!,
          text: '**កាត់ត**\n\n- **Cue 1**\n- [blocked](javascript:alert)\n- ![photo](https://example.org/x)\n\n<img src="bad">\n\n[safe](https://example.org)',
        },
      ],
    });
    const log = screen.getByRole('log');
    expect(log.querySelector('strong')?.textContent).toBe('កាត់ត');
    expect(log.querySelectorAll('li strong')).toHaveLength(1);
    expect(log.querySelector('img')).toBeNull();
    expect(log.querySelectorAll('a')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'safe' }).getAttribute('rel')).toContain('noreferrer');
  });
  it('keeps accepted edits compact and preserves revision details', () => {
    renderPanel({ messages: MESSAGES, proposals: [proposal({ status: 'applied' })] });
    const receipt = screen.getByText('Accepted').closest('details')!;
    expect(receipt.open).toBe(false);
    fireEvent.click(receipt.querySelector('summary')!);
    expect(receipt.open).toBe(true);
    expect(receipt.textContent).toContain('rev-0003');
  });

  it('hides the Accepted badge outside propose edits mode while keeping the receipt', () => {
    for (const editMode of ['auto', 'full'] as const) {
      renderPanel({
        editMode,
        messages: MESSAGES,
        proposals: [proposal({ status: 'applied' })],
      });
      expect(screen.queryByText('Accepted')).toBeNull();
      const receipt = screen.getByText('2 clips').closest('details')!;
      fireEvent.click(receipt.querySelector('summary')!);
      expect(receipt.textContent).toContain('rev-0003');
      cleanup();
    }
  });

  it('shows a removable Refining chip for a pending proposal and falls back to the notice when dismissed', () => {
    const onSendMessage = vi.fn();
    renderPanel({
      messages: MESSAGES,
      proposals: [proposal({ status: 'reviewable' })],
      prompt: 'Make it punchier',
      onSendMessage,
    });
    expect(screen.getByText('Refining: Tighten the intro')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSendMessage).toHaveBeenCalledWith({ refiningProposalId: 'prop-1' });

    fireEvent.click(screen.getByRole('button', { name: 'Stop refining pending edit' }));
    expect(screen.queryByText('Refining: Tighten the intro')).toBeNull();
    expect(
      screen.getByText(
        "Your next message won't include the pending edit. Accept it first to build on it.",
      ),
    ).toBeTruthy();
    cleanup();

    renderPanel({ messages: MESSAGES, proposals: [proposal({ status: 'applied' })] });
    expect(screen.queryByText(/Refining:/)).toBeNull();
  });

  it('shows Undo on the latest applied receipt only when undoableProposalId matches', () => {
    const onUndoApplied = vi.fn();
    renderPanel({
      messages: MESSAGES,
      proposals: [proposal({ status: 'applied' })],
      undoableProposalId: 'prop-1',
      onUndoApplied,
    });
    const receipt = screen.getByText('Accepted').closest('details')!;
    fireEvent.click(receipt.querySelector('summary')!);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndoApplied).toHaveBeenCalledTimes(1);
    cleanup();

    renderPanel({
      messages: MESSAGES,
      proposals: [proposal({ status: 'applied' })],
      undoableProposalId: 'prop-other',
      onUndoApplied,
    });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('surfaces real local task progress in LiveWork only when reported by the server', () => {
    renderPanel({
      sessionSnap: {
        session: {
          sessionId: 'sess-live',
          projectId: 'proj-1',
          provider: 'mock',
          model: 'mock-v1',
          threadId: 'thread-1',
          baseRevision: 'rev-0003',
          status: 'running',
          lastSeq: 1,
          consentGranted: true,
          providerResumable: false,
          providerSessionRef: null,
          usage: {
            available: false,
            inputTokens: null,
            outputTokens: null,
            estimatedCostUsd: null,
            latencyMs: null,
          },
          createdAt: '2026-12-29T00:00:00.000Z',
          updatedAt: '2026-12-29T00:00:00.000Z',
        },
        events: [
          {
            seq: 1,
            sessionId: 'sess-live',
            type: 'tool.called',
            payload: { toolName: 'transcribe_asset' },
            timestamp: '2026-12-29T00:00:01.000Z',
          },
        ],
        proposals: [],
      },
      liveEvents: [
        {
          seq: 1,
          sessionId: 'sess-live',
          type: 'tool.called',
          payload: { toolName: 'transcribe_asset' },
          timestamp: '2026-12-29T00:00:01.000Z',
        },
      ],
      activeLocalTasks: [
        {
          taskId: 'task-1',
          assetId: 'asset-1',
          kind: 'asr',
          state: 'running',
          progress: 0.42,
          errorCode: null,
          createdAt: '2026-12-29T00:00:01.000Z',
          startedAt: '2026-12-29T00:00:01.000Z',
          finishedAt: null,
        },
      ],
      turnStartedAtMs: Date.now() - 2000,
    });
    expect(screen.getByRole('status').textContent).toContain('42%');
  });
  it('pauses following while reading, then jumps to the newest turn', () => {
    renderPanel({ messages: MESSAGES });
    const log = screen.getByRole('log');
    Object.defineProperties(log, { scrollHeight: { value: 800 }, clientHeight: { value: 300 } });
    fireEvent.scroll(log);
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
    expect(log.scrollTop).toBe(800);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
  });
  it('does not submit an IME composition and refuses unapproved agent send', async () => {
    const props = renderPanel({ prompt: 'កាត់ត' });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message the agent' }), {
      key: 'Enter',
      isComposing: true,
    });
    expect(agent.snapshot().some((item) => item.label === 'Send')).toBe(true);
    expect((await agent.act({ steps: [{ ref: 'Send', action: 'press' }] })).ok).toBe(false);
    expect(props.onSendMessage).not.toHaveBeenCalled();
  });
});
