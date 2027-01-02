import {
  eligibleDiagnostics,
  mayStage,
  automaticProposal,
  outsideProposal,
  queuedExportProposalId,
  type EditMode,
  type AuthorizedTurn,
  type SentTurn,
  openPermissionId,
} from './editor/auto-edit.js';
import type { SoundLibraryApi } from './editor/SoundLibrary.js';
import type { MusicLibraryApi } from './editor/MusicLibrary.js';
import type {
  MotionSequenceRequest,
  PreparedMotionSequence,
} from './editor/motion-sequence-planning.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  EditCommand,
  LocalTaskStatus,
  ProjectMetadata,
  ProposalRecord,
  RationalTime,
  UiCommandResult,
  ProviderCatalogEntry,
  ProviderKind,
  StartExportRequest,
  TranslationProviderKind,
  SoundEffectId,
} from '@kator/contracts';
import { hasVisibleChanges, type ParsedFilmDocument, type ProposalComparison } from '@kator/core';
import {
  KatorAgentRpcClient,
  KatorRpcError,
  canApproveProposal,
  validateLoopbackServerUrl,
  type LibraryResponse,
  type MediaGrant,
  type MediaImportResponse,
  type MediaImportProgress,
  type MediaUploadProgress,
  type ProjectSnapshotResponse,
  type SessionSnapshotResponse,
  type RefusedLogo,
} from './agent-client.js';
import { readInjectedConnection } from './desktop-connection.js';
import { useI18n } from './i18n/index.js';
import {
  AgentChatPanel,
  type AgentChatPanelProps,
  turnReply,
  type ChatTurnMessage,
  type PendingPermissionRequest,
} from './editor/AgentChatPanel.js';
import type { CaptionImageLoader } from './editor/caption-overlay.js';
import type { ShapeTextLoader } from './editor/ShapeMasks.js';
import { DubbingClient } from './editor/dubbing-client.js';
import { EditorShell } from './editor/EditorShell.js';
import { isImportableName } from './editor/media-files.js';
import type { AudioTrackApi } from './editor/AudioTrackSection.js';
import type { ProxyPreparationApi } from './editor/proxy-preparation.js';
import type { TranscriptApi } from './editor/TranscriptPanel.js';
import {
  exportFilename,
  readStoredExportLocation,
  type ExportOptions,
  type ExportState,
} from './editor/ExportDialog.js';
import type { ImportOutcome } from './editor/ImportDialog.js';
import type { PreviewStorageApi } from './editor/PreviewStorageSettings.js';
import type { LocalTasksApi } from './editor/LocalTasksIndicator.js';
import {
  ProposalReviewPanel,
  type ProposalNavigateTarget,
  type ReviewLoadState,
} from './editor/ProposalReviewPanel.js';
import {
  buildProposalChangeStops,
  effectiveProposalPreviewMode,
  findFirstProposalChangeTime,
  isProposalPreviewable,
  selectActiveProposal,
  type ProposalPreviewMode,
} from './editor/proposal-preview.js';
import {
  ConnectedAgents,
  useOutsideAgents,
  type OutsideAgentsApi,
} from './editor/OutsideAgents.js';
import { CheckpointList } from './editor/CheckpointList.js';
import { prepareProviderAccounts, type ProviderAccountsApi } from './editor/ProviderList.js';
import {
  EDIT_MODE_KEY,
  readEditMode,
  saveEditMode,
  readAgentPreferences,
  readDisabledProviders,
  saveAgentPreferences,
  saveDisabledProviders,
} from './editor/agent-preferences.js';
import { withAttachedMedia, type ChatMediaRef } from './editor/ChatMedia.js';
import { chatHandoffReceipt, selectChatHandoff } from './editor/chat-handoff.js';
import {
  chatTitle,
  deleteChat,
  FIRST_CHAT,
  readChatHistory,
  readChats,
  renameChat,
  saveChat,
  saveChatHistory,
  type SavedChat,
  saveChatSession,
} from './editor/chat-history.js';
import { ChatList } from './editor/ChatList.js';
import { PROVIDER_OPTIONS } from './editor/provider-options.js';
import { activityNotes, buildTurnActivity, settleTurnActivity } from './editor/turn-activity.js';
import type {
  AgentSettingsConfig,
  DiagnosticsApi,
  HardwareApi,
  LocalAiApi,
  UploadsApi,
  SettingsSectionId,
} from './editor/SettingsDialog.js';
import { setCrashReporter } from './ErrorSurface.js';
import type { TemplateImageLoader } from './editor/template-overlay.js';
import {
  EMPTY_HISTORY,
  describeHistoryError,
  keepStepAfterRefusal,
  pushHistoryStep,
  reverseStepFor,
  sameHistoryContent,
  type EditHistory,
  type HistoryStep,
} from './editor/edit-history.js';
import {
  MAX_QUEUED_EDITS,
  predictEdit,
  predictTemplateProps,
  replayPendingEdits,
  type EditSettlement,
  type ProjectState,
  type QueuedEdit,
  type SubmitEditOptions,
} from './editor/optimistic-edit.js';
import {
  describeEditError,
  planPlaceImported,
  planPlaceSound,
  type PlannedEdit,
} from './editor/edit-planning.js';
import {
  buildLocalMediaWorkspaceView,
  isLocalFixtureRequested,
  resolveDevDemoFixture,
  type DevLocalMediaEntry,
} from './editor/demo-fixture.js';
import {
  applyServerMediaUrls,
  markUnavailableMedia,
  projectSnapshotToWorkspaceView,
  type FreezeFrameRequest,
  type RightPanelTab,
  type WorkspaceProjectView,
  mapClips,
} from './editor/workspace-store.js';
import { planFreezeFrame } from './editor/ripple-planning.js';
import { inOpenGroup } from './editor/group-planning.js';
import { allClips, groupHolding, openGroup } from './editor/group-view.js';
import { KatorUiBridgeRegistry } from './ui/agent-bridge.js';
import { HistoryIcon, NewChatIcon } from './ui/icons.js';
import { createWindowClientId, startUiCommandLoop } from './ui/ui-command-loop.js';
import { Button, EmptyState, Popover, StatusBadge } from './ui/primitives.js';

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
      // Prefer the small dev thumbnail: a photo's own preview URL is the full-size original.
      thumbnailUrl: matched.thumbnailUrl ?? item.thumbnailUrl,
      filmstripUrl: item.filmstripUrl ?? matched.filmstripUrl,
    };
  });
  const thumbByMediaId = new Map(media.map((item) => [item.id, item.thumbnailUrl]));
  return mapClips({ ...view, media }, (clip) => ({
    ...clip,
    thumbnailUrl: thumbByMediaId.get(clip.mediaId) ?? clip.thumbnailUrl,
  }));
}

/** The model a provider starts with before the person chooses one. Only the mock has a fixed model. */
function defaultModelForProvider(provider: ProviderKind): string {
  return provider === 'mock' ? 'mock-v1' : '';
}

/** A prompt from Home, on its way to the chat of the project created for it. */
interface PendingStart {
  readonly projectId: string;
  readonly prompt: string;
  /** It is in the chat's composer, where it stays if it is not sent. */
  readonly drafted: boolean;
  /** `held` leaves it for the person to send, because some of its media did not come in. */
  readonly state: 'importing' | 'ready' | 'held';
  readonly mediaIds: readonly string[];
}

/** An export the agent asked for with an edit, started when that edit is accepted. */
interface QueuedExport {
  readonly proposalId: string;
  readonly projectId: string;
  readonly chatId: string | null;
}

/** About a second of status checks. */
const POLL_FAILURES_SHOWN = 5;

class StaleProjectOperationError extends Error {
  constructor() {
    super('The open project changed.');
  }
}

function ignoreStaleProjectOperation(err: unknown): void {
  if (err instanceof StaleProjectOperationError) return;
  throw err;
}

export function App() {
  const { t, locale } = useI18n();
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = locale === 'km' ? 'Kator — កាត់ត' : 'Kator — Phase 0 Workspace';
    }
  }, [locale]);
  const initialPreferences = useMemo(readAgentPreferences, []);
  const [providerChoice, setProviderChoice] = useState<ProviderKind | null>(
    initialPreferences.provider,
  );
  // The model last chosen for each provider, kept as a local preference so a reload or hot
  // update does not reset it. Switching provider restores its own, so a Claude model is never
  // sent to Codex between messages.
  const [modelsByProvider, setModelsByProvider] = useState<Partial<Record<ProviderKind, string>>>(
    initialPreferences.models,
  );
  const [reasoningByProvider, setReasoningByProvider] = useState<
    Partial<Record<ProviderKind, string>>
  >(initialPreferences.reasoning);
  useEffect(() => {
    saveAgentPreferences({
      provider: providerChoice,
      models: modelsByProvider,
      reasoning: reasoningByProvider,
    });
  }, [providerChoice, modelsByProvider, reasoningByProvider]);
  const [prompt, setPrompt] = useState('');
  const [serverUrl, setServerUrl] = useState('http://127.0.0.1:4173');
  const [token, setToken] = useState('');
  const [projectId, setProjectId] = useState('');
  const [projectSnap, setProjectSnap] = useState<ProjectSnapshotResponse | null>(null);
  const [library, setLibrary] = useState<LibraryResponse | null>(null);
  // Home needs the providers before there is a project.
  const providerSource = projectSnap ?? library;
  const [disabledProviders, setDisabledProviders] = useState(readDisabledProviders);
  const installedProviders = PROVIDER_OPTIONS.filter((option) =>
    providerSource?.availableProviders?.includes(option.value),
  );
  const providerOptions = installedProviders.filter(
    (option) => !disabledProviders.includes(option.value),
  );
  const provider =
    providerOptions.find((option) => option.value === providerChoice)?.value ??
    providerOptions[0]?.value ??
    null;
  const providerCatalog: readonly ProviderCatalogEntry[] = providerSource?.providerCatalog ?? [];
  const providerModelOptions = useMemo(
    () =>
      provider ? (providerCatalog.find((entry) => entry.provider === provider)?.models ?? []) : [],
    [provider, providerCatalog],
  );
  const catalogDefaultModel =
    providerModelOptions.find((option) => option.isDefault === true) ?? providerModelOptions[0];
  const model = provider
    ? (modelsByProvider[provider] ?? catalogDefaultModel?.id ?? defaultModelForProvider(provider))
    : '';
  const selectedModelOption = providerModelOptions.find((option) => option.id === model);
  const reasoningOptions = selectedModelOption?.reasoningEfforts ?? [];
  const storedReasoning = provider ? reasoningByProvider[provider] : undefined;
  const reasoningEffort =
    storedReasoning && reasoningOptions.some((option) => option.id === storedReasoning)
      ? storedReasoning
      : selectedModelOption?.defaultReasoningEffort &&
          reasoningOptions.some(
            (option) => option.id === selectedModelOption.defaultReasoningEffort,
          )
        ? selectedModelOption.defaultReasoningEffort
        : (reasoningOptions[0]?.id ?? '');
  // Shared by the chat composer and Settings, so both change the agent the same way.
  // Choosing a provider and model is the opt-in; there is no separate approval click.
  const handleProviderChange = useCallback((nextProvider: ProviderKind) => {
    setProviderChoice(nextProvider);
  }, []);
  const handleProviderEnabledChange = (kind: ProviderKind, enabled: boolean) => {
    const next = disabledProviders.filter((entry) => entry !== kind);
    if (!enabled) next.push(kind);
    saveDisabledProviders(next);
    setDisabledProviders(next);
  };
  const handleModelChange = useCallback(
    (nextModel: string) => {
      if (!provider) return;
      setModelsByProvider((prev) => ({ ...prev, [provider]: nextModel }));
    },
    [provider],
  );
  const handleReasoningChange = useCallback(
    (nextReasoning: string) => {
      if (!provider) return;
      setReasoningByProvider((prev) => ({ ...prev, [provider]: nextReasoning }));
    },
    [provider],
  );
  const [sessionSnap, setSessionSnap] = useState<SessionSnapshotResponse | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatTurnMessage[]>([]);
  const [turnStartedAtMs, setTurnStartedAtMs] = useState<number | null>(null);
  const [history, setHistory] = useState<EditHistory>(EMPTY_HISTORY);
  // The history as of the latest queued edit; handlers read it between renders.
  const historyRef = useRef<EditHistory>(EMPTY_HISTORY);
  const acceptedHistoryState = useRef<{ revision: string; stateId: string } | null>(null);
  const commandHistory = useRef(
    new WeakMap<
      HistoryStep,
      {
        before: ProjectState;
        beforeStateId: string;
        afterStateId: string;
      }
    >(),
  );
  const [editError, setEditError] = useState<string | null>(null);
  // One project mutation (edit, undo, redo, restore) at a time. A ref rather than state: held
  // keys repeat faster than React re-renders, and flipping a busy flag re-rendered the whole
  // editor before the request was even sent.
  const mutationInFlightRef = useRef(false);
  const restoreInFlightRef = useRef(false);
  /** Undo and redo presses waiting for a save or restore to finish, oldest first. */
  const historyPressesRef = useRef<('undo' | 'redo')[]>([]);
  // Edits shown on screen but not yet confirmed by the server, oldest first.
  const editQueueRef = useRef<QueuedEdit[]>([]);
  // Incremented on project switch/unmount so an abandoned drain never strands, clobbers, or refreshes a new queue.
  const activeQueueEpochRef = useRef(0);
  const processingQueueEpochRef = useRef<number | null>(null);
  const audioMutationOwnerRef = useRef<object | null>(null);
  const katorMediaOwnerRef = useRef<object | null>(null);
  // How many edits are waiting, for the "Saving…" indicator.
  const [pendingEdits, setPendingEdits] = useState(0);
  const [requestedSettings, setRequestedSettings] = useState<
    { readonly section: SettingsSectionId; readonly seq: number } | undefined
  >(undefined);
  const openAgentProviders = useCallback(() => {
    setRequestedSettings((prev) => ({ section: 'agents', seq: (prev?.seq ?? 0) + 1 }));
  }, []);
  // The server's latest accepted state while edits are queued.
  const confirmedRef = useRef<ProjectState | null>(null);
  // The state on screen, including queued edits; the base for the next edit.
  const displayRef = useRef<ProjectState | null>(null);
  // Counts locally applied server results, so a slower background refresh cannot replace them.
  const snapVersionRef = useRef(0);
  const [devMediaEntries, setDevMediaEntries] = useState<readonly DevLocalMediaEntry[]>([]);
  const [localFixture, setLocalFixture] = useState<WorkspaceProjectView | null>(null);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<MediaImportProgress | null>(null);
  const [uploadProgress, setUploadProgress] = useState<MediaUploadProgress | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [exportJobId, setExportJobId] = useState<string | null>(null);
  const [exportState, setExportState] = useState<ExportState>({ status: 'idle', progress: 0 });
  /** The chat whose agent started the export, which then shows it. */
  const [exportChatId, setExportChatId] = useState<string | null>(null);
  const [serverMediaUrls, setServerMediaUrls] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  // Assets whose original the server could not find; their clips are shown as missing.
  const [unavailableMediaIds, setUnavailableMediaIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [mediaGrantError, setMediaGrantError] = useState<string | null>(null);
  // Bumped to re-request grants, e.g. after a server restart invalidated the previous ones.
  const [mediaGrantNonce, setMediaGrantNonce] = useState(0);
  const lastGrantRetryRef = useRef(0);
  const lastProcessedSeqRef = useRef(0);
  const turnStartedAtRef = useRef<number | null>(null);
  /** Written while the agent worked; sent when the turn ends (or immediately on steer). */
  const [queuedMessage, setQueuedMessage] = useState<{
    readonly text: string;
    readonly context: string | null;
    readonly media: readonly ChatMediaRef[];
    readonly steering?: boolean;
  } | null>(null);
  const [attachedIds, setAttachedIds] = useState<readonly string[]>([]);
  /** Status checks that failed in a row, and the error they put on screen. */
  const pollFailure = useRef<{ count: number; shown: string | null }>({ count: 0, shown: null });
  const chatHistoryOwnerRef = useRef<string | null>(null);
  const [chats, setChats] = useState<readonly SavedChat[]>([]);
  /** The chat that messages are sent from. Null until the project's chats are read. */
  const [openChat, setOpenChat] = useState<{
    readonly projectId: string;
    readonly id: string;
  } | null>(null);
  /** Another chat, shown to read while the agent works in the open one. */
  const [readingChat, setReadingChat] = useState<{
    readonly id: string;
    readonly messages: readonly ChatTurnMessage[];
  } | null>(null);
  const savedMessagesRef = useRef<readonly ChatTurnMessage[] | null>(null);
  const [chatSaveFailed, setChatSaveFailed] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }

    let cancelled = false;
    if (import.meta.env.DEV) {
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
    }

    // The Tauri shell injects the supervised sidecar connection before page scripts run. The
    // browser runtime falls back to the same-origin route served by Kator (or Vite in development).
    const loadConnection = async () => {
      const injected = readInjectedConnection(window);
      if (injected) return injected;
      const response = await fetch('/__kator-dev-server/connection.json');
      if (!response.ok) return null;
      return (await response.json()) as {
        serverUrl?: string;
        projectId?: string | null;
        token?: string;
      };
    };
    let connecting = false;
    void loadConnection()
      .then(async (conn) => {
        if (cancelled || !conn?.serverUrl || !conn.token) return;
        // The capability token only ever goes to a loopback server, whoever supplied the URL.
        const urlCheck = validateLoopbackServerUrl(conn.serverUrl);
        if (!urlCheck.ok) return;
        const autoServerUrl = urlCheck.url;
        connecting = true;
        setServerUrl(autoServerUrl);
        setToken(conn.token);
        const autoClient = new KatorAgentRpcClient({
          baseUrl: autoServerUrl,
          capabilityToken: conn.token,
        });
        const show = async (id: string) => {
          const snap = await autoClient.getProjectSnapshot(id);
          if (cancelled) return;
          setProjectId(id);
          setProjectSnap(snap);
          // The project list can be open beside the editor, and agents may work in other projects.
          void autoClient
            .getLibrary()
            .then((opened) => {
              if (!cancelled) setLibrary((shown) => shown ?? opened);
            })
            .catch(() => undefined);
        };
        if (conn.projectId) {
          setProjectId(conn.projectId);
          try {
            await show(conn.projectId);
            return;
          } catch {
            // The server may have another project open by now; ask it.
          }
        }
        const opened = await autoClient.getLibrary();
        if (opened.projectId) await show(opened.projectId);
        else if (!cancelled) {
          setProjectId('');
          setLibrary(opened);
        }
      })
      .catch(() => {
        // Without a server to talk to, the browser build simply starts disconnected.
        if (!cancelled && connecting)
          setEditError(
            'Could not load your project from the local server. Restart Kator to retry.',
          );
      });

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
  const waitingForCatalog =
    Boolean(client) && installedProviders.length > 0 && providerCatalog.length === 0;
  useEffect(() => {
    if (!waitingForCatalog || !client) return;
    let cancelled = false;
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (cancelled || attempts > 8) {
        window.clearInterval(timer);
        return;
      }
      if (projectSnap) {
        void client
          .getProjectSnapshot(projectSnap.metadata.projectId)
          .then((snap) => {
            const nextCatalog = snap.providerCatalog;
            if (!cancelled && nextCatalog && nextCatalog.length > 0) {
              setProjectSnap((current) =>
                current && current.metadata.projectId === snap.metadata.projectId
                  ? { ...current, providerCatalog: nextCatalog }
                  : current,
              );
            }
          })
          .catch(() => {});
      } else {
        void client
          .getLibrary()
          .then((next) => {
            if (!cancelled && (next.providerCatalog?.length ?? 0) > 0) {
              setLibrary(next);
            }
          })
          .catch(() => {});
      }
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [waitingForCatalog, client, projectSnap?.metadata.projectId]);
  const dubbingClient = useMemo(
    () => (token && serverUrl ? new DubbingClient({ baseUrl: serverUrl, token }) : undefined),
    [token, serverUrl],
  );
  const chatProjectId = projectSnap?.metadata.projectId ?? null;
  const [editMode, setEditMode] = useState<EditMode>(() => readEditMode());
  type EditConsent = { mode: 'auto' | 'full' };
  const consent = useRef<EditConsent | null>(editMode === 'propose' ? null : { mode: editMode });
  /** The turn sent from this window. The edit mode in effect when it needs a decision applies. */
  const ownTurn = useRef<SentTurn | null>(null);
  /** Turns still running in projects that were left, by project. */
  const leftTurns = useRef(new Map<string, SentTurn>());
  function authorizedTurn(): AuthorizedTurn | null {
    return ownTurn.current && consent.current && { ...ownTurn.current, ...consent.current };
  }
  /** In memory only, so a reload or another chat never starts an export by itself. */
  const queuedExportRef = useRef<QueuedExport | null>(null);
  const [queuedExport, setQueuedExportState] = useState<QueuedExport | null>(null);
  function setQueuedExport(next: QueuedExport | null) {
    queuedExportRef.current = next;
    setQueuedExportState(next);
  }
  const [pendingStart, setPendingStart] = useState<PendingStart | null>(null);
  const [automatic, setAutomatic] = useState<{
    proposal: ProposalRecord;
    consent: EditConsent;
  } | null>(null);
  function applyEditMode(mode: EditMode) {
    consent.current = mode === 'propose' ? null : { mode };
    setAutomatic(null);
    setEditMode(mode);
  }
  function changeEditMode(mode: EditMode) {
    if (!saveEditMode(mode)) {
      if (mode === 'propose') applyEditMode(mode);
      setRpcError(t('agent.modeSaveFailed'));
      return;
    }
    applyEditMode(mode);
  }
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === EDIT_MODE_KEY || event.key === null) applyEditMode(readEditMode());
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  useEffect(() => {
    // Invalidate the previous project's turn token, keeping the global preference.
    ownTurn.current = null;
    applyEditMode(readEditMode());
  }, [chatProjectId]);
  const [localModelRevision, setLocalModelRevision] = useState(0);

  /** Puts a saved chat, or an empty one, in the panel. Only while the agent is idle. */
  function showChat(ownerId: string, id: string) {
    const saved = readChats(ownerId).chats;
    const chat = saved.find((entry) => entry.id === id);
    const messages = chat ? readChatHistory(ownerId, id) : [];
    savedMessagesRef.current = messages;
    lastProcessedSeqRef.current = 0;
    ownTurn.current = null;
    setQueuedExport(null);
    setChats(saved);
    setOpenChat({ projectId: ownerId, id });
    setReadingChat(null);
    setChatMessages(messages);
    setSessionSnap(null);
    setPrompt(chat?.draft ?? '');
    setAttachedIds(chat?.draftMedia ?? []);
    setRpcError(null);
  }

  // Chats are kept on this computer, by project; the server still owns sessions and events.
  useEffect(() => {
    chatHistoryOwnerRef.current = chatProjectId;
    if (!chatProjectId) {
      resetChatState();
      return;
    }
    if (openChat?.projectId !== chatProjectId) {
      showChat(chatProjectId, readChats(chatProjectId).activeId ?? FIRST_CHAT);
    }
  }, [chatProjectId, openChat]);

  const sessionStatus = sessionSnap?.session.status;
  useEffect(() => {
    if (!openChat || openChat.projectId !== chatProjectId) return;
    const { projectId: ownerId, id } = openChat;
    const messagesChanged = savedMessagesRef.current !== chatMessages;
    savedMessagesRef.current = chatMessages;
    let saved = !messagesChanged || saveChatHistory(ownerId, chatMessages, id);
    // Between sending and the new session's first answer, the snapshot is of the last turn.
    const starting = turnStartedAtMs !== null && sessionStatus !== 'running';
    saved =
      saveChat(ownerId, id, {
        messages: chatMessages,
        // A waiting message is only in memory; after a restart it is a draft again.
        draft: [queuedMessage?.text ?? '', prompt].filter((part) => part.trim()).join('\n\n'),
        draftMedia: [
          ...new Set([...(queuedMessage?.media.map((item) => item.id) ?? []), ...attachedIds]),
        ],
        ...(sessionSnap && !starting
          ? { session: { id: sessionSnap.session.sessionId, seq: lastProcessedSeqRef.current } }
          : {}),
      }) && saved;
    if (messagesChanged) {
      setChatSaveFailed(!saved);
      setChats(readChats(ownerId).chats);
    }
  }, [
    chatProjectId,
    openChat,
    chatMessages,
    sessionSnap?.session.sessionId,
    sessionStatus,
    turnStartedAtMs,
    queuedMessage,
    prompt,
    attachedIds,
  ]);

  // Reattach the chat's session, so it can continue and a reply that came meanwhile is shown.
  useEffect(() => {
    if (!client || !openChat || !projectSnap || openChat.projectId !== chatProjectId) return;
    const saved = readChats(openChat.projectId).chats.find(({ id }) => id === openChat.id);
    // Chats from before sessions were saved with them used the project's latest one.
    const latest =
      saved && !saved.session && saved.id === FIRST_CHAT
        ? [...projectSnap.sessions].sort(
            (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
          )[0]?.sessionId
        : undefined;
    const sessionId = saved?.session?.id ?? latest;
    if (!sessionId) return;
    let cancelled = false;
    void client
      .getSessionSnapshot(openChat.projectId, sessionId, 0)
      .then((detail) => {
        // A message sent in the meantime has a session of its own.
        if (cancelled || turnStartedAtRef.current !== null) return;
        const answered = savedMessagesRef.current?.at(-1)?.role !== 'user';
        lastProcessedSeqRef.current =
          saved?.session && !answered ? saved.session.seq : detail.session.lastSeq;
        const left = leftTurns.current.get(openChat.projectId);
        if (left?.sessionId === sessionId) {
          leftTurns.current.delete(openChat.projectId);
          if (!answered) ownTurn.current = left;
        }
        setSessionSnap(detail);
        if (answered) return;
        appendSettledTurnMessage(detail);
        // The turn may have ended after the project was read.
        if (left && detail.session.status !== 'running')
          void refreshProjectRef.current({ background: true });
      })
      // Without its session the next message starts a new one and shares the earlier messages.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client, chatProjectId, openChat]);

  const refreshProjectRef = useRef<typeof handleRefreshProject>(() => Promise.resolve(undefined));
  refreshProjectRef.current = handleRefreshProject;
  const refreshLibraryRef = useRef(refreshLibrary);
  refreshLibraryRef.current = refreshLibrary;
  const hasProjectRef = useRef(false);
  hasProjectRef.current = projectSnap !== null;
  const providerAccountsApi = useMemo<ProviderAccountsApi | undefined>(
    () =>
      client
        ? {
            preview: () => client.previewProviderAccounts(),
            list: (refresh) => client.listProviderAccounts(refresh),
            checkAgain: () => client.checkProviderAccounts(),
            signIn: (kind) => client.changeProviderAccount(kind, 'sign-in'),
            submitCode: (kind, code) => client.changeProviderAccount(kind, 'code', { code }),
            openPage: (kind) => client.changeProviderAccount(kind, 'open'),
            cancel: (kind) => client.changeProviderAccount(kind, 'cancel'),
            install: (kind) => client.changeProviderAccount(kind, 'install'),
            cancelInstall: (kind) => client.changeProviderAccount(kind, 'cancel-install'),
            signOut: (kind) => client.changeProviderAccount(kind, 'sign-out'),
            onChanged: () => {
              if (hasProjectRef.current) void refreshProjectRef.current({ background: true });
              else void refreshLibraryRef.current();
            },
          }
        : undefined,
    [client],
  );
  // Settings then opens with its final layout. This runs no provider CLI.
  useEffect(() => {
    if (providerAccountsApi) void prepareProviderAccounts(providerAccountsApi);
  }, [providerAccountsApi]);

  const uploadsApi = useMemo<UploadsApi | undefined>(
    () =>
      client
        ? { list: () => client.listUploads(), remove: (ids) => client.removeUploads(ids) }
        : undefined,
    [client],
  );

  /** Rises when preview storage changed, which starts the previews on screen again. */
  const [previewStorageRevision, setPreviewStorageRevision] = useState(0);
  const previewStorageApi = useMemo<PreviewStorageApi | undefined>(
    () =>
      client
        ? {
            read: () => client.getPreviewStorage(),
            write: async (size) => {
              const next = await client.setPreviewStorage(size);
              setPreviewStorageRevision((revision) => revision + 1);
              return next;
            },
          }
        : undefined,
    [client],
  );

  const hardwareApi = useMemo<HardwareApi | undefined>(
    () => (client ? { read: () => client.getHardware() } : undefined),
    [client],
  );

  const diagnosticsApi = useMemo<DiagnosticsApi | undefined>(
    () =>
      client
        ? {
            read: () => client.getDiagnostics(),
            setEnabled: (enabled) => client.setDiagnosticsEnabled(enabled),
            clear: () => client.clearDiagnostics(),
            readTelemetry: () => client.getTelemetry(),
            markTelemetryDisclosureSeen: () => client.markTelemetryDisclosureSeen(),
            setTelemetryLevel: (level) => client.setTelemetryLevel(level),
          }
        : undefined,
    [client],
  );

  // Sync the resolved UI locale (`en` | `km`) to the local server for telemetry `env.locale`.
  // Fire-and-forget so older servers never break and UI rendering is never blocked.
  useEffect(() => {
    if (!client) return;
    void client.setTelemetryLocale(locale).catch(() => undefined);
  }, [client, locale]);

  useEffect(() => {
    if (!client) {
      setCrashReporter(null);
      return;
    }
    setCrashReporter((code) => {
      void client.reportCrash(code).catch(() => undefined);
    });
    return () => {
      setCrashReporter(null);
    };
  }, [client]);

  const localAiApi = useMemo<LocalAiApi | undefined>(
    () =>
      client
        ? {
            list: () => client.listLocalModels(),
            kramaReady: async () => (await client.getAsrReadiness()).kramaAvailable,
            downloadModel: (modelId) => client.downloadModel(modelId),
            cancelDownload: (modelId) => client.cancelModelDownload(modelId),
            importPackage: async (modelId, sourceDir) => {
              try {
                return await client.importLocalModel(modelId, sourceDir);
              } finally {
                setLocalModelRevision((revision) => revision + 1);
              }
            },
            verify: async (modelId) => {
              try {
                return await client.verifyLocalModel(modelId);
              } finally {
                setLocalModelRevision((revision) => revision + 1);
              }
            },
            remove: async (modelId) => {
              try {
                return await client.removeLocalModel(modelId);
              } finally {
                setLocalModelRevision((revision) => revision + 1);
              }
            },
            listFolder: (dir) => client.listFolder(dir),
            onChanged: () => setLocalModelRevision((revision) => revision + 1),
          }
        : undefined,
    [client],
  );

  const localTasksApi = useMemo<LocalTasksApi | undefined>(
    () =>
      client
        ? {
            list: () => client.listLocalTasks(),
            cancel: (taskId) => client.cancelLocalTask(taskId),
          }
        : undefined,
    [client],
  );

  // Transcript calls of the open project; a new object only when the project or connection changes.
  const transcriptProjectId = projectSnap?.metadata.projectId ?? null;
  const transcriptApi = useMemo<TranscriptApi | undefined>(
    () =>
      client && transcriptProjectId
        ? {
            listFolder: (dir, files) => client.listFolder(dir, files),
            sources: (assetId) => client.listSubtitleSources(transcriptProjectId, assetId),
            list: () => client.listTranscripts(transcriptProjectId),
            get: (id) => client.getTranscript(transcriptProjectId, id),
            acquire: (assetId, source) =>
              client.acquireTranscript(transcriptProjectId, assetId, source),
            removeTranscript: (transcriptId) =>
              client.deleteTranscript(transcriptProjectId, transcriptId),
            getReview: (id) => client.getTranscriptReview(transcriptProjectId, id),
            saveReview: (id, version, edits) =>
              client.saveTranscriptReview(transcriptProjectId, id, version, edits),
            ocrReadiness: () => client.getOcrReadiness(),
            asrReadiness: () => client.getAsrReadiness(),
            tts: {
              listFolder: (folderPath) => client.listFolder(folderPath),
              readiness: () => client.getTtsReadiness(),
              generate: (input, options) => client.generateKhmerSpeech(input, options),
              fetchOutput: (generationId) => client.fetchTtsOutput(generationId),
            },
            ocrSample: (assetId, input) =>
              client.recognizeOcrSample(transcriptProjectId, assetId, input),
            tasks: () => client.listLocalTasks(),
            cancelTask: (taskId) => client.cancelLocalTask(taskId),
          }
        : undefined,
    [client, transcriptProjectId],
  );

  // Agent UI commands (seek, select, open a tab) reach this window only. The id is new on every
  // page load and never stored, so two windows never share it.
  const [uiClientId] = useState(createWindowClientId);
  const [uiBridgeRegistry] = useState(() => new KatorUiBridgeRegistry());
  const uiProjectId = projectSnap?.metadata.projectId ?? null;
  // A page restored from the back/forward cache was disconnected on pagehide; reconnect it.
  const [uiLoopGeneration, setUiLoopGeneration] = useState(0);
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setUiLoopGeneration((n) => n + 1);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);
  const startAgentExport = useRef<
    (source: StartExportRequest['source']) => Promise<UiCommandResult>
  >(() => Promise.resolve({ ok: false, error: { code: 'UNAVAILABLE', message: 'Not ready' } }));
  const applyOutsideEdit = useRef<(proposalId: string) => Promise<void>>(() => Promise.resolve());
  useEffect(() => {
    if (!client || !uiProjectId) return undefined;
    const stop = startUiCommandLoop({
      transport: client,
      registry: uiBridgeRegistry,
      projectId: uiProjectId,
      clientId: uiClientId,
      onProposalStaged: (proposalId) => applyOutsideEdit.current(proposalId),
      onStartExport: (source) => startAgentExport.current(source),
    });
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [client, uiProjectId, uiClientId, uiBridgeRegistry, uiLoopGeneration]);

  // Signed preview URLs for the open project's originals. Re-requested when the project or its
  // asset list changes, and again before the grants expire.
  const mediaProjectId = projectSnap?.metadata.projectId ?? null;
  const mediaAssetKey = projectSnap?.metadata.assets.map((asset) => asset.assetId).join('\n') ?? '';
  useEffect(() => {
    if (!client || !mediaProjectId) {
      setServerMediaUrls(new Map());
      setUnavailableMediaIds(new Set());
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
          setUnavailableMediaIds(
            new Set(grants.filter((grant) => !grant.available).map((grant) => grant.assetId)),
          );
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
          setUnavailableMediaIds(new Set());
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
      // A frame that cannot be made (unreadable original) is answered with an error, not an
      // expired grant; the card keeps its fallback, and retrying would only repeat the work.
      if (/\/media\/[^/?#]+\/(?:thumbnail|filmstrip)(?:[?#]|$)/.test(src)) return;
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

    if (ownTurn.current?.sessionId === detail.session.sessionId) {
      const authorized = authorizedTurn();
      const exportAfter = queuedExportProposalId(ownTurn.current, detail);
      // A turn with a new edit replaces the one an earlier export waited for.
      if (exportAfter) {
        setQueuedExport({
          proposalId: exportAfter,
          projectId: detail.session.projectId,
          chatId: openChat?.id ?? null,
        });
      } else if (
        detail.events.some(
          (e) => e.seq > lastProcessedSeqRef.current && e.type === 'proposal.staged',
        )
      ) {
        setQueuedExport(null);
      }
      ownTurn.current = null;
      const proposal = authorized && automaticProposal(authorized, detail);
      if (proposal && consent.current) setAutomatic({ proposal, consent: consent.current });
    }
    const turnEvents = detail.events.filter((e) => e.seq > lastProcessedSeqRef.current);
    lastProcessedSeqRef.current = detail.session.lastSeq;
    const elapsedMs =
      turnStartedAtRef.current !== null
        ? Math.max(0, Date.now() - turnStartedAtRef.current)
        : (detail.session.usage.latencyMs ?? undefined);
    turnStartedAtRef.current = null;
    setTurnStartedAtMs(null);

    let completionText = '';
    let proposalId: string | undefined;

    for (const evt of turnEvents) {
      if (evt.type === 'proposal.staged' && typeof evt.payload['proposalId'] === 'string') {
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
    const liveActivity = buildTurnActivity(turnEvents);
    const reply = turnReply({
      status: detail.session.status,
      errorMessage: detail.session.errorMessage,
      completionText,
      notes: activityNotes(liveActivity),
    });
    const activity = settleTurnActivity(liveActivity, reply.text);

    setChatMessages((prev) => [
      ...prev,
      {
        id: `msg-assistant-${detail.session.sessionId}-${String(detail.session.lastSeq)}`,
        role: 'assistant',
        text: reply.text,
        ...(reply.failed ? { failed: true } : {}),
        ...(reply.notice ? { notice: reply.notice } : {}),
        ...(activity.length > 0 ? { activity } : {}),
        ...(elapsedMs !== undefined ? { durationMs: elapsedMs } : {}),
        ...(proposalId ? { proposalId } : {}),
        timestamp: detail.session.updatedAt,
      },
    ]);
  }

  useEffect(() => {
    if (!client || !uiProjectId || !sessionSnap || sessionSnap.session.status !== 'running') {
      return undefined;
    }
    const controller = new AbortController();
    let poll: AbortController | undefined;
    const activeProjectId = uiProjectId;
    const activeSessionId = sessionSnap.session.sessionId;
    const interval = window.setInterval(() => {
      if (poll) return;
      const request = new AbortController();
      poll = request;
      const timeout = window.setTimeout(() => request.abort(), 5000);
      void client
        .getSessionSnapshot(activeProjectId, activeSessionId, 0, uiClientId, request.signal)
        .then(async (detail) => {
          if (controller.signal.aborted) return;
          const { shown } = pollFailure.current;
          pollFailure.current = { count: 0, shown: null };
          if (shown !== null) setRpcError((error) => (error === shown ? null : error));
          setSessionSnap((current) =>
            current?.session.sessionId === activeSessionId &&
            current.session.lastSeq <= detail.session.lastSeq
              ? detail
              : current,
          );
          if (detail.session.status !== 'running') {
            appendSettledTurnMessage(detail);
            // Not tied to this effect: setting the settled session above re-runs the effect and
            // marks it cancelled, which used to drop this refresh and hide the new proposal.
            await handleRefreshProject();
          }
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          // One missed check says nothing; the next one usually gets through.
          const count = pollFailure.current.count + 1;
          const shown =
            count < POLL_FAILURES_SHOWN ? null : err instanceof Error ? err.message : String(err);
          pollFailure.current = { count, shown };
          if (shown !== null) setRpcError(shown);
        })
        .finally(() => {
          window.clearTimeout(timeout);
          poll = undefined;
        });
    }, 180);

    return () => {
      controller.abort();
      poll?.abort();
      window.clearInterval(interval);
    };
  }, [
    client,
    uiProjectId,
    sessionSnap?.session.sessionId,
    sessionSnap?.session.status,
    uiClientId,
  ]);

  /** `background` leaves the shown error alone, for a refresh the person did not ask for. */
  // A `kator` command in a terminal can add media while this window is in the background.
  const refreshOnReturn = useRef<() => boolean>(() => false);
  refreshOnReturn.current = () => {
    if (!projectSnap || mutationInFlightRef.current) return false;
    void handleRefreshProject({ background: true });
    return true;
  };
  useEffect(() => {
    const refresh = () => void refreshOnReturn.current();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  const outsideAgentsApi = useMemo<OutsideAgentsApi | undefined>(
    () =>
      client
        ? {
            list: () => client.listOutsideAgents(),
            disconnect: (agentId) => client.disconnectOutsideAgent(agentId),
          }
        : undefined,
    [client],
  );
  const outsideAgents = useOutsideAgents(outsideAgentsApi, uiProjectId, () =>
    refreshOnReturn.current(),
  );

  const templatePropsRef = useRef<ProjectSnapshotResponse['templateProps']>(undefined);
  templatePropsRef.current = projectSnap?.templateProps;

  /** Returns the snapshot it put on screen, or nothing when it was refused or out of date. */
  async function handleRefreshProject(options?: {
    readonly background: boolean;
  }): Promise<ProjectSnapshotResponse | undefined> {
    if (!client || !projectId.trim()) return undefined;
    if (!options?.background) setRpcError(null);
    const startedAt = snapVersionRef.current;
    const owner = chatHistoryOwnerRef.current;
    try {
      const snap = await client.getProjectSnapshot(projectId.trim());
      // An edit shown or accepted while this request was in flight is newer than this response;
      // queued edits refresh again once the server has confirmed them.
      if (
        snapVersionRef.current !== startedAt ||
        editQueueRef.current.length > 0 ||
        restoreInFlightRef.current ||
        owner !== chatHistoryOwnerRef.current
      )
        return undefined;
      // Keep the current project objects when the refresh brings the same project, so the
      // timeline and preview are not rebuilt for an identical state.
      setProjectSnap((prev) =>
        prev?.document &&
        JSON.stringify(prev.metadata) === JSON.stringify(snap.metadata) &&
        JSON.stringify(prev.document) === JSON.stringify(snap.document)
          ? { ...snap, metadata: prev.metadata, document: prev.document }
          : snap,
      );
      return snap;
    } catch (err) {
      if (!options?.background) setRpcError(err instanceof Error ? err.message : String(err));
      return undefined;
    }
  }

  /**
   * Shows the project state the server returned for an accepted edit or restore straight away.
   * The full snapshot (checkpoints, proposal status) is then refreshed in the background.
   */
  function applyAcceptedState(result: unknown): boolean {
    if (!isAcceptedMutation(result)) return false;
    snapVersionRef.current += 1;
    // At once, not on the next render: a waiting undo runs before that.
    if (editQueueRef.current.length === 0) {
      displayRef.current = { metadata: result.metadata, document: result.document };
    }
    setProjectSnap((prev) =>
      prev ? { ...prev, metadata: result.metadata, document: result.document } : prev,
    );
    return true;
  }

  /** Lets the next change through, starting with undo and redo presses that had to wait. */
  function endMutation() {
    mutationInFlightRef.current = false;
    runWaitingHistorySteps();
  }

  async function handleSendMessage(
    overridePrompt?: string,
    options: {
      /** What was selected when a waiting message was written. */
      readonly context?: string | null;
      readonly media?: readonly ChatMediaRef[];
      /** Keeps the text in the composer, for a message that did not come from there. */
      readonly keepDraft?: boolean;
      readonly refiningProposalId?: string;
      /** Sends this message of the thread again, in its place. */
      readonly retryId?: string;
    } = {},
  ) {
    const text = (overridePrompt ?? prompt).trim();
    const context =
      options.context !== undefined
        ? options.context
        : [selectionContext, playheadContextRef.current?.() ?? null].filter(Boolean).join('\n') ||
          null;
    const media =
      options.media ??
      (workspaceProject?.media ?? [])
        .filter(({ id }) => attachedIds.includes(id))
        .map(({ id, name }) => ({ id, name }));
    if (text && (turnStartedAtRef.current !== null || agentRunning)) {
      setQueuedMessage((queued) => ({
        text: queued ? `${queued.text}\n\n${text}` : text,
        media: [
          ...(queued?.media ?? []),
          ...media.filter(({ id }) => !queued?.media.some((item) => item.id === id)),
        ],
        context,
      }));
      setPrompt('');
      setAttachedIds([]);
      return;
    }
    if (decisionInFlight.current || automatic) return;
    if (
      !client ||
      !projectId.trim() ||
      !provider ||
      (provider === 'mock' && !model.trim()) ||
      !text
    ) {
      return;
    }
    // The thread shows what was typed; the agent also gets what is selected in the editor.
    const revision = projectSnap?.metadata.activeRevision;
    ownTurn.current = null;
    if (exportState.status !== 'running') setExportChatId(null);
    function bindTurn(detail: SessionSnapshotResponse) {
      if (revision && chatProjectId === detail.session.projectId) {
        ownTurn.current = {
          projectId: detail.session.projectId,
          sessionId: detail.session.sessionId,
          revision,
          afterSeq: lastProcessedSeqRef.current,
        };
      }
    }
    const request = withAttachedMedia(text, media);
    const agentPrompt = context ? `${request}\n\n${context}` : request;
    setRpcError(null);
    setSelectedProposalId(null);
    setPreferredPreviewMode('after');
    setTurnBaselineProposalId(activeProposalId);
    setTurnSeekKey((n) => n + 1);
    if (!options.keepDraft) {
      setPrompt('');
      setAttachedIds([]);
    }
    const startedAt = Date.now();
    turnStartedAtRef.current = startedAt;
    setTurnStartedAtMs(startedAt);

    const retryIndex = chatMessages.findIndex(({ id }) => id === options.retryId);
    const earlier = retryIndex < 0 ? chatMessages : chatMessages.slice(0, retryIndex);
    const userMessage: ChatTurnMessage = chatMessages[retryIndex] ?? {
      id: `msg-user-${String(startedAt)}-${String(chatMessages.length)}`,
      role: 'user',
      text,
      ...(media.length > 0 ? { media } : {}),
      timestamp: new Date().toISOString(),
    };
    const userMessageId = userMessage.id;
    const chatId = openChat?.id ?? FIRST_CHAT;
    /** The project was left before the turn had an answer: the chat finds it on return. */
    function keepLeftTurn(sessionId: string, afterSeq: number): boolean {
      const target = projectId.trim();
      if (turnStartedAtRef.current === startedAt && chatHistoryOwnerRef.current === target)
        return false;
      saveChatSession(target, chatId, { id: sessionId, seq: afterSeq });
      if (revision)
        leftTurns.current.set(target, { projectId: target, sessionId, revision, afterSeq });
      // Already back: a new object attaches the session now.
      setOpenChat((shown) =>
        shown?.projectId === target && shown.id === chatId ? { ...shown } : shown,
      );
      return true;
    }
    setChatMessages([...earlier, userMessage]);

    try {
      const targetProjectId = projectId.trim();
      // A session keeps its provider and model, and an emptied chat starts over.
      const canResume = Boolean(
        sessionSnap &&
        earlier.length > 0 &&
        sessionSnap.session.provider === provider &&
        sessionSnap.session.model === model &&
        sessionSnap.continuity?.canResumeProvider,
      );

      if (canResume && sessionSnap) {
        const afterSeq = sessionSnap.session.lastSeq;
        lastProcessedSeqRef.current = afterSeq;
        await client.resumeSession(targetProjectId, sessionSnap.session.sessionId, {
          prompt: agentPrompt,
          ...(reasoningEffort ? { reasoningEffort } : {}),
          consentGranted: true,
          uiClientId,
          ...(options.refiningProposalId ? { refiningProposalId: options.refiningProposalId } : {}),
        });
        if (keepLeftTurn(sessionSnap.session.sessionId, afterSeq)) return;
        const detail = await client.getSessionSnapshot(
          targetProjectId,
          sessionSnap.session.sessionId,
          0,
        );
        if (keepLeftTurn(sessionSnap.session.sessionId, afterSeq)) return;
        bindTurn(detail);
        setSessionSnap(detail);
        if (detail.session.status !== 'running') {
          appendSettledTurnMessage(detail);
          await handleRefreshProject();
        }
      } else {
        lastProcessedSeqRef.current = 0;
        const sess = await client.startSession({
          projectId: targetProjectId,
          provider,
          model,
          ...(reasoningEffort ? { reasoningEffort } : {}),
          prompt: agentPrompt,
          handoff: selectChatHandoff(earlier),
          consentGranted: true,
          uiClientId,
          ...(options.refiningProposalId ? { refiningProposalId: options.refiningProposalId } : {}),
        });
        if (keepLeftTurn(sess.sessionId, 0)) return;
        const detail = await client.getSessionSnapshot(targetProjectId, sess.sessionId, 0);
        if (keepLeftTurn(sess.sessionId, 0)) return;
        const receipt = chatHandoffReceipt(detail.events);
        if (receipt) {
          const sharedHistory = { ...receipt, provider: detail.session.provider };
          setChatMessages((prev) =>
            prev.map((message) =>
              message.id === userMessageId ? { ...message, sharedHistory } : message,
            ),
          );
        }
        bindTurn(detail);
        setSessionSnap(detail);
        if (detail.session.status !== 'running') {
          appendSettledTurnMessage(detail);
          await handleRefreshProject();
        }
      }
    } catch (err) {
      if (turnStartedAtRef.current !== startedAt || chatHistoryOwnerRef.current !== chatProjectId)
        return;
      turnStartedAtRef.current = null;
      setTurnStartedAtMs(null);
      setChatMessages((prev) => [
        ...prev,
        {
          id: `msg-failed-${String(startedAt)}`,
          role: 'assistant',
          text: err instanceof Error ? err.message : String(err),
          failed: true,
          timestamp: new Date().toISOString(),
        },
      ]);
    }
  }

  /** Empties the panel. The chat itself stays saved. */
  function resetChatState() {
    setOpenChat(null);
    setReadingChat(null);
    setChats([]);
    setPrompt('');
    setQueuedMessage(null);
    setAttachedIds([]);
    if (ownTurn.current) leftTurns.current.set(ownTurn.current.projectId, ownTurn.current);
    ownTurn.current = null;
    setQueuedExport(null);
    setPendingStart(null);
    setAutomatic(null);
    setSessionSnap(null);
    setChatMessages([]);
    setRpcError(null);
    turnStartedAtRef.current = null;
    setTurnStartedAtMs(null);
    lastProcessedSeqRef.current = 0;
  }

  async function refreshLibrary() {
    if (!client) return;
    try {
      setLibrary(await client.getLibrary());
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : String(err));
    }
  }

  // Follow the agents of projects that were left. As in the open project, Full access answers the
  // questions of a turn sent from this window; any other question waits for the person.
  const backgroundAgents = library?.backgroundAgents ?? [];
  const checkBackgroundAgents = useRef<() => Promise<void>>(() => Promise.resolve());
  checkBackgroundAgents.current = async () => {
    if (!client) return;
    for (const agent of backgroundAgents) {
      const turn = leftTurns.current.get(agent.projectId);
      if (agent.state !== 'waiting' || !turn || consent.current?.mode !== 'full') continue;
      const detail = await client.getSessionSnapshot(agent.projectId, turn.sessionId, 0);
      const id = openPermissionId(detail);
      // Read again: the mode can have changed during the request.
      const mode = consent.current?.mode;
      if (id && mode && mayStage({ ...turn, mode }, detail, id))
        await client.resolvePermission(agent.projectId, id, true);
    }
    const next = await client.getLibrary();
    // A project opened during the request has a newer list.
    setLibrary((shown) => (shown?.projectId === next.projectId ? next : shown));
  };
  const followAgents = backgroundAgents.length > 0;
  useEffect(() => {
    if (!followAgents) return undefined;
    let stopped = false;
    let timer = 0;
    const again = () => {
      timer = window.setTimeout(() => {
        void checkBackgroundAgents
          .current()
          .catch(() => undefined)
          .finally(() => {
            if (!stopped) again();
          });
      }, 1500);
    };
    again();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [followAgents]);

  /** Shows a project the server has just opened; nothing of the previous one is kept. */
  async function showOpenedProject(openedId: string) {
    if (!client) return;
    // Shown together, so the list never says that the project just left has no agent.
    const [snap, opened] = await Promise.all([
      client.getProjectSnapshot(openedId),
      client.getLibrary().catch(() => null),
    ]);
    updateHistory(EMPTY_HISTORY);
    historyPressesRef.current = [];
    acceptedHistoryState.current = null;
    confirmedRef.current = null;
    activeQueueEpochRef.current += 1;
    if (
      processingQueueEpochRef.current !== null ||
      audioMutationOwnerRef.current !== null ||
      katorMediaOwnerRef.current !== null
    ) {
      processingQueueEpochRef.current = null;
      audioMutationOwnerRef.current = null;
      katorMediaOwnerRef.current = null;
      mutationInFlightRef.current = false;
    }
    discardEditQueue(new Error('The open project changed before this edit could be saved.'));
    snapVersionRef.current += 1;
    setEditError(null);
    setMediaGrantError(null);
    setServerMediaUrls(new Map());
    setUnavailableMediaIds(new Set());
    setSelectedProposalId(null);
    setExportJobId(null);
    setExportState({ status: 'idle', progress: 0 });
    resetChatState();
    setProjectId(openedId);
    setProjectSnap(snap);
    if (opened) setLibrary(opened);
    else void refreshLibrary();
  }

  function assertCanSwitchProject() {
    if (editQueueRef.current.length > 0)
      throw new Error('Wait for the last edit to finish saving.');
    if (exportJobId) throw new Error('Wait for the export to finish, or cancel it first.');
  }

  /**
   * Waits for edits that are still saving, then returns the state they produced. Media dropped right
   * after an edit imports on the new revision instead of being refused.
   */
  async function settledProject(expectedProjectId: string) {
    const deadline = Date.now() + 30_000;
    while (mutationInFlightRef.current || editQueueRef.current.length > 0) {
      if (Date.now() > deadline) {
        throw new Error('Wait for the last edit to finish saving, then try again.');
      }
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    }
    const shown = displayRef.current ?? projectSnap;
    if (!shown || shown.metadata.projectId !== expectedProjectId) {
      throw new Error('The open project changed. Try again.');
    }
    return shown;
  }

  async function handleRenameProject(path: string, name: string) {
    if (!client) return;
    if (!projectSnap || path !== library?.projectPath) {
      await client.renameProject(path, name);
    } else {
      const { metadata } = await settledProject(projectSnap.metadata.projectId);
      mutationInFlightRef.current = true;
      try {
        const { result } = await client.renameProject(path, name, metadata.activeRevision);
        if (result) {
          // The timeline is unchanged, so steps that undo by restoring still apply to it.
          const stateId = historyStateId(metadata.activeRevision);
          acceptedHistoryState.current = { revision: result.metadata.activeRevision, stateId };
          showProjectState(result.metadata, result.document);
        }
      } finally {
        endMutation();
      }
    }
    await refreshLibrary();
  }

  /** Links files into the project and, when asked, places them on the timeline. */
  async function handleImportMedia(
    paths: readonly string[],
    placeOnTimeline: boolean,
    matchShape: boolean,
  ): Promise<ImportOutcome> {
    if (!client || !projectSnap) throw new Error('Open a project first.');
    const saved = await settledProject(projectSnap.metadata.projectId);
    const { projectId: activeProjectId, activeRevision: baseRevision } = saved.metadata;
    mutationInFlightRef.current = true;
    setImportProgress(null);
    const poll = window.setInterval(() => {
      void client
        .getImportProgress(activeProjectId)
        .then((progress) => setImportProgress(progress))
        .catch(() => {});
    }, 400);
    let view: WorkspaceProjectView | null = null;
    let placeIds: readonly string[] = [];
    let outcome: ImportOutcome;
    try {
      const imported = await client.importMedia(activeProjectId, baseRevision, paths);
      outcome = {
        unreadable: imported.unreadable,
        refusedLogos: imported.refusedLogos,
        logosWithText: imported.logosWithText,
        alreadyThere: imported.existingIds.length,
        mediaIds: [...imported.importedIds, ...imported.existingIds],
      };
      placeIds = outcome.mediaIds ?? [];
      const state = imported.result ?? displayRef.current;
      if (imported.result) {
        // The timeline is unchanged, so steps that undo by restoring still apply to it.
        const stateId = historyStateId(baseRevision);
        acceptedHistoryState.current = {
          revision: imported.result.metadata.activeRevision,
          stateId,
        };
        showProjectState(imported.result.metadata, imported.result.document);
      }
      if (imported.relinkedIds.length > 0) setMediaGrantNonce((value) => value + 1);
      if (state) {
        view = projectSnapshotToWorkspaceView({
          metadata: state.metadata,
          document: state.document,
        });
      }
    } finally {
      window.clearInterval(poll);
      setImportProgress(null);
      endMutation();
    }
    if (placeOnTimeline && view && placeIds.length > 0) {
      const plan = planPlaceImported(view, placeIds, matchShape);
      if (plan.ok) enqueueEdit(plan.commands, 'edit');
      else setEditError(plan.reason);
    } else {
      void handleRefreshProject();
    }
    return outcome;
  }

  /** Registers one file Kator made or brought, and returns the project with it and its media ID. */
  async function addKatorMedia(
    add: (metadata: ProjectMetadata) => Promise<MediaImportResponse>,
    failure: string,
  ): Promise<{ readonly view: WorkspaceProjectView; readonly mediaId: string }> {
    if (!client || !projectSnap) throw new Error('Open a project first.');
    const epoch = activeQueueEpochRef.current;
    let metadata: ProjectMetadata;
    try {
      ({ metadata } = await settledProject(projectSnap.metadata.projectId));
    } catch (err) {
      if (activeQueueEpochRef.current !== epoch) throw new StaleProjectOperationError();
      throw err;
    }
    if (activeQueueEpochRef.current !== epoch) throw new StaleProjectOperationError();
    let view: WorkspaceProjectView | null = null;
    let mediaId: string | undefined;
    const op = {};
    katorMediaOwnerRef.current = op;
    mutationInFlightRef.current = true;
    try {
      const added = await add(metadata);
      if (activeQueueEpochRef.current !== epoch) throw new StaleProjectOperationError();
      mediaId = [...added.importedIds, ...added.relinkedIds, ...added.existingIds][0];
      if (added.result) {
        // The timeline is unchanged, so steps that undo by restoring still apply to it.
        const stateId = historyStateId(metadata.activeRevision);
        acceptedHistoryState.current = {
          revision: added.result.metadata.activeRevision,
          stateId,
        };
        showProjectState(added.result.metadata, added.result.document);
      }
      const state = added.result ?? displayRef.current;
      if (state) {
        view = projectSnapshotToWorkspaceView({
          metadata: state.metadata,
          document: state.document,
        });
      }
    } catch (err) {
      if (activeQueueEpochRef.current !== epoch) throw new StaleProjectOperationError();
      throw err;
    } finally {
      if (katorMediaOwnerRef.current === op) {
        katorMediaOwnerRef.current = null;
        if (processingQueueEpochRef.current === null) {
          if (activeQueueEpochRef.current === epoch) endMutation();
          else mutationInFlightRef.current = false;
        }
      }
    }
    if (activeQueueEpochRef.current !== epoch) throw new StaleProjectOperationError();
    if (!view || !mediaId) throw new Error(failure);
    return { view, mediaId };
  }

  /** Makes a picture of a video frame, then cuts it into the timeline as one undoable edit. */
  async function handleFreezeFrame(request: FreezeFrameRequest): Promise<void> {
    const { view, mediaId } = await addKatorMedia(
      ({ projectId, activeRevision }) =>
        client!.takeStillFrame(projectId, activeRevision, request.mediaId, request.atSeconds),
      'That frame could not be read.',
    );
    const group = openGroup(view, groupHolding(view, request.clipId));
    const plan = group
      ? inOpenGroup(group, planFreezeFrame(group, request, mediaId))
      : planFreezeFrame(view, request, mediaId);
    if (!plan.ok) throw new Error(plan.reason);
    enqueueEdit(plan.commands, 'edit');
  }

  /** Adds a sound effect to the project's media, then places it at `frame` as one undoable edit. */
  async function handleAddSound(
    ...[soundId, frame, options]: Parameters<SoundLibraryApi['add']>
  ): Promise<void> {
    const { view, mediaId } = await addKatorMedia(
      ({ projectId, activeRevision }) => client!.addSoundEffect(projectId, activeRevision, soundId),
      'That sound could not be added.',
    );
    const { waitForCommit, ...placeOptions } = options ?? {};
    const plan = planPlaceSound(view, mediaId, frame, options ? placeOptions : undefined);
    if (!plan.ok) throw new Error(plan.reason);
    if (waitForCommit) await enqueueEditAndWait(plan.commands);
    else enqueueEdit(plan.commands, 'edit');
  }

  /** Adds a music track to the project's media, then places it at `frame` as one undoable edit. */
  async function handleAddMusic(
    ...[trackId, frame, options]: Parameters<MusicLibraryApi['add']>
  ): Promise<void> {
    const { view, mediaId } = await addKatorMedia(
      ({ projectId, activeRevision }) => client!.addMusicTrack(projectId, activeRevision, trackId),
      'That track could not be added.',
    );
    const { waitForCommit, ...placeOptions } = options ?? {};
    const plan = planPlaceSound(view, mediaId, frame, options ? placeOptions : undefined);
    if (!plan.ok) throw new Error(plan.reason);
    if (waitForCommit) await enqueueEditAndWait(plan.commands);
    else enqueueEdit(plan.commands, 'edit');
  }

  /**
   * Bakes a manual motion sequence and registers the motion picture and sounds it references.
   * The timeline stays unchanged here; the caller submits the returned commands as one edit.
   */
  async function handlePrepareMotionSequence(
    request: MotionSequenceRequest,
  ): Promise<PreparedMotionSequence> {
    if (!client || !projectSnap) throw new Error('Open a project first.');
    const epoch = activeQueueEpochRef.current;
    let metadata: ProjectMetadata;
    try {
      ({ metadata } = await settledProject(projectSnap.metadata.projectId));
    } catch (err) {
      if (activeQueueEpochRef.current !== epoch) throw new StaleProjectOperationError();
      throw err;
    }
    if (activeQueueEpochRef.current !== epoch) throw new StaleProjectOperationError();
    const op = {};
    katorMediaOwnerRef.current = op;
    mutationInFlightRef.current = true;
    try {
      const prepared = await client.prepareMotionSequence(
        metadata.projectId,
        metadata.activeRevision,
        request,
      );
      if (activeQueueEpochRef.current !== epoch) throw new StaleProjectOperationError();
      if (prepared.media.result) {
        // The timeline is unchanged, so steps that undo by restoring still apply to it.
        const stateId = historyStateId(metadata.activeRevision);
        acceptedHistoryState.current = {
          revision: prepared.media.result.metadata.activeRevision,
          stateId,
        };
        showProjectState(prepared.media.result.metadata, prepared.media.result.document);
      }
      return prepared;
    } catch (err) {
      if (activeQueueEpochRef.current !== epoch) throw new StaleProjectOperationError();
      throw err;
    } finally {
      if (katorMediaOwnerRef.current === op) {
        katorMediaOwnerRef.current = null;
        if (processingQueueEpochRef.current === null) {
          if (activeQueueEpochRef.current === epoch) endMutation();
          else mutationInFlightRef.current = false;
        }
      }
    }
  }

  /**
   * Browser upload: sends each file's bytes (the page cannot see paths), one at a time, on the same
   * revision-checked import path. Unsupported types are reported without uploading them.
   */
  async function handleUploadMedia(
    files: readonly File[],
    placeOnTimeline: boolean,
    matchShape: boolean,
  ): Promise<ImportOutcome> {
    if (!client || !projectSnap) throw new Error('Open a project first.');
    const saved = await settledProject(projectSnap.metadata.projectId);
    const activeProjectId = saved.metadata.projectId;
    let baseRevision = saved.metadata.activeRevision;
    const supported = (file: File) => isImportableName(file.name);
    const unreadable = files.filter((file) => !supported(file)).map((file) => file.name);
    const queue = files.filter(supported);
    const refusedLogos: RefusedLogo[] = [];
    const logosWithText: string[] = [];
    const placeIds: string[] = [];
    let alreadyThere = 0;
    let cancelled = false;
    let state = displayRef.current;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    mutationInFlightRef.current = true;
    try {
      for (const [index, file] of queue.entries()) {
        setUploadProgress({
          name: file.name,
          index,
          total: queue.length,
          sentBytes: 0,
          totalBytes: file.size,
        });
        let imported;
        try {
          imported = await client.uploadMedia(activeProjectId, baseRevision, file, {
            signal: controller.signal,
            onProgress: (sentBytes) =>
              setUploadProgress((current) => (current ? { ...current, sentBytes } : current)),
          });
        } catch (err) {
          // Files that finished before the cancel stay imported and are shown below.
          if (err instanceof KatorRpcError && err.code === 'UPLOAD_CANCELLED') {
            cancelled = true;
            break;
          }
          throw err;
        }
        unreadable.push(...imported.unreadable);
        refusedLogos.push(...imported.refusedLogos);
        logosWithText.push(...imported.logosWithText);
        alreadyThere += imported.existingIds.length;
        placeIds.push(...imported.importedIds, ...imported.existingIds);
        if (imported.result) {
          // The timeline is unchanged, so steps that undo by restoring still apply to it.
          const stateId = historyStateId(baseRevision);
          acceptedHistoryState.current = {
            revision: imported.result.metadata.activeRevision,
            stateId,
          };
          showProjectState(imported.result.metadata, imported.result.document);
          baseRevision = imported.result.metadata.activeRevision;
          state = imported.result;
        }
        if (imported.relinkedIds.length > 0) setMediaGrantNonce((value) => value + 1);
      }
    } finally {
      uploadAbortRef.current = null;
      setUploadProgress(null);
      endMutation();
    }
    const view = state
      ? projectSnapshotToWorkspaceView({ metadata: state.metadata, document: state.document })
      : null;
    if (placeOnTimeline && view && placeIds.length > 0) {
      const plan = planPlaceImported(view, placeIds, matchShape);
      if (plan.ok) enqueueEdit(plan.commands, 'edit');
      else setEditError(plan.reason);
    } else {
      void handleRefreshProject();
    }
    return {
      unreadable,
      refusedLogos,
      logosWithText,
      alreadyThere,
      mediaIds: placeIds,
      cancelled,
    };
  }

  /**
   * Chooses the audio track a video plays (ADR-M1-02). It is one revision on the same
   * revision-checked path, refused when this window is behind. Undo restores the checkpoint before
   * it, which also restores the earlier choice, like any other project-level change.
   */
  async function handleChooseAudioTrack(assetId: string, streamIndex: number): Promise<void> {
    if (!client || !projectSnap) throw new Error('Open a project first.');
    if (mutationInFlightRef.current || editQueueRef.current.length > 0) {
      throw new Error('Wait for the last edit to finish saving, then choose the track again.');
    }
    const { projectId: activeProjectId, activeRevision } = projectSnap.metadata;
    const epoch = activeQueueEpochRef.current;
    const op = {};
    audioMutationOwnerRef.current = op;
    mutationInFlightRef.current = true;
    try {
      const outcome = await client.chooseAudioTrack(
        activeProjectId,
        activeRevision,
        assetId,
        streamIndex,
      );
      if (activeQueueEpochRef.current !== epoch) return;
      if (applyAcceptedState(outcome.result)) recordRestoreStep(activeRevision, outcome.result);
    } catch (err) {
      if (activeQueueEpochRef.current !== epoch) return;
      throw err;
    } finally {
      if (audioMutationOwnerRef.current === op) {
        audioMutationOwnerRef.current = null;
        if (processingQueueEpochRef.current === null) {
          if (activeQueueEpochRef.current === epoch) endMutation();
          else mutationInFlightRef.current = false;
        }
      }
    }
    if (activeQueueEpochRef.current !== epoch) return;
    await handleRefreshProject();
  }
  const chooseAudioTrackRef = useRef(handleChooseAudioTrack);
  chooseAudioTrackRef.current = handleChooseAudioTrack;
  const audioTrackApi = useMemo<AudioTrackApi | undefined>(
    () =>
      client && transcriptProjectId
        ? {
            list: (assetId) => client.listAudioTracks(transcriptProjectId, assetId),
            choose: (assetId, streamIndex) => chooseAudioTrackRef.current(assetId, streamIndex),
          }
        : undefined,
    [client, transcriptProjectId],
  );

  const proxyPreparationApi = useMemo<ProxyPreparationApi | undefined>(
    () =>
      client && transcriptProjectId
        ? {
            prepare: (assetId) => client.prepareProxy(transcriptProjectId, assetId),
            status: (assetId) => client.proxyStatus(transcriptProjectId, assetId),
            cancel: (assetId) => client.cancelProxy(transcriptProjectId, assetId),
          }
        : undefined,
    // A new object makes the monitor ask for its previews again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, transcriptProjectId, previewStorageRevision],
  );

  async function handleCancelSession() {
    ownTurn.current = null;
    setQueuedExport(null);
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

  function historyStateId(revision: string): string {
    const known = acceptedHistoryState.current;
    return known?.revision === revision ? known.stateId : revision;
  }

  function updateHistory(next: EditHistory) {
    historyRef.current = next;
    setHistory(next);
  }

  /** Records a checkpoint restore or proposal approval; its undo restores `prevRevision`. */
  function recordRestoreStep(
    prevRevision: string,
    result: unknown,
    proposalId?: string,
    preview?: {
      readonly metadata: ProjectMetadata;
      readonly document: ParsedFilmDocument;
      readonly templateProps?: ProjectSnapshotResponse['templateProps'];
    } | null,
  ) {
    if (!isAcceptedMutation(result)) return;
    updateHistory({
      undo: pushHistoryStep(historyRef.current.undo, {
        kind: 'restore',
        revisionId: prevRevision,
        expectedRevision: result.metadata.activeRevision,
        expectedStateId: result.metadata.activeRevision,
        restoredStateId: historyStateId(prevRevision),
        ...(proposalId ? { proposalId } : {}),
        ...(preview ? { preview } : {}),
      }),
      redo: [],
    });
  }

  /** Puts a project state on screen and marks it newer than any refresh already in flight. */
  function showProjectState(
    metadata: ProjectMetadata,
    document: ParsedFilmDocument,
    designs: NonNullable<ProjectSnapshotResponse['templateProps']> = {},
    replaceDesigns = false,
  ) {
    displayRef.current = { metadata, document };
    snapVersionRef.current += 1;
    setProjectSnap((prev) =>
      prev
        ? {
            ...prev,
            metadata,
            document,
            templateProps: replaceDesigns ? designs : { ...prev.templateProps, ...designs },
          }
        : prev,
    );
  }

  /** Restores a checkpoint chosen from the checkpoint list; undo restores the one before it. */
  async function handleRestoreRevision(targetRevisionId: string) {
    if (!client || !projectSnap || mutationInFlightRef.current) return;
    const prevRevision = projectSnap.metadata.activeRevision;
    const beforeState = displayRef.current
      ? { ...displayRef.current, templateProps: templatePropsRef.current }
      : null;
    setRpcError(null);
    mutationInFlightRef.current = true;
    try {
      const restored = await client.restoreCheckpoint(
        projectSnap.metadata.projectId,
        targetRevisionId,
        { expectedRevision: prevRevision },
      );
      const shown = applyAcceptedState(restored);
      recordRestoreStep(prevRevision, restored, undefined, beforeState);
      if (shown) void handleRefreshProject();
      else await handleRefreshProject();
    } catch (e) {
      setRpcError(e instanceof Error ? e.message : String(e));
    } finally {
      endMutation();
    }
  }

  function settleEdit(job: QueuedEdit, outcome: EditSettlement) {
    job.onSettled?.(outcome);
  }

  function discardEditQueue(error: Error, updateState = true) {
    const dropped = editQueueRef.current;
    editQueueRef.current = [];
    if (updateState) setPendingEdits(0);
    for (const job of dropped) settleEdit(job, { ok: false, error });
  }

  useEffect(
    () => () => {
      activeQueueEpochRef.current += 1;
      processingQueueEpochRef.current = null;
      discardEditQueue(new Error('The editor closed before this edit could be saved.'), false);
    },
    [],
  );

  /**
   * Shows an edit, undo or redo at once and queues it for the server. The predicted result comes
   * from the same `@kator/core` compiler the server runs. The server still decides: each queued
   * edit is sent through the revision-checked command path against the revision the previous one
   * produced, and a refusal puts the server's state back on screen and drops the edits after it.
   * Returns false when the edit was refused locally and nothing was queued.
   */
  function enqueueEdit(
    commands: readonly EditCommand[],
    label: QueuedEdit['label'],
    reversing?: QueuedEdit['reversing'],
    onSettled?: QueuedEdit['onSettled'],
  ): boolean {
    const shown = displayRef.current;
    if (!client || !shown) {
      onSettled?.({
        ok: false,
        error: new Error('The edit could not be saved because no project is open.'),
      });
      return false;
    }
    if (restoreInFlightRef.current || (label === 'edit' && historyPressesRef.current.length > 0)) {
      const message = 'Still undoing or redoing. Try again in a moment.';
      setEditError(message);
      onSettled?.({ ok: false, error: new Error(message) });
      return false;
    }
    if (editQueueRef.current.some((job) => !job.reverse)) {
      const message = 'Wait for the previous edit to finish saving before editing again.';
      setEditError(message);
      onSettled?.({ ok: false, error: new Error(message) });
      return false;
    }
    if (editQueueRef.current.length >= MAX_QUEUED_EDITS) {
      const message = 'Still saving earlier edits. Try again in a moment.';
      setEditError(message);
      onSettled?.({ ok: false, error: new Error(message) });
      return false;
    }
    const history = historyRef.current;
    const prediction = predictEdit(shown.metadata, shown.document, commands);
    if (!prediction.ok) {
      if (label === 'edit') {
        setEditError(describeEditError(prediction.message));
      } else {
        setEditError(describeHistoryError(label, prediction.message));
        if (!keepStepAfterRefusal(prediction.message)) {
          updateHistory({ ...history, [label]: history[label].slice(0, -1) });
        }
      }
      onSettled?.({ ok: false, error: new Error(prediction.message) });
      return false;
    }

    const reverse = reverseStepFor(shown.document, commands);
    if (reverse) recordReverseStep(label, reverse);
    if (editQueueRef.current.length === 0) confirmedRef.current = shown;
    editQueueRef.current.push({
      commands,
      label,
      historyBefore: history,
      beforeTemplateProps: templatePropsRef.current,
      reverse,
      reversing,
      onSettled,
    });
    setPendingEdits(editQueueRef.current.length);
    setEditError(null);
    showProjectState(shown.metadata, prediction.document, predictTemplateProps(commands));
    void processEditQueue();
    return true;
  }

  function recordReverseStep(label: QueuedEdit['label'], reverse: HistoryStep) {
    const history = historyRef.current;
    if (label === 'edit') {
      updateHistory({ undo: pushHistoryStep(history.undo, reverse), redo: [] });
      return;
    }
    const other = label === 'undo' ? 'redo' : 'undo';
    updateHistory({
      ...history,
      [label]: history[label].slice(0, -1),
      [other]: pushHistoryStep(history[other], reverse),
    } as EditHistory);
  }

  /** Sends queued edits to the server one at a time, in order. */
  async function processEditQueue() {
    const epoch = activeQueueEpochRef.current;
    if (processingQueueEpochRef.current === epoch || !client) return;
    processingQueueEpochRef.current = epoch;
    mutationInFlightRef.current = true;
    try {
      while (editQueueRef.current.length > 0) {
        if (activeQueueEpochRef.current !== epoch) break;
        const job = editQueueRef.current[0]!;
        const confirmed = confirmedRef.current;
        if (!confirmed) {
          discardEditQueue(new Error('The open project changed before this edit could be saved.'));
          break;
        }
        const { projectId: activeProjectId, activeRevision } = confirmed.metadata;
        try {
          const result = await client.applyHumanEdit(activeProjectId, {
            projectId: activeProjectId,
            baseRevision: activeRevision,
            requestId: `human-${job.label}-${crypto.randomUUID()}`,
            actor: 'human',
            commands: job.commands,
          });
          if (
            activeQueueEpochRef.current !== epoch ||
            editQueueRef.current[0] !== job ||
            confirmedRef.current?.metadata.projectId !== activeProjectId
          ) {
            break;
          }
          editQueueRef.current.shift();
          setPendingEdits(editQueueRef.current.length);
          if (!isAcceptedMutation(result)) {
            // Accepted, but without the new state: drop the rest and load the project.
            const unconfirmed = new Error(
              'The server did not return the updated project state. Refresh to verify.',
            );
            settleEdit(job, { ok: false, error: unconfirmed });
            discardEditQueue(unconfirmed);
            break;
          }
          const beforeStateId = historyStateId(activeRevision);
          const newRevision = result.metadata.activeRevision;
          const previous = job.reversing ? commandHistory.current.get(job.reversing) : undefined;
          // Only a server-confirmed inverse on a locally verified state can recreate the
          // earlier state. Command inverses never write shot files. The guarded base rules
          // out intervening writes to those files before we compare the accepted composition.
          const afterStateId =
            previous?.afterStateId === beforeStateId && sameHistoryContent(previous.before, result)
              ? previous.beforeStateId
              : newRevision;
          acceptedHistoryState.current = { revision: newRevision, stateId: afterStateId };
          if (job.reverse) {
            commandHistory.current.set(job.reverse, {
              before: confirmed,
              beforeStateId,
              afterStateId,
            });
          } else {
            recordReverseStep(job.label, {
              kind: 'restore',
              revisionId: activeRevision,
              expectedRevision: newRevision,
              expectedStateId: afterStateId,
              restoredStateId: beforeStateId,
              preview: { ...confirmed, templateProps: job.beforeTemplateProps },
            });
          }
          confirmedRef.current = { metadata: result.metadata, document: result.document };
          const waiting = editQueueRef.current;
          const replayed = replayPendingEdits(
            result.metadata,
            result.document,
            waiting.map((w) => w.commands),
          );
          if (replayed) {
            showProjectState(result.metadata, replayed);
          } else {
            updateHistory(waiting[0]!.historyBefore);
            discardEditQueue(
              new Error('Some edits could not be applied after the project changed.'),
            );
            showProjectState(result.metadata, result.document);
            setEditError('Some edits could not be applied after the project changed.');
          }
          settleEdit(job, { ok: true });
        } catch (err) {
          if (
            activeQueueEpochRef.current !== epoch ||
            editQueueRef.current[0] !== job ||
            confirmedRef.current?.metadata.projectId !== activeProjectId
          ) {
            break;
          }
          const error = err instanceof Error ? err : new Error(String(err));
          const message = error.message;
          const before = job.historyBefore;
          if (job.label === 'edit' || keepStepAfterRefusal(message)) {
            updateHistory(before);
          } else {
            updateHistory({ ...before, [job.label]: before[job.label].slice(0, -1) });
          }
          historyPressesRef.current = [];
          showProjectState(confirmed.metadata, confirmed.document);
          setEditError(
            job.label === 'edit'
              ? describeEditError(message)
              : describeHistoryError(job.label, message),
          );
          discardEditQueue(error);
        }
      }
    } finally {
      if (processingQueueEpochRef.current === epoch) {
        processingQueueEpochRef.current = null;
        endMutation();
      }
    }
    if (activeQueueEpochRef.current !== epoch) return;
    // Checkpoints and proposal status, and the project itself if it moved on.
    await handleRefreshProject();
  }

  /**
   * Undoes or redoes the top history step. A command step is queued like any edit, so it keeps
   * changes made to other clips since (including agent edits). A restore step restores its
   * checkpoint once no edits are waiting. A press that has to wait is kept and runs in turn, so
   * pressing undo quickly several times undoes that many edits.
   */
  function handleHistoryStep(direction: 'undo' | 'redo') {
    if (historyPressesRef.current.length >= MAX_QUEUED_EDITS) return;
    historyPressesRef.current.push(direction);
    runWaitingHistorySteps();
  }

  function runWaitingHistorySteps() {
    const presses = historyPressesRef.current;
    while (presses.length > 0) {
      const step = historyRef.current[presses[0]!].at(-1);
      // An edit without an inverse gets its history step only once the server has accepted it.
      const mustWait =
        restoreInFlightRef.current ||
        editQueueRef.current.some((job) => !job.reverse) ||
        editQueueRef.current.length >= MAX_QUEUED_EDITS ||
        (step?.kind === 'restore' && mutationInFlightRef.current);
      if (mustWait) return;
      runHistoryStep(presses.shift()!, step);
    }
  }

  function runHistoryStep(direction: 'undo' | 'redo', step: HistoryStep | undefined) {
    if (!step) return;
    if (step.kind === 'commands') {
      enqueueEdit(step.commands, direction, step);
    } else {
      void restoreHistoryStep(direction, step);
    }
  }

  async function restoreHistoryStep(
    direction: 'undo' | 'redo',
    step: Extract<HistoryStep, { kind: 'restore' }>,
  ) {
    // The state on screen now: this can run from a save that began before the last render.
    const shown = displayRef.current;
    if (!client || !shown || mutationInFlightRef.current) return;
    const { projectId: activeProjectId } = shown.metadata;
    const shownTemplateProps = templatePropsRef.current;
    const other = direction === 'undo' ? 'redo' : 'undo';
    mutationInFlightRef.current = true;
    restoreInFlightRef.current = true;
    setEditError(null);
    setRpcError(null);
    const currentRevision = shown.metadata.activeRevision;
    // Show the target state immediately so checkpoint-backed undo/redo feels instant; if the
    // server refuses (e.g. stale revision), we roll back to `shown`.
    if (step.preview) {
      showProjectState(
        {
          ...step.preview.metadata,
          name: shown.metadata.name,
          assets: [
            ...step.preview.metadata.assets,
            ...shown.metadata.assets.filter(
              (asset) =>
                !step.preview!.metadata.assets.some((known) => known.assetId === asset.assetId),
            ),
          ],
        },
        step.preview.document,
        step.preview.templateProps ?? {},
        step.preview.templateProps !== undefined,
      );
    }
    try {
      const expectedRevision =
        historyStateId(currentRevision) === step.expectedStateId
          ? currentRevision
          : step.expectedRevision;
      const result = await client.restoreCheckpoint(activeProjectId, step.revisionId, {
        expectedRevision,
      });
      if (chatHistoryOwnerRef.current !== activeProjectId) return;
      if (isAcceptedMutation(result)) {
        const history = historyRef.current;
        const newRevision = result.metadata.activeRevision;
        acceptedHistoryState.current = { revision: newRevision, stateId: step.restoredStateId };
        updateHistory({
          ...history,
          [direction]: history[direction].slice(0, -1),
          [other]: pushHistoryStep(history[other], {
            kind: 'restore',
            revisionId: expectedRevision,
            expectedRevision: newRevision,
            expectedStateId: step.restoredStateId,
            restoredStateId: step.expectedStateId,
            ...(step.proposalId ? { proposalId: step.proposalId } : {}),
            preview: { ...shown, templateProps: shownTemplateProps },
          }),
        } as EditHistory);
        applyAcceptedState(result);
      }
    } catch (err) {
      if (chatHistoryOwnerRef.current !== activeProjectId) return;
      historyPressesRef.current = [];
      if (step.preview) {
        showProjectState(
          shown.metadata,
          shown.document,
          shownTemplateProps ?? {},
          shownTemplateProps !== undefined,
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith('STALE_REVISION:')) {
        const history = historyRef.current;
        updateHistory({ ...history, [direction]: history[direction].slice(0, -1) });
        setEditError(
          'Later edits are protected. To replace the current project, choose a checkpoint in Version history.',
        );
      } else {
        setEditError(describeHistoryError(direction, message));
      }
    } finally {
      restoreInFlightRef.current = false;
      endMutation();
    }
    if (chatHistoryOwnerRef.current === activeProjectId) {
      await handleRefreshProject();
    }
  }

  function enqueueEditAndWait(commands: readonly EditCommand[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      enqueueEdit(commands, 'edit', undefined, (outcome) => {
        if (outcome.ok) resolve();
        else reject(outcome.error);
      });
    });
  }

  /** Queues one manual edit; it shows at once and the server confirms it in the background. */
  function handleSubmitEdit(plan: PlannedEdit, options?: SubmitEditOptions): Promise<void> {
    if (!options?.waitForCommit) {
      enqueueEdit(plan.commands, 'edit');
      return Promise.resolve();
    }
    return enqueueEditAndWait(plan.commands);
  }

  function handleUndo() {
    handleHistoryStep('undo');
  }

  function handleRedo() {
    handleHistoryStep('redo');
  }

  /**
   * Adds a take the person chose to add. Their click is the approval, so it goes straight through
   * the same proposal checks and revision-aware approval instead of asking a second time. If the
   * project changed meanwhile the proposal stays in Version history. Resolves to whether it is in.
   */
  async function addStagedSpeech(proposalId: string): Promise<boolean> {
    const shown = displayRef.current;
    if (!client || !shown || mutationInFlightRef.current || editQueueRef.current.length > 0) {
      return false;
    }
    const { projectId: owner, activeRevision } = shown.metadata;
    mutationInFlightRef.current = true;
    let added = false;
    try {
      const { proposal, comparison } = await client.getProposalReview(owner, proposalId);
      if (
        proposal.diff.diagnostics.length === 0 &&
        canApproveProposal(proposal, activeRevision, false).allowed &&
        !comparison.stale &&
        !comparison.lockConflicts.length &&
        !comparison.validationErrors.length
      ) {
        const result = await client.approveProposal(owner, proposalId, activeRevision);
        if (displayRef.current?.metadata.projectId !== owner) return true;
        recordRestoreStep(activeRevision, result, proposalId, {
          ...shown,
          templateProps: templatePropsRef.current,
        });
        added = applyAcceptedState(result);
      }
    } catch {
      // Left waiting in Version history, where the reason shows.
    } finally {
      endMutation();
    }
    await handleRefreshProject();
    return added;
  }

  const [deciding, setDeciding] = useState<string | null>(null);
  const decisionInFlight = useRef(false);
  async function decideProposal(
    proposal: ProposalRecord,
    rejection?: string,
    permission?: EditConsent,
    snap = projectSnap,
  ) {
    // Manual decisions wait while the proposal's own chat turn is still running; automatic
    // post-turn apply (`permission` set) and outside-agent edits remain unaffected.
    const ownRunningSession =
      !permission &&
      (sessionSnap?.session.status === 'running' ||
        sessionSnap?.session.status === 'awaiting_permission') &&
      proposal.sessionId !== null &&
      proposal.sessionId === sessionSnap.session.sessionId;
    if (
      !client ||
      !snap ||
      decisionInFlight.current ||
      ownRunningSession ||
      proposal.projectId !== snap.metadata.projectId
    )
      return;
    const { projectId, activeRevision } = snap.metadata;
    const { proposalId } = proposal;
    if (
      rejection === undefined &&
      (!canApproveProposal(proposal, activeRevision, snap.unreconciledJournals.length > 0)
        .allowed ||
        mutationInFlightRef.current ||
        editQueueRef.current.length)
    )
      return;
    decisionInFlight.current = true;
    setDeciding(proposalId);
    setRpcError(null);
    const queued =
      queuedExportRef.current?.proposalId === proposalId &&
      queuedExportRef.current.projectId === projectId
        ? queuedExportRef.current
        : null;
    let exportRefused = false;
    try {
      if (rejection !== undefined) {
        if (queued) setQueuedExport(null);
        await client.rejectProposal(projectId, proposalId, rejection);
      } else {
        const { proposal: fresh, comparison } = await client.getProposalReview(
          projectId,
          proposalId,
        );
        if (chatHistoryOwnerRef.current !== projectId) return;
        if (
          permission &&
          (permission !== consent.current ||
            !eligibleDiagnostics(fresh, permission.mode) ||
            // What review cannot show, only a person can approve.
            !hasVisibleChanges(comparison))
        )
          return;
        if (
          fresh.projectId !== projectId ||
          fresh.proposalId !== proposalId ||
          fresh.proposalHash !== proposal.proposalHash ||
          !canApproveProposal(fresh, activeRevision, false).allowed ||
          comparison.proposalId !== proposalId ||
          comparison.currentRevision !== activeRevision ||
          comparison.baseRevision !== activeRevision ||
          comparison.stale ||
          comparison.lockConflicts.length ||
          comparison.validationErrors.length ||
          mutationInFlightRef.current ||
          editQueueRef.current.length
        ) {
          throw new Error(t('agent.checkProposal'));
        }
        const beforeApprove = displayRef.current
          ? { ...displayRef.current, templateProps: templatePropsRef.current }
          : null;
        const result = await client.approveProposal(projectId, proposalId, activeRevision);
        if (chatHistoryOwnerRef.current !== projectId) return;
        recordRestoreStep(activeRevision, result, proposalId, beforeApprove);
        applyAcceptedState(result);
        // Taken first, so that it starts at most one export.
        if (queued && queuedExportRef.current === queued) {
          setQueuedExport(null);
          if (exportRunningRef.current) exportRefused = true;
          else if (isAcceptedMutation(result)) {
            const outputDirectory = readStoredExportLocation();
            setExportChatId(queued.chatId);
            // A refusal is shown as a failed export.
            void beginExport({
              ...(outputDirectory ? { outputDirectory } : {}),
              projectId,
              expectedRevision: result.metadata.activeRevision,
            }).catch(() => {});
          }
        }
      }
      if (chatHistoryOwnerRef.current !== projectId) return;
      setPreferredPreviewMode('after');
      await handleRefreshProject();
      if (exportRefused && chatHistoryOwnerRef.current === projectId) {
        setRpcError(t('agent.exportQueuedBusy'));
      }
    } catch (error) {
      if (chatHistoryOwnerRef.current !== projectId) return;
      if (queued && queuedExportRef.current === queued) setQueuedExport(null);
      setRpcError(error instanceof Error ? error.message : String(error));
      await handleRefreshProject({ background: true });
    } finally {
      decisionInFlight.current = false;
      setDeciding(null);
    }
  }

  // Only edits staged while this window is open arrive here, so one that already waits stays so.
  applyOutsideEdit.current = async (proposalId) => {
    const permission = consent.current;
    // An edit of the user's own that is being saved comes first; the agent's is then out of date.
    if (!permission || mutationInFlightRef.current || editQueueRef.current.length > 0) return;
    const snap = await handleRefreshProject({ background: true });
    const proposal = snap && outsideProposal(snap.proposals, proposalId, permission.mode);
    if (proposal && permission === consent.current) {
      await decideProposal(proposal, undefined, permission, snap);
    }
  };

  useEffect(() => {
    if (!automatic) return;
    // Kept until the decision is made, so that the chat does not ask about it meanwhile.
    const done = () => setAutomatic((current) => (current === automatic ? null : current));
    if (automatic.consent === consent.current && automatic.proposal.projectId === chatProjectId) {
      void decideProposal(automatic.proposal, undefined, automatic.consent).finally(done);
    } else done();
  }, [automatic]);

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
  if (editQueueRef.current.length === 0) {
    displayRef.current = projectSnap?.document
      ? { metadata: projectSnap.metadata, document: projectSnap.document }
      : null;
  }
  const latestHandlersRef = useRef({ handleSubmitEdit, handleUndo, handleRedo });
  latestHandlersRef.current = { handleSubmitEdit, handleUndo, handleRedo };
  const stableSubmitEdit = useCallback(
    (plan: PlannedEdit, options?: SubmitEditOptions) =>
      latestHandlersRef.current.handleSubmitEdit(plan, options),
    [],
  );
  const freezeFrameRef = useRef(handleFreezeFrame);
  freezeFrameRef.current = handleFreezeFrame;
  const stableFreezeFrame = useCallback(
    (request: FreezeFrameRequest) =>
      freezeFrameRef.current(request).catch(ignoreStaleProjectOperation),
    [],
  );
  const projectSnapId = projectSnap?.metadata.projectId;
  const addSoundRef = useRef(handleAddSound);
  addSoundRef.current = handleAddSound;
  const soundLibrary = useMemo<SoundLibraryApi | undefined>(
    () =>
      client && projectSnapId
        ? {
            load: (soundId) => client.fetchSoundEffect(projectSnapId, soundId),
            add: (...sound) => addSoundRef.current(...sound).catch(ignoreStaleProjectOperation),
          }
        : undefined,
    [client, projectSnapId],
  );
  const addMusicRef = useRef(handleAddMusic);
  addMusicRef.current = handleAddMusic;
  const musicLibrary = useMemo<MusicLibraryApi | undefined>(
    () =>
      client && projectSnapId
        ? {
            load: (trackId) => client.fetchMusicTrack(projectSnapId, trackId),
            add: (...track) => addMusicRef.current(...track).catch(ignoreStaleProjectOperation),
          }
        : undefined,
    [client, projectSnapId],
  );
  const prepareMotionSequenceRef = useRef(handlePrepareMotionSequence);
  prepareMotionSequenceRef.current = handlePrepareMotionSequence;
  const prepareMotionSequence = useMemo<
    ((request: MotionSequenceRequest) => Promise<PreparedMotionSequence>) | undefined
  >(
    () =>
      client && projectSnapId ? (request) => prepareMotionSequenceRef.current(request) : undefined,
    [client, projectSnapId],
  );
  const stableUndo = useCallback(() => latestHandlersRef.current.handleUndo(), []);
  const stableRedo = useCallback(() => latestHandlersRef.current.handleRedo(), []);

  const snapMetadata = projectSnap?.metadata;
  const snapDocument = projectSnap?.document;
  const snapTemplateProps = projectSnap?.templateProps;
  const workspaceProject = useMemo(
    () =>
      snapMetadata
        ? markUnavailableMedia(
            enrichProjectWithDevMedia(
              applyServerMediaUrls(
                projectSnapshotToWorkspaceView({
                  metadata: snapMetadata,
                  ...(snapDocument ? { document: snapDocument } : {}),
                  ...(snapTemplateProps ? { templateProps: snapTemplateProps } : {}),
                }),
                serverMediaUrls,
              ),
              devMediaEntries,
            ),
            unavailableMediaIds,
          )
        : (localFixture ?? devFixture),
    [
      snapMetadata,
      snapDocument,
      snapTemplateProps,
      serverMediaUrls,
      unavailableMediaIds,
      devMediaEntries,
      localFixture,
      devFixture,
    ],
  );
  const clipNames = useMemo(
    () =>
      new Map(workspaceProject && allClips(workspaceProject).map(({ id, label }) => [id, label])),
    [workspaceProject],
  );
  // The project's list is authoritative; the session's covers a proposal staged since the last
  // project refresh.
  const allProposals = useMemo(() => {
    const byId = new Map<string, ProposalRecord>();
    for (const p of sessionSnap?.proposals ?? []) byId.set(p.proposalId, p);
    for (const p of projectSnap?.proposals ?? []) byId.set(p.proposalId, p);
    return [...byId.values()];
  }, [projectSnap?.proposals, sessionSnap?.proposals]);
  const [selectedProposalId, setSelectedProposalId] = useState<string | null>(null);
  const [requestedRightTab, setRequestedRightTab] = useState<
    { readonly tab: RightPanelTab; readonly seq: number } | undefined
  >(undefined);
  const agentNames = useMemo(
    () => new Map(allProposals.flatMap((p) => (p.agentName ? [[p.proposalId, p.agentName]] : []))),
    [allProposals],
  );
  const activeProposal = selectActiveProposal({
    allProposals,
    selectedProposalId,
    sessionProposals: sessionSnap?.proposals,
    projectProposals: projectSnap?.proposals,
    activeRevision: projectSnap?.metadata.activeRevision,
  });
  const activeRevision = projectSnap?.metadata.activeRevision ?? 'none';
  const hasUnreconciled = (projectSnap?.unreconciledJournals.length ?? 0) > 0;
  // Staged proposals preview as "after" immediately (including mid-turn) unless the user
  // explicitly switches to "before".
  const [preferredPreviewMode, setPreferredPreviewMode] = useState<ProposalPreviewMode>('after');
  const [turnSeekKey, setTurnSeekKey] = useState(0);
  const [turnBaselineProposalId, setTurnBaselineProposalId] = useState<string | null>(null);
  const [changeStepIndex, setChangeStepIndex] = useState(0);
  const [requestedFocus, setRequestedFocus] = useState<
    | {
        readonly seq: number;
        readonly time?: RationalTime | undefined;
        readonly clipId?: string | undefined;
      }
    | undefined
  >(undefined);
  const playheadContextRef = useRef<(() => string | null) | null>(null);
  const [activeLocalTasks, setActiveLocalTasks] = useState<readonly LocalTaskStatus[]>([]);
  const [reviewLoadState, setReviewLoadState] = useState<ReviewLoadState>('idle');
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewRetryToken, setReviewRetryToken] = useState(0);
  const [proposalReview, setProposalReview] = useState<{
    readonly key: string;
    readonly projectId: string;
    readonly proposalId: string;
    readonly baseRevision: string;
    readonly comparison: ProposalComparison;
    readonly stagedAssets?: ProjectMetadata['assets'] | undefined;
    readonly stagedMediaGrants?: readonly MediaGrant[] | undefined;
  } | null>(null);
  const activeProposalId = activeProposal?.proposalId ?? null;
  const activeProposalStatus = activeProposal?.status ?? null;
  const reviewKey = activeProposalId ? `${activeProposalId}:${activeRevision}` : '';
  const activeComparison =
    proposalReview &&
    proposalReview.key === reviewKey &&
    proposalReview.projectId === snapMetadata?.projectId
      ? proposalReview.comparison
      : null;
  // While loading a replacement proposal for the same revision (e.g. mid-turn refinement), keep
  // showing the prior staged review so the timeline and monitor update smoothly without flashing.
  const previewReview =
    proposalReview &&
    proposalReview.projectId === snapMetadata?.projectId &&
    (proposalReview.key === reviewKey ||
      (reviewLoadState === 'loading' &&
        activeProposalStatus === 'reviewable' &&
        proposalReview.baseRevision === activeRevision))
      ? proposalReview
      : null;
  const previewProposal =
    previewReview && previewReview.proposalId === activeProposalId
      ? activeProposal
      : previewReview
        ? (allProposals.find((p) => p.proposalId === previewReview.proposalId) ?? null)
        : null;
  const canPreviewActive = isProposalPreviewable(activeProposal, activeComparison, activeRevision);
  const canPreviewDisplay =
    canPreviewActive ||
    Boolean(
      previewReview &&
      previewProposal &&
      activeProposalStatus === 'reviewable' &&
      activeProposal?.baseRevision === activeRevision &&
      !previewReview.comparison.stale &&
      previewReview.comparison.proposedDocument &&
      previewReview.comparison.lockConflicts.length === 0 &&
      previewReview.comparison.validationErrors.length === 0,
    );
  const reviewPreviewMode = effectiveProposalPreviewMode(preferredPreviewMode, canPreviewDisplay);

  useEffect(() => {
    const projectId = snapMetadata?.projectId;
    if (!client || !projectId || !activeProposalId) {
      setProposalReview(null);
      setReviewLoadState('idle');
      setReviewError(null);
      return;
    }
    let cancelled = false;
    setReviewLoadState('loading');
    setReviewError(null);
    void client
      .getProposalReview(projectId, activeProposalId)
      .then((res) => {
        if (!cancelled) {
          setProposalReview({
            key: `${activeProposalId}:${activeRevision}`,
            projectId,
            proposalId: activeProposalId,
            baseRevision: activeRevision,
            comparison: res.comparison,
            stagedAssets: res.stagedAssets,
            stagedMediaGrants: res.stagedMediaGrants,
          });
          setReviewLoadState('loaded');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setProposalReview(null);
          setReviewLoadState('error');
          setReviewError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    client,
    snapMetadata?.projectId,
    activeProposalId,
    activeProposalStatus,
    activeRevision,
    reviewRetryToken,
  ]);

  // Built regardless of Before/After mode so change stops and clip names stay stable when toggling.
  const stagedWorkspaceProject = useMemo(() => {
    if (
      !snapMetadata ||
      !previewReview?.comparison.proposedDocument ||
      previewReview.comparison.stale
    ) {
      return null;
    }
    const mergedMetadata =
      previewReview.stagedAssets && previewReview.stagedAssets.length > 0
        ? {
            ...snapMetadata,
            assets: [
              ...snapMetadata.assets,
              ...previewReview.stagedAssets.filter(
                (asset) =>
                  !snapMetadata.assets.some((existing) => existing.assetId === asset.assetId),
              ),
            ],
          }
        : snapMetadata;
    const mergedMediaUrls =
      previewReview.stagedMediaGrants && previewReview.stagedMediaGrants.length > 0
        ? new Map([
            ...serverMediaUrls,
            ...previewReview.stagedMediaGrants
              .filter((grant) => grant.available)
              .map((grant): readonly [string, string] => [grant.assetId, grant.url]),
          ])
        : serverMediaUrls;
    const mergedUnavailable =
      previewReview.stagedMediaGrants && previewReview.stagedMediaGrants.some((g) => !g.available)
        ? new Set([
            ...unavailableMediaIds,
            ...previewReview.stagedMediaGrants.filter((g) => !g.available).map((g) => g.assetId),
          ])
        : unavailableMediaIds;
    const baseView = markUnavailableMedia(
      enrichProjectWithDevMedia(
        applyServerMediaUrls(
          projectSnapshotToWorkspaceView({
            metadata: mergedMetadata,
            document: previewReview.comparison.proposedDocument,
            templateProps: {
              ...snapTemplateProps,
              ...Object.fromEntries(
                previewReview.comparison.templateChanges.flatMap(({ clipId, afterProps }) =>
                  afterProps ? [[clipId, afterProps]] : [],
                ),
              ),
            },
          }),
          mergedMediaUrls,
        ),
        devMediaEntries,
      ),
      mergedUnavailable,
    );
    return {
      ...baseView,
      // Distinct cache identity so Before and After never collide on clipId@revision in TemplateOverlays.
      revision: `${snapMetadata.activeRevision}#proposal-${previewReview.proposalId}`,
    };
  }, [
    snapMetadata,
    snapTemplateProps,
    previewReview,
    serverMediaUrls,
    devMediaEntries,
    unavailableMediaIds,
  ]);
  const proposedWorkspaceProject = reviewPreviewMode === 'after' ? stagedWorkspaceProject : null;

  const handleRightTabChange = useCallback((_tab: RightPanelTab) => {}, []);
  const liveTurnEvents = sessionSnap
    ? sessionSnap.events.filter((e) => e.seq > lastProcessedSeqRef.current)
    : [];
  const pendingPermission = useMemo<PendingPermissionRequest | null>(() => {
    const permissionId = sessionSnap && openPermissionId(sessionSnap);
    const asked = sessionSnap?.events.findLast(
      ({ type, payload }) =>
        type === 'permission.requested' && payload['permissionId'] === permissionId,
    );
    if (!permissionId || !asked) return null;
    const { toolName, summary } = asked.payload;
    return {
      permissionId,
      toolName: typeof toolName === 'string' ? toolName : '',
      summary: typeof summary === 'string' ? summary : '',
    };
  }, [sessionSnap]);

  /** A question whose automatic answer failed, so that the user can still give it. */
  const [failedAnswer, setFailedAnswer] = useState<string | null>(null);
  // Full access answers this one below, so the chat does not ask it.
  const askedPermission =
    pendingPermission &&
    sessionSnap &&
    failedAnswer !== pendingPermission.permissionId &&
    mayStage(authorizedTurn(), sessionSnap, pendingPermission.permissionId)
      ? null
      : pendingPermission;

  async function handleResolvePermission(permissionId: string, approved: boolean) {
    if (!client || !projectId.trim() || !sessionSnap) return;
    setRpcError(null);
    try {
      await client.resolvePermission(projectId.trim(), permissionId, approved);
      const detail = await client.getSessionSnapshot(
        projectId.trim(),
        sessionSnap.session.sessionId,
        0,
        uiClientId,
      );
      setSessionSnap(detail);
      if (detail.session.status !== 'running' && detail.session.status !== 'awaiting_permission') {
        appendSettledTurnMessage(detail);
      }
    } catch (err) {
      setFailedAnswer(permissionId);
      setRpcError(err instanceof Error ? err.message : String(err));
    }
  }

  const lastStagingRequest = useRef<string | null>(null);
  useEffect(() => {
    if (
      !pendingPermission ||
      !sessionSnap ||
      !client ||
      !projectId.trim() ||
      consent.current?.mode !== 'full'
    )
      return;
    const id = pendingPermission.permissionId;
    if (lastStagingRequest.current === id || !mayStage(authorizedTurn(), sessionSnap, id)) return;
    lastStagingRequest.current = id;
    void handleResolvePermission(id, true);
  }, [pendingPermission, sessionSnap, client, projectId, editMode]);

  const agentRunning =
    turnStartedAtMs !== null ||
    sessionSnap?.session.status === 'running' ||
    sessionSnap?.session.status === 'awaiting_permission';
  const sceneSessionId =
    agentRunning &&
    !readingChat &&
    sessionSnap?.session.projectId === projectSnap?.metadata.projectId
      ? sessionSnap?.session.sessionId
      : undefined;
  const sceneStillReady = sessionSnap?.sceneStillReady === true;
  const sceneReviewReady =
    canPreviewDisplay &&
    activeProposal?.sessionId === sceneSessionId &&
    previewReview?.proposalId === activeProposalId &&
    activeProposalId !== turnBaselineProposalId;
  const sceneProjectId = projectSnap?.metadata.projectId;
  const resolveAgentRenderedClip = useCallback(
    (mediaId: string, signal: AbortSignal) =>
      client && sceneProjectId && sceneSessionId
        ? client.getRenderedClipPreview(sceneProjectId, sceneSessionId, mediaId, uiClientId, signal)
        : Promise.reject(new Error('No active scene session')),
    [client, sceneProjectId, sceneSessionId, uiClientId],
  );
  const [sceneStill, setSceneStill] = useState<{
    sessionId: string;
    turn: number;
    still: Awaited<ReturnType<KatorAgentRpcClient['getAgentSceneStill']>>;
  } | null>(null);
  useEffect(() => {
    if (!client || !sceneProjectId || !sceneSessionId || !sceneStillReady) return;
    const controller = new AbortController();
    let retry: number | undefined;
    const loadStill = (retriesLeft: number) => {
      void client
        .getAgentSceneStill(sceneProjectId, sceneSessionId, uiClientId, controller.signal)
        .then((still) => {
          if (!controller.signal.aborted)
            setSceneStill({ sessionId: sceneSessionId, turn: turnSeekKey, still });
        })
        .catch(() => {
          if (!controller.signal.aborted && retriesLeft > 0) {
            retry = window.setTimeout(() => loadStill(retriesLeft - 1), 400);
          }
        });
    };
    loadStill(2);
    return () => {
      controller.abort();
      window.clearTimeout(retry);
      setSceneStill(null);
    };
  }, [client, sceneProjectId, sceneSessionId, sceneStillReady, turnSeekKey, uiClientId]);

  // Only one chat sends at a time: two agents would make each other's proposals out of date.
  const chatBusy =
    agentRunning || queuedMessage !== null || automatic !== null || deciding !== null;
  const shownChatId = readingChat?.id ?? openChat?.id ?? null;
  const shownMessages = readingChat?.messages ?? chatMessages;

  function openSavedChat(id: string) {
    if (!openChat) return;
    if (id === openChat.id) setReadingChat(null);
    else if (chatBusy) setReadingChat({ id, messages: readChatHistory(openChat.projectId, id) });
    else showChat(openChat.projectId, id);
  }

  // The chat being read becomes the open one as soon as the agent is done with the other.
  useEffect(() => {
    if (readingChat && openChat && !chatBusy) showChat(openChat.projectId, readingChat.id);
  }, [readingChat, openChat, chatBusy]);

  const newChatButton = (
    <Button
      aria-label={t('agent.newChat')}
      title={t('agent.newChat')}
      variant="ghost"
      size="sm"
      disabled={
        !openChat ||
        chatBusy ||
        (chatMessages.length === 0 && !prompt.trim() && attachedIds.length === 0)
      }
      onClick={() => {
        if (openChat) showChat(openChat.projectId, `chat-${crypto.randomUUID()}`);
      }}
    >
      <NewChatIcon size={16} />
    </Button>
  );
  const agentActions = (
    <>
      {openChat && chats.length > 0 ? (
        <ChatList
          chats={chats}
          shownId={shownChatId}
          workingId={chatBusy ? openChat.id : null}
          onRefresh={() => setChats(readChats(openChat.projectId).chats)}
          onOpen={openSavedChat}
          onRename={(id, name) => {
            renameChat(openChat.projectId, id, name);
            setChats(readChats(openChat.projectId).chats);
          }}
          onDelete={(id) => {
            deleteChat(openChat.projectId, id);
            if (id === openChat.id) showChat(openChat.projectId, `chat-${crypto.randomUUID()}`);
            else {
              if (id === readingChat?.id) setReadingChat(null);
              setChats(readChats(openChat.projectId).chats);
            }
          }}
        />
      ) : null}
      {newChatButton}
    </>
  );
  const [selectionContextLabel, setSelectionContextLabel] = useState<string | null>(null);
  const [selectionContext, setSelectionContext] = useState<string | null>(null);
  const handleSelectionSummaryChange = useCallback(
    (label: string | null, reference: string | null) => {
      setSelectionContextLabel(label);
      setSelectionContext(reference);
    },
    [],
  );

  function returnQueuedMessage() {
    if (!queuedMessage) return;
    setPrompt((draft) => [queuedMessage.text, draft].filter((part) => part.trim()).join('\n\n'));
    setAttachedIds((ids) => [...new Set([...queuedMessage.media.map(({ id }) => id), ...ids])]);
    setQueuedMessage(null);
  }

  function steerQueuedMessage() {
    if (!queuedMessage || queuedMessage.steering) return;
    setQueuedMessage((current) => (current ? { ...current, steering: true } : null));
    setQueuedExport(null);
    void handleCancelSession();
  }

  // The waiting message follows a finished turn (or interrupts and redirects it when steering).
  // After an unprompted stop or failure it goes back to the composer instead.
  useEffect(() => {
    if (!queuedMessage || agentRunning || automatic || deciding !== null || pendingEdits > 0)
      return;
    const last = chatMessages.at(-1);
    if (last?.failed || (!queuedMessage.steering && last?.notice === 'agent.sessionCancelled')) {
      returnQueuedMessage();
      return;
    }
    const activeRev = projectSnap?.metadata.activeRevision;
    const refining =
      activeRev &&
      activeProposal?.status === 'reviewable' &&
      activeProposal.baseRevision === activeRev
        ? activeProposal.proposalId
        : undefined;
    setQueuedMessage(null);
    void handleSendMessage(queuedMessage.text, {
      context: queuedMessage.context,
      media: queuedMessage.media,
      keepDraft: true,
      ...(refining ? { refiningProposalId: refining } : {}),
    });
  }, [
    queuedMessage,
    agentRunning,
    automatic,
    deciding,
    pendingEdits,
    chatMessages,
    activeProposal,
    projectSnap?.metadata.activeRevision,
  ]);

  const promptStarted = useRef<string | null>(null);
  // A prompt from Home waits in the composer of its new chat and is sent once the project, the
  // chat and the media are there. Whatever stops it leaves it there to be sent by hand.
  useEffect(() => {
    if (
      !pendingStart ||
      chatProjectId !== pendingStart.projectId ||
      openChat?.projectId !== pendingStart.projectId
    )
      return;
    if (!pendingStart.drafted) {
      setPrompt(pendingStart.prompt);
      setPendingStart({ ...pendingStart, drafted: true });
      return;
    }
    // Changed or sent by hand meanwhile.
    if (prompt !== pendingStart.prompt || agentRunning) {
      setPendingStart(null);
      return;
    }
    if (pendingStart.state === 'importing') return;
    if (pendingStart.state === 'held' || !provider) {
      setAttachedIds(pendingStart.mediaIds);
      setPendingStart(null);
      return;
    }
    const media = (workspaceProject?.media ?? [])
      .filter(({ id }) => pendingStart.mediaIds.includes(id))
      .map(({ id, name }) => ({ id, name }));
    if (
      media.length < pendingStart.mediaIds.length ||
      pendingEdits > 0 ||
      automatic ||
      deciding !== null
    )
      return;
    setPendingStart(null);
    if (promptStarted.current === pendingStart.projectId) return;
    promptStarted.current = pendingStart.projectId;
    void handleSendMessage(pendingStart.prompt, { context: null, media });
  }, [
    pendingStart,
    chatProjectId,
    openChat,
    prompt,
    agentRunning,
    provider,
    workspaceProject,
    pendingEdits,
    automatic,
    deciding,
  ]);

  const handleCancelExport = useCallback(() => {
    if (!client || !projectSnap || !exportJobId) return;
    void client
      .cancelExport(projectSnap.metadata.projectId, exportJobId)
      .then((res) => {
        if (res.job.status !== 'running') {
          setExportJobId(null);
          setExportState({
            status:
              res.job.status === 'completed' ||
              res.job.status === 'cancelled' ||
              res.job.status === 'failed'
                ? res.job.status
                : 'cancelled',
            progress: 0,
          });
        }
      })
      .catch((err) => {
        setExportState((prev) => ({
          ...prev,
          error: err instanceof Error ? err.message : String(err),
        }));
      });
  }, [client, projectSnap, exportJobId]);

  // A chat shown only to read has no turn, session or waiting message of its own.
  const reading: Partial<AgentChatPanelProps> = readingChat
    ? {
        sessionSnap: null,
        liveEvents: [],
        turnStartedAtMs: null,
        queuedMessage: null,
        pendingPermission: null,
        decisionBusy: true,
        queuedExportProposalId: undefined,
        elsewhere: {
          needsPermission: askedPermission !== null,
          onReturn: () => setReadingChat(null),
        },
      }
    : {};

  const agentSlot = (
    <>
      <ConnectedAgents state={outsideAgents} />
      <AgentChatPanel
        key={JSON.stringify([chatProjectId, shownChatId])}
        onOpenAgentSettings={openAgentProviders}
        pendingPermission={askedPermission}
        agentExport={
          exportChatId !== null && exportChatId === shownChatId ? exportState : undefined
        }
        onCancelExport={exportJobId ? handleCancelExport : undefined}
        queuedExportProposalId={queuedExport?.proposalId}
        onResolvePermission={(permissionId, approved) =>
          void handleResolvePermission(permissionId, approved)
        }
        providerOptions={providerOptions}
        allProvidersDisabled={installedProviders.length > 0 && providerOptions.length === 0}
        provider={provider}
        model={model}
        modelOptions={providerModelOptions}
        reasoningEffort={reasoningEffort}
        prompt={prompt}
        selectionContextLabel={selectionContextLabel}
        mediaOptions={workspaceProject?.media}
        attachedIds={attachedIds}
        onAttachedChange={setAttachedIds}
        clipNames={clipNames}
        connected={Boolean(projectSnap)}
        activeRevision={activeRevision}
        hasUnreconciled={hasUnreconciled}
        sessionSnap={sessionSnap}
        proposals={allProposals}
        applyingProposalId={automatic?.proposal.proposalId}
        messages={shownMessages}
        liveEvents={liveTurnEvents}
        activeLocalTasks={activeLocalTasks}
        turnStartedAtMs={turnStartedAtMs}
        rpcError={
          rpcError ??
          (chatSaveFailed ? t('agent.chats.saveFailed') : null) ??
          (mediaGrantError ? t('agent.previewMediaUnavailable', { error: mediaGrantError }) : null)
        }
        onProviderChange={handleProviderChange}
        onModelChange={handleModelChange}
        onReasoningChange={handleReasoningChange}
        onPromptChange={setPrompt}
        onRefreshProject={() => void handleRefreshProject()}
        onSendMessage={(opts) =>
          void handleSendMessage(undefined, {
            ...(opts?.refiningProposalId ? { refiningProposalId: opts.refiningProposalId } : {}),
          })
        }
        queuedMessage={queuedMessage}
        onEditQueued={returnQueuedMessage}
        onSteerQueued={steerQueuedMessage}
        onRetry={() => {
          const last = chatMessages.findLast(({ role }) => role === 'user');
          if (last)
            void handleSendMessage(last.text, {
              retryId: last.id,
              keepDraft: true,
              media: last.media ?? [],
            });
        }}
        onProposeAgain={(proposal) =>
          void handleSendMessage(t('agent.proposeAgainMessage', { summary: proposal.summary }), {
            context: null,
            media: [],
            keepDraft: true,
          })
        }
        onCancelSession={handleCancelSession}
        onReviewProposal={(proposalId) => {
          setSelectedProposalId(proposalId);
          setPreferredPreviewMode('after');
          setRequestedRightTab((prev) => ({ tab: 'review', seq: (prev?.seq ?? 0) + 1 }));
        }}
        editMode={editMode}
        onEditModeChange={changeEditMode}
        decisionBusy={deciding !== null || automatic !== null || pendingEdits > 0}
        undoableProposalId={
          Boolean(
            client &&
            projectSnap &&
            !hasUnreconciled &&
            reviewPreviewMode !== 'after' &&
            history.undo.at(-1)?.kind === 'restore',
          )
            ? (history.undo.at(-1) as { readonly proposalId?: string })?.proposalId
            : undefined
        }
        onUndoApplied={stableUndo}
        onAcceptProposal={(proposal) => void decideProposal(proposal)}
        onRejectProposal={(id) => {
          const proposal = allProposals.find((p) => p.proposalId === id);
          if (proposal) void decideProposal(proposal, 'Rejected in agent panel');
        }}
        {...reading}
      />
    </>
  );

  const proposalChangeStops = useMemo(
    () =>
      previewReview && canPreviewDisplay
        ? buildProposalChangeStops(
            previewReview.comparison,
            stagedWorkspaceProject,
            workspaceProject,
          )
        : [],
    [previewReview, canPreviewDisplay, stagedWorkspaceProject, workspaceProject],
  );
  const safeChangeStepIndex =
    proposalChangeStops.length > 0 ? Math.min(changeStepIndex, proposalChangeStops.length - 1) : 0;
  useEffect(() => {
    setChangeStepIndex(0);
  }, [reviewKey]);

  const navigateProposalChange = useCallback((target: ProposalNavigateTarget) => {
    setPreferredPreviewMode(target.mode);
    setRequestedFocus((prev) => ({
      seq: (prev?.seq ?? 0) + 1,
      time: target.time,
      clipId: target.clipId,
    }));
  }, []);

  const handleStepProposalChange = useCallback(
    (delta: -1 | 1) => {
      if (proposalChangeStops.length < 2) return;
      const nextIndex =
        (safeChangeStepIndex + delta + proposalChangeStops.length) % proposalChangeStops.length;
      setChangeStepIndex(nextIndex);
      const stop = proposalChangeStops[nextIndex];
      if (stop) {
        navigateProposalChange({ mode: stop.mode, time: stop.time, clipId: stop.clipId });
      }
    },
    [proposalChangeStops, safeChangeStepIndex, navigateProposalChange],
  );

  const proposalRemovedClipIds = useMemo(() => {
    if (!canPreviewDisplay || !activeComparison || activeComparison.removedClips.length === 0) {
      return undefined;
    }
    return new Set(activeComparison.removedClips.map((c) => c.clipId));
  }, [canPreviewDisplay, activeComparison]);

  const reviewClipNames = useMemo(() => {
    const names = new Map(clipNames);
    if (stagedWorkspaceProject) {
      for (const clip of allClips(stagedWorkspaceProject)) {
        if (!names.has(clip.id)) names.set(clip.id, clip.label);
      }
    }
    return names;
  }, [clipNames, stagedWorkspaceProject]);

  const reviewSlot = (
    <div className="kator-stack">
      {hasUnreconciled && projectSnap ? (
        <div className="kator-proposal-card kator-stack" aria-label={t('review.recoveryAria')}>
          <StatusBadge tone="danger" label={t('review.unreconciledBadge')} />
          <div className="kator-muted">
            {t('review.unreconciledHint', { count: projectSnap.unreconciledJournals.length })}
          </div>
          <div className="kator-row">
            <Button
              size="sm"
              variant="secondary"
              disabled={!client}
              data-agent-confirm="Rolls back the unreconciled recovery journal"
              onClick={() => {
                if (!client) return;
                void client
                  .reconcileRecovery(projectSnap.metadata.projectId, 'rollback')
                  .then(() => handleRefreshProject())
                  .catch((e) => setRpcError(e instanceof Error ? e.message : String(e)));
              }}
            >
              {t('review.rollbackRecovery')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!client}
              data-agent-confirm="Completes the unreconciled recovery commit"
              onClick={() => {
                if (!client) return;
                void client
                  .reconcileRecovery(projectSnap.metadata.projectId, 'complete_commit')
                  .then(() => handleRefreshProject())
                  .catch((e) => setRpcError(e instanceof Error ? e.message : String(e)));
              }}
            >
              {t('review.completeCommit')}
            </Button>
          </div>
        </div>
      ) : null}

      <ProposalReviewPanel
        proposal={activeProposal}
        comparison={activeComparison}
        clipNames={reviewClipNames}
        reviewLoadState={reviewLoadState}
        reviewError={reviewError}
        onRetryReview={() => setReviewRetryToken((n) => n + 1)}
        activeRevision={activeRevision}
        hasUnreconciled={hasUnreconciled}
        turnRunning={Boolean(
          agentRunning &&
          activeProposal?.sessionId &&
          activeProposal.sessionId === sessionSnap?.session.sessionId,
        )}
        onNavigateChange={canPreviewDisplay ? navigateProposalChange : undefined}
        disabled={!client || !projectSnap || deciding !== null || pendingEdits > 0}
        onApprove={() => {
          if (activeProposal) void decideProposal(activeProposal);
        }}
        onReject={(reason) => {
          if (activeProposal) void decideProposal(activeProposal, reason);
        }}
      />

      {projectSnap ? (
        <CheckpointList
          checkpoints={projectSnap.checkpoints}
          agentNames={agentNames}
          activeRevision={projectSnap.metadata.activeRevision}
          disabled={!client || hasUnreconciled || reviewPreviewMode === 'after'}
          onRestore={(revisionId) => void handleRestoreRevision(revisionId)}
        />
      ) : null}
    </div>
  );

  useEffect(() => {
    if (!client || !projectSnap || !exportJobId || exportState.status !== 'running') {
      return undefined;
    }
    let cancelled = false;
    const poll = setInterval(() => {
      void client
        .getExportStatus(projectSnap.metadata.projectId, exportJobId)
        .then((job) => {
          if (cancelled) return;
          setExportState({
            status: job.status,
            progress: job.progress,
            outputPath: job.outputPath,
            outputPaths: job.outputPaths,
            partCount: job.partCount,
            currentPart: job.currentPart,
            peakDb: job.peakDb,
            error: job.error,
            fileUrl: job.downloadPath ? client.signedUrl(job.downloadPath) : undefined,
          });
          if (job.status !== 'running') {
            setExportJobId(null);
          }
        })
        .catch((err) => {
          if (cancelled) return;
          setExportJobId(null);
          setExportState({
            status: 'failed',
            progress: 0,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }, 400);
    return () => {
      cancelled = true;
      clearInterval(poll);
    };
  }, [client, projectSnap, exportJobId, exportState.status]);

  const handleGoHome = useCallback(() => {
    if (pendingEdits > 0 || exportState.status === 'running' || Boolean(exportJobId)) return;
    setExportJobId(null);
    setExportState({ status: 'idle', progress: 0 });
    resetChatState();
    setProjectId('');
    setProjectSnap(null);
    void refreshLibrary();
  }, [pendingEdits, exportState.status, exportJobId, refreshLibrary]);

  const exportRunningRef = useRef(false);
  exportRunningRef.current = exportState.status === 'running' || Boolean(exportJobId);
  /**
   * Starts an export of the saved project. A refusal is shown as a failed export and thrown.
   * `expectedRevision` names a revision accepted since the last render.
   */
  const beginExport = useCallback(
    async (
      options: ExportOptions & {
        readonly projectId?: string;
        readonly expectedRevision?: string;
      },
    ): Promise<void> => {
      if (!client || !projectSnap) return;
      setExportState({ status: 'running', progress: 0 });
      const outputFilename =
        options.outputFilename ?? exportFilename(projectSnap.metadata.name) ?? undefined;
      try {
        const job = await client.startExport(
          options.projectId ?? projectSnap.metadata.projectId,
          options.expectedRevision ?? projectSnap.metadata.activeRevision,
          {
            ...(outputFilename ? { outputFilename } : {}),
            ...(options.outputDirectory ? { outputDirectory: options.outputDirectory } : {}),
            ...(options.range ? { range: options.range } : {}),
            ...(options.splitSec ? { splitSec: options.splitSec } : {}),
          },
        );
        setExportJobId(job.jobId);
        setExportState({
          status: job.status,
          progress: job.progress,
          outputPath: job.outputPath,
          outputPaths: job.outputPaths,
          partCount: job.partCount,
          currentPart: job.currentPart,
          peakDb: job.peakDb,
          error: job.error,
          fileUrl: job.downloadPath ? client.signedUrl(job.downloadPath) : undefined,
        });
      } catch (err) {
        setExportJobId(null);
        setExportState({
          status: 'failed',
          progress: 0,
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    },
    [client, projectSnap],
  );

  const handleStartExport = useCallback(
    (options: ExportOptions = {}) => {
      if (!client || !projectSnap || pendingEdits > 0 || hasUnreconciled) return;
      setExportChatId(null);
      beginExport(options).catch(() => {});
    },
    [client, projectSnap, pendingEdits, hasUnreconciled, beginExport],
  );

  // The agent only asks; what is exported, and to which folder, is decided here.
  startAgentExport.current = async (source) => {
    const refuse = (message: string): UiCommandResult => ({
      ok: false,
      error: { code: 'UNAVAILABLE', message },
    });
    if (source === 'outside' && consent.current?.mode !== 'full') {
      return refuse('Ask the user to export, or choose Full access in Kator.');
    }
    if (!client || !projectSnap) return refuse('No project is open in this window.');
    if (hasUnreconciled) return refuse('The project needs recovery before it can be exported.');
    if (exportState.status === 'running' || exportJobId) {
      return refuse('An export is already running. The user can cancel it in Kator.');
    }
    if (pendingEdits > 0 || deciding !== null || mutationInFlightRef.current) {
      return refuse('Kator is saving a change. Try the export again in a moment.');
    }
    setExportChatId(source === 'chat' ? (openChat?.id ?? null) : null);
    const outputDirectory = readStoredExportLocation();
    try {
      await beginExport(outputDirectory ? { outputDirectory } : {});
    } catch (err) {
      // Only the code: the rest can name files, and this goes to the provider.
      const code = /[A-Z][A-Z_]{5,}/.exec(err instanceof Error ? err.message : '')?.[0];
      return refuse(`The export could not start (${code ?? 'EXPORT_FAILED'}). Kator shows why.`);
    }
    return {
      ok: true,
      state: {
        started: true,
        revision: projectSnap.metadata.activeRevision,
        editsWaitingForReview: allProposals.filter(
          (p) =>
            p.status === 'reviewable' && p.baseRevision === projectSnap.metadata.activeRevision,
        ).length,
      },
    };
  };

  const templateProjectId = projectSnap?.metadata.projectId ?? null;
  const loadTemplateImage = useMemo<TemplateImageLoader | undefined>(
    () =>
      client && templateProjectId
        ? (clipId, revision, signal) => {
            const marker = '#proposal-';
            const markerIndex = revision.indexOf(marker);
            if (markerIndex >= 0 && previewReview && !previewReview.comparison.stale) {
              const proposalId = revision.slice(markerIndex + marker.length);
              return client.getProposalTemplateImage(
                templateProjectId,
                proposalId,
                clipId,
                previewReview.baseRevision,
                signal,
              );
            }
            return client.getTemplateImage(templateProjectId, clipId, revision, signal);
          }
        : undefined,
    [client, templateProjectId, previewReview],
  );

  const loadCaptionImage = useMemo<CaptionImageLoader | undefined>(
    () =>
      client && templateProjectId
        ? (input, signal) => client.renderCaption(templateProjectId, input, signal)
        : undefined,
    [client, templateProjectId],
  );

  const loadShapeText = useMemo<ShapeTextLoader | undefined>(
    () =>
      client && templateProjectId
        ? (input, signal) => client.renderShapeText(templateProjectId, input, signal)
        : undefined,
    [client, templateProjectId],
  );

  const translateCaptions = useMemo(
    () =>
      client && templateProjectId
        ? (
            input: {
              readonly targetLanguage: 'km' | 'en';
              readonly cues: readonly {
                readonly id: string;
                readonly startMs: number;
                readonly endMs: number;
                readonly text: string;
              }[];
              readonly provider?: TranslationProviderKind | undefined;
              readonly model?: string | undefined;
              readonly reasoningEffort?: string | undefined;
            },
            signal?: AbortSignal,
          ) =>
            client.translateCaptions(templateProjectId, { ...input, consentGranted: true }, signal)
        : undefined,
    [client, templateProjectId],
  );

  const agentBusyReason = agentRunning
    ? t('settings.agents.busyTurn')
    : pendingEdits > 0 || mutationInFlightRef.current || editQueueRef.current.length > 0
      ? t('settings.agents.busyEdits')
      : exportState.status === 'running' || Boolean(exportJobId)
        ? t('settings.agents.busyExport')
        : importProgress !== null || uploadProgress !== null
          ? t('settings.agents.busyImport')
          : hasUnreconciled
            ? t('settings.agents.busyRecovery')
            : null;

  // The connection is established automatically; Settings only reports it. Provider and model
  // apply immediately, exactly as they do from the chat composer.
  const agentSettingsConfig: AgentSettingsConfig = {
    editMode,
    onEditModeChange: changeEditMode,
    serverUrl,
    provider,
    model,
    modelOptions: providerModelOptions,
    reasoningEffort,
    reasoningOptions,
    providerOptions,
    installedProviders,
    knownProviders: PROVIDER_OPTIONS,
    disabledProviders,
    accountsApi: providerAccountsApi,
    onProviderEnabledChange: handleProviderEnabledChange,
    connected: Boolean(projectSnap),
    serverReachable: Boolean(client),
    busyReason: agentBusyReason,
    onProviderChange: handleProviderChange,
    onModelChange: handleModelChange,
    onReasoningChange: handleReasoningChange,
  };

  const turnUsedUiSeek = liveTurnEvents.some(
    (e) => e.type === 'tool.called' && e.payload['toolName'] === 'ui_seek',
  );
  const proposalAutoSeek = useMemo(() => {
    if (
      reviewPreviewMode !== 'after' ||
      !proposedWorkspaceProject ||
      !previewReview ||
      turnSeekKey === 0 ||
      turnUsedUiSeek ||
      previewReview.proposalId === turnBaselineProposalId ||
      !activeProposal?.sessionId ||
      activeProposal.sessionId !== sessionSnap?.session.sessionId
    ) {
      return null;
    }
    const time = findFirstProposalChangeTime(previewReview.comparison, proposedWorkspaceProject);
    return time ? { turnKey: String(turnSeekKey), time } : null;
  }, [
    reviewPreviewMode,
    proposedWorkspaceProject,
    previewReview,
    turnSeekKey,
    turnUsedUiSeek,
    turnBaselineProposalId,
    activeProposal?.sessionId,
    sessionSnap?.session.sessionId,
  ]);

  return (
    <>
      <EditorShell
        initialProject={workspaceProject}
        previewProject={proposedWorkspaceProject}
        proposalPreview={
          canPreviewDisplay
            ? {
                mode: reviewPreviewMode,
                live: agentRunning,
                onModeChange: setPreferredPreviewMode,
                changeCount: proposalChangeStops.length,
                changeIndex: safeChangeStepIndex,
                onStepChange: handleStepProposalChange,
              }
            : undefined
        }
        proposalRemovedClipIds={proposalRemovedClipIds}
        requestedFocus={requestedFocus}
        playheadContextRef={playheadContextRef}
        onLocalTasksChange={setActiveLocalTasks}
        activeTurnKey={turnSeekKey > 0 ? String(turnSeekKey) : undefined}
        proposalAutoSeek={proposalAutoSeek}
        onRightTabChange={handleRightTabChange}
        requestedRightTab={requestedRightTab}
        onSelectionSummaryChange={handleSelectionSummaryChange}
        hasReviewableProposal={
          activeProposal?.status === 'reviewable' &&
          activeProposal.proposalId !== automatic?.proposal.proposalId
        }
        agentSlot={agentSlot}
        agentBusy={agentRunning}
        agentScene={
          agentRunning && !readingChat && !(canPreviewDisplay && reviewPreviewMode === 'before')
            ? {
                progress: sceneSessionId ? sessionSnap?.sceneProgress : undefined,
                still:
                  sceneSessionId &&
                  sceneStill?.sessionId === sceneSessionId &&
                  sceneStill.turn === turnSeekKey
                    ? sceneStill.still
                    : undefined,
              }
            : undefined
        }
        resolveAgentRenderedClip={resolveAgentRenderedClip}
        agentRenderedClips={
          sceneSessionId && !sceneReviewReady ? sessionSnap?.renderedClips : undefined
        }
        reviewSlot={reviewSlot}
        onAddSpeech={addStagedSpeech}
        onAudioStaged={(id) => {
          setSelectedProposalId(id);
          void handleRefreshProject();
        }}
        canUndo={Boolean(
          client &&
          projectSnap &&
          !hasUnreconciled &&
          reviewPreviewMode !== 'after' &&
          // An edit without an inverse can be undone once it is saved; the press waits for that.
          (history.undo.length > 0 || editQueueRef.current.some((job) => !job.reverse)),
        )}
        canRedo={Boolean(
          client &&
          projectSnap &&
          !hasUnreconciled &&
          reviewPreviewMode !== 'after' &&
          history.redo.length > 0,
        )}
        onUndo={stableUndo}
        onRedo={stableRedo}
        onSubmitEdit={stableSubmitEdit}
        onPrepareMotionSequence={prepareMotionSequence}
        onFreezeFrame={client ? stableFreezeFrame : undefined}
        soundLibrary={soundLibrary}
        musicLibrary={musicLibrary}
        editingDisabled={!client || !projectSnap || hasUnreconciled}
        editError={editError ?? (hasUnreconciled ? t('shell.editingPausedRecovery') : null)}
        serverStatusLabel={
          projectSnap
            ? t('header.connectionConnected', { revision: activeRevision })
            : t('header.connectionDisconnected')
        }
        connected={Boolean(projectSnap)}
        pendingEdits={pendingEdits}
        conversationTitle={
          chats.find(({ id }) => id === shownChatId)?.name ||
          chatTitle(shownMessages) ||
          t('agent.newChat')
        }
        agentActions={agentActions}
        uiBridgeRegistry={uiBridgeRegistry}
        uiClientId={uiClientId}
        exportState={exportState}
        defaultExportDirectory={projectSnap?.exportDirectory}
        onExport={
          client &&
          projectSnap &&
          pendingEdits === 0 &&
          !hasUnreconciled &&
          reviewPreviewMode !== 'after'
            ? handleStartExport
            : undefined
        }
        onCancelExport={exportJobId ? handleCancelExport : undefined}
        loadTemplateImage={loadTemplateImage}
        loadCaptionImage={loadCaptionImage}
        loadShapeText={loadShapeText}
        translateCaptions={translateCaptions}
        projects={
          client && (projectSnap || library)
            ? {
                library,
                listFolder: (dir, files) => client.listFolder(dir, files),
                loadCover: (path) => client.getProjectCover(path),
                loadThumb: (path) => client.getMediaThumb(path),
                onCreate: async (input) => {
                  assertCanSwitchProject();
                  await showOpenedProject((await client.createProject(input)).projectId);
                },
                onStartPrompt: async (input, startPrompt, hasMedia) => {
                  assertCanSwitchProject();
                  const { projectId: startedId } = await client.createProject(input);
                  await showOpenedProject(startedId);
                  setPendingStart({
                    projectId: startedId,
                    prompt: startPrompt,
                    drafted: false,
                    state: hasMedia ? 'importing' : 'ready',
                    mediaIds: [],
                  });
                },
                onStartMedia: (outcome) => {
                  const mediaIds = [...new Set(outcome?.mediaIds ?? [])];
                  const complete =
                    outcome !== null &&
                    !outcome.cancelled &&
                    outcome.unreadable.length === 0 &&
                    !outcome.refusedLogos?.length &&
                    mediaIds.length > 0;
                  setPendingStart(
                    (current) =>
                      current && { ...current, state: complete ? 'ready' : 'held', mediaIds },
                  );
                },
                onOpen: async (path) => {
                  assertCanSwitchProject();
                  await showOpenedProject((await client.openProject(path)).projectId);
                },
                onRename: handleRenameProject,
                onDuplicate: async (path, name) => {
                  // A copy of the open project includes the edit that is still being saved.
                  if (projectSnap && path === library?.projectPath) {
                    await settledProject(projectSnap.metadata.projectId);
                  }
                  await client.duplicateProject(path, name);
                  await refreshLibrary();
                },
                onRemove: async (path) => {
                  await client.removeProjectFromList(path);
                  await refreshLibrary();
                },
                onDelete: async (path) => {
                  await client.deleteProject(path);
                  await refreshLibrary();
                },
                onRefresh: () => void refreshLibrary(),
                onGoHome: handleGoHome,
              }
            : undefined
        }
        importing={
          client && projectSnap
            ? {
                progress: importProgress,
                onImport: handleImportMedia,
                uploadProgress,
                onUpload: handleUploadMedia,
                onCancelUpload: () => uploadAbortRef.current?.abort(),
              }
            : undefined
        }
        transcripts={transcriptApi}
        translationCatalog={providerCatalog.filter((entry) =>
          providerOptions.some((option) => option.value === entry.provider),
        )}
        dubbingClient={dubbingClient}
        localAiApi={localAiApi}
        uploadsApi={uploadsApi}
        hardwareApi={hardwareApi}
        previewStorageApi={previewStorageApi}
        diagnosticsApi={diagnosticsApi}
        audioTracks={audioTrackApi}
        proxyPreparation={proxyPreparationApi}
        localTasksApi={localTasksApi}
        localModelRevision={localModelRevision}
        agentSettings={agentSettingsConfig}
        outsideAgents={outsideAgents}
        requestedSettings={requestedSettings}
      />
    </>
  );
}
