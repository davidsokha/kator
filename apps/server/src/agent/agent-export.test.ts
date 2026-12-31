import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProposalRecord } from '@kator/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callNativeKatorTool,
  chatInstructions,
  KATOR_NATIVE_INSTRUCTIONS,
  KATOR_NATIVE_TOOLS,
  nativeTools,
  type NativeToolOutcome,
  type NativeTurnState,
} from './cli-runner.js';
import type { ProviderAdapter, ProviderTurnContext } from './provider-adapter.js';
import { SessionManager } from './session-manager.js';
import { UiClientHub } from './ui-client-hub.js';
import { createProjectFromMedia } from '../project-launch.js';
import { execFileSync } from 'node:child_process';
import { resolveRuntimeTool } from '../runtime-tools.js';

const TARGET = 'win-export-test-0001';

describe('export_sequence', () => {
  let dir: string;
  let project: ReturnType<typeof createProjectFromMedia>;
  const sessionManagers: SessionManager[] = [];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-agent-export-test-'));
    const media = path.join(dir, 'media');
    fs.mkdirSync(media);
    execFileSync(resolveRuntimeTool('ffmpeg'), [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=red:s=320x180:r=30:d=1'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
      path.join(media, 'a.mp4'),
    ]);
    project = createProjectFromMedia({
      projectDir: path.join(dir, 'p.kator'),
      mediaDir: media,
      stateDir: path.join(dir, 'state'),
    });
  });
  afterEach(async () => {
    while (sessionManagers.length > 0) {
      const sm = sessionManagers.pop()!;
      sm.diagnostics.stopIdleRetention();
      await sm.diagnostics.flush();
    }
    project.manager.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function run(
    answer: boolean | null,
    calls: (ctx: ProviderTurnContext, state: NativeTurnState) => Promise<NativeToolOutcome>,
  ) {
    let outcome!: NativeToolOutcome;
    const state: NativeTurnState = { toolCalls: 0 };
    const turn = async (ctx: ProviderTurnContext) => {
      outcome = await calls(ctx, state);
      return {
        ...state,
        ...{ threadId: 't', message: 'ok', providerResumable: false, providerSessionRef: null },
        usage: { available: false, inputTokens: null, outputTokens: null, estimatedCostUsd: null },
      };
    };
    const projectId = project.manager.readState().metadata.projectId;
    const uiClients = new UiClientHub({ sweepIntervalMs: 60_000 });
    const target = { projectId, clientId: TARGET };
    uiClients.register(target);
    const sent: unknown[] = [];
    void uiClients.poll(target).then((commands) => {
      for (const { commandId, command } of commands) {
        sent.push(command);
        uiClients.submitResult(target, commandId, { ok: true, state: { started: true } });
      }
    });
    const sm = new SessionManager(project.manager, {
      adapters: [{ kind: 'mock', runTurn: turn } as unknown as ProviderAdapter],
      // As in the app: everything else is allowed, but an export is still asked about.
      autoApprovePermissions: true,
      uiClients,
    });
    sessionManagers.push(sm);
    const { sessionId } = sm.startSession({
      ...{ provider: 'mock', model: 'm', prompt: 'x', consentGranted: true, uiClientId: TARGET },
    });
    if (answer !== null) {
      const asked = await vi.waitFor(() => {
        const [found] = project.manager.store.listPendingPermissionsForSession(sessionId);
        if (!found) throw new Error('not asked yet');
        return found;
      });
      expect(asked).toMatchObject({ toolName: 'export_sequence', scope: 'propose' });
      expect(sent).toEqual([]);
      sm.resolvePermission(asked.permissionId, answer);
    }
    await sm.waitForSessionSettled(sessionId);
    uiClients.close();
    const completed = sm
      .getSessionSnapshot(sessionId)
      .events.find((e) => e.type === 'session.completed')?.payload;
    return { outcome, sent, completed };
  }
  const ask = (ctx: ProviderTurnContext) =>
    callNativeKatorTool(ctx, { toolCalls: 0 }, 'export_sequence', {});

  it('asks first, and then lets the window of the chat start it', async () => {
    const { outcome, sent, completed } = await run(true, ask);
    expect(completed?.['exportRequestedForProposalId']).toBeNull();
    expect(outcome).toMatchObject({ isError: false });
    expect(sent).toEqual([{ tool: 'start_export', source: 'chat' }]);
  });

  it('starts nothing when the user declines', async () => {
    const { outcome, sent } = await run(false, ask);
    expect(outcome).toEqual({ isError: true, text: 'The user declined the export' });
    expect(sent).toEqual([]);
  });

  it('cannot name a folder', async () => {
    let refused = false;
    const { sent } = await run(null, async (ctx) => {
      try {
        const outcome = await callNativeKatorTool(ctx, { toolCalls: 0 }, 'export_sequence', {
          outputDirectory: '/tmp',
        });
        refused = outcome.isError;
        return outcome;
      } catch {
        refused = true;
        return { isError: true, text: '' };
      }
    });
    expect(refused).toBe(true);
    expect(sent).toEqual([]);
  });

  it('defers export for the approved edit without dispatching', async () => {
    const { outcome, sent, completed } = await run(true, (ctx, state) => {
      state.stagedProposal = { proposalId: 'p' } as ProposalRecord;
      return callNativeKatorTool(ctx, state, 'export_sequence', {});
    });
    expect(completed).toMatchObject({ proposalId: 'p', exportRequestedForProposalId: 'p' });
    expect(JSON.parse(outcome.text)).toEqual({
      ok: true,
      state: { started: false, afterEdit: true },
    });
    expect(sent).toEqual([]);
  });
  it('refuses during staging', async () => {
    const { outcome } = await run(null, (ctx) =>
      callNativeKatorTool(ctx, { toolCalls: 1, proposalInFlight: true }, 'export_sequence', {}),
    );
    expect(outcome.isError).toBe(true);
  });
  it('offers export once and labels outside requests for editor enforcement', async () => {
    expect(KATOR_NATIVE_TOOLS.map((t) => t.name)).toContain('export_sequence');
    expect(KATOR_NATIVE_INSTRUCTIONS).toContain('export_sequence');
    expect(nativeTools().filter((t) => t.name === 'export_sequence')).toHaveLength(1);
    expect(chatInstructions()).toContain('export_sequence');
    const sm = new SessionManager(project.manager, { adapters: [] });
    sessionManagers.push(sm);
    const target = { projectId: project.metadata.projectId, clientId: TARGET };
    sm.uiClients.register(target);
    try {
      const agent = { agentId: 'agent-1', name: 'Outside' };
      const pending = sm.callOutsideTool(agent, 'export_sequence', {});
      const [request] = await sm.uiClients.poll(target);
      expect(request?.command).toEqual({ tool: 'start_export', source: 'outside' });
      sm.uiClients.submitResult(target, request!.commandId, { ok: true, state: { started: true } });
      expect((await pending).isError).toBe(false);
    } finally {
      sm.uiClients.close();
    }
  });
});
