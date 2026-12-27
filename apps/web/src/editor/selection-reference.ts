import { formatTimecode, type WorkspaceProjectView } from './workspace-store.js';

const MAX_LISTED = 20;

function listed(lines: readonly string[]): string {
  const rest = lines.length - MAX_LISTED;
  return [...lines.slice(0, MAX_LISTED), ...(rest > 0 ? [`- and ${String(rest)} more`] : [])].join(
    '\n',
  );
}

/**
 * The current selection as text for an agent prompt, with the IDs the agent's tools use. Only
 * items in the accepted project are named: a clip that exists only in a previewed proposal is not
 * something the agent can address. Null when nothing addressable is selected.
 */
export function selectionReference(
  project: WorkspaceProjectView | null | undefined,
  context: 'timeline' | 'media' | null,
  timelineSelection: readonly string[],
  mediaSelection: readonly string[],
): string | null {
  if (!project) return null;
  if (context === 'timeline') {
    const inside = project.inside ? `, in group ${project.inside.groupId}` : '';
    const lines = project.clips
      .filter((clip) => timelineSelection.includes(clip.id))
      .map(
        (clip) =>
          `- ${clip.group ? 'group' : 'clip'} ${clip.id} "${clip.label}" on track ${clip.trackId}, starts ${formatTimecode(clip.startTime)}, duration ${formatTimecode(clip.durationTime)}${clip.group ? '' : `, media ${clip.mediaId}`}${inside}`,
      );
    return lines.length > 0 ? `Selected on the timeline:\n${listed(lines)}` : null;
  }
  if (context === 'media') {
    const lines = project.media
      .filter((item) => mediaSelection.includes(item.id))
      .map((item) => `- ${item.name} (${item.id})`);
    return lines.length > 0 ? `Selected in the media panel:\n${listed(lines)}` : null;
  }
  return null;
}
