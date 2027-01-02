import type { BackgroundAgent, LibraryProviders } from '@kator/contracts';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  isTranslationProvider,
  PHASE_0_PROJECT_SCHEMA_VERSION,
  type ClipShape,
  type DubbingSession,
  type EditCommand,
  type EditRequest,
  type LocalTaskKind,
  type OutsideAgentsResponse,
  type ProviderKind,
  type MediaAssetRecord,
  type OcrReadiness,
  type SelectedAudioStream,
  type ServerActivityKind,
  type SourceTranscript,
  type ServerHealth,
  type TranscriptReviewErrorCode,
  isKokoroVoiceId,
} from '@kator/contracts';
import {
  CoreValidationError,
  effectiveTranscriptCues,
  EXPORT_PART_MIN_SECONDS,
  clipTimelineDuration,
  subtractRationalTime,
  compareRationalTime,
  buildProposalComparison,
  createRationalTime,
  everyClip,
  secondsToRationalTime,
  captionTextProblem,
  MAX_SPEAKER_CHARS,
  normalizeSpeaker,
  validateShape,
  normalizeCaptionText,
  parseTemplateShot,
  templateEntrance,
  rationalTimeToSeconds,
  inferMediaKind,
  toStageSide,
  validateCaptionStyle,
  type ParsedFilmDocument,
  type TemplateShot,
  type TitleEntranceSheet,
} from '@kator/core';
import { originalIsPresent } from './agent/media-context.js';
import {
  AudioSelectionError,
  describeAudioTracks,
  resolvePlaybackAudio,
} from './audio-selection.js';
import type { PlaybackAudio } from './playback-audio.js';
import {
  CLIP_FIRST_WAIT_MS,
  clipPreviewFile,
  GeneratedClipMaker,
  generatedClipHash,
} from './clips/generated-clips.js';
import { getSeparationReadiness, separateBackgroundAudio } from './audio-separation.js';
import {
  MOTION_SEQUENCE_ARG_KEYS,
  prepareMotionSequence,
} from './motion/motion-sequence-prepare.js';
import { localSpeech, localVoice, type AgentSpeechMaker } from './agent/agent-speech.js';
import { AgentDubber } from './agent/agent-dub.js';
import type { AgentMediaToolsHost } from './agent/agent-media-tools.js';
import { OutsideAgents } from './agent/outside-agents.js';
import { mcpCommandLine } from './mcp-launch.js';
import { agentMayCall, commandMayCall } from './command-access.js';
import { describeProject } from './project-info.js';
import { readHardware } from './hardware.js';
import type { ProviderAccountManager } from './agent/provider-accounts.js';
import type { LiveProviderKind } from './agent/provider-descriptors.js';
import { parseChatHandoff } from './agent/chat-handoff.js';
import type { SessionManager } from './agent/session-manager.js';
import { ProjectManager, ServerOperationError, sha256Hex } from './project/project-manager.js';
import { MEDIA_ROUTE, MediaGrantSigner, serveProjectMedia } from './media-access.js';
import { MEDIA_BEATS_ROUTE, mediaBeats, serveMediaBeats } from './media-beats.js';
import { AudioAnalysisRefusal } from './media-audio-analysis.js';
import { MEDIA_PEAKS_ROUTE, serveMediaPeaks } from './media-peaks.js';
import {
  REVIEW_ERROR_STATUS,
  TranscriptReviewError,
  TranscriptReviewStore,
  parseReviewEdits,
} from './transcript-review.js';
import {
  AudioExtractionStore,
  MEDIA_AUDIO_FILE_ROUTE,
  MEDIA_AUDIO_ROUTE,
  serveMediaAudio,
  serveMediaAudioFile,
} from './audio-extraction.js';
import {
  MEDIA_STREAMS_ROUTE,
  StreamInventoryError,
  StreamInventoryStore,
  serveMediaStreams,
} from './stream-inventory.js';
import {
  SUBTITLE_ERROR_STATUS,
  SubtitleAcquisitionError,
  TranscriptStore,
  acquireEmbeddedSubtitle,
  acquireExternalSubtitle,
  parseOffset,
  sourceKeyFor,
  transcriptStatus,
  type StoredTranscript,
} from './subtitle-acquisition.js';
import { projectCover, projectDetails } from './project-cover.js';
import { MEDIA_FRAMES_ROUTE, MediaFrameService, serveMediaFrames } from './media-frames.js';
import {
  MEDIA_CONTACT_SHEET_ROUTE,
  MEDIA_PROXY_ROUTE,
  PROXY_SCRUB_SHEET_MIN_DURATION_SECONDS,
  type MediaProxyManager,
  cancelProjectMediaJobsAndWait,
  projectMediaManager,
  replaceProjectMediaManager,
  setMediaCacheProfile,
  serveDerivedFile,
} from './media-proxy.js';
import { MediaExportManager, type ExportJobState, type ExportRange } from './media-export.js';
import { parseCacheProfile } from './media-cache-config.js';
import { readPreviewStorage, writePreviewStorage } from './preview-storage.js';
import { audioKeySuffix } from './playback-audio.js';
import { ProxyPreparations, type ProxyPreparationRequest } from './proxy-preparation.js';
import { LocalTaskSupervisor } from './local-tasks.js';
import { probeFileForImport, projectRateFor, type ProbedFile } from './media-import.js';
import type { SvgRefusal } from './svg-file.js';
import { drawSvgPicture } from './svg-picture.js';
import { receiveUpload } from './media-upload.js';
import { isMusicTrackId, isSoundEffectId } from '@kator/contracts';
import { keepMusicTrack, musicTrackFile } from './music-tracks.js';
import { keepSoundEffect, soundEffectFile } from './sound-effects.js';
import { saveStillFrame } from './still-frame.js';
import { listUploads, recordUploadUse, removeUploads } from './upload-usage.js';
import {
  browseRoots,
  listFolder,
  resolveBrowsable,
  resolveTypedFile,
  type OpenedLibraryProject,
  type ProjectLibrary,
} from './project-library.js';
import type {
  LocalModelsResponse,
  LocalModelUnavailable,
  PreviewStorageSize,
} from '@kator/contracts';
import { CUDA_VOICE_BINARY, CUDA_VOICE_ID, LocalModelManager } from './local-models.js';
import { DiagnosticsStore } from './diagnostics/diagnostics-store.js';
import {
  appendCrashRecord,
  isTelemetryCrashCode,
  projectCrashRecord,
  readCrashCountsForDay,
} from './telemetry/crash-store.js';
import {
  TelemetryClient,
  formatUtcDay,
  isTelemetryLevel,
  isTelemetryLocale,
} from './telemetry/telemetry-client.js';
import { kramaConfigured, managedKrama, resolveKrama } from './krama.js';
import { acquireAsrTranscript, asrModelAvailable } from './asr-acquisition.js';
import { acquireOcrSubtitle, ocrModelAvailable, recognizeOcrSample } from './ocr-acquisition.js';
import {
  AGENT_DUB_SOURCE,
  DUB_TRACK,
  agentDubCommands,
  agentDubSignature,
  linesInRange,
  resolveDubPlacement,
  type DubLine,
} from './dub-placement.js';
import { dubSaved, dubbingScope } from './dubbing-checkpoint.js';
import { DubbingRouteController } from './dubbing-routes.js';

import { detectSilenceIntervals } from './dubbing-mixdown.js';
import { userVoicesUnreadable, listUserVoicePresets } from './user-voices.js';
import { createSessionTranslationProvider, translateTimedCaptions } from './dubbing-translation.js';
import { resolveUserVoiceForSynthesis } from './user-voices.js';
import { resolveBuiltinVoicePreset, listBuiltinVoicePresets } from './voice-presets.js';
import {
  TTS_ERROR_STATUS,
  TtsGenerationError,
  generateEnglishSpeech,
  generateKhmerSpeech,
  speechInventory,
} from './tts-generation.js';
import { resolveStateDir, runtimeDirFor } from './project-launch.js';
import {
  findTemplateClip,
  readShotFiles,
  readTemplateProps,
  readTemplateShot,
  templateClipTiming,
} from './templates/template-clips.js';
import {
  assertLoopbackHost,
  createLoopbackCapabilityToken,
  formatLoopbackHostForUrl,
  isAllowedHostHeader,
  isAllowedOriginHeader,
  redactSensitiveText,
  resolveContainedPath,
  verifyCapabilityToken,
  verifyOpaqueSecret,
} from './security.js';
import {
  CONNECTION_BOOTSTRAP_ROUTES,
  WEB_SECURITY_HEADERS,
  tryServeWebAsset,
} from './web-assets.js';

export {
  assertLoopbackHost,
  createLoopbackCapabilityToken,
  formatLoopbackHostForUrl,
  isAllowedHostHeader,
  isAllowedOriginHeader,
  redactSensitiveText,
  resolveContainedPath,
  verifyCapabilityToken,
  verifyOpaqueSecret,
};
export {
  ProjectManager,
  ServerOperationError,
  sha256Hex,
  type AppliedMutationResult,
  type CrashFaultStage,
  type ProjectOpenResult,
} from './project/project-manager.js';
export { KatorSqliteStore, type StoredJournalDetails } from './store/sqlite-store.js';
export { LocalModelManager } from './local-models.js';
export { ScopedProjectToolRouter } from './agent/tool-router.js';
export {
  MEDIA_GRANT_TTL_SECONDS,
  MediaGrantSigner,
  mediaTypeForPath,
  parseByteRange,
} from './media-access.js';
export {
  FRAMES_CACHE_MARKER,
  MEDIA_FRAMES_ROUTE,
  MediaFrameService,
  MediaFramesError,
  type MediaFrameRequest,
} from './media-frames.js';
export { MockProviderAdapter, type MockScenario } from './agent/mock-adapter.js';
export { CodexCliAdapter } from './agent/codex-adapter.js';
export { ClaudeCliAdapter } from './agent/claude-adapter.js';
export { launcherProviderOptions } from './agent/launcher-providers.js';
export {
  prepareProviderSandbox,
  detectBubblewrapSupport,
  type PreparedProviderSandbox,
  type SandboxLaunchSpec,
} from './agent/sandbox.js';
export {
  PROPOSAL_JSON_SCHEMA,
  assertAuthorizedCliInvocation,
  validateProposalPayload,
} from './agent/cli-runner.js';
export {
  buildScrubbedProviderEnv,
  terminateProcessGroup,
  type OsSandboxMode,
  type ProviderAdapter,
  type ProviderRuntimePolicy,
  type ProviderTurnContext,
  type ProviderTurnResult,
} from './agent/provider-adapter.js';
export { SessionManager, type SessionContinuitySnapshot } from './agent/session-manager.js';
export { UiClientHub, parseUiToolCall, type UiClientHubOptions } from './agent/ui-client-hub.js';
export {
  DiagnosticsStore,
  projectDiagnosticRecord,
  summarizeDiagnosticRecords,
  type DiagnosticEventInput,
  type DiagnosticsStoreOptions,
} from './diagnostics/diagnostics-store.js';
export {
  TelemetryClient,
  bucketArch,
  bucketDurationMs,
  bucketOs,
  bucketRamBytes,
  formatUtcDay,
  isTelemetryLevel,
  isTelemetryLocale,
  readTelemetryChannel,
  resolveTelemetryEnvLock,
  type TelemetryClientOptions,
  type TelemetryFetch,
  type TelemetryHardwareSnapshot,
} from './telemetry/telemetry-client.js';
export {
  appendCrashRecord,
  isTelemetryCrashCode,
  projectCrashRecord,
  readCrashCountsForDay,
  type CrashCountEntry,
  type CrashRecord,
} from './telemetry/crash-store.js';

export interface ServerRuntimeConfig {
  readonly host: string;
  readonly port: number;
  readonly capabilityToken: string;
  readonly allowedOriginsPorts: readonly number[];
  /** Built React assets served read-only by this local server. */
  readonly webRoot?: string | undefined;
  /**
   * Explicit opt-in for the same-origin connection bootstrap. Only the local browser runtime
   * launcher enables it together with webRoot; headless server and agent runtimes keep it off.
   */
  readonly connectionBootstrap?: boolean | undefined;
  /** Secret known only to the native shell for registering explicitly user-selected paths. */
  readonly nativeGrantSecret?: string | undefined;
  /** Key for `kator` commands; it reaches only the routes in command-access.ts. */
  readonly commandKey?: string | undefined;
  /** Key for `kator mcp`; it reaches only the agent routes in command-access.ts. */
  readonly mcpKey?: string | undefined;
}

export interface LocalServerHandle {
  readonly url: string;
  readonly port: number;
  readonly host: string;
  /** The open project; it changes when the editor opens another one. */
  readonly currentRuntime: () => ServerProjectRuntime | undefined;
  /** The open project and those whose agent still works in the background. */
  readonly runtimes: () => readonly ServerProjectRuntime[];
  close: () => Promise<void>;
}

export function createDefaultServerConfig(
  port = 4173,
  capabilityToken = createLoopbackCapabilityToken(),
  allowedOriginsPorts: readonly number[] = [port, 5173],
  webRoot?: string,
  connectionBootstrap = false,
): ServerRuntimeConfig {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid TCP port: ${String(port)}`);
  }
  return {
    host: '127.0.0.1',
    port,
    capabilityToken,
    allowedOriginsPorts,
    ...(webRoot ? { webRoot: path.resolve(webRoot) } : {}),
    ...(connectionBootstrap ? { connectionBootstrap: true } : {}),
  };
}

export function createServerHealthPayload(config: Pick<ServerRuntimeConfig, 'host'>): ServerHealth {
  const bindHost = assertLoopbackHost(config.host);
  createRationalTime('0', 30000, 1001);
  return {
    status: 'ready',
    schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
    bindHost,
    phase: 'phase-0',
  };
}

const TASK_ACTIVITY = {
  asr: 'transcription',
  ocr: 'transcription',
  tts: 'voice',
  separation: 'dubbing',
} as const satisfies Record<LocalTaskKind, ServerActivityKind>;

/** Work that a restart would interrupt. Previews and other derived media are simply rebuilt. */
function runningActivity(
  runtime: ServerProjectRuntime | undefined,
  localModels: LocalModelManager | undefined,
  localTasks: LocalTaskSupervisor | undefined,
): readonly ServerActivityKind[] {
  const active = new Set<ServerActivityKind>();
  if (runtime && mediaExportManagers.get(runtime)?.hasRunningJob()) active.add('export');
  if (runtime?.sessionManager.hasActiveTurn()) active.add('agent');
  if (dubbingController.isRunning()) active.add('dubbing');
  for (const task of localTasks?.list().tasks ?? []) {
    if (['queued', 'running', 'cancelling'].includes(task.state)) {
      active.add(TASK_ACTIVITY[task.kind]);
    }
  }
  if (localModels?.isBusy()) active.add('models');
  return [...active];
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  // A failure after the answer began cannot be reported in it; cutting the connection shows it.
  if (res.headersSent) {
    if (!res.writableEnded) res.destroy();
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  });
  res.end(payload);
}

export interface ServerProjectRuntime {
  readonly projectManager: ProjectManager;
  readonly sessionManager: SessionManager;
  readonly mediaGrantSigner?: MediaGrantSigner | undefined;
}

const MAX_BODY_BYTES = 1024 * 1024;

function assertServerOpen(isClosing?: () => boolean): void {
  if (isClosing?.()) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Kator is shutting down.', 503);
  }
}

function readJsonBody(
  req: IncomingMessage,
  shutdownSignal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (shutdownSignal?.aborted) {
    return Promise.reject(
      new ServerOperationError('UNSUPPORTED_MUTATION', 'Kator is shutting down.', 503),
    );
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      shutdownSignal?.removeEventListener('abort', onShutdown);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onData = (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        fail(
          new ServerOperationError('UNSUPPORTED_MUTATION', 'Request body exceeds 1 MiB limit', 413),
        );
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(
            new ServerOperationError('UNSUPPORTED_MUTATION', 'JSON object body required', 400),
          );
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new ServerOperationError('UNSUPPORTED_MUTATION', 'Malformed JSON body', 400));
      }
    };

    const onError = (err: unknown) => {
      fail(err);
    };

    const onAborted = () => {
      fail(new ServerOperationError('UNSUPPORTED_MUTATION', 'Request aborted by client', 400));
    };

    const onShutdown = () => {
      fail(new ServerOperationError('UNSUPPORTED_MUTATION', 'Kator is shutting down.', 503));
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    shutdownSignal?.addEventListener('abort', onShutdown, { once: true });
  });
}

// One grant signing key per runtime, created on first use and never persisted.
const mediaSigners = new WeakMap<ServerProjectRuntime, MediaGrantSigner>();
const outsideAgents = new WeakMap<ServerProjectRuntime, OutsideAgents>();

function outsideAgentsFor(runtime: ServerProjectRuntime): OutsideAgents {
  let agents = outsideAgents.get(runtime);
  if (!agents) {
    agents = new OutsideAgents(runtime.sessionManager);
    outsideAgents.set(runtime, agents);
  }
  return agents;
}

/** The editor's view of the agents connected through `kator mcp`. */
async function handleOutsideAgentsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  runtime: ServerProjectRuntime | undefined,
): Promise<void> {
  const agents = runtime ? outsideAgentsFor(runtime) : undefined;
  const disconnect = /^\/api\/agents\/([A-Za-z0-9-]{1,64})\/disconnect$/.exec(url.pathname);
  if (disconnect?.[1] && req.method === 'POST') {
    agents?.disconnect(disconnect[1]);
  } else if (url.pathname !== '/api/agents' || req.method !== 'GET') {
    writeJson(res, 404, { error: 'NOT_FOUND' });
    return;
  }
  writeJson(res, 200, {
    command: mcpCommandLine(),
    agents: agents?.list() ?? [],
    changes: agents?.changes ?? 0,
  } satisfies OutsideAgentsResponse);
}
const mediaExportManagers = new WeakMap<ServerProjectRuntime, MediaExportManager>();

function mediaSignerFor(runtime: ServerProjectRuntime): MediaGrantSigner {
  let signer = mediaSigners.get(runtime);
  if (!signer) {
    signer = runtime.mediaGrantSigner ?? new MediaGrantSigner();
    mediaSigners.set(runtime, signer);
  }
  return signer;
}

function proxyManagerFor(runtime: ServerProjectRuntime, projectId: string): MediaProxyManager {
  return projectMediaManager(runtime.projectManager, projectId);
}

// One proxy-preparation lifecycle per proxy manager: duplicate requests join one build, and the
// editor reads its state instead of waiting on a request.
/** How long a proxy request waits for a build that finishes quickly before it reports its state. */
const PROXY_QUICK_WAIT_MS = 1_500;

const proxyPreparationsByManager = new WeakMap<MediaProxyManager, ProxyPreparations>();

function proxyPreparationsFor(manager: MediaProxyManager): ProxyPreparations {
  let preparations = proxyPreparationsByManager.get(manager);
  if (!preparations) {
    preparations = new ProxyPreparations(manager);
    proxyPreparationsByManager.set(manager, preparations);
  }
  return preparations;
}

/**
 * What a preview proxy of this asset is built from. The audio is the one the asset plays
 * (ADR-M1-02), so a Matroska original whose audio is not chosen yet throws `AudioSelectionError`
 * here, for the status, prepare and serve paths alike.
 */
async function proxyRequestFor(
  runtime: ServerProjectRuntime,
  asset: MediaAssetRecord,
): Promise<ProxyPreparationRequest> {
  const audio = await resolvePlaybackAudio(asset, streamInventoryFor(runtime));
  const fps =
    asset.duration && asset.duration.rateDenominator > 0
      ? asset.duration.rateNumerator / asset.duration.rateDenominator
      : 30;
  const durationSeconds =
    asset.duration && asset.duration.rateNumerator > 0
      ? (Number(asset.duration.ticks) * asset.duration.rateDenominator) /
        asset.duration.rateNumerator
      : undefined;
  return {
    key: `${asset.assetId}:${audioKeySuffix(audio)}`,
    sourcePath: asset.locator,
    fingerprint: asset.sha256,
    fps,
    audio,
    durationHintSeconds:
      durationSeconds !== undefined && Number.isFinite(durationSeconds)
        ? durationSeconds
        : undefined,
  };
}

/**
 * The audio choice a status belongs to, in the form the editor's proxy URL carries (`audio=`): the
 * stream index, or `unset`. The editor ignores a status for another choice, so a build for the
 * previous audio track is never taken for the new one.
 */
function proxyAudioKey(request: ProxyPreparationRequest): string {
  return request.audio?.kind === 'stream' ? String(request.audio.streamIndex) : 'unset';
}

/** Prepare, status and cancel for one asset's preview proxy. Token-protected, not agent tools. */
async function handleProxyPreparation(
  req: IncomingMessage,
  res: ServerResponse,
  subPath: string,
  runtime: ServerProjectRuntime,
  url: URL,
): Promise<void> {
  const projectId = runtime.projectManager.readState().metadata.projectId;
  let assetId: string;
  if (req.method === 'GET') {
    assetId = url.searchParams.get('assetId') ?? '';
  } else {
    const body = await readJsonBody(req);
    assetId = typeof body['assetId'] === 'string' ? body['assetId'] : '';
  }
  const asset = runtime.projectManager
    .readState()
    .metadata.assets.find((item) => item.assetId === assetId);
  if (!asset) {
    throw new ServerOperationError('MISSING_ASSET', 'Unknown media', 404);
  }
  try {
    const request = await proxyRequestFor(runtime, asset);
    const preparations = proxyPreparationsFor(proxyManagerFor(runtime, projectId));
    const status =
      subPath === '/proxy-prepare'
        ? preparations.prepare(request)
        : subPath === '/proxy-cancel'
          ? preparations.cancel(request)
          : preparations.status(request);
    writeJson(res, 200, { assetId, ...status, audio: proxyAudioKey(request) });
  } catch (error) {
    if (error instanceof AudioSelectionError) {
      writeJson(res, 409, { error: error.code, candidates: error.candidates });
      return;
    }
    throw error;
  }
}

// One preview-frame service per runtime. Frames are cached under the machine-local runtime
// directory; if that directory were ever inside the project folder (a Git repository), frames are
// made without a disk cache rather than written there.
const mediaFrameServices = new WeakMap<ServerProjectRuntime, MediaFrameService>();

function mediaFramesFor(runtime: ServerProjectRuntime): MediaFrameService {
  let service = mediaFrameServices.get(runtime);
  if (!service) {
    const { projectDir, runtimeDir } = runtime.projectManager;
    const cacheDir = path.join(runtimeDir, 'derived', 'frames');
    const relative = path.relative(path.resolve(projectDir), cacheDir);
    const insideProject = !relative.startsWith('..') && !path.isAbsolute(relative);
    service = new MediaFrameService({ cacheDir: insideProject ? null : cacheDir });
    mediaFrameServices.set(runtime, service);
  }
  return service;
}

// Pictures of recent projects belong to the library, because those projects are not open.
const coverFrameServices = new WeakMap<ProjectLibrary, MediaFrameService>();

function coverFramesFor(library: ProjectLibrary): MediaFrameService {
  let service = coverFrameServices.get(library);
  if (!service) {
    service = new MediaFrameService({ cacheDir: library.coversDir });
    coverFrameServices.set(library, service);
  }
  return service;
}

// One stream-inventory store per runtime, cached beside the frames. Inside a project folder (a Git
// repository) inventories are probed without a disk cache rather than written there.
const streamInventoryStores = new WeakMap<ServerProjectRuntime, StreamInventoryStore>();

function streamInventoryFor(runtime: ServerProjectRuntime): StreamInventoryStore {
  let store = streamInventoryStores.get(runtime);
  if (!store) {
    const { projectDir, runtimeDir } = runtime.projectManager;
    const cacheDir = path.join(runtimeDir, 'derived', 'streams');
    const relative = path.relative(path.resolve(projectDir), cacheDir);
    const insideProject = !relative.startsWith('..') && !path.isAbsolute(relative);
    store = new StreamInventoryStore({ cacheDir: insideProject ? null : cacheDir });
    streamInventoryStores.set(runtime, store);
  }
  return store;
}

const transcriptReviewStores = new WeakMap<ServerProjectRuntime, TranscriptReviewStore>();

// Review overlays are user work: a durable store beside the runtime database, never under the
// `derived` caches that cleanup may empty.
function transcriptReviewFor(runtime: ServerProjectRuntime): TranscriptReviewStore {
  let store = transcriptReviewStores.get(runtime);
  if (!store) {
    store = new TranscriptReviewStore({
      dir: path.join(runtime.projectManager.runtimeDir, 'review'),
    });
    transcriptReviewStores.set(runtime, store);
  }
  return store;
}

const audioExtractionStores = new WeakMap<ServerProjectRuntime, AudioExtractionStore>();

function audioExtractionFor(runtime: ServerProjectRuntime): AudioExtractionStore {
  let store = audioExtractionStores.get(runtime);
  if (!store) {
    const { projectDir, runtimeDir } = runtime.projectManager;
    const runtimeCache = path.join(runtimeDir, 'derived', 'audio');
    const relative = path.relative(path.resolve(projectDir), runtimeCache);
    const insideProject = !relative.startsWith('..') && !path.isAbsolute(relative);
    // Extracted audio is private, rebuildable and large: never inside the project folder.
    // Scope the fallback by sanitized projectId and real projectDir hash so even copied projects
    // with the same projectId keep independent leases, evictions, and temp sweeps.
    const cacheDir = insideProject
      ? path.join(
          runtimeDirFor(
            path.join(os.tmpdir(), 'kator-derived-cache'),
            runtime.projectManager.readState().metadata.projectId.replace(/[^A-Za-z0-9._-]/g, '_'),
            projectDir,
          ),
          'audio',
        )
      : runtimeCache;
    store = new AudioExtractionStore({ cacheDir, inventory: streamInventoryFor(runtime) });
    audioExtractionStores.set(runtime, store);
  }
  return store;
}

// Acquired source transcripts are rebuildable derived data, kept beside the other derived caches.
// Review overlays are user work and are stored elsewhere (M1-E).
const transcriptStores = new WeakMap<ServerProjectRuntime, TranscriptStore>();

function transcriptStoreFor(runtime: ServerProjectRuntime): TranscriptStore {
  let store = transcriptStores.get(runtime);
  if (!store) {
    const { projectDir, runtimeDir } = runtime.projectManager;
    const cacheDir = path.join(runtimeDir, 'derived', 'transcripts');
    const relative = path.relative(path.resolve(projectDir), cacheDir);
    const insideProject = !relative.startsWith('..') && !path.isAbsolute(relative);
    store = new TranscriptStore({
      cacheDir: insideProject ? null : cacheDir,
      // Next to the review overlay: a transcript someone has corrected is kept with their work.
      pinnedDir: path.join(runtimeDir, 'review', 'acquired'),
    });
    transcriptStores.set(runtime, store);
  }
  return store;
}

function transcriptSummary(stored: StoredTranscript, status: string) {
  const { transcript } = stored;
  return {
    transcriptId: transcript.transcriptId,
    assetId: transcript.asset.assetId,
    origin:
      transcript.origin.kind === 'external-file'
        ? {
            kind: 'external-file',
            format: transcript.origin.format,
            sourceName: path.basename(stored.locator ?? ''),
          }
        : transcript.origin.kind === 'embedded'
          ? {
              kind: 'embedded',
              streamIndex: transcript.origin.streamIndex,
              codecName: transcript.origin.codecName,
            }
          : transcript.origin.kind === 'asr'
            ? {
                kind: 'asr',
                engine: transcript.origin.engine,
                mode: transcript.origin.mode,
                modelId: transcript.origin.model.id,
              }
            : { kind: 'ocr', engine: transcript.origin.engine },
    language: transcript.language,
    cueCount: transcript.cues.length,
    dropped: transcript.report.dropped,
    supersedes: transcript.supersedes,
    status,
    acquiredAt: stored.acquiredAt,
  };
}

/** Methods the browser may use from an allowed origin. PUT/PATCH/DELETE support review and dubbing edits. */
const CORS_ALLOWED_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';

/** Reads and writes a transcript's review overlay with optimistic versions. */
async function handleTranscriptReview(
  req: IncomingMessage,
  res: ServerResponse,
  input: {
    readonly stored: StoredTranscript | null;
    readonly status: (stored: StoredTranscript) => string;
    readonly review: TranscriptReviewStore;
    /** Keeps the acquired transcript durably before a review that refers to it is stored. */
    readonly pin: (transcriptId: string) => boolean;
  },
): Promise<void> {
  const fail = (code: TranscriptReviewErrorCode, currentVersion: number | null = null) =>
    writeJson(res, REVIEW_ERROR_STATUS[code], {
      error: code,
      ...(currentVersion === null ? {} : { currentVersion }),
    });
  const { stored } = input;
  if (!stored) {
    fail('REVIEW_TRANSCRIPT_NOT_FOUND');
    return;
  }
  try {
    if (req.method === 'GET') {
      writeJson(res, 200, {
        review: input.review.get(stored.transcript),
        status: input.status(stored),
      });
      return;
    }
    if (req.method !== 'PUT') {
      writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }
    const body = await readJsonBody(req);
    const edits = parseReviewEdits(body['edits']);
    const expectedVersion = body['expectedVersion'];
    if (typeof expectedVersion !== 'number') throw new TranscriptReviewError('REVIEW_INVALID');
    // A transcript whose asset or file changed is read-only until it is acquired again.
    if (input.status(stored) !== 'current')
      throw new TranscriptReviewError('REVIEW_TRANSCRIPT_STALE');
    if (edits.length > 0 && !input.pin(stored.transcript.transcriptId))
      throw new TranscriptReviewError('REVIEW_STORAGE_UNAVAILABLE');
    writeJson(res, 200, {
      review: input.review.update(stored.transcript, expectedVersion, edits),
      status: 'current',
    });
  } catch (error) {
    if (error instanceof TranscriptReviewError) {
      fail(error.code, error.currentVersion);
      return;
    }
    throw error;
  }
}

/** Resolves one registered video's OCR frame size and duration from the stream inventory. */
async function ocrVideoTargetFor(
  runtime: ServerProjectRuntime,
  asset: MediaAssetRecord,
): Promise<{
  readonly durationSeconds: number | null;
  readonly width: number;
  readonly height: number;
}> {
  let video: {
    readonly displayWidth: number | null;
    readonly codedWidth: number | null;
    readonly displayHeight: number | null;
    readonly codedHeight: number | null;
  } | null = null;
  try {
    const inventory = await streamInventoryFor(runtime).get(asset);
    video =
      inventory.streams.find((stream) => stream.codecType === 'video' && stream.video)?.video ??
      null;
  } catch (error) {
    if (error instanceof StreamInventoryError) {
      throw new SubtitleAcquisitionError('OCR_SOURCE_UNSUPPORTED');
    }
    throw error;
  }
  const rawWidth = video?.displayWidth ?? video?.codedWidth ?? null;
  const rawHeight = video?.displayHeight ?? video?.codedHeight ?? null;
  if (rawWidth === null || rawHeight === null) {
    throw new SubtitleAcquisitionError('OCR_SOURCE_UNSUPPORTED');
  }
  const width = Math.floor(rawWidth / 2) * 2;
  const height = Math.floor(rawHeight / 2) * 2;
  if (width < 16 || height < 16 || width > 8192 || height > 8192) {
    throw new SubtitleAcquisitionError('OCR_SOURCE_UNSUPPORTED');
  }
  return { durationSeconds: rationalTimeToSeconds(asset.duration), width, height };
}

/** Lists, reads and acquires source transcripts. Not an agent tool; behind the capability token. */
async function handleTranscripts(
  req: IncomingMessage,
  res: ServerResponse,
  subPath: string,
  runtime: ServerProjectRuntime,
  roots: readonly string[],
  localModels?: LocalModelManager,
  localTasks?: LocalTaskSupervisor,
): Promise<void> {
  const store = transcriptStoreFor(runtime);
  const { assets } = runtime.projectManager.readState().metadata;
  if (subPath === '/transcripts' && req.method === 'GET') {
    writeJson(res, 200, {
      transcripts: store
        .list()
        .map((stored) => transcriptSummary(stored, transcriptStatus(stored, assets))),
    });
    return;
  }
  if (subPath === '/transcripts/sources' && req.method === 'GET') {
    // The subtitle tracks inside one registered video, for choosing which to acquire.
    const assetId = new URL(req.url ?? '/', 'http://kator.invalid').searchParams.get('assetId');
    const asset = assets.find((item) => item.assetId === assetId);
    if (!asset) {
      writeJson(res, 404, { error: 'ASSET_NOT_FOUND' });
      return;
    }
    try {
      const inventory = await streamInventoryFor(runtime).get(asset);
      writeJson(res, 200, {
        streams: inventory.streams
          .filter((stream) => stream.codecType === 'subtitle')
          .map((stream) => ({
            index: stream.index,
            codecName: stream.codecName,
            language: stream.language,
            supported: stream.subtitle?.supported ?? false,
            class: stream.subtitle?.class ?? 'unknown',
            default: stream.dispositions.includes('default'),
            forced: stream.dispositions.includes('forced'),
          })),
      });
    } catch (error) {
      if (error instanceof StreamInventoryError) {
        writeJson(res, 422, { error: 'SUBTITLE_STREAM_NOT_FOUND', reason: error.code });
        return;
      }
      throw error;
    }
    return;
  }
  if (subPath === '/transcripts/ocr-sample' && req.method === 'POST') {
    const body = await readJsonBody(req);
    try {
      if (!localModels || !localTasks) {
        throw new SubtitleAcquisitionError('OCR_WORKER_UNAVAILABLE');
      }
      const asset = assets.find((item) => item.assetId === body['assetId']);
      if (!asset) throw new SubtitleAcquisitionError('ASSET_NOT_FOUND');
      const target = await ocrVideoTargetFor(runtime, asset);
      const rawAtMs = body['atMs'] === undefined ? 0 : body['atMs'];
      if (typeof rawAtMs !== 'number') {
        throw new SubtitleAcquisitionError('OCR_SAMPLE_TIME_INVALID');
      }
      const sample = await recognizeOcrSample({
        asset,
        durationSeconds: target.durationSeconds,
        width: target.width,
        height: target.height,
        atMs: rawAtMs,
        region: body['region'],
        language: body['language'],
        models: localModels,
        tasks: localTasks,
      });
      writeJson(res, 200, sample);
      return;
    } catch (error) {
      if (error instanceof SubtitleAcquisitionError) {
        writeJson(res, SUBTITLE_ERROR_STATUS[error.code], { error: error.code });
        return;
      }
      if (error instanceof StreamInventoryError) {
        writeJson(res, 422, { error: 'SUBTITLE_STREAM_NOT_FOUND', reason: error.code });
        return;
      }
      throw error;
    }
  }
  const reviewMatch = /^\/transcripts\/([A-Za-z0-9-]{1,64})\/review$/.exec(subPath);
  if (reviewMatch?.[1]) {
    await handleTranscriptReview(req, res, {
      stored: store.get(reviewMatch[1]),
      status: (stored) => transcriptStatus(stored, assets),
      review: transcriptReviewFor(runtime),
      pin: (transcriptId) => store.pin(transcriptId),
    });
    return;
  }
  const idMatch = /^\/transcripts\/([A-Za-z0-9-]{1,64})$/.exec(subPath);
  if (idMatch?.[1] && req.method === 'DELETE') {
    const id = idMatch[1];
    if (!store.get(id)) {
      writeJson(res, 404, { error: 'NOT_FOUND' });
      return;
    }
    try {
      store.remove(id);
      transcriptReviewFor(runtime).remove(id);
    } catch {
      writeJson(res, 503, { error: 'TRANSCRIPT_STORAGE_UNAVAILABLE' });
      return;
    }
    writeJson(res, 200, {
      transcripts: store
        .list()
        .map((stored) => transcriptSummary(stored, transcriptStatus(stored, assets))),
    });
    return;
  }
  if (idMatch?.[1] && req.method === 'GET') {
    const stored = store.get(idMatch[1]);
    if (!stored) {
      writeJson(res, 404, { error: 'NOT_FOUND' });
      return;
    }
    writeJson(res, 200, {
      transcript: stored.transcript,
      status: transcriptStatus(stored, assets),
      acquiredAt: stored.acquiredAt,
    });
    return;
  }
  if (subPath !== '/transcripts' || req.method !== 'POST') {
    writeJson(res, 404, { error: 'NOT_FOUND' });
    return;
  }
  const body = await readJsonBody(req);
  const source = body['source'];
  const sourceRecord =
    source && typeof source === 'object' && !Array.isArray(source)
      ? (source as Record<string, unknown>)
      : null;
  try {
    const asset = assets.find((item) => item.assetId === body['assetId']);
    if (!asset) throw new SubtitleAcquisitionError('ASSET_NOT_FOUND');
    if (sourceRecord?.['kind'] === 'external-file' && typeof sourceRecord['path'] === 'string') {
      // The same authorized folders as import; the file is read once and never changed.
      const filePath = resolveBrowsable(sourceRecord['path'], roots);
      const offset = parseOffset(sourceRecord['offset']);
      const { transcript, locator } = await acquireExternalSubtitle({
        asset,
        filePath,
        offset,
        language: sourceRecord['language'],
      });
      const stored = store.put({
        transcript,
        locator,
        sourceKey: sourceKeyFor(transcript.origin, locator),
      });
      writeJson(res, 200, { transcript: stored.transcript, status: 'current' });
      return;
    }
    if (
      sourceRecord?.['kind'] === 'embedded' &&
      Number.isSafeInteger(sourceRecord['streamIndex'])
    ) {
      const inventory = await streamInventoryFor(runtime).get(asset);
      const { transcript } = await acquireEmbeddedSubtitle({
        asset,
        inventory,
        streamIndex: sourceRecord['streamIndex'] as number,
      });
      const stored = store.put({
        transcript,
        locator: null,
        sourceKey: sourceKeyFor(transcript.origin, null),
      });
      writeJson(res, 200, { transcript: stored.transcript, status: 'current' });
      return;
    }
    if (sourceRecord?.['kind'] === 'ocr') {
      if (!localModels || !localTasks) {
        throw new SubtitleAcquisitionError('OCR_WORKER_UNAVAILABLE');
      }
      const target = await ocrVideoTargetFor(runtime, asset);
      let saved: SourceTranscript | null = null;
      const { transcript } = await acquireOcrSubtitle({
        asset,
        durationSeconds: target.durationSeconds,
        width: target.width,
        height: target.height,
        region: sourceRecord['region'],
        language: sourceRecord['language'],
        models: localModels,
        tasks: localTasks,
        commit: (candidate) => {
          const stored = store.put({
            transcript: candidate,
            locator: null,
            sourceKey: sourceKeyFor(candidate.origin, null),
          });
          saved = stored.transcript;
          return stored.transcript;
        },
      });
      writeJson(res, 200, { transcript: saved ?? transcript, status: 'current' });
      return;
    }
    if (sourceRecord?.['kind'] === 'asr') {
      if (!localModels || !localTasks) {
        throw new SubtitleAcquisitionError('ASR_WORKER_UNAVAILABLE');
      }
      let saved: SourceTranscript | null = null;
      const { transcript } = await acquireAsrTranscript({
        asset,
        durationSeconds: rationalTimeToSeconds(asset.duration),
        mode: sourceRecord['mode'],
        language: sourceRecord['language'],
        range: sourceRecord['range'],
        models: localModels,
        tasks: localTasks,
        commit: (candidate) => {
          const stored = store.put({
            transcript: candidate,
            locator: null,
            sourceKey: sourceKeyFor(candidate.origin, null),
          });
          saved = stored.transcript;
          return stored.transcript;
        },
      });
      writeJson(res, 200, { transcript: saved ?? transcript, status: 'current' });
      return;
    }
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'Choose a subtitle file, an embedded track, burned-in subtitles or speech transcription',
      400,
    );
  } catch (error) {
    if (error instanceof SubtitleAcquisitionError) {
      writeJson(res, SUBTITLE_ERROR_STATUS[error.code], {
        error: error.code,
        ...(error.codecName ? { codecName: error.codecName } : {}),
      });
      return;
    }
    if (error instanceof StreamInventoryError) {
      writeJson(res, 422, { error: 'SUBTITLE_STREAM_NOT_FOUND', reason: error.code });
      return;
    }
    throw error;
  }
}

/** Where a project's exports go unless the person picks a folder. */
function exportDirectoryFor(runtime: ServerProjectRuntime, library?: ProjectLibrary): string {
  return library?.exportsDir ?? path.join(runtime.projectManager.runtimeDir, 'exports');
}

function exportManagerFor(
  runtime: ServerProjectRuntime,
  library: ProjectLibrary | undefined,
): MediaExportManager {
  let manager = mediaExportManagers.get(runtime);
  if (!manager) {
    manager = new MediaExportManager({
      projectDir: runtime.projectManager.projectDir,
      exportDir: exportDirectoryFor(runtime, library),
      media: proxyManagerFor(runtime, runtime.projectManager.readState().metadata.projectId),
      onDiagnostic: (event) => {
        runtime.sessionManager.diagnostics.record(event);
      },
    });
    mediaExportManagers.set(runtime, manager);
  }
  return manager;
}

function decodeRouteSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Invalid URL path encoding', 400);
  }
}

/** Answers with a picture that is drawn on demand, and stops drawing when nobody waits for it. */
async function serveDrawnPng(
  res: ServerResponse,
  failure: string,
  draw: (signal: AbortSignal) => Promise<{ readonly imagePath: string }>,
): Promise<void> {
  const aborter = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) aborter.abort();
  };
  res.once('close', onClose);
  let imagePath: string;
  try {
    ({ imagePath } = await draw(aborter.signal));
  } catch (err) {
    if (aborter.signal.aborted || res.writableEnded || res.destroyed) return;
    const code = err instanceof Error ? err.message : '';
    writeJson(res, 503, { error: /^[A-Z_]{1,64}$/.test(code) ? code : failure });
    return;
  } finally {
    res.off('close', onClose);
  }
  if (aborter.signal.aborted || res.writableEnded || res.destroyed) return;
  const png = fs.readFileSync(imagePath);
  res.writeHead(200, {
    'content-type': 'image/png',
    'content-length': String(png.length),
    'cache-control': 'no-store',
  });
  res.end(png);
}

async function serveTemplatePng(
  res: ServerResponse,
  manager: MediaProxyManager,
  shot: TemplateShot,
  durationSec: number,
  doc: ParsedFilmDocument,
  part: string | null,
): Promise<void> {
  let imagePath: string;
  let sheet: TitleEntranceSheet | undefined;
  try {
    const title = {
      templateId: shot.templateId,
      props: shot.props,
      width: doc.width,
      height: doc.height,
      durationSeconds: durationSec,
      fps: doc.timebase.rateNumerator / doc.timebase.rateDenominator,
    };
    sheet = templateEntrance(title)?.sheet;
    if (part === 'entrance') {
      const drawn = await manager.ensureTitleEntranceSheet(title);
      if (!drawn) {
        writeJson(res, 404, { error: 'TEMPLATE_NOT_FOUND' });
        return;
      }
      ({ imagePath } = drawn);
    } else {
      ({ imagePath } = await manager.ensureTemplateRaster({ ...title, version: shot.version }));
    }
  } catch (err) {
    if (err instanceof CoreValidationError) {
      writeJson(res, 422, { error: err.code, message: err.message });
    } else {
      const code = err instanceof Error ? err.message : '';
      writeJson(res, code === 'TEMPLATE_SHOT_MISSING' ? 404 : 503, {
        error: /^[A-Z_]{1,64}$/.test(code) ? code : 'TEMPLATE_RENDER_FAILED',
      });
    }
    return;
  }
  const release = manager.acquireLease(imagePath);
  try {
    const body = fs.readFileSync(imagePath);
    res.writeHead(200, {
      'content-type': 'image/png',
      'content-length': String(body.length),
      'cache-control': 'no-store',
      'x-kator-template-duration': String(durationSec),
      ...(shot.props.motion ? { 'x-kator-template-motion': shot.props.motion } : {}),
      // The preview then asks for `part=entrance`, laid out as this says.
      ...(sheet ? { 'x-kator-title-entrance': JSON.stringify(sheet) } : {}),
    });
    res.end(body);
  } finally {
    release();
  }
}

/** Opens another project in this server, replacing the current one. */
export interface ProjectSwitcher {
  readonly providers?: (() => LibraryProviders) | undefined;
  readonly library: ProjectLibrary;
  readonly current: () => ServerProjectRuntime | undefined;
  readonly activate: (opened: OpenedLibraryProject) => Promise<void>;
  /** Projects left while their agent was working; it goes on until its turn ends. */
  readonly background: () => readonly BackgroundAgent[];
  readonly backgroundRuntime: (projectDir: string) => ServerProjectRuntime | undefined;
  /** Shows a project whose agent still works. Null when it is not in the background. */
  readonly resume: (projectDir: string) => Promise<ServerProjectRuntime | null>;
  /** True once server shutdown has started; new switches and turns are rejected. */
  readonly isClosing?: () => boolean;
  /** Aborted synchronously when server shutdown starts. */
  readonly shutdownSignal?: AbortSignal | undefined;
}

const MAX_IMPORT_FILES = 200;

/** Progress of the import in flight, so the editor can show which file is being read. */
const importProgress = new WeakMap<ProjectManager, { done: number; total: number; name: string }>();

async function handleLibraryRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  switcher: ProjectSwitcher,
): Promise<void> {
  const { library } = switcher;
  if (url.pathname === '/api/library' && req.method === 'GET') {
    const current = switcher.current();
    const metadata = current?.projectManager.readState().metadata;
    // The recent list has resolved paths. A project given on the command line is not in it.
    const projectPath = current ? fs.realpathSync(current.projectManager.projectDir) : null;
    const recent = library.recent();
    if (metadata && projectPath && !recent.some((project) => project.path === projectPath)) {
      const openedAt = new Date().toISOString();
      recent.unshift({ name: metadata.name, path: projectPath, openedAt, available: true });
    }
    writeJson(res, 200, {
      ...(current
        ? {
            availableProviders: current.sessionManager.availableProviders(),
            providerCatalog: current.sessionManager.getProviderCatalog(),
          }
        : (switcher.providers?.() ?? { availableProviders: [], providerCatalog: [] })),
      projectId: metadata?.projectId ?? null,
      projectPath,
      backgroundAgents: switcher.background(),
      projectsDir: library.projectsDir,
      projects: await Promise.all(
        recent.map(async (project) => ({
          ...project,
          ...(project.available ? await projectDetails(project.path) : null),
        })),
      ),
      recentDamaged: library.recentDamaged(),
    });
    return;
  }
  if (url.pathname === '/api/library/cover' && req.method === 'GET') {
    const projectPath = url.searchParams.get('path') ?? '';
    const current = switcher.current()?.projectManager.projectDir;
    const listed =
      library.isRecent(projectPath) || (current && fs.realpathSync(current) === projectPath);
    const cover = listed ? await projectCover(projectPath, coverFramesFor(library)) : null;
    if (cover) writeJson(res, 200, cover);
    else writeJson(res, 404, { error: 'NOT_FOUND' });
    return;
  }
  if (url.pathname === '/api/library/thumb' && req.method === 'GET') {
    const filePath = url.searchParams.get('path') ?? '';
    let realPath: string;
    try {
      realPath = fs.realpathSync(filePath);
    } catch {
      writeJson(res, 404, { error: 'NOT_FOUND' });
      return;
    }
    const allowed = library.roots.some((root) => {
      try {
        const realRoot = fs.realpathSync(root);
        const rel = path.relative(realRoot, realPath);
        return !rel.startsWith('..') && !path.isAbsolute(rel);
      } catch {
        return false;
      }
    });
    if (!allowed) {
      writeJson(res, 403, { error: 'PERMISSION_DENIED' });
      return;
    }
    const ext = path.extname(realPath).toLowerCase();
    const mimeByExt: Record<string, string> = {
      '.mp4': 'video/mp4',
      '.m4v': 'video/mp4',
      '.mov': 'video/quicktime',
      '.webm': 'video/webm',
      '.mkv': 'video/x-matroska',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
    };
    const mediaType = mimeByExt[ext];
    if (!mediaType) {
      writeJson(res, 404, { error: 'NOT_FOUND' });
      return;
    }
    try {
      const jpeg = await coverFramesFor(library).get(
        {
          assetId: `thumb-${path.basename(realPath)}`,
          aliasPath: path.basename(realPath),
          locator: realPath,
          sha256: realPath,
          duration: { value: 1, scale: 1 },
        } as unknown as Parameters<MediaFrameService['get']>[0],
        { kind: 'thumbnail' },
      );
      writeJson(res, 200, { image: `data:image/jpeg;base64,${jpeg.toString('base64')}` });
    } catch {
      writeJson(res, 200, { image: null });
    }
    return;
  }
  if (url.pathname === '/api/library/files' && req.method === 'GET') {
    const files = url.searchParams.get('files') === 'subtitle' ? 'subtitle' : 'media';
    await library.refreshDrives();
    writeJson(res, 200, listFolder(url.searchParams.get('dir'), library.roots, files));
    return;
  }
  const change = /^\/api\/library\/(rename|duplicate|remove|delete)$/.exec(url.pathname)?.[1];
  if (change && req.method === 'POST') {
    const body = await readJsonBody(req);
    const projectDir = typeof body['path'] === 'string' ? body['path'] : '';
    const name = typeof body['name'] === 'string' ? body['name'] : '';
    const current = switcher.current()?.projectManager;
    const open =
      current && fs.realpathSync(current.projectDir) === projectDir ? current : undefined;
    if (!open && !library.isRecent(projectDir)) {
      throw new ServerOperationError('MISSING_ASSET', 'That project is not in the list', 404);
    }
    const background = switcher.backgroundRuntime(projectDir);
    if (background && change !== 'duplicate') {
      throw new ServerOperationError(
        'PROJECT_IN_USE',
        'The agent is still working in this project. Wait until it is done, or open the project and stop it.',
        409,
      );
    }
    if (change === 'rename') {
      const baseRevision = body['baseRevision'];
      if (open && typeof baseRevision !== 'string') {
        throw new ServerOperationError('STALE_REVISION', 'The project changed; try again', 409);
      }
      const result = await library.rename({
        projectDir,
        name,
        open,
        ...(open ? { baseRevision: baseRevision as string } : {}),
      });
      // Only the editor that has it open needs the new state.
      writeJson(res, 200, { result: open ? result : null });
    } else if (change === 'duplicate') {
      writeJson(
        res,
        200,
        await library.duplicate({
          projectDir,
          name,
          open: open ?? background?.projectManager,
        }),
      );
    } else if (change === 'delete') {
      if (open) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'Open another project before deleting this one',
          409,
        );
      }
      library.delete(projectDir);
      writeJson(res, 200, {});
    } else {
      if (open) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'Open another project before removing this one from the list',
          409,
        );
      }
      library.forget(projectDir);
      writeJson(res, 200, {});
    }
    return;
  }
  const action = /^\/api\/library\/(create|open)$/.exec(url.pathname)?.[1];
  if (action && req.method === 'POST') {
    assertServerOpen(switcher.isClosing);
    const body = await readJsonBody(req, switcher.shutdownSignal);
    assertServerOpen(switcher.isClosing);
    const running = switcher.current();
    if (running && mediaExportManagers.get(running)?.hasRunningJob()) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Wait for the export to finish, or cancel it, before changing projects',
        409,
      );
    }
    if (
      action === 'open' &&
      running &&
      typeof body['path'] === 'string' &&
      fs.existsSync(body['path']) &&
      fs.realpathSync(body['path']) === running.projectManager.projectDir
    ) {
      writeJson(res, 200, { projectId: running.projectManager.readState().metadata.projectId });
      return;
    }
    if (action === 'open' && typeof body['path'] === 'string' && fs.existsSync(body['path'])) {
      const resumed = await switcher.resume(fs.realpathSync(body['path']));
      if (resumed) {
        const { metadata } = resumed.projectManager.readState();
        library.remember(resumed.projectManager.projectDir, metadata.name);
        writeJson(res, 200, { projectId: metadata.projectId });
        return;
      }
    }
    assertServerOpen(switcher.isClosing);
    const opened =
      action === 'open'
        ? library.open(typeof body['path'] === 'string' ? body['path'] : '')
        : library.create({
            name: typeof body['name'] === 'string' ? body['name'] : '',
            width: Number(body['width'] ?? 1080),
            height: Number(body['height'] ?? 1920),
          });
    await switcher.activate(opened);
    writeJson(res, 200, { projectId: opened.metadata.projectId });
    return;
  }
  writeJson(res, 404, { error: 'NOT_FOUND' });
}

/** Adds a signed download link to a finished export. */
function exportJobResponse(
  runtime: ServerProjectRuntime,
  encodedPrefix: string,
  job: ExportJobState,
): ExportJobState & { readonly downloadPath?: string } {
  if (job.status !== 'completed') return job;
  const { grant } = mediaSignerFor(runtime).issue(job.projectId, `export:${job.jobId}`);
  return {
    ...job,
    downloadPath: `${encodedPrefix}/exports/${encodeURIComponent(job.jobId)}?grant=${grant}`,
  };
}

const EXPORT_FILE_ROUTE =
  /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/exports\/([A-Za-z0-9._-]{1,64})$/;

async function handleMediaImport(
  req: IncomingMessage,
  res: ServerResponse,
  projectManager: ProjectManager,
  roots: readonly string[] | 'any',
): Promise<void> {
  const body = await readJsonBody(req);
  const paths = body['paths'];
  const requestId = typeof body['requestId'] === 'string' ? body['requestId'] : '';
  if (
    !Array.isArray(paths) ||
    paths.length === 0 ||
    paths.length > MAX_IMPORT_FILES ||
    !paths.every((item): item is string => typeof item === 'string') ||
    !/^[A-Za-z0-9._-]{1,128}$/.test(requestId)
  ) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      `Choose between 1 and ${String(MAX_IMPORT_FILES)} files to import`,
      400,
    );
  }
  const { metadata } = projectManager.readState();
  if (body['baseRevision'] !== metadata.activeRevision) {
    throw new ServerOperationError('STALE_REVISION', 'The project changed; try again', 409);
  }
  if (importProgress.has(projectManager)) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'An import is already running', 409);
  }
  const files = [...new Set(paths)].map((item) =>
    roots === 'any' ? resolveTypedFile(item) : resolveBrowsable(item, roots),
  );
  const basenames = files.map((file) => path.basename(file));
  await importFiles(res, projectManager, files, requestId, basenames, false, roots === 'any');
}

/** Probes and registers chosen files on the revision-checked import path. */
async function importFiles(
  res: ServerResponse,
  projectManager: ProjectManager,
  files: readonly string[],
  requestId: string,
  displayNames: readonly string[] = files.map((file) => path.basename(file)),
  /** Registers the files under their display names. */
  renamed = false,
  /** Imports nothing when the caller disconnects first, such as an interrupted command. */
  stopWhenGone = false,
): Promise<void> {
  const probed: ProbedFile[] = [];
  const unreadable: string[] = [];
  const refusedLogos: { readonly name: string; readonly reason: SvgRefusal }[] = [];
  const logosWithText: string[] = [];
  try {
    for (const [index, file] of files.entries()) {
      if (stopWhenGone && res.destroyed) return;
      const name = displayNames[index] ?? path.basename(file);
      importProgress.set(projectManager, { done: index, total: files.length, name });
      if (path.extname(file).toLowerCase() === '.svg') {
        const drawn = drawSvgPicture(file, projectManager.madeMediaDir);
        const picture = 'file' in drawn ? await probeFileForImport(drawn.file) : null;
        if (picture) {
          probed.push({ ...picture, name: `${path.parse(name).name}.png` });
          if ('file' in drawn && drawn.hasText) logosWithText.push(name);
        } else if ('refused' in drawn && drawn.refused !== 'unreadable') {
          refusedLogos.push({ name, reason: drawn.refused });
        } else unreadable.push(name);
        continue;
      }
      const result = await probeFileForImport(file);
      if (result) probed.push(renamed ? { ...result, name } : result);
      else unreadable.push(name);
    }
    if (stopWhenGone && res.destroyed) return;
    const outcome = await projectManager.importMedia({
      requestId,
      assets: probed,
      timebase: projectRateFor(probed),
    });
    writeJson(res, 200, { ...outcome, unreadable, refusedLogos, logosWithText });
  } finally {
    importProgress.delete(projectManager);
  }
}

// Uploads and their removal never overlap, so a copy that is still being imported is never removed.
let activeUploads = 0;
let removingUploads = false;

/** Lists uploaded copies and removes ones no project uses (see upload-usage.ts). */
async function handleUploadsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  library: ProjectLibrary,
): Promise<void> {
  const uploadsDir = path.join(resolveStateDir(), 'uploads');
  if (url.pathname === '/api/uploads' && req.method === 'GET') {
    writeJson(res, 200, await listUploads(uploadsDir, library.recent()));
    return;
  }
  if (url.pathname === '/api/uploads/remove' && req.method === 'POST') {
    const { ids } = await readJsonBody(req);
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
      throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Choose uploads to remove', 400);
    }
    if (activeUploads > 0 || removingUploads) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'An upload is still running. Try again when it finishes.',
        409,
      );
    }
    removingUploads = true;
    try {
      writeJson(res, 200, await removeUploads(uploadsDir, library.recent(), ids));
    } finally {
      removingUploads = false;
    }
    return;
  }
  writeJson(res, 404, { error: 'NOT_FOUND' });
}

/** Reads and changes how much space previews may use. The open project switches at once. */
async function handlePreviewStorageRequest(
  req: IncomingMessage,
  res: ServerResponse,
  runtime: ServerProjectRuntime | undefined,
): Promise<void> {
  const stateDir = resolveStateDir();
  const current = (): PreviewStorageSize =>
    readPreviewStorage(stateDir) ?? parseCacheProfile(process.env['KATOR_MEDIA_CACHE_PROFILE']);
  if (req.method === 'GET') {
    writeJson(res, 200, { size: current() });
    return;
  }
  if (req.method !== 'POST') {
    writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    return;
  }
  const { size } = await readJsonBody(req);
  if (size !== 'standard' && size !== 'extended') {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Choose a preview storage size', 400);
  }
  if (size !== current()) {
    if (
      runtime &&
      (mediaExportManagers.get(runtime)?.hasRunningJob() || runtime.sessionManager.hasActiveTurn())
    ) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Wait for the export or agent to finish, then change preview storage',
        409,
      );
    }
    writePreviewStorage(stateDir, size);
    setMediaCacheProfile(size);
    if (runtime) await replaceProjectMediaManager(runtime.projectManager);
  }
  writeJson(res, 200, { size: current() });
}

/**
 * Browser upload: the page cannot see file paths, so it sends the bytes of one file. They are
 * stored as a Kator-owned copy outside every project (see media-upload.ts) and then imported on
 * the same revision-checked path as Import media. The person's original is never touched.
 */
async function handleMediaUpload(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  projectManager: ProjectManager,
): Promise<void> {
  const requestId = url.searchParams.get('requestId') ?? '';
  const name = url.searchParams.get('name') ?? '';
  const baseRevision = url.searchParams.get('baseRevision') ?? '';
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(requestId) || !name || name.length > 255) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Choose a file to upload', 400);
  }
  if (req.headers['content-type'] !== 'application/octet-stream') {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Send the file as raw bytes', 415);
  }
  const stale = () =>
    new ServerOperationError('STALE_REVISION', 'The project changed; try again', 409);
  if (baseRevision !== projectManager.readState().metadata.activeRevision) throw stale();
  if (importProgress.has(projectManager)) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'An import is already running', 409);
  }
  if (removingUploads) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'Uploads are being removed. Try again in a moment.',
      409,
    );
  }
  const uploadsDir = path.join(resolveStateDir(), 'uploads');
  activeUploads += 1;
  try {
    const stored = await receiveUpload(req, {
      uploadsDir,
      name,
    });
    if (baseRevision !== projectManager.readState().metadata.activeRevision) throw stale();
    if (importProgress.has(projectManager)) {
      throw new ServerOperationError('UNSUPPORTED_MUTATION', 'An import is already running', 409);
    }
    await importFiles(res, projectManager, [stored], requestId);
    try {
      recordUploadUse(uploadsDir, {
        path: fs.realpathSync(projectManager.projectDir),
        name: projectManager.readState().metadata.name,
      });
    } catch {
      // The import is already saved and answered; a damaged record blocks removing uploads.
    }
  } finally {
    activeUploads -= 1;
  }
}

/** Adds a built-in sound to the project's media, on the same revision-checked path as an import. */
async function handleSoundEffect(
  req: IncomingMessage,
  res: ServerResponse,
  projectManager: ProjectManager,
): Promise<void> {
  const body = await readJsonBody(req);
  const requestId = typeof body['requestId'] === 'string' ? body['requestId'] : '';
  const soundId = body['soundId'];
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(requestId) || !isSoundEffectId(soundId)) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Choose a sound from the library', 400);
  }
  assertReadyToImport(projectManager, body['baseRevision']);
  const file = await keepSoundEffect(soundId, projectManager.madeMediaDir);
  await importFiles(res, projectManager, [file], requestId, [`${soundId}.wav`], true);
}

async function handleMusicTrack(
  req: IncomingMessage,
  res: ServerResponse,
  projectManager: ProjectManager,
): Promise<void> {
  const body = await readJsonBody(req);
  const requestId = typeof body['requestId'] === 'string' ? body['requestId'] : '';
  const trackId = body['trackId'];
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(requestId) || !isMusicTrackId(trackId)) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'Choose a music track from the library',
      400,
    );
  }
  assertReadyToImport(projectManager, body['baseRevision']);
  const file = await keepMusicTrack(trackId, projectManager.madeMediaDir);
  await importFiles(res, projectManager, [file], requestId, [`${trackId}.wav`], true);
}

function assertReadyToImport(projectManager: ProjectManager, baseRevision: unknown): void {
  if (baseRevision !== projectManager.readState().metadata.activeRevision) {
    throw new ServerOperationError('STALE_REVISION', 'The project changed; try again', 409);
  }
  if (importProgress.has(projectManager)) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'An import is already running', 409);
  }
}

/**
 * Takes one frame of a registered video as a picture and adds it to the project's media, on the
 * same revision-checked path as an import. The timeline does not change here.
 */
async function handleStillFrame(
  req: IncomingMessage,
  res: ServerResponse,
  projectManager: ProjectManager,
): Promise<void> {
  const body = await readJsonBody(req);
  const requestId = typeof body['requestId'] === 'string' ? body['requestId'] : '';
  const atSeconds = body['atSeconds'];
  if (
    !/^[A-Za-z0-9._-]{1,128}$/.test(requestId) ||
    typeof atSeconds !== 'number' ||
    !Number.isFinite(atSeconds) ||
    atSeconds < 0
  ) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Choose a frame of a video', 400);
  }
  const { metadata } = projectManager.readState();
  const asset = metadata.assets.find((item) => item.assetId === body['assetId']);
  if (!asset || !fs.existsSync(asset.locator)) {
    throw new ServerOperationError('MISSING_ASSET', 'The media file could not be found', 404);
  }
  if (inferMediaKind(asset.codec, asset.aliasPath) !== 'video') {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Only a video has frames to take', 400);
  }
  const assertReady = () => assertReadyToImport(projectManager, body['baseRevision']);
  assertReady();
  let file: string;
  try {
    file = await saveStillFrame({ asset, atSeconds, mediaDir: projectManager.madeMediaDir });
  } catch {
    throw new ServerOperationError('MISSING_ASSET', 'That frame could not be read', 422);
  }
  assertReady();
  const minutes = Math.floor(atSeconds / 60);
  const seconds = (atSeconds - minutes * 60).toFixed(2).padStart(5, '0').replace('.', '-');
  const stem = path.parse(asset.aliasPath).name;
  const name = `${stem} ${String(minutes).padStart(2, '0')}-${seconds}.png`;
  await importFiles(res, projectManager, [file], requestId, [name], true);
}

/**
 * Chooses (or clears) the audio stream a video plays, is exported with and shows a waveform for
 * (ADR-M1-02). The choice is recorded on the asset as one revision; it never touches the
 * composition and never changes which stream transcription extracts.
 */
async function handleAudioStreamChoice(
  req: IncomingMessage,
  res: ServerResponse,
  runtime: ServerProjectRuntime,
): Promise<void> {
  const body = await readJsonBody(req);
  const requestId = typeof body['requestId'] === 'string' ? body['requestId'] : '';
  const assetId = typeof body['assetId'] === 'string' ? body['assetId'] : '';
  const baseRevision = typeof body['baseRevision'] === 'string' ? body['baseRevision'] : '';
  const streamIndex = body['streamIndex'];
  if (
    !/^[A-Za-z0-9._-]{1,128}$/.test(requestId) ||
    !/^[A-Za-z0-9._-]{1,128}$/.test(assetId) ||
    baseRevision === '' ||
    !(streamIndex === null || (Number.isInteger(streamIndex) && (streamIndex as number) >= 0))
  ) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Choose an audio track to use', 400);
  }
  const { projectManager } = runtime;
  const asset = projectManager.readState().metadata.assets.find((item) => item.assetId === assetId);
  if (!asset) throw new ServerOperationError('MISSING_ASSET', 'Unknown media', 404);
  let inventory;
  try {
    inventory = await streamInventoryFor(runtime).get(asset);
  } catch {
    throw new ServerOperationError('MISSING_ASSET', 'The media file could not be read', 404);
  }
  let selection: SelectedAudioStream | null = null;
  if (streamIndex !== null) {
    const stream = inventory.streams.find(
      (item) => item.index === streamIndex && item.codecType === 'audio',
    );
    if (!stream || stream.codecName === null) {
      throw new ServerOperationError('UNSUPPORTED_MUTATION', 'That is not an audio track', 400);
    }
    selection = { streamIndex: stream.index, codecName: stream.codecName };
  }
  const outcome = await projectManager.setAudioStream({
    requestId,
    baseRevision,
    assetId,
    selection,
    inventory,
  });
  writeJson(res, 200, { ...outcome, assetId });
}

async function handleProjectApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  runtime: ServerProjectRuntime,
  switcher?: ProjectSwitcher,
  localModels?: LocalModelManager,
  localTasks?: LocalTaskSupervisor,
  /** From a `kator` command: its paths were typed by the person, so they need no browse grant. */
  fromCommand = false,
  isClosing?: () => boolean,
  shutdownSignal?: AbortSignal,
  generatedClips?: GeneratedClipMaker,
): Promise<void> {
  const { projectManager, sessionManager } = runtime;
  const { metadata } = projectManager.readState();
  const projectPrefix = `/api/projects/${metadata.projectId}`;
  const encodedPrefix = `/api/projects/${encodeURIComponent(metadata.projectId)}`;

  let subPath: string | null = null;
  if (url.pathname === projectPrefix || url.pathname.startsWith(`${projectPrefix}/`)) {
    subPath = url.pathname.slice(projectPrefix.length);
  } else if (url.pathname === encodedPrefix || url.pathname.startsWith(`${encodedPrefix}/`)) {
    subPath = url.pathname.slice(encodedPrefix.length);
  }
  if (subPath === null) {
    writeJson(res, 404, { error: 'NOT_FOUND' });
    return;
  }

  if (subPath === '' && req.method === 'GET') {
    const state = projectManager.readState();
    writeJson(res, 200, {
      metadata: state.metadata,
      document: state.document,
      templateProps: readTemplateProps(projectManager.projectDir, state.document),
      checkpoints: projectManager.store.listCheckpoints(),
      proposals: projectManager.store.listProposals(metadata.projectId),
      sessions: projectManager.store.listSessions(metadata.projectId),
      availableProviders: sessionManager.availableProviders(),
      ...(sessionManager.getProviderCatalog().length > 0
        ? { providerCatalog: sessionManager.getProviderCatalog() }
        : {}),
      unreconciledJournals: projectManager.store.getOpenRecoveryJournals(metadata.projectId),
      exportDirectory: exportDirectoryFor(runtime, switcher?.library),
    });
    return;
  }

  if (subPath === '/agents' && req.method === 'POST') {
    const body = await readJsonBody(req);
    // It left before it was connected, and its close event has already passed.
    if (res.destroyed) return;
    const agents = outsideAgentsFor(runtime);
    // The answer stays open for as long as the agent is connected, so an agent that stops or
    // crashes is noticed at once and needs no heartbeat.
    const agentId = agents.connect(body['name'], (reason) => {
      res.end(`${JSON.stringify({ ended: reason })}\n`);
    });
    res.once('close', () => agents.leave(agentId));
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.write(`${JSON.stringify({ agentId })}\n`);
    return;
  }

  const agentTool = /^\/agents\/([^/]+)\/tools\/([a-z_]+)$/.exec(subPath);
  if (agentTool?.[1] && agentTool[2] && req.method === 'POST') {
    const body = await readJsonBody(req);
    const outcome = await outsideAgentsFor(runtime).call(agentTool[1], agentTool[2], body);
    writeJson(res, 200, outcome);
    return;
  }

  if (subPath === '/info' && req.method === 'GET') {
    writeJson(res, 200, describeProject(projectManager));
    return;
  }

  if (subPath === '/media-grants' && req.method === 'POST') {
    // Preview URLs for every registered asset; each grant covers one asset, read-only.
    // `available` says whether the original is on disk now, so the editor can mark missing
    // media without trying to play it. It is a stat, not a hash: changed contents are reported
    // when the project is reopened.
    const signer = mediaSignerFor(runtime);
    const grants = metadata.assets.map((asset) => {
      const { grant, expiresAt } = signer.issue(metadata.projectId, asset.assetId);
      return {
        assetId: asset.assetId,
        path: `${encodedPrefix}/media/${encodeURIComponent(asset.assetId)}?grant=${grant}`,
        expiresAt: new Date(expiresAt * 1000).toISOString(),
        available: originalIsPresent(asset.locator),
      };
    });
    writeJson(res, 200, { grants });
    return;
  }

  if (subPath === '/media' && req.method === 'POST' && switcher) {
    await handleMediaImport(req, res, projectManager, fromCommand ? 'any' : switcher.library.roots);
    return;
  }

  if (subPath === '/media-upload' && req.method === 'POST') {
    await handleMediaUpload(req, res, url, projectManager);
    return;
  }

  if (subPath === '/still-frame' && req.method === 'POST') {
    await handleStillFrame(req, res, projectManager);
    return;
  }

  if (subPath === '/sound-effect' && req.method === 'POST') {
    await handleSoundEffect(req, res, projectManager);
    return;
  }

  if (subPath === '/sound-effect' && req.method === 'GET') {
    const soundId = url.searchParams.get('id');
    if (!isSoundEffectId(soundId)) {
      throw new ServerOperationError('MISSING_ASSET', 'Unknown sound', 404);
    }
    const bytes = fs.readFileSync(soundEffectFile(soundId));
    res.writeHead(200, {
      'content-type': 'audio/ogg',
      'content-length': bytes.length,
      'x-content-type-options': 'nosniff',
    });
    res.end(bytes);
    return;
  }

  if (subPath === '/music-track' && req.method === 'POST') {
    await handleMusicTrack(req, res, projectManager);
    return;
  }

  if (subPath === '/music-track' && req.method === 'GET') {
    const trackId = url.searchParams.get('id');
    if (!isMusicTrackId(trackId)) {
      throw new ServerOperationError('MISSING_ASSET', 'Unknown music track', 404);
    }
    const bytes = fs.readFileSync(musicTrackFile(trackId));
    res.writeHead(200, {
      'content-type': 'audio/ogg',
      'content-length': bytes.length,
      'x-content-type-options': 'nosniff',
    });
    res.end(bytes);
    return;
  }

  if (subPath === '/audio-tracks' && req.method === 'GET') {
    const assetId = url.searchParams.get('assetId') ?? '';
    const asset = metadata.assets.find((item) => item.assetId === assetId);
    if (!asset) throw new ServerOperationError('MISSING_ASSET', 'Unknown media', 404);
    let inventory;
    try {
      inventory = await streamInventoryFor(runtime).get(asset);
    } catch {
      throw new ServerOperationError('MISSING_ASSET', 'The media file could not be read', 404);
    }
    writeJson(res, 200, describeAudioTracks(asset, inventory));
    return;
  }

  if (subPath === '/audio-stream' && req.method === 'POST') {
    await handleAudioStreamChoice(req, res, runtime);
    return;
  }

  if (
    (subPath === '/proxy-status' && req.method === 'GET') ||
    ((subPath === '/proxy-prepare' || subPath === '/proxy-cancel') && req.method === 'POST')
  ) {
    await handleProxyPreparation(req, res, subPath, runtime, url);
    return;
  }

  if (subPath === '/media-import' && req.method === 'GET') {
    writeJson(res, 200, { progress: importProgress.get(projectManager) ?? null });
    return;
  }

  if (subPath === '/transcripts' || subPath.startsWith('/transcripts/')) {
    await handleTranscripts(
      req,
      res,
      subPath,
      runtime,
      switcher?.library.roots ?? [],
      localModels,
      localTasks,
    );
    return;
  }

  if (subPath === '/speech/stage' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const id = body['generationId'];
    const seconds = body['atSeconds'];
    if (
      typeof id !== 'string' ||
      !/^tts-[a-f0-9]{16}$/.test(id) ||
      typeof seconds !== 'number' ||
      !Number.isFinite(seconds) ||
      seconds < 0
    ) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Invalid speech take or position',
        400,
      );
    }
    if (body['baseRevision'] !== metadata.activeRevision)
      throw new ServerOperationError(
        'STALE_REVISION',
        'The edit changed. Choose the insertion point again.',
        409,
      );
    const file = resolveContainedPath(resolveStateDir(), 'tts-outputs/' + id + '.wav');
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile())
      throw new ServerOperationError('MISSING_ASSET', 'Generate a new take before staging.', 404);
    const spoken = typeof body['text'] === 'string' ? body['text'] : '';
    const audio = await projectManager.prepareGeneratedAudio(file, spoken || 'Generated speech');
    const trackId = 'audio-speech';
    const track = projectManager.readState().document.tracks.find((t) => t.id === trackId);
    const at = secondsToRationalTime(
      seconds,
      metadata.defaultTimebase.rateNumerator,
      metadata.defaultTimebase.rateDenominator,
    );
    const start = rationalTimeToSeconds(at);
    if (
      track?.locked ||
      track?.clips.some(
        (c) =>
          rationalTimeToSeconds(c.at) < start + rationalTimeToSeconds(audio.duration) &&
          rationalTimeToSeconds(c.at) + rationalTimeToSeconds(clipTimelineDuration(c)) > start,
      )
    ) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Choose free space on the speech track.',
        409,
      );
    }
    const commands: EditCommand[] = [];
    if (!track) commands.push({ kind: 'addTrack', trackId, trackKind: 'audio' });
    const suffix = randomUUID().slice(0, 8);
    commands.push({
      kind: 'insertClip',
      trackId,
      clipId: 'speech-' + suffix,
      mediaId: audio.assetId,
      at,
      sourceIn: createRationalTime(
        '0',
        audio.duration.rateNumerator,
        audio.duration.rateDenominator,
      ),
      sourceOut: audio.duration,
    });
    const proposal = await projectManager.stageProposal({
      sessionId: null,
      summary: 'Insert Khmer speech at playhead',
      request: {
        requestId: 'speech-' + suffix,
        projectId: metadata.projectId,
        baseRevision: metadata.activeRevision,
        actor: 'agent',
        commands,
      },
    });
    writeJson(res, proposal.status === 'reviewable' ? 200 : 409, {
      proposalId: proposal.proposalId,
      status: proposal.status,
    });
    return;
  }

  // One caption as it will export. Content-addressed: the text need not be saved yet.
  if (subPath === '/captions/render' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const text = typeof body['text'] === 'string' ? normalizeCaptionText(body['text']) : '';
    const problem = captionTextProblem(text);
    if (problem) throw new ServerOperationError('UNSUPPORTED_MUTATION', problem, 422);
    const width = Number(body['width']);
    const height = Number(body['height']);
    if (![width, height].every((side) => Number.isInteger(side) && toStageSide(side) === side)) {
      throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Unsupported video size', 400);
    }
    let style;
    try {
      style = validateCaptionStyle(body['style']);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid caption style';
      throw new ServerOperationError('UNSUPPORTED_MUTATION', message, 400);
    }
    const rawSpeaker = body['speaker'];
    let speaker: string | undefined;
    if (rawSpeaker !== undefined) {
      if (typeof rawSpeaker !== 'string') {
        throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Invalid speaker name', 400);
      }
      speaker = normalizeSpeaker(rawSpeaker);
      if (speaker && [...speaker].length > MAX_SPEAKER_CHARS) {
        throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Speaker name is too long', 422);
      }
      if (speaker && captionTextProblem(speaker)) {
        throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Invalid speaker name', 422);
      }
    }
    const manager = proxyManagerFor(runtime, metadata.projectId);
    await serveDrawnPng(res, 'CAPTION_RENDER_FAILED', (signal) =>
      manager.ensureCaptionRaster({ text, style, width, height, speaker, signal }),
    );
    return;
  }

  // The letters a clip is seen through, for the preview. The text need not be saved yet.
  if (subPath === '/shapes/text' && req.method === 'POST') {
    const { text, font, weight } = await readJsonBody(req);
    let shape: ClipShape;
    try {
      shape = validateShape({ kind: 'text', x: 0.5, y: 0.5, width: 1, text, font, weight })!;
    } catch (err) {
      const problem = err instanceof Error ? err.message : 'Invalid mask text';
      throw new ServerOperationError('UNSUPPORTED_MUTATION', problem, 422);
    }
    const manager = proxyManagerFor(runtime, metadata.projectId);
    await serveDrawnPng(res, 'TEMPLATE_RENDER_FAILED', (signal) =>
      manager.ensureShapeText({ ...shape, signal }),
    );
    return;
  }

  // One-click subtitle translation using the authorized live provider (Codex, Claude or OpenCode), tool-disabled.
  if (subPath === '/captions/translate' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (body['consentGranted'] !== true) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'Consent is required before sending subtitle text to a translation provider',
        403,
      );
    }
    const targetLanguage = body['targetLanguage'];
    if (targetLanguage !== 'km' && targetLanguage !== 'en') {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'targetLanguage must be "km" or "en"',
        400,
      );
    }
    const rawCues = body['cues'];
    if (!Array.isArray(rawCues) || rawCues.length === 0 || rawCues.length > 1000) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'cues must be a non-empty array of at most 1000 items',
        400,
      );
    }
    const cues: { id: string; durationMs: number; text: string }[] = [];
    const seenIds = new Set<string>();
    for (const item of rawCues) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Each cue must be an object', 400);
      }
      const rec = item as Record<string, unknown>;
      const id = typeof rec['id'] === 'string' ? rec['id'].trim() : '';
      const text = typeof rec['text'] === 'string' ? rec['text'].trim() : '';
      const startMs = typeof rec['startMs'] === 'number' ? rec['startMs'] : NaN;
      const endMs = typeof rec['endMs'] === 'number' ? rec['endMs'] : NaN;
      if (
        !id ||
        id.length > 64 ||
        seenIds.has(id) ||
        !text ||
        text.length > 240 ||
        !Number.isFinite(startMs) ||
        !Number.isFinite(endMs) ||
        endMs <= startMs
      ) {
        throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Invalid subtitle cue payload', 400);
      }
      seenIds.add(id);
      cues.push({ id, durationMs: Math.round(endMs - startMs), text });
    }
    if (!runtime.sessionManager.hasLiveTranslationProvider()) {
      writeJson(res, 503, {
        error: 'NO_TRANSLATION_PROVIDER',
        message:
          'No live translation provider is configured. Sign in to Codex, Claude or OpenCode first.',
      });
      return;
    }
    const requested = body['provider'];
    const provider =
      typeof requested === 'string' && isTranslationProvider(requested) ? requested : undefined;
    const model =
      typeof body['model'] === 'string' && body['model'].trim() ? body['model'].trim() : undefined;
    const reasoningEffort =
      typeof body['reasoningEffort'] === 'string' && body['reasoningEffort'].trim()
        ? body['reasoningEffort'].trim()
        : undefined;
    const aborter = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) aborter.abort();
    };
    res.once('close', onClose);
    try {
      const result = await translateTimedCaptions({
        sessionManager: runtime.sessionManager,
        targetLanguage,
        cues,
        provider,
        model,
        reasoningEffort,
        signal: aborter.signal,
        validateText: captionTextProblem,
      });
      if (aborter.signal.aborted || res.writableEnded || res.destroyed) return;
      writeJson(res, 200, result);
      return;
    } catch (err) {
      if (aborter.signal.aborted || res.writableEnded || res.destroyed) return;
      if (err instanceof ServerOperationError) {
        writeJson(res, err.statusCode, { error: err.code, message: err.message });
        return;
      }
      const code = err instanceof Error ? err.message : '';
      if (code.startsWith('TRANSLATION_TEXT_INVALID:')) {
        writeJson(res, 502, {
          error: 'TRANSLATION_TEXT_INVALID',
          message: `Translated line could not be displayed: ${code.slice('TRANSLATION_TEXT_INVALID:'.length)}`,
        });
        return;
      }
      writeJson(res, 502, {
        error: code === 'TRANSLATION_INVALID_RESPONSE' ? code : 'TRANSLATION_FAILED',
        message: 'Could not translate subtitles. Please try again.',
      });
      return;
    } finally {
      res.off('close', onClose);
    }
  }

  if (subPath === '/export' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const baseRevision =
      typeof body['baseRevision'] === 'string' ? body['baseRevision'].trim() : '';
    const outputFile =
      fromCommand && typeof body['outputFile'] === 'string' ? body['outputFile'] : undefined;
    const outputFilename = outputFile
      ? path.basename(outputFile)
      : typeof body['outputFilename'] === 'string'
        ? body['outputFilename']
        : undefined;
    const rawOutputDirectory = body['outputDirectory'];
    let outputDirectory: string | undefined;
    if (rawOutputDirectory !== undefined && rawOutputDirectory !== null) {
      if (typeof rawOutputDirectory !== 'string' || !rawOutputDirectory.trim()) {
        writeJson(res, 400, { error: 'EXPORT_DIRECTORY_INVALID' });
        return;
      }
      try {
        const resolved = resolveBrowsable(
          rawOutputDirectory.trim(),
          switcher?.library.roots ?? browseRoots(),
        );
        if (!fs.statSync(resolved).isDirectory()) {
          writeJson(res, 400, { error: 'EXPORT_DIRECTORY_INVALID' });
          return;
        }
        outputDirectory = resolved;
      } catch {
        writeJson(res, 403, { error: 'EXPORT_DIRECTORY_INVALID' });
        return;
      }
    }
    if (outputFile !== undefined) outputDirectory = path.dirname(outputFile);
    const rawRange = body['range'];
    let range: ExportRange | undefined;
    if (rawRange !== undefined && rawRange !== null) {
      const { startSec, endSec } = rawRange as Record<string, unknown>;
      if (
        typeof startSec !== 'number' ||
        typeof endSec !== 'number' ||
        !Number.isFinite(startSec) ||
        !Number.isFinite(endSec) ||
        startSec < 0 ||
        endSec <= startSec
      ) {
        writeJson(res, 400, { error: 'EXPORT_RANGE_INVALID' });
        return;
      }
      range = { startSec, endSec };
    }
    const splitSec = body['splitSec'] ?? undefined;
    if (
      splitSec !== undefined &&
      (typeof splitSec !== 'number' ||
        !Number.isFinite(splitSec) ||
        splitSec < EXPORT_PART_MIN_SECONDS)
    ) {
      writeJson(res, 400, { error: 'EXPORT_SPLIT_INVALID' });
      return;
    }
    if (!baseRevision) {
      writeJson(res, 400, { error: 'BASE_REVISION_REQUIRED' });
      return;
    }
    const { filmHtml, metadata: currentMeta } = projectManager.readState();
    try {
      const manager = exportManagerFor(runtime, switcher?.library);
      const job = manager.startExport({
        filmHtml,
        metadata: currentMeta,
        baseRevision,
        // A split export finds free names for its own numbered files.
        outputFilename:
          outputFilename && splitSec === undefined && !outputFile
            ? manager.availableName(outputFilename, outputDirectory)
            : outputFilename,
        ...(outputDirectory ? { outputDirectory } : {}),
        ...(outputFile ? { exactFilename: true, overwrite: body['overwrite'] === true } : {}),
        range,
        splitSec,
      });
      writeJson(res, 202, job);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg === 'STALE_REVISION' ||
        msg === 'EXPORT_ALREADY_RUNNING' ||
        msg === 'EXPORT_FILE_EXISTS'
      ) {
        writeJson(res, 409, { error: msg, activeRevision: currentMeta.activeRevision });
      } else {
        writeJson(res, 400, { error: msg });
      }
    }
    return;
  }

  const exportCancelMatch = /^\/export\/([A-Za-z0-9._-]{1,64})\/cancel$/.exec(subPath);
  if (exportCancelMatch?.[1] && req.method === 'POST') {
    const manager = exportManagerFor(runtime, switcher?.library);
    const cancelled = manager.cancel(exportCancelMatch[1]);
    const job = manager.getJob(exportCancelMatch[1]);
    if (!job) {
      writeJson(res, 404, { error: 'EXPORT_JOB_NOT_FOUND' });
      return;
    }
    writeJson(res, 200, { cancelled, job });
    return;
  }

  const exportStatusMatch = /^\/export\/([A-Za-z0-9._-]{1,64})$/.exec(subPath);
  if (exportStatusMatch?.[1] && req.method === 'GET') {
    const job = exportManagerFor(runtime, switcher?.library).getJob(exportStatusMatch[1]);
    if (!job) {
      writeJson(res, 404, { error: 'EXPORT_JOB_NOT_FOUND' });
      return;
    }
    writeJson(res, 200, exportJobResponse(runtime, encodedPrefix, job));
    return;
  }

  if (subPath === '/reconcile' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const strategy = body['strategy'] === 'complete_commit' ? 'complete_commit' : 'rollback';
    const result = await projectManager.reconcileRecovery(strategy);
    writeJson(res, 200, result);
    return;
  }

  if (subPath === '/commands' && req.method === 'POST') {
    const body = (await readJsonBody(req)) as unknown as EditRequest;
    const result = await projectManager.applyHumanEdit(body);
    writeJson(res, 200, result);
    return;
  }

  if (subPath === '/motion-sequence/prepare' && req.method === 'POST') {
    const body = await readJsonBody(req, shutdownSignal);
    const requestId = typeof body['requestId'] === 'string' ? body['requestId'] : '';
    const baseRevision = typeof body['baseRevision'] === 'string' ? body['baseRevision'] : '';
    const args: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body)) {
      if (key === 'requestId' || key === 'baseRevision') continue;
      if (
        !(MOTION_SEQUENCE_ARG_KEYS as readonly string[]).includes(key) ||
        key === '__proto__' ||
        key === 'constructor' ||
        key === 'prototype'
      ) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          `Unexpected property "${key}" in motion sequence`,
          400,
        );
      }
      args[key] = value;
    }
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(requestId)) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'A motion edit needs a valid requestId',
        400,
      );
    }
    if (!baseRevision) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'A motion edit needs the revision it was planned from',
        400,
      );
    }
    if (!generatedClips) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'Motion sequences are unavailable in this runtime',
        503,
      );
    }
    const state = projectManager.readState();
    if (baseRevision !== state.metadata.activeRevision) {
      throw new ServerOperationError('STALE_REVISION', 'The project changed; try again', 409);
    }
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onClose);
    try {
      const prepared = await prepareMotionSequence({
        metadata: state.metadata,
        document: state.document,
        host: {
          madeMediaDir: projectManager.madeMediaDir,
          browser: () => generatedClips.browser(),
        },
        args,
        signal: shutdownSignal
          ? AbortSignal.any([controller.signal, shutdownSignal])
          : controller.signal,
        label: 'motion sequence',
      });
      const registration = await projectManager.registerMotionSequenceMedia({
        requestId,
        baseRevision,
        commands: prepared.commands,
      });
      writeJson(res, 200, {
        ...prepared,
        commands: registration.commands,
        media: {
          result: registration.result,
          importedIds: registration.importedIds,
          existingIds: registration.existingIds,
          relinkedIds: registration.relinkedIds,
        },
      });
    } finally {
      res.off('close', onClose);
    }
    return;
  }

  // Template PNG for the preview, drawn by the same renderer and cache as export. The editor
  // names the revision it shows; a different active revision is refused rather than served.
  const templateMatch = /^\/templates\/([A-Za-z0-9._-]{1,128})$/.exec(subPath);
  if (templateMatch?.[1] && req.method === 'GET') {
    const state = projectManager.readState();
    const revision = url.searchParams.get('revision');
    if (revision !== null && revision !== state.metadata.activeRevision) {
      writeJson(res, 409, {
        error: 'STALE_REVISION',
        activeRevision: state.metadata.activeRevision,
      });
      return;
    }
    const clip = state.document ? findTemplateClip(state.document, templateMatch[1]) : null;
    if (!clip || !state.document) {
      writeJson(res, 404, { error: 'TEMPLATE_NOT_FOUND' });
      return;
    }
    const manager = proxyManagerFor(runtime, metadata.projectId);
    try {
      const shot = readTemplateShot(projectManager.projectDir, clip);
      const durationSec = templateClipTiming(clip, shot).templateDurationSec;
      await serveTemplatePng(
        res,
        manager,
        shot,
        durationSec,
        state.document,
        url.searchParams.get('part'),
      );
    } catch (err) {
      if (err instanceof CoreValidationError) {
        writeJson(res, 422, { error: err.code, message: err.message });
      } else {
        const code = err instanceof Error ? err.message : '';
        writeJson(res, code === 'TEMPLATE_SHOT_MISSING' ? 404 : 503, {
          error: /^[A-Z_]{1,64}$/.test(code) ? code : 'TEMPLATE_RENDER_FAILED',
        });
      }
    }
    return;
  }

  const restoreMatch = /^\/checkpoints\/([^/]+)\/restore$/.exec(subPath);
  if (restoreMatch?.[1] && req.method === 'POST') {
    const body = await readJsonBody(req);
    const reqId =
      typeof body['requestId'] === 'string' ? body['requestId'] : `restore-${Date.now()}`;
    const expectedRevision = body['expectedRevision'];
    if (
      expectedRevision !== undefined &&
      (typeof expectedRevision !== 'string' || !expectedRevision)
    ) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Invalid expected restore revision',
        400,
      );
    }
    const restored = await projectManager.restoreCheckpoint(
      decodeRouteSegment(restoreMatch[1]),
      reqId,
      expectedRevision,
    );
    writeJson(res, 200, restored);
    return;
  }

  if (subPath === '/sessions' && req.method === 'POST') {
    assertServerOpen(isClosing);
    const body = await readJsonBody(req, shutdownSignal);
    assertServerOpen(isClosing);
    const session = sessionManager.startSession({
      provider: (body['provider'] as ProviderKind) ?? 'mock',
      model: typeof body['model'] === 'string' ? body['model'] : 'mock-default',
      ...(typeof body['reasoningEffort'] === 'string'
        ? { reasoningEffort: body['reasoningEffort'] }
        : {}),
      prompt: typeof body['prompt'] === 'string' ? body['prompt'] : '',
      handoff: parseChatHandoff(body['handoff']),
      consentGranted: body['consentGranted'] === true,
      ...(typeof body['sessionId'] === 'string' ? { sessionId: body['sessionId'] } : {}),
      ...(typeof body['uiClientId'] === 'string' ? { uiClientId: body['uiClientId'] } : {}),
      ...(typeof body['refiningProposalId'] === 'string'
        ? { refiningProposalId: body['refiningProposalId'] }
        : {}),
    });
    writeJson(res, 201, session);
    return;
  }

  const resumeMatch = /^\/sessions\/([^/]+)\/resume$/.exec(subPath);
  if (resumeMatch?.[1] && req.method === 'POST') {
    assertServerOpen(isClosing);
    const body = await readJsonBody(req, shutdownSignal);
    assertServerOpen(isClosing);
    const resumed = sessionManager.resumeSession(decodeRouteSegment(resumeMatch[1]), {
      prompt: typeof body['prompt'] === 'string' ? body['prompt'] : '',
      ...(typeof body['reasoningEffort'] === 'string'
        ? { reasoningEffort: body['reasoningEffort'] }
        : {}),
      consentGranted: body['consentGranted'] === true,
      ...(typeof body['uiClientId'] === 'string' ? { uiClientId: body['uiClientId'] } : {}),
      ...(typeof body['refiningProposalId'] === 'string'
        ? { refiningProposalId: body['refiningProposalId'] }
        : {}),
    });
    writeJson(res, 200, resumed);
    return;
  }

  const renderedGrantMatch = /^\/sessions\/([^/]+)\/rendered-clips\/([^/]+)\/grant$/.exec(subPath);
  if (renderedGrantMatch?.[1] && renderedGrantMatch[2] && req.method === 'GET') {
    const sessionId = decodeRouteSegment(renderedGrantMatch[1]);
    const mediaId = decodeRouteSegment(renderedGrantMatch[2]);
    const clientId = url.searchParams.get('clientId');
    const preview = sessionManager.getRenderedClipPreview(sessionId, mediaId, clientId);
    if (!preview || !clientId || !generatedClipHash(mediaId)) {
      throw new ServerOperationError('MISSING_ASSET', 'No rendered clip is available', 404);
    }
    const { grant } = mediaSignerFor(runtime).issue(metadata.projectId, preview.grantScope);
    const query = new URLSearchParams({ grant, clientId });
    writeJson(res, 200, {
      path: `${encodedPrefix}/sessions/${encodeURIComponent(sessionId)}/rendered-clips/${encodeURIComponent(mediaId)}?${query.toString()}`,
    });
    return;
  }

  const sceneMatch = /^\/sessions\/([^/]+)\/scene-still$/.exec(subPath);
  if (sceneMatch?.[1] && req.method === 'GET') {
    const scene = sessionManager.getSceneStill(
      decodeRouteSegment(sceneMatch[1]),
      url.searchParams.get('clientId'),
    );
    if (!scene) throw new ServerOperationError('MISSING_ASSET', 'No scene still is available', 404);
    writeJson(res, 200, scene);
    return;
  }

  const sessionMatch = /^\/sessions\/([^/]+)$/.exec(subPath);
  if (sessionMatch?.[1] && req.method === 'GET') {
    const sinceSeq = Number(url.searchParams.get('sinceSeq') ?? '0') || 0;
    writeJson(
      res,
      200,
      sessionManager.getSessionSnapshot(
        decodeRouteSegment(sessionMatch[1]),
        sinceSeq,
        url.searchParams.get('clientId'),
      ),
    );
    return;
  }

  const cancelMatch = /^\/sessions\/([^/]+)\/cancel$/.exec(subPath);
  if (cancelMatch?.[1] && req.method === 'POST') {
    const out = await sessionManager.cancelSession(decodeRouteSegment(cancelMatch[1]));
    writeJson(res, 200, out);
    return;
  }

  // Transient UI transport (ADR-G4-02). The bearer token above is still required; the
  // client id only names a window, it grants nothing.
  if (subPath === '/ui-clients' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const clientId = typeof body['clientId'] === 'string' ? body['clientId'] : '';
    writeJson(
      res,
      200,
      sessionManager.uiClients.register({ projectId: metadata.projectId, clientId }),
    );
    return;
  }

  const uiClientMatch =
    /^\/ui-clients\/([^/]+)(\/commands|\/disconnect|\/commands\/([^/]+)\/result)$/.exec(subPath);
  if (uiClientMatch?.[1] && uiClientMatch[2]) {
    const target = {
      projectId: metadata.projectId,
      clientId: decodeRouteSegment(uiClientMatch[1]),
    };
    if (uiClientMatch[2] === '/commands' && req.method === 'GET') {
      const aborter = new AbortController();
      const onClose = () => aborter.abort();
      res.once('close', onClose);
      try {
        const commands = await sessionManager.uiClients.poll(target, aborter.signal);
        if (!res.writableEnded && !res.destroyed) writeJson(res, 200, { commands });
      } finally {
        res.off('close', onClose);
      }
      return;
    }
    if (uiClientMatch[2] === '/disconnect' && req.method === 'POST') {
      sessionManager.uiClients.disconnect(target);
      writeJson(res, 200, { ok: true });
      return;
    }
    if (uiClientMatch[3] && req.method === 'POST') {
      const body = await readJsonBody(req);
      sessionManager.uiClients.submitResult(
        target,
        decodeRouteSegment(uiClientMatch[3]),
        body['result'],
      );
      writeJson(res, 200, { ok: true });
      return;
    }
  }

  const permMatch = /^\/permissions\/([^/]+)$/.exec(subPath);
  if (permMatch?.[1] && req.method === 'POST') {
    const body = await readJsonBody(req);
    const updated = sessionManager.resolvePermission(
      decodeRouteSegment(permMatch[1]),
      body['approved'] === true,
    );
    writeJson(res, 200, updated);
    return;
  }

  const reviewMatch = /^\/proposals\/([^/]+)\/review$/.exec(subPath);
  if (reviewMatch?.[1] && req.method === 'GET') {
    const proposalId = decodeRouteSegment(reviewMatch[1]);
    const proposal = projectManager.store.getProposal(proposalId);
    if (!proposal) {
      writeJson(res, 404, { error: 'MISSING_ASSET', message: `Unknown proposal "${proposalId}"` });
      return;
    }
    const state = projectManager.readState();
    const proposalMeta = await projectManager.proposalMetadata(state.metadata, proposal);
    const { comparison } = buildProposalComparison({
      baseHtml: state.filmHtml,
      metadata: proposalMeta,
      currentRevision: state.metadata.activeRevision,
      proposal,
      baseShotFiles: readShotFiles(projectManager.projectDir, state.document),
    });
    const baseAssetIds = new Set(state.metadata.assets.map((asset) => asset.assetId));
    const stagedAssets = proposalMeta.assets.filter((asset) => !baseAssetIds.has(asset.assetId));
    const signer = mediaSignerFor(runtime);
    const stagedMediaGrants = stagedAssets.map((asset) => {
      const { grant, expiresAt } = signer.issue(state.metadata.projectId, asset.assetId);
      return {
        assetId: asset.assetId,
        path: `${encodedPrefix}/media/${encodeURIComponent(asset.assetId)}?grant=${grant}&proposalId=${encodeURIComponent(proposal.proposalId)}`,
        expiresAt: new Date(expiresAt * 1000).toISOString(),
        available: originalIsPresent(asset.locator),
      };
    });
    writeJson(res, 200, {
      proposal,
      comparison,
      ...(stagedAssets.length > 0 ? { stagedAssets, stagedMediaGrants } : {}),
    });
    return;
  }

  const proposalTemplateMatch = /^\/proposals\/([^/]+)\/templates\/([A-Za-z0-9._-]{1,128})$/.exec(
    subPath,
  );
  if (proposalTemplateMatch?.[1] && proposalTemplateMatch?.[2] && req.method === 'GET') {
    const proposalId = decodeRouteSegment(proposalTemplateMatch[1]);
    const clipId = proposalTemplateMatch[2];
    const proposal = projectManager.store.getProposal(proposalId);
    if (!proposal) {
      writeJson(res, 404, { error: 'MISSING_ASSET', message: `Unknown proposal "${proposalId}"` });
      return;
    }
    const state = projectManager.readState();
    const baseRevision = url.searchParams.get('baseRevision');
    if (
      (baseRevision !== null && baseRevision !== state.metadata.activeRevision) ||
      proposal.baseRevision !== state.metadata.activeRevision
    ) {
      writeJson(res, 409, {
        error: 'STALE_REVISION',
        activeRevision: state.metadata.activeRevision,
      });
      return;
    }
    const { comparison, shotFiles } = buildProposalComparison({
      baseHtml: state.filmHtml,
      metadata: await projectManager.proposalMetadata(state.metadata, proposal),
      currentRevision: state.metadata.activeRevision,
      proposal,
      baseShotFiles: readShotFiles(projectManager.projectDir, state.document),
    });
    const proposedDoc = comparison.proposedDocument;
    const clip = proposedDoc ? findTemplateClip(proposedDoc, clipId) : null;
    if (!clip || !proposedDoc) {
      writeJson(res, 404, { error: 'TEMPLATE_NOT_FOUND' });
      return;
    }
    const manager = proxyManagerFor(runtime, metadata.projectId);
    try {
      const stagedShotHtml = shotFiles[clip.sourcePath];
      const shot = stagedShotHtml
        ? parseTemplateShot(stagedShotHtml)
        : readTemplateShot(projectManager.projectDir, clip);
      const durationSec = templateClipTiming(clip, shot).templateDurationSec;
      await serveTemplatePng(
        res,
        manager,
        shot,
        durationSec,
        proposedDoc,
        url.searchParams.get('part'),
      );
    } catch (err) {
      if (err instanceof CoreValidationError) {
        writeJson(res, 422, { error: err.code, message: err.message });
      } else {
        const code = err instanceof Error ? err.message : '';
        writeJson(res, code === 'TEMPLATE_SHOT_MISSING' ? 404 : 503, {
          error: /^[A-Z_]{1,64}$/.test(code) ? code : 'TEMPLATE_RENDER_FAILED',
        });
      }
    }
    return;
  }

  const approveMatch = /^\/proposals\/([^/]+)\/approve$/.exec(subPath);
  if (approveMatch?.[1] && req.method === 'POST') {
    const body = await readJsonBody(req);
    const expectedBase =
      typeof body['baseRevision'] === 'string' ? body['baseRevision'] : metadata.activeRevision;
    const applied = await projectManager.approveProposal(
      decodeRouteSegment(approveMatch[1]),
      expectedBase,
    );
    writeJson(res, 200, applied);
    return;
  }

  const rejectMatch = /^\/proposals\/([^/]+)\/reject$/.exec(subPath);
  if (rejectMatch?.[1] && req.method === 'POST') {
    const body = await readJsonBody(req);
    const reason = typeof body['reason'] === 'string' ? body['reason'] : 'Rejected by reviewer';
    const rejected = await projectManager.rejectProposal(
      decodeRouteSegment(rejectMatch[1]),
      reason,
    );
    writeJson(res, 200, rejected);
    return;
  }

  writeJson(res, 404, { error: 'NOT_FOUND' });
}

/** Handles HTTP requests with loopback Host/Origin checks and bearer capability enforcement. */
export function handleLocalRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: ServerRuntimeConfig,
  actualPort: number,
  runtime?: ServerProjectRuntime,
  switcher?: ProjectSwitcher,
  localModels?: LocalModelManager,
  localTasks?: LocalTaskSupervisor,
  providerAccounts?: ProviderAccountManager,
  diagnostics?: DiagnosticsStore,
  telemetry?: TelemetryClient,
  isClosing?: () => boolean,
  shutdownSignal?: AbortSignal,
  generatedClips?: GeneratedClipMaker,
): void {
  if (!isAllowedHostHeader(req.headers.host, actualPort)) {
    writeJson(res, 403, { error: 'FORBIDDEN_HOST' });
    return;
  }

  const allowedPorts = config.allowedOriginsPorts.includes(actualPort)
    ? config.allowedOriginsPorts
    : [actualPort, ...config.allowedOriginsPorts];
  if (!isAllowedOriginHeader(req.headers.origin, allowedPorts)) {
    writeJson(res, 403, { error: 'FORBIDDEN_ORIGIN' });
    return;
  }

  if (
    typeof req.headers.origin === 'string' &&
    req.headers.origin.trim() &&
    typeof res.setHeader === 'function'
  ) {
    res.setHeader('access-control-allow-origin', req.headers.origin);
    res.setHeader('vary', 'Origin');
    res.setHeader('access-control-allow-methods', CORS_ALLOWED_METHODS);
    res.setHeader('access-control-allow-headers', 'authorization, content-type, range');
    res.setHeader(
      'access-control-expose-headers',
      'content-range, content-length, accept-ranges, x-kator-template-duration, x-kator-template-motion, x-kator-title-entrance',
    );
  }

  if (req.method === 'OPTIONS') {
    const preflightHeaders =
      typeof req.headers.origin === 'string' && req.headers.origin.trim()
        ? {
            'access-control-allow-origin': req.headers.origin,
            vary: 'Origin',
            'access-control-allow-methods': CORS_ALLOWED_METHODS,
            'access-control-allow-headers': 'authorization, content-type, range',
            'access-control-expose-headers':
              'content-range, content-length, accept-ranges, x-kator-template-duration, x-kator-template-motion, x-kator-title-entrance',
            // Without this the browser repeats the preflight every few seconds, adding a round
            // trip to most editor requests. Origins are still checked on every request.
            'access-control-max-age': '600',
          }
        : undefined;
    res.writeHead(204, preflightHeaders);
    res.end();
    return;
  }

  // The built editor is served by this same loopback origin. The bootstrap route is the only
  // unauthenticated data response, and only when the launcher explicitly opts into serving both
  // the static editor and its bootstrap. Headless and agent-facing servers keep it disabled.
  const requestPath = req.url?.split('?')[0] ?? '/';
  if (CONNECTION_BOOTSTRAP_ROUTES.has(requestPath)) {
    if (!config.webRoot || config.connectionBootstrap !== true) {
      writeJson(res, 404, { error: 'NOT_FOUND' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }
    const fetchSite = req.headers['sec-fetch-site'];
    const normalizedFetchSite =
      typeof fetchSite === 'string' ? fetchSite.trim().toLowerCase() : undefined;
    const origin = req.headers.origin?.trim().toLowerCase();
    const expectedOrigin = `http://${req.headers.host?.trim().toLowerCase() ?? ''}`;
    if (
      (normalizedFetchSite !== undefined &&
        normalizedFetchSite !== 'same-origin' &&
        normalizedFetchSite !== 'none') ||
      (origin !== undefined && origin !== '' && origin !== expectedOrigin)
    ) {
      writeJson(res, 403, { error: 'FORBIDDEN_ORIGIN' });
      return;
    }
    const baseOrigin = `http://${formatLoopbackHostForUrl(config.host)}:${String(actualPort)}`;
    const payload = JSON.stringify({
      serverUrl: baseOrigin,
      projectId: runtime?.projectManager.readState().metadata.projectId ?? '',
      token: config.capabilityToken,
    });
    res.writeHead(200, {
      ...WEB_SECURITY_HEADERS,
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(Buffer.byteLength(payload)),
    });
    if (req.method === 'HEAD') res.end();
    else res.end(payload);
    return;
  }
  if (config.webRoot) {
    try {
      if (tryServeWebAsset(req, res, config.webRoot)) return;
    } catch (error) {
      if (!res.headersSent) {
        const message = redactSensitiveText(error instanceof Error ? error.message : String(error));
        writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
      } else {
        res.destroy();
      }
      return;
    }
  }

  // Resolve staged proposal assets (sound effects, generated speech/clips) only AFTER verifying
  // the per-asset signed grant so unauthorized requests never trigger proposal lookups.
  const metadataForMediaRequest = async (
    targetRuntime: ServerProjectRuntime,
    mediaUrl: URL,
    projectId: string,
    assetId: string,
  ): Promise<ReturnType<ProjectManager['readState']>['metadata']> => {
    const base = targetRuntime.projectManager.readState().metadata;
    const proposalId = mediaUrl.searchParams.get('proposalId');
    if (
      !proposalId ||
      projectId !== base.projectId ||
      !mediaSignerFor(targetRuntime).verify(mediaUrl.searchParams.get('grant'), projectId, assetId)
    ) {
      return base;
    }
    const proposal = targetRuntime.projectManager.store.getProposal(proposalId);
    if (!proposal || proposal.projectId !== base.projectId) return base;
    return targetRuntime.projectManager.proposalMetadata(base, proposal);
  };
  const withMediaMetadata = (
    targetRuntime: ServerProjectRuntime,
    mediaUrl: URL,
    projectId: string,
    assetId: string,
    fn: (metadata: ReturnType<ProjectManager['readState']>['metadata']) => void,
  ): void => {
    const base = targetRuntime.projectManager.readState().metadata;
    const proposalId = mediaUrl.searchParams.get('proposalId');
    if (
      !proposalId ||
      projectId !== base.projectId ||
      !mediaSignerFor(targetRuntime).verify(mediaUrl.searchParams.get('grant'), projectId, assetId)
    ) {
      fn(base);
      return;
    }
    const proposal = targetRuntime.projectManager.store.getProposal(proposalId);
    if (!proposal || proposal.projectId !== base.projectId) {
      fn(base);
      return;
    }
    void targetRuntime.projectManager.proposalMetadata(base, proposal).then(
      (resolved) => {
        try {
          fn(resolved);
        } catch {
          if (!res.headersSent) writeJson(res, 500, { error: 'INTERNAL_ERROR' });
          else res.destroy();
        }
      },
      () => {
        if (!res.headersSent) writeJson(res, 500, { error: 'INTERNAL_ERROR' });
      },
    );
  };

  // 540p short-GOP editing proxy using the same per-asset grant as the media route.
  const proxyMatch = runtime ? MEDIA_PROXY_ROUTE.exec(req.url?.split('?')[0] ?? '') : null;
  if (runtime && proxyMatch?.[1] && proxyMatch[2]) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      writeJson(res, 403, { error: 'FORBIDDEN_ORIGIN' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://kator.invalid');
    const projectId = proxyMatch[1];
    const assetId = proxyMatch[2];
    const signer = mediaSignerFor(runtime);
    const baseMetadata = runtime.projectManager.readState().metadata;
    if (
      projectId !== baseMetadata.projectId ||
      !signer.verify(url.searchParams.get('grant'), projectId, assetId)
    ) {
      writeJson(res, 401, { error: 'UNAUTHORIZED' });
      return;
    }
    const manager = proxyManagerFor(runtime, projectId);
    void (async () => {
      let releaseLease: (() => void) | undefined;
      try {
        const metadata = await metadataForMediaRequest(runtime, url, projectId, assetId);
        const asset = metadata.assets.find((item) => item.assetId === assetId);
        if (!asset) {
          writeJson(res, 404, { error: 'NOT_FOUND' });
          return;
        }
        // The proxy carries the audio the asset plays (ADR-M1-02); a Matroska original whose
        // audio is not chosen yet is refused with a clear code, never built from a guess.
        let request: ProxyPreparationRequest;
        try {
          request = await proxyRequestFor(runtime, asset);
        } catch (selectionError) {
          if (selectionError instanceof AudioSelectionError) {
            if (!res.headersSent && !res.destroyed) {
              writeJson(res, 409, {
                error: selectionError.code,
                candidates: selectionError.candidates,
              });
            }
            return;
          }
          throw selectionError;
        }
        // This route never holds a request for a whole build. A built proxy is served; otherwise
        // the build is started (or joined) and, after a short wait for a quick build, the caller
        // gets its state (202) to poll. A failed build reports its closed code (503).
        const preparations = proxyPreparationsFor(manager);
        let result = manager.leaseReadyProxy(request);
        if (!result) {
          let status = preparations.prepare(request);
          const deadline = Date.now() + PROXY_QUICK_WAIT_MS;
          while (
            status.state !== 'ready' &&
            status.state !== 'failed' &&
            status.state !== 'cancelled' &&
            Date.now() < deadline &&
            !res.destroyed
          ) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            status = preparations.status(request);
          }
          // Only a proxy that is on disk and leased is served; this route never builds inline.
          result = status.state === 'ready' ? manager.leaseReadyProxy(request) : null;
          if (!result) {
            if (res.headersSent || res.destroyed) return;
            if (status.state === 'failed') {
              writeJson(res, 503, { error: status.error ?? 'PROXY_UNAVAILABLE' });
            } else {
              res.setHeader('retry-after', '2');
              const pending = status.state === 'ready' ? preparations.status(request) : status;
              writeJson(res, pending.state === 'cancelled' ? 409 : 202, {
                ...pending,
                audio: proxyAudioKey(request),
              });
            }
            return;
          }
        }
        releaseLease = result.releaseLease;
        if (res.destroyed || res.writableEnded) {
          releaseLease();
          return;
        }
        const handedOffLease = releaseLease;
        releaseLease = undefined;
        let leaseTransferred = false;
        try {
          serveDerivedFile(req, res, {
            url,
            metadata,
            projectId,
            assetId,
            signer,
            filePath: result.filePath,
            contentType: 'video/mp4',
            acquireLease: () => {
              leaseTransferred = true;
              return handedOffLease;
            },
          });
        } catch (serveErr) {
          if (!leaseTransferred) handedOffLease();
          throw serveErr;
        }
      } catch {
        releaseLease?.();
        if (!res.headersSent && !res.destroyed) {
          writeJson(res, 503, { error: 'PROXY_UNAVAILABLE' });
        }
      }
    })();
    return;
  }

  // Low-resolution JPEG contact sheet for fast-drag scrubbing.
  const sheetMatch = runtime ? MEDIA_CONTACT_SHEET_ROUTE.exec(req.url?.split('?')[0] ?? '') : null;
  if (runtime && sheetMatch?.[1] && sheetMatch[2]) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      writeJson(res, 403, { error: 'FORBIDDEN_ORIGIN' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://kator.invalid');
    const metadata = runtime.projectManager.readState().metadata;
    const projectId = sheetMatch[1];
    const assetId = sheetMatch[2];
    const signer = mediaSignerFor(runtime);
    if (
      projectId !== metadata.projectId ||
      !signer.verify(url.searchParams.get('grant'), projectId, assetId)
    ) {
      writeJson(res, 401, { error: 'UNAUTHORIZED' });
      return;
    }
    const asset = metadata.assets.find((item) => item.assetId === assetId);
    if (!asset) {
      writeJson(res, 404, { error: 'NOT_FOUND' });
      return;
    }
    const assetDurationSeconds =
      asset.duration && asset.duration.rateDenominator > 0
        ? (Number(asset.duration.ticks) * asset.duration.rateDenominator) /
          asset.duration.rateNumerator
        : 10;
    const manager = proxyManagerFor(runtime, projectId);
    // A long clip the editor plays from its preview proxy gets a scrub sheet read from that proxy
    // (one seek per tile). It is never made from the original instead: without a ready proxy the
    // answer is 409. Short sources, and clips played from the original, keep the full-decode sheet.
    const fromProxy =
      url.searchParams.get('source') === 'proxy' &&
      assetDurationSeconds > PROXY_SCRUB_SHEET_MIN_DURATION_SECONDS;
    const aborter = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) aborter.abort();
    };
    res.once('close', onClose);
    if (res.destroyed || req.destroyed) aborter.abort();
    void (async () => {
      try {
        const sheet = fromProxy
          ? await (async () => {
              const request = await proxyRequestFor(runtime, asset);
              if (aborter.signal.aborted) throw new Error('FFmpeg job aborted');
              return manager.ensureProxyScrubSheet({
                proxyPath: manager.proxyPath(request),
                durationSeconds: assetDurationSeconds,
                frameRate: request.fps ?? 30,
                signal: aborter.signal,
              });
            })()
          : await manager.ensureContactSheet({
              sourcePath: asset.locator,
              fingerprint: asset.sha256,
              durationSeconds: Math.max(0.5, assetDurationSeconds),
              signal: aborter.signal,
            });
        if (aborter.signal.aborted || res.destroyed || res.writableEnded) return;
        if (url.searchParams.get('meta') === '1') {
          writeJson(res, 200, {
            assetId,
            intervalSeconds: sheet.intervalSeconds,
            cols: sheet.cols,
            rows: sheet.rows,
            tileWidth: sheet.tileWidth,
            tileHeight: sheet.tileHeight,
            frameCount: sheet.frameCount,
            durationSeconds: sheet.durationSeconds,
          });
          return;
        }
        serveDerivedFile(req, res, {
          url,
          metadata,
          projectId,
          assetId,
          signer,
          filePath: sheet.imagePath,
          contentType: 'image/jpeg',
          acquireLease: (p) => manager.acquireLease(p),
        });
      } catch (error) {
        if (aborter.signal.aborted || res.headersSent || res.destroyed || res.writableEnded) return;
        if (error instanceof Error && error.message === 'PREVIEW_PROXY_NOT_READY') {
          writeJson(res, 409, { error: 'PREVIEW_PROXY_NOT_READY' });
        } else {
          writeJson(res, 503, { error: 'CONTACT_SHEET_UNAVAILABLE' });
        }
      } finally {
        res.off('close', onClose);
      }
    })();
    return;
  }

  // Waveform peaks use the same per-asset grant as the media they describe.
  const peaksMatch = runtime ? MEDIA_PEAKS_ROUTE.exec(req.url?.split('?')[0] ?? '') : null;
  if (runtime && peaksMatch?.[1] && peaksMatch[2]) {
    try {
      const peaksUrl = new URL(req.url ?? '/', 'http://kator.invalid');
      const projectId = peaksMatch[1];
      const assetId = peaksMatch[2];
      withMediaMetadata(runtime, peaksUrl, projectId, assetId, (metadata) => {
        serveMediaPeaks(req, res, {
          url: peaksUrl,
          metadata,
          projectId,
          assetId,
          signer: mediaSignerFor(runtime),
          resolveAudio: (asset) => resolvePlaybackAudio(asset, streamInventoryFor(runtime)),
        });
      });
    } catch {
      if (!res.headersSent) writeJson(res, 500, { error: 'INTERNAL_ERROR' });
    }
    return;
  }

  // Beats are worked out only when asked for, behind the same grant.
  const beatsMatch = runtime ? MEDIA_BEATS_ROUTE.exec(req.url?.split('?')[0] ?? '') : null;
  if (runtime && beatsMatch?.[1] && beatsMatch[2]) {
    try {
      serveMediaBeats(req, res, {
        url: new URL(req.url ?? '/', 'http://kator.invalid'),
        metadata: runtime.projectManager.readState().metadata,
        projectId: beatsMatch[1],
        assetId: beatsMatch[2],
        signer: mediaSignerFor(runtime),
        resolveAudio: (asset) => resolvePlaybackAudio(asset, streamInventoryFor(runtime)),
      });
    } catch {
      if (!res.headersSent) writeJson(res, 500, { error: 'INTERNAL_ERROR' });
    }
    return;
  }

  // Stream inventory (every audio, video and subtitle stream), behind the same per-asset grant.
  const streamsMatch = runtime ? MEDIA_STREAMS_ROUTE.exec(req.url?.split('?')[0] ?? '') : null;
  if (runtime && streamsMatch?.[1] && streamsMatch[2]) {
    try {
      serveMediaStreams(req, res, {
        url: new URL(req.url ?? '/', 'http://kator.invalid'),
        metadata: runtime.projectManager.readState().metadata,
        projectId: streamsMatch[1],
        assetId: streamsMatch[2],
        signer: mediaSignerFor(runtime),
        store: streamInventoryFor(runtime),
      });
    } catch {
      if (!res.headersSent) writeJson(res, 500, { error: 'INTERNAL_ERROR' });
    }
    return;
  }

  // Extracted audio (analysis and editing profiles), prepared on demand behind the asset grant.
  const audioFileMatch = runtime ? MEDIA_AUDIO_FILE_ROUTE.exec(req.url?.split('?')[0] ?? '') : null;
  const audioMatch = runtime ? MEDIA_AUDIO_ROUTE.exec(req.url?.split('?')[0] ?? '') : null;
  const audioRoute = audioFileMatch ?? audioMatch;
  if (runtime && audioRoute?.[1] && audioRoute[2]) {
    try {
      const audioUrl = new URL(req.url ?? '/', 'http://kator.invalid');
      const projectId = audioRoute[1];
      const assetId = audioRoute[2];
      withMediaMetadata(runtime, audioUrl, projectId, assetId, (metadata) => {
        const input = {
          url: audioUrl,
          metadata,
          projectId,
          assetId,
          signer: mediaSignerFor(runtime),
          store: audioExtractionFor(runtime),
        };
        if (audioFileMatch) serveMediaAudioFile(req, res, input);
        else serveMediaAudio(req, res, input);
      });
    } catch {
      if (!res.headersSent) writeJson(res, 500, { error: 'INTERNAL_ERROR' });
    }
    return;
  }

  // Thumbnails and filmstrip sprites, also behind the per-asset grant.
  const framesMatch = runtime ? MEDIA_FRAMES_ROUTE.exec(req.url?.split('?')[0] ?? '') : null;
  if (runtime && framesMatch?.[1] && framesMatch[2] && framesMatch[3]) {
    try {
      const framesUrl = new URL(req.url ?? '/', 'http://kator.invalid');
      const projectId = framesMatch[1];
      const assetId = framesMatch[2];
      const kind = framesMatch[3] === 'thumbnail' ? 'thumbnail' : 'filmstrip';
      withMediaMetadata(runtime, framesUrl, projectId, assetId, (metadata) => {
        serveMediaFrames(req, res, {
          url: framesUrl,
          metadata,
          projectId,
          assetId,
          kind,
          signer: mediaSignerFor(runtime),
          service: mediaFramesFor(runtime),
        });
      });
    } catch {
      if (!res.headersSent) writeJson(res, 500, { error: 'INTERNAL_ERROR' });
    }
    return;
  }

  // A finished export, behind a grant issued only for that export.
  const exportMatch = runtime ? EXPORT_FILE_ROUTE.exec(req.url?.split('?')[0] ?? '') : null;
  if (runtime && exportMatch?.[1] && exportMatch[2]) {
    const url = new URL(req.url ?? '/', 'http://kator.invalid');
    const job = mediaExportManagers.get(runtime)?.getJob(exportMatch[2]);
    // `part` picks one file of a split export, from 1; anything else finds no file.
    const partParam = url.searchParams.get('part');
    const exportedFile =
      partParam === null
        ? job?.outputPath
        : /^[1-9]\d{0,3}$/.test(partParam)
          ? job?.outputPaths?.[Number(partParam) - 1]
          : undefined;
    if (url.searchParams.get('download') === '1' && exportedFile) {
      const filename = path.basename(exportedFile);
      const ascii = filename.replace(/[^A-Za-z0-9._ -]/g, '_');
      res.setHeader(
        'content-disposition',
        `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
    }
    serveDerivedFile(req, res, {
      url,
      metadata: runtime.projectManager.readState().metadata,
      projectId: exportMatch[1],
      assetId: `export:${exportMatch[2]}`,
      signer: mediaSignerFor(runtime),
      filePath: exportedFile ?? '',
      contentType: 'video/mp4',
    });
    return;
  }

  const renderedFileMatch = runtime
    ? /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/sessions\/([A-Za-z0-9_-]{1,80})\/rendered-clips\/(made-[a-f0-9]{64})$/.exec(
        req.url?.split('?')[0] ?? '',
      )
    : null;
  if (runtime && renderedFileMatch?.[1] && renderedFileMatch[2] && renderedFileMatch[3]) {
    const projectId = renderedFileMatch[1];
    const sessionId = renderedFileMatch[2];
    const mediaId = renderedFileMatch[3];
    const url = new URL(req.url ?? '/', 'http://kator.invalid');
    const signer = mediaSignerFor(runtime);
    const metadata = runtime.projectManager.readState().metadata;
    const preview = runtime.sessionManager.getRenderedClipPreview(
      sessionId,
      mediaId,
      url.searchParams.get('clientId'),
    );
    if (
      projectId !== metadata.projectId ||
      !preview ||
      !signer.verify(url.searchParams.get('grant'), projectId, preview.grantScope)
    ) {
      writeJson(res, 401, { error: 'UNAUTHORIZED' });
      return;
    }
    try {
      const hash = generatedClipHash(mediaId);
      const clip = hash && clipPreviewFile(runtime.projectManager.madeMediaDir, hash);
      serveDerivedFile(req, res, {
        url,
        metadata,
        projectId,
        assetId: preview.grantScope,
        signer,
        filePath: clip || '',
        contentType: 'video/mp4',
      });
    } catch {
      if (!res.headersSent) writeJson(res, 404, { error: 'MISSING_ASSET' });
      else res.destroy();
    }
    return;
  }

  // Media elements cannot send the bearer token; this route checks a per-asset grant instead.
  const mediaMatch = runtime ? MEDIA_ROUTE.exec(req.url?.split('?')[0] ?? '') : null;
  if (runtime && mediaMatch?.[1] && mediaMatch[2]) {
    let mediaUrl: URL;
    try {
      mediaUrl = new URL(req.url ?? '/', 'http://kator.invalid');
    } catch {
      writeJson(res, 400, { error: 'BAD_REQUEST' });
      return;
    }
    try {
      const projectId = mediaMatch[1];
      const assetId = mediaMatch[2];
      withMediaMetadata(runtime, mediaUrl, projectId, assetId, (metadata) => {
        serveProjectMedia(req, res, {
          url: mediaUrl,
          metadata,
          projectId,
          assetId,
          signer: mediaSignerFor(runtime),
        });
      });
    } catch {
      if (!res.headersSent) writeJson(res, 500, { error: 'INTERNAL_ERROR' });
      else res.destroy();
    }
    return;
  }

  const fromCommand =
    config.commandKey !== undefined &&
    verifyCapabilityToken(req.headers.authorization, config.commandKey);
  const fromAgent =
    config.mcpKey !== undefined && verifyCapabilityToken(req.headers.authorization, config.mcpKey);
  if (
    !fromCommand &&
    !fromAgent &&
    !verifyCapabilityToken(req.headers.authorization, config.capabilityToken)
  ) {
    writeJson(res, 401, { error: 'UNAUTHORIZED' });
    return;
  }

  const baseOrigin = `http://${formatLoopbackHostForUrl(config.host)}:${String(actualPort)}`;
  const rawUrl = req.url ?? '/';
  let url: URL;
  try {
    url = new URL(rawUrl, baseOrigin);
  } catch {
    writeJson(res, 400, { error: 'BAD_REQUEST' });
    return;
  }

  // Reject absolute-form proxy requests targeting an unexpected origin.
  if (url.origin !== baseOrigin) {
    writeJson(res, 400, { error: 'BAD_REQUEST' });
    return;
  }

  if (
    (fromCommand && !commandMayCall(req.method, url.pathname)) ||
    (fromAgent && !agentMayCall(req.method, url.pathname))
  ) {
    writeJson(res, 403, { error: 'PERMISSION_DENIED' });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    writeJson(res, 200, createServerHealthPayload(config));
    return;
  }

  if (url.pathname === '/api/activity' && req.method === 'GET') {
    writeJson(res, 200, { active: runningActivity(runtime, localModels, localTasks) });
    return;
  }

  if (url.pathname === '/api/agents' || url.pathname.startsWith('/api/agents/')) {
    void handleOutsideAgentsRequest(req, res, url, runtime).catch(() =>
      writeJson(res, 500, { error: 'INTERNAL_ERROR' }),
    );
    return;
  }

  if (url.pathname.startsWith('/api/provider-accounts')) {
    void handleProviderAccountsRequest(req, res, url, providerAccounts, () =>
      runningActivity(runtime, localModels, localTasks),
    ).catch((err: unknown) => {
      if (err instanceof ServerOperationError) {
        writeJson(res, err.statusCode, { error: err.code, message: err.message });
      } else {
        writeJson(res, 500, { error: 'INTERNAL_ERROR' });
      }
    });
    return;
  }

  if (url.pathname === '/api/library/native-grants' && req.method === 'POST') {
    const secretHeader = req.headers['x-kator-native-grant'];
    if (
      !switcher ||
      !verifyOpaqueSecret(
        typeof secretHeader === 'string' ? secretHeader : undefined,
        config.nativeGrantSecret,
      )
    ) {
      writeJson(res, 403, { error: 'PERMISSION_DENIED' });
      return;
    }
    void readJsonBody(req)
      .then((body) => {
        const paths = body['paths'];
        if (
          !Array.isArray(paths) ||
          !paths.every((item): item is string => typeof item === 'string')
        ) {
          throw new ServerOperationError(
            'PERMISSION_DENIED',
            'Native paths must be a list of absolute strings',
            403,
          );
        }
        writeJson(res, 200, { roots: switcher.library.grantPaths(paths) });
      })
      .catch((err: unknown) => {
        if (err instanceof ServerOperationError) {
          writeJson(res, err.statusCode, { error: err.code, message: err.message });
          return;
        }
        writeJson(res, 500, { error: 'INTERNAL_ERROR' });
      });
    return;
  }

  const diagnosticsStore = diagnostics ?? runtime?.sessionManager.diagnostics;
  if (diagnosticsStore && url.pathname === '/api/diagnostics') {
    if (req.method === 'GET') {
      void diagnosticsStore
        .exportBundle()
        .then((bundle) => writeJson(res, 200, bundle))
        .catch((err: unknown) => {
          const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
          writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
        });
      return;
    }
    writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    return;
  }

  if (diagnosticsStore && url.pathname === '/api/diagnostics/clear' && req.method === 'POST') {
    void diagnosticsStore
      .clear()
      .then(async (clearResult) => {
        const bundle = await diagnosticsStore.exportBundle();
        writeJson(res, clearResult.cleared ? 200 : 500, {
          ...clearResult,
          bundle,
        });
      })
      .catch((err: unknown) => {
        const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
        writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
      });
    return;
  }

  if (diagnosticsStore && url.pathname === '/api/diagnostics/settings' && req.method === 'POST') {
    void readJsonBody(req)
      .then((body) => {
        if (typeof body['enabled'] !== 'boolean') {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            'diagnostics settings require boolean enabled',
            400,
          );
        }
        const updated = diagnosticsStore.setEnabled(body['enabled']);
        writeJson(res, updated.persisted ? 200 : 500, updated);
      })
      .catch((err: unknown) => {
        if (err instanceof ServerOperationError) {
          writeJson(res, err.statusCode, { error: err.code, message: err.message });
          return;
        }
        const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
        writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
      });
    return;
  }

  if (diagnosticsStore && url.pathname === '/api/diagnostics/crash' && req.method === 'POST') {
    void readJsonBody(req)
      .then((body) => {
        const keys = Object.keys(body);
        if (keys.length !== 1 || keys[0] !== 'code' || !isTelemetryCrashCode(body['code'])) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            'diagnostics crash report requires only a valid code',
            400,
          );
        }
        if (!diagnosticsStore.isEnabled()) {
          writeJson(res, 200, { recorded: false });
          return;
        }
        const recorded = appendCrashRecord(
          diagnosticsStore.getDiagnosticsDir(),
          body['code'],
          formatUtcDay(Date.now()),
        );
        writeJson(res, 200, { recorded });
      })
      .catch((err: unknown) => {
        if (err instanceof ServerOperationError) {
          writeJson(res, err.statusCode, { error: err.code, message: err.message });
          return;
        }
        const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
        writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
      });
    return;
  }

  if (telemetry && url.pathname === '/api/telemetry') {
    if (req.method === 'GET') {
      void telemetry
        .getStatus()
        .then((status) => writeJson(res, 200, status))
        .catch((err: unknown) => {
          const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
          writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
        });
      return;
    }
    writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    return;
  }

  if (telemetry && url.pathname === '/api/telemetry/disclosure' && req.method === 'POST') {
    const persisted = telemetry.markDisclosureSeen();
    writeJson(res, persisted ? 200 : 500, { persisted });
    return;
  }

  if (telemetry && url.pathname === '/api/telemetry/locale' && req.method === 'POST') {
    void readJsonBody(req)
      .then((body) => {
        const keys = Object.keys(body);
        if (keys.length !== 1 || keys[0] !== 'locale' || !isTelemetryLocale(body['locale'])) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            'telemetry locale requires only en or km',
            400,
          );
        }
        const updated = telemetry.setLocale(body['locale']);
        writeJson(res, updated.persisted ? 200 : 500, updated);
      })
      .catch((err: unknown) => {
        if (err instanceof ServerOperationError) {
          writeJson(res, err.statusCode, { error: err.code, message: err.message });
          return;
        }
        const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
        writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
      });
    return;
  }

  if (telemetry && url.pathname === '/api/telemetry/settings' && req.method === 'POST') {
    void readJsonBody(req)
      .then((body) => {
        if (!isTelemetryLevel(body['level'])) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            'telemetry settings require level off, basic, or full',
            400,
          );
        }
        const updated = telemetry.setLevel(body['level']);
        writeJson(res, updated.persisted ? 200 : 500, updated);
      })
      .catch((err: unknown) => {
        if (err instanceof ServerOperationError) {
          writeJson(res, err.statusCode, { error: err.code, message: err.message });
          return;
        }
        const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
        writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
      });
    return;
  }

  if (switcher && /^\/api\/uploads(?:\/|$)/.test(url.pathname)) {
    void handleUploadsRequest(req, res, url, switcher.library).catch((err: unknown) => {
      if (err instanceof ServerOperationError) {
        writeJson(res, err.statusCode, { error: err.code, message: err.message });
        return;
      }
      writeJson(res, 500, {
        error: 'INTERNAL_ERROR',
        message: 'Kator could not check which projects use these uploads.',
      });
    });
    return;
  }

  if (switcher && url.pathname === '/api/preview-storage') {
    void handlePreviewStorageRequest(req, res, runtime).catch((err: unknown) => {
      if (err instanceof ServerOperationError) {
        writeJson(res, err.statusCode, { error: err.code, message: err.message });
        return;
      }
      writeJson(res, 500, {
        error: 'INTERNAL_ERROR',
        message: 'Kator could not change preview storage.',
      });
    });
    return;
  }

  if (localModels && url.pathname === '/api/hardware' && req.method === 'GET') {
    void (async () =>
      writeJson(
        res,
        200,
        await readHardware({
          storageDir: localModels.modelsDir,
          localAi: (await localTasks?.hardware()) ?? {
            devices: [],
            uses: { transcription: null, voice: null, gpu: null, canAddCuda: false },
          },
        }),
      ))().catch(() =>
      writeJson(res, 500, {
        error: 'INTERNAL_ERROR',
        message: 'Kator could not read this computer.',
      }),
    );
    return;
  }

  if (localModels && url.pathname.startsWith('/api/models')) {
    void handleLocalModelsRequest(req, res, url, localModels, switcher, localTasks).catch(
      (err: unknown) => {
        if (err instanceof ServerOperationError) {
          writeJson(res, err.statusCode, { error: err.code, message: err.message });
          return;
        }
        const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
        writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
      },
    );
    return;
  }

  if (localTasks && url.pathname.startsWith('/api/local-tasks')) {
    handleLocalTasksRequest(req, res, url, localTasks);
    return;
  }

  if (localModels && url.pathname.startsWith('/api/dubbing')) {
    const activeProject = switcher?.current();
    const translationProvider = activeProject?.sessionManager.hasLiveTranslationProvider()
      ? createSessionTranslationProvider(activeProject.sessionManager)
      : undefined;
    void dubbingController
      .handleRequest(req, res, url, {
        models: localModels,
        tasks: localTasks,
        stateDir: resolveStateDir(),
        placement: (assetId, request) => {
          if (!activeProject || activeProject !== switcher?.current()) return null;
          const state = activeProject.projectManager.readState();
          const hit = resolveDubPlacement(state, assetId, request.clipId, request.revision);
          if (!hit) return null;
          const { atMs, inMs, durationMs } = hit;
          const options: { value: string; label: string }[] = [];
          const candidates = new Map<string, readonly DubLine[]>();
          const add = (value: string, label: string, lines: readonly DubLine[] | null) => {
            if (!lines?.length) return;
            candidates.set(value, lines);
            options.push({ value, label: label + ' · ' + lines.length + ' lines' });
          };
          const asset = state.metadata.assets.find((item) => item.assetId === assetId)!;
          const agentSignature = agentDubSignature(request.clipId, inMs, durationMs);
          const agentScope = dubbingScope(
            state.metadata.projectId,
            assetId,
            asset.sha256 + ':' + agentSignature,
          );
          // Its lines are in the saved dub, so there are none to start from.
          if (dubSaved(resolveStateDir(), agentScope))
            options.push({ value: AGENT_DUB_SOURCE, label: 'Agent’s dub' });
          add('captions', 'Timeline subtitles', linesInRange(hit.captions, atMs, durationMs));
          for (const saved of transcriptStoreFor(activeProject).list()) {
            const t = saved.transcript;
            if (
              t.asset.assetId !== assetId ||
              transcriptStatus(saved, state.metadata.assets) !== 'current'
            )
              continue;
            const review = transcriptReviewFor(activeProject).get(t);
            const lines = effectiveTranscriptCues(t, review)
              .filter((c) => c.status !== 'rejected')
              .map(({ cue }) => ({
                startMs: Math.round(rationalTimeToSeconds(cue.start) * 1000),
                endMs: Math.round(rationalTimeToSeconds(cue.end) * 1000),
                text: cue.text,
                speaker: cue.speaker,
              }));
            add(
              'transcript-' + t.transcriptId,
              (review ? 'Reviewed ' : '') +
                t.origin.kind.toUpperCase() +
                ' · ' +
                t.transcriptId.slice(-6),
              linesInRange(lines, inMs, durationMs),
            );
          }
          options.push({ value: 'speech', label: 'Analyze source audio' });
          const source = request.source === 'auto' ? options[0]!.value : request.source;
          if (!options.some((o) => o.value === source)) return null;
          const target = { clipId: request.clipId, revision: request.revision, source };
          const lines = candidates.get(source) ?? [];
          return {
            target,
            lines,
            placement: {
              atMs,
              inMs,
              durationMs,
              options,
              signature:
                source === AGENT_DUB_SOURCE
                  ? agentSignature
                  : sha256Hex(JSON.stringify([target, lines])),
            },
          };
        },
        checkpointIdentity: (assetId) => {
          if (!activeProject || switcher?.current() !== activeProject) return null;
          const { metadata } = activeProject.projectManager.readState();
          const asset = metadata.assets.find((item) => item.assetId === assetId);
          if (!asset) return null;
          return { projectId: metadata.projectId, fingerprint: asset.sha256 };
        },
        translationProvider,
        resolveTranslationProvider: (provider, model, reasoningEffort) => {
          const manager = activeProject?.sessionManager;
          if (
            !manager ||
            !isTranslationProvider(provider) ||
            !manager.availableProviders().includes(provider) ||
            !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(model)
          )
            return undefined;
          return createSessionTranslationProvider(manager, { provider, model, reasoningEffort });
        },
        resolveAssetPath: async (assetId) => {
          const active = switcher?.current();
          if (!active) return null;
          const hit = active.projectManager
            .readState()
            .metadata.assets.find((item) => item.assetId === assetId);
          return hit ? hit.locator : null;
        },
        acquireAsrCues: async (assetId, mode) => {
          const active = switcher?.current();
          if (!active || !localTasks) return [];
          const asset = active.projectManager
            .readState()
            .metadata.assets.find((item) => item.assetId === assetId);
          if (!asset) return [];
          const { transcript } = await acquireAsrTranscript({
            asset,
            durationSeconds: rationalTimeToSeconds(asset.duration),
            mode,
            language: null,
            range: undefined,
            models: localModels,
            tasks: localTasks,
            commit: (candidate) => candidate,
          });
          return transcript.cues.map((c) => ({
            startMs: Math.round(rationalTimeToSeconds(c.start) * 1000),
            endMs: Math.round(rationalTimeToSeconds(c.end) * 1000),
            text: c.text,
          }));
        },
        acquireOcrCues: async (assetId) => {
          const active = switcher?.current();
          if (!active || !localTasks) return [];
          const asset = active.projectManager
            .readState()
            .metadata.assets.find((item) => item.assetId === assetId);
          if (!asset) return [];
          const target = await ocrVideoTargetFor(active, asset);
          const scan = await acquireOcrSubtitle({
            allowEmpty: true,
            asset,
            durationSeconds: target.durationSeconds,
            width: target.width,
            height: target.height,
            region: undefined,
            language: null,
            models: localModels,
            tasks: localTasks,
            commit: (candidate) => candidate,
          });
          if (!scan) return [];
          return scan.transcript.cues.map((c) => ({
            startMs: Math.round(rationalTimeToSeconds(c.start) * 1000),
            endMs: Math.round(rationalTimeToSeconds(c.end) * 1000),
            text: c.text,
          }));
        },
        resolveVoiceReference: async (referenceId, grant) => {
          const builtin = await resolveBuiltinVoicePreset(referenceId, resolveStateDir(), {
            models: localModels,
            tasks: localTasks,
          });
          if (builtin) {
            return {
              audioPath: builtin.audioPath,
              referenceText: builtin.referenceText,
              authorized: true,
            };
          }
          const userVoice = await resolveUserVoiceForSynthesis(referenceId, resolveStateDir());
          if (userVoice) {
            return {
              audioPath: userVoice.audioPath,
              referenceText: userVoice.referenceText,
              authorized: true,
            };
          }
          const active = switcher?.current();
          if (!active || !grant || !grant.authorized || !grant.referenceText.trim()) return null;
          const targetAssetId = grant.assetId || referenceId;
          const asset = active.projectManager
            .readState()
            .metadata.assets.find((item) => item.assetId === targetAssetId);
          if (!asset) return null;
          return {
            audioPath: asset.locator,
            referenceText: grant.referenceText.trim(),
            authorized: true,
          };
        },
        stageProposal: async ({ session, mixAudioPath, baseRevision }) => {
          const active = switcher?.current();
          if (!active) throw new Error('NO_ACTIVE_PROJECT');
          return stageDubbingSessionProposal(active.projectManager, {
            session,
            mixAudioPath,
            baseRevision,
          });
        },
        readJsonBody,
        writeJson,
      })
      .catch((err: unknown) => {
        if (err instanceof ServerOperationError) {
          writeJson(res, err.statusCode, { error: err.code, message: err.message });
          return;
        }
        const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
        writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
      });
    return;
  }

  if (localModels && url.pathname === '/api/local-ai/ocr-readiness') {
    if (req.method !== 'GET') {
      writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }
    void handleOcrReadiness(res, localModels, localTasks).catch((err: unknown) => {
      const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
      writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
    });
    return;
  }

  if (localModels && url.pathname === '/api/local-ai/asr-readiness') {
    if (req.method !== 'GET') {
      writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }
    void handleAsrReadiness(res, localModels, localTasks).catch((err: unknown) => {
      const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
      writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
    });
    return;
  }

  if (localModels && url.pathname === '/api/local-ai/tts-readiness') {
    if (req.method !== 'GET') {
      writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }
    void handleTtsReadiness(res, localModels, localTasks).catch((err: unknown) => {
      const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
      writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
    });
    return;
  }

  if (localModels && url.pathname === '/api/local-ai/tts/generate') {
    if (req.method !== 'POST') {
      writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }
    void handleTtsGenerate(req, res, localModels, localTasks).catch((err: unknown) => {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.end(
          JSON.stringify({
            error: err instanceof TtsGenerationError ? err.code : 'TTS_GENERATION_FAILED',
          }) + '\n',
        );
        return;
      }
      if (err instanceof TtsGenerationError) {
        writeJson(res, TTS_ERROR_STATUS[err.code], { error: err.code });
        return;
      }
      const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
      writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
    });
    return;
  }

  const ttsOutputMatch = /^\/api\/local-ai\/tts\/output\/(tts-[a-f0-9]{16})$/.exec(url.pathname);
  if (localModels && ttsOutputMatch?.[1]) {
    if (req.method !== 'GET') {
      writeJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }
    const wavPath = path.join(resolveStateDir(), 'tts-outputs', `${ttsOutputMatch[1]}.wav`);
    if (!fs.existsSync(wavPath) || !fs.statSync(wavPath).isFile()) {
      writeJson(res, 404, { error: 'TTS_OUTPUT_NOT_FOUND' });
      return;
    }
    const stat = fs.statSync(wavPath);
    res.writeHead(200, {
      'Content-Type': 'audio/wav',
      'Content-Length': String(stat.size),
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(wavPath).pipe(res);
    return;
  }

  const isLibraryRequest = switcher !== undefined && /^\/api\/library(?:\/|$)/.test(url.pathname);
  if (isLibraryRequest || (runtime && url.pathname.startsWith('/api/projects/'))) {
    void (
      isLibraryRequest
        ? handleLibraryRequest(req, res, url, switcher)
        : handleProjectApiRequest(
            req,
            res,
            url,
            backgroundRuntimeFor(url, switcher) ?? runtime!,
            switcher,
            localModels,
            localTasks,
            fromCommand,
            isClosing,
            shutdownSignal,
            generatedClips,
          )
    ).catch((err: unknown) => {
      if (err instanceof ServerOperationError) {
        if (err.statusCode === 503 && isClosing?.()) {
          if (typeof res.setHeader === 'function' && !res.headersSent) {
            res.setHeader('connection', 'close');
          }
          if (!req.complete) {
            const closeIncomplete = () => {
              res.off('finish', closeIncomplete);
              res.off('close', closeIncomplete);
              if (!req.complete) req.destroy();
            };
            res.once('finish', closeIncomplete);
            res.once('close', closeIncomplete);
          }
        }
        writeJson(res, err.statusCode, { error: err.code, message: err.message });
        return;
      }
      const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
      writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
    });
    return;
  }

  writeJson(res, 404, { error: 'NOT_FOUND' });
}

/** The background project a request names, so its agent can be followed and answered. */
function backgroundRuntimeFor(
  url: URL,
  switcher: ProjectSwitcher | undefined,
): ServerProjectRuntime | undefined {
  const name = url.pathname.split('/')[3] ?? '';
  const agent = switcher
    ?.background()
    .find(({ projectId }) => projectId === name || encodeURIComponent(projectId) === name);
  return agent && switcher?.backgroundRuntime(agent.path);
}

/** Reports whether the OCR model and worker dependencies are ready before enabling the UI. */
async function handleOcrReadiness(
  res: ServerResponse,
  models: LocalModelManager,
  tasks: LocalTaskSupervisor | undefined,
): Promise<void> {
  const modelInstalled = await ocrModelAvailable(models);
  const worker = tasks?.workerAvailability() ?? {
    available: false,
    problem: 'worker-missing' as const,
  };
  const readiness: OcrReadiness = {
    modelInstalled,
    workerAvailable: worker.available,
    workerProblem: worker.problem,
  };
  writeJson(res, 200, readiness);
}

async function handleAsrReadiness(
  res: ServerResponse,
  models: LocalModelManager,
  tasks: LocalTaskSupervisor | undefined,
): Promise<void> {
  const [fastModelInstalled, accurateModelInstalled] = await Promise.all([
    asrModelAvailable(models, 'fast'),
    asrModelAvailable(models, 'accurate'),
  ]);
  const fastWorker = tasks?.asrWorkerAvailability('fast') ?? {
    available: false,
    problem: 'worker-missing' as const,
  };
  const accurateWorker = tasks?.asrWorkerAvailability('accurate') ?? {
    available: false,
    problem: 'worker-missing' as const,
  };
  writeJson(res, 200, {
    ...(kramaConfigured()
      ? { kramaAvailable: !!(await resolveKrama(models)) && !!tasks?.kramaAvailable?.() }
      : {}),
    fast: {
      modelInstalled: fastModelInstalled,
      workerAvailable: fastWorker.available,
      workerProblem: fastWorker.problem,
    },
    accurate: {
      modelInstalled: accurateModelInstalled,
      workerAvailable: accurateWorker.available,
      workerProblem: accurateWorker.problem,
    },
  });
}

async function handleTtsReadiness(
  res: ServerResponse,
  models: LocalModelManager,
  tasks: LocalTaskSupervisor | undefined,
): Promise<void> {
  const inventory = await speechInventory(models);
  const modelInstalled = inventory.premiumInstalled || inventory.pocketInstalled;
  const worker = tasks?.ttsWorkerAvailability() ?? {
    available: false,
    problem: 'worker-missing' as const,
  };
  const englishWorker = tasks?.kokoroWorkerAvailability() ?? {
    available: false,
    problem: 'worker-missing' as const,
  };
  writeJson(res, 200, {
    modelInstalled,
    workerAvailable: worker.available,
    workerProblem: worker.problem,
    englishWorkerAvailable: englishWorker.available,
    ...inventory,
    experimental: true as const,
  });
}

async function handleTtsGenerate(
  req: IncomingMessage,
  res: ServerResponse,
  models: LocalModelManager,
  tasks: LocalTaskSupervisor | undefined,
): Promise<void> {
  if (!tasks) throw new TtsGenerationError('TTS_WORKER_UNAVAILABLE');
  const body = (await readJsonBody(req)) as Record<string, unknown>;
  const stateDir = resolveStateDir();
  const outputDir = path.join(stateDir, 'tts-outputs');
  const controller = new AbortController();
  if (res.destroyed) return;
  res.once('close', () => controller.abort());
  const stream = body['stream'] === true;
  const onProgress = (progress: import('@kator/contracts').TtsProgress) => {
    if (stream && !res.destroyed) res.write(JSON.stringify({ progress }) + '\n');
  };
  if (stream) {
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-store');
    onProgress({ stage: 'preparing' });
  }
  const presetId =
    typeof body['voicePresetId'] === 'string' && body['voicePresetId'].trim()
      ? body['voicePresetId'].trim()
      : null;

  if (presetId && isKokoroVoiceId(presetId)) {
    const rawSpeed = body['speed'];
    const speed = typeof rawSpeed === 'number' && Number.isFinite(rawSpeed) ? rawSpeed : undefined;
    const { result } = await generateEnglishSpeech({
      text: body['text'],
      voiceId: presetId,
      speed,
      signal: controller.signal,
      onProgress,
      models,
      tasks,
      outputDir,
    });
    if (stream) {
      if (!res.destroyed) res.end(JSON.stringify({ generation: result }) + '\n');
      return;
    }
    writeJson(res, 200, { generation: result });
    return;
  }

  let referenceAudioPath = body['referenceAudioPath'];
  let referenceText = body['referenceText'];
  let referenceAuthorized = body['referenceAuthorized'];

  if (presetId) {
    const resolved =
      (await resolveBuiltinVoicePreset(presetId, stateDir, {
        models,
        tasks,
        signal: controller.signal,
      })) ?? (await resolveUserVoiceForSynthesis(presetId, stateDir));
    if (!resolved) {
      throw new TtsGenerationError('TTS_REFERENCE_INVALID');
    }
    referenceAudioPath = resolved.audioPath;
    referenceText = resolved.referenceText;
    referenceAuthorized = true;
  }

  const { result } = await generateKhmerSpeech({
    text: body['text'],
    quality:
      body['quality'] === 'fast'
        ? 'fast'
        : body['quality'] === 'balanced'
          ? 'balanced'
          : body['quality'] === 'draft'
            ? 'draft'
            : body['quality'] === 'studio'
              ? 'studio'
              : 'standard',
    signal: controller.signal,
    onProgress,
    referenceAudioPath,
    referenceText,
    referenceAuthorized,
    models,
    tasks,
    outputDir,
  });
  if (stream) res.end(JSON.stringify({ generation: result }) + '\n');
  else writeJson(res, 200, { generation: result });
}

let dubbingStageCounter = 0;

/**
 * Stages a Khmer dubbing session (captions + optional mixed audio track) as one reversible
 * proposal against canonical `film.html`. Rejects stale revisions before touching project state,
 * and replaces any existing clip on `audio-dub-km` so repeated staging never creates duplicate
 * tracks or overlapping clips.
 */
export async function stageDubbingSessionProposal(
  projectManager: ProjectManager,
  input: {
    readonly session: DubbingSession;
    readonly mixAudioPath: string | null;
    readonly baseRevision?: string | undefined;
  },
): Promise<{
  readonly proposalId: string;
  readonly status: string;
  readonly diagnostics?: readonly unknown[] | undefined;
}> {
  const { session, mixAudioPath, baseRevision } = input;
  const { metadata } = projectManager.readState();
  const target = session.target;
  const placement = target
    ? resolveDubPlacement(
        projectManager.readState(),
        session.assetId,
        target.clipId,
        target.revision,
      )
    : null;
  if (target && (!placement || !mixAudioPath))
    return { proposalId: 'rejected-' + session.sessionId, status: 'rejected' };
  const requestedBase = target?.revision ?? baseRevision ?? metadata.activeRevision;
  if (requestedBase !== metadata.activeRevision) {
    return {
      proposalId: `rejected-${session.sessionId}`,
      status: 'rejected',
    };
  }
  const commands: EditCommand[] = placement
    ? []
    : [
        {
          kind: 'setCaptions',
          trackId: 't-captions-km',
          cues: session.cues.map((c) => ({
            clipId: c.id,
            startMs: c.startMs,
            endMs: c.endMs,
            text: c.captionText.replace(/\|/g, '\n'),
            speaker: c.speakerId,
          })),
          style: {
            preset: 'outline',
            size: 6.5,
            bottom: 24,
            color: 'FFFFFF',
          },
        },
      ];
  dubbingStageCounter += 1;
  const stageSuffix = `${Date.now().toString(36)}-${String(dubbingStageCounter)}`;
  if (mixAudioPath) {
    const dubAsset = await projectManager.prepareGeneratedAudio(mixAudioPath, 'Khmer dub');
    const refreshed = projectManager.readState();
    const dubClipId = `dub-${session.sessionId.replace(/[^A-Za-z0-9_-]/g, '')}-${stageSuffix}`;
    // Lines of an agent's dub that the user changed take the place of the dub on the timeline.
    if (placement && target?.source === AGENT_DUB_SOURCE) {
      const placed = agentDubCommands(
        ...([refreshed.document, placement, dubAsset] as const),
        dubClipId.slice('dub-'.length),
        Boolean(session.separation),
      );
      if (!placed) return { proposalId: 'conflict-' + session.sessionId, status: 'rejected' };
      return stageDub(placed);
    }
    const existingDubTrack = refreshed.document.tracks.find((t) => t.id === DUB_TRACK);
    if (!existingDubTrack) {
      commands.push({
        kind: 'addTrack',
        trackId: DUB_TRACK,
        trackKind: 'audio',
      });
    } else {
      for (const existingClip of existingDubTrack.clips) {
        const start = rationalTimeToSeconds(existingClip.at);
        const end = start + rationalTimeToSeconds(clipTimelineDuration(existingClip));
        const at = placement ? rationalTimeToSeconds(placement.clip.at) : 0;
        const until =
          at + (placement ? placement.durationMs / 1000 : rationalTimeToSeconds(dubAsset.duration));
        if (end <= at || start >= until) continue;
        if (
          placement ||
          !existingClip.id.startsWith('dub-') ||
          start !== 0 ||
          Math.abs(end - until) > 0.001
        )
          return { proposalId: 'conflict-' + session.sessionId, status: 'rejected' };

        commands.push({
          kind: 'removeClip',
          clipId: existingClip.id,
        });
      }
    }
    const zero = createRationalTime(
      '0',
      dubAsset.duration.rateNumerator,
      dubAsset.duration.rateDenominator,
    );
    const sourceIn = placement && target?.source === 'speech' ? placement.clip.sourceIn : zero;
    const limit = placement
      ? target?.source === 'speech'
        ? placement.clip.sourceOut
        : subtractRationalTime(placement.clip.sourceOut, placement.clip.sourceIn)
      : dubAsset.duration;
    const sourceOut = compareRationalTime(limit, dubAsset.duration) > 0 ? dubAsset.duration : limit;
    commands.push({
      kind: 'insertClip',
      clipId: dubClipId,
      mediaId: dubAsset.assetId,
      trackId: DUB_TRACK,
      at: placement?.clip.at ?? zero,
      sourceIn,
      sourceOut,
    });
  }
  return stageDub(commands);

  async function stageDub(dubCommands: readonly EditCommand[]) {
    const proposal = await projectManager.stageProposal({
      sessionId: null,
      summary: `Khmer dubbing (${session.resolvedMode}, ${session.cues.length} cues)`,
      request: {
        requestId: `dub-stage-${session.sessionId}-${stageSuffix}`,
        projectId: metadata.projectId,
        actor: 'agent',
        baseRevision: requestedBase,
        commands: dubCommands,
      },
    });
    return {
      proposalId: proposal.proposalId,
      status: proposal.status,
      diagnostics: proposal.diff.diagnostics,
    };
  }
}

const dubbingController = new DubbingRouteController();

/** Provider versions, accounts and sign-in. Requests name a provider, never a program or a link. */
async function handleProviderAccountsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  accounts: ProviderAccountManager | undefined,
  activity: () => readonly ServerActivityKind[],
): Promise<void> {
  if (url.pathname === '/api/provider-accounts' && req.method === 'GET') {
    if (accounts && url.searchParams.get('preview') === '1') {
      writeJson(res, 200, accounts.preview());
      return;
    }
    const refresh = url.searchParams.get('refresh') === '1';
    writeJson(res, 200, accounts ? await accounts.list(refresh) : { accounts: [] });
    return;
  }
  if (accounts && url.pathname === '/api/provider-accounts/check' && req.method === 'POST') {
    writeJson(res, 200, await accounts.checkAgain());
    return;
  }
  const match =
    /^\/api\/provider-accounts\/(codex|claude|opencode|antigravity)\/(sign-in|code|open|cancel|sign-out|install|cancel-install)$/.exec(
      url.pathname,
    );
  if (!accounts || !match || req.method !== 'POST') {
    writeJson(res, 404, { error: 'NOT_FOUND' });
    return;
  }
  const provider = match[1] as LiveProviderKind;
  const action = match[2];
  if (
    (action === 'sign-in' || action === 'sign-out') &&
    activity().some((kind) => kind === 'agent' || kind === 'dubbing')
  ) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Finish or stop the running agent or dubbing work first',
      409,
    );
  }
  if (action === 'sign-in') accounts.startSignIn(provider);
  else if (action === 'code') accounts.submitCode(provider, (await readJsonBody(req))['code']);
  else if (action === 'open') accounts.openPage(provider);
  else if (action === 'cancel') accounts.cancelSignIn(provider);
  else if (action === 'install') accounts.install(provider);
  else if (action === 'cancel-install') accounts.cancelInstall(provider);
  else await accounts.signOut(provider);
  writeJson(res, 200, await accounts.list());
}

/** Machine-level local processing task list and cancellation; no task payload or path is exposed. */
function handleLocalTasksRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  supervisor: LocalTaskSupervisor,
): void {
  if (url.pathname === '/api/local-tasks' && req.method === 'GET') {
    writeJson(res, 200, supervisor.list());
    return;
  }
  const match = /^\/api\/local-tasks\/([A-Za-z0-9-]{1,80})\/cancel$/.exec(url.pathname);
  if (match?.[1] && req.method === 'POST') {
    const task = supervisor.cancel(match[1]);
    if (!task) {
      writeJson(res, 404, { error: 'LOCAL_TASK_NOT_FOUND' });
      return;
    }
    writeJson(res, 200, { task });
    return;
  }
  writeJson(res, 404, { error: 'NOT_FOUND' });
}

/** Stops a project's background work. Its manager is closed by whoever opened it. */
async function stopRuntime(
  runtime: ServerProjectRuntime,
  sharedDiagnostics?: DiagnosticsStore,
): Promise<void> {
  outsideAgentsFor(runtime).close();
  await cancelProjectMediaJobsAndWait(runtime.projectManager);
  await mediaExportManagers.get(runtime)?.cancelAllAndWait();
  await audioExtractionStores.get(runtime)?.cancelAll();
  // Kill running ffmpeg work first, so its pending requests finish and do not hold the
  // server open.
  mediaFrameServices.get(runtime)?.close();
  // Then end held UI polls; otherwise their open requests keep the server from closing.
  runtime.sessionManager.close();
  if (runtime.sessionManager.diagnostics !== sharedDiagnostics) {
    runtime.sessionManager.diagnostics.stopIdleRetention();
  }
}

/** Lets the editor create and open projects in a running server. */
export interface LibraryOptions {
  readonly providers?: (() => LibraryProviders) | undefined;
  readonly library: ProjectLibrary;
  /** Builds the agent sessions for a project opened from the editor. */
  readonly createSessionManager: (manager: ProjectManager) => SessionManager;
  /** Machine-level local model store; defaults to the app state directory's `models` folder. */
  readonly localModels?: LocalModelManager | undefined;
  /** Called after a switch, so the editor's connection file names the open project. */
  /** Without a lock, the project was in the background and is still published. */
  readonly onProjectOpened?: (
    opened: Pick<OpenedLibraryProject, 'metadata'> & Partial<Pick<OpenedLibraryProject, 'lock'>>,
  ) => void;
  /** Machine-level local processing task supervisor. */
  readonly localTasks?: LocalTaskSupervisor | undefined;
  /** Provider CLIs on this computer and their sign-in. */
  readonly providerAccounts?: ProviderAccountManager | undefined;
  /** App-profile diagnostic store; defaults to `<stateDir>/diagnostics` when library mode is enabled. */
  readonly diagnostics?: DiagnosticsStore | undefined;
  /** Remote telemetry client (Basic after disclosure by default); defaults to app-profile store when library mode is enabled. */
  readonly telemetry?: TelemetryClient | undefined;
}

async function handleLocalModelsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  manager: LocalModelManager,
  switcher: ProjectSwitcher | undefined,
  localTasks: LocalTaskSupervisor | undefined,
): Promise<void> {
  const unavailable = async (modelId: string): Promise<LocalModelUnavailable | null> => {
    if (modelId === CUDA_VOICE_ID)
      return localTasks ? await localTasks.cudaVoiceUnavailable() : 'runtime';
    if (modelId === 'krama-km') return managedKrama() ? null : 'windows-app';
    return null;
  };
  // Every model is always listed, with the reason where it cannot be installed.
  const send = async (response: LocalModelsResponse) => {
    const models = await Promise.all(
      response.models.map(async (m) => {
        const reason = m.state === 'not-installed' ? await unavailable(m.package.id) : null;
        return reason === null ? m : { ...m, unavailable: reason };
      }),
    );
    writeJson(res, 200, { ...response, models });
  };
  const assertInstallable = async (modelId: string) => {
    if ((await unavailable(modelId)) !== null)
      throw new ServerOperationError(
        'MODEL_UNAVAILABLE',
        modelId === CUDA_VOICE_ID
          ? 'NVIDIA acceleration is not available for this computer or is already included.'
          : 'Krama needs the Kator app for Windows.',
        400,
      );
  };
  if (url.pathname === '/api/models' && req.method === 'GET') {
    await send(await manager.list());
    return;
  }
  if (
    (url.pathname === '/api/models/download-whisper' || url.pathname === '/api/models/download') &&
    req.method === 'POST'
  ) {
    const body = await readJsonBody(req);
    const modelId = url.pathname.endsWith('-whisper')
      ? 'whisper-large-v3-turbo'
      : typeof body['modelId'] === 'string'
        ? body['modelId']
        : '';
    await assertInstallable(modelId);
    // `background` answers once the download is queued. An open request per waiting download would
    // use up the browser's connections to Kator.
    await send(
      body['background'] === true
        ? await manager.queueDownload(modelId, body['consent'])
        : await manager.installDownload(modelId, body['consent']),
    );
    return;
  }
  if (url.pathname === '/api/models/cancel' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const modelId = typeof body['modelId'] === 'string' ? body['modelId'] : '';
    manager.cancelDownload(modelId);
    await send(await manager.list());
    return;
  }
  if (url.pathname === '/api/models/import' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const modelId = body['modelId'];
    const sourceDir = body['sourceDir'];
    if (typeof modelId !== 'string' || !modelId.trim()) {
      throw new ServerOperationError('MODEL_INVALID', 'Choose a model to install.', 400);
    }
    if (typeof sourceDir !== 'string' || !sourceDir.trim()) {
      throw new ServerOperationError('MODEL_INVALID', 'Choose the model package folder.', 400);
    }
    const roots = switcher?.library.roots ?? browseRoots();
    const resolved = resolveBrowsable(sourceDir, roots);
    await assertInstallable(modelId);
    await send(await manager.importPackage(modelId, resolved));
    return;
  }
  if (url.pathname === '/api/models/verify' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const modelId = body['modelId'];
    if (typeof modelId !== 'string' || !modelId.trim()) {
      throw new ServerOperationError('MODEL_INVALID', 'Choose a model to verify.', 400);
    }
    await send(await manager.verifyPackage(modelId));
    return;
  }
  if (url.pathname === '/api/models/remove' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const modelId = body['modelId'];
    if (typeof modelId !== 'string' || !modelId.trim()) {
      throw new ServerOperationError('MODEL_INVALID', 'Choose a model to remove.', 400);
    }
    const remove = () => manager.removePackage(modelId);
    await send(
      modelId === CUDA_VOICE_ID && localTasks
        ? await localTasks.removingCudaVoice(
            path.join(manager.directoryFor(CUDA_VOICE_ID), CUDA_VOICE_BINARY),
            remove,
          )
        : await remove(),
    );
    return;
  }
  writeJson(res, 404, { error: 'NOT_FOUND' });
}

function createAgentMediaToolsHost(
  runtime: ServerProjectRuntime,
  localModels: LocalModelManager,
  localTasks: LocalTaskSupervisor | undefined,
  generatedClips: GeneratedClipMaker,
  speech: AgentSpeechMaker,
  dubber: AgentDubber,
): AgentMediaToolsHost {
  const store = transcriptStoreFor(runtime);
  const currentAssets = () => runtime.projectManager.readState().metadata.assets;
  return {
    getCapabilities: async () => {
      const [fastModelInstalled, accurateModelInstalled, ocrInstalled, inventory] =
        await Promise.all([
          asrModelAvailable(localModels, 'fast'),
          asrModelAvailable(localModels, 'accurate'),
          ocrModelAvailable(localModels),
          speechInventory(localModels),
        ]);
      const fastWorker = localTasks?.asrWorkerAvailability('fast') ?? {
        available: false,
        problem: 'worker-missing' as const,
      };
      const accurateWorker = localTasks?.asrWorkerAvailability('accurate') ?? {
        available: false,
        problem: 'worker-missing' as const,
      };
      const ocrWorker = localTasks?.workerAvailability() ?? {
        available: false,
        problem: 'worker-missing' as const,
      };
      const ttsWorker = localTasks?.ttsWorkerAvailability() ?? {
        available: false,
        problem: 'worker-missing' as const,
      };
      return {
        asr: {
          ...(kramaConfigured()
            ? {
                kramaAvailable:
                  !!(await resolveKrama(localModels)) && !!localTasks?.kramaAvailable(),
              }
            : {}),
          fast: {
            modelInstalled: fastModelInstalled,
            workerAvailable: fastWorker.available,
            ...(fastWorker.problem ? { workerProblem: fastWorker.problem } : {}),
          },
          accurate: {
            modelInstalled: accurateModelInstalled,
            workerAvailable: accurateWorker.available,
            ...(accurateWorker.problem ? { workerProblem: accurateWorker.problem } : {}),
          },
        },
        ocr: {
          modelInstalled: ocrInstalled,
          workerAvailable: ocrWorker.available,
          ...(ocrWorker.problem ? { workerProblem: ocrWorker.problem } : {}),
        },
        tts: {
          modelInstalled: inventory.premiumInstalled || inventory.pocketInstalled,
          workerAvailable: ttsWorker.available,
          ...(ttsWorker.problem ? { workerProblem: ttsWorker.problem } : {}),
          english: {
            modelInstalled: inventory.englishInstalled,
            workerAvailable: localTasks?.kokoroWorkerAvailability().available ?? false,
          },
        },
        translationProviderAvailable: runtime.sessionManager.hasLiveTranslationProvider(),
        generatedClipsAvailable: (await generatedClips.browser()) !== null,
        localModels: (await localModels.list()).models.map((entry) => ({
          id: entry.package.id,
          capability: entry.package.capability,
          name: entry.package.model,
          installed: entry.state === 'installed',
          downloadable: Boolean(entry.downloadable),
          downloadMb: Math.round((entry.package.downloadBytes ?? entry.package.totalBytes) / 1e6),
        })),
      };
    },
    generatedClips,
    speech,
    dubber,
    installLocalModel: async (modelId) => {
      const listed = await localModels.list();
      const entry = listed.models.find((item) => item.package.id === modelId);
      if (!entry) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          `Unknown local AI package "${modelId}"`,
          400,
        );
      }
      if (entry.state === 'installed') {
        return { status: 'already_installed', modelId, name: entry.package.model };
      }
      if (!entry.downloadable) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          `${entry.package.model} cannot be downloaded on this computer.`,
          503,
        );
      }
      await localModels.installDownload(modelId, true);
      return {
        status: 'installed',
        modelId,
        name: entry.package.model,
        downloadMb: Math.round((entry.package.downloadBytes ?? entry.package.totalBytes) / 1e6),
      };
    },
    getLocalTasks: () =>
      (localTasks?.list().tasks ?? []).map((task) => ({
        taskId: task.taskId,
        kind: task.kind,
        assetId: task.assetId,
        state: task.state,
        progress: task.progress,
        errorCode: task.errorCode,
      })),
    listAudioTracks: async (asset) => {
      const inventory = await streamInventoryFor(runtime).get(asset);
      return describeAudioTracks(asset, inventory);
    },
    selectAudioTrack: async ({ requestId, baseRevision, asset, streamIndex }) => {
      const inventory = await streamInventoryFor(runtime).get(asset);
      let selection: SelectedAudioStream | null = null;
      if (streamIndex !== null) {
        const stream = inventory.streams.find(
          (item) => item.index === streamIndex && item.codecType === 'audio',
        );
        if (!stream || stream.codecName === null) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            'That stream index is not an audio track',
            400,
          );
        }
        selection = { streamIndex: stream.index, codecName: stream.codecName };
      }
      const outcome = await runtime.projectManager.setAudioStream({
        requestId,
        baseRevision,
        assetId: asset.assetId,
        selection,
        inventory,
      });
      return {
        activeRevision: outcome.result.revisionId,
        streamIndex: selection?.streamIndex ?? null,
      };
    },
    listVoices: async () => {
      const custom = await listUserVoicePresets(resolveStateDir());
      return {
        builtin: (await listBuiltinVoicePresets(resolveStateDir())).map((p) => ({
          id: p.id,
          label: p.label,
          gender: p.gender,
          ageGroup: p.ageGroup,
          style: p.style,
        })),
        custom: custom.map((p) => ({
          id: p.id,
          label: p.label,
          gender: p.gender,
          style: p.style,
          durationMs: p.durationMs,
        })),
        ...((await userVoicesUnreadable(resolveStateDir())) ? { customUnreadable: true } : {}),
      };
    },
    detectSilences: async ({ asset, noiseDb, minDurationSec }) => {
      if (!originalIsPresent(asset.locator)) {
        throw new ServerOperationError('MISSING_ASSET', 'Original media file is unavailable', 404);
      }
      return detectSilenceIntervals(asset.locator, { noiseDb, minDurationSec });
    },
    findBeats: async (asset) => {
      try {
        return await mediaBeats.get(asset, (item) =>
          resolvePlaybackAudio(item, streamInventoryFor(runtime)),
        );
      } catch (err) {
        if (err instanceof AudioSelectionError) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            'Choose an audio track of this video first (list_audio_tracks)',
            409,
          );
        }
        const code = err instanceof AudioAnalysisRefusal ? err.code : '';
        throw new ServerOperationError(
          'MISSING_ASSET',
          code === 'AUDIO_TOO_LONG'
            ? 'Only the beat of files up to 20 minutes can be found'
            : code === 'MEDIA_UNAVAILABLE'
              ? 'The original media is not available'
              : 'This media has no sound that can be read',
          422,
        );
      }
    },
    sampleOcr: async ({ asset, atMs, region, language }) => {
      if (!localTasks) throw new SubtitleAcquisitionError('OCR_WORKER_UNAVAILABLE');
      const target = await ocrVideoTargetFor(runtime, asset);
      return recognizeOcrSample({
        asset,
        durationSeconds: target.durationSeconds,
        width: target.width,
        height: target.height,
        atMs,
        region,
        language,
        models: localModels,
        tasks: localTasks,
      });
    },
    translateCaptions: async ({ targetLanguage, cues }) => {
      if (!runtime.sessionManager.hasLiveTranslationProvider()) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'No live translation provider is configured. Sign in to Codex, Claude or OpenCode in Settings.',
          503,
        );
      }
      return translateTimedCaptions({
        sessionManager: runtime.sessionManager,
        targetLanguage,
        cues,
        validateText: captionTextProblem,
      });
    },
    listSubtitleStreams: async (asset) => {
      try {
        const inventory = await streamInventoryFor(runtime).get(asset);
        return inventory.streams
          .filter((stream) => stream.codecType === 'subtitle')
          .map((stream) => ({
            index: stream.index,
            codecName: stream.codecName,
            language: stream.language,
            supported: stream.subtitle?.supported ?? false,
            default: stream.dispositions.includes('default'),
            forced: stream.dispositions.includes('forced'),
          }));
      } catch (err) {
        if (err instanceof StreamInventoryError) return [];
        throw err;
      }
    },
    listTranscripts: () => {
      const assets = currentAssets();
      return store.list().map((stored) => ({
        transcriptId: stored.transcript.transcriptId,
        assetId: stored.transcript.asset.assetId,
        originKind: stored.transcript.origin.kind,
        language: stored.transcript.language.tag,
        cueCount: stored.transcript.cues.length,
        status: transcriptStatus(stored, assets),
        acquiredAt: stored.acquiredAt,
      }));
    },
    getTranscript: (transcriptId) => {
      const stored = store.get(transcriptId);
      if (!stored) return null;
      return {
        transcript: stored.transcript,
        status: transcriptStatus(stored, currentAssets()),
      };
    },
    extractEmbeddedSubtitles: async ({ asset, streamIndex }) => {
      const inventory = await streamInventoryFor(runtime).get(asset);
      const { transcript } = await acquireEmbeddedSubtitle({ asset, inventory, streamIndex });
      const stored = store.put({
        transcript,
        locator: null,
        sourceKey: sourceKeyFor(transcript.origin, null),
      });
      return stored.transcript;
    },
    startAsrJob: async ({ asset, mode, language }) => {
      if (!localTasks) throw new SubtitleAcquisitionError('ASR_WORKER_UNAVAILABLE');
      let saved: SourceTranscript | null = null;
      const { transcript } = await acquireAsrTranscript({
        asset,
        durationSeconds: rationalTimeToSeconds(asset.duration),
        mode,
        language,
        models: localModels,
        tasks: localTasks,
        commit: (candidate) => {
          const stored = store.put({
            transcript: candidate,
            locator: null,
            sourceKey: sourceKeyFor(candidate.origin, null),
          });
          saved = stored.transcript;
          return stored.transcript;
        },
      });
      return saved ?? transcript;
    },
    startOcrJob: async ({ asset, region, language }) => {
      if (!localTasks) throw new SubtitleAcquisitionError('OCR_WORKER_UNAVAILABLE');
      const target = await ocrVideoTargetFor(runtime, asset);
      let saved: SourceTranscript | null = null;
      const { transcript } = await acquireOcrSubtitle({
        asset,
        durationSeconds: target.durationSeconds,
        width: target.width,
        height: target.height,
        region,
        language,
        models: localModels,
        tasks: localTasks,
        commit: (candidate) => {
          const stored = store.put({
            transcript: candidate,
            locator: null,
            sourceKey: sourceKeyFor(candidate.origin, null),
          });
          saved = stored.transcript;
          return stored.transcript;
        },
      });
      return saved ?? transcript;
    },
  };
}

/** Starts a loopback-only Phase 0 health & RPC server with zero external egress. */
export async function startLocalServer(
  config: ServerRuntimeConfig,
  initialRuntime?: ServerProjectRuntime,
  libraryOptions?: LibraryOptions,
): Promise<LocalServerHandle> {
  const bindHost = assertLoopbackHost(config.host);
  let actualPort = config.port;
  let runtime = initialRuntime;
  const localTasks = libraryOptions?.localTasks;
  const appDiagnostics = libraryOptions
    ? (libraryOptions.diagnostics ??
      new DiagnosticsStore({ diagnosticsDir: path.join(resolveStateDir(), 'diagnostics') }))
    : undefined;
  const localModels =
    libraryOptions?.localModels ??
    new LocalModelManager({
      modelsDir: path.join(resolveStateDir(), 'models'),
      ...(appDiagnostics ? { onDiagnostic: (event) => appDiagnostics.record(event) } : {}),
    });
  const appTelemetry = appDiagnostics
    ? (libraryOptions?.telemetry ??
      new TelemetryClient({
        diagnosticsDir: path.join(resolveStateDir(), 'diagnostics'),
        diagnostics: appDiagnostics,
      }))
    : undefined;
  const generatedClips = new GeneratedClipMaker(
    localModels,
    undefined,
    appDiagnostics ? (event) => appDiagnostics.record(event) : undefined,
    CLIP_FIRST_WAIT_MS,
  );
  const voiceHere = { stateDir: resolveStateDir(), models: localModels, tasks: localTasks };
  const speech = localSpeech(voiceHere);
  const dubber = new AgentDubber({
    stateDir: resolveStateDir(),
    voice: localVoice(voiceHere),
    dubs: dubbingController,
    premium: async () => (await speechInventory(localModels)).premiumInstalled,
    music: {
      ready: () => getSeparationReadiness(localModels),
      separate: (part) => separateBackgroundAudio({ ...part, models: localModels }),
    },
  });

  if (runtime) {
    runtime.sessionManager.setMediaToolsHost(
      createAgentMediaToolsHost(runtime, localModels, localTasks, generatedClips, speech, dubber),
    );
  }

  /** By real folder. An agent keeps working when the person opens another project. */
  const background = new Map<string, ServerProjectRuntime>();
  /** Background projects that are being closed. */
  const ending = new Map<string, Promise<void>>();
  let closing = false;
  const shutdownAbort = new AbortController();
  let closePromise: Promise<void> | undefined;

  async function closeRuntime(left: ServerProjectRuntime): Promise<void> {
    const others = [...(runtime ? [runtime] : []), ...background.values()];
    // These are shared, so stopping them would also stop the work of another project's agent.
    if (!others.some((other) => other !== left && other.sessionManager.hasActiveTurn())) {
      generatedClips.close();
      speech.close();
      dubber.close();
    }
    await stopRuntime(left, appDiagnostics);
    // As on shutdown: a provider that will not stop cannot keep the old project open.
    await left.sessionManager.cancelActiveSessions().catch(() => undefined);
    // Flush any final diagnostics emitted while cancelling active sessions.
    if (left.sessionManager.diagnostics !== appDiagnostics) {
      left.sessionManager.diagnostics.stopIdleRetention();
      await left.sessionManager.diagnostics.flush();
    }
    left.projectManager.close();
  }

  function endBackground(left: ServerProjectRuntime): Promise<void> {
    const projectDir = fs.realpathSync(left.projectManager.projectDir);
    // Opened again, or already being closed.
    if (background.get(projectDir) !== left) return Promise.resolve();
    background.delete(projectDir);
    const closed = closeRuntime(left).finally(() => ending.delete(projectDir));
    ending.set(projectDir, closed);
    return closed;
  }

  /** Closes the project the editor leaves, or keeps it until its agent is done. */
  async function leave(left: ServerProjectRuntime): Promise<void> {
    const id = left.projectManager.readState().metadata.projectId;
    // A copied folder can have the same ID; requests could then not tell the two apart.
    const taken = [...(runtime ? [runtime] : []), ...background.values()].some(
      (other) => other.projectManager.readState().metadata.projectId === id,
    );
    if (!left.sessionManager.hasActiveTurn() || taken) {
      await closeRuntime(left);
      return;
    }
    outsideAgentsFor(left).close();
    outsideAgents.delete(left);
    background.set(fs.realpathSync(left.projectManager.projectDir), left);
    void left.sessionManager
      .whenIdle()
      .then(() => endBackground(left))
      .catch(() => undefined);
  }

  const switcher: ProjectSwitcher | undefined = libraryOptions
    ? {
        library: libraryOptions.library,
        providers: libraryOptions.providers,
        current: () => runtime,
        background: () =>
          [...background].map(([projectDir, left]) => ({
            path: projectDir,
            projectId: left.projectManager.readState().metadata.projectId,
            state: left.sessionManager.activity() ?? 'working',
          })),
        backgroundRuntime: (projectDir) => background.get(projectDir),
        isClosing: () => closing,
        shutdownSignal: shutdownAbort.signal,
        resume: async (projectDir) => {
          assertServerOpen(() => closing);
          // Its turn has just ended: once it is closed, it opens like any other project.
          await ending.get(projectDir);
          assertServerOpen(() => closing);
          const next = background.get(projectDir);
          if (!next) return null;
          background.delete(projectDir);
          const previous = runtime;
          runtime = next;
          libraryOptions.onProjectOpened?.({ metadata: next.projectManager.readState().metadata });
          if (previous) await leave(previous);
          return next;
        },
        activate: async (opened) => {
          if (closing) {
            opened.manager.close();
            assertServerOpen(() => true);
          }
          const previous = runtime;
          let next: ServerProjectRuntime;
          try {
            next = {
              projectManager: opened.manager,
              sessionManager: libraryOptions.createSessionManager(opened.manager),
            };
            next.sessionManager.setMediaToolsHost(
              createAgentMediaToolsHost(
                next,
                localModels,
                localTasks,
                generatedClips,
                speech,
                dubber,
              ),
            );
          } catch (err) {
            opened.manager.close();
            throw err;
          }
          runtime = next;
          if (runtime.sessionManager.diagnostics !== appDiagnostics) {
            runtime.sessionManager.diagnostics.startIdleRetention();
          }
          libraryOptions.onProjectOpened?.(opened);
          if (previous) await leave(previous);
        },
      }
    : undefined;

  const server = http.createServer((req, res) => {
    try {
      handleLocalRequest(
        req,
        res,
        config,
        actualPort,
        runtime,
        switcher,
        localModels,
        localTasks,
        libraryOptions?.providerAccounts,
        appDiagnostics,
        appTelemetry,
        () => closing,
        shutdownAbort.signal,
        generatedClips,
      );
    } catch (err) {
      // One request that throws must not stop the server for the rest of the editor.
      const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
      writeJson(res, 500, { error: 'INTERNAL_ERROR', message });
    }
  });

  // Node's 5-minute default would cut off a very large media upload; headers keep their own limit.
  server.requestTimeout = 60 * 60 * 1000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, bindHost, () => {
      server.off('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Expected TCP address from local HTTP server.'));
        return;
      }
      actualPort = address.port;
      appDiagnostics?.startIdleRetention();
      appTelemetry?.startPeriodicFlush();
      if (runtime && runtime.sessionManager.diagnostics !== appDiagnostics) {
        runtime.sessionManager.diagnostics.startIdleRetention();
      }
      resolve();
    });
  });

  const formattedHost = formatLoopbackHostForUrl(bindHost);
  return {
    host: bindHost,
    port: actualPort,
    url: `http://${formattedHost}:${String(actualPort)}`,
    currentRuntime: () => runtime,
    runtimes: () => [...(runtime ? [runtime] : []), ...background.values()],
    close: () => {
      closing = true;
      shutdownAbort.abort();
      closePromise ??= (async () => {
        if (libraryOptions) {
          coverFrameServices.get(libraryOptions.library)?.close();
          coverFrameServices.delete(libraryOptions.library);
        }
        try {
          if (runtime) {
            await stopRuntime(runtime, appDiagnostics);
            await runtime.sessionManager.cancelActiveSessions().catch(() => undefined);
          }
          while (background.size > 0 || ending.size > 0) {
            await Promise.all([
              ...[...background.values()].map((left) => endBackground(left)),
              ...ending.values(),
            ]);
          }
          generatedClips.close();
          speech.close();
          dubber.close();
          await localTasks?.close();
          await new Promise<void>((resolve, reject) => {
            const sweepIdle = setInterval(() => server.closeIdleConnections(), 20);
            server.close((err) => {
              clearInterval(sweepIdle);
              if (err) reject(err);
              else resolve();
            });
            server.closeIdleConnections();
          });
        } finally {
          // Flush after all shutdown producers and in-flight HTTP requests drain, preserving
          // telemetry consent and bounded flushBeforeClose semantics.
          if (runtime && runtime.sessionManager.diagnostics !== appDiagnostics) {
            runtime.sessionManager.diagnostics.stopIdleRetention();
            await runtime.sessionManager.diagnostics.flush();
          }
          appDiagnostics?.stopIdleRetention();
          await appDiagnostics?.flush();
          await appTelemetry?.flushBeforeClose();
          appTelemetry?.close();
        }
      })();
      return closePromise;
    },
  };
}
