import { useState } from 'react';
import type { ProviderKind } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import {
  KatorAgentRpcClient,
  canApproveProposal,
  formatSessionUsageLabel,
  type ProjectSnapshotResponse,
  type SessionSnapshotResponse,
} from './agent-client.js';
import { EditorShell } from './editor/EditorShell.js';
import { resolveDevDemoFixture } from './editor/demo-fixture.js';
import { projectSnapshotToWorkspaceView } from './editor/workspace-store.js';
import { EmptyState, StatusBadge } from './ui/primitives.js';

export function App() {
  const [provider, setProvider] = useState<ProviderKind>('mock');
  const [model, setModel] = useState('mock-v1');
  const [prompt, setPrompt] = useState('');
  const [consentGranted, setConsentGranted] = useState(false);
  const [serverUrl, setServerUrl] = useState('http://127.0.0.1:4173');
  const [token, setToken] = useState('');
  const [projectId, setProjectId] = useState('');
  const [projectSnap, setProjectSnap] = useState<ProjectSnapshotResponse | null>(null);
  const [sessionSnap, setSessionSnap] = useState<SessionSnapshotResponse | null>(null);
  const [rpcError, setRpcError] = useState<string | null>(null);

  const client =
    token && serverUrl
      ? new KatorAgentRpcClient({ baseUrl: serverUrl, capabilityToken: token })
      : null;

  async function handleRefreshProject() {
    if (!client || !projectId.trim()) return;
    setRpcError(null);
    try {
      const snap = await client.getProjectSnapshot(projectId.trim());
      setProjectSnap(snap);
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleStartSession() {
    if (!client || !projectId.trim() || !consentGranted) return;
    setRpcError(null);
    try {
      const sess = await client.startSession({
        projectId: projectId.trim(),
        provider,
        model,
        prompt,
        consentGranted,
      });
      const detail = await client.getSessionSnapshot(projectId.trim(), sess.sessionId, 0);
      setSessionSnap(detail);
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleCancelSession() {
    if (!client || !projectSnap || !sessionSnap) return;
    setRpcError(null);
    try {
      await client.cancelSession(projectSnap.metadata.projectId, sessionSnap.session.sessionId);
      const detail = await client.getSessionSnapshot(
        projectSnap.metadata.projectId,
        sessionSnap.session.sessionId,
        0,
      );
      setSessionSnap(detail);
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : String(err));
    }
  }

  const devFixture =
    import.meta.env.DEV && typeof window !== 'undefined'
      ? resolveDevDemoFixture(window.location.search, true)
      : null;

  const workspaceProject = projectSnap ? projectSnapshotToWorkspaceView(projectSnap) : devFixture;
  const activeProposal = sessionSnap?.proposals[0] ?? projectSnap?.proposals[0] ?? null;
  const activeRevision = projectSnap?.metadata.activeRevision ?? 'none';
  const hasUnreconciled = (projectSnap?.unreconciledJournals.length ?? 0) > 0;
  const approveGate = activeProposal
    ? canApproveProposal(activeProposal, activeRevision, hasUnreconciled)
    : null;
  const firstEditableClip = workspaceProject?.clips.find((clip) => !clip.locked) ?? null;

  const agentSlot = (
    <div className="kator-stack">
      <StatusBadge
        tone={projectSnap ? 'success' : 'neutral'}
        label={projectSnap ? `Connected (${activeRevision})` : 'Disconnected — awaiting server'}
      />

      <label className="kator-field">
        <span>Server URL</span>
        <input
          className="kator-input"
          value={serverUrl}
          onChange={(e) => setServerUrl(e.target.value)}
        />
      </label>
      <label className="kator-field">
        <span>Project ID</span>
        <input
          className="kator-input"
          value={projectId}
          placeholder="proj-..."
          onChange={(e) => setProjectId(e.target.value)}
        />
      </label>
      <label className="kator-field">
        <span>Capability Token</span>
        <input
          className="kator-input"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
      </label>
      <button
        type="button"
        className="kator-btn"
        disabled={!client || !projectId.trim()}
        onClick={() => void handleRefreshProject()}
      >
        Connect &amp; Refresh
      </button>

      <label className="kator-field">
        <span>Provider</span>
        <select
          className="kator-input"
          value={provider}
          onChange={(e) => setProvider(e.target.value as ProviderKind)}
        >
          <option value="mock">Mock (CI)</option>
          <option value="codex">Codex CLI</option>
          <option value="claude">Claude Code CLI</option>
        </select>
      </label>
      <label className="kator-field">
        <span>Model</span>
        <input className="kator-input" value={model} onChange={(e) => setModel(e.target.value)} />
      </label>
      <label className="kator-field">
        <span>Prompt</span>
        <input
          className="kator-input"
          value={prompt}
          placeholder="Stage proposed edit..."
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      <label className="kator-row">
        <input
          type="checkbox"
          checked={consentGranted}
          onChange={(e) => setConsentGranted(e.target.checked)}
        />
        <span className="kator-muted">Explicit provider consent granted</span>
      </label>

      <div className="kator-row">
        <button
          type="button"
          className="kator-btn kator-btn--primary"
          disabled={!client || !projectId.trim() || !consentGranted}
          onClick={() => void handleStartSession()}
        >
          Start Session
        </button>
        <button
          type="button"
          className="kator-btn"
          disabled={!sessionSnap || sessionSnap.session.status !== 'running'}
          onClick={() => void handleCancelSession()}
        >
          Cancel
        </button>
      </div>

      {rpcError ? (
        <p role="alert" className="kator-muted">
          {rpcError}
        </p>
      ) : null}

      {sessionSnap ? (
        <div className="kator-surface-box kator-stack">
          <div className="kator-mono">
            {sessionSnap.session.provider} · {sessionSnap.session.status}
          </div>
          <div className="kator-muted">{formatSessionUsageLabel(sessionSnap.session.usage)}</div>
          {sessionSnap.continuity ? (
            <div className="kator-muted">
              Continuity: {sessionSnap.continuity.mode} · Provider resume:{' '}
              {sessionSnap.continuity.canResumeProvider ? 'available' : 'unavailable (ephemeral)'}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const reviewSlot = (
    <div className="kator-stack">
      {hasUnreconciled && projectSnap ? (
        <div className="kator-surface-box kator-stack" aria-label="Recovery reconciliation">
          <StatusBadge tone="danger" label="Unreconciled recovery state" />
          <div className="kator-muted">
            Writes are blocked until recovery journals ({projectSnap.unreconciledJournals.length})
            are reconciled.
          </div>
          <div className="kator-row">
            <button
              type="button"
              className="kator-btn"
              disabled={!client}
              onClick={() => {
                if (!client) return;
                void client
                  .reconcileRecovery(projectSnap.metadata.projectId, 'rollback')
                  .then(() => handleRefreshProject())
                  .catch((e) => setRpcError(e instanceof Error ? e.message : String(e)));
              }}
            >
              Rollback Recovery
            </button>
            <button
              type="button"
              className="kator-btn kator-btn--primary"
              disabled={!client}
              onClick={() => {
                if (!client) return;
                void client
                  .reconcileRecovery(projectSnap.metadata.projectId, 'complete_commit')
                  .then(() => handleRefreshProject())
                  .catch((e) => setRpcError(e instanceof Error ? e.message : String(e)));
              }}
            >
              Complete Commit
            </button>
          </div>
        </div>
      ) : null}

      {activeProposal ? (
        <div className="kator-surface-box kator-stack" aria-label="Staged proposal review">
          <div className="kator-mono">
            {activeProposal.proposalId} · {activeProposal.status}
          </div>
          <div className="kator-muted">
            Base {activeProposal.baseRevision} · Delta {String(activeProposal.diff.deltaSeconds)}s
          </div>
          {approveGate && !approveGate.allowed && approveGate.reason ? (
            <div className="kator-muted">{approveGate.reason}</div>
          ) : null}
          <div className="kator-row">
            <button
              type="button"
              className="kator-btn kator-btn--primary"
              disabled={!client || !projectSnap || !approveGate?.allowed}
              onClick={() => {
                if (!client || !projectSnap) return;
                void client
                  .approveProposal(
                    projectSnap.metadata.projectId,
                    activeProposal.proposalId,
                    activeRevision,
                  )
                  .then(() => handleRefreshProject())
                  .catch((e) => setRpcError(e instanceof Error ? e.message : String(e)));
              }}
            >
              Approve Proposal
            </button>
            <button
              type="button"
              className="kator-btn"
              disabled={!client || !projectSnap || activeProposal.status !== 'reviewable'}
              onClick={() => {
                if (!client || !projectSnap) return;
                void client
                  .rejectProposal(
                    projectSnap.metadata.projectId,
                    activeProposal.proposalId,
                    'Rejected in review panel',
                  )
                  .then(() => handleRefreshProject())
                  .catch((e) => setRpcError(e instanceof Error ? e.message : String(e)));
              }}
            >
              Reject
            </button>
          </div>
        </div>
      ) : (
        <EmptyState
          title="No pending proposals"
          description="Staged agent proposals will appear here with base revision, clip diffs, and lock conflicts before apply."
        />
      )}

      {projectSnap && firstEditableClip ? (
        <div className="kator-surface-box kator-stack" aria-label="Canonical human edit">
          <div className="kator-muted">Canonical command path ({activeRevision})</div>
          <button
            type="button"
            className="kator-btn"
            disabled={!client || hasUnreconciled}
            onClick={() => {
              if (!client) return;
              void client
                .applyHumanEdit(projectSnap.metadata.projectId, {
                  projectId: projectSnap.metadata.projectId,
                  baseRevision: activeRevision,
                  requestId: `human-trim-${String(Date.now())}`,
                  actor: 'human',
                  commands: [
                    {
                      kind: 'trim',
                      clipId: firstEditableClip.id,
                      sourceIn: createRationalTime(
                        '0',
                        workspaceProject?.fpsNumerator ?? 30000,
                        workspaceProject?.fpsDenominator ?? 1001,
                      ),
                      sourceOut: createRationalTime(
                        '60',
                        workspaceProject?.fpsNumerator ?? 30000,
                        workspaceProject?.fpsDenominator ?? 1001,
                      ),
                    },
                  ],
                })
                .then(() => handleRefreshProject())
                .catch((e) => setRpcError(e instanceof Error ? e.message : String(e)));
            }}
          >
            Apply Sample Trim (Human Command)
          </button>
        </div>
      ) : null}

      {projectSnap && projectSnap.checkpoints.length > 0 ? (
        <div className="kator-surface-box kator-stack" aria-label="Checkpoints">
          <div className="kator-mono">Checkpoints ({projectSnap.checkpoints.length})</div>
          {projectSnap.checkpoints.slice(0, 5).map((cp) => (
            <div key={cp.checkpointId} className="kator-row">
              <span className="kator-mono">{cp.revisionId}</span>
              <button
                type="button"
                className="kator-btn"
                disabled={!client || hasUnreconciled}
                onClick={() => {
                  if (!client) return;
                  void client
                    .restoreCheckpoint(projectSnap.metadata.projectId, cp.checkpointId)
                    .then(() => handleRefreshProject())
                    .catch((e) => setRpcError(e instanceof Error ? e.message : String(e)));
                }}
              >
                Restore
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );

  return (
    <EditorShell
      initialProject={workspaceProject}
      agentSlot={agentSlot}
      reviewSlot={reviewSlot}
      serverStatusLabel={
        projectSnap ? `Server: connected (${activeRevision})` : 'Server: disconnected'
      }
    />
  );
}
