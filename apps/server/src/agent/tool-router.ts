import { parseFilmComposition } from '@kator/core';
import { randomUUID } from 'node:crypto';
import {
  LOCAL_MODEL_IDS,
  type LocalModelId,
  type ProposalRecord,
  type RationalTime,
  type SafeScalar,
  type TemplateId,
  type StartExportRequest,
  type UiCommand,
  type UiCommandResult,
} from '@kator/contracts';
import {
  ASSET_REGISTRY,
  ASSET_REGISTRY_CATEGORIES,
  CoreValidationError,
  MANNEQUIN_PACK_ID,
  assertHalfOpenInterval,
  assertWithinSourceBounds,
  captionTrackCues,
  captionTrackStyle,
  createRationalTime,
  everyClip,
  filterAssets,
  findCaptionTrack,
  isAssetRegistryCategory,
  planMotionSequence,
  rationalTimeToSeconds,
  validateEditRequest,
  validateMotionSequence,
  type AssembleRoughCutPlan,
  type RoughCutMode,
  type RoughCutOverlayPlan,
  type RoughCutSegmentPlan,
} from '@kator/core';
import { ServerOperationError, type ProjectManager } from '../project/project-manager.js';
import { MotionSequenceBaker } from '../motion/motion-sequence-bake.js';
import { planMotionSequenceEdit } from '../motion/motion-sequence-edit.js';
import { motionOutputSize, motionSequenceBakeKey } from '../motion/motion-sequence-key.js';
import { motionMediaId } from '../motion/motion-sequence-media.js';
import { projectMediaManager } from '../media-proxy.js';
import { resolveContainedPath } from '../security.js';
import { SubtitleAcquisitionError } from '../subtitle-acquisition.js';
import { getProductionGuide } from './video-production-guide.js';
import {
  describeBeats,
  awaitBoundedLocalJob,
  buildCaptionsPage,
  buildTranscriptPage,
  describeMediaJobError,
  readLocalTasks,
  type AgentMediaToolsHost,
} from './agent-media-tools.js';
import {
  findShots,
  getContactSheet,
  originalIsPresent,
  resolveShotCandidate,
} from './media-context.js';
import { getEditFrames, type EditToShow } from './edit-frames.js';
import { getEditSound } from './edit-sound.js';
import {
  parseClipRequest,
  readClipPage,
  type ClipPreviewObserver,
} from '../clips/generated-clips.js';
import { listMusicTracks } from '../music-tracks.js';
import { listSoundEffects } from '../sound-effects.js';
import { parseSpeechLines } from './agent-speech.js';
import { buildProjectSummary } from './project-summary.js';
import { isUiAgentToolName, parseUiToolCall } from './ui-client-hub.js';

/** Sends a validated UI command to the window bound to the session. */
export type UiCommandDispatcher = (
  sessionId: string,
  command: UiCommand | StartExportRequest,
) => Promise<UiCommandResult>;

const ALLOWED_SCOPED_TOOLS = new Set([
  'get_project_summary',
  'get_revision',
  'list_checkpoints',
  'get_capabilities',
  'get_production_guide',
  'get_local_tasks',
  'list_audio_tracks',
  'select_audio_track',
  'list_subtitle_streams',
  'list_transcripts',
  'list_voices',
  'get_captions',
  'get_transcript',
  'detect_silences',
  'find_beats',
  'list_assets',
  'list_sound_effects',
  'list_music_tracks',
  'make_clip',
  'make_motion_sequence',
  'install_local_model',
  'make_speech',
  'dub_clip',
  'get_clip_page',
  'sample_ocr',
  'extract_subtitles',
  'transcribe_asset',
  'ocr_subtitles',
  'translate_captions',
  'find_shots',
  'get_contact_sheet',
  'get_edit_frames',
  'listen_to_edit',
  'export_sequence',
  'propose_revision',
  'assemble_rough_cut',
  'ui_seek',
  'ui_select_clip',
  'ui_select_media',
  'ui_open_tab',
]);

const PROHIBITED_EXEC_FS_TOOLS = new Set([
  'bash',
  'sh',
  'zsh',
  'cmd',
  'powershell',
  'pwsh',
  'shell',
  'shell_tool',
  'exec',
  'exec_command',
  'unified_exec',
  'spawn',
  'run_command',
  'write_file',
  'edit_file',
  'multiedit',
  'notebookedit',
  'apply_patch',
  'delete_file',
  'remove_file',
  'unlink',
  'mkdir',
  'fs_write',
  'fs_read',
  'read_file',
  'read',
  'write',
  'edit',
  'glob',
  'grep',
  'webfetch',
  'web_search',
  'agent',
  'task',
]);

function notFound(message: string): UiCommandResult {
  return { ok: false, error: { code: 'NOT_FOUND', message } };
}

const MAX_ROUGH_CUT_SECONDS = 86400;
/** Set by Kator from the turn's own proposal, never by the agent. */
function replacedProposal(args: Readonly<Record<string, unknown>>): string | undefined {
  const id = args['replacesProposalId'];
  return typeof id === 'string' ? id : undefined;
}

const ROUGH_CUT_TOP_KEYS = new Set([
  'baseRevision',
  'summary',
  'requestId',
  'mode',
  'trackId',
  'targetDurationSeconds',
  'segments',
  'overlays',
  'replacesProposalId',
]);
const ROUGH_CUT_SEGMENT_KEYS = new Set([
  'assetId',
  'shotId',
  'mediaId',
  'sourceIn',
  'sourceOut',
  'durationSeconds',
]);
const ROUGH_CUT_OVERLAY_KEYS = new Set(['templateId', 'props', 'atSeconds', 'durationSeconds']);
const NO_KEYS: ReadonlySet<string> = new Set();
const MOTION_SEQUENCE_KEYS = new Set(['sequenceId', 'moves', 'background', 'atSeconds', 'trackId']);
const INSTALL_LOCAL_MODEL_KEYS = new Set(['modelId']);
const LIST_ASSETS_KEYS = new Set(['category', 'query', 'khmerSupport']);

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        `Unexpected property "${key}" in ${label}`,
        400,
      );
    }
  }
}

function assertBoundedString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      `${label} must be a non-empty string of at most ${String(maxLength)} characters`,
      400,
    );
  }
  return value.trim();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function parseRationalArg(value: unknown, label: string): RationalTime {
  if (!isPlainObject(value)) {
    throw new ServerOperationError(
      'INVALID_TIME_BASE',
      `${label} must be a RationalTime object`,
      400,
    );
  }
  const ticks = value['ticks'];
  const rateNumerator = value['rateNumerator'];
  const rateDenominator = value['rateDenominator'];
  if (typeof ticks !== 'string' || !/^-?\d{1,40}$/.test(ticks) || ticks === '-0') {
    throw new ServerOperationError(
      'INVALID_TIME_BASE',
      `${label}.ticks must be an integer string`,
      400,
    );
  }
  try {
    return createRationalTime(ticks, rateNumerator as number, rateDenominator as number);
  } catch (err) {
    if (err instanceof CoreValidationError) {
      throw new ServerOperationError(err.code, err.message, 400);
    }
    throw err;
  }
}

/**
 * Mediates all agent tool invocations against the single canonical project.
 * Raw shell / filesystem write tools are unconditionally denied; mutating tools only stage proposals.
 */
export class ScopedProjectToolRouter {
  private mediaToolsHost: AgentMediaToolsHost | undefined;

  constructor(
    private readonly projectManager: ProjectManager,
    private readonly uiDispatch?: UiCommandDispatcher,
    mediaToolsHost?: AgentMediaToolsHost,
  ) {
    this.mediaToolsHost = mediaToolsHost;
  }

  /** Attaches the server's local AI/transcript host once the project runtime is bound. */
  setMediaToolsHost(host: AgentMediaToolsHost | undefined): void {
    this.mediaToolsHost = host;
  }

  /** The version an agent asks to see or hear: its own waiting edit when it has one. */
  private async askedEdit(
    sessionId: string,
    asked: unknown,
  ): Promise<{ readonly edit: EditToShow; readonly version: 'waiting edit' | 'project' }> {
    if (asked !== undefined && asked !== 'waiting' && asked !== 'project') {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'edit must be "waiting" or "project"',
        400,
      );
    }
    const waiting = asked === 'project' ? null : await this.projectManager.waitingEdit(sessionId);
    if (waiting) return { edit: waiting, version: 'waiting edit' };
    if (asked === 'waiting') {
      throw new ServerOperationError('MISSING_ASSET', 'No edit of yours is waiting', 404);
    }
    return { edit: this.projectManager.readState(), version: 'project' };
  }

  private requireMediaToolsHost(): AgentMediaToolsHost {
    if (!this.mediaToolsHost) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'Local media and transcript tools are unavailable in this runtime',
        503,
      );
    }
    return this.mediaToolsHost;
  }

  private requireAsset(
    assets: ReturnType<ProjectManager['readState']>['metadata']['assets'],
    rawAssetId: unknown,
    toolName: string,
  ) {
    if (typeof rawAssetId !== 'string' || !rawAssetId.trim() || rawAssetId.trim().length > 128) {
      throw new ServerOperationError('MISSING_ASSET', `${toolName} requires a valid assetId`, 400);
    }
    const asset = assets.find((a) => a.assetId === rawAssetId.trim());
    if (!asset) {
      throw new ServerOperationError('MISSING_ASSET', `Unknown assetId "${rawAssetId}"`, 404);
    }
    return asset;
  }

  async execute(input: {
    readonly sessionId: string;
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly exportSource?: 'chat' | 'outside';
    readonly permissionApproved?: boolean;
    readonly allowCrossSessionReplace?: boolean | undefined;
    readonly clipPreviewObserver?: ClipPreviewObserver | undefined;
    /** Ends a wait for a local job when the turn stops or the agent disconnects. */
    readonly signal?: AbortSignal | undefined;
  }): Promise<{ readonly result: unknown; readonly stagedProposal?: ProposalRecord }> {
    const { sessionId, args, permissionApproved = false, signal } = input;
    const rawToolName = typeof input.toolName === 'string' ? input.toolName.trim() : '';
    const normalizedTool = rawToolName.toLowerCase();

    if (
      !rawToolName ||
      PROHIBITED_EXEC_FS_TOOLS.has(normalizedTool) ||
      normalizedTool.startsWith('mcp__') ||
      normalizedTool.startsWith('shell_') ||
      normalizedTool.startsWith('fs_') ||
      normalizedTool.startsWith('bash_') ||
      !ALLOWED_SCOPED_TOOLS.has(normalizedTool)
    ) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        `Tool "${input.toolName}" is blocked: providers cannot bypass staged proposals or invoke shell/filesystem/unallowlisted tools`,
        403,
      );
    }

    const { metadata, document } = this.projectManager.readState();

    if (isUiAgentToolName(normalizedTool)) {
      // View-only: validated against a strict allowlist, never touches the project.
      const command = parseUiToolCall(normalizedTool, args);
      if (command.tool === 'select_clip' && command.clipId !== null) {
        const clipId = command.clipId;
        if (!everyClip(document).some((c) => c.id === clipId)) {
          return { result: notFound(`Clip "${clipId}" is not in the project`) };
        }
      }
      if (command.tool === 'select_media' && command.mediaId !== null) {
        const mediaId = command.mediaId;
        if (!metadata.assets.some((a) => a.assetId === mediaId)) {
          return { result: notFound(`Media "${mediaId}" is not in the project`) };
        }
      }
      if (!this.uiDispatch) {
        return {
          result: {
            ok: false,
            error: { code: 'UNAVAILABLE', message: 'No editor window is connected' },
          } satisfies UiCommandResult,
        };
      }
      return { result: await this.uiDispatch(sessionId, command) };
    }

    if (normalizedTool === 'get_project_summary') {
      const waiting =
        args['edit'] === undefined || args['edit'] === 'project'
          ? undefined
          : (await this.askedEdit(sessionId, args['edit'])).edit;
      return {
        result: buildProjectSummary({
          projectDir: this.projectManager.projectDir,
          metadata: waiting?.metadata ?? metadata,
          document: waiting
            ? parseFilmComposition(waiting.filmHtml, waiting.metadata.defaultTimebase)
            : document,
          ...(waiting ? { shotFiles: waiting.shotFiles } : {}),
          cursor: args['cursor'],
        }),
      };
    }

    if (normalizedTool === 'get_revision') {
      return {
        result: {
          projectId: metadata.projectId,
          activeRevision: metadata.activeRevision,
        },
      };
    }

    if (normalizedTool === 'get_capabilities') {
      return { result: await this.requireMediaToolsHost().getCapabilities() };
    }

    if (normalizedTool === 'get_production_guide') {
      return { result: getProductionGuide(args['topic']) };
    }

    if (normalizedTool === 'list_checkpoints') {
      const checkpoints = this.projectManager.store
        .listCheckpoints()
        .slice(0, 50)
        .map((cp) => ({
          checkpointId: cp.checkpointId,
          revisionId: cp.revisionId,
          parentRevisionId: cp.parentRevisionId,
          authorKind: cp.authorKind,
          summary: cp.summary,
          createdAt: cp.createdAt,
        }));
      return { result: { activeRevision: metadata.activeRevision, checkpoints } };
    }

    if (normalizedTool === 'get_local_tasks') {
      const host = this.requireMediaToolsHost();
      const { taskId, waitMs } = args;
      const tasks = await readLocalTasks({
        list: () => host.getLocalTasks?.() ?? [],
        taskId:
          taskId === undefined
            ? undefined
            : assertBoundedString(taskId, 'get_local_tasks.taskId', 128),
        waitMs: typeof waitMs === 'number' && Number.isFinite(waitMs) ? waitMs : undefined,
        signal,
      });
      return { result: { tasks } };
    }

    if (normalizedTool === 'list_audio_tracks') {
      const host = this.requireMediaToolsHost();
      if (!host.listAudioTracks) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Audio track inspection is unavailable in this runtime',
          503,
        );
      }
      const asset = this.requireAsset(metadata.assets, args['assetId'], 'list_audio_tracks');
      return { result: { assetId: asset.assetId, ...(await host.listAudioTracks(asset)) } };
    }

    if (normalizedTool === 'select_audio_track') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "select_audio_track" requires explicit session permission grant',
          403,
        );
      }
      const host = this.requireMediaToolsHost();
      if (!host.selectAudioTrack) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Audio track selection is unavailable in this runtime',
          503,
        );
      }
      const asset = this.requireAsset(metadata.assets, args['assetId'], 'select_audio_track');
      const rawIdx = args['streamIndex'];
      if (!(
        rawIdx === null ||
        (typeof rawIdx === 'number' && Number.isInteger(rawIdx) && rawIdx >= 0)
      )) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'select_audio_track.streamIndex must be a non-negative integer or null',
          400,
        );
      }
      const baseRevision =
        typeof args['baseRevision'] === 'string' && args['baseRevision'].trim()
          ? args['baseRevision'].trim()
          : metadata.activeRevision;
      const requestId =
        typeof args['requestId'] === 'string' && args['requestId'].trim()
          ? args['requestId'].trim()
          : `aud-${sessionId}-${randomUUID().slice(0, 8)}`;
      return {
        result: await host.selectAudioTrack({
          requestId,
          baseRevision,
          asset,
          streamIndex: rawIdx,
        }),
      };
    }

    if (normalizedTool === 'list_voices') {
      const host = this.requireMediaToolsHost();
      if (!host.listVoices) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Voice preset listing is unavailable in this runtime',
          503,
        );
      }
      return { result: await host.listVoices() };
    }

    if (normalizedTool === 'detect_silences') {
      const host = this.requireMediaToolsHost();
      if (!host.detectSilences) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Silence detection is unavailable in this runtime',
          503,
        );
      }
      const asset = this.requireAsset(metadata.assets, args['assetId'], 'detect_silences');
      const noiseDb =
        typeof args['noiseDb'] === 'number' && Number.isFinite(args['noiseDb'])
          ? Math.max(-90, Math.min(-5, args['noiseDb']))
          : undefined;
      const minDurationSec =
        typeof args['minDurationSec'] === 'number' && Number.isFinite(args['minDurationSec'])
          ? Math.max(0.1, Math.min(60, args['minDurationSec']))
          : undefined;
      const silences = await host.detectSilences({ asset, noiseDb, minDurationSec });
      return {
        result: {
          assetId: asset.assetId,
          noiseDb: noiseDb ?? -38,
          minDurationSec: minDurationSec ?? 0.6,
          totalDetected: silences.length,
          truncated: silences.length > 200,
          silences: silences.slice(0, 200),
        },
      };
    }

    if (normalizedTool === 'list_assets') {
      if (args === null || typeof args !== 'object') {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'list_assets expects a plain object',
          400,
        );
      }
      const proto = Object.getPrototypeOf(args) as object | null;
      if (proto !== Object.prototype && proto !== null) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'list_assets expects a plain object',
          400,
        );
      }
      assertAllowedKeys(args, LIST_ASSETS_KEYS, 'list_assets');
      const rawCategory = args['category'];
      if (rawCategory !== undefined && !isAssetRegistryCategory(rawCategory)) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          `list_assets.category must be one of ${ASSET_REGISTRY_CATEGORIES.join(', ')}`,
          400,
        );
      }
      const rawQuery = args['query'];
      if (rawQuery !== undefined && (typeof rawQuery !== 'string' || rawQuery.length > 120)) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'list_assets.query must be a string of at most 120 characters',
          400,
        );
      }
      const rawKhmer = args['khmerSupport'];
      if (rawKhmer !== undefined && typeof rawKhmer !== 'boolean') {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'list_assets.khmerSupport must be a boolean',
          400,
        );
      }
      const assets = filterAssets({
        category: rawCategory,
        query: rawQuery,
        khmerSupport: rawKhmer,
      });
      return {
        result: {
          total: ASSET_REGISTRY.length,
          matched: assets.length,
          assets,
          note: 'Use list_sound_effects for sound mediaId and project-grid sourceOutTicks, list_music_tracks for CC0 background music, list_voices for installed local voice packs, and propose_revision to apply editable assets.',
        },
      };
    }

    if (normalizedTool === 'list_sound_effects') {
      return { result: listSoundEffects(metadata.defaultTimebase) };
    }

    if (normalizedTool === 'list_music_tracks') {
      return { result: listMusicTracks(metadata.defaultTimebase) };
    }

    if (normalizedTool === 'get_clip_page') {
      return { result: readClipPage(this.projectManager.madeMediaDir, args['mediaId']) };
    }

    if (normalizedTool === 'make_clip') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "make_clip" requires explicit session permission grant',
          403,
        );
      }
      const maker = this.requireMediaToolsHost().generatedClips;
      if (!maker) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Generated clips are unavailable in this runtime',
          503,
        );
      }
      if (args['jobId'] !== undefined) {
        const result = await maker.resume(args['jobId'], signal);
        if (result.status === 'completed') input.clipPreviewObserver?.onReady(result);
        return { result };
      }
      const request = parseClipRequest(args);
      if (request.previewAt?.length) {
        return {
          result: await maker.preview({
            observer: input.clipPreviewObserver,
            request,
            metadata,
            stage: document,
            signal,
          }),
        };
      }
      const result = await maker.make({
        observer: input.clipPreviewObserver,
        request,
        metadata,
        stage: document,
        mediaDir: this.projectManager.madeMediaDir,
        signal,
      });
      if (result.status === 'completed') input.clipPreviewObserver?.onReady(result);
      return { result };
    }

    if (normalizedTool === 'make_motion_sequence') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "make_motion_sequence" requires explicit session permission grant',
          403,
        );
      }
      assertAllowedKeys(
        args as Record<string, unknown>,
        MOTION_SEQUENCE_KEYS,
        'make_motion_sequence',
      );
      const maker = this.requireMediaToolsHost().generatedClips;
      if (!maker) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Motion sequences are unavailable in this runtime',
          503,
        );
      }
      const executable = await maker.browser();
      if (!executable) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          "Motion sequences need the sandboxed clip browser. In Settings -> Local AI -> Generated clips, install it, or call install_local_model with modelId 'clip-browser'.",
          503,
        );
      }
      const rawSequence = {
        packId: MANNEQUIN_PACK_ID,
        ...(args['background'] === undefined ? {} : { background: args['background'] }),
        moves: args['moves'],
      };
      let spec;
      let plan;
      let output;
      let cacheKey;
      let edit;
      try {
        spec = validateMotionSequence(rawSequence);
        plan = planMotionSequence(spec, metadata.defaultTimebase);
        output = motionOutputSize(document.width, document.height);
        cacheKey = motionSequenceBakeKey({
          spec,
          timebase: metadata.defaultTimebase,
          width: output.width,
          height: output.height,
        });
        edit = planMotionSequenceEdit({
          sequenceId: args['sequenceId'],
          sequence: spec,
          atSeconds: args['atSeconds'],
          trackId: args['trackId'],
          mediaId: motionMediaId(cacheKey),
          document,
          timebase: metadata.defaultTimebase,
        });
      } catch (error) {
        if (error instanceof ServerOperationError) throw error;
        if (error instanceof CoreValidationError) {
          throw new ServerOperationError(error.code, error.message, 400);
        }
        throw error;
      }
      const mediaId = motionMediaId(cacheKey);
      const baker = new MotionSequenceBaker(async () => executable);
      const baked = await baker.bake({
        sequence: spec,
        timebase: metadata.defaultTimebase,
        stage: { width: document.width, height: document.height },
        mediaDir: this.projectManager.madeMediaDir,
        ...(signal ? { signal } : {}),
      });
      if (baked.cacheKey !== cacheKey) {
        throw new ServerOperationError(
          'STALE_REVISION',
          'The motion bake does not match the planned sequence revision',
          409,
        );
      }
      const seconds = (frame: number) =>
        Number(
          (
            (frame * metadata.defaultTimebase.rateDenominator) /
            metadata.defaultTimebase.rateNumerator
          ).toFixed(3),
        );
      return {
        result: {
          sequenceId: edit.sequenceId,
          mediaId,
          frameCount: plan.frameCount,
          durationSeconds: edit.durationSeconds,
          width: output.width,
          height: output.height,
          renderer: baked.renderer,
          plan: {
            frameCount: plan.frameCount,
            steps: plan.steps.map((step) => ({
              index: step.index,
              moveId: step.moveId,
              label: step.label,
              startFrame: step.startFrame,
              endFrame: step.endFrame,
              cueFrame: step.cueFrame,
              startSeconds: seconds(step.startFrame),
              endSeconds: seconds(step.endFrame),
              cueSeconds: seconds(step.cueFrame),
              speed: step.speed,
              pauseAfterMs: spec.moves[step.index]?.pauseAfterMs ?? 0,
            })),
            cues: plan.cues.map((cue) => ({
              stepIndex: cue.stepIndex,
              moveId: cue.moveId,
              label: cue.label,
              soundId: cue.soundId,
              frame: cue.frame,
              seconds: rationalTimeToSeconds(cue.time),
              sample: cue.sample,
            })),
          },
          clipIds: edit.clipIds,
          commands: edit.commands,
          note: 'Pass commands unchanged to propose_revision to stage this motion sequence. Reuse the same sequenceId with new moves to replace its picture, HUD and sound; propose_revision replaces any earlier edit from this turn.',
        },
      };
    }

    if (normalizedTool === 'make_speech') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "make_speech" requires explicit session permission grant',
          403,
        );
      }
      const { speech } = this.requireMediaToolsHost();
      if (!speech) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Speech is unavailable in this runtime',
          503,
        );
      }
      if (args['jobId'] !== undefined) {
        return { result: await speech.resume(args['jobId'], signal) };
      }
      return {
        result: await speech.make({
          lines: parseSpeechLines(args['lines']),
          metadata,
          keep: (file, text) => this.projectManager.prepareGeneratedAudio(file, text),
          signal,
        }),
      };
    }

    if (normalizedTool === 'dub_clip') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "dub_clip" requires explicit session permission grant',
          403,
        );
      }
      const { dubber } = this.requireMediaToolsHost();
      if (!dubber) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Dubbing is unavailable in this runtime',
          503,
        );
      }
      return {
        result:
          args['jobId'] !== undefined
            ? await dubber.resume(args['jobId'], signal)
            : await dubber.dub({ args, project: this.projectManager, signal }),
      };
    }

    if (normalizedTool === 'find_beats') {
      const host = this.requireMediaToolsHost();
      if (!host.findBeats) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Beat detection is unavailable in this runtime',
          503,
        );
      }
      const { clipId } = args;
      if (clipId === undefined) {
        const asset = this.requireAsset(metadata.assets, args['assetId'], 'find_beats');
        return { result: describeBeats(await host.findBeats(asset), metadata.defaultTimebase) };
      }
      const clip = everyClip(document).find((c) => c.id === clipId);
      const asset = clip && metadata.assets.find((a) => a.aliasPath === clip.sourcePath);
      if (!asset) {
        throw new ServerOperationError('MISSING_ASSET', 'Unknown clip, or one without media', 404);
      }
      return {
        result: describeBeats(await host.findBeats(asset), metadata.defaultTimebase, clip),
      };
    }

    if (normalizedTool === 'sample_ocr') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "sample_ocr" requires explicit session permission grant',
          403,
        );
      }
      const host = this.requireMediaToolsHost();
      if (!host.sampleOcr) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'OCR sampling is unavailable in this runtime',
          503,
        );
      }
      const asset = this.requireAsset(metadata.assets, args['assetId'], 'sample_ocr');
      const atMs = args['atMs'] === undefined ? 0 : args['atMs'];
      if (typeof atMs !== 'number' || !Number.isFinite(atMs) || atMs < 0) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'sample_ocr.atMs must be a non-negative number',
          400,
        );
      }
      const language =
        typeof args['language'] === 'string' && args['language'].trim()
          ? args['language'].trim().slice(0, 32)
          : undefined;
      try {
        return {
          result: await host.sampleOcr({ asset, atMs, region: args['region'], language }),
        };
      } catch (err) {
        if (err instanceof SubtitleAcquisitionError) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            describeMediaJobError(err.code),
            422,
          );
        }
        throw err;
      }
    }

    if (normalizedTool === 'translate_captions') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "translate_captions" requires explicit session permission grant',
          403,
        );
      }
      const host = this.requireMediaToolsHost();
      if (!host.translateCaptions) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Caption translation is unavailable in this runtime',
          503,
        );
      }
      const targetLanguage = args['targetLanguage'];
      if (targetLanguage !== 'km' && targetLanguage !== 'en') {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'translate_captions.targetLanguage must be "km" or "en"',
          400,
        );
      }
      let cues: { id: string; durationMs: number; text: string }[];
      if (Array.isArray(args['cues']) && args['cues'].length > 0) {
        if (args['cues'].length > 1000) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            'translate_captions.cues cannot exceed 1000 items',
            400,
          );
        }
        cues = args['cues'].map((rawCue, index) => {
          if (!isPlainObject(rawCue)) {
            throw new ServerOperationError(
              'UNSUPPORTED_MUTATION',
              `Cue ${String(index + 1)} must be an object`,
              400,
            );
          }
          const id = assertBoundedString(rawCue['id'], `cues[${String(index)}].id`, 64);
          const text = assertBoundedString(rawCue['text'], `cues[${String(index)}].text`, 240);
          const startMs = typeof rawCue['startMs'] === 'number' ? rawCue['startMs'] : NaN;
          const endMs = typeof rawCue['endMs'] === 'number' ? rawCue['endMs'] : NaN;
          if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
            throw new ServerOperationError(
              'UNSUPPORTED_MUTATION',
              `Cue ${String(index + 1)} requires valid startMs and endMs`,
              400,
            );
          }
          return { id, durationMs: Math.round(endMs - startMs), text };
        });
      } else {
        const track = findCaptionTrack(document);
        if (!track) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            'No caption track exists yet. Pass cues or add captions first.',
            400,
          );
        }
        cues = captionTrackCues(track).map((cue) => ({
          id: cue.clipId,
          durationMs: cue.endMs - cue.startMs,
          text: cue.text,
        }));
        if (cues.length === 0) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            'The caption track is empty. Pass cues or add captions first.',
            400,
          );
        }
      }
      return {
        result: await host.translateCaptions({ targetLanguage, cues }),
      };
    }

    if (normalizedTool === 'list_subtitle_streams') {
      const asset = this.requireAsset(metadata.assets, args['assetId'], 'list_subtitle_streams');
      const streams = await this.requireMediaToolsHost().listSubtitleStreams(asset);
      return { result: { assetId: asset.assetId, streams } };
    }

    if (normalizedTool === 'list_transcripts') {
      const assetFilter =
        typeof args['assetId'] === 'string' && args['assetId'].trim()
          ? args['assetId'].trim()
          : null;
      const all = this.requireMediaToolsHost().listTranscripts();
      const transcripts = assetFilter ? all.filter((item) => item.assetId === assetFilter) : all;
      return { result: { transcripts } };
    }

    if (normalizedTool === 'get_captions') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "get_captions" requires explicit session permission grant',
          403,
        );
      }
      const track = findCaptionTrack(document);
      return {
        result: buildCaptionsPage({
          trackId: track?.id ?? null,
          style: track ? captionTrackStyle(track) : null,
          cues: track ? captionTrackCues(track) : [],
          cursor: args['cursor'],
        }),
      };
    }

    if (normalizedTool === 'get_transcript') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "get_transcript" requires explicit session permission grant',
          403,
        );
      }
      const transcriptId = assertBoundedString(
        args['transcriptId'],
        'get_transcript.transcriptId',
        128,
      );
      const found = this.requireMediaToolsHost().getTranscript(transcriptId);
      if (!found) {
        throw new ServerOperationError(
          'MISSING_ASSET',
          `Unknown transcript "${transcriptId}"`,
          404,
        );
      }
      return {
        result: buildTranscriptPage({
          transcript: found.transcript,
          status: found.status,
          cursor: args['cursor'],
        }),
      };
    }

    if (normalizedTool === 'extract_subtitles') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "extract_subtitles" requires explicit session permission grant',
          403,
        );
      }
      const asset = this.requireAsset(metadata.assets, args['assetId'], 'extract_subtitles');
      const streamIndex = args['streamIndex'];
      if (
        typeof streamIndex !== 'number' ||
        !Number.isSafeInteger(streamIndex) ||
        streamIndex < 0
      ) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'extract_subtitles.streamIndex must be a non-negative integer',
          400,
        );
      }
      try {
        const transcript = await this.requireMediaToolsHost().extractEmbeddedSubtitles({
          asset,
          streamIndex,
        });
        return {
          result: {
            status: 'completed',
            transcriptId: transcript.transcriptId,
            assetId: transcript.asset.assetId,
            originKind: transcript.origin.kind,
            language: transcript.language.tag,
            cueCount: transcript.cues.length,
          },
        };
      } catch (err) {
        if (err instanceof SubtitleAcquisitionError) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            describeMediaJobError(err.code),
            422,
          );
        }
        throw err;
      }
    }

    if (normalizedTool === 'transcribe_asset') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "transcribe_asset" requires explicit session permission grant',
          403,
        );
      }
      const asset = this.requireAsset(metadata.assets, args['assetId'], 'transcribe_asset');
      const rawMode = args['mode'];
      if (rawMode !== undefined && rawMode !== 'fast' && rawMode !== 'accurate') {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'transcribe_asset.mode must be "fast" or "accurate"',
          400,
        );
      }
      const mode: 'fast' | 'accurate' = rawMode ?? 'fast';
      const language =
        typeof args['language'] === 'string' && args['language'].trim()
          ? args['language'].trim().slice(0, 32)
          : undefined;
      const host = this.requireMediaToolsHost();
      try {
        const result = await awaitBoundedLocalJob({
          job: host.startAsrJob({ asset, mode, language }),
          assetId: asset.assetId,
          sourceKind: 'asr',
          waitMs: host.jobWaitMs,
          signal,
        });
        return { result };
      } catch (err) {
        if (err instanceof SubtitleAcquisitionError) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            describeMediaJobError(err.code),
            422,
          );
        }
        throw err;
      }
    }

    if (normalizedTool === 'ocr_subtitles') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "ocr_subtitles" requires explicit session permission grant',
          403,
        );
      }
      const asset = this.requireAsset(metadata.assets, args['assetId'], 'ocr_subtitles');
      const language =
        typeof args['language'] === 'string' && args['language'].trim()
          ? args['language'].trim().slice(0, 32)
          : undefined;
      const host = this.requireMediaToolsHost();
      try {
        const result = await awaitBoundedLocalJob({
          job: host.startOcrJob({ asset, region: args['region'], language }),
          assetId: asset.assetId,
          sourceKind: 'ocr',
          waitMs: host.jobWaitMs,
          signal,
        });
        return { result };
      } catch (err) {
        if (err instanceof SubtitleAcquisitionError) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            describeMediaJobError(err.code),
            422,
          );
        }
        throw err;
      }
    }

    if (normalizedTool === 'find_shots') {
      const aliasFilter = typeof args['path'] === 'string' ? args['path'] : null;
      if (aliasFilter) {
        // Validate any caller-supplied path against contained project root to block traversal attempts.
        resolveContainedPath(this.projectManager.projectDir, aliasFilter);
      }
      return { result: findShots(metadata, args) };
    }

    if (normalizedTool === 'get_contact_sheet') {
      return {
        result: await getContactSheet(
          metadata,
          args,
          projectMediaManager(this.projectManager, metadata.projectId),
        ),
      };
    }

    if (normalizedTool === 'get_edit_frames') {
      const { edit, version } = await this.askedEdit(sessionId, args['edit']);
      return {
        result: await getEditFrames({
          edit,
          showing: version,
          atSeconds: args['atSeconds'],
          projectDir: this.projectManager.projectDir,
          media: projectMediaManager(this.projectManager, metadata.projectId),
          signal,
        }),
      };
    }

    if (normalizedTool === 'install_local_model') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "install_local_model" requires explicit session permission grant',
          403,
        );
      }
      assertAllowedKeys(args, INSTALL_LOCAL_MODEL_KEYS, 'install_local_model');
      const modelId = args['modelId'];
      if (typeof modelId !== 'string' || !LOCAL_MODEL_IDS.includes(modelId as LocalModelId)) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          `modelId must be one of: ${LOCAL_MODEL_IDS.join(', ')}`,
          400,
        );
      }
      if (!this.mediaToolsHost?.installLocalModel) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Local AI installation is not available in this build',
          503,
        );
      }
      return {
        result: await this.mediaToolsHost.installLocalModel(modelId as LocalModelId),
      };
    }

    if (normalizedTool === 'export_sequence') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "export_sequence" requires explicit session permission grant',
          403,
        );
      }
      assertAllowedKeys(args, NO_KEYS, 'export_sequence');
      if (
        input.exportSource === 'outside' &&
        this.projectManager.store
          .listProposals(metadata.projectId)
          .some((p) => p.sessionId === sessionId && p.status === 'reviewable')
      )
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'Wait for your edit to be applied or rejected before exporting',
          409,
        );
      return {
        result: this.uiDispatch
          ? await this.uiDispatch(sessionId, {
              tool: 'start_export',
              source: input.exportSource ?? 'chat',
            })
          : ({
              ok: false,
              error: { code: 'UNAVAILABLE', message: 'No editor window is connected' },
            } satisfies UiCommandResult),
      };
    }

    if (normalizedTool === 'listen_to_edit') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "listen_to_edit" requires explicit session permission grant',
          403,
        );
      }
      const { edit, version } = await this.askedEdit(sessionId, args['edit']);
      return {
        result: await getEditSound({
          edit,
          playing: version,
          startSeconds: args['startSeconds'],
          endSeconds: args['endSeconds'],
          signal,
        }),
      };
    }

    if (normalizedTool === 'propose_revision') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "propose_revision" requires explicit session permission grant',
          403,
        );
      }
      const baseRevision =
        typeof args['baseRevision'] === 'string' ? args['baseRevision'] : metadata.activeRevision;
      const summary =
        typeof args['summary'] === 'string' && args['summary'].trim()
          ? args['summary'].trim()
          : 'Proposed edit batch';
      const requestId =
        typeof args['requestId'] === 'string' && args['requestId'].trim()
          ? args['requestId'].trim()
          : `req-${sessionId}`;

      let validatedRequest;
      try {
        validatedRequest = validateEditRequest({
          projectId: metadata.projectId,
          baseRevision,
          requestId,
          actor: 'agent',
          commands: args['commands'],
        });
      } catch (err) {
        if (err instanceof CoreValidationError) {
          throw new ServerOperationError(err.code, err.message, 400);
        }
        throw err;
      }

      const proposal = await this.projectManager.stageProposal({
        sessionId,
        summary,
        request: validatedRequest,
        replaces: replacedProposal(args),
        allowCrossSessionReplace: input.allowCrossSessionReplace,
      });
      return { result: proposal, stagedProposal: proposal };
    }

    if (normalizedTool === 'assemble_rough_cut') {
      if (!permissionApproved) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'Tool "assemble_rough_cut" requires explicit session permission grant',
          403,
        );
      }
      assertAllowedKeys(args as Record<string, unknown>, ROUGH_CUT_TOP_KEYS, 'assemble_rough_cut');
      const baseRevision =
        typeof args['baseRevision'] === 'string' &&
        args['baseRevision'].trim() &&
        args['baseRevision'].trim().length <= 128
          ? args['baseRevision'].trim()
          : '';
      if (!baseRevision) {
        throw new ServerOperationError(
          'STALE_REVISION',
          'assemble_rough_cut requires an explicit baseRevision',
          409,
        );
      }
      const summary = assertBoundedString(args['summary'], 'assemble_rough_cut.summary', 240);
      const requestId =
        typeof args['requestId'] === 'string' && args['requestId'].trim()
          ? args['requestId'].trim()
          : `rc-${sessionId}-${randomUUID().slice(0, 8)}`;

      const rawMode = args['mode'];
      let mode: RoughCutMode = 'append';
      if (rawMode !== undefined) {
        if (rawMode !== 'append' && rawMode !== 'replace_track') {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            `Invalid rough-cut mode "${String(rawMode)}"`,
            400,
          );
        }
        mode = rawMode;
      }

      const trackId =
        args['trackId'] !== undefined
          ? assertBoundedString(args['trackId'], 'assemble_rough_cut.trackId', 128)
          : undefined;

      const rawTargetDuration = args['targetDurationSeconds'];
      let targetDurationSeconds: number | undefined;
      if (rawTargetDuration !== undefined) {
        if (
          typeof rawTargetDuration !== 'number' ||
          !Number.isFinite(rawTargetDuration) ||
          rawTargetDuration <= 0 ||
          rawTargetDuration > MAX_ROUGH_CUT_SECONDS
        ) {
          throw new ServerOperationError(
            'SOURCE_RANGE_OUT_OF_BOUNDS',
            `targetDurationSeconds must be in (0, ${String(MAX_ROUGH_CUT_SECONDS)}]`,
            400,
          );
        }
        targetDurationSeconds = rawTargetDuration;
      }

      const rawSegments = args['segments'];
      if (!Array.isArray(rawSegments) || rawSegments.length === 0 || rawSegments.length > 32) {
        throw new ServerOperationError(
          'UNSUPPORTED_MUTATION',
          'assemble_rough_cut.segments must contain between 1 and 32 segments',
          400,
        );
      }

      const batchTag = randomUUID().slice(0, 6);
      const segments: RoughCutSegmentPlan[] = rawSegments.map((rawSeg, index) => {
        if (!isPlainObject(rawSeg)) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            `Segment ${String(index + 1)} must be an object`,
            400,
          );
        }
        assertAllowedKeys(rawSeg, ROUGH_CUT_SEGMENT_KEYS, `segments[${String(index)}]`);
        const clipId = `rc-seg-${String(index + 1).padStart(2, '0')}-${batchTag}`;
        const rawDur = rawSeg['durationSeconds'];
        let durationSeconds: number | undefined;
        if (rawDur !== undefined) {
          if (
            typeof rawDur !== 'number' ||
            !Number.isFinite(rawDur) ||
            rawDur <= 0 ||
            rawDur > MAX_ROUGH_CUT_SECONDS
          ) {
            throw new ServerOperationError(
              'SOURCE_RANGE_OUT_OF_BOUNDS',
              `Segment ${String(index + 1)} durationSeconds must be in (0, ${String(MAX_ROUGH_CUT_SECONDS)}]`,
              400,
            );
          }
          durationSeconds = rawDur;
        }

        const hasCandidateFields =
          rawSeg['shotId'] !== undefined || rawSeg['assetId'] !== undefined;
        const hasExplicitFields =
          rawSeg['mediaId'] !== undefined ||
          rawSeg['sourceIn'] !== undefined ||
          rawSeg['sourceOut'] !== undefined;

        if (hasCandidateFields && hasExplicitFields) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            `Segment ${String(index + 1)} must specify either (assetId, shotId) or (mediaId, sourceIn, sourceOut), not both`,
            400,
          );
        }
        if (!hasCandidateFields && !hasExplicitFields) {
          throw new ServerOperationError(
            'MISSING_ASSET',
            `Segment ${String(index + 1)} requires (assetId, shotId) or (mediaId, sourceIn, sourceOut)`,
            400,
          );
        }

        if (hasCandidateFields) {
          if (
            typeof rawSeg['assetId'] !== 'string' ||
            !rawSeg['assetId'].trim() ||
            rawSeg['assetId'].trim().length > 128 ||
            typeof rawSeg['shotId'] !== 'string' ||
            !rawSeg['shotId'].trim() ||
            rawSeg['shotId'].trim().length > 128
          ) {
            throw new ServerOperationError(
              'MISSING_ASSET',
              `Segment ${String(index + 1)} must include both assetId and shotId`,
              400,
            );
          }
          const { asset, candidate } = resolveShotCandidate(
            metadata,
            rawSeg['assetId'].trim(),
            rawSeg['shotId'].trim(),
          );
          return {
            clipId,
            mediaId: asset.assetId,
            selectedIn: candidate.sourceIn,
            selectedOut: candidate.sourceOut,
            durationSeconds,
            sourceKey: `${asset.assetId}:${candidate.shotId}`,
          };
        }

        const mediaId = rawSeg['mediaId'];
        if (typeof mediaId !== 'string' || !mediaId.trim() || mediaId.trim().length > 128) {
          throw new ServerOperationError(
            'MISSING_ASSET',
            `Segment ${String(index + 1)} requires a valid mediaId`,
            400,
          );
        }
        const asset = metadata.assets.find((a) => a.assetId === mediaId.trim());
        if (!asset) {
          throw new ServerOperationError('MISSING_ASSET', `Unknown mediaId "${mediaId}"`, 404);
        }
        if (!originalIsPresent(asset.locator)) {
          throw new ServerOperationError(
            'MISSING_ASSET',
            `Original media for asset "${asset.assetId}" is unavailable on disk`,
            404,
          );
        }
        const sourceIn = parseRationalArg(
          rawSeg['sourceIn'],
          `segments[${String(index)}].sourceIn`,
        );
        const sourceOut = parseRationalArg(
          rawSeg['sourceOut'],
          `segments[${String(index)}].sourceOut`,
        );
        try {
          assertHalfOpenInterval(sourceIn, sourceOut);
          assertWithinSourceBounds(sourceIn, sourceOut, asset.duration);
        } catch (err) {
          if (err instanceof CoreValidationError) {
            throw new ServerOperationError(err.code, err.message, 400);
          }
          throw err;
        }
        return {
          clipId,
          mediaId: asset.assetId,
          selectedIn: sourceIn,
          selectedOut: sourceOut,
          durationSeconds,
          sourceKey: `${asset.assetId}:${sourceIn.ticks}-${sourceOut.ticks}`,
        };
      });

      const rawOverlays = args['overlays'];
      let overlays: RoughCutOverlayPlan[] | undefined;
      if (rawOverlays !== undefined) {
        if (!Array.isArray(rawOverlays) || rawOverlays.length > 8) {
          throw new ServerOperationError(
            'UNSUPPORTED_MUTATION',
            'assemble_rough_cut.overlays must be an array of at most 8 overlays',
            400,
          );
        }
        overlays = rawOverlays.map((rawOvl, index) => {
          if (!isPlainObject(rawOvl)) {
            throw new ServerOperationError(
              'TEMPLATE_PROPS_INVALID',
              `Overlay ${String(index + 1)} must be an object`,
              400,
            );
          }
          assertAllowedKeys(rawOvl, ROUGH_CUT_OVERLAY_KEYS, `overlays[${String(index)}]`);
          const templateId = rawOvl['templateId'] as TemplateId;
          const props = rawOvl['props'];
          const atSeconds = rawOvl['atSeconds'];
          const durationSeconds = rawOvl['durationSeconds'];
          if (!isPlainObject(props)) {
            throw new ServerOperationError(
              'TEMPLATE_PROPS_INVALID',
              `Overlay ${String(index + 1)} props must be an object`,
              400,
            );
          }
          if (
            typeof atSeconds !== 'number' ||
            !Number.isFinite(atSeconds) ||
            atSeconds < 0 ||
            atSeconds > MAX_ROUGH_CUT_SECONDS ||
            typeof durationSeconds !== 'number' ||
            !Number.isFinite(durationSeconds) ||
            durationSeconds <= 0 ||
            durationSeconds > MAX_ROUGH_CUT_SECONDS
          ) {
            throw new ServerOperationError(
              'SOURCE_RANGE_OUT_OF_BOUNDS',
              `Overlay ${String(index + 1)} requires atSeconds in [0, ${String(MAX_ROUGH_CUT_SECONDS)}] and durationSeconds in (0, ${String(MAX_ROUGH_CUT_SECONDS)}]`,
              400,
            );
          }
          return {
            clipId: `rc-ovl-${String(index + 1).padStart(2, '0')}-${batchTag}`,
            templateId,
            props: props as Readonly<Record<string, SafeScalar>>,
            atSeconds,
            durationSeconds,
          };
        });
      }

      const plan: AssembleRoughCutPlan = {
        projectId: metadata.projectId,
        baseRevision,
        requestId,
        mode,
        trackId,
        targetDurationSeconds,
        segments,
        overlays,
      };

      const staged = await this.projectManager.stageRoughCut({
        sessionId,
        summary,
        plan,
        replaces: replacedProposal(args),
        allowCrossSessionReplace: input.allowCrossSessionReplace,
      });

      return {
        result: {
          proposal: staged.proposal,
          warnings: staged.warnings,
          repair: staged.repair,
        },
        stagedProposal: staged.proposal,
      };
    }

    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      `Unknown or unsupported scoped tool "${input.toolName}"`,
      400,
    );
  }
}
