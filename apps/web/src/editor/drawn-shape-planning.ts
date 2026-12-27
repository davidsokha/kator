import type { SafeScalar } from '@kator/contracts';
import {
  DRAWN_SHAPE_DEFAULTS,
  drawnShapeKeys,
  isDrawnShapeKind,
  isShapeMotion,
  layoutTemplate,
  normalizeTemplateProps,
  rationalTimeToSeconds,
  shapeMotionsFor,
  templateMotionsFor,
  type DrawnShapeKind,
  type DrawnShapeProps,
  type TemplateMotion,
} from '@kator/core';
import {
  MAX_TRACKS,
  TRACK_PREFIX,
  fromFrames,
  isFree,
  nextTrackId,
  toFrames,
  type EditPlan,
} from './edit-planning.js';
import { stageOf, type TimelineClipView, type WorkspaceProjectView } from './workspace-store.js';

/** A shape's settings, with defaults for those that its kind does not have. */
export interface ShapeDesign extends DrawnShapeProps {
  readonly motion?: TemplateMotion | undefined;
}

const NEW_SHAPE_SECONDS = 3;

export const isDrawnShape = (clip: Pick<TimelineClipView, 'template'>) =>
  clip.template?.templateId === 'shape';

/** The design of a shape clip, or null while it is not known. */
export function shapeDesign(clip: Pick<TimelineClipView, 'template'>): ShapeDesign | null {
  const { props } = clip.template ?? {};
  const kind = props?.['shape'];
  if (!isDrawnShape(clip) || !isDrawnShapeKind(kind)) return null;
  return { ...DRAWN_SHAPE_DEFAULTS[kind], ...(props as Partial<ShapeDesign>) };
}

/** The entrances a shape can have as it is. */
export function shapeEntrances(design: ShapeDesign): readonly TemplateMotion[] {
  const own = shapeMotionsFor(design);
  return templateMotionsFor('shape').filter(
    (motion) => !isShapeMotion(motion) || own.includes(motion),
  );
}

/**
 * Only the settings that a kind of shape has, as they are saved. An entrance that it can no longer
 * have, such as drawing an outline that was taken away, becomes the fade.
 */
export function shapeProps(design: ShapeDesign): Record<string, SafeScalar> {
  const { motion } = design;
  return Object.fromEntries([
    ...drawnShapeKeys(design.shape).map((key) => [key, design[key]] as const),
    ...(motion && shapeEntrances(design).includes(motion) ? [['motion', motion] as const] : []),
  ]);
}

const tenth = (value: number, max: number) =>
  Math.round(Math.min(max, Math.max(0, value)) * 10) / 10;

/** Another kind of shape in about the same place, with the settings that both have. */
export function changeDrawnShape(
  design: ShapeDesign,
  kind: DrawnShapeKind,
  stage: { readonly width: number; readonly height: number },
): ShapeDesign {
  const isLine = (shape: DrawnShapeKind) => shape === 'line' || shape === 'arrow';
  if (isLine(design.shape) === isLine(kind)) return { ...design, shape: kind };
  const fresh = DRAWN_SHAPE_DEFAULTS[kind];
  const kept = { ...fresh, color: design.color, shadow: design.shadow, motion: design.motion };
  const short = Math.min(stage.width, stage.height);
  if (isLine(kind)) {
    const half = (design.width * short) / stage.width / 2;
    return {
      ...kept,
      x: tenth(design.x - half, 100),
      toX: tenth(design.x + half, 100),
      y: design.y,
      toY: design.y,
    };
  }
  return {
    ...kept,
    x: tenth((design.x + design.toX) / 2, 100),
    y: tenth((design.y + design.toY) / 2, 100),
  };
}

/** Why a design cannot be drawn, or null when it can. */
function shapeProblem(project: WorkspaceProjectView, design: ShapeDesign): string | null {
  try {
    layoutTemplate(
      'shape',
      normalizeTemplateProps('shape', 1, shapeProps(design)),
      stageOf(project),
    );
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : 'This shape cannot be drawn.';
  }
}

/** Puts a new shape at a frame: on a title track that is free there, or on a new one on top. */
export function planAddShape(
  project: WorkspaceProjectView,
  kind: DrawnShapeKind,
  frame: number,
): EditPlan & { readonly clipId?: string } {
  const length = Math.max(
    1,
    Math.round((NEW_SHAPE_SECONDS * project.fpsNumerator) / project.fpsDenominator),
  );
  const free = project.tracks.find(
    (track) =>
      track.kind === 'overlay' && !track.locked && isFree(project, track.id, frame, length),
  );
  if (!free && project.tracks.length >= MAX_TRACKS) {
    return { ok: false, reason: 'The project has no room for a new track.' };
  }
  const design = DRAWN_SHAPE_DEFAULTS[kind];
  const problem = shapeProblem(project, design);
  if (problem) return { ok: false, reason: problem };
  const trackId = free?.id ?? nextTrackId(project, TRACK_PREFIX.overlay);
  const clipId = `shape-${crypto.randomUUID().slice(0, 8)}`;
  return {
    ok: true,
    clipId,
    commands: [
      ...(free ? [] : [{ kind: 'addTrack', trackId, trackKind: 'overlay' } as const]),
      {
        kind: 'applyTemplate',
        clipId,
        trackId,
        at: fromFrames(frame, project),
        duration: fromFrames(length, project),
        templateId: 'shape',
        version: 1,
        props: shapeProps(design),
      },
    ],
    preview: { start: frame, length },
    summary: `Add ${kind}`,
  };
}

/**
 * Draws a shape clip another way, or makes it last until `sourceOut` of its own time, in frames. A
 * part that was trimmed away stays away, so its fades and keyframes keep their moments.
 */
export function planShapeDesign(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  design: ShapeDesign,
  until?: number,
): EditPlan {
  const problem = shapeProblem(project, design);
  if (problem) return { ok: false, reason: problem };
  const start = toFrames(clip.startTime, project);
  const from = clip.sourceIn ? toFrames(clip.sourceIn, project) : 0;
  const to = until ?? from + toFrames(clip.durationTime, project);
  const own = Math.round(
    ((clip.template?.durationSeconds ?? rationalTimeToSeconds(clip.durationTime)) *
      project.fpsNumerator) /
      project.fpsDenominator,
  );
  const whole = Math.max(own, to);
  return {
    ok: true,
    commands: [
      {
        kind: 'applyTemplate',
        clipId: clip.id,
        trackId: clip.trackId,
        at: clip.startTime,
        duration: fromFrames(whole, project),
        templateId: 'shape',
        version: 1,
        props: shapeProps(design),
      },
      ...(from > 0 || to < whole
        ? [
            {
              kind: 'trim',
              clipId: clip.id,
              sourceIn: fromFrames(from, project),
              sourceOut: fromFrames(to, project),
            } as const,
          ]
        : []),
    ],
    preview: { start, length: to - from },
    summary: `Change ${clip.label}`,
  };
}
