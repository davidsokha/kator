import type { RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds } from '@kator/core';
import { formatTimecode, type WorkspaceProjectView } from './workspace-store.js';

const MAX_LISTED = 20;
const MAX_PLAYHEAD_CLIPS = 6;

function listed(lines: readonly string[]): string {
  const rest = lines.length - MAX_LISTED;
  return [...lines.slice(0, MAX_LISTED), ...(rest > 0 ? [`- and ${String(rest)} more`] : [])].join(
    '\n',
  );
}

/**
 * Playhead position and clips under it at send time, as a compact hint (not an instruction).
 * When viewing a staged proposal ("After"), labels times/IDs as belonging to the proposal.
 */
export function playheadContext(
  project: WorkspaceProjectView | null | undefined,
  playhead: RationalTime | null | undefined,
  viewingProposal = false,
): string | null {
  if (!project || !playhead) return null;
  const playheadSec = rationalTimeToSeconds(playhead);
  // Skip the untouched 00:00:00.000 default on the accepted project so routine prompts stay clean.
  if (!viewingProposal && playheadSec <= 0) return null;
  const under = project.clips
    .filter((clip) => {
      const start = rationalTimeToSeconds(clip.startTime);
      const dur = rationalTimeToSeconds(clip.durationTime);
      return playheadSec >= start && playheadSec <= start + Math.max(0, dur);
    })
    .slice(0, MAX_PLAYHEAD_CLIPS)
    .map((clip) => `${clip.id} "${clip.label}" on ${clip.trackId}`);

  const scope = viewingProposal
    ? 'Viewing proposed edit (After — times and clip IDs below belong to the pending proposal, not the accepted project)'
    : 'Editor context (hint only)';
  const inside = project.inside ? `, in group ${project.inside.groupId}` : '';
  const clipsPart = under.length > 0 ? `; clips at playhead: ${under.join(', ')}` : '';
  return `${scope}: playhead at ${formatTimecode(playhead)}${inside}${clipsPart}`;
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
