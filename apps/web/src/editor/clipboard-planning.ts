import type { CaptionCue, EditCommand, TemplateId } from '@kator/contracts';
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
import type {
  TimelineClipView,
  TimelineTrackView,
  WorkspaceProjectView,
} from './workspace-store.js';

/** Copied clips, as they were when copied. Kept in this window only, for this project only. */
export interface ClipClipboard {
  readonly projectId: string;
  readonly clips: readonly TimelineClipView[];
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
      ...(clip.framing ? [{ kind: 'setFraming' as const, clipId, framing: clip.framing }] : []),
      ...(clip.shape ? [{ kind: 'setShape' as const, clipId, shape: clip.shape }] : []),
      ...(clip.look ? [{ kind: 'setClipLook' as const, clipId, look: clip.look }] : []),
      ...(keyframes.length ? [{ kind: 'setKeyframes' as const, clipId, keyframes }] : []),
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
    ...(clip.framing ? [{ kind: 'setFraming' as const, clipId, framing: clip.framing }] : []),
    ...(clip.masks?.length ? [{ kind: 'setMasks' as const, clipId, masks: clip.masks }] : []),
    ...(clip.shape ? [{ kind: 'setShape' as const, clipId, shape: clip.shape }] : []),
    ...(clip.look ? [{ kind: 'setClipLook' as const, clipId, look: clip.look }] : []),
    ...(clip.fades ? [{ kind: 'setClipFades' as const, clipId, fades: clip.fades }] : []),
    ...(clip.keyframes
      ? [{ kind: 'setKeyframes' as const, clipId, keyframes: clip.keyframes }]
      : []),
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
    const others = kind === 'audio' ? view.tracks : view.tracks.slice(ownIndex + 1);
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
    for (const clip of clips) {
      const start = toFrames(clip.startTime, project) + delta;
      const clipId = `${clip.caption ? 'cap' : clip.template ? 'tpl' : 'clip'}-${crypto.randomUUID()}`;
      if (clip.caption) {
        const cue: CaptionCue = {
          ...clip.caption,
          clipId,
          startMs: clip.caption.startMs + deltaMs,
          endMs: clip.caption.endMs + deltaMs,
        };
        commands.push({ kind: 'setCaption', trackId: target.id, cue });
      } else {
        const built = clipCommands(
          project,
          clip,
          { clipId, trackId: target.id, start },
          clip.linkId && newLinks.get(clip.linkId),
        );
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
