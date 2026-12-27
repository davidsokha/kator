import type { CaptionCue, EditCommand, RationalTime, TemplateId } from '@kator/contracts';
import { rationalTimeToSeconds, subtractRationalTime } from '@kator/core';
import {
  GENERATED_AUDIO_TRACK,
  MAX_EDIT_COMMANDS,
  MAX_TRACKS,
  TRACK_PREFIX,
  frameToMs,
  fromFrames,
  isFree,
  newLinkId,
  nextTrackId,
  toFrames,
  withLinkedClips,
  type PlannedEdit,
  type RefusedEdit,
} from './edit-planning.js';
import { pastedKeyframes } from './keyframe-view.js';
import { newGroupId } from './group-planning.js';
import { groupOf } from './group-view.js';
import {
  stageOf,
  type GroupView,
  type TimelineClipView,
  type TimelineTrackView,
  type WorkspaceProjectView,
} from './workspace-store.js';

/** Copied clips, as they were when copied. Kept in this window only, for this project only. */
export interface ClipClipboard {
  readonly projectId: string;
  readonly clips: readonly TimelineClipView[];
  /** What the copied groups hold. */
  readonly groups: readonly GroupView[];
  readonly trackKinds: ReadonlyMap<string, TimelineTrackView['kind']>;
  readonly start: number;
  readonly end: number;
}

export type PastePlan = (PlannedEdit & { readonly pastedClipIds: readonly string[] }) | RefusedEdit;

const refuse = (reason: string): RefusedEdit => ({ ok: false, reason });

/** The chosen clips with the clips linked to them, or null when there are none. */
export function copyClips(
  project: WorkspaceProjectView,
  clipIds: readonly string[],
): ClipClipboard | null {
  const clips = withLinkedClips(project, clipIds);
  if (!clips.length) return null;
  const starts = clips.map((clip) => toFrames(clip.startTime, project));
  return {
    projectId: project.projectId,
    clips,
    groups: clips.flatMap((clip) => (clip.group && groupOf(project, clip.id)) || []),
    trackKinds: new Map(project.tracks.map((track) => [track.id, track.kind])),
    start: Math.min(...starts),
    end: Math.max(...clips.map((clip, i) => starts[i]! + toFrames(clip.durationTime, project))),
  };
}

/** The commands that rebuild one clip with its settings. Locks are not copied. */
function clipCommands(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  target: { readonly clipId: string; readonly trackId: string; readonly start: number },
  linkId: string | undefined,
): readonly EditCommand[] | RefusedEdit {
  const { clipId, trackId } = target;
  const at = fromFrames(target.start, project);
  if (clip.template) {
    // The copy starts at the start of the title, also when the original was trimmed.
    const keyframes = pastedKeyframes({ ...clip, sourceIn: undefined }, clip, undefined);
    return [
      {
        kind: 'applyTemplate',
        clipId,
        trackId,
        at,
        duration: clip.durationTime,
        templateId: clip.template.templateId as TemplateId,
        version: 1,
        props: clip.template.props ?? {},
      },
      ...settingCommands(clipId, {
        framing: clip.framing,
        shape: clip.shape,
        look: clip.look,
        blend: clip.blend,
        keyframes,
      }),
    ];
  }
  const media = project.media.find((item) => item.id === clip.mediaId);
  if (!media || clip.missing) return refuse(`The media of ${clip.label} is unavailable.`);
  const sourceIn = clip.sourceIn ?? fromFrames(0, project);
  return [
    {
      kind: 'insertClip',
      clipId,
      mediaId: clip.mediaId,
      trackId,
      at,
      sourceIn,
      sourceOut: clip.sourceOut ?? clip.durationTime,
      ...(linkId ? { linkId } : {}),
      ...(clip.embeddedAudio === false ? { embeddedAudio: false as const } : {}),
    },
    ...(clip.speed
      ? [{ kind: 'setSpeed' as const, clipId, speed: clip.speed, duration: clip.durationTime }]
      : []),
    ...settingCommands(clipId, clip),
    ...(clip.volume !== undefined || clip.duckOthers != null
      ? [
          {
            kind: 'setClipAudio' as const,
            clipId,
            volume: clip.volume ?? 100,
            duckOthers: clip.duckOthers ?? null,
          },
        ]
      : []),
  ];
}

type Setting = 'framing' | 'masks' | 'shape' | 'look' | 'blend' | 'fades' | 'keyframes';

/** The commands that give a new clip those settings of another that it has. */
function settingCommands(
  clipId: string,
  clip: Pick<TimelineClipView, Setting>,
): readonly EditCommand[] {
  const { framing, masks, shape, look, blend, fades, keyframes } = clip;
  return [
    ...(framing ? [{ kind: 'setFraming' as const, clipId, framing }] : []),
    ...(masks?.length ? [{ kind: 'setMasks' as const, clipId, masks }] : []),
    ...(shape ? [{ kind: 'setShape' as const, clipId, shape }] : []),
    ...(look ? [{ kind: 'setClipLook' as const, clipId, look }] : []),
    ...(blend ? [{ kind: 'setClipBlend' as const, clipId, blend }] : []),
    ...(fades ? [{ kind: 'setClipFades' as const, clipId, fades }] : []),
    ...(keyframes?.length ? [{ kind: 'setKeyframes' as const, clipId, keyframes }] : []),
  ];
}

const endFrame = (clip: TimelineClipView, project: WorkspaceProjectView) =>
  toFrames(clip.startTime, project) + toFrames(clip.durationTime, project);

/**
 * The commands that rebuild a group: its pieces are placed on tracks of their own from `spare`,
 * where the film has nothing, and the group made of them there goes to its place. Making the group
 * takes the empty tracks away again.
 */
function groupCommands(
  project: WorkspaceProjectView,
  view: WorkspaceProjectView,
  clip: TimelineClipView,
  contents: GroupView,
  target: { readonly clipId: string; readonly trackId: string; readonly start: number },
  spare: number,
): readonly EditCommand[] | RefusedEdit {
  const stage = stageOf(project);
  const used = contents.tracks.filter((track) =>
    contents.clips.some((piece) => piece.trackId === track.id),
  );
  if (view.tracks.length + used.length > MAX_TRACKS) {
    return refuse('The project has no room for a new track.');
  }
  const from = Math.min(...contents.clips.map((piece) => toFrames(piece.startTime, project)));
  const links = new Map<string, string>();
  const commands: EditCommand[] = [];
  const clipIds: string[] = [];
  let tracks = view.tracks;
  for (const track of used) {
    if (track.kind === 'captions') continue;
    const trackId = nextTrackId({ ...view, tracks }, TRACK_PREFIX[track.kind]);
    tracks = [...tracks, { ...track, id: trackId }];
    commands.push({ kind: 'addTrack', trackId, trackKind: track.kind });
    for (const piece of contents.clips.filter((item) => item.trackId === track.id)) {
      const pieceId = `${piece.template ? 'tpl' : 'clip'}-${crypto.randomUUID()}`;
      const { linkId } = piece;
      if (linkId && !links.has(linkId)) links.set(linkId, newLinkId());
      const start = spare + toFrames(piece.startTime, project) - from;
      const built = clipCommands(
        project,
        piece,
        { clipId: pieceId, trackId, start },
        linkId && links.get(linkId),
      );
      if ('ok' in built) return built;
      commands.push(...built);
      clipIds.push(pieceId);
    }
    if (track.muted || track.hidden) {
      commands.push({
        kind: 'setTrack',
        trackId,
        ...(track.muted ? { muted: true } : {}),
        ...(track.hidden ? { hidden: true } : {}),
      });
    }
  }

  // What is at the start of the group now can have been a while after it.
  const { clipId, trackId } = target;
  const sourceIn = clip.sourceIn ?? fromFrames(0, project);
  const origin = subtractRationalTime(clip.startTime, sourceIn);
  const before = subtractRationalTime(fromFrames(from, project), origin);
  const beforeMs = Math.round(rationalTimeToSeconds(before) * 1000);
  const since = (time: RationalTime) => {
    const left = subtractRationalTime(time, before);
    return rationalTimeToSeconds(left) > 0 ? left : fromFrames(0, project);
  };
  const late = Math.max(0, toFrames(before, project) - toFrames(sourceIn, project));
  const { x, y } = clip.group!.middle;
  return [
    ...commands,
    {
      kind: 'makeGroup',
      groupId: clipId,
      clipIds,
      name: clip.label,
      middle: { x: x / stage.width, y: y / stage.height },
      trackId,
    },
    {
      kind: 'trim',
      clipId,
      sourceIn: since(sourceIn),
      sourceOut: since(clip.sourceOut ?? clip.durationTime),
    },
    { kind: 'move', clipId, trackId, at: fromFrames(target.start + late, project) },
    ...settingCommands(clipId, {
      ...clip,
      keyframes: clip.keyframes?.flatMap((item) =>
        item.atMs < beforeMs ? [] : [{ ...item, atMs: item.atMs - beforeMs }],
      ),
    }),
  ];
}

/**
 * Places copied clips with their first frame at `frame`, keeping the distances between them. Clips
 * return to their own track when it is free there, and otherwise go together to another free or new
 * track of the same kind, so nothing already on the timeline is covered or moved.
 */
export function planPaste(
  project: WorkspaceProjectView,
  clipboard: ClipClipboard,
  frame: number,
): PastePlan {
  if (clipboard.projectId !== project.projectId) {
    return refuse('Copied clips can only be pasted into the project they came from.');
  }
  if (project.inside && clipboard.groups.length) {
    return refuse('A group cannot hold another group. Go back to the film to paste it.');
  }
  if (project.inside && clipboard.clips.some((clip) => clip.caption)) {
    return refuse('A group cannot hold subtitles. Go back to the film to paste them.');
  }
  const delta = frame - clipboard.start;
  const deltaMs = Math.max(
    frameToMs(frame, project) - frameToMs(clipboard.start, project),
    // A subtitle can start between frames; it must not land before the timeline.
    ...clipboard.clips.flatMap(({ caption }) => (caption ? [-caption.startMs] : [])),
  );
  const newLinks = new Map<string, string>();
  for (const { linkId } of clipboard.clips) if (linkId) newLinks.set(linkId, newLinkId());
  const byTrack = new Map<string, TimelineClipView[]>();
  for (const clip of clipboard.clips) {
    byTrack.set(clip.trackId, [...(byTrack.get(clip.trackId) ?? []), clip]);
  }

  let view = project;
  const commands: EditCommand[] = [];
  const pastedClipIds: string[] = [];
  const spare = Math.max(
    frame + clipboard.end - clipboard.start,
    ...project.clips.map((clip) => endFrame(clip, project)),
  );
  // Clips from another place, such as an open group, go on top of what is there.
  let above = 0;
  project.tracks.forEach((track, index) => {
    if (track.kind === 'audio' || track.kind === 'captions') return;
    const length = clipboard.end - clipboard.start;
    if (!isFree(project, track.id, frame, length)) above = index + 1;
  });
  for (const [sourceTrackId, clips] of byTrack) {
    const kind = clipboard.trackKinds.get(sourceTrackId)!;
    const free = (track: TimelineTrackView) =>
      track.kind === kind &&
      !track.locked &&
      clips.every((clip) =>
        isFree(
          view,
          track.id,
          toFrames(clip.startTime, project) + delta,
          toFrames(clip.durationTime, project),
        ),
      );
    const ownIndex = view.tracks.findIndex((track) => track.id === sourceTrackId);
    const own = view.tracks[ownIndex];
    // A lower picture track could be hidden by the clip that is in the way.
    const others = kind === 'audio' ? view.tracks : view.tracks.slice(own ? ownIndex + 1 : above);
    let target =
      own && free(own)
        ? own
        : others.find((track) => free(track) && !GENERATED_AUDIO_TRACK.test(track.id));
    if (!target) {
      if (kind === 'captions') {
        return refuse(
          'There are already subtitles there, or their track is locked. Move the playhead to a free place.',
        );
      }
      if (view.tracks.length >= MAX_TRACKS)
        return refuse('The project has no room for a new track.');
      const id = nextTrackId(view, TRACK_PREFIX[kind]);
      target = { id, label: id, kind, locked: false, muted: false };
      view = { ...view, tracks: [...view.tracks, target] };
      commands.push({ kind: 'addTrack', trackId: id, trackKind: kind });
    }
    if (!own && kind !== 'audio') above = view.tracks.indexOf(target) + 1;
    for (const clip of clips) {
      const start = toFrames(clip.startTime, project) + delta;
      const contents = clipboard.groups.find(({ id }) => id === clip.id);
      const clipId = contents
        ? newGroupId()
        : `${clip.caption ? 'cap' : clip.template ? 'tpl' : 'clip'}-${crypto.randomUUID()}`;
      if (clip.caption) {
        const cue: CaptionCue = {
          ...clip.caption,
          clipId,
          startMs: clip.caption.startMs + deltaMs,
          endMs: clip.caption.endMs + deltaMs,
        };
        commands.push({ kind: 'setCaption', trackId: target.id, cue });
      } else {
        const place = { clipId, trackId: target.id, start };
        const built = contents
          ? groupCommands(project, view, clip, contents, place, spare)
          : clipCommands(project, clip, place, clip.linkId && newLinks.get(clip.linkId));
        if ('ok' in built) return built;
        commands.push(...built);
      }
      pastedClipIds.push(clipId);
      view = {
        ...view,
        clips: [
          ...view.clips,
          { ...clip, id: clipId, trackId: target.id, startTime: fromFrames(start, project) },
        ],
      };
    }
  }
  if (commands.length > MAX_EDIT_COMMANDS) {
    return refuse('That is too many clips to paste at once. Copy fewer at a time.');
  }
  return {
    ok: true,
    commands,
    preview: { start: frame, length: clipboard.end - clipboard.start },
    summary: pastedClipIds.length === 1 ? `Paste ${clipboard.clips[0]!.label}` : 'Paste clips',
    pastedClipIds,
  };
}
