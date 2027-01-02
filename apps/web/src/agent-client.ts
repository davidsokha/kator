import type { ShapeTextInput } from './editor/ShapeMasks.js';
import type {
  MotionSequenceRequest,
  PreparedMotionSequence,
} from './editor/motion-sequence-planning.js';
import { KatorRpcError, readServerJson, serverFetch } from './server-fetch.js';
import type {
  AgentEventRecord,
  AgentSessionRecord,
  AgentSceneProgress,
  AgentSceneStill,
  AgentRenderedClip,
  ChatHandoff,
  AgentUsageMetrics,
  BackgroundAgent,
  CaptionStyle,
  CheckpointRecord,
  CueReviewEdit,
  DiagnosticBundle,
  DiagnosticClearResponse,
  DiagnosticSettingsResponse,
  EditRequest,
  HardwareInfo,
  LibraryProviders,
  LocalModelsResponse,
  ProviderAccountsResponse,
  TelemetryCrashCode,
  TelemetryLevel,
  TelemetryLocale,
  TelemetrySettingsResponse,
  TelemetryStatusResponse,
  UploadsResponse,
  LocalTaskStatus,
  LocalTasksResponse,
  PreviewStorageResponse,
  PreviewStorageSize,
  AsrMode,
  AsrRange,
  AsrReadiness,
  OcrReadiness,
  TtsGenerationResult,
  TtsReadiness,
  OcrRegion,
  OcrSampleResult,
  PermissionRequestRecord,
  ProjectMetadata,
  OutsideAgentsResponse,
  ProposalRecord,
  ProviderCatalogEntry,
  ProviderKind,
  RecoveryJournalRecord,
  SafeScalar,
  SourceTranscript,
  TranscriptReview,
  TranscriptStatus,
  UiClientRegistration,
  UiCommandEnvelope,
  UiCommandResult,
  TranslationProviderKind,
  MusicTrackId,
  SoundEffectId,
} from '@kator/contracts';
import {
  TEMPLATE_MOTIONS,
  type ParsedFilmDocument,
  type ProposalComparison,
  type TitleEntranceSheet,
} from '@kator/core';
import type { TemplateImage } from './editor/template-overlay.js';

export interface ProjectSnapshotResponse {
  readonly metadata: ProjectMetadata;
  readonly document?: ParsedFilmDocument;
  /** Current text of each title clip, keyed by clip ID. */
  readonly templateProps?: Readonly<Record<string, Readonly<Record<string, SafeScalar>>>>;
  readonly checkpoints: readonly CheckpointRecord[];
  readonly proposals: readonly ProposalRecord[];
  readonly sessions: readonly AgentSessionRecord[];
  readonly availableProviders?: readonly ProviderKind[];
  /** Models and reasoning levels reported by the server for its available providers. */
  readonly providerCatalog?: readonly ProviderCatalogEntry[];
  readonly unreconciledJournals: readonly RecoveryJournalRecord[];
  /** The project's default folder for finished MP4 exports. */
  readonly exportDirectory?: string;
}

export interface SessionSnapshotResponse {
  readonly session: AgentSessionRecord;
  readonly events: readonly AgentEventRecord[];
  readonly proposals: readonly ProposalRecord[];
  readonly sceneStillReady?: true;
  readonly renderedClips?: readonly AgentRenderedClip[];
  readonly sceneProgress?: AgentSceneProgress;
  readonly continuity?: {
    readonly mode: 'event_replay' | 'provider_resumed';
    readonly replayedAfterSeq: number;
    readonly totalPersistedSeq: number;
    readonly providerResumable: boolean;
    readonly canResumeProvider: boolean;
    readonly interrupted: boolean;
  };
}

export interface RpcConnectionConfig {
  readonly baseUrl: string;
  readonly capabilityToken: string;
}

/** Formats reported usage metrics faithfully without fabricating zeroes for unavailable fields. */
export function formatSessionUsageLabel(usage: AgentUsageMetrics): string {
  if (!usage.available) {
    return 'Usage: unavailable';
  }
  const inTok = usage.inputTokens ?? 'unavailable';
  const outTok = usage.outputTokens ?? 'unavailable';
  return `Tokens in=${String(inTok)} / out=${String(outTok)}`;
}

/** Evaluates whether a staged proposal can currently be approved against activeRevision. */
export function canApproveProposal(
  proposal: ProposalRecord,
  activeRevision: string,
  hasUnreconciledState: boolean,
): { allowed: boolean; reason: string | null } {
  if (hasUnreconciledState) {
    return { allowed: false, reason: 'Unreconciled recovery journal — reconcile project first' };
  }
  if (proposal.status !== 'reviewable') {
    return { allowed: false, reason: `Proposal status is "${proposal.status}"` };
  }
  if (proposal.baseRevision !== activeRevision) {
    return {
      allowed: false,
      reason: `STALE_REVISION: targets ${proposal.baseRevision}, active is ${activeRevision}`,
    };
  }
  return { allowed: true, reason: null };
}

const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Uses the page's loopback name for a loopback server URL. Browsers treat `localhost` and
 * `127.0.0.1` as different sites, and the server refuses cross-site media requests, so a page
 * opened on `localhost` must also reach the server as `localhost`. Other URLs are unchanged.
 */
export function alignLoopbackServerUrl(serverUrl: string, pageHostname: string): string {
  let parsed: URL;
  try {
    parsed = new URL(serverUrl);
  } catch {
    return serverUrl;
  }
  const pageHost = pageHostname === '::1' ? '[::1]' : pageHostname;
  if (!LOOPBACK_NAMES.has(parsed.hostname) || !LOOPBACK_NAMES.has(pageHost)) return serverUrl;
  if (parsed.hostname === pageHost) return serverUrl;
  parsed.hostname = pageHost;
  return parsed.origin;
}

/**
 * Validates that a server URL is a well-formed HTTP(S) loopback origin before sending a bearer
 * capability token to it.
 */
export function validateLoopbackServerUrl(
  raw: string,
  pageHostname = typeof window !== 'undefined' ? window.location.hostname : '127.0.0.1',
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a local server URL (for example http://127.0.0.1:4173).' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Server URL must be a valid http:// or https:// URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Server URL must use http:// or https://.' };
  }
  if (!LOOPBACK_NAMES.has(parsed.hostname)) {
    return {
      ok: false,
      error: 'Only loopback server URLs (127.0.0.1, localhost, or [::1]) are allowed.',
    };
  }
  return { ok: true, url: alignLoopbackServerUrl(parsed.origin, pageHostname) };
}

/** A signed, read-only preview URL for one registered asset. */
export interface MediaGrant {
  readonly assetId: string;
  readonly url: string;
  readonly expiresAt: string;
  /** False when the server found no original on disk for this asset. */
  readonly available: boolean;
}

export interface LibraryProject {
  readonly name: string;
  readonly path: string;
  readonly openedAt: string;
  /** False when the folder was moved or deleted since it was last opened. */
  readonly available: boolean;
  /** Frame size in pixels and length; absent when the project could not be read. */
  readonly width?: number;
  readonly height?: number;
  readonly durationSeconds?: number;
}

/** The first picture of a recent project, for its card on the home screen. */
export interface ProjectCover {
  /** A JPEG data URL in the project's shape, or null when it has no readable picture. */
  readonly image: string | null;
}

/** An older server leaves the providers out; none are then offered on Home. */
export interface LibraryResponse extends Partial<LibraryProviders> {
  readonly projectId: string | null;
  readonly projectPath: string | null;
  /** Projects that are not open and whose agent is finishing its turn. */
  readonly backgroundAgents?: readonly BackgroundAgent[];
  /** Where new projects are created. */
  readonly projectsDir: string;
  readonly projects: readonly LibraryProject[];
  /** Projects are missing because the saved list could not be read. */
  readonly recentDamaged?: boolean;
}

export interface FolderEntry {
  readonly name: string;
  readonly path: string;
  readonly type: 'folder' | 'project' | 'media';
  readonly kind?: 'video' | 'audio' | 'image' | 'subtitle';
  readonly sizeBytes?: number;
}

export interface FolderListing {
  readonly path: string;
  readonly name: string;
  readonly parent: string | null;
  readonly entries: readonly FolderEntry[];
  readonly truncated: boolean;
  readonly roots: readonly { readonly name: string; readonly path: string }[];
}

/** The audio tracks of one video and which one plays; see the server's `describeAudioTracks`. */
export interface AudioTrackListing {
  readonly state: 'selected' | 'choice-required' | 'no-audio' | 'invalid' | 'default';
  readonly tracks: readonly {
    readonly index: number;
    readonly codecName: string | null;
    readonly language: string | null;
    readonly channels: number | null;
    readonly sampleRate: number | null;
    readonly isDefault: boolean;
  }[];
  readonly selectedIndex: number | null;
}

export interface RefusedLogo {
  readonly name: string;
  readonly reason: 'script' | 'link' | 'page' | 'size' | 'empty' | 'no_reader';
}

export interface MediaImportResponse {
  readonly result: {
    readonly metadata: ProjectMetadata;
    readonly document: ParsedFilmDocument;
  } | null;
  readonly importedIds: readonly string[];
  readonly existingIds: readonly string[];
  readonly relinkedIds: readonly string[];
  readonly unreadable: readonly string[];
  /** SVG files that Kator does not draw, with the reason. */
  readonly refusedLogos: readonly RefusedLogo[];
  /** Imported SVG files whose words were drawn with this computer's fonts. */
  readonly logosWithText: readonly string[];
}

export interface MediaImportProgress {
  readonly done: number;
  readonly total: number;
  readonly name: string;
}

/** A browser upload in progress: bytes are what the browser reports as sent. */
export interface MediaUploadProgress {
  readonly name: string;
  /** Zero-based position of this file among the files being uploaded. */
  readonly index: number;
  readonly total: number;
  readonly sentBytes: number;
  readonly totalBytes: number;
}

export interface ExportRange {
  readonly startSec: number;
  readonly endSec: number;
}

export interface ExportJobResponse {
  readonly jobId: string;
  readonly projectId: string;
  readonly revision: string;
  readonly status: 'running' | 'completed' | 'cancelled' | 'failed';
  readonly progress: number;
  /** The finished file; the first one when the export was split. */
  readonly outputPath?: string;
  readonly outputPaths?: readonly string[];
  readonly partCount?: number;
  readonly currentPart?: number;
  /** Loudest sample of the finished sound in dBFS; absent when it could not be measured. */
  readonly peakDb?: number;
  readonly error?: string;
  /** Signed path of the finished file, for playing or downloading it. */
  readonly downloadPath?: string;
}

/** One transcript in the project's list; the cues are fetched separately. */
export interface TranscriptSummary {
  readonly transcriptId: string;
  readonly assetId: string;
  readonly origin:
    | { readonly kind: 'external-file'; readonly format: string; readonly sourceName: string }
    | { readonly kind: 'embedded'; readonly streamIndex: number; readonly codecName: string }
    | { readonly kind: 'ocr'; readonly engine: string }
    | {
        readonly kind: 'asr';
        readonly engine: string;
        readonly modelId?:
          'krama-km' | 'whisper-large-v3-turbo' | 'cohere-transcribe-2-nano' | 'sensevoice-small';
      };
  readonly language: { readonly tag: string | null; readonly basis: string };
  readonly cueCount: number;
  readonly dropped: number;
  readonly supersedes: string | null;
  readonly status: TranscriptStatus;
  readonly acquiredAt: string;
}

/** A subtitle track inside a registered video, as the stream inventory reports it. */
export interface SubtitleSource {
  readonly index: number;
  readonly codecName: string | null;
  readonly language: string | null;
  readonly supported: boolean;
  readonly class: 'textual' | 'bitmap' | 'unknown';
  readonly default: boolean;
  readonly forced: boolean;
}

export type TranscriptSourceChoice =
  | {
      readonly kind: 'external-file';
      readonly path: string;
      readonly language?: string | undefined;
      /** Shifts every cue by this many milliseconds; may be negative. */
      readonly offsetMs?: number | undefined;
    }
  | { readonly kind: 'embedded'; readonly streamIndex: number }
  | {
      readonly kind: 'ocr';
      readonly language?: string | undefined;
      readonly region?: OcrRegion | undefined;
    }
  | {
      readonly kind: 'asr';
      readonly mode?: AsrMode | undefined;
      readonly language?: string | undefined;
      readonly range?: AsrRange | undefined;
    };

/** A refused RPC call, keeping the server's error code and HTTP status. */
/** The stages of a preview proxy build as the server reports them. */
export interface ProxyPreparationStatus {
  readonly assetId?: string;
  readonly state:
    'idle' | 'queued' | 'preparing' | 'generating' | 'verifying' | 'ready' | 'failed' | 'cancelled';
  /** Fraction of the source encoded (0 to 1), from FFmpeg. Null unless `generating`. */
  readonly progress: number | null;
  readonly error?: string;
  /** While queued: the kind of media job the preview is waiting behind (a closed set). */
  readonly waitingFor?: string;
  /** The audio choice this status is for, as the proxy URL's `audio=` carries it. */
  readonly audio?: string;
  readonly cacheProfile: 'standard' | 'extended';
  readonly cacheFallbackReason?: string;
}

export { KatorRpcError };

/** Typed loopback RPC client for Kator local server agent & proposal actions. */
export class KatorAgentRpcClient {
  constructor(private readonly conn: RpcConnectionConfig) {}

  private async request<T>(
    method: string,
    pathname: string,
    body?: unknown,
    init: { readonly signal?: AbortSignal; readonly keepalive?: boolean } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.conn.capabilityToken}`,
    };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const res = await serverFetch(`${this.conn.baseUrl}${pathname}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(init.signal ? { signal: init.signal } : {}),
      ...(init.keepalive ? { keepalive: true } : {}),
    });
    const parsed = await readServerJson(res, init.signal);
    if (!res.ok) {
      const code = typeof parsed['error'] === 'string' ? parsed['error'] : 'RPC_ERROR';
      const msg = typeof parsed['message'] === 'string' ? parsed['message'] : res.statusText;
      throw new KatorRpcError(code, res.status, msg);
    }
    return parsed as T;
  }

  getProjectSnapshot(projectId: string): Promise<ProjectSnapshotResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}`);
  }

  /**
   * Requests short-lived, per-asset preview URLs. Media elements cannot send the bearer token, so
   * the server signs one URL per registered original; the token itself never appears in a URL.
   */
  async createMediaGrants(projectId: string): Promise<readonly MediaGrant[]> {
    const response = await this.request<{
      grants: Array<Omit<MediaGrant, 'url' | 'available'> & { path: string; available?: boolean }>;
    }>('POST', `/api/projects/${encodeURIComponent(projectId)}/media-grants`);
    return response.grants.map((grant) => ({
      assetId: grant.assetId,
      url: `${this.conn.baseUrl}${grant.path}`,
      expiresAt: grant.expiresAt,
      // Older servers do not report availability; treat their media as present.
      available: grant.available !== false,
    }));
  }

  private async fetchTemplatePart(endpoint: string, signal?: AbortSignal): Promise<Response> {
    const res = await serverFetch(endpoint, {
      headers: { authorization: `Bearer ${this.conn.capabilityToken}` },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      let code = 'TEMPLATE_RENDER_FAILED';
      let message = res.statusText;
      try {
        const parsed = (await res.json()) as Record<string, unknown>;
        if (typeof parsed['error'] === 'string') code = parsed['error'];
        if (typeof parsed['message'] === 'string') message = parsed['message'];
      } catch {
        // Not JSON; keep the status text.
      }
      throw new KatorRpcError(code, res.status, message);
    }
    return res;
  }

  private async fetchTemplatePng(endpoint: string, signal?: AbortSignal): Promise<TemplateImage> {
    const res = await this.fetchTemplatePart(endpoint, signal);
    const durationSeconds = Number(res.headers.get('x-kator-template-duration'));
    if (!(durationSeconds > 0)) {
      throw new KatorRpcError('TEMPLATE_RENDER_FAILED', res.status, 'No template duration');
    }
    const motion = TEMPLATE_MOTIONS.find(
      (item) => item === res.headers.get('x-kator-template-motion'),
    );
    const image = await res.blob();
    const sheet = res.headers.get('x-kator-title-entrance');
    let entrance: TemplateImage['entrance'];
    if (sheet) {
      const frames = await this.fetchTemplatePart(`${endpoint}&part=entrance`, signal);
      entrance = {
        image: await frames.blob(),
        sheet: JSON.parse(sheet) as TitleEntranceSheet,
      };
    }
    return {
      image,
      durationSeconds,
      ...(motion ? { motion } : {}),
      ...(entrance ? { entrance } : {}),
    };
  }

  /** A template clip's PNG for the preview, as drawn for `revision` (refused if not active). */
  async getTemplateImage(
    projectId: string,
    clipId: string,
    revision: string,
    signal?: AbortSignal,
  ): Promise<TemplateImage> {
    return this.fetchTemplatePng(
      `${this.conn.baseUrl}/api/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(clipId)}?revision=${encodeURIComponent(revision)}`,
      signal,
    );
  }

  /** Non-destructive template PNG for a staged proposal's "After" preview. */
  async getProposalTemplateImage(
    projectId: string,
    proposalId: string,
    clipId: string,
    baseRevision: string,
    signal?: AbortSignal,
  ): Promise<TemplateImage> {
    return this.fetchTemplatePng(
      `${this.conn.baseUrl}/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/templates/${encodeURIComponent(clipId)}?baseRevision=${encodeURIComponent(baseRevision)}`,
      signal,
    );
  }

  async getProposalReview(
    projectId: string,
    proposalId: string,
  ): Promise<{
    readonly proposal: ProposalRecord;
    readonly comparison: ProposalComparison;
    readonly stagedAssets?: ProjectMetadata['assets'];
    readonly stagedMediaGrants?: readonly MediaGrant[];
  }> {
    const response = await this.request<{
      readonly proposal: ProposalRecord;
      readonly comparison: ProposalComparison;
      readonly stagedAssets?: ProjectMetadata['assets'];
      readonly stagedMediaGrants?: Array<
        Omit<MediaGrant, 'url' | 'available'> & { path: string; available?: boolean }
      >;
    }>(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/review`,
    );
    return {
      proposal: response.proposal,
      comparison: response.comparison,
      ...(response.stagedAssets ? { stagedAssets: response.stagedAssets } : {}),
      ...(response.stagedMediaGrants
        ? {
            stagedMediaGrants: response.stagedMediaGrants.map((grant) => ({
              assetId: grant.assetId,
              url: `${this.conn.baseUrl}${grant.path}`,
              expiresAt: grant.expiresAt,
              available: grant.available !== false,
            })),
          }
        : {}),
    };
  }

  startSession(input: {
    readonly projectId: string;
    readonly provider: ProviderKind;
    readonly model: string;
    readonly reasoningEffort?: string;
    readonly prompt: string;
    /** Earlier messages of this chat, for a provider session that has not seen them. */
    readonly handoff?: ChatHandoff | null;
    readonly consentGranted: boolean;
    readonly sessionId?: string;
    /** This window; the agent's UI tools reach only it. */
    readonly uiClientId?: string;
    /** Pending reviewable proposal this turn refines and replaces upon validation. */
    readonly refiningProposalId?: string;
  }): Promise<AgentSessionRecord> {
    return this.request('POST', `/api/projects/${encodeURIComponent(input.projectId)}/sessions`, {
      provider: input.provider,
      model: input.model,
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      prompt: input.prompt,
      ...(input.handoff ? { handoff: input.handoff } : {}),
      consentGranted: input.consentGranted,
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.uiClientId !== undefined ? { uiClientId: input.uiClientId } : {}),
      ...(input.refiningProposalId !== undefined
        ? { refiningProposalId: input.refiningProposalId }
        : {}),
    });
  }

  resumeSession(
    projectId: string,
    sessionId: string,
    input: {
      readonly prompt: string;
      readonly reasoningEffort?: string;
      readonly consentGranted: boolean;
      readonly uiClientId?: string;
      readonly refiningProposalId?: string;
    },
  ): Promise<AgentSessionRecord> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/resume`,
      input,
    );
  }

  getSessionSnapshot(
    projectId: string,
    sessionId: string,
    sinceSeq = 0,
    clientId?: string,
    signal?: AbortSignal,
  ): Promise<SessionSnapshotResponse> {
    const query = new URLSearchParams({ sinceSeq: String(sinceSeq) });
    if (clientId) query.set('clientId', clientId);
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}?${query.toString()}`,
      undefined,
      signal ? { signal } : undefined,
    );
  }

  async getRenderedClipPreview(
    projectId: string,
    sessionId: string,
    mediaId: string,
    clientId: string,
    signal: AbortSignal,
  ): Promise<string> {
    const { path } = await this.request<{ path: string }>(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/rendered-clips/${encodeURIComponent(mediaId)}/grant?clientId=${encodeURIComponent(clientId)}`,
      undefined,
      { signal },
    );
    return this.signedUrl(path);
  }

  getAgentSceneStill(
    projectId: string,
    sessionId: string,
    clientId: string,
    signal: AbortSignal,
  ): Promise<AgentSceneStill> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/scene-still?clientId=${encodeURIComponent(clientId)}`,
      undefined,
      { signal },
    );
  }

  cancelSession(projectId: string, sessionId: string): Promise<{ session: AgentSessionRecord }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/cancel`,
      {},
    );
  }

  resolvePermission(
    projectId: string,
    permissionId: string,
    approved: boolean,
  ): Promise<PermissionRequestRecord> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/permissions/${encodeURIComponent(permissionId)}`,
      { approved },
    );
  }

  /** Starts an authoritative MP4 export for `baseRevision`, whole, limited to `range` or split into files. */
  startExport(
    projectId: string,
    baseRevision: string,
    options: {
      readonly outputFilename?: string;
      readonly outputDirectory?: string;
      readonly range?: ExportRange;
      readonly splitSec?: number;
    } = {},
  ): Promise<ExportJobResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/export`, {
      baseRevision,
      ...(options.outputFilename ? { outputFilename: options.outputFilename } : {}),
      ...(options.outputDirectory ? { outputDirectory: options.outputDirectory } : {}),
      ...(options.range ? { range: options.range } : {}),
      ...(options.splitSec ? { splitSec: options.splitSec } : {}),
    });
  }

  /** Polls live status and progress for an export job. */
  getExportStatus(projectId: string, jobId: string): Promise<ExportJobResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/export/${encodeURIComponent(jobId)}`,
    );
  }

  /** Whether the installed OCR model and native worker dependencies are ready. */
  getOcrReadiness(): Promise<OcrReadiness> {
    return this.request('GET', '/api/local-ai/ocr-readiness');
  }

  /** Whether the installed ASR models and native speech worker dependencies are ready. */
  getAsrReadiness(): Promise<AsrReadiness> {
    return this.request('GET', '/api/local-ai/asr-readiness');
  }

  /** Whether the installed VoxPocket model and native runtime are ready. */
  getTtsReadiness(): Promise<TtsReadiness> {
    return this.request('GET', '/api/local-ai/tts-readiness');
  }

  /** Generates standalone Khmer speech via the supervised VoxPocket runtime. */
  async generateKhmerSpeech(
    input: {
      readonly quality?: import('@kator/contracts').SpeechQuality;
      readonly text: string;
      readonly voicePresetId?: string | undefined;
      readonly referenceAudioPath?: string | undefined;
      readonly referenceText?: string | undefined;
      readonly referenceAuthorized?: boolean | undefined;
    },
    options?: {
      signal: AbortSignal;
      onProgress: (p: import('@kator/contracts').TtsProgress) => void;
    },
  ): Promise<{ readonly generation: TtsGenerationResult }> {
    const endpoint = '/api/local-ai/tts/generate';
    if (!options) return this.request('POST', endpoint, input);
    const response = await serverFetch(this.conn.baseUrl + endpoint, {
      method: 'POST',
      signal: options.signal,
      headers: {
        authorization: 'Bearer ' + this.conn.capabilityToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ...input, stream: true }),
    });
    if (!response.body) throw new Error('Missing speech response');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '';
    while (true) {
      const { done, value } = await reader.read();
      pending += value ?? '';
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      if (done && pending) lines.push(pending);
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.error) throw new KatorRpcError(event.error, response.status, event.error);
        if (event.progress) options.onProgress(event.progress);
        if (event.generation) return { generation: event.generation };
      }
      if (done) throw new Error('Incomplete speech response');
    }
  }

  /** Loopback URL for previewing or downloading a generated WAV. */
  /**
   * Downloads a generated WAV. The output route requires the bearer token, which `<audio src>` and
   * download links cannot send, so the caller plays and saves it from a local object URL.
   */
  async fetchTtsOutput(generationId: string): Promise<Blob> {
    const res = await serverFetch(
      `${this.conn.baseUrl}/api/local-ai/tts/output/${encodeURIComponent(generationId)}`,
      { headers: { authorization: `Bearer ${this.conn.capabilityToken}` } },
    );
    if (!res.ok) {
      throw new KatorRpcError('TTS_OUTPUT_NOT_FOUND', res.status, res.statusText);
    }
    return res.blob();
  }

  /** Recent local processing tasks; no task payload or source path is returned. */
  listLocalTasks(): Promise<LocalTasksResponse> {
    return this.request('GET', '/api/local-tasks');
  }

  /** Stops a queued or running local processing task. */
  async cancelLocalTask(taskId: string): Promise<LocalTaskStatus> {
    const out = await this.request<{ task: LocalTaskStatus }>(
      'POST',
      `/api/local-tasks/${encodeURIComponent(taskId)}/cancel`,
    );
    return out.task;
  }

  getProjectCover(path: string): Promise<ProjectCover> {
    return this.request('GET', `/api/library/cover?${new URLSearchParams({ path }).toString()}`);
  }

  getMediaThumb(path: string): Promise<ProjectCover> {
    return this.request('GET', `/api/library/thumb?${new URLSearchParams({ path }).toString()}`);
  }

  /** The open project, where new ones go, and the ones opened before. */
  getLibrary(): Promise<LibraryResponse> {
    return this.request('GET', '/api/library');
  }

  /** Folders, projects and media (or subtitle files) inside a folder this server allows browsing. */
  listFolder(dir?: string, files: 'media' | 'subtitle' = 'media'): Promise<FolderListing> {
    const query = [
      ...(dir ? [`dir=${encodeURIComponent(dir)}`] : []),
      ...(files === 'subtitle' ? ['files=subtitle'] : []),
    ].join('&');
    return this.request('GET', `/api/library/files${query ? `?${query}` : ''}`);
  }

  listProviderAccounts(refresh: boolean): Promise<ProviderAccountsResponse> {
    return this.request('GET', `/api/provider-accounts${refresh ? '?refresh=1' : ''}`);
  }

  /** What is installed, without waiting for any provider CLI. */
  previewProviderAccounts(): Promise<ProviderAccountsResponse> {
    return this.request('GET', '/api/provider-accounts?preview=1');
  }

  checkProviderAccounts(): Promise<ProviderAccountsResponse> {
    return this.request('POST', '/api/provider-accounts/check', {});
  }

  changeProviderAccount(
    provider: ProviderKind,
    action: 'sign-in' | 'code' | 'open' | 'cancel' | 'sign-out' | 'install' | 'cancel-install',
    body: { readonly code?: string } = {},
  ): Promise<ProviderAccountsResponse> {
    return this.request('POST', `/api/provider-accounts/${provider}/${action}`, body);
  }

  listOutsideAgents(): Promise<OutsideAgentsResponse> {
    return this.request('GET', '/api/agents');
  }

  disconnectOutsideAgent(agentId: string): Promise<OutsideAgentsResponse> {
    return this.request('POST', `/api/agents/${encodeURIComponent(agentId)}/disconnect`);
  }

  listUploads(): Promise<UploadsResponse> {
    return this.request('GET', '/api/uploads');
  }

  removeUploads(ids: readonly string[]): Promise<UploadsResponse> {
    return this.request('POST', '/api/uploads/remove', { ids });
  }

  getPreviewStorage(): Promise<PreviewStorageResponse> {
    return this.request('GET', '/api/preview-storage');
  }

  setPreviewStorage(size: PreviewStorageSize): Promise<PreviewStorageResponse> {
    return this.request('POST', '/api/preview-storage', { size });
  }

  getHardware(): Promise<HardwareInfo> {
    return this.request('GET', '/api/hardware');
  }

  getDiagnostics(): Promise<DiagnosticBundle> {
    return this.request('GET', '/api/diagnostics');
  }

  setDiagnosticsEnabled(enabled: boolean): Promise<DiagnosticSettingsResponse> {
    return this.request('POST', '/api/diagnostics/settings', { enabled });
  }

  clearDiagnostics(): Promise<DiagnosticClearResponse> {
    return this.request('POST', '/api/diagnostics/clear');
  }

  getTelemetry(): Promise<TelemetryStatusResponse> {
    return this.request('GET', '/api/telemetry');
  }

  markTelemetryDisclosureSeen(): Promise<{ readonly persisted: boolean }> {
    return this.request('POST', '/api/telemetry/disclosure');
  }

  setTelemetryLevel(level: TelemetryLevel): Promise<TelemetrySettingsResponse> {
    return this.request('POST', '/api/telemetry/settings', { level });
  }

  setTelemetryLocale(
    locale: TelemetryLocale,
  ): Promise<{ readonly locale: TelemetryLocale; readonly persisted: boolean }> {
    return this.request('POST', '/api/telemetry/locale', { locale });
  }

  reportCrash(code: TelemetryCrashCode): Promise<{ readonly recorded: boolean }> {
    return this.request('POST', '/api/diagnostics/crash', { code });
  }

  listLocalModels(): Promise<LocalModelsResponse> {
    return this.request('GET', '/api/models');
  }

  /** Queues the download; `listLocalModels` then reports its progress and outcome. */
  downloadModel(modelId: string): Promise<LocalModelsResponse> {
    return this.request('POST', '/api/models/download', {
      modelId,
      consent: true,
      background: true,
    });
  }

  cancelModelDownload(modelId: string): Promise<LocalModelsResponse> {
    return this.request('POST', '/api/models/cancel', { modelId });
  }
  importLocalModel(modelId: string, sourceDir: string): Promise<LocalModelsResponse> {
    return this.request('POST', '/api/models/import', { modelId, sourceDir });
  }

  verifyLocalModel(modelId: string): Promise<LocalModelsResponse> {
    return this.request('POST', '/api/models/verify', { modelId });
  }

  removeLocalModel(modelId: string): Promise<LocalModelsResponse> {
    return this.request('POST', '/api/models/remove', { modelId });
  }

  private transcriptsPath(projectId: string): string {
    return `/api/projects/${encodeURIComponent(projectId)}/transcripts`;
  }

  /** The subtitle tracks inside one registered video. */
  async listSubtitleSources(
    projectId: string,
    assetId: string,
  ): Promise<readonly SubtitleSource[]> {
    const out = await this.request<{ streams: SubtitleSource[] }>(
      'GET',
      `${this.transcriptsPath(projectId)}/sources?assetId=${encodeURIComponent(assetId)}`,
    );
    return out.streams;
  }

  async listTranscripts(projectId: string): Promise<readonly TranscriptSummary[]> {
    const out = await this.request<{ transcripts: TranscriptSummary[] }>(
      'GET',
      this.transcriptsPath(projectId),
    );
    return out.transcripts;
  }

  getTranscript(
    projectId: string,
    transcriptId: string,
  ): Promise<{ readonly transcript: SourceTranscript; readonly status: TranscriptStatus }> {
    return this.request(
      'GET',
      `${this.transcriptsPath(projectId)}/${encodeURIComponent(transcriptId)}`,
    );
  }

  /** Reads a subtitle file or track into a source transcript. Nothing is changed in the project. */
  acquireTranscript(
    projectId: string,
    assetId: string,
    source: TranscriptSourceChoice,
  ): Promise<{ readonly transcript: SourceTranscript; readonly status: TranscriptStatus }> {
    const wire =
      source.kind === 'external-file'
        ? {
            kind: 'external-file',
            path: source.path,
            ...(source.language ? { language: source.language } : {}),
            ...(source.offsetMs
              ? {
                  offset: {
                    ticks: String(source.offsetMs),
                    rateNumerator: 1000,
                    rateDenominator: 1,
                  },
                }
              : {}),
          }
        : source;
    return this.request('POST', this.transcriptsPath(projectId), { assetId, source: wire });
  }

  /** Recognizes one frame from a chosen OCR region; nothing is stored. */
  recognizeOcrSample(
    projectId: string,
    assetId: string,
    input: {
      readonly atMs: number;
      readonly region: OcrRegion;
      readonly language?: string | undefined;
    },
  ): Promise<OcrSampleResult> {
    return this.request('POST', `${this.transcriptsPath(projectId)}/ocr-sample`, {
      assetId,
      atMs: input.atMs,
      region: input.region,
      ...(input.language ? { language: input.language } : {}),
    });
  }

  /** Deletes a saved transcript and its review corrections from this machine. */
  async deleteTranscript(
    projectId: string,
    transcriptId: string,
  ): Promise<readonly TranscriptSummary[]> {
    const out = await this.request<{ transcripts: TranscriptSummary[] }>(
      'DELETE',
      `${this.transcriptsPath(projectId)}/${encodeURIComponent(transcriptId)}`,
    );
    return out.transcripts;
  }

  getTranscriptReview(
    projectId: string,
    transcriptId: string,
  ): Promise<{ readonly review: TranscriptReview; readonly status: TranscriptStatus }> {
    return this.request(
      'GET',
      `${this.transcriptsPath(projectId)}/${encodeURIComponent(transcriptId)}/review`,
    );
  }

  saveTranscriptReview(
    projectId: string,
    transcriptId: string,
    expectedVersion: number,
    edits: readonly CueReviewEdit[],
  ): Promise<{ readonly review: TranscriptReview }> {
    return this.request(
      'PUT',
      `${this.transcriptsPath(projectId)}/${encodeURIComponent(transcriptId)}/review`,
      { expectedVersion, edits },
    );
  }

  createProject(input: {
    readonly name: string;
    readonly width: number;
    readonly height: number;
  }): Promise<{ readonly projectId: string }> {
    return this.request('POST', '/api/library/create', input);
  }

  openProject(path: string): Promise<{ readonly projectId: string }> {
    return this.request('POST', '/api/library/open', { path });
  }

  /** The open project needs the revision on screen, and answers with its new state. */
  renameProject(
    path: string,
    name: string,
    baseRevision?: string,
  ): Promise<Pick<MediaImportResponse, 'result'>> {
    return this.request('POST', '/api/library/rename', { path, name, baseRevision });
  }

  /** Copies a project into a new folder; its originals are linked, not copied. */
  duplicateProject(
    path: string,
    name: string,
  ): Promise<{ readonly path: string; readonly name: string }> {
    return this.request('POST', '/api/library/duplicate', { path, name });
  }

  /** Takes a project off the recent list; its folder is not touched. */
  async removeProjectFromList(path: string): Promise<void> {
    await this.request('POST', '/api/library/remove', { path });
  }

  /** Permanently deletes a project folder from disk and removes it from the list. */
  async deleteProject(path: string): Promise<void> {
    await this.request('POST', '/api/library/delete', { path });
  }

  /** Registers files in place (they are read, never copied or changed). */
  importMedia(
    projectId: string,
    baseRevision: string,
    paths: readonly string[],
  ): Promise<MediaImportResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/media`, {
      requestId: `import-${crypto.randomUUID()}`,
      baseRevision,
      paths,
    });
  }

  /** Adds one frame of a video to the project's media as a picture. */
  takeStillFrame(
    projectId: string,
    baseRevision: string,
    assetId: string,
    atSeconds: number,
  ): Promise<MediaImportResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/still-frame`, {
      requestId: `still-${crypto.randomUUID()}`,
      baseRevision,
      assetId,
      atSeconds,
    });
  }

  /** Bakes and plans one manual motion sequence, registering the media it needs first. */
  prepareMotionSequence(
    projectId: string,
    baseRevision: string,
    request: MotionSequenceRequest,
  ): Promise<PreparedMotionSequence> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/motion-sequence/prepare`,
      {
        requestId: `motion-${crypto.randomUUID()}`,
        baseRevision,
        sequenceId: request.sequenceId,
        moves: request.moves,
        atSeconds: request.atSeconds,
        ...(request.background ? { background: request.background } : {}),
        ...(request.trackId ? { trackId: request.trackId } : {}),
      },
    );
  }

  /** Adds one of Kator's own sound effects to the project's media. */
  addSoundEffect(
    projectId: string,
    baseRevision: string,
    soundId: SoundEffectId,
  ): Promise<MediaImportResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/sound-effect`, {
      requestId: `sound-${crypto.randomUUID()}`,
      baseRevision,
      soundId,
    });
  }

  /** A sound effect to listen to; `<audio src>` cannot send the token the route needs. */
  async fetchSoundEffect(projectId: string, soundId: SoundEffectId): Promise<Blob> {
    const res = await serverFetch(
      `${this.conn.baseUrl}/api/projects/${encodeURIComponent(projectId)}/sound-effect?id=${soundId}`,
      { headers: { authorization: `Bearer ${this.conn.capabilityToken}` } },
    );
    if (!res.ok) throw new KatorRpcError('MISSING_ASSET', res.status, res.statusText);
    return res.blob();
  }

  /** Adds one of Kator's own music tracks to the project's media. */
  addMusicTrack(
    projectId: string,
    baseRevision: string,
    trackId: MusicTrackId,
  ): Promise<MediaImportResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/music-track`, {
      requestId: `music-${crypto.randomUUID()}`,
      baseRevision,
      trackId,
    });
  }

  /** A music track to listen to; `<audio src>` cannot send the token the route needs. */
  async fetchMusicTrack(projectId: string, trackId: MusicTrackId): Promise<Blob> {
    const res = await serverFetch(
      `${this.conn.baseUrl}/api/projects/${encodeURIComponent(projectId)}/music-track?id=${trackId}`,
      { headers: { authorization: `Bearer ${this.conn.capabilityToken}` } },
    );
    if (!res.ok) throw new KatorRpcError('MISSING_ASSET', res.status, res.statusText);
    return res.blob();
  }

  /**
   * Browser upload of one file: the page cannot see file paths, so the server stores a Kator-owned
   * copy outside the project and imports it on the same revision-checked path. XMLHttpRequest is
   * used because fetch cannot report upload progress. Cancelling rejects with UPLOAD_CANCELLED.
   */
  uploadMedia(
    projectId: string,
    baseRevision: string,
    file: Blob & { readonly name: string },
    options: {
      readonly signal?: AbortSignal;
      readonly onProgress?: (sentBytes: number) => void;
    } = {},
  ): Promise<MediaImportResponse> {
    return new Promise((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new KatorRpcError('UPLOAD_CANCELLED', 0, 'Upload cancelled.'));
        return;
      }
      const query = new URLSearchParams({
        requestId: `upload-${crypto.randomUUID()}`,
        baseRevision,
        name: file.name,
      });
      const xhr = new XMLHttpRequest();
      xhr.open(
        'POST',
        `${this.conn.baseUrl}/api/projects/${encodeURIComponent(projectId)}/media-upload?${query.toString()}`,
      );
      xhr.setRequestHeader('authorization', `Bearer ${this.conn.capabilityToken}`);
      xhr.setRequestHeader('content-type', 'application/octet-stream');
      xhr.upload.onprogress = (event) => options.onProgress?.(event.loaded);
      const onAbort = () => xhr.abort();
      options.signal?.addEventListener('abort', onAbort, { once: true });
      const done = () => options.signal?.removeEventListener('abort', onAbort);
      xhr.onload = () => {
        done();
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(xhr.responseText) as Record<string, unknown>;
        } catch {
          // Reported below as a failed upload.
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(parsed as unknown as MediaImportResponse);
          return;
        }
        const code = typeof parsed['error'] === 'string' ? parsed['error'] : 'RPC_ERROR';
        const msg =
          typeof parsed['message'] === 'string' ? parsed['message'] : 'The upload failed.';
        reject(new KatorRpcError(code, xhr.status, msg));
      };
      xhr.onerror = () => {
        done();
        reject(
          new KatorRpcError('UPLOAD_FAILED', 0, 'The upload failed. Check that Kator is running.'),
        );
      };
      xhr.onabort = () => {
        done();
        reject(new KatorRpcError('UPLOAD_CANCELLED', 0, 'Upload cancelled.'));
      };
      xhr.send(file);
    });
  }

  /** The audio tracks of a registered video and which one plays. */
  listAudioTracks(projectId: string, assetId: string): Promise<AudioTrackListing> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/audio-tracks?assetId=${encodeURIComponent(assetId)}`,
    );
  }

  /** Where a video's preview proxy stands. Never starts a build. */
  proxyStatus(projectId: string, assetId: string): Promise<ProxyPreparationStatus> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/proxy-status?assetId=${encodeURIComponent(assetId)}`,
    );
  }

  /** Starts a preview proxy build, or joins the one already running. */
  prepareProxy(projectId: string, assetId: string): Promise<ProxyPreparationStatus> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/proxy-prepare`, {
      assetId,
    });
  }

  /** Stops a queued or running preview proxy build. */
  cancelProxy(projectId: string, assetId: string): Promise<ProxyPreparationStatus> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/proxy-cancel`, {
      assetId,
    });
  }

  /** Chooses (or with `null` clears) the audio a video plays; one revision, refused when stale. */
  chooseAudioTrack(
    projectId: string,
    baseRevision: string,
    assetId: string,
    streamIndex: number | null,
  ): Promise<{ readonly result: unknown }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/audio-stream`, {
      requestId: `audio-${crypto.randomUUID()}`,
      baseRevision,
      assetId,
      streamIndex,
    });
  }

  async getImportProgress(projectId: string): Promise<MediaImportProgress | null> {
    const out = await this.request<{ progress: MediaImportProgress | null }>(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/media-import`,
    );
    return out.progress;
  }

  /** One caption drawn by the export's own renderer. Nothing is saved. */
  async renderCaption(
    projectId: string,
    input: {
      readonly text: string;
      readonly style: CaptionStyle;
      readonly width: number;
      readonly height: number;
    },
    signal?: AbortSignal,
  ): Promise<Blob> {
    return this.#drawPicture(projectId, 'captions/render', input, signal);
  }

  /** The letters a clip is seen through, white on nothing, in their own size. */
  async renderShapeText(
    projectId: string,
    input: ShapeTextInput,
    signal?: AbortSignal,
  ): Promise<Blob> {
    return this.#drawPicture(projectId, 'shapes/text', input, signal);
  }

  async #drawPicture(
    projectId: string,
    route: string,
    input: object,
    signal: AbortSignal | undefined,
  ): Promise<Blob> {
    const res = await serverFetch(
      `${this.conn.baseUrl}/api/projects/${encodeURIComponent(projectId)}/${route}`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.conn.capabilityToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
        ...(signal ? { signal } : {}),
      },
    );
    if (!res.ok) {
      const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      throw new KatorRpcError(
        typeof parsed['error'] === 'string' ? parsed['error'] : 'RENDER_FAILED',
        res.status,
        typeof parsed['message'] === 'string' ? parsed['message'] : res.statusText,
      );
    }
    return res.blob();
  }

  /** Translates existing timed subtitle cues using the authorized live translation provider. */
  async translateCaptions(
    projectId: string,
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
      readonly consentGranted: true;
    },
    signal?: AbortSignal,
  ): Promise<{
    readonly sourceLanguage: string;
    readonly targetLanguage: 'km' | 'en';
    readonly provider: TranslationProviderKind;
    readonly model: string;
    readonly cues: readonly { readonly id: string; readonly text: string }[];
  }> {
    const res = await serverFetch(
      `${this.conn.baseUrl}/api/projects/${encodeURIComponent(projectId)}/captions/translate`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.conn.capabilityToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
        ...(signal ? { signal } : {}),
      },
    );
    const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new KatorRpcError(
        typeof parsed['error'] === 'string' ? parsed['error'] : 'TRANSLATION_FAILED',
        res.status,
        typeof parsed['message'] === 'string' ? parsed['message'] : res.statusText,
      );
    }
    return parsed as {
      readonly sourceLanguage: string;
      readonly targetLanguage: 'km' | 'en';
      readonly provider: TranslationProviderKind;
      readonly model: string;
      readonly cues: readonly { readonly id: string; readonly text: string }[];
    };
  }

  /** An absolute URL for a path the server signed. */
  signedUrl(path: string): string {
    return `${this.conn.baseUrl}${path}`;
  }

  /** Cancels an active export job. */
  cancelExport(
    projectId: string,
    jobId: string,
  ): Promise<{ cancelled: boolean; job: { jobId: string; status: string } }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/export/${encodeURIComponent(jobId)}/cancel`,
      {},
    );
  }

  /** Registers this window for agent UI commands. The bearer token still authorizes the call. */
  registerUiClient(projectId: string, clientId: string): Promise<UiClientRegistration> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/ui-clients`, {
      clientId,
    });
  }

  /** Long-polls for this window's UI commands; answers with none when the poll times out. */
  async pollUiCommands(
    projectId: string,
    clientId: string,
    signal: AbortSignal,
  ): Promise<readonly UiCommandEnvelope[]> {
    const out = await this.request<{ commands?: unknown }>(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/ui-clients/${encodeURIComponent(clientId)}/commands`,
      undefined,
      { signal },
    );
    return Array.isArray(out.commands) ? (out.commands as UiCommandEnvelope[]) : [];
  }

  postUiCommandResult(
    projectId: string,
    clientId: string,
    commandId: string,
    result: UiCommandResult,
  ): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/ui-clients/${encodeURIComponent(clientId)}/commands/${encodeURIComponent(commandId)}/result`,
      { result },
    );
  }

  /** Tells the server this window is gone; `keepalive` lets it finish while the page unloads. */
  disconnectUiClient(projectId: string, clientId: string): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/ui-clients/${encodeURIComponent(clientId)}/disconnect`,
      {},
      { keepalive: true },
    );
  }

  approveProposal(projectId: string, proposalId: string, baseRevision: string): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/approve`,
      { baseRevision },
    );
  }

  rejectProposal(projectId: string, proposalId: string, reason: string): Promise<ProposalRecord> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}/reject`,
      { reason },
    );
  }

  applyHumanEdit(projectId: string, editRequest: EditRequest): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/commands`,
      editRequest,
    );
  }

  restoreCheckpoint(
    projectId: string,
    checkpointId: string,
    options: { expectedRevision: string },
  ): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/checkpoints/${encodeURIComponent(checkpointId)}/restore`,
      options,
    );
  }

  reconcileRecovery(projectId: string, strategy: 'rollback' | 'complete_commit'): Promise<unknown> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/reconcile`, {
      strategy,
    });
  }
}
