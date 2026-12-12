import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata, ProviderKind, UiCommandEnvelope } from '@kator/contracts';
import { createRationalTime, parseFilmComposition } from '@kator/core';
import {
  ClaudeCliAdapter,
  CodexCliAdapter,
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
} from './index.js';
import {
  launcherProviderOptions,
  NATIVE_ACCEPTANCE_MAX_TURNS,
  NATIVE_ACCEPTANCE_TIMEOUT_MS,
} from './agent/launcher-providers.js';

const offlineFixture = process.env['KATOR_PROVIDER_FIXTURE'] === '1';
const acceptedLiveOptIn = process.env['KATOR_LIVE_PROVIDER_CONSENT'] === '1';
const runAcceptance = offlineFixture || acceptedLiveOptIn;
const nativeSignIn = Boolean(process.env['KATOR_PROVIDER_PROFILE_VOLUMES']);
// Live runs use either the providers' own sign-in profiles or an explicit API-key opt-in.
if (
  acceptedLiveOptIn &&
  (offlineFixture ||
    (!nativeSignIn &&
      (process.env['KATOR_PROVIDER_AUTH_MODE'] !== 'api-key' ||
        process.env['KATOR_ACCEPT_PROVIDER_BILLING_RISK'] !== '1')))
) {
  throw new Error('Live acceptance requires native sign-in profiles or an explicit API-key opt-in');
}
const selectedProviders = (process.env['KATOR_PROVIDERS'] ?? 'codex,claude').split(',');
// Native sign-in run: the harness passes each provider's profile volume.
const profileVolumes = process.env['KATOR_PROVIDER_PROFILE_VOLUMES']
  ? (JSON.parse(process.env['KATOR_PROVIDER_PROFILE_VOLUMES']) as {
      codex?: string;
      claude?: string;
    })
  : undefined;
const acceptanceSelection = {
  codex: { model: 'gpt-6.2-sol', effort: 'low' },
  claude: { model: 'claude-opus-5-5', effort: 'medium' },
} as const;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function sha256File(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

async function waitForPermission(
  manager: SessionManager,
  projectManager: ProjectManager,
  sessionId: string,
): Promise<string> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const pending = projectManager.store.listPendingPermissionsForSession(sessionId);
    const permission = pending.find((item) => item.toolName === 'propose_revision');
    if (permission) {
      manager.resolvePermission(permission.permissionId, true, 'live_acceptance_harness');
      return permission.permissionId;
    }
    const session = projectManager.store.getSession(sessionId);
    if (session?.status === 'failed' || session?.status === 'cancelled') {
      throw new Error(
        `Provider session ended before proposal permission: ${session.errorMessage ?? session.errorCode ?? session.status}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const session = projectManager.store.getSession(sessionId);
  const events = manager
    .getSessionSnapshot(sessionId)
    .events.map((event) => event.type)
    .join(',');
  throw new Error(
    `Timed out waiting for proposal permission request (status ${String(session?.status)}; events ${events})`,
  );
}

const providers: Array<{
  readonly provider: Exclude<ProviderKind, 'mock'>;
  readonly modelEnv: 'KATOR_CODEX_MODEL' | 'KATOR_CLAUDE_MODEL';
  readonly binaryEnv: 'KATOR_CODEX_BINARY' | 'KATOR_CLAUDE_BINARY';
  readonly executable: string;
}> = [
  {
    provider: 'codex',
    modelEnv: 'KATOR_CODEX_MODEL',
    binaryEnv: 'KATOR_CODEX_BINARY',
    executable: process.env['KATOR_CODEX_BINARY'] ?? 'codex',
  },
  {
    provider: 'claude',
    modelEnv: 'KATOR_CLAUDE_MODEL',
    binaryEnv: 'KATOR_CLAUDE_BINARY',
    executable: process.env['KATOR_CLAUDE_BINARY'] ?? 'claude',
  },
];

describe('opt-in isolated live provider acceptance (real external provider calls)', () => {
  it.skipIf(!runAcceptance)(
    'runs the same synthetic-footage edit through Codex and Claude, reviews and accepts each staged proposal',
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-live-provider-'));
      tempDirs.push(root);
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
      const sourceHash = sha256File(sourcePath);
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
      const adapters = [new CodexCliAdapter(), new ClaudeCliAdapter()];
      const sessionManager = new SessionManager(
        projectManager,
        acceptedLiveOptIn && nativeSignIn
          ? launcherProviderOptions()
          : {
              adapters,
              policy: {
                allowLiveExecution: acceptedLiveOptIn,
                acceptProviderBillingRisk: acceptedLiveOptIn && !nativeSignIn,
                allowHermeticTestExecutables: offlineFixture,
                codexExecutablePath: providers[0]!.executable,
                claudeExecutablePath: providers[1]!.executable,
                codexReasoningEffort: process.env['KATOR_CODEX_EFFORT'] as NonNullable<
                  import('./agent/provider-adapter.js').ProviderRuntimePolicy['codexReasoningEffort']
                >,
                claudeReasoningEffort: process.env['KATOR_CLAUDE_EFFORT'] as NonNullable<
                  import('./agent/provider-adapter.js').ProviderRuntimePolicy['claudeReasoningEffort']
                >,
                dockerRuntime: {
                  networkId: process.env['KATOR_PROVIDER_NETWORK_ID'] ?? '',
                  gatewayIpv4: process.env['KATOR_PROVIDER_GATEWAY_IPV4'] ?? '',
                  imageId: process.env['KATOR_PROVIDER_IMAGE_ID'] ?? '',
                  offlineFixture,
                  ...(profileVolumes ? { profileVolumes } : {}),
                },
                // Native sign-in never forwards an API key; API-key mode is the explicit alternative.
                passProviderAuthEnv: !profileVolumes,
                osSandboxMode: 'required',
                executionTimeoutMs: offlineFixture ? 8_000 : NATIVE_ACCEPTANCE_TIMEOUT_MS,
                ...(!offlineFixture ? { maxTurnsPerProvider: NATIVE_ACCEPTANCE_MAX_TURNS } : {}),
                maxStdoutBytes: 4 * 1024 * 1024,
              },
            },
      );
      const providerEvidence: Array<Record<string, unknown>> = [];
      const token = createLoopbackCapabilityToken();
      const server = await startLocalServer(createDefaultServerConfig(0, token), {
        projectManager,
        sessionManager,
      });
      const base = `${server.url}/api/projects/${metadata.projectId}`;
      const clientId = 'native-acceptance-editor';
      const post = (route: string, body: unknown) =>
        fetch(`${base}${route}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const acknowledgeSeek = async (revision: string) => {
        const response = await fetch(`${base}/ui-clients/${clientId}/commands`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(30_000),
        });
        expect(response.ok).toBe(true);
        const { commands } = (await response.json()) as { commands: UiCommandEnvelope[] };
        expect(commands).toHaveLength(1);
        const command = commands[0]!;
        expect(command).toMatchObject({
          projectId: metadata.projectId,
          clientId,
          command: { tool: 'seek', seconds: 1 },
        });
        const ack = await post(`/ui-clients/${clientId}/commands/${command.commandId}/result`, {
          result: { ok: true, state: { seconds: 1 } },
        });
        expect(ack.ok).toBe(true);
        expect(projectManager.readState().metadata.activeRevision).toBe(revision);
      };

      let serverClosed = false;
      try {
        expect((await post('/ui-clients', { clientId })).ok).toBe(true);
        if (acceptedLiveOptIn && nativeSignIn) {
          for (const provider of selectedProviders) {
            if (provider !== 'codex' && provider !== 'claude')
              throw new Error('Unsupported provider selection');
            const wanted = acceptanceSelection[provider];
            const prefix = provider === 'codex' ? 'KATOR_CODEX' : 'KATOR_CLAUDE';
            if (
              process.env[`${prefix}_MODEL`] !== wanted.model ||
              process.env[`${prefix}_EFFORT`] !== wanted.effort
            ) {
              throw new Error(`Use the bounded acceptance model and effort for ${provider}`);
            }
          }
        }
        for (const [index, item] of providers
          .filter((candidate) => selectedProviders.includes(candidate.provider))
          .entries()) {
          if (index > 0) {
            await projectManager.restoreCheckpoint(
              metadata.activeRevision,
              'restore-synthetic-acceptance-baseline',
            );
          }
          const model = process.env[item.modelEnv];
          if (!model) throw new Error(`${item.modelEnv} must be set explicitly`);
          const version = execFileSync(item.executable, ['--version'], {
            encoding: 'utf8',
            env: { PATH: '/usr/bin:/bin', HOME: root },
            timeout: 10_000,
          }).trim();
          const startingRevision = projectManager.readState().metadata.activeRevision;
          const started = await post('/sessions', {
            provider: item.provider,
            model,
            prompt:
              'KATOR_FIXTURE_UI First call get_revision, then call ui_seek with seconds 1 for my editor. After the seek succeeds, use propose_revision to stage one trim of synthetic-clip from frame 0 through frame 90 at 30 fps. Only stage the proposal.',
            consentGranted: true,
            uiClientId: clientId,
          });
          expect(started.status).toBe(201);
          const session = (await started.json()) as { sessionId: string };
          await acknowledgeSeek(startingRevision);
          const permissionId = await waitForPermission(
            sessionManager,
            projectManager,
            session.sessionId,
          );
          expect(
            sessionManager
              .getSessionSnapshot(session.sessionId)
              .events.filter((event) => event.type === 'tool.called')
              .map((event) => event.payload['toolName']),
          ).toEqual(expect.arrayContaining(['get_revision', 'ui_seek', 'propose_revision']));
          const completed = await sessionManager.waitForSessionSettled(session.sessionId);
          const proposal = projectManager.store
            .listProposals(metadata.projectId)
            .find((candidate) => candidate.sessionId === session.sessionId);
          if (!proposal || proposal.status !== 'reviewable') {
            throw new Error(`${item.provider} did not stage a reviewable proposal`);
          }
          expect(proposal.commands).toEqual([
            {
              kind: 'trim',
              clipId: 'synthetic-clip',
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('90', 30, 1),
            },
          ]);
          const beforeApprovalRevision = projectManager.readState().metadata.activeRevision;
          expect(beforeApprovalRevision).toBe(startingRevision);
          const approval = await post(`/proposals/${proposal.proposalId}/approve`, {
            baseRevision: beforeApprovalRevision,
          });
          expect(approval.status).toBe(200);
          const accepted = (await approval.json()) as { revisionId: string };
          const afterApproval = projectManager.readState();
          expect(accepted.revisionId).not.toBe(beforeApprovalRevision);
          expect(afterApproval.document.tracks).toHaveLength(1);
          expect(afterApproval.document.tracks[0]?.clips[0]?.sourceOut).toEqual(
            createRationalTime('90', 30, 1),
          );
          expect(projectManager.verifyOriginalsIntegrity()).toEqual({ ok: true, checkedCount: 1 });
          providerEvidence.push({
            provider: item.provider,
            version,
            model,
            effort:
              process.env[item.provider === 'codex' ? 'KATOR_CODEX_EFFORT' : 'KATOR_CLAUDE_EFFORT'],
            sessionStatus: completed.status,
            permissionApproved: true,
            proposalStatusBeforeApproval: proposal.status,
            proposalApproved: true,
            uiSeekDeliveredAndAcknowledged: true,
            usage: completed.usage,
            resultingRevision: accepted.revisionId,
          });
          expect(projectManager.store.getPermission(permissionId)?.status).toBe('approved');
          // Native resume needs the provider's conversation store to persist. The offline fixture
          // and API-key modes keep it in a throwaway home, so Kator must refuse rather than
          // pretend; the sign-in profile volume keeps it.
          const nativeProfile = Boolean(profileVolumes);
          expect(completed.providerResumable).toBe(nativeProfile);
          if (nativeProfile) {
            sessionManager.resumeSession(session.sessionId, {
              prompt:
                'KATOR_FIXTURE_READ Call get_project_summary and confirm the trim. Do not propose edits.',
              consentGranted: true,
            });
            const resumed = await sessionManager.waitForSessionSettled(session.sessionId);
            expect(resumed.status).toBe('completed');
            expect(resumed.threadId).toBe(completed.threadId);
            expect(resumed.providerSessionRef).toBe(completed.providerSessionRef);
            expect(
              projectManager.store
                .listProposals(metadata.projectId)
                .filter((candidate) => candidate.sessionId === session.sessionId),
            ).toHaveLength(1);
            expect(
              (
                await post('/sessions', {
                  provider: item.provider,
                  model,
                  prompt: 'This turn must be refused',
                  consentGranted: true,
                })
              ).status,
            ).toBe(403);
            expect(projectManager.readState().metadata.activeRevision).toBe(accepted.revisionId);
          } else {
            expect(() =>
              sessionManager.resumeSession(session.sessionId, {
                prompt: 'Continue',
                consentGranted: true,
              }),
            ).toThrow(/does not support native resumption/);
          }
          providerEvidence.at(-1)!['nativeResume'] = nativeProfile ? 'resumed' : 'refused';
          if (offlineFixture) {
            const terminal = [];
            for (const mode of ['failure', 'cancel', 'timeout'] as const) {
              const probe = sessionManager.startSession({
                provider: item.provider,
                model,
                prompt: mode === 'failure' ? 'KATOR_FIXTURE_FAILURE' : 'KATOR_FIXTURE_HOLD',
                consentGranted: true,
              });
              if (mode === 'cancel') {
                const deadline = Date.now() + 4000;
                let running = false;
                while (Date.now() < deadline && !running) {
                  running = Boolean(
                    execFileSync(
                      '/usr/bin/docker',
                      [
                        'ps',
                        '--filter',
                        `network=${process.env['KATOR_PROVIDER_NETWORK_ID']}`,
                        '--filter',
                        'name=kator-provider-',
                        '--format',
                        '{{.Names}}',
                      ],
                      { encoding: 'utf8', timeout: 1000 },
                    ).trim(),
                  );
                  if (!running) await new Promise((resolve) => setTimeout(resolve, 50));
                }
                try {
                  expect(running).toBe(true);
                } finally {
                  await sessionManager.cancelSession(probe.sessionId);
                }
              }
              const settled = await sessionManager.waitForSessionSettled(probe.sessionId);
              expect(settled.status).toBe(mode === 'cancel' ? 'cancelled' : 'failed');
              if (mode === 'timeout') expect(settled.errorMessage).toContain('timed out');
              expect(sessionManager.getSessionSnapshot(probe.sessionId).proposals).toHaveLength(0);
              expect(
                execFileSync(
                  '/usr/bin/docker',
                  [
                    'ps',
                    '-a',
                    '--filter',
                    `network=${process.env['KATOR_PROVIDER_NETWORK_ID']}`,
                    '--filter',
                    'name=kator-provider-',
                    '--format',
                    '{{.Names}}',
                  ],
                  { encoding: 'utf8', timeout: 1000 },
                ).trim(),
              ).toBe('');
              terminal.push({ mode, status: settled.status, errorCode: settled.errorCode });
            }
            providerEvidence.at(-1)!['fixtureTerminalCases'] = terminal;
          }
        }

        await server.close();
        serverClosed = true;
        await sessionManager.cancelActiveSessions();
        const finalFilmPath = path.join(projectDir, 'film.html');
        const finalFilmHash = sha256File(finalFilmPath);
        projectManager.close();
        projectManager = ProjectManager.open(projectDir, runtimeDir).manager;
        expect(sha256File(sourcePath)).toBe(sourceHash);
        expect(sha256File(finalFilmPath)).toBe(finalFilmHash);
        expect(parseFilmComposition(projectManager.readState().filmHtml).tracks).toHaveLength(1);

        const evidence = {
          schemaVersion: 1,
          executedAt: new Date().toISOString(),
          syntheticMediaOnly: true,
          maximumLiveTurnsPerProvider: NATIVE_ACCEPTANCE_MAX_TURNS,
          cleanShutdown: true,
          offlineFixture,
          providerCalls: providerEvidence,
          egress: {
            osNetworkNamespaceIsolated: true,
            control: offlineFixture
              ? 'internal-bridge-fixture-only'
              : 'internal-bridge-provider-gateway',
          },
          integrity: {
            originalsSha256Unchanged: true,
            finalFilmSha256: finalFilmHash,
            reopenedActiveRevision: projectManager.readState().metadata.activeRevision,
          },
        };
        const evidencePath = process.env['KATOR_LIVE_PROVIDER_EVIDENCE_PATH'];
        if (evidencePath) {
          fs.writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, {
            encoding: 'utf8',
            mode: 0o600,
          });
        }
      } finally {
        if (!serverClosed) {
          await server.close();
          await sessionManager.cancelActiveSessions();
        }
        projectManager.close();
      }
    },
    360_000,
  );
});
