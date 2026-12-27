import type {
  ClipBlend,
  ClipTransition,
  EditCommand,
  TransitionSide,
  TransitionType,
} from '@kator/contracts';
import {
  DEFAULT_TRANSITION_MS,
  TRANSITION_MIN_MS,
  compareRationalTime,
  planBlending,
  planTransition,
  transitionAt,
  transitionHasSide,
  type CutTransition,
  type TransitionClip,
  type TransitionFilm,
} from '@kator/core';
import { clipSettingPlan, type PlannedEdit, type RefusedEdit } from './edit-planning.js';
import { takenIds } from './group-view.js';
import { shownSize } from './picture-layout.js';
import { stageOf, type TimelineClipView, type WorkspaceProjectView } from './workspace-store.js';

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
  const playsOwnSound = (clip: TimelineClipView) => {
    const media = mediaOf.get(clip.mediaId);
    return media?.kind === 'video' && media.hasAudio !== false && clip.embeddedAudio !== false;
  };
  const mediaOf = new Map(project.media.map((media) => [media.id, media]));
  const stage = stageOf(project);
  return {
    stage,
    timebase,
    markers: project.inside ? [] : (project.markers ?? []),
    takenTrackIds: takenIds(project).tracks,
    tracks: project.tracks.map(({ id, kind, locked, hidden, muted }) => ({
      ...{ id, kind, locked },
      hidden: hidden === true,
      muted: muted === true,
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
        source: clip.mediaId,
        volume: playsOwnSound(clip) ? (clip.volume ?? 100) : null,
        ...{ framing: clip.framing ?? null, shape: clip.shape ?? null },
        keyframes: clip.keyframes ?? [],
        blend: clip.blend ?? null,
        size: clip.group ? stage : shownSize(clip, mediaOf.get(clip.mediaId)),
        ...(clip.group
          ? {
              group: {
                middle: {
                  x: clip.group.middle.x / stage.width,
                  y: clip.group.middle.y / stage.height,
                },
                full: clip.group.full,
              },
            }
          : {}),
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

/** Changes how a clip blends, and the transitions at its ends with it. */
export const blendCommands = (
  project: WorkspaceProjectView,
  clipId: string,
  blend: ClipBlend | null,
): readonly EditCommand[] => planBlending(filmOf(project), clipId, blend);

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

/** Another kind of transition at this cut, as long as the one there and from the same side. */
export function planTransitionType(
  project: WorkspaceProjectView,
  clipId: string,
  type: TransitionType | null,
  side?: TransitionSide,
): TransitionEdit {
  const cut = cutTransition(project, clipId);
  const now = cut?.transition;
  const durationMs = now?.durationMs ?? Math.min(DEFAULT_TRANSITION_MS, cut?.maxMs ?? Infinity);
  const from = side ?? now?.from;
  return planCutTransition(
    project,
    clipId,
    type && { type, durationMs, ...(from && transitionHasSide(type) ? { from } : {}) },
  );
}

/**
 * What to say before a transition is chosen: without unused footage the two clips are laid over
 * each other, and everything after the cut comes earlier.
 */
export function transitionWarning(
  project: WorkspaceProjectView,
  clipId: string,
): {
  readonly key: 'transition.shortens' | 'transition.longerShortens';
  readonly seconds: string;
} | null {
  const cut = cutTransition(project, clipId);
  if (!cut) return null;
  const now = cut.transition;
  const overlaps = now !== null && now.type !== 'fade_black';
  const plan = overlaps
    ? planCutTransition(project, clipId, {
        ...now,
        durationMs: Math.min(cut.maxMs, now.durationMs + TRANSITION_MIN_MS),
      })
    : planTransitionType(project, clipId, 'dissolve');
  if (!plan.ok || !plan.shorterMs) return null;
  return {
    key: overlaps ? 'transition.longerShortens' : 'transition.shortens',
    seconds: (plan.shorterMs / 1000).toFixed(2),
  };
}

/** The clip whose cut a selection means: the last one that follows a picture, or what follows it. */
export function selectedCut(
  project: WorkspaceProjectView,
  selection: readonly string[],
): string | null {
  if (!selection.length) return null;
  const film = filmOf(project);
  const cuts = project.clips
    .flatMap((clip) => {
      const cut = transitionAt(film, clip.id);
      return cut ? [{ clip, beforeId: cut.beforeId }] : [];
    })
    .sort((a, b) => compareRationalTime(b.clip.startTime, a.clip.startTime));
  const found =
    cuts.find(({ clip }) => selection.includes(clip.id)) ??
    cuts.find(({ beforeId }) => selection.includes(beforeId));
  return found?.clip.id ?? null;
}
