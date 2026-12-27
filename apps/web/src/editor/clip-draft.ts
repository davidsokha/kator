import type { CaptionStyle, ClipFraming, ClipLook, ClipMask, ClipShape } from '@kator/contracts';
import { keyframesUnder } from './keyframe-view.js';
import { mapClips, type TimelineClipView, type WorkspaceProjectView } from './workspace-store.js';

/**
 * A change being dragged or slid but not saved yet. It is drawn over the project in this window
 * only; letting go sends one edit and clears it.
 */
export type WorkspaceDraft =
  | {
      readonly kind: 'clip';
      readonly clipId: string;
      readonly framing?: ClipFraming | null;
      readonly masks?: readonly ClipMask[];
      readonly shape?: ClipShape | null;
      readonly look?: ClipLook | null;
      readonly volume?: number;
      /** A drawn shape with other settings. */
      readonly template?: NonNullable<TimelineClipView['template']>;
    }
  | { readonly kind: 'captionStyle'; readonly style: CaptionStyle };

export function applyDraft<T extends WorkspaceProjectView | null>(
  project: T,
  draft: WorkspaceDraft | null,
): T {
  if (!project || !draft) return project;
  if (draft.kind === 'captionStyle') {
    return {
      ...project,
      tracks: project.tracks.map((track) =>
        track.kind === 'captions' ? { ...track, captionStyle: draft.style } : track,
      ),
    };
  }
  const { kind: _kind, clipId, ...patch } = draft;
  const drafted = mapClips(project, (clip) =>
    clip.id === clipId ? { ...clip, ...patch, keyframes: keyframesUnder(clip, patch) } : clip,
  );
  return { ...project, ...drafted };
}
