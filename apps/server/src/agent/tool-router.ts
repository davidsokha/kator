import { randomUUID } from 'node:crypto';
import type {
  ProposalRecord,
  RationalTime,
  SafeScalar,
  TemplateId,
  UiCommand,
  UiCommandResult,
} from '@kator/contracts';
import {
  CoreValidationError,
  assertHalfOpenInterval,
  assertWithinSourceBounds,
  createRationalTime,
  validateEditRequest,
  type AssembleRoughCutPlan,
  type RoughCutMode,
  type RoughCutOverlayPlan,
  type RoughCutSegmentPlan,
} from '@kator/core';
import { ServerOperationError, type ProjectManager } from '../project/project-manager.js';
import { projectMediaManager } from '../media-proxy.js';
import { resolveContainedPath } from '../security.js';
import {
  findShots,
  getContactSheet,
  originalIsPresent,
  resolveShotCandidate,
} from './media-context.js';
import { isUiAgentToolName, parseUiToolCall } from './ui-client-hub.js';

/** Sends a validated UI command to the window bound to the session. */
export type UiCommandDispatcher = (
  sessionId: string,
  command: UiCommand,
) => Promise<UiCommandResult>;

const ALLOWED_SCOPED_TOOLS = new Set([
  'get_project_summary',
  'get_revision',
  'find_shots',
  'get_contact_sheet',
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
const ROUGH_CUT_TOP_KEYS = new Set([
  'baseRevision',
  'summary',
  'requestId',
  'mode',
  'trackId',
  'targetDurationSeconds',
  'segments',
  'overlays',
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
  constructor(
    private readonly projectManager: ProjectManager,
    private readonly uiDispatch?: UiCommandDispatcher,
  ) {}

  async execute(input: {
    readonly sessionId: string;
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly permissionApproved?: boolean;
  }): Promise<{ readonly result: unknown; readonly stagedProposal?: ProposalRecord }> {
    const { sessionId, args, permissionApproved = false } = input;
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
        if (!document.tracks.some((t) => t.clips.some((c) => c.id === clipId))) {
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
      return {
        result: {
          projectId: metadata.projectId,
          name: metadata.name,
          activeRevision: metadata.activeRevision,
          timebase: metadata.defaultTimebase,
          tracks: document.tracks.map((t) => ({
            id: t.id,
            locked: t.locked,
            clipCount: t.clips.length,
          })),
          locks: metadata.locks,
        },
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
