import type { ProposalRecord, UiCommand, UiCommandResult } from '@kator/contracts';
import { CoreValidationError, validateEditRequest } from '@kator/core';
import { ServerOperationError, type ProjectManager } from '../project/project-manager.js';
import { projectMediaManager } from '../media-proxy.js';
import { resolveContainedPath } from '../security.js';
import { findShots, getContactSheet } from './media-context.js';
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

    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      `Unknown or unsupported scoped tool "${input.toolName}"`,
      400,
    );
  }
}
