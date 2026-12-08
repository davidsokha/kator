import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { ProjectManager, ScopedProjectToolRouter, sha256Hex } from './index.js';
import { PROPOSAL_JSON_SCHEMA } from './agent/cli-runner.js';
import { startKatorMcpSocket, type KatorMcpTool } from './agent/claude-mcp-socket.js';

/**
 * Claude Code acceptance through documented interfaces only: the unmodified CLI in
 * stream-json mode, Kator tools over `--mcp-config` (stdio relay to Kator's socket),
 * SIGINT for cancellation and `--resume` for recovery. Offline mode runs a loopback
 * model fixture in a network-disabled container; live mode uses the harness command.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const harness = path.resolve(here, '../../../tests/gate-3-harness');
const offline = process.env['KATOR_CLAUDE_OFFLINE'] === '1';
const liveArgs = process.env['KATOR_CLAUDE_DOCKER_ARGS'];
const readOnly = process.env['KATOR_CLAUDE_READ_ONLY'] === '1';
const model = 'claude-opus-5-5';
const effort = 'medium';
const tools: KatorMcpTool[] = [
  {
    name: 'get_project_summary',
    description: 'Read the current synthetic project summary and revision.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'propose_revision',
    description: 'Stage an editing proposal for human review. Does not apply edits.',
    inputSchema: PROPOSAL_JSON_SCHEMA as Record<string, unknown>,
  },
];
const allowedTools = tools.map((tool) => `mcp__kator__${tool.name}`).join(',');

function dockerPrefix(socketDir: string, configDir: string, name: string): string[] {
  const mounts = ['--name', name, '--mount', `type=bind,src=${socketDir},dst=/run/kator`];
  if (!offline) {
    const [run, ...rest] = JSON.parse(liveArgs!) as string[];
    return [run!, ...mounts, ...rest];
  }
  const binary = fs.realpathSync(process.env['KATOR_CLAUDE_BINARY']!);
  const uid = process.getuid!();
  const gid = process.getgid!();
  return [
    'run',
    ...mounts,
    '--rm',
    '-i',
    '--network',
    'none',
    '--read-only',
    '--user',
    `${uid}:${gid}`,
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--pids-limit',
    '128',
    '--tmpfs',
    `/tmp:rw,nosuid,nodev,size=256m,uid=${uid},gid=${gid}`,
    '--workdir',
    '/work',
    '--mount',
    `type=bind,src=${binary},dst=/opt/kator-provider,readonly`,
    '--mount',
    `type=bind,src=${harness}/kator-mcp-relay.mjs,dst=/opt/kator-mcp-relay.mjs,readonly`,
    '--mount',
    `type=bind,src=${harness}/claude-offline-entry.mjs,dst=/opt/claude-offline-entry.mjs,readonly`,
    '--mount',
    `type=bind,src=${configDir},dst=/var/lib/kator-claude`,
    '--entrypoint',
    'node',
    'kator-gate2-harness:phase0',
    '/opt/claude-offline-entry.mjs',
  ];
}

function claudeArgs(session: string[]): string[] {
  return [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--model',
    model,
    '--effort',
    effort,
    '--tools',
    '',
    '--mcp-config',
    JSON.stringify({
      mcpServers: {
        kator: {
          type: 'stdio',
          command: 'node',
          args: ['/opt/kator-mcp-relay.mjs', '/run/kator/kator-mcp.sock'],
        },
      },
    }),
    '--strict-mcp-config',
    '--allowedTools',
    allowedTools,
    '--permission-mode',
    'dontAsk',
    ...session,
  ];
}

function startClaude(prefix: string[], session: string[], name: string) {
  const child = spawn('docker', [...prefix, ...claudeArgs(session)], {
    env: { PATH: '/usr/bin:/bin', DOCKER_HOST: 'unix:///var/run/docker.sock' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  const closed = once(child, 'close');
  const events: any[] = [];
  let bytes = 0;
  const reader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  reader.on('line', (line) => {
    bytes += Buffer.byteLength(line);
    if (bytes > 4_000_000) child.kill('SIGKILL');
    try {
      events.push(JSON.parse(line));
    } catch {
      events.push({ type: 'unparsed' });
    }
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
  return {
    events,
    user(text: string, sessionId: string) {
      child.stdin.write(
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text }] },
          parent_tool_use_id: null,
          session_id: sessionId,
        }) + '\n',
      );
    },
    async until(predicate: (event: any) => boolean, label: string, from = 0) {
      const deadline = Date.now() + 75_000;
      for (;;) {
        const found = events.slice(from).find(predicate);
        if (found) return found;
        if (child.exitCode !== null || Date.now() > deadline)
          throw new Error(`Claude stream ended before ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    interrupt() {
      execFileSync('docker', ['kill', '--signal', 'INT', name], { stdio: 'ignore' });
    },
    async close() {
      child.stdin.end();
      const exited = await Promise.race([
        closed.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000)),
      ]);
      if (!exited) {
        child.kill('SIGKILL');
        try {
          execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
        } catch {
          // Already removed.
        }
      }
      clearTimeout(timer);
      reader.close();
      return { code: child.exitCode, signal: child.signalCode };
    },
  };
}

function containerGone(name: string): boolean {
  return (
    execFileSync('docker', ['ps', '-a', '-q', '--filter', `name=^${name}$`])
      .toString()
      .trim() === ''
  );
}

it.skipIf(!offline && !liveArgs)(
  'runs one Claude Code conversation with Kator tools and native recovery',
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-claude-acceptance-'));
    const socketDir = fs.mkdtempSync(path.join(root, 'run-'));
    const configDir = path.join(root, 'claude-config');
    fs.mkdirSync(configDir, { mode: 0o700 });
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
    const initialState = projectManager.readState().filmHtml;
    const sessionId = randomUUID();
    const evidence = {
      route: 'claude-code stream-json + --mcp-config stdio relay',
      mode: offline ? 'offline-fixture' : 'live',
      model,
      effort,
      readOnly,
      toolCalls: [] as string[],
      rejectedToolCalls: 0,
      streamEvents: 0,
      resultSubtypes: [] as string[],
      resultErrors: [] as string[],
      sessionIdStable: true,
      usage: [] as unknown[],
      reportedCostUsd: [] as unknown[],
      unchangedBeforeApproval: false,
      approvalApplied: false,
      approvedMatchesReference: false,
      nativeResume: false,
      cancellation: null as null | Record<string, unknown>,
      unchangedAfterCancellation: false,
      originalUnchanged: false,
      containersRemaining: null as null | number,
      elapsedMs: 0,
    };
    let allowStage = false;
    let proposalId: string | undefined;
    const mcp = await startKatorMcpSocket(
      path.join(socketDir, 'kator-mcp.sock'),
      readOnly ? tools.slice(0, 1) : tools,
      async (name, args) => {
        if (name === 'propose_revision' && (!allowStage || proposalId)) {
          evidence.rejectedToolCalls++;
          return { isError: true, text: 'Tool unavailable for this turn' };
        }
        try {
          const result = await new ScopedProjectToolRouter(projectManager).execute({
            sessionId,
            toolName: name,
            args:
              name === 'get_project_summary'
                ? {}
                : {
                    summary: args['summary'],
                    commands: args['commands'],
                    baseRevision: metadata.activeRevision,
                    requestId: 'claude-native-synthetic-trim',
                  },
            // The test operator opts in to staging only; approval happens separately below.
            permissionApproved: name === 'propose_revision',
          });
          evidence.toolCalls.push(name);
          proposalId = result.stagedProposal?.proposalId ?? proposalId;
          return { isError: false, text: JSON.stringify(result.result) };
        } catch {
          evidence.rejectedToolCalls++;
          return { isError: true, text: 'Kator rejected the tool input' };
        }
      },
    );
    const names: string[] = [];
    const start = Date.now();
    const record = (result: any) => {
      evidence.resultSubtypes.push(String(result.subtype));
      if (result.is_error) evidence.resultErrors.push(String(result.result ?? '').slice(0, 300));
      evidence.sessionIdStable &&= result.session_id === sessionId;
      evidence.usage.push(result.usage ?? null);
      evidence.reportedCostUsd.push(result.total_cost_usd ?? null);
    };
    // Turns run in one function so every mode reaches the shared cleanup assertions below.
    const runTurns = async () => {
      // Turn 1: native session assigned by Kator.
      const name1 = `kator-claude-${randomUUID()}`;
      names.push(name1);
      const first = startClaude(
        dockerPrefix(socketDir, configDir, name1),
        ['--session-id', sessionId],
        name1,
      );
      first.user(
        readOnly
          ? 'KATOR_TURN read. Call the get_project_summary tool now with no arguments. Read the projectId from its result, then reply with that value alone. Do not guess or answer without calling it.'
          : 'KATOR_TURN stage. Call get_project_summary first, then use propose_revision to stage one trim of synthetic-clip from source frame 0 to 90 at 30 fps. Use rational values {ticks: "0" or "90", rateNumerator:30, rateDenominator:1} for sourceIn and sourceOut. Only stage the proposal.',
        sessionId,
      );
      allowStage = !readOnly;
      const result1 = await first.until((event) => event.type === 'result', 'first result');
      allowStage = false;
      record(result1);
      evidence.streamEvents += first.events.filter((event) => event.type === 'stream_event').length;
      await first.close();
      expect(result1.subtype).toBe('success');
      expect(result1.session_id).toBe(sessionId);
      if (readOnly) {
        expect(evidence.toolCalls).toEqual(['get_project_summary']);
        expect(String(result1.result)).toContain('proj-live-synthetic');
        expect(projectManager.readState().filmHtml).toBe(initialState);
        evidence.unchangedBeforeApproval = true;
        return;
      }

      expect(evidence.toolCalls).toEqual(['get_project_summary', 'propose_revision']);
      expect(proposalId).toBeDefined();
      expect(projectManager.readState().filmHtml).toBe(initialState);
      evidence.unchangedBeforeApproval = true;
      const trim = {
        kind: 'trim',
        clipId: 'synthetic-clip',
        sourceIn: createRationalTime('0', 30, 1),
        sourceOut: createRationalTime('90', 30, 1),
      };
      const proposal = projectManager.store
        .listProposals(metadata.projectId)
        .find((item) => item.proposalId === proposalId);
      expect(proposal?.status).toBe('reviewable');
      expect(proposal?.commands).toEqual([trim]);
      await projectManager.approveProposal(proposalId!, metadata.activeRevision);
      evidence.approvalApplied = true;
      const accepted = projectManager.readState().filmHtml;
      expect(accepted).not.toBe(initialState);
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
            commands: [trim],
            baseRevision: metadata.activeRevision,
            requestId: 'reference-trim',
          },
          permissionApproved: true,
        });
        await reference.approveProposal(staged.stagedProposal!.proposalId, metadata.activeRevision);
        expect(accepted).toBe(reference.readState().filmHtml);
        evidence.approvedMatchesReference = true;
      } finally {
        reference.close();
      }

      // Reopen the project, then resume the same native session in a new process.
      projectManager.close();
      projectManager = ProjectManager.open(projectDir, runtimeDir).manager;
      const name2 = `kator-claude-${randomUUID()}`;
      names.push(name2);
      const resumed = startClaude(
        dockerPrefix(socketDir, configDir, name2),
        ['--resume', sessionId],
        name2,
      );
      resumed.user(
        'KATOR_TURN continue. Call get_project_summary. Confirm you are continuing the same synthetic trim conversation. Do not propose any edits.',
        sessionId,
      );
      const result2 = await resumed.until((event) => event.type === 'result', 'resumed result');
      record(result2);
      expect(result2.subtype).toBe('success');
      expect(result2.session_id).toBe(sessionId);
      expect(evidence.toolCalls.at(-1)).toBe('get_project_summary');
      evidence.nativeResume = true;

      // Cancellation: signal the CLI once the cancelled turn starts streaming.
      const callsBefore = evidence.toolCalls.length;
      const mark = resumed.events.length;
      resumed.user(
        'KATOR_TURN cancel. Use propose_revision to trim synthetic-clip to frames 0 to 30.',
        sessionId,
      );
      await resumed.until((event) => event.type === 'stream_event', 'cancelled turn start', mark);
      resumed.interrupt();
      const exit = await resumed.close();
      const result3 = resumed.events.slice(mark).find((event) => event.type === 'result') ?? null;
      if (result3) record(result3);
      evidence.streamEvents += resumed.events.filter(
        (event) => event.type === 'stream_event',
      ).length;
      evidence.cancellation = {
        signal: 'SIGINT',
        exit,
        resultSubtype: result3?.subtype ?? null,
        toolCallsAfterSignal: evidence.toolCalls.length - callsBefore,
      };
      // SIGINT must end the turn as a reported interruption, not a crash or a silent success.
      expect(result3?.subtype).toBe('error_during_execution');
      expect(result3?.session_id).toBe(sessionId);
      expect(exit.code).toBe(0);
      expect(evidence.toolCalls.slice(callsBefore)).toEqual([]);
      expect(projectManager.readState().filmHtml).toBe(accepted);
      evidence.unchangedAfterCancellation = true;
      expect(evidence.streamEvents).toBeGreaterThan(0);
      expect(evidence.sessionIdStable).toBe(true);
    };
    try {
      await runTurns();
    } finally {
      evidence.originalUnchanged = sha256Hex(fs.readFileSync(sourcePath)) === sourceHash;
      evidence.elapsedMs = Date.now() - start;
      await mcp.close();
      evidence.containersRemaining = names.filter((name) => !containerGone(name)).length;
      const file = process.env['KATOR_CLAUDE_PROBE_EVIDENCE'];
      if (file) fs.writeFileSync(file, JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
      console.log(JSON.stringify(evidence));
      projectManager.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
    expect(evidence.originalUnchanged).toBe(true);
    expect(evidence.containersRemaining).toBe(0);
  },
  240_000,
);
