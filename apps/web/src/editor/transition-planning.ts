import type { ClipTransition, TransitionType } from '@kator/contracts';
import {
  DEFAULT_TRANSITION_MS,
  planTransition,
  transitionAt,
  type CutTransition,
  type TransitionClip,
  type TransitionFilm,
} from '@kator/core';
import { clipSettingPlan, type PlannedEdit, type RefusedEdit } from './edit-planning.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

function filmOf(project: WorkspaceProjectView): TransitionFilm {
  const kinds = new Map(project.tracks.map((track) => [track.id, track.kind]));
  const images = new Set(
    project.media.filter((media) => media.kind === 'image').map((media) => media.id),
  );
  const timebase = { rateNumerator: project.fpsNumerator, rateDenominator: project.fpsDenominator };
  const kindOf = (clip: TimelineClipView): TransitionClip['kind'] =>
    clip.caption
      ? 'caption'
      : clip.template
        ? 'title'
        : kinds.get(clip.trackId) === 'audio'
          ? 'sound'
          : 'picture';
  return {
    timebase,
    markers: project.markers ?? [],
    tracks: project.tracks.map(({ id, kind, locked, hidden }) => ({
      ...{ id, kind, locked },
      hidden: hidden === true,
    })),
    clips: project.clips.map((clip) => {
      const sourceIn = clip.sourceIn ?? { ticks: '0', ...timebase };
      const sourceOut = clip.sourceOut ?? clip.durationTime;
      return {
        ...{ id: clip.id, trackId: clip.trackId, name: clip.label, kind: kindOf(clip) },
        ...{ at: clip.startTime, duration: clip.durationTime, sourceIn, sourceOut },
        sourceDuration: images.has(clip.mediaId) ? null : (clip.sourceDuration ?? sourceOut),
        speed: clip.speed ?? 1,
        fades: clip.fades ?? null,
        linkId: clip.linkId ?? null,
        // A locked track has its own rule: it stays where it is.
        lockedProperties: (clip.lockedProperties ?? []).filter(
          () => !project.tracks.find((track) => track.id === clip.trackId)?.locked,
        ),
        ...(clip.caption ? { caption: { clipId: clip.id, ...clip.caption } } : {}),
      };
    }),
  };
}

/** What is between a clip and the picture before it; null when none ends where it begins. */
export function cutTransition(project: WorkspaceProjectView, clipId: string): CutTransition | null {
  return transitionAt(filmOf(project), clipId);
}

export type TransitionEdit = (PlannedEdit & { readonly shorterMs: number }) | RefusedEdit;

/** Puts a transition between a clip and the picture before it, changes it or, with null, removes it. */
export function planCutTransition(
  project: WorkspaceProjectView,
  clipId: string,
  transition: ClipTransition | null,
): TransitionEdit {
  const plan = planTransition(filmOf(project), clipId, transition);
  if (!plan.ok) return plan;
  const label = project.clips.find((clip) => clip.id === clipId)?.label ?? clipId;
  const edit = clipSettingPlan(
    transition ? `Transition into ${label}` : `Remove the transition into ${label}`,
    plan.commands,
  );
  return edit.ok ? { ...edit, shorterMs: plan.shorterMs } : edit;
}

/** Another kind of transition at this cut, as long as the one that is there. */
export function planTransitionType(
  project: WorkspaceProjectView,
  clipId: string,
  type: TransitionType | null,
): TransitionEdit {
  const cut = cutTransition(project, clipId);
  const durationMs =
    cut?.transition?.durationMs ?? Math.min(DEFAULT_TRANSITION_MS, cut?.maxMs ?? Infinity);
  return planCutTransition(project, clipId, type && { type, durationMs });
}
