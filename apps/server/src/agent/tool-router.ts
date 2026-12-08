import type { EditCommand, ProposalRecord } from '@kator/contracts';
import { ServerOperationError, type ProjectManager } from '../project/project-manager.js';
import { resolveContainedPath } from '../security.js';

const BLOCKED_UNSAFE_TOOLS = new Set([
  'bash',
  'shell',
  'exec',
  'run_command',
  'write_file',
  'edit_file',
  'delete_file',
  'fs_write',
]);

/**
 * Mediates all agent tool invocations against the single canonical project.
 * Raw shell / filesystem write tools are unconditionally denied; mutating tools only stage proposals.
 */
export class ScopedProjectToolRouter {
  constructor(private readonly projectManager: ProjectManager) {}

  async execute(input: {
    readonly sessionId: string;
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly permissionApproved?: boolean;
  }): Promise<{ readonly result: unknown; readonly stagedProposal?: ProposalRecord }> {
    const { sessionId, toolName, args, permissionApproved = false } = input;

    if (BLOCKED_UNSAFE_TOOLS.has(toolName)) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        `Tool "${toolName}" is blocked: providers cannot bypass staged proposals with direct shell or filesystem writes`,
        403,
      );
    }

    const { metadata, document } = this.projectManager.readState();

    if (toolName === 'get_project_summary') {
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

    if (toolName === 'get_revision') {
      return {
        result: {
          projectId: metadata.projectId,
          activeRevision: metadata.activeRevision,
          checkpoints: this.projectManager.store.listCheckpoints(),
        },
      };
    }

    if (toolName === 'find_shots') {
      const aliasFilter = typeof args['path'] === 'string' ? args['path'] : null;
      if (aliasFilter) {
        // Validate any caller-supplied path against contained project root to block traversal attempts.
        resolveContainedPath(this.projectManager.projectDir, aliasFilter);
      }
      return {
        result: {
          assets: metadata.assets.map((a) => ({
            assetId: a.assetId,
            aliasPath: a.aliasPath,
            duration: a.duration,
            codec: a.codec,
            width: a.width,
            height: a.height,
            sha256: a.sha256,
            readOnly: a.readOnly,
          })),
        },
      };
    }

    if (toolName === 'propose_revision') {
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
      const commands = Array.isArray(args['commands']) ? (args['commands'] as EditCommand[]) : [];

      const proposal = await this.projectManager.stageProposal({
        sessionId,
        summary,
        request: {
          projectId: metadata.projectId,
          baseRevision,
          requestId,
          actor: 'agent',
          commands,
        },
      });
      return { result: proposal, stagedProposal: proposal };
    }

    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      `Unknown or unsupported scoped tool "${toolName}"`,
      400,
    );
  }
}
