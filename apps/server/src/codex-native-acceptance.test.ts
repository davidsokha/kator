import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { ProjectManager, ScopedProjectToolRouter, sha256Hex } from './index.js';
import { PROPOSAL_JSON_SCHEMA } from './agent/cli-runner.js';

import {
  correlateAppServerResponse,
  dispatchSummaryTool,
  registerSummaryTool,
} from './agent/codex-dynamic-tool-probe.js';

const args = process.env['KATOR_CODEX_APP_SERVER_ARGS'];
const model = 'gpt-6.2-sol';
const toolSpecs = [
  {
    type: 'function',
    name: 'get_project_summary',
    description: 'Read the current synthetic project summary and revision.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    type: 'function',
    name: 'propose_revision',
    description: 'Stage an editing proposal for human review. Does not apply edits.',
    inputSchema: PROPOSAL_JSON_SCHEMA,
  },
];

async function withAppServer<T>(
  run: (rpc: {
    request(method: string, params: unknown): Promise<any>;
    receive(): Promise<any>;
    requeue(messages: any[]): void;
    send(message: unknown): void;
  }) => Promise<T>,
): Promise<T> {
  const child = spawn('/usr/bin/docker', JSON.parse(args!), {
    env: { PATH: '/usr/bin:/bin', DOCKER_HOST: 'unix:///var/run/docker.sock' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const closed = once(child, 'close');
  const reader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const lines = reader[Symbol.asyncIterator]();
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  child.stdin.on('error', () => {});
  let sequence = 0;
  let receivedBytes = 0;
  const send = (message: unknown) => child.stdin.write(JSON.stringify(message) + '\n');
  const receive = async () => {
    const value = await lines.next();
    if (value.done) throw new Error('Codex App Server closed before the expected event');
    receivedBytes += Buffer.byteLength(value.value);
    if (receivedBytes > 2_000_000) throw new Error('Codex App Server output exceeded limit');
    return JSON.parse(value.value);
  };
  const queued: any[] = [];
  async function request(method: string, params: unknown) {
    const id = ++sequence;
    send({ id, method, params });
    for (let i = 0; i < 128; i++) {
      const response = await receive();
      if (correlateAppServerResponse(response, id)) {
        if (response.error) {
          // Provider error text only, bounded; requests here carry no private content.
          const detail = String(response.error.message ?? '').slice(0, 200);
          throw new Error(`${method} rejected (RPC ${response.error.code}): ${detail}`);
        }
        return response.result;
      }
      queued.push(response);
    }
    throw new Error(`No response for ${method}`);
  }
  try {
    await request('initialize', {
      clientInfo: { name: 'kator-acceptance', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });
    const account = await request('account/read', { refreshToken: false });
    expect(account.account?.type).toBe('chatgpt');
    return await run({
      request,
      receive: async () => (queued.length ? queued.shift() : receive()),
      requeue: (messages: any[]) => queued.unshift(...messages),
      send,
    });
  } finally {
    reader.close();
    child.stdin.end();
    child.kill('SIGTERM');
    try {
      await closed;
    } finally {
      clearTimeout(timer);
    }
  }
}

const readOnly = process.env['KATOR_CODEX_READ_ONLY'] === '1';
function recordProbe(evidence: unknown): void {
  const file = process.env['KATOR_CODEX_PROBE_EVIDENCE'];
  if (file) fs.writeFileSync(file, JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
}
const historyOnly = process.env['KATOR_CODEX_HISTORY_ONLY'] === '1';
const cancelOnly = process.env['KATOR_CODEX_CANCEL_ONLY'] === '1';
type AppServerRpc = Parameters<Parameters<typeof withAppServer>[0]>[0];

/** Codex accepts `turn/interrupt` only for a running turn; wait until it has started. */
async function waitForTurnStarted(rpc: AppServerRpc, turnId: string): Promise<void> {
  const deferred: any[] = [];
  try {
    for (let count = 0; count < 256; count++) {
      const event = await rpc.receive();
      if (event.method === 'turn/started' && event.params?.turn?.id === turnId) return;
      deferred.push(event);
    }
    throw new Error('Codex turn did not start');
  } finally {
    // Keep every other message for the turn loop, in order.
    rpc.requeue(deferred);
  }
}

// Cancellation only, on the existing native conversation from the editing run, to avoid
// repeating the stage, approval and resume turns. Any tool request is refused and counted.
it.skipIf(!args || !cancelOnly)(
  'interrupts a running turn on the existing native conversation',
  async () => {
    const evidence = {
      model,
      effort: 'low',
      threadResumed: false,
      turnStarted: false,
      cancellationRequested: false,
      cancelledTurnStatus: null as string | null,
      toolRequests: 0,
      failure: null as string | null,
    };
    try {
      await withAppServer(async (rpc) => {
        const listing = await rpc.request('thread/list', { cwd: '/work', limit: 1 });
        const { thread } = await rpc.request('thread/resume', {
          threadId: listing.data[0].id,
          cwd: '/work',
          sandbox: 'read-only',
          approvalPolicy: 'never',
          model,
        });
        evidence.threadResumed = thread.id === listing.data[0].id;
        const started = await rpc.request('turn/start', {
          threadId: thread.id,
          model,
          effort: 'low',
          input: [
            {
              type: 'text',
              text: 'Use propose_revision to trim synthetic-clip to frames 0 to 30.',
              text_elements: [],
            },
          ],
        });
        await waitForTurnStarted(rpc, started.turn.id);
        evidence.turnStarted = true;
        await rpc.request('turn/interrupt', { threadId: thread.id, turnId: started.turn.id });
        evidence.cancellationRequested = true;
        for (let count = 0; count < 1000; count++) {
          const event = await rpc.receive();
          if (event.method === 'item/tool/call' && event.id !== undefined) {
            evidence.toolRequests++;
            rpc.send({
              id: event.id,
              result: { success: false, errorMessage: 'Tool unavailable' },
            });
          } else if (event.method && event.id !== undefined) {
            rpc.send({
              id: event.id,
              error: { code: -32601, message: 'Request denied by test policy' },
            });
          } else if (
            event.method === 'turn/completed' &&
            event.params?.turn?.id === started.turn.id
          ) {
            evidence.cancelledTurnStatus = String(event.params.turn.status);
            return;
          }
        }
        throw new Error('Codex turn exceeded event limit');
      });
      expect(evidence.threadResumed).toBe(true);
      expect(evidence.cancelledTurnStatus).toBe('interrupted');
      expect(evidence.toolRequests).toBe(0);
    } catch (error) {
      evidence.failure = String((error as Error)?.message ?? error).slice(0, 300);
      throw error;
    } finally {
      recordProbe(evidence);
    }
  },
  90_000,
);
it.skipIf(!args || !historyOnly || cancelOnly)(
  'classifies persisted items from the dedicated synthetic profile',
  async () => {
    await withAppServer(async (rpc) => {
      const listing = await rpc.request('thread/list', { cwd: '/work', limit: 5 });
      const output = [];
      for (const item of listing.data) {
        const { thread } = await rpc.request('thread/read', {
          threadId: item.id,
          includeTurns: true,
        });
        output.push(
          thread.turns.map(
            (turn: {
              status: string;
              items: { type: string }[];
              error?: { message?: string; codexErrorInfo?: unknown } | null;
            }) => ({
              status: turn.status,
              itemTypes: turn.items.map((entry) => entry.type),
              // Provider error text only, bounded; no prompts, outputs or tool payloads.
              error: turn.error
                ? {
                    message: String(turn.error.message ?? '').slice(0, 300),
                    codexErrorInfo: turn.error.codexErrorInfo ?? null,
                  }
                : null,
            }),
          ),
        );
      }
      recordProbe({ persistedTurnItems: output });
    });
  },
  45_000,
);

it.skipIf(!args || historyOnly || cancelOnly)(
  'runs one synthetic Codex conversation with Kator tools and native recovery',
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-native-acceptance-'));
    try {
      const projectDir = path.join(root, 'Synthetic.kator');
      const runtimeDir = path.join(root, 'runtime');
      const originalsDir = path.join(root, 'originals');
      fs.mkdirSync(originalsDir, { recursive: true });
      const sourcePath = path.join(originalsDir, 'synthetic-clip.mp4');
      execFileSync('ffmpeg', [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x180:rate=30:duration=4',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=4',
        '-shortest',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        sourcePath,
      ]);
      fs.chmodSync(sourcePath, 0o444);
      const sourceHash = sha256Hex(fs.readFileSync(sourcePath));
      const metadata: ProjectMetadata = {
        schemaVersion: 1,
        projectId: 'proj-live-synthetic',
        name: 'Synthetic Provider Acceptance',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        activeRevision: 'rev-0001',
        locks: [],
        assets: [
          {
            assetId: 'synthetic-asset-01',
            aliasPath: 'assets/originals/synthetic-clip.mp4',
            locator: sourcePath,
            sha256: sourceHash,
            duration: createRationalTime('120', 30, 1),
            codec: 'h264',
            width: 320,
            height: 180,
            readOnly: true,
          },
        ],
      };
      const initialFilmHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=320, height=180"></head><body><section id="track-main"><video id="synthetic-clip" src="assets/originals/synthetic-clip.mp4#t=0,4" at="0"></video></section></body></html>`;
      let projectManager = ProjectManager.initialize({
        projectDir,
        runtimeDir,
        metadata,
        initialFilmHtml,
      });

      if (readOnly) {
        const observed = {
          model,
          effort: 'low',
          account: 'unchecked' as string,
          submittedToolCount: 0,
          nativeThreadCreated: false,
          toolRequests: 0,
          acceptedRequests: 0,
          rejectedRequests: 0,
          agentDeltas: 0,
          completed: false,
          itemTypes: [] as string[],
          projectUnchanged: false,
          turnStatus: null as string | null,
          turnError: null as string | null,
        };
        const before = projectManager.readState().filmHtml;
        try {
          await withAppServer(async (rpc) => {
            observed.account = 'chatgpt';
            const config = registerSummaryTool(model);
            const { thread } = await rpc.request('thread/start', config);
            observed.submittedToolCount = config.dynamicTools.length;
            observed.nativeThreadCreated = typeof thread.id === 'string';
            const { turn } = await rpc.request('turn/start', {
              threadId: thread.id,
              model,
              effort: 'low',
              input: [
                {
                  type: 'text',
                  text: 'Call the get_project_summary tool now with no arguments. Read the projectId from its result, then reply with that value alone. Do not guess or answer without calling it.',
                  text_elements: [],
                },
              ],
            });
            for (let i = 0; i < 1000; i++) {
              const msg = await rpc.receive();
              if (msg.method && msg.id !== undefined) {
                if (msg.method === 'item/tool/call') observed.toolRequests++;
                const result = await dispatchSummaryTool(
                  msg,
                  { threadId: thread.id, turnId: turn.id },
                  async () =>
                    (
                      await new ScopedProjectToolRouter(projectManager).execute({
                        sessionId: thread.id,
                        toolName: 'get_project_summary',
                        args: {},
                      })
                    ).result,
                );
                rpc.send(result.response);
                if (result.accepted) observed.acceptedRequests++;
                else observed.rejectedRequests++;
              } else if (msg.method === 'item/agentMessage/delta') {
                observed.agentDeltas++;
              } else if (
                msg.method === 'item/completed' &&
                typeof msg.params?.item?.type === 'string'
              ) {
                observed.itemTypes.push(msg.params.item.type);
              } else if (msg.method === 'turn/completed' && msg.params?.turn?.id === turn.id) {
                observed.completed = msg.params.turn.status === 'completed';
                observed.turnStatus = String(msg.params.turn.status);
                observed.turnError =
                  msg.params.turn.error?.message === undefined
                    ? null
                    : String(msg.params.turn.error.message).slice(0, 300);
                break;
              }
            }
          });
          expect(observed.completed).toBe(true);
          expect(observed.acceptedRequests).toBe(1);
          expect(projectManager.readState().filmHtml).toBe(before);
        } finally {
          observed.projectUnchanged = projectManager.readState().filmHtml === before;
          recordProbe(observed);
          projectManager.close();
        }
        return;
      }
      const evidence = {
        toolCalls: [] as string[],
        streamedEvents: 0,
        usage: null as unknown,
        nativeResume: false,
        nativeTurnCompleted: false,
        scopedToolRequests: 0,
        rejectedToolRequests: 0,
        approvalApplied: false,
        unchangedBeforeApproval: false,
        approvedMatchesReference: false,
        turnStatuses: [] as string[],
        cancellationRequested: false,
        cancelledTurnStatus: null as string | null,
        unchangedAfterCancellation: false,
      };
      const initialState = projectManager.readState().filmHtml;
      const start = Date.now();
      let failure: string | null = null;
      try {
        let proposalId: string | undefined;
        async function runTurn(
          rpc: Parameters<Parameters<typeof withAppServer>[0]>[0],
          threadId: string,
          prompt: string,
          allowStage: boolean,
          interrupt = false,
        ) {
          const started = await rpc.request('turn/start', {
            threadId,
            model,
            effort: 'low',
            input: [{ type: 'text', text: prompt, text_elements: [] }],
          });
          expect(typeof started.turn.id).toBe('string');
          if (interrupt) {
            await waitForTurnStarted(rpc, started.turn.id);
            await rpc.request('turn/interrupt', { threadId, turnId: started.turn.id });
            evidence.cancellationRequested = true;
          }
          for (let count = 0; count < 1000; count++) {
            const event = await rpc.receive();
            if (event.method === 'item/tool/call' && event.id !== undefined) {
              evidence.scopedToolRequests++;
              const { tool, arguments: input } = event.params;
              const allowed =
                event.params.threadId === threadId &&
                event.params.turnId === started.turn.id &&
                (tool === 'get_project_summary' ||
                  (allowStage && !proposalId && tool === 'propose_revision'));
              if (!allowed) {
                evidence.rejectedToolRequests++;
                rpc.send({
                  id: event.id,
                  result: { success: false, errorMessage: 'Tool unavailable' },
                });
                continue;
              }
              const router = new ScopedProjectToolRouter(projectManager);
              try {
                const result = await router.execute({
                  sessionId: threadId,
                  toolName: tool,
                  args:
                    tool === 'get_project_summary'
                      ? {}
                      : {
                          summary: input.summary,
                          commands: input.commands,
                          baseRevision: metadata.activeRevision,
                          requestId: 'codex-native-synthetic-trim',
                        },
                  // Test operator opts in to staging only. Canonical approval happens separately below.
                  permissionApproved: allowStage && tool === 'propose_revision',
                });
                evidence.toolCalls.push(tool);
                proposalId = result.stagedProposal?.proposalId ?? proposalId;
                rpc.send({
                  id: event.id,
                  result: {
                    success: true,
                    contentItems: [{ type: 'inputText', text: JSON.stringify(result.result) }],
                  },
                });
              } catch {
                evidence.rejectedToolRequests++;
                rpc.send({
                  id: event.id,
                  result: { success: false, errorMessage: 'Kator rejected the tool input' },
                });
              }
            } else if (event.method && event.id !== undefined) {
              rpc.send({
                id: event.id,
                error: { code: -32601, message: 'Request denied by test policy' },
              });
            } else if (event.method === 'item/agentMessage/delta') {
              evidence.streamedEvents++;
            } else if (event.method === 'thread/tokenUsage/updated') {
              const usage = event.params?.tokenUsage?.total;
              if (usage)
                evidence.usage = {
                  inputTokens: usage.inputTokens,
                  outputTokens: usage.outputTokens,
                };
            } else if (
              event.method === 'turn/completed' &&
              event.params?.turn?.id === started.turn.id
            ) {
              evidence.turnStatuses.push(String(event.params.turn.status));
              expect(
                event.params.turn.status,
                String(event.params.turn.error?.codexErrorInfo ?? 'no provider error code'),
              ).toBe(interrupt ? 'interrupted' : 'completed');
              if (interrupt) evidence.cancelledTurnStatus = event.params.turn.status;
              else evidence.nativeTurnCompleted = true;
              return;
            }
          }
          throw new Error('Codex turn exceeded event limit');
        }
        const threadId = await withAppServer(async (rpc) => {
          const { thread } = await rpc.request('thread/start', {
            model,
            cwd: '/work',
            sandbox: 'read-only',
            approvalPolicy: 'never',
            allowProviderModelFallback: false,
            dynamicTools: toolSpecs,
            developerInstructions:
              'Only use the two Kator tools. Do not invoke shell, network or file tools.',
          });
          await runTurn(
            rpc,
            thread.id,
            'Call get_project_summary first, then use propose_revision to stage one trim of synthetic-clip from source frame 0 to 90 at 30 fps. Use rational values {ticks: "0" or "90", rateNumerator:30, rateDenominator:1} for sourceIn and sourceOut. Only stage the proposal.',
            true,
          );
          return thread.id as string;
        });
        expect(evidence.toolCalls).toEqual(['get_project_summary', 'propose_revision']);
        expect(proposalId).toBeDefined();
        expect(projectManager.readState().filmHtml).toBe(initialState);
        evidence.unchangedBeforeApproval = true;
        const proposal = projectManager.store
          .listProposals(metadata.projectId)
          .find((item) => item.proposalId === proposalId);
        expect(proposal?.status).toBe('reviewable');
        expect(proposal?.commands).toEqual([
          {
            kind: 'trim',
            clipId: 'synthetic-clip',
            sourceIn: createRationalTime('0', 30, 1),
            sourceOut: createRationalTime('90', 30, 1),
          },
        ]);
        await projectManager.approveProposal(proposalId!, metadata.activeRevision);
        evidence.approvalApplied = true;
        expect(projectManager.readState().document.tracks[0]?.clips[0]?.sourceOut).toEqual(
          createRationalTime('90', 30, 1),
        );
        const accepted = projectManager.readState().filmHtml;
        expect(accepted).not.toBe(initialState);
        // Reference: the same trim applied through the same validated staging and approval path.
        const reference = ProjectManager.initialize({
          projectDir: path.join(root, 'Reference.kator'),
          runtimeDir: path.join(root, 'reference-runtime'),
          metadata,
          initialFilmHtml,
        });
        try {
          const staged = await new ScopedProjectToolRouter(reference).execute({
            sessionId: 'reference',
            toolName: 'propose_revision',
            args: {
              summary: 'Reference trim',
              commands: [
                {
                  kind: 'trim',
                  clipId: 'synthetic-clip',
                  sourceIn: createRationalTime('0', 30, 1),
                  sourceOut: createRationalTime('90', 30, 1),
                },
              ],
              baseRevision: metadata.activeRevision,
              requestId: 'reference-trim',
            },
            permissionApproved: true,
          });
          await reference.approveProposal(
            staged.stagedProposal!.proposalId,
            metadata.activeRevision,
          );
          expect(accepted).toBe(reference.readState().filmHtml);
          evidence.approvedMatchesReference = true;
        } finally {
          reference.close();
        }
        projectManager.close();
        projectManager = ProjectManager.open(projectDir, runtimeDir).manager;
        await withAppServer(async (rpc) => {
          const { thread } = await rpc.request('thread/resume', {
            threadId,
            cwd: '/work',
            sandbox: 'read-only',
            approvalPolicy: 'never',
            model,
          });
          expect(thread.id).toBe(threadId);
          evidence.nativeResume = true;
          await runTurn(
            rpc,
            thread.id,
            'Call get_project_summary. Confirm you are continuing the same synthetic trim conversation. Do not propose any edits.',
            false,
          );
          // Cancellation: interrupt immediately; no tool may run and nothing may change.
          await runTurn(
            rpc,
            thread.id,
            'Use propose_revision to trim synthetic-clip to frames 0 to 30.',
            false,
            true,
          );
          expect(projectManager.readState().filmHtml).toBe(accepted);
          evidence.unchangedAfterCancellation = true;
        });
        expect(evidence.toolCalls.at(-1)).toBe('get_project_summary');
        expect(evidence.streamedEvents).toBeGreaterThan(0);
        expect(projectManager.readState().filmHtml).toBe(accepted);
        expect(sha256Hex(fs.readFileSync(sourcePath))).toBe(sourceHash);
      } catch (error) {
        // Bounded failure text so a failed live run is diagnosable without a rerun.
        failure = String((error as Error)?.message ?? error).slice(0, 300);
        throw error;
      } finally {
        const summary = {
          ...evidence,
          failure,
          model,
          effort: 'low',
          originalUnchanged: sha256Hex(fs.readFileSync(sourcePath)) === sourceHash,
          elapsedMs: Date.now() - start,
        };
        console.log(JSON.stringify(summary));
        recordProbe(summary);
        projectManager.close();
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  150_000,
);
