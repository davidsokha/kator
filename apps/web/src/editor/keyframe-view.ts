import type {
  ClipKeyframe,
  ClipLook,
  ClipShape,
  EditCommand,
  KeyframeEase,
  KeyframeValues,
  RationalTime,
} from '@kator/contracts';
import {
  DEFAULT_FRAMING,
  DEFAULT_LOOK,
  KEYFRAME_PROPERTIES,
  MAX_KEYFRAMES,
  MOTION_PROPERTIES,
  SHAPE_PROPERTIES,
  framingWith,
  hasMotion,
  keyframeValuesAt,
  rationalTimeToSeconds,
  shapeWith,
  type KeyframeProperty,
} from '@kator/core';
import { clipSettingPlan, type EditPlan, type PlannedEdit } from './edit-planning.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

/** Settings that get their keyframes together: a picture's place, how solid it is, sound, mask. */
export type KeyframeGroup = 'motion' | 'opacity' | 'volume' | 'shape';
const GROUPS: Readonly<Record<KeyframeGroup, readonly KeyframeProperty[]>> = {
  motion: MOTION_PROPERTIES,
  opacity: ['opacity'],
  volume: ['volume'],
  shape: SHAPE_PROPERTIES,
};

const names = (keyframe: ClipKeyframe, property: KeyframeProperty) =>
  keyframe[property] !== undefined;
const isKeyed = (clip: TimelineClipView, property: KeyframeProperty) =>
  Boolean(clip.keyframes?.some((keyframe) => names(keyframe, property)));

/** The clip with the settings it has at one moment of its source. */
export function clipAtSource(
  clip: TimelineClipView,
  sourceMs: number,
  /** Keyframes of the sound, when it comes from another clip. */
  soundKeyframes = clip.keyframes,
): TimelineClipView {
  if (!clip.keyframes && !soundKeyframes) return clip;
  const { volume: _volume, ...values } = keyframeValuesAt(clip.keyframes ?? [], sourceMs);
  const { volume } = keyframeValuesAt(soundKeyframes ?? [], sourceMs);
  return {
    ...clip,
    ...(clip.keyframes && hasMotion(clip.keyframes)
      ? { framing: framingWith(clip.framing ?? null, values) }
      : {}),
    ...(values.opacity === undefined
      ? {}
      : { look: { ...(clip.look ?? DEFAULT_LOOK), opacity: values.opacity } }),
    ...(volume === undefined ? {} : { volume }),
    ...(clip.shape ? { shape: shapeWith(clip.shape, values) } : {}),
  };
}

/** The source moment a clip shows at a timeline time, or at its nearest end outside it. */
export function sourceMsAt(
  clip: TimelineClipView,
  time: RationalTime,
  frameSeconds: number,
): number {
  const length = rationalTimeToSeconds(clip.durationTime);
  const offset = rationalTimeToSeconds(time) - rationalTimeToSeconds(clip.startTime);
  const inside = Math.max(0, Math.min(length - frameSeconds, offset));
  const from = clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0;
  return (from + inside * (clip.speed ?? 1)) * 1000;
}

const frameSecondsOf = (project: WorkspaceProjectView) =>
  project.fpsDenominator / project.fpsNumerator;

/** The project with some clips as they are at the playhead, for the Inspector. */
export function projectAtTime(
  project: WorkspaceProjectView | null,
  clipIds: readonly string[],
  time: RationalTime,
): WorkspaceProjectView | null {
  if (!project?.clips.some((clip) => clip.keyframes && clipIds.includes(clip.id))) return project;
  return {
    ...project,
    clips: project.clips.map((clip) =>
      clip.keyframes && clipIds.includes(clip.id)
        ? clipAtSource(clip, sourceMsAt(clip, time, frameSecondsOf(project)))
        : clip,
    ),
  };
}

/** Milliseconds of source within which a moment counts as being on a keyframe. */
function slack(clip: TimelineClipView, project: WorkspaceProjectView): number {
  return (frameSecondsOf(project) * (clip.speed ?? 1) * 1000) / 2;
}

/** Changes settings at one moment: in the keyframe there, or in a new one. */
function withValues(
  keyframes: readonly ClipKeyframe[],
  sourceMs: number,
  within: number,
  values: KeyframeValues,
): ClipKeyframe[] {
  const here = keyframes.find((keyframe) => Math.abs(keyframe.atMs - sourceMs) <= within);
  if (here) return keyframes.map((item) => (item === here ? { ...item, ...values } : item));
  // The movement on both sides of a new keyframe keeps the way it runs.
  const ease = keyframes.filter((item) => item.atMs < sourceMs).at(-1)?.ease;
  return [
    ...keyframes,
    { atMs: Math.round(sourceMs), ...values, ...(ease && ease !== 'hold' ? { ease } : {}) },
  ].sort((a, b) => a.atMs - b.atMs);
}

/** Whether two records of settings say the same, whatever the order of their parts. */
function alike(a: object, b: object): boolean {
  const text = (value: object) =>
    JSON.stringify(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([x], [y]) => x.localeCompare(y)),
    );
  return text(a) === text(b);
}

const TOO_MANY = `A clip can have at most ${String(MAX_KEYFRAMES)} keyframes.`;

/**
 * An edit as it was made on what the clip shows at the playhead, with changes to keyframed settings
 * moved into a keyframe there. `shown` is the time the person saw the values of; `write` is where
 * the change goes, which is later when it was made while playing.
 */
export function keyframedPlan<T extends PlannedEdit>(
  project: WorkspaceProjectView | null,
  plan: T,
  shown: RationalTime,
  write: RationalTime = shown,
): T {
  // A plan that already says what the keyframes become is complete.
  if (
    !project?.clips.some((clip) => clip.keyframes) ||
    plan.commands.some((command) => command.kind === 'setKeyframes')
  ) {
    return plan;
  }
  const commands = plan.commands.flatMap((command): EditCommand[] => {
    if (
      command.kind !== 'setFraming' &&
      command.kind !== 'setClipLook' &&
      command.kind !== 'setShape' &&
      command.kind !== 'setClipAudio'
    ) {
      return [command];
    }
    const clip = project.clips.find((item) => item.id === command.clipId);
    if (!clip?.keyframes || (command.kind === 'setShape' && !command.shape)) return [command];
    const frame = frameSecondsOf(project);
    const before = keyframeValuesAt(clip.keyframes, sourceMsAt(clip, shown, frame));
    const changed: { -readonly [K in KeyframeProperty]?: number } = {};
    /** The value for the whole clip: what was sent, or its own when the setting is keyframed. */
    const fixed = (property: KeyframeProperty, sent: number, own: number): number => {
      if (!isKeyed(clip, property)) return sent;
      if (Math.abs(sent - (before[property] ?? sent)) > 1e-6) changed[property] = sent;
      return own;
    };
    let rest: EditCommand;
    let same: boolean;
    if (command.kind === 'setFraming') {
      const own = clip.framing ?? DEFAULT_FRAMING;
      const sent = command.framing ?? DEFAULT_FRAMING;
      const framing = {
        ...sent,
        zoom: fixed('zoom', sent.zoom, own.zoom),
        x: fixed('x', sent.x, own.x),
        y: fixed('y', sent.y, own.y),
        angle: fixed('angle', sent.angle ?? 0, own.angle ?? 0),
      };
      same = alike({ ...own, angle: own.angle ?? 0 }, framing);
      rest = { ...command, framing };
    } else if (command.kind === 'setClipLook') {
      const sent = command.look ?? DEFAULT_LOOK;
      const opacity = fixed('opacity', sent.opacity, clip.look?.opacity ?? DEFAULT_LOOK.opacity);
      same = alike(clip.look ?? DEFAULT_LOOK, { ...sent, opacity });
      rest = { ...command, look: { ...sent, opacity } };
    } else if (command.kind === 'setShape') {
      const sent = command.shape!;
      const own = clip.shape ?? sent;
      const { height: sentHeight, ...others } = sent;
      const height =
        sentHeight === undefined
          ? undefined
          : fixed('shapeHeight', sentHeight, own.height ?? sentHeight);
      const angle = fixed('shapeAngle', sent.angle ?? 0, own.angle ?? 0);
      const open = fixed('shapeOpen', sent.open ?? 0, own.open ?? 0);
      const shape = {
        ...others,
        x: fixed('shapeX', sent.x, own.x),
        y: fixed('shapeY', sent.y, own.y),
        width: fixed('shapeWidth', sent.width, own.width),
        ...(height === undefined ? {} : { height }),
        angle,
        open,
      };
      same = alike({ ...own, angle: own.angle ?? 0, open: own.open ?? 0 }, shape);
      rest = { ...command, shape };
    } else {
      const volume = fixed('volume', command.volume, clip.volume ?? 100);
      same = volume === (clip.volume ?? 100) && command.duckOthers === (clip.duckOthers ?? null);
      rest = { ...command, volume };
    }
    if (!Object.keys(changed).length) return [rest];
    const keyframes = withValues(
      clip.keyframes,
      sourceMsAt(clip, write, frame),
      slack(clip, project),
      changed,
    );
    return [...(same ? [] : [rest]), { kind: 'setKeyframes', clipId: clip.id, keyframes }];
  });
  return { ...plan, commands };
}

/** What the keyframe buttons of one group show and do at a moment of the clip. */
export function keyframeState(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  group: KeyframeGroup,
  time: RationalTime,
) {
  const sourceMs = sourceMsAt(clip, time, frameSecondsOf(project));
  const within = slack(clip, project);
  const own = (clip.keyframes ?? []).filter((item) =>
    GROUPS[group].some((key) => names(item, key)),
  );
  const start = (clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0) * 1000;
  const end = start + rationalTimeToSeconds(clip.durationTime) * (clip.speed ?? 1) * 1000;
  // Only those that can be reached: a trimmed clip keeps the rest for when it is made longer.
  const inside = own.filter((item) => item.atMs >= start - within && item.atMs < end);
  return {
    any: own.length > 0,
    here: own.find((item) => Math.abs(item.atMs - sourceMs) <= within) ?? null,
    before: inside.filter((item) => item.atMs < sourceMs - within).at(-1) ?? null,
    after: inside.find((item) => item.atMs > sourceMs + within) ?? null,
    /** Timeline seconds of a source moment. */
    secondsOf: (atMs: number) =>
      rationalTimeToSeconds(clip.startTime) + Math.max(0, atMs - start) / 1000 / (clip.speed ?? 1),
  };
}

function keyframesPlan(clip: TimelineClipView, keyframes: readonly ClipKeyframe[]): EditPlan {
  if (keyframes.length > MAX_KEYFRAMES) return { ok: false, reason: TOO_MANY };
  return clipSettingPlan('Change keyframes', [
    { kind: 'setKeyframes', clipId: clip.id, keyframes },
  ]);
}

function without(
  keyframes: readonly ClipKeyframe[],
  group: KeyframeGroup,
  drop: (keyframe: ClipKeyframe) => boolean,
): ClipKeyframe[] {
  return keyframes.flatMap((keyframe) =>
    drop(keyframe) ? withoutValues([keyframe], GROUPS[group]) : [keyframe],
  );
}

/** Takes settings out of keyframes, and those keyframes away that say nothing else. */
function withoutValues(
  keyframes: readonly ClipKeyframe[],
  properties: readonly KeyframeProperty[],
): ClipKeyframe[] {
  return keyframes.flatMap((keyframe) => {
    const rest = { ...keyframe };
    for (const key of properties) delete (rest as { [K in KeyframeProperty]?: number })[key];
    return Object.keys(rest).some((key) => key !== 'atMs' && key !== 'ease') ? [rest] : [];
  });
}

function shapeValues(shape: ClipShape | null | undefined): KeyframeValues {
  if (!shape) return {};
  const { x, y, width, height, angle = 0, open = 0 } = shape;
  return {
    shapeX: x,
    shapeY: y,
    shapeWidth: width,
    ...(height === undefined ? {} : { shapeHeight: height }),
    shapeAngle: angle,
    shapeOpen: open,
  };
}

/**
 * Sets or removes a clip's mask. The keyframes that move it go with it, and those of its height do
 * when the new one takes its height from its width.
 */
export function planShape(
  clip: Pick<TimelineClipView, 'id' | 'keyframes'>,
  shape: ClipShape | null,
): PlannedEdit {
  const lost: readonly KeyframeProperty[] = !shape
    ? GROUPS.shape
    : shape.height === undefined
      ? ['shapeHeight']
      : [];
  const affected = clip.keyframes?.some((item) => lost.some((key) => item[key] !== undefined));
  return {
    ok: true,
    preview: { start: 0, length: 0 },
    summary: shape ? 'Change mask' : 'Remove mask',
    commands: [
      { kind: 'setShape', clipId: clip.id, shape: affected && shape ? tidyTurn(shape) : shape },
      ...(affected
        ? [
            {
              kind: 'setKeyframes' as const,
              clipId: clip.id,
              keyframes: withoutValues(clip.keyframes!, lost),
            },
          ]
        : []),
    ],
  };
}

/** Adds a keyframe with what the clip shows now, or removes the one that is there. */
export function planToggleKeyframe(
  project: WorkspaceProjectView,
  /** As it is at `time`. */
  clip: TimelineClipView,
  group: KeyframeGroup,
  time: RationalTime,
): EditPlan {
  const keyframes = clip.keyframes ?? [];
  const { here } = keyframeState(project, clip, group, time);
  if (here)
    return keyframesPlan(
      clip,
      without(keyframes, group, (item) => item === here),
    );
  const { zoom, x, y, angle = 0 } = clip.framing ?? DEFAULT_FRAMING;
  const values: Record<KeyframeGroup, KeyframeValues> = {
    motion: { zoom, x, y, angle },
    opacity: { opacity: clip.look?.opacity ?? 100 },
    volume: { volume: clip.volume ?? 100 },
    shape: shapeValues(clip.shape),
  };
  const sourceMs = sourceMsAt(clip, time, frameSecondsOf(project));
  return keyframesPlan(clip, withValues(keyframes, sourceMs, slack(clip, project), values[group]));
}

/** Removes every keyframe of a group. The clip keeps what it shows now. */
export function planClearKeyframes(clip: TimelineClipView, group: KeyframeGroup): EditPlan {
  const keyframes = without(clip.keyframes ?? [], group, () => true);
  const kept: EditCommand =
    group === 'motion'
      ? { kind: 'setFraming', clipId: clip.id, framing: tidyTurn(clip.framing ?? DEFAULT_FRAMING) }
      : group === 'opacity'
        ? { kind: 'setClipLook', clipId: clip.id, look: roundLook(clip) }
        : group === 'shape' && clip.shape
          ? { kind: 'setShape', clipId: clip.id, shape: tidyTurn(clip.shape) }
          : {
              kind: 'setClipAudio',
              clipId: clip.id,
              volume: Math.round(clip.volume ?? 100),
              duckOthers: clip.duckOthers ?? null,
            };
  return clipSettingPlan('Remove keyframes', [
    { kind: 'setKeyframes', clipId: clip.id, keyframes },
    kept,
  ]);
}

const roundLook = (clip: TimelineClipView) => {
  const look = clip.look ?? DEFAULT_LOOK;
  return { ...look, opacity: Math.round(look.opacity) };
};

/** More than one turn is only for keyframes. */
export function tidyTurn<T extends { readonly angle?: number | undefined }>(framing: T): T {
  return framing.angle === undefined
    ? framing
    : { ...framing, angle: ((((framing.angle + 180) % 360) + 360) % 360) - 180 };
}

/** Changes how a movement runs from one keyframe to the next. */
export function planKeyframeEase(
  clip: TimelineClipView,
  keyframe: ClipKeyframe,
  ease: KeyframeEase,
): EditPlan {
  return keyframesPlan(
    clip,
    (clip.keyframes ?? []).map((item) => (item.atMs === keyframe.atMs ? { ...item, ease } : item)),
  );
}

/** While a setting is dragged, its keyframes must not pull it back. */
export function keyframesUnder(
  clip: TimelineClipView,
  draft: {
    readonly framing?: unknown;
    readonly look?: ClipLook | null;
    readonly volume?: unknown;
    readonly shape?: unknown;
  },
): readonly ClipKeyframe[] | undefined {
  let keyframes = clip.keyframes;
  if (!keyframes) return undefined;
  const drop = () => true;
  if (draft.framing !== undefined) keyframes = without(keyframes, 'motion', drop);
  if (draft.look !== undefined) {
    // Kept, with the dragged value all along: a title without them would show its own fades.
    const opacity = draft.look?.opacity ?? DEFAULT_LOOK.opacity;
    keyframes = keyframes.map((item) => (item.opacity === undefined ? item : { ...item, opacity }));
  }
  if (draft.shape !== undefined) keyframes = without(keyframes, 'shape', drop);
  if (draft.volume !== undefined) keyframes = without(keyframes, 'volume', drop);
  return keyframes.length ? keyframes : undefined;
}

/** The keyframes of a copied picture and sound, at the same distance from another clip's start. */
export function pastedKeyframes(
  to: TimelineClipView,
  picture: TimelineClipView | undefined,
  sound: TimelineClipView | undefined,
): ClipKeyframe[] {
  const startOf = (clip: TimelineClipView) =>
    (clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0) * 1000;
  const parts = [
    [picture, (item: ClipKeyframe) => ({ ...item, volume: undefined })],
    [sound, ({ atMs, ease, volume }: ClipKeyframe) => ({ atMs, ease, volume })],
  ] as const;
  const byTime = new Map<number, ClipKeyframe>();
  for (const [from, pick] of parts) {
    for (const keyframe of from?.keyframes ?? []) {
      const elapsed = (keyframe.atMs - startOf(from!)) / (from!.speed ?? 1);
      const atMs = Math.round(startOf(to) + elapsed * (to.speed ?? 1));
      const values = Object.fromEntries(
        Object.entries(pick(keyframe)).filter(
          ([key, value]) => key !== 'atMs' && value !== undefined,
        ),
      );
      if (atMs < 0 || !Object.keys(values).some((key) => key !== 'ease')) continue;
      byTime.set(atMs, { ...byTime.get(atMs), ...values, atMs });
    }
  }
  return [...byTime.values()].sort((a, b) => a.atMs - b.atMs);
}

/** The parts of the timeline, in seconds, in which keyframes move or fade a picture. */
export function movingRanges(project: WorkspaceProjectView | null): [number, number][] {
  return (project?.clips ?? []).flatMap((clip): [number, number][] => {
    const seen = (clip.keyframes ?? []).filter((item) =>
      KEYFRAME_PROPERTIES.some((key) => key !== 'volume' && names(item, key)),
    );
    if (seen.length < 2) return [];
    const start = rationalTimeToSeconds(clip.startTime);
    const from = clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0;
    const at = (item: ClipKeyframe) => start + (item.atMs / 1000 - from) / (clip.speed ?? 1);
    const frame = frameSecondsOf(project!);
    return [
      [
        Math.max(start, at(seen[0]!) - frame),
        Math.min(start + rationalTimeToSeconds(clip.durationTime), at(seen.at(-1)!) + frame),
      ],
    ];
  });
}

/** Where a clip's keyframes are along it, from 0 to 1. Those trimmed away are left out. */
export function keyframeParts(clip: TimelineClipView): number[] {
  if (!clip.keyframes) return [];
  const start = (clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0) * 1000;
  const length = rationalTimeToSeconds(clip.durationTime) * (clip.speed ?? 1) * 1000;
  return clip.keyframes
    .map(({ atMs }) => (atMs - start) / length)
    .filter((part) => part >= -0.001 && part <= 1);
}
