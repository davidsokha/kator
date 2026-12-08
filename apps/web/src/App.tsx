import { useState } from 'react';
import type { ProviderKind } from '@kator/contracts';
import {
  KatorAgentRpcClient,
  canApproveProposal,
  formatSessionUsageLabel,
  type ProjectSnapshotResponse,
  type SessionSnapshotResponse,
} from './agent-client.js';
import { createEmptyWorkspaceSummary } from './workspace.js';

export function App() {
  const summary = createEmptyWorkspaceSummary();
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

  const activeProposal = sessionSnap?.proposals[0] ?? projectSnap?.proposals[0] ?? null;
  const activeRevision = projectSnap?.metadata.activeRevision ?? 'none';
  const hasUnreconciled = (projectSnap?.unreconciledJournals.length ?? 0) > 0;
  const approveGate = activeProposal
    ? canApproveProposal(activeProposal, activeRevision, hasUnreconciled)
    : null;

  return (
    <div className="kator-shell">
      <header className="kator-header">
        <div className="kator-brand">
          <span>Kator</span>
          <span className="kator-muted">Phase 0 · Schema v{summary.schemaVersion}</span>
        </div>
        <div className="kator-muted">
          {projectSnap ? `${projectSnap.metadata.name} (${activeRevision})` : 'No project open'}
        </div>
      </header>

      <div className="kator-workspace">
        <aside className="kator-panel" aria-label="Media panel">
          <h2 className="kator-panel-title">Media</h2>
          <p className="kator-muted">
            {projectSnap
              ? `${String(projectSnap.metadata.assets.length)} linked assets (read-only)`
              : `${String(summary.clipCount)} imported clips. Connect local project server to inspect.`}
          </p>
        </aside>

        <main className="kator-center" aria-label="Editor workspace">
          <section className="kator-preview" aria-label="Preview monitor">
            <p className="kator-muted">
              Preview inactive — canonical timeline authority on server.
            </p>
          </section>
          <section className="kator-timeline" aria-label="Timeline">
            <h2 className="kator-panel-title">Timeline</h2>
            <p className="kator-mono">Playhead: {summary.playheadTimecode}</p>
          </section>
        </main>

        <aside
          className="kator-panel kator-panel--right kator-stack"
          aria-label="Inspector and agent panel"
        >
          <h2 className="kator-panel-title">Agent & Proposal Review</h2>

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
            Connect & Refresh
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
            <input
              className="kator-input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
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
              <div className="kator-muted">
                {formatSessionUsageLabel(sessionSnap.session.usage)}
              </div>
              {sessionSnap.continuity ? (
                <div className="kator-muted">
                  Continuity: {sessionSnap.continuity.mode} · Provider resume:{' '}
                  {sessionSnap.continuity.canResumeProvider
                    ? 'available'
                    : 'unavailable (ephemeral)'}
                </div>
              ) : null}
            </div>
          ) : null}

          {activeProposal ? (
            <div className="kator-surface-box kator-stack" aria-label="Staged proposal review">
              <div className="kator-mono">
                {activeProposal.proposalId} · {activeProposal.status}
              </div>
              <div className="kator-muted">
                Base {activeProposal.baseRevision} · Delta{' '}
                {String(activeProposal.diff.deltaSeconds)}s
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
          ) : null}
        </aside>
      </div>

      <footer className="kator-statusbar" aria-label="Status bar">
        <span>{summary.statusMessage}</span>
        <span className="kator-mono">
          {projectSnap ? `Server: connected (${activeRevision})` : 'Server: disconnected'}
        </span>
      </footer>
    </div>
  );
}
