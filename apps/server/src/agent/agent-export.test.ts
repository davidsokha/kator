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
  afterEach(() => {
    project.manager.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function run(
    answer: boolean | null,
    calls: (ctx: ProviderTurnContext) => Promise<NativeToolOutcome>,
  ) {
    let outcome!: NativeToolOutcome;
    const turn = async (ctx: ProviderTurnContext) => {
      outcome = await calls(ctx);
      return {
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
    return { outcome, sent };
  }
  const ask = (ctx: ProviderTurnContext) =>
    callNativeKatorTool(ctx, { toolCalls: 0 }, 'export_sequence', {});

  it('asks first, and then lets the window of the chat start it', async () => {
    const { outcome, sent } = await run(true, ask);
    expect(outcome).toMatchObject({ isError: false });
    expect(sent).toEqual([{ tool: 'start_export' }]);
  });

  it('starts nothing when the user declines', async () => {
    const { outcome, sent } = await run(false, ask);
    expect(outcome).toEqual({ isError: true, text: 'The user declined the export' });
    expect(sent).toEqual([]);
  });

  it('cannot name a folder', async () => {
    let refused = false;
    const { sent } = await run(true, async (ctx) => {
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

  it('is refused without a question while the edit of the turn is not in the project', async () => {
    const { outcome, sent } = await run(null, (ctx) =>
      callNativeKatorTool(
        ctx,
        { toolCalls: 1, stagedProposal: {} as ProposalRecord },
        'export_sequence',
        {},
      ),
    );
    expect(outcome.isError).toBe(true);
    expect(outcome.text).toContain('ask for the export again');
    expect(sent).toEqual([]);
  });

  it('is not for outside agents, even when they have a window', async () => {
    expect(KATOR_NATIVE_TOOLS.map(({ name }): string => name)).not.toContain('export_sequence');
    expect(KATOR_NATIVE_INSTRUCTIONS).not.toContain('export_sequence');
    expect(nativeTools().map(({ name }) => name)).toContain('export_sequence');
    expect(chatInstructions()).toContain('export_sequence');
    const sm = new SessionManager(project.manager, { adapters: [], autoApprovePermissions: true });
    expect(
      await sm.callOutsideTool({ agentId: 'agent-1', name: 'Outside' }, 'export_sequence', {}),
    ).toMatchObject({ isError: true, text: 'Tool unavailable' });
  });
});
