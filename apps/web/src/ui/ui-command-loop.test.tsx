// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import type { UiCommandEnvelope, UiCommandResult } from '@kator/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorShell } from '../editor/EditorShell.js';
import type { WorkspaceProjectView } from '../editor/workspace-store.js';
import { KatorUiBridgeRegistry, createKatorUiBridge } from './agent-bridge.js';
import {
  createWindowClientId,
  parseUiCommand,
  startUiCommandLoop,
  type UiCommandTransport,
} from './ui-command-loop.js';

const CLIENT = 'win-test-client-1';
const PROJECT = 'proj-a';

const stops: Array<() => void> = [];
afterEach(() => {
  while (stops.length > 0) stops.pop()?.();
  cleanup();
});

/** An in-memory server: commands pushed here are handed to the next (or open) poll. */
function fakeTransport() {
  const queue: unknown[] = [];
  let wake: (() => void) | null = null;
  const results: Array<{ commandId: string; result: UiCommandResult }> = [];
  const calls = { register: 0, disconnect: 0, polls: 0 };
  let failNextPollWith: unknown = null;

  const transport: UiCommandTransport = {
    async registerUiClient() {
      calls.register += 1;
      return {};
    },
    pollUiCommands(_projectId, _clientId, signal) {
      calls.polls += 1;
      if (failNextPollWith) {
        const err = failNextPollWith;
        failNextPollWith = null;
        return Promise.reject(err);
      }
      if (queue.length > 0) return Promise.resolve(queue.splice(0));
      return new Promise((resolve) => {
        wake = () => {
          wake = null;
          resolve(queue.splice(0));
        };
        signal.addEventListener('abort', () => resolve([]), { once: true });
      });
    },
    async postUiCommandResult(_projectId, _clientId, commandId, result) {
      results.push({ commandId, result });
      return {};
    },
    async disconnectUiClient() {
      calls.disconnect += 1;
      return {};
    },
  };
  return {
    transport,
    results,
    calls,
    push(...envelopes: unknown[]) {
      queue.push(...envelopes);
      wake?.();
    },
    failNextPoll(err: unknown) {
      failNextPollWith = err;
    },
  };
}

function envelope(
  commandId: string,
  command: unknown,
  overrides: Partial<UiCommandEnvelope> = {},
): Record<string, unknown> {
  return {
    commandId,
    clientId: CLIENT,
    projectId: PROJECT,
    command,
    expiresAt: new Date(Date.now() + 5_000).toISOString(),
    ...overrides,
  };
}

function bridgeWithSpies() {
  const registry = new KatorUiBridgeRegistry();
  const seek = vi.fn((seconds: number) => ({ ok: true as const, state: { seconds } }));
  const noop = vi.fn(() => ({ ok: true as const, state: {} }));
  registry.register(
    createKatorUiBridge({
      clientId: CLIENT,
      projectId: PROJECT,
      tools: { seek, select_clip: noop, select_media: noop, open_tab: noop },
    }),
  );
  return { registry, seek, noop };
}

function start(transport: UiCommandTransport, registry: KatorUiBridgeRegistry) {
  const stop = startUiCommandLoop({
    transport,
    registry,
    projectId: PROJECT,
    clientId: CLIENT,
    retryMs: 5,
  });
  stops.push(stop);
  return stop;
}

describe('startUiCommandLoop', () => {
  it('runs an addressed command through the bridge and answers once', async () => {
    const server = fakeTransport();
    const { registry, seek } = bridgeWithSpies();
    start(server.transport, registry);
    const cmd = envelope('uic-1', { tool: 'seek', seconds: 2 });
    server.push(cmd, cmd); // A repeated delivery must not run twice.
    await waitFor(() => expect(server.results).toHaveLength(1));
    expect(seek).toHaveBeenCalledTimes(1);
    expect(server.results[0]).toEqual({
      commandId: 'uic-1',
      result: { ok: true, state: { seconds: 2 } },
    });
    expect(server.calls.register).toBe(1);
  });

  it('refuses commands for another window or project without touching the UI', async () => {
    const server = fakeTransport();
    const { registry, seek } = bridgeWithSpies();
    start(server.transport, registry);
    server.push(
      envelope('uic-a', { tool: 'seek', seconds: 1 }, { clientId: 'win-someone-else' }),
      envelope('uic-b', { tool: 'seek', seconds: 1 }, { projectId: 'proj-other' }),
    );
    await waitFor(() => expect(server.results).toHaveLength(2));
    expect(seek).not.toHaveBeenCalled();
    for (const entry of server.results) {
      expect(entry.result).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });
    }
  });

  it('refuses commands outside the typed allowlist', async () => {
    const server = fakeTransport();
    const { registry, seek, noop } = bridgeWithSpies();
    start(server.transport, registry);
    server.push(
      envelope('uic-1', { tool: 'eval', code: 'alert(1)' }),
      envelope('uic-2', { tool: 'seek', seconds: 1, selector: '#x' }),
      envelope('uic-3', { tool: 'open_tab', tab: 'settings' }),
    );
    await waitFor(() => expect(server.results).toHaveLength(3));
    expect(seek).not.toHaveBeenCalled();
    expect(noop).not.toHaveBeenCalled();
    expect(server.results.every((r) => !r.result.ok)).toBe(true);
  });

  it('skips expired commands instead of running them late', async () => {
    const server = fakeTransport();
    const { registry, seek } = bridgeWithSpies();
    start(server.transport, registry);
    server.push(
      envelope('uic-old', { tool: 'seek', seconds: 1 }, { expiresAt: new Date(0).toISOString() }),
      envelope('uic-new', { tool: 'seek', seconds: 2 }),
    );
    await waitFor(() => expect(server.results).toHaveLength(1));
    expect(server.results[0]?.commandId).toBe('uic-new');
    expect(seek).toHaveBeenCalledTimes(1);
  });

  it('hands over staged edits one at a time, and only well-formed ones', async () => {
    const server = fakeTransport();
    const { registry } = bridgeWithSpies();
    const running: Array<() => void> = [];
    const onProposalStaged = vi.fn(() => new Promise<void>((resolve) => running.push(resolve)));
    stops.push(
      startUiCommandLoop({
        transport: server.transport,
        registry,
        projectId: PROJECT,
        clientId: CLIENT,
        onProposalStaged,
      }),
    );
    server.push(
      envelope('uic-1', { tool: 'proposal_staged', proposalId: 'prop-1', mode: 'full' }),
      envelope('uic-2', { tool: 'proposal_staged', proposalId: 'prop-2' }),
      envelope('uic-3', { tool: 'proposal_staged', proposalId: 'prop-3' }),
    );
    await waitFor(() => expect(running).toHaveLength(1));
    expect(onProposalStaged.mock.calls).toEqual([['prop-2']]);
    expect(server.results.map((r) => r.result.ok)).toEqual([false]);
    running[0]!();
    await waitFor(() => expect(running).toHaveLength(2));
    expect(server.results).toHaveLength(2);
    running[1]!();
    await waitFor(() => expect(server.results).toHaveLength(3));
  });

  it('starts an export only for a request that names nothing', async () => {
    const server = fakeTransport();
    const { registry } = bridgeWithSpies();
    const onStartExport = vi.fn(() => Promise.resolve({ ok: true as const, state: {} }));
    stops.push(
      startUiCommandLoop({
        transport: server.transport,
        registry,
        projectId: PROJECT,
        clientId: CLIENT,
        onStartExport,
      }),
    );
    server.push(
      envelope('uic-1', { tool: 'start_export', source: 'chat', outputDirectory: '/tmp' }),
      envelope('uic-2', { tool: 'start_export' }),
      envelope('uic-3', { tool: 'start_export', source: 'elsewhere' }),
      envelope('uic-4', { tool: 'start_export', source: 'chat' }),
      envelope('uic-5', { tool: 'start_export', source: 'outside' }),
    );
    await waitFor(() => expect(server.results).toHaveLength(5));
    expect(server.results.map((r) => r.result.ok)).toEqual([false, false, false, true, true]);
    expect(onStartExport.mock.calls).toEqual([['chat'], ['outside']]);
  });

  it('registers again when the server no longer knows the window', async () => {
    const server = fakeTransport();
    const { registry } = bridgeWithSpies();
    server.failNextPoll(
      Object.assign(new Error('UI_CLIENT_UNAVAILABLE: gone'), {
        code: 'UI_CLIENT_UNAVAILABLE',
        status: 404,
      }),
    );
    start(server.transport, registry);
    await waitFor(() => expect(server.calls.register).toBe(2));
  });

  it('stop aborts the open poll and disconnects the window', async () => {
    const server = fakeTransport();
    const { registry } = bridgeWithSpies();
    const stop = start(server.transport, registry);
    await waitFor(() => expect(server.calls.polls).toBe(1));
    stop();
    stop();
    expect(server.calls.disconnect).toBe(1);
  });
});

describe('parseUiCommand and window identity', () => {
  it('accepts only the four typed commands', () => {
    expect(parseUiCommand({ tool: 'select_media', mediaId: null })).toEqual({
      tool: 'select_media',
      mediaId: null,
    });
    expect(parseUiCommand({ tool: 'select_clip', clipId: '"><img>' })).toBeNull();
    expect(parseUiCommand({ tool: 'seek', seconds: -1 })).toBeNull();
    expect(parseUiCommand(null)).toBeNull();
  });

  it('creates a different id for every window', () => {
    const a = createWindowClientId();
    const b = createWindowClientId();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^win-[A-Za-z0-9_-]{8,}$/);
  });
});

describe('EditorShell with the command loop', () => {
  it('a server command seeks and selects in the addressed window only', async () => {
    function project(projectId: string, clipId: string): WorkspaceProjectView {
      return {
        projectId,
        projectName: projectId,
        revision: 'rev-0001',
        fpsNumerator: 30000,
        fpsDenominator: 1001,
        media: [
          {
            id: `${projectId}-m1`,
            name: 'shot.mp4',
            kind: 'video',
            durationSeconds: 10,
            timebaseNumerator: 30000,
            timebaseDenominator: 1001,
            status: 'ready',
          },
        ],
        tracks: [{ id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false }],
        clips: [
          {
            id: clipId,
            mediaId: `${projectId}-m1`,
            trackId: 'v1',
            label: 'Intro',
            startTime: createRationalTime('0', 30000, 1001),
            durationTime: createRationalTime('300', 30000, 1001),
            locked: false,
            missing: false,
          },
        ],
      };
    }
    // Each browser window has its own registry; the server picks the window.
    const registry1 = new KatorUiBridgeRegistry();
    const registry2 = new KatorUiBridgeRegistry();
    render(
      <div>
        <div data-testid="w1">
          <EditorShell
            clientId="layout"
            uiClientId={CLIENT}
            initialProject={project(PROJECT, 'clip-a1')}
            uiBridgeRegistry={registry1}
          />
        </div>
        <div data-testid="w2">
          <EditorShell
            clientId="layout"
            uiClientId="win-test-client-2"
            initialProject={project(PROJECT, 'clip-a1')}
            uiBridgeRegistry={registry2}
          />
        </div>
      </div>,
    );

    const server = fakeTransport();
    start(server.transport, registry1);
    await act(async () => {
      server.push(
        envelope('uic-1', { tool: 'seek', seconds: 3 }),
        envelope('uic-2', { tool: 'select_clip', clipId: 'clip-a1' }),
      );
      await waitFor(() => expect(server.results).toHaveLength(2));
    });
    expect(server.results.map((r) => r.result.ok)).toEqual([true, true]);
    expect(within(screen.getByTestId('w1')).getAllByText('00:00:03.003')[0]).toBeTruthy();
    expect(within(screen.getByTestId('w2')).queryAllByText('00:00:03.003')).toHaveLength(0);
  });
});
