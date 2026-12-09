import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderKind } from '@kator/contracts';
import {
  KatorAgentRpcClient,
  alignLoopbackServerUrl,
  canApproveProposal,
  type ProjectSnapshotResponse,
  type SessionSnapshotResponse,
} from './agent-client.js';
import { AgentChatPanel, type ChatTurnMessage } from './editor/AgentChatPanel.js';
import { EditorShell } from './editor/EditorShell.js';
import {
  describeHistoryError,
  keepStepAfterRefusal,
  pushHistoryStep,
  reverseStepFor,
  type HistoryStep,
} from './editor/edit-history.js';
import { describeEditError, type PlannedEdit } from './editor/edit-planning.js';
import {
  buildLocalMediaWorkspaceView,
  isLocalFixtureRequested,
  resolveDevDemoFixture,
  type DevLocalMediaEntry,
} from './editor/demo-fixture.js';
import {
  applyServerMediaUrls,
  projectSnapshotToWorkspaceView,
  type WorkspaceProjectView,
} from './editor/workspace-store.js';
import { EmptyState, StatusBadge, type SelectOption } from './ui/primitives.js';

/** The part of an accepted edit or restore response the editor shows immediately. */
function isAcceptedMutation(
  value: unknown,
): value is Pick<Required<ProjectSnapshotResponse>, 'metadata' | 'document'> {
  if (!value || typeof value !== 'object') return false;
  const { metadata, document } = value as Record<string, unknown>;
  return (
    Boolean(metadata) &&
    typeof (metadata as Record<string, unknown>)['activeRevision'] === 'string' &&
    Boolean(document) &&
    Array.isArray((document as Record<string, unknown>)['tracks'])
  );
}

function enrichProjectWithDevMedia(
  view: WorkspaceProjectView,
  entries: readonly DevLocalMediaEntry[],
): WorkspaceProjectView {
  if (entries.length === 0) return view;
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const media = view.media.map((item) => {
    const matched = byName.get(item.name);
    if (!matched) return item;
    return {
      ...item,
      previewUrl: item.previewUrl ?? matched.url,
      thumbnailUrl: item.thumbnailUrl ?? matched.thumbnailUrl,
    };
  });
  const thumbByMediaId = new Map(media.map((item) => [item.id, item.thumbnailUrl]));
  const clips = view.clips.map((clip) => ({
    ...clip,
    thumbnailUrl: clip.thumbnailUrl ?? thumbByMediaId.get(clip.mediaId),
  }));
  return { ...view, media, clips };
}

const PROVIDER_OPTIONS: readonly SelectOption<ProviderKind>[] = [
  { value: 'mock', label: 'Mock (CI)' },
  { value: 'codex', label: 'Codex CLI' },
  { value: 'claude', label: 'Claude Code CLI' },
];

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
  const [chatMessages, setChatMessages] = useState<ChatTurnMessage[]>([]);
  const [turnStartedAtMs, setTurnStartedAtMs] = useState<number | null>(null);
  const [undoStack, setUndoStack] = useState<HistoryStep[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryStep[]>([]);
  const [editError, setEditError] = useState<string | null>(null);
  // One project mutation (edit, undo, redo, restore) at a time. A ref rather than state: held
  // keys repeat faster than React re-renders, and flipping a busy flag re-rendered the whole
  // editor before the request was even sent.
  const mutationInFlightRef = useRef(false);
  // Counts locally applied server results, so a slower background refresh cannot replace them.
  const snapVersionRef = useRef(0);
  const [devMediaEntries, setDevMediaEntries] = useState<readonly DevLocalMediaEntry[]>([]);
  const [localFixture, setLocalFixture] = useState<WorkspaceProjectView | null>(null);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const [serverMediaUrls, setServerMediaUrls] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [mediaGrantError, setMediaGrantError] = useState<string | null>(null);
  // Bumped to re-request grants, e.g. after a server restart invalidated the previous ones.
  const [mediaGrantNonce, setMediaGrantNonce] = useState(0);
  const lastGrantRetryRef = useRef(0);
  const lastProcessedSeqRef = useRef(0);
  const turnStartedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (!import.meta.env.DEV || typeof window === 'undefined') {
      return undefined;
    }

    let cancelled = false;
    const wantsLocalFixture = isLocalFixtureRequested(window.location.search, true);

    void fetch('/__kator-dev-media/manifest.json')
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as { items?: DevLocalMediaEntry[] };
      })
      .then((payload) => {
        if (cancelled || !payload || !Array.isArray(payload.items)) return;
        setDevMediaEntries(payload.items);
        if (wantsLocalFixture) {
          setLocalFixture(buildLocalMediaWorkspaceView(payload.items));
        }
      })
      .catch(() => {});

    void fetch('/__kator-dev-server/connection.json')
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as {
          serverUrl?: string;
          projectId?: string;
          token?: string;
        };
      })
      .then(async (conn) => {
        if (cancelled || !conn?.serverUrl || !conn.projectId || !conn.token) return;
        const alignedServerUrl = alignLoopbackServerUrl(conn.serverUrl, window.location.hostname);
        setServerUrl(alignedServerUrl);
        setProjectId(conn.projectId);
        setToken(conn.token);
        const autoClient = new KatorAgentRpcClient({
          baseUrl: alignedServerUrl,
          capabilityToken: conn.token,
        });
        const snap = await autoClient.getProjectSnapshot(conn.projectId);
        if (!cancelled) {
          setProjectSnap(snap);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  const client = useMemo(
    () =>
      token && serverUrl
        ? new KatorAgentRpcClient({ baseUrl: serverUrl, capabilityToken: token })
        : null,
    [token, serverUrl],
  );

  // Signed preview URLs for the open project's originals. Re-requested when the project or its
  // asset list changes, and again before the grants expire.
  const mediaProjectId = projectSnap?.metadata.projectId ?? null;
  const mediaAssetKey = projectSnap?.metadata.assets.map((asset) => asset.assetId).join('\n') ?? '';
  useEffect(() => {
    if (!client || !mediaProjectId) {
      setServerMediaUrls(new Map());
      return undefined;
    }
    let cancelled = false;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      client
        .createMediaGrants(mediaProjectId)
        .then((grants) => {
          if (cancelled) return;
          setServerMediaUrls(new Map(grants.map((grant) => [grant.assetId, grant.url])));
          setMediaGrantError(null);
          const earliest = Math.min(...grants.map((grant) => Date.parse(grant.expiresAt)));
          if (Number.isFinite(earliest)) {
            const refreshInMs = Math.max(60_000, earliest - Date.now() - 30 * 60_000);
            refreshTimer = setTimeout(load, refreshInMs);
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setServerMediaUrls(new Map());
          setMediaGrantError(err instanceof Error ? err.message : String(err));
        });
    };
    load();
    return () => {
      cancelled = true;
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  }, [client, mediaProjectId, mediaAssetKey, mediaGrantNonce]);

  // A server restart invalidates every grant, and the media elements then fail to load. Media
  // `error` events do not bubble, so listen in the capture phase and request fresh grants, at
  // most once every 15 seconds so a genuinely missing file cannot cause a request loop.
  useEffect(() => {
    if (typeof document === 'undefined' || !serverUrl) return undefined;
    const mediaPrefix = `${serverUrl}/api/projects/`;
    const onMediaError = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLMediaElement || target instanceof HTMLImageElement)) return;
      const src = target.currentSrc || target.getAttribute('src') || '';
      if (!src.startsWith(mediaPrefix) || !src.includes('/media/')) return;
      const now = Date.now();
      if (now - lastGrantRetryRef.current < 15_000) return;
      lastGrantRetryRef.current = now;
      setMediaGrantNonce((value) => value + 1);
    };
    document.addEventListener('error', onMediaError, true);
    return () => document.removeEventListener('error', onMediaError, true);
  }, [serverUrl]);

  function appendSettledTurnMessage(detail: SessionSnapshotResponse) {
    if (detail.session.status === 'running' || detail.session.status === 'awaiting_permission') {
      return;
    }
    if (detail.session.lastSeq <= lastProcessedSeqRef.current) {
      return;
    }

    const turnEvents = detail.events.filter((e) => e.seq > lastProcessedSeqRef.current);
    lastProcessedSeqRef.current = detail.session.lastSeq;
    const elapsedMs =
      turnStartedAtRef.current !== null
        ? Math.max(0, Date.now() - turnStartedAtRef.current)
        : (detail.session.usage.latencyMs ?? undefined);
    turnStartedAtRef.current = null;
    setTurnStartedAtMs(null);

    const toolCalls: Array<{
      readonly name: string;
      readonly seq: number;
      readonly timestamp: string;
    }> = [];
    const thinkingSteps: string[] = [];
    let completionText = '';
    let proposalId: string | undefined;

    for (const evt of turnEvents) {
      if (evt.type === 'tool.called' && typeof evt.payload['toolName'] === 'string') {
        toolCalls.push({
          name: evt.payload['toolName'],
          seq: evt.seq,
          timestamp: evt.timestamp,
        });
      } else if (evt.type === 'assistant.delta' && typeof evt.payload['text'] === 'string') {
        thinkingSteps.push(evt.payload['text']);
      } else if (evt.type === 'proposal.staged' && typeof evt.payload['proposalId'] === 'string') {
        proposalId = evt.payload['proposalId'];
      } else if (evt.type === 'session.completed') {
        if (typeof evt.payload['message'] === 'string') {
          completionText = evt.payload['message'];
        }
        if (typeof evt.payload['proposalId'] === 'string') {
          proposalId = evt.payload['proposalId'];
        }
      }
    }

    const fallbackText =
      detail.session.status === 'failed'
        ? (detail.session.errorMessage ?? 'Agent turn failed.')
        : detail.session.status === 'cancelled'
          ? 'Session cancelled.'
          : 'Turn completed.';
    const bodyText = completionText || thinkingSteps[thinkingSteps.length - 1] || fallbackText;

    setChatMessages((prev) => [
      ...prev,
      {
        id: `msg-assistant-${detail.session.sessionId}-${String(detail.session.lastSeq)}`,
        role: 'assistant',
        text: bodyText,
        ...(thinkingSteps.length > 0 ? { thinkingSteps } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(elapsedMs !== undefined ? { durationMs: elapsedMs } : {}),
        ...(proposalId ? { proposalId } : {}),
        timestamp: detail.session.updatedAt,
      },
    ]);
  }

  useEffect(() => {
    if (!client || !projectSnap || !sessionSnap || sessionSnap.session.status !== 'running') {
      return undefined;
    }
    let cancelled = false;
    const activeProjectId = projectSnap.metadata.projectId;
    const activeSessionId = sessionSnap.session.sessionId;
    const interval = window.setInterval(() => {
      void client
        .getSessionSnapshot(activeProjectId, activeSessionId, 0)
        .then(async (detail) => {
          if (cancelled) return;
          setSessionSnap(detail);
          if (detail.session.status !== 'running') {
            appendSettledTurnMessage(detail);
            const refreshed = await client.getProjectSnapshot(activeProjectId);
            if (!cancelled) {
              setProjectSnap(refreshed);
            }
          }
        })
        .catch(() => {});
    }, 180);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [client, projectSnap, sessionSnap?.session.sessionId, sessionSnap?.session.status]);

  async function handleRefreshProject() {
    if (!client || !projectId.trim()) return;
    setRpcError(null);
    const startedAt = snapVersionRef.current;
    try {
      const snap = await client.getProjectSnapshot(projectId.trim());
      // An edit accepted while this request was in flight is newer than this response.
      if (snapVersionRef.current !== startedAt) return;
      // Keep the current project objects when the refresh brings the same project, so the
      // timeline and preview are not rebuilt for an identical state.
      setProjectSnap((prev) =>
        prev?.document &&
        JSON.stringify(prev.metadata) === JSON.stringify(snap.metadata) &&
        JSON.stringify(prev.document) === JSON.stringify(snap.document)
          ? { ...snap, metadata: prev.metadata, document: prev.document }
          : snap,
      );
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Shows the project state the server returned for an accepted edit or restore straight away.
   * The full snapshot (checkpoints, proposal status) is then refreshed in the background.
   */
  function applyAcceptedState(result: unknown): boolean {
    if (!isAcceptedMutation(result)) return false;
    snapVersionRef.current += 1;
    setProjectSnap((prev) =>
      prev ? { ...prev, metadata: result.metadata, document: result.document } : prev,
    );
    return true;
  }

  async function handleSendMessage(overridePrompt?: string) {
    const text = (overridePrompt ?? prompt).trim();
    if (!client || !projectId.trim() || !consentGranted || !text) return;
    setRpcError(null);
    setPrompt('');
    const startedAt = Date.now();
    turnStartedAtRef.current = startedAt;
    setTurnStartedAtMs(startedAt);

    setChatMessages((prev) => [
      ...prev,
      {
        id: `msg-user-${String(Date.now())}-${String(prev.length)}`,
        role: 'user',
        text,
        timestamp: new Date().toISOString(),
      },
    ]);

    try {
      const targetProjectId = projectId.trim();
      const canResume = Boolean(
        sessionSnap &&
        sessionSnap.session.provider === provider &&
        sessionSnap.continuity?.canResumeProvider &&
        sessionSnap.session.status !== 'running' &&
        sessionSnap.session.status !== 'awaiting_permission',
      );

      if (canResume && sessionSnap) {
        lastProcessedSeqRef.current = sessionSnap.session.lastSeq;
        await client.resumeSession(targetProjectId, sessionSnap.session.sessionId, {
          prompt: text,
          consentGranted,
        });
        const detail = await client.getSessionSnapshot(
          targetProjectId,
          sessionSnap.session.sessionId,
          0,
        );
        setSessionSnap(detail);
        if (detail.session.status !== 'running') {
          appendSettledTurnMessage(detail);
          const refreshed = await client.getProjectSnapshot(targetProjectId);
          setProjectSnap(refreshed);
        }
      } else {
        lastProcessedSeqRef.current = 0;
        const sess = await client.startSession({
          projectId: targetProjectId,
          provider,
          model,
          prompt: text,
          consentGranted,
        });
        const detail = await client.getSessionSnapshot(targetProjectId, sess.sessionId, 0);
        setSessionSnap(detail);
        if (detail.session.status !== 'running') {
          appendSettledTurnMessage(detail);
          const refreshed = await client.getProjectSnapshot(targetProjectId);
          setProjectSnap(refreshed);
        }
      }
    } catch (err) {
      turnStartedAtRef.current = null;
      setTurnStartedAtMs(null);
      setRpcError(err instanceof Error ? err.message : String(err));
    }
  }

  function handleNewChat() {
    setSessionSnap(null);
    setChatMessages([]);
    setRpcError(null);
    turnStartedAtRef.current = null;
    setTurnStartedAtMs(null);
    lastProcessedSeqRef.current = 0;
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
      appendSettledTurnMessage(detail);
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : String(err));
    }
  }

  /** Restores a checkpoint chosen from the checkpoint list; undo restores the one before it. */
  async function handleRestoreRevision(targetRevisionId: string) {
    if (!client || !projectSnap || mutationInFlightRef.current) return;
    const prevRevision = projectSnap.metadata.activeRevision;
    setRpcError(null);
    mutationInFlightRef.current = true;
    try {
      const restored = await client.restoreCheckpoint(
        projectSnap.metadata.projectId,
        targetRevisionId,
      );
      const shown = applyAcceptedState(restored);
      setUndoStack((prev) => pushHistoryStep(prev, { kind: 'restore', revisionId: prevRevision }));
      setRedoStack([]);
      if (shown) void handleRefreshProject();
      else await handleRefreshProject();
    } catch (e) {
      setRpcError(e instanceof Error ? e.message : String(e));
    } finally {
      mutationInFlightRef.current = false;
    }
  }

  /**
   * Applies the top undo (or redo) step. A command step goes through the same revision-checked
   * command path as any edit, against the current revision, so changes made since the original
   * edit (including agent edits) are kept. Its own reverse is computed from the project as it is
   * now and becomes the matching redo (or undo) step.
   */
  async function handleHistoryStep(direction: 'undo' | 'redo') {
    const stack = direction === 'undo' ? undoStack : redoStack;
    const step = stack[stack.length - 1];
    if (!step || !client || !projectSnap || mutationInFlightRef.current) return;
    const setFrom = direction === 'undo' ? setUndoStack : setRedoStack;
    const setTo = direction === 'undo' ? setRedoStack : setUndoStack;
    const { projectId: activeProjectId, activeRevision: baseRevision } = projectSnap.metadata;
    const before = projectSnap.document;
    mutationInFlightRef.current = true;
    setEditError(null);
    setRpcError(null);
    let refresh: Promise<void> | null = null;
    try {
      const result =
        step.kind === 'commands'
          ? await client.applyHumanEdit(activeProjectId, {
              projectId: activeProjectId,
              baseRevision,
              requestId: `human-${direction}-${crypto.randomUUID()}`,
              actor: 'human',
              commands: step.commands,
            })
          : await client.restoreCheckpoint(activeProjectId, step.revisionId);
      const opposite: HistoryStep =
        step.kind === 'commands'
          ? reverseStepFor(before, step.commands, baseRevision)
          : { kind: 'restore', revisionId: baseRevision };
      setFrom((prev) => prev.slice(0, -1));
      setTo((prev) => pushHistoryStep(prev, opposite));
      if (applyAcceptedState(result)) refresh = handleRefreshProject();
      else await handleRefreshProject();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!keepStepAfterRefusal(message)) setFrom((prev) => prev.slice(0, -1));
      setEditError(describeHistoryError(direction, message));
      await handleRefreshProject();
    } finally {
      mutationInFlightRef.current = false;
    }
    await refresh;
  }

  /**
   * Sends one manual edit through the server's revision-checked command path. The server
   * validates it again; a refused edit changes nothing and is reported on the timeline. The
   * project is refreshed either way, so a stale timeline is replaced by the current one.
   */
  async function handleSubmitEdit(plan: PlannedEdit) {
    if (!client || !projectSnap || mutationInFlightRef.current) return;
    const { projectId: activeProjectId, activeRevision: baseRevision } = projectSnap.metadata;
    const before = projectSnap.document;
    mutationInFlightRef.current = true;
    setEditError(null);
    let refresh: Promise<void> | null = null;
    try {
      const result = await client.applyHumanEdit(activeProjectId, {
        projectId: activeProjectId,
        baseRevision,
        requestId: `human-${crypto.randomUUID()}`,
        actor: 'human',
        commands: plan.commands,
      });
      setUndoStack((prev) =>
        pushHistoryStep(prev, reverseStepFor(before, plan.commands, baseRevision)),
      );
      setRedoStack([]);
      // The accepted state is on screen now; the rest of the snapshot follows in the background.
      if (applyAcceptedState(result)) refresh = handleRefreshProject();
      else await handleRefreshProject();
    } catch (err) {
      setEditError(describeEditError(err instanceof Error ? err.message : String(err)));
      // A refused edit may mean the project moved on; load it before the next edit is allowed.
      await handleRefreshProject();
    } finally {
      mutationInFlightRef.current = false;
    }
    await refresh;
  }

  function handleUndo() {
    void handleHistoryStep('undo');
  }

  function handleRedo() {
    void handleHistoryStep('redo');
  }

  function handleApproveProposalById(proposalId: string) {
    if (!client || !projectSnap) return;
    const prevRev = projectSnap.metadata.activeRevision;
    void client
      .approveProposal(projectSnap.metadata.projectId, proposalId, activeRevision)
      .then(() => {
        setUndoStack((prev) => pushHistoryStep(prev, { kind: 'restore', revisionId: prevRev }));
        setRedoStack([]);
        return handleRefreshProject();
      })
      .catch((e) => setRpcError(e instanceof Error ? e.message : String(e)));
  }

  function handleRejectProposalById(proposalId: string) {
    if (!client || !projectSnap) return;
    void client
      .rejectProposal(projectSnap.metadata.projectId, proposalId, 'Rejected in agent panel')
      .then(() => handleRefreshProject())
      .catch((e) => setRpcError(e instanceof Error ? e.message : String(e)));
  }

  const devFixture = useMemo(
    () =>
      import.meta.env.DEV && typeof window !== 'undefined'
        ? resolveDevDemoFixture(window.location.search, true)
        : null,
    [],
  );

  // Derived once per snapshot, so an unrelated re-render does not rebuild the timeline view and
  // re-render every memoized panel below it.
  // Stable identities for the editor's callbacks, so a re-render of this component (for example
  // when the background refresh brings new checkpoints) does not re-render the timeline.
  const latestHandlersRef = useRef({ handleSubmitEdit, handleUndo, handleRedo });
  latestHandlersRef.current = { handleSubmitEdit, handleUndo, handleRedo };
  const stableSubmitEdit = useCallback(
    (plan: PlannedEdit) => latestHandlersRef.current.handleSubmitEdit(plan),
    [],
  );
  const stableUndo = useCallback(() => latestHandlersRef.current.handleUndo(), []);
  const stableRedo = useCallback(() => latestHandlersRef.current.handleRedo(), []);

  const snapMetadata = projectSnap?.metadata;
  const snapDocument = projectSnap?.document;
  const workspaceProject = useMemo(
    () =>
      snapMetadata
        ? enrichProjectWithDevMedia(
            applyServerMediaUrls(
              projectSnapshotToWorkspaceView({
                metadata: snapMetadata,
                ...(snapDocument ? { document: snapDocument } : {}),
              }),
              serverMediaUrls,
            ),
            devMediaEntries,
          )
        : (localFixture ?? devFixture),
    [snapMetadata, snapDocument, serverMediaUrls, devMediaEntries, localFixture, devFixture],
  );
  const allProposals = projectSnap?.proposals ?? sessionSnap?.proposals ?? [];
  const activeProposal = sessionSnap?.proposals[0] ?? projectSnap?.proposals[0] ?? null;
  const activeRevision = projectSnap?.metadata.activeRevision ?? 'none';
  const hasUnreconciled = (projectSnap?.unreconciledJournals.length ?? 0) > 0;
  const approveGate = activeProposal
    ? canApproveProposal(activeProposal, activeRevision, hasUnreconciled)
    : null;
  const liveTurnEvents = sessionSnap
    ? sessionSnap.events.filter((e) => e.seq > lastProcessedSeqRef.current)
    : [];

  const agentSlot = (
    <AgentChatPanel
      providerOptions={PROVIDER_OPTIONS}
      provider={provider}
      model={model}
      prompt={prompt}
      consentGranted={consentGranted}
      serverUrl={serverUrl}
      projectId={projectId}
      token={token}
      connected={Boolean(projectSnap)}
      activeRevision={activeRevision}
      hasUnreconciled={hasUnreconciled}
      sessionSnap={sessionSnap}
      proposals={allProposals}
      messages={chatMessages}
      liveEvents={liveTurnEvents}
      turnStartedAtMs={turnStartedAtMs}
      rpcError={
        rpcError ?? (mediaGrantError ? `Preview media unavailable: ${mediaGrantError}` : null)
      }
      onProviderChange={(nextProvider) => {
        setProvider(nextProvider);
        setConsentGranted(false);
      }}
      onModelChange={setModel}
      onPromptChange={setPrompt}
      onConsentChange={setConsentGranted}
      onServerUrlChange={setServerUrl}
      onProjectIdChange={setProjectId}
      onTokenChange={setToken}
      onRefreshProject={() => void handleRefreshProject()}
      onSendMessage={(overridePrompt) => void handleSendMessage(overridePrompt)}
      onCancelSession={() => void handleCancelSession()}
      onNewChat={handleNewChat}
      onApproveProposal={handleApproveProposalById}
      onRejectProposal={handleRejectProposalById}
    />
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
                const prevRev = projectSnap.metadata.activeRevision;
                void client
                  .approveProposal(
                    projectSnap.metadata.projectId,
                    activeProposal.proposalId,
                    activeRevision,
                  )
                  .then(() => {
                    setUndoStack((prev) =>
                      pushHistoryStep(prev, { kind: 'restore', revisionId: prevRev }),
                    );
                    setRedoStack([]);
                    return handleRefreshProject();
                  })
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
                  void handleRestoreRevision(cp.revisionId);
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
      canUndo={Boolean(client && projectSnap && !hasUnreconciled && undoStack.length > 0)}
      canRedo={Boolean(client && projectSnap && !hasUnreconciled && redoStack.length > 0)}
      onUndo={stableUndo}
      onRedo={stableRedo}
      onSubmitEdit={stableSubmitEdit}
      editingDisabled={!client || !projectSnap || hasUnreconciled}
      editError={
        editError ??
        (hasUnreconciled ? 'Editing is paused until the interrupted operation is resolved.' : null)
      }
      serverStatusLabel={
        projectSnap ? `Server: connected (${activeRevision})` : 'Server: disconnected'
      }
    />
  );
}
