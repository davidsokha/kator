import type {
  CaptionStyle,
  ClipBlend,
  ClipFades,
  ClipFraming,
  ClipKeyframe,
  ClipLook,
  ClipMask,
  ClipShape,
  MediaAssetRecord,
  ProjectMetadata,
  RationalTime,
  SafeScalar,
  TimelineMarker,
} from '@kator/contracts';
import {
  captionTrackStyle,
  clipDuckOthers,
  clipLinkId,
  clipPlaysEmbeddedAudio,
  clipSpeed,
  clipTimelineDuration,
  clipBlend,
  clipFades,
  clipFraming,
  clipKeyframes,
  clipLook,
  clipMasks,
  clipShape,
  clipToCaptionCue,
  clipVolume,
  duckSpans,
  isCaptionClip,
  isCaptionTrack,
  isGroupClip,
  MOTION_ATTR,
  parseClipMotionSequence,
  type DuckSpan,
  type NormalizedMotionSequence,
  inferTrackKind,
  inferMediaKind,
  addRationalTime,
  compareRationalTime,
  convertRationalTime,
  CoreValidationError,
  createRationalTime,
  rationalTimeToSeconds,
  toStageSide,
  isDrawnShapeKind,
  templateDurationSeconds,
  contentsEnd,
  cutClip,
  filmGroups,
  filmScopes,
  groupBlends,
  groupFills,
  groupMiddle,
  groupOrigin,
  placedContents,
  type DrawnShapeKind,
  type PixelRect,
  type ParsedClip,
  type ParsedFilmDocument,
  type ParsedTrack,
} from '@kator/core';
import { spaceAround } from './picture-layout.js';

export const LAYOUT_LIMITS = {
  /** The left column, which shows the media or the agent. */
  mediaWidth: { default: 280, min: 240, max: 1400 },
  inspectorWidth: { default: 320, min: 240, max: 480 },
  /** The same panel while it holds the script table. */
  scriptWidth: { default: 640, min: 400, max: 1100 },
  /** Both side panels in a small window, where they start narrow to keep the preview usable. */
  smallWindowPanel: { default: 224, min: 216, max: 320 },
  timelineHeight: { default: 300, min: 140, max: 480 },
  timelineZoom: { default: 48, min: 0.01, sliderMin: 12, max: 240 },
} as const;

export type MediaKind = 'video' | 'audio' | 'image';
export type MediaStatus = 'ready' | 'missing' | 'unreadable';
export type RightPanelTab = 'inspector' | 'captions' | 'transcript' | 'voice' | 'review';
/** Everything an `open_panel` command can bring forward; the agent has a panel of its own. */
export type WorkspacePanel = RightPanelTab | 'agent';
export type MediaViewMode = 'grid' | 'list';
/** Fit the monitor, or a true scale of the stage's pixels (100% shows it at actual size). */
export type PreviewZoomMode = 'fit' | '25%' | '50%' | '100%' | '200%';
export type SelectionContext = 'media' | 'timeline' | null;
export type SelectionMode = 'replace' | 'toggle' | 'range' | 'clear';

export interface MediaItemView {
  readonly id: string;
  readonly name: string;
  readonly kind: MediaKind;
  readonly durationSeconds: number;
  readonly durationTime?: RationalTime;
  readonly timebaseNumerator: number;
  readonly timebaseDenominator: number;
  readonly status: MediaStatus;
  /** Displayed picture size in pixels; absent for audio and in older fixtures. */
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly thumbnailUrl?: string | undefined;
  /** Video only: sprite of evenly spaced frames for the timeline; add `?frames=N`. */
  readonly filmstripUrl?: string | undefined;
  readonly previewUrl?: string | undefined;
  /**
   * `matroska` for a `.mkv` original. It is never played directly: its preview URL is the proxy
   * (ADR-M1-02), and a failed proxy is shown as unavailable instead of falling back to the file.
   */
  readonly container?: 'matroska' | undefined;
  /** Video only: the audio stream that plays, by the file's own index; absent until chosen. */
  readonly audioStreamIndex?: number | undefined;
  /** Video only: whether the file has sound. Absent when unknown, which counts as yes. */
  readonly hasAudio?: boolean | undefined;
  /** Video only: it has see-through parts, which its proxy would lose. */
  readonly transparent?: boolean | undefined;
}

export interface TimelineTrackView {
  readonly id: string;
  readonly label: string;
  readonly kind: 'video' | 'audio' | 'overlay' | 'captions';
  readonly locked: boolean;
  readonly muted: boolean;
  /** The track's picture is left out of the preview (`hidden` on its `<section>`). */
  readonly hidden?: boolean | undefined;
  /** Caption tracks only: how every caption on it looks. */
  readonly captionStyle?: CaptionStyle | undefined;
}

export interface TimelineClipView {
  readonly id: string;
  readonly mediaId: string;
  readonly trackId: string;
  readonly label: string;
  readonly startTime: RationalTime;
  readonly durationTime: RationalTime;
  /** Source range used by the clip. Absent in fixtures, where the clip starts at source zero. */
  readonly sourceIn?: RationalTime | undefined;
  readonly sourceOut?: RationalTime | undefined;
  /** Length of the registered source, when known. Trims never extend past it. */
  readonly sourceDuration?: RationalTime | undefined;
  /** Locked properties (`trim`, `split`, `move` or `*`). Defaults from `locked` when absent. */
  readonly lockedProperties?: readonly string[] | undefined;
  readonly locked: boolean;
  readonly missing: boolean;
  readonly thumbnailUrl?: string | undefined;
  /** Set for template clips: drawn over the picture, not played as media. */
  readonly template?:
    | {
        readonly templateId: string;
        readonly props?: Readonly<Record<string, SafeScalar>> | undefined;
        /** How long the design itself lasts, of which the clip can show a part. */
        readonly durationSeconds?: number | undefined;
      }
    | undefined;
  /** Set for a baked motion picture clip: its sequence lives in `data-kator-motion`. */
  readonly motion?:
    | {
        readonly sequenceId: string;
        readonly sequence: NormalizedMotionSequence;
      }
    | undefined;
  /** Set for a group, whose pieces are in `WorkspaceProjectView.groups`. Stage pixels. */
  readonly group?:
    | {
        /** What it grows and turns around. */
        readonly middle: { readonly x: number; readonly y: number };
        /** The space its pieces take up, around that middle. */
        readonly box: PixelRect;
        /** Whether a piece of it blends, which it does only with the others in the group. */
        readonly blends?: boolean | undefined;
        /** Whether it surely fills the stage, so that nothing below it shows through. */
        readonly full: boolean;
      }
    | undefined;
  /** Pieces only, when their group is shorter than its contents: what it shows, or null. */
  readonly shown?: ClipSpan | null | undefined;
  /** In the preview only: the group a piece is in, and whether that is drawn as one picture. */
  readonly piece?: { readonly groupId: string; readonly boxed: boolean } | undefined;
  /** In the preview only: the times of a piece before its group cut it, for its fades. */
  readonly uncut?: Pick<ClipSpan, 'startTime' | 'durationTime'> | undefined;
  /** Set for captions: the text, with times in whole milliseconds. */
  readonly caption?:
    | {
        readonly text: string;
        readonly startMs: number;
        readonly endMs: number;
        /** Only the inactive subtitle version is stored alongside the displayed text. */
        readonly originalText?: string | undefined;
        readonly translatedText?: string | undefined;
        readonly speaker?: string | undefined;
      }
    | undefined;
  /** Reframing inside the stage; null or absent shows the whole picture. */
  readonly framing?: ClipFraming | null | undefined;
  readonly masks?: readonly ClipMask[] | undefined;
  /** The mask: the picture is seen only inside it. Absent when all of it is. */
  readonly shape?: ClipShape | null | undefined;
  /** How the picture is turned and coloured; absent as recorded. */
  readonly look?: ClipLook | null | undefined;
  /** How the picture mixes with what lies below it; absent when it is drawn as usual. */
  readonly blend?: ClipBlend | null | undefined;
  readonly fades?: ClipFades | null | undefined;
  /** Settings that change over the clip, timed in its source. Absent when there are none. */
  readonly keyframes?: readonly ClipKeyframe[] | undefined;
  /** 0-100; absent means 100. */
  readonly volume?: number | undefined;
  /** Level (0-100) the other tracks drop to while this clip plays, or null. */
  readonly duckOthers?: number | null | undefined;
  /** Playback speed; absent at normal speed. `durationTime` already includes it. */
  readonly speed?: number | undefined;
  /** Clips with the same link are edited together. */
  readonly linkId?: string | undefined;
  /** False on a video clip whose own sound is turned off. */
  readonly embeddedAudio?: false | undefined;
}

export interface ClipSpan {
  readonly startTime: RationalTime;
  readonly durationTime: RationalTime;
  readonly sourceIn: RationalTime;
  readonly sourceOut: RationalTime;
}

/** What a group holds, with the pieces at their times on the film's timeline. */
export interface GroupView {
  readonly id: string;
  readonly tracks: readonly TimelineTrackView[];
  readonly clips: readonly TimelineClipView[];
}

/** Read-only view projection derived from server/project state. Never a writable timeline. */
export interface WorkspaceProjectView {
  readonly projectId: string;
  readonly projectName: string;
  readonly revision: string;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  readonly media: readonly MediaItemView[];
  readonly tracks: readonly TimelineTrackView[];
  readonly clips: readonly TimelineClipView[];
  /** Named points on the timeline, in time order. Absent when there are none. */
  readonly markers?: readonly TimelineMarker[] | undefined;
  /** Stage (output frame) size in pixels from film.html. Absent in older fixtures: 1920×1080. */
  readonly stage?: StageSize | undefined;
  /** "Original": the displayed size of the first video, or first still, rounded to even pixels. */
  readonly originalStage?: StageSize | null | undefined;
  /** Spans that lower the sound of other tracks, the same ones export uses. */
  readonly duckSpans?: readonly DuckSpan[] | undefined;
  readonly groups?: readonly GroupView[] | undefined;
  /** Set when these are the tracks and clips of one group that was opened. */
  readonly inside?: { readonly groupId: string; readonly film: WorkspaceProjectView } | undefined;
}

/** Changes clips wherever they are, in the film or in a group. */
export function mapClips(
  view: WorkspaceProjectView,
  change: (clip: TimelineClipView) => TimelineClipView,
): WorkspaceProjectView {
  return {
    ...view,
    clips: view.clips.map(change),
    ...(view.groups
      ? { groups: view.groups.map((group) => ({ ...group, clips: group.clips.map(change) })) }
      : {}),
  };
}

/** A frame of a video clip to hold on the timeline; see `planFreezeFrame`. */
export interface FreezeFrameRequest {
  readonly clipId: string;
  /** The ID the held picture gets. */
  readonly newClipId: string;
  /** Timeline frame to hold. */
  readonly frame: number;
  readonly mediaId: string;
  /** The same frame, in the video's own time. */
  readonly atSeconds: number;
}

export interface StageSize {
  readonly width: number;
  readonly height: number;
}

export const DEFAULT_STAGE: StageSize = { width: 1920, height: 1080 };

export function stageOf(project: WorkspaceProjectView | null | undefined): StageSize {
  return project?.stage ?? DEFAULT_STAGE;
}

const SERVER_MEDIA_URL = /^(.*\/api\/projects\/[^/?#]+\/media\/[^/?#]+?)(?:\/proxy)?(\?.*)$/;

/**
 * A sub-route of one of the Kator server's media URLs (`peaks`, `beats`, `thumbnail` or `filmstrip`), with
 * the same grant, or null for media the server does not serve, such as dev files read from Vite.
 */
export function serverMediaRouteUrl(
  previewUrl: string,
  route: 'peaks' | 'beats' | 'thumbnail' | 'filmstrip',
): string | null {
  const match = SERVER_MEDIA_URL.exec(previewUrl);
  return match?.[1] && match[2] ? `${match[1]}/${route}${match[2]}` : null;
}

/** The proxy address for a Matroska asset's grant URL, carrying the chosen audio track. */
export function matroskaProxyUrl(
  grantUrl: string,
  item: Pick<MediaItemView, 'audioStreamIndex'>,
): string {
  const match = SERVER_MEDIA_URL.exec(grantUrl);
  if (!match?.[1] || !match[2]) return grantUrl;
  const audio = item.audioStreamIndex === undefined ? 'unset' : String(item.audioStreamIndex);
  return `${match[1]}/proxy${match[2]}&audio=${audio}`;
}

/**
 * Points media at the server's signed preview URLs, keyed by asset ID. Video and audio get a
 * playable source. Videos and images get the server's small thumbnail, and videos its filmstrip
 * sprite, all under the same per-asset grant. Assets without a URL are unchanged.
 */
export function applyServerMediaUrls(
  view: WorkspaceProjectView,
  urls: ReadonlyMap<string, string>,
): WorkspaceProjectView {
  if (urls.size === 0) return view;
  const media = view.media.map((item) => {
    const url = urls.get(item.id);
    if (!url) return item;
    if (item.kind === 'audio') return { ...item, previewUrl: url };
    // A Matroska original is never given to a media element: its preview is the proxy, and the
    // chosen audio is part of the address so another choice loads another file.
    const playable =
      item.container === 'matroska' && item.kind === 'video' ? matroskaProxyUrl(url, item) : url;
    // A URL the server does not serve frames for keeps the old image fallback.
    const thumbnailUrl =
      serverMediaRouteUrl(url, 'thumbnail') ?? (item.kind === 'image' ? url : undefined);
    const filmstripUrl = item.kind === 'video' ? serverMediaRouteUrl(url, 'filmstrip') : null;
    return {
      ...item,
      previewUrl: playable,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      ...(filmstripUrl ? { filmstripUrl } : {}),
    };
  });
  const thumbnails = new Map(
    media
      .filter((item) => urls.has(item.id) && item.thumbnailUrl)
      .map((item) => [item.id, item.thumbnailUrl]),
  );
  return mapClips({ ...view, media }, (clip) => {
    const thumbnailUrl = thumbnails.get(clip.mediaId);
    return thumbnailUrl ? { ...clip, thumbnailUrl } : clip;
  });
}

/**
 * Marks media whose original the server could not find, and every clip that uses it, as missing,
 * so they are told apart from ordinary clips without trying to play them. Their thumbnails and
 * filmstrips are dropped because none can be made.
 */
export function markUnavailableMedia(
  view: WorkspaceProjectView,
  unavailableIds: ReadonlySet<string>,
): WorkspaceProjectView {
  if (unavailableIds.size === 0) return view;
  const media = view.media.map((item) => {
    if (!unavailableIds.has(item.id)) return item;
    return {
      ...item,
      status: 'missing' as const,
      thumbnailUrl: undefined,
      filmstripUrl: undefined,
    };
  });
  const isGone = (clip: TimelineClipView) => unavailableIds.has(clip.mediaId);
  const incomplete = new Set(
    (view.groups ?? []).filter((group) => group.clips.some(isGone)).map((group) => group.id),
  );
  return mapClips({ ...view, media }, (clip) =>
    isGone(clip)
      ? { ...clip, missing: true, thumbnailUrl: undefined }
      : clip.group && incomplete.has(clip.id)
        ? { ...clip, missing: true }
        : clip,
  );
}

/** Projects canonical Gate 3 ProjectMetadata + ParsedFilmDocument into read-only EditorShell view state. */
export function projectSnapshotToWorkspaceView(input: {
  readonly metadata: ProjectMetadata;
  readonly document?: ParsedFilmDocument;
  readonly templateProps?:
    Readonly<Record<string, Readonly<Record<string, SafeScalar>>>> | undefined;
}): WorkspaceProjectView {
  const { metadata, document, templateProps } = input;
  const lockedClipIds = new Set(metadata.locks.map((lock) => lock.clipId));
  const lockedPropertiesFor = (clipId: string, trackLocked: boolean): string[] =>
    trackLocked
      ? ['*']
      : metadata.locks.filter((lock) => lock.clipId === clipId).map((lock) => lock.property);

  const media: MediaItemView[] = metadata.assets.map((asset) => {
    const filename = asset.aliasPath.split('/').pop() ?? asset.assetId;
    return {
      id: asset.assetId,
      name: generatedLabel(asset) ?? filename,
      kind: inferMediaKind(asset.codec, asset.aliasPath),
      durationSeconds: rationalTimeToSeconds(asset.duration),
      durationTime: asset.duration,
      timebaseNumerator: asset.duration.rateNumerator,
      timebaseDenominator: asset.duration.rateDenominator,
      status: 'ready',
      ...(asset.width > 0 && asset.height > 0 ? { width: asset.width, height: asset.height } : {}),
      ...(asset.container ? { container: asset.container } : {}),
      ...(asset.hasAudio === undefined ? {} : { hasAudio: asset.hasAudio }),
      ...(asset.transparent ? { transparent: true } : {}),
      ...(asset.selectedAudioStream
        ? { audioStreamIndex: asset.selectedAudioStream.streamIndex }
        : {}),
    };
  });

  let tracks: readonly TimelineTrackView[] = [];
  let clips: readonly TimelineClipView[] = [];
  let groups: readonly GroupView[] = [];

  if (document) {
    // The parts of a cut title share its file, and the newest part is not in the list yet.
    const propsBySource = new Map(
      filmScopes(document)
        .flatMap((scope) => scope.tracks.flatMap((track) => track.clips))
        .flatMap((clip) => {
          const props = clip.tag === 'iframe' ? templateProps?.[clip.id] : undefined;
          return props ? [[clip.sourcePath, props] as const] : [];
        }),
    );
    const trackView = (track: ParsedTrack): TimelineTrackView => {
      const captions = isCaptionTrack(track);
      return {
        id: track.id,
        label: captions ? 'Subtitles' : track.id,
        kind: captions ? 'captions' : inferTrackKind(track.id, track.clips[0]?.tag),
        locked: track.locked,
        muted: track.attrs['muted'] === true,
        hidden: track.attrs['hidden'] === true,
        ...(captions ? { captionStyle: captionTrackStyle(track) } : {}),
      };
    };
    const assetFor = (sourcePath: string) =>
      metadata.assets.find(
        (asset) =>
          asset.aliasPath === sourcePath ||
          asset.locator === sourcePath ||
          asset.assetId === sourcePath,
      );
    const clipView = (track: ParsedTrack, clip: ParsedClip): TimelineClipView => {
      const matchedAsset = assetFor(clip.sourcePath);
      const rawLabel = clip.attrs['data-label'];
      const caption = isCaptionClip(clip) ? clipToCaptionCue(clip) : null;
      let motion: TimelineClipView['motion'];
      const rawMotion = clip.attrs[MOTION_ATTR];
      if (typeof rawMotion === 'string') {
        try {
          const parsed = parseClipMotionSequence(rawMotion);
          motion = { sequenceId: parsed.sequenceId, sequence: parsed.sequence };
        } catch {
          motion = undefined;
        }
      }
      const template = templateView(
        clip,
        templateProps?.[clip.id] ?? propsBySource.get(clip.sourcePath),
      );
      const label =
        typeof rawLabel === 'string' && rawLabel.trim()
          ? rawLabel
          : (caption?.text.replace(/\n/g, ' ') ??
            (typeof template?.props?.['text'] === 'string' ? template.props['text'] : null) ??
            shapeLabel(template) ??
            (isGroupClip(clip) ? 'Group' : null) ??
            generatedLabel(matchedAsset) ??
            fileLabel(matchedAsset?.aliasPath) ??
            clip.id);
      const framing = clipFraming(clip);
      const masks = clipMasks(clip);
      const shape = clipShape(clip);
      const look = clipLook(clip);
      const blend = clipBlend(clip);
      const fades = clipFades(clip);
      const keyframes = clipKeyframes(clip);
      const volume = clipVolume(clip);
      const duckOthers = clipDuckOthers(clip);
      const speed = clipSpeed(clip);
      const linkId = clipLinkId(clip);
      return {
        id: clip.id,
        mediaId: matchedAsset?.assetId ?? clip.sourcePath,
        trackId: track.id,
        label,
        startTime: clip.at,
        durationTime: clipTimelineDuration(clip),
        sourceIn: clip.sourceIn,
        sourceOut: clip.sourceOut,
        sourceDuration: clip.tag === 'img' ? undefined : matchedAsset?.duration,
        lockedProperties: lockedPropertiesFor(clip.id, track.locked),
        locked: track.locked || lockedClipIds.has(clip.id),
        missing:
          clip.tag !== 'iframe' &&
          matchedAsset === undefined &&
          !clip.sourcePath.startsWith('template:'),
        ...(motion ? { motion } : {}),
        ...(template ? { template } : {}),
        ...(caption
          ? {
              caption: {
                text: caption.text,
                ...(caption.originalText ? { originalText: caption.originalText } : {}),
                ...(caption.translatedText ? { translatedText: caption.translatedText } : {}),
                startMs: caption.startMs,
                endMs: caption.endMs,
                ...(caption.speaker ? { speaker: caption.speaker } : {}),
              },
            }
          : {}),
        ...(framing ? { framing } : {}),
        ...(masks.length ? { masks } : {}),
        ...(shape ? { shape } : {}),
        ...(look ? { look } : {}),
        ...(blend ? { blend } : {}),
        ...(fades ? { fades } : {}),
        ...(keyframes.length ? { keyframes } : {}),
        ...(volume !== 100 ? { volume } : {}),
        ...(duckOthers !== null ? { duckOthers } : {}),
        ...(speed !== 1 ? { speed } : {}),
        ...(linkId ? { linkId } : {}),
        ...(clipPlaysEmbeddedAudio(clip) ? {} : { embeddedAudio: false as const }),
      };
    };
    const { timebase, width, height } = document;
    const stage = { width, height };
    const viewOf = (contents: readonly ParsedTrack[]) => ({
      tracks: contents.map(trackView),
      clips: contents.flatMap((track) => track.clips.map((clip) => clipView(track, clip))),
    });
    ({ tracks, clips } = viewOf(document.tracks));
    const byId = filmGroups(document);
    groups = [...byId].map(([id, group]) => {
      const contents = placedContents(group);
      const origin = groupOrigin(group.clip);
      const [from, to] = [group.clip.sourceIn, group.clip.sourceOut].map((time) =>
        addRationalTime(origin, time),
      ) as [RationalTime, RationalTime];
      const cut = new Map<string, ClipSpan | null>();
      for (const clip of contents.flatMap((track) => track.clips)) {
        const shown = cutClip(clip, from, to, timebase);
        if (shown === clip) continue;
        cut.set(
          clip.id,
          shown && {
            startTime: shown.at,
            durationTime: clipTimelineDuration(shown),
            sourceIn: shown.sourceIn,
            sourceOut: shown.sourceOut,
          },
        );
      }
      const view = viewOf(contents);
      return {
        id,
        tracks: view.tracks,
        clips: view.clips.map((clip) =>
          cut.has(clip.id) ? { ...clip, shown: cut.get(clip.id) } : clip,
        ),
      };
    });
    clips = clips.map((clip) => {
      const group = byId.get(clip.id);
      const contents = groups.find((item) => item.id === clip.id);
      if (!group || !contents) return clip;
      const { x, y } = groupMiddle(group.clip);
      const middle = { x: x * width, y: y * height };
      const seen = new Set(
        contents.tracks.filter((track) => track.kind !== 'audio').map((track) => track.id),
      );
      const pieces = contents.clips.filter((piece) => seen.has(piece.trackId));
      return {
        ...clip,
        sourceDuration: contentsEnd(group.tracks, timebase),
        group: {
          middle,
          box: spaceAround(middle, pieces, media, stage),
          ...(groupBlends(group) ? { blends: true } : {}),
          full: groupFills(
            group,
            stage,
            (piece) => assetFor(piece.sourcePath),
            (piece) => templateProps?.[piece.id] ?? propsBySource.get(piece.sourcePath),
          ),
        },
      };
    });
  }

  const sourceForOriginal =
    metadata.assets.find(
      (asset) => inferMediaKind(asset.codec, asset.aliasPath) === 'video' && asset.width > 0,
    ) ??
    metadata.assets.find(
      (asset) => inferMediaKind(asset.codec, asset.aliasPath) === 'image' && asset.width > 0,
    );
  const originalStage: StageSize | null =
    sourceForOriginal && sourceForOriginal.height > 0
      ? {
          width: toStageSide(sourceForOriginal.width),
          height: toStageSide(sourceForOriginal.height),
        }
      : null;

  return {
    projectId: metadata.projectId,
    projectName: metadata.name,
    revision: metadata.activeRevision,
    fpsNumerator: document?.timebase.rateNumerator ?? metadata.defaultTimebase.rateNumerator,
    fpsDenominator: document?.timebase.rateDenominator ?? metadata.defaultTimebase.rateDenominator,
    media,
    tracks,
    clips,
    ...(document?.markers?.length ? { markers: document.markers } : {}),
    stage: document ? { width: document.width, height: document.height } : DEFAULT_STAGE,
    originalStage,
    ...(document ? { duckSpans: duckSpans(document) } : {}),
    ...(groups.length ? { groups } : {}),
  };
}

/** Recordings Kator made before they had a name are files named by their hash. */
const GENERATED_FILE = /^generated-[a-f0-9]{64}\.wav$/;

function generatedLabel(
  asset: Pick<MediaAssetRecord, 'displayName' | 'aliasPath'> | undefined,
): string | null {
  if (!asset) return null;
  if (asset.displayName) return asset.displayName;
  const name = asset.aliasPath.split('/').pop() ?? '';
  return GENERATED_FILE.test(name) ? 'Generated speech' : null;
}

function fileLabel(aliasPath: string | undefined): string | null {
  const name = aliasPath
    ?.split('/')
    .pop()
    ?.replace(/\.[^.]+$/, '');
  return name?.trim() ? name : null;
}

function templateView(
  clip: ParsedClip,
  props: Readonly<Record<string, SafeScalar>> | undefined,
): TimelineClipView['template'] | null {
  const templateId = clip.attrs['data-kator-template'];
  if (clip.tag !== 'iframe' || typeof templateId !== 'string') return null;
  const durationSeconds = templateDurationSeconds(clip.attrs);
  return {
    templateId,
    ...(props ? { props } : {}),
    ...(durationSeconds === null ? {} : { durationSeconds }),
  };
}

const SHAPE_LABELS: Readonly<Record<DrawnShapeKind, string>> = {
  rectangle: 'Box',
  ellipse: 'Circle',
  line: 'Line',
  arrow: 'Arrow',
};

function shapeLabel(template: TimelineClipView['template'] | null): string | null {
  if (template?.templateId !== 'shape') return null;
  const kind = template.props?.['shape'];
  return isDrawnShapeKind(kind) ? SHAPE_LABELS[kind] : 'Shape';
}

/** Transient UI-only workspace state. Never creates project revisions or Git history. */
export interface WorkspaceUiState {
  readonly clientId: string;
  readonly mediaWidth: number;
  readonly inspectorWidth: number;
  readonly timelineHeight: number;
  readonly mediaCollapsed: boolean;
  readonly inspectorCollapsed: boolean;
  readonly agentCollapsed: boolean;
  readonly sidebarView: 'media' | 'agent';
  /** The Subtitles tab is shown as a wide table. */
  readonly scriptTable: boolean;
  readonly mediaSearch: string;
  readonly mediaViewMode: MediaViewMode;
  readonly activeRightTab: RightPanelTab;
  readonly previewZoom: PreviewZoomMode;
  readonly timelineZoom: number;
  readonly playhead: RationalTime;
  readonly isPlaying: boolean;
  readonly mediaSelection: readonly string[];
  readonly mediaAnchorId: string | null;
  readonly timelineSelection: readonly string[];
  readonly timelineAnchorId: string | null;
  readonly activeSelectionContext: SelectionContext;
}

export interface WorkspaceLayoutPrefs {
  readonly mediaWidth: number;
  readonly inspectorWidth: number;
  readonly timelineHeight: number;
  readonly mediaCollapsed: boolean;
  readonly inspectorCollapsed: boolean;
  readonly agentCollapsed: boolean;
  /** The Subtitles tab is shown as a wide table. */
  readonly scriptTable: boolean;
  readonly mediaViewMode: MediaViewMode;
  readonly activeRightTab: RightPanelTab;
  readonly timelineZoom: number;
}

export type WorkspaceAction =
  | { readonly type: 'set_media_width'; readonly width: number }
  | { readonly type: 'set_inspector_width'; readonly width: number }
  | { readonly type: 'set_timeline_height'; readonly height: number }
  | { readonly type: 'toggle_media_collapsed'; readonly collapsed?: boolean | undefined }
  | { readonly type: 'toggle_inspector_collapsed'; readonly collapsed?: boolean | undefined }
  | { readonly type: 'toggle_agent_collapsed'; readonly collapsed?: boolean | undefined }
  | { readonly type: 'toggle_sidebar' }
  | { readonly type: 'set_script_table'; readonly open: boolean }
  | { readonly type: 'set_media_search'; readonly query: string }
  | { readonly type: 'set_media_view_mode'; readonly mode: MediaViewMode }
  | { readonly type: 'set_right_tab'; readonly tab: RightPanelTab }
  | { readonly type: 'set_preview_zoom'; readonly zoom: PreviewZoomMode }
  | { readonly type: 'set_timeline_zoom'; readonly pxPerSecond: number }
  | { readonly type: 'step_timeline_zoom'; readonly delta: number }
  | { readonly type: 'set_playhead'; readonly time: RationalTime }
  | {
      readonly type: 'step_playhead_frames';
      readonly frames: number;
      readonly fpsNumerator: number;
      readonly fpsDenominator: number;
      readonly maxTime?: RationalTime | undefined;
    }
  | { readonly type: 'toggle_playing'; readonly playing?: boolean | undefined }
  | {
      readonly type: 'select_media';
      readonly id?: string | undefined;
      readonly mode: SelectionMode;
      readonly orderedIds: readonly string[];
    }
  | {
      readonly type: 'select_timeline';
      readonly id?: string | undefined;
      readonly mode: SelectionMode;
      readonly orderedIds: readonly string[];
    }
  | { readonly type: 'clear_active_selection' };

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function clampTimelineZoom(value: number): number {
  const { min, max } = LAYOUT_LIMITS.timelineZoom;
  if (!Number.isFinite(value)) return LAYOUT_LIMITS.timelineZoom.default;
  return Math.min(max, Math.max(min, value));
}

export function createInitialWorkspaceState(
  clientId = 'client-local-1',
  prefs?: Partial<WorkspaceLayoutPrefs>,
): WorkspaceUiState {
  return {
    clientId,
    mediaWidth: clampNumber(
      prefs?.mediaWidth ?? LAYOUT_LIMITS.mediaWidth.default,
      LAYOUT_LIMITS.mediaWidth.min,
      LAYOUT_LIMITS.mediaWidth.max,
    ),
    inspectorWidth: clampNumber(
      prefs?.inspectorWidth ?? LAYOUT_LIMITS.inspectorWidth.default,
      LAYOUT_LIMITS.inspectorWidth.min,
      LAYOUT_LIMITS.inspectorWidth.max,
    ),
    timelineHeight: clampNumber(
      prefs?.timelineHeight ?? LAYOUT_LIMITS.timelineHeight.default,
      LAYOUT_LIMITS.timelineHeight.min,
      LAYOUT_LIMITS.timelineHeight.max,
    ),
    // Media and the agent share the left column, so at most one of them is open.
    mediaCollapsed: Boolean(prefs?.mediaCollapsed ?? false) || prefs?.agentCollapsed === false,
    inspectorCollapsed: Boolean(prefs?.inspectorCollapsed ?? false),
    agentCollapsed: Boolean(prefs?.agentCollapsed ?? true),
    sidebarView: prefs?.agentCollapsed === false ? 'agent' : 'media',
    scriptTable: Boolean(prefs?.scriptTable ?? false),
    mediaSearch: '',
    mediaViewMode: prefs?.mediaViewMode === 'list' ? 'list' : 'grid',
    // Version history ('review') is opened on request and never restored.
    activeRightTab:
      prefs?.activeRightTab === 'captions' || prefs?.activeRightTab === 'transcript'
        ? prefs.activeRightTab
        : 'inspector',
    previewZoom: 'fit',
    timelineZoom: clampTimelineZoom(prefs?.timelineZoom ?? LAYOUT_LIMITS.timelineZoom.default),
    playhead: createRationalTime('0', 30000, 1001),
    isPlaying: false,
    mediaSelection: [],
    mediaAnchorId: null,
    timelineSelection: [],
    timelineAnchorId: null,
    activeSelectionContext: null,
  };
}

/** Computes next selection IDs and anchor for plain, toggle (Ctrl/Cmd), range (Shift), and clear. */
function updateSelection(
  currentIds: readonly string[],
  currentAnchor: string | null,
  targetId: string | undefined,
  mode: SelectionMode,
  orderedIds: readonly string[],
): { readonly ids: readonly string[]; readonly anchorId: string | null } {
  if (mode === 'clear' || !targetId) {
    return { ids: [], anchorId: null };
  }
  if (!orderedIds.includes(targetId)) {
    return { ids: currentIds, anchorId: currentAnchor };
  }
  if (mode === 'replace') {
    return { ids: [targetId], anchorId: targetId };
  }
  if (mode === 'toggle') {
    const exists = currentIds.includes(targetId);
    const ids = exists ? currentIds.filter((id) => id !== targetId) : [...currentIds, targetId];
    return {
      ids,
      anchorId: exists ? (ids[ids.length - 1] ?? null) : targetId,
    };
  }
  // Range selection preserves ordered sequence from anchor to targetId.
  const anchor = currentAnchor && orderedIds.includes(currentAnchor) ? currentAnchor : targetId;
  const startIdx = orderedIds.indexOf(anchor);
  const endIdx = orderedIds.indexOf(targetId);
  const lo = Math.min(startIdx, endIdx);
  const hi = Math.max(startIdx, endIdx);
  return {
    ids: orderedIds.slice(lo, hi + 1),
    anchorId: anchor,
  };
}

function clampRationalNonNegative(
  candidate: RationalTime,
  fpsNumerator: number,
  fpsDenominator: number,
  maxTime?: RationalTime,
): RationalTime {
  const zero = createRationalTime('0', fpsNumerator, fpsDenominator);
  if (compareRationalTime(candidate, zero) <= 0) {
    return zero;
  }
  if (maxTime && compareRationalTime(candidate, maxTime) > 0) {
    return maxTime;
  }
  return candidate;
}

/** Opens or closes one occupant of the left column; opening it takes the other one's place. */
function openInLeftColumn(
  state: WorkspaceUiState,
  panel: 'media' | 'agent',
  collapsed: boolean,
): WorkspaceUiState {
  const media = panel === 'media' ? collapsed : state.mediaCollapsed || !collapsed;
  const agent = panel === 'agent' ? collapsed : state.agentCollapsed || !collapsed;
  return {
    ...state,
    mediaCollapsed: media,
    agentCollapsed: agent,
    sidebarView: collapsed ? state.sidebarView : panel,
  };
}

/** Pure state transition reducer for transient workspace interactions. */
function stepTimelineZoom(current: number, delta: number): number {
  const { sliderMin } = LAYOUT_LIMITS.timelineZoom;
  let next: number;
  if (delta > 0) {
    next =
      current >= sliderMin
        ? current + delta
        : Math.min(sliderMin, current * Math.pow(1.5, delta / 12));
  } else if (delta < 0) {
    if (current + delta >= sliderMin) next = current + delta;
    else if (current > sliderMin) next = sliderMin;
    else next = current / Math.pow(1.5, -delta / 12);
  } else {
    next = current;
  }
  return clampTimelineZoom(next);
}

export function workspaceReducer(
  state: WorkspaceUiState,
  action: WorkspaceAction,
): WorkspaceUiState {
  switch (action.type) {
    case 'set_media_width':
      return {
        ...state,
        mediaWidth: clampNumber(
          action.width,
          LAYOUT_LIMITS.mediaWidth.min,
          LAYOUT_LIMITS.mediaWidth.max,
        ),
      };
    case 'set_inspector_width':
      return {
        ...state,
        inspectorWidth: clampNumber(
          action.width,
          LAYOUT_LIMITS.inspectorWidth.min,
          LAYOUT_LIMITS.inspectorWidth.max,
        ),
      };
    case 'set_timeline_height':
      return {
        ...state,
        timelineHeight: clampNumber(
          action.height,
          LAYOUT_LIMITS.timelineHeight.min,
          LAYOUT_LIMITS.timelineHeight.max,
        ),
      };
    case 'toggle_media_collapsed':
      return openInLeftColumn(state, 'media', action.collapsed ?? !state.mediaCollapsed);
    case 'toggle_inspector_collapsed':
      return {
        ...state,
        inspectorCollapsed: action.collapsed ?? !state.inspectorCollapsed,
      };
    case 'set_script_table':
      return { ...state, scriptTable: action.open };
    case 'toggle_agent_collapsed':
      return openInLeftColumn(state, 'agent', action.collapsed ?? !state.agentCollapsed);
    case 'toggle_sidebar':
      return openInLeftColumn(
        state,
        state.sidebarView,
        !state.mediaCollapsed || !state.agentCollapsed,
      );
    case 'set_media_search':
      return { ...state, mediaSearch: action.query };
    case 'set_media_view_mode':
      return { ...state, mediaViewMode: action.mode };
    case 'set_right_tab':
      return {
        ...state,
        activeRightTab: action.tab,
        inspectorCollapsed: false,
      };
    case 'set_preview_zoom':
      return { ...state, previewZoom: action.zoom };
    case 'set_timeline_zoom':
      return {
        ...state,
        timelineZoom: clampTimelineZoom(action.pxPerSecond),
      };
    case 'step_timeline_zoom':
      return {
        ...state,
        timelineZoom: stepTimelineZoom(state.timelineZoom, action.delta),
      };
    case 'set_playhead': {
      const clamped = clampRationalNonNegative(
        action.time,
        action.time.rateNumerator,
        action.time.rateDenominator,
      );
      return { ...state, playhead: clamped };
    }
    case 'step_playhead_frames': {
      const aligned = convertRationalTime(
        state.playhead,
        action.fpsNumerator,
        action.fpsDenominator,
        'round',
      );
      const delta = createRationalTime(action.frames, action.fpsNumerator, action.fpsDenominator);
      const next = addRationalTime(aligned, delta);
      return {
        ...state,
        playhead: clampRationalNonNegative(
          next,
          action.fpsNumerator,
          action.fpsDenominator,
          action.maxTime,
        ),
      };
    }
    case 'toggle_playing':
      return { ...state, isPlaying: action.playing ?? !state.isPlaying };
    case 'select_media': {
      const next = updateSelection(
        state.mediaSelection,
        state.mediaAnchorId,
        action.id,
        action.mode,
        action.orderedIds,
      );
      return {
        ...state,
        mediaSelection: next.ids,
        mediaAnchorId: next.anchorId,
        activeSelectionContext:
          next.ids.length > 0 ? 'media' : state.timelineSelection.length > 0 ? 'timeline' : null,
      };
    }
    case 'select_timeline': {
      const next = updateSelection(
        state.timelineSelection,
        state.timelineAnchorId,
        action.id,
        action.mode,
        action.orderedIds,
      );
      return {
        ...state,
        timelineSelection: next.ids,
        timelineAnchorId: next.anchorId,
        activeSelectionContext:
          next.ids.length > 0 ? 'timeline' : state.mediaSelection.length > 0 ? 'media' : null,
      };
    }
    case 'clear_active_selection':
      if (state.activeSelectionContext === 'timeline') {
        return {
          ...state,
          timelineSelection: [],
          timelineAnchorId: null,
          activeSelectionContext: state.mediaSelection.length > 0 ? 'media' : null,
        };
      }
      if (state.activeSelectionContext === 'media') {
        return {
          ...state,
          mediaSelection: [],
          mediaAnchorId: null,
          activeSelectionContext: state.timelineSelection.length > 0 ? 'timeline' : null,
        };
      }
      return state;
  }
}

/** Removes disappeared IDs explicitly after revision updates without silently retargeting. */
export function reconcileSelection(
  state: WorkspaceUiState,
  project: WorkspaceProjectView | null,
): WorkspaceUiState {
  if (!project) {
    if (
      state.mediaSelection.length === 0 &&
      state.timelineSelection.length === 0 &&
      state.activeSelectionContext === null
    ) {
      return state;
    }
    return {
      ...state,
      mediaSelection: [],
      mediaAnchorId: null,
      timelineSelection: [],
      timelineAnchorId: null,
      activeSelectionContext: null,
      isPlaying: false,
    };
  }

  const mediaIds = new Set(project.media.map((item) => item.id));
  const clipIds = new Set(project.clips.map((clip) => clip.id));
  const nextMedia = state.mediaSelection.filter((id) => mediaIds.has(id));
  const nextTimeline = state.timelineSelection.filter((id) => clipIds.has(id));

  let nextContext = state.activeSelectionContext;
  if (nextContext === 'media' && nextMedia.length === 0) {
    nextContext = nextTimeline.length > 0 ? 'timeline' : null;
  } else if (nextContext === 'timeline' && nextTimeline.length === 0) {
    nextContext = nextMedia.length > 0 ? 'media' : null;
  }

  const nextMediaAnchor =
    state.mediaAnchorId && mediaIds.has(state.mediaAnchorId) ? state.mediaAnchorId : null;
  const nextTimelineAnchor =
    state.timelineAnchorId && clipIds.has(state.timelineAnchorId) ? state.timelineAnchorId : null;
  // Return the same state object when nothing was removed, so memoized panels can skip
  // re-rendering. A fresh object here on every render made every panel render on every frame.
  if (
    nextMedia.length === state.mediaSelection.length &&
    nextTimeline.length === state.timelineSelection.length &&
    nextMediaAnchor === state.mediaAnchorId &&
    nextTimelineAnchor === state.timelineAnchorId &&
    nextContext === state.activeSelectionContext
  ) {
    return state;
  }
  return {
    ...state,
    mediaSelection: nextMedia,
    mediaAnchorId: nextMediaAnchor,
    timelineSelection: nextTimeline,
    timelineAnchorId: nextTimelineAnchor,
    activeSelectionContext: nextContext,
  };
}

/**
 * Computes total project timeline duration as rational time from clip end boundaries. With a group
 * open it is still the film's.
 */
export function getProjectDuration(project: WorkspaceProjectView | null): RationalTime {
  if (project?.inside) return getProjectDuration(project.inside.film);
  if (!project || project.clips.length === 0) {
    return createRationalTime('0', project?.fpsNumerator ?? 30000, project?.fpsDenominator ?? 1001);
  }
  let maxEnd = createRationalTime('0', project.fpsNumerator, project.fpsDenominator);
  for (const clip of project.clips) {
    const end = addRationalTime(clip.startTime, clip.durationTime);
    if (compareRationalTime(end, maxEnd) > 0) {
      maxEnd = end;
    }
  }
  return maxEnd;
}

/** Formats rational time into deterministic HH:MM:SS.mmm timecode using core conversion. */
export function formatTimecode(time: RationalTime): string {
  const totalSeconds = Math.max(0, rationalTimeToSeconds(time));
  const totalMs = Math.round(totalSeconds * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1000);
  const millis = totalMs % 1000;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

/** Formats rational timebase (e.g. 30000/1001 -> 29.97 fps) for timeline headers. */
export function formatTimebaseLabel(fpsNumerator: number, fpsDenominator: number): string {
  const fps = fpsNumerator / fpsDenominator;
  return Number.isInteger(fps) ? `${fps} fps` : `${fps.toFixed(2)} fps`;
}

export function serializeLayoutPrefs(state: WorkspaceUiState): string {
  const prefs: WorkspaceLayoutPrefs = {
    mediaWidth: state.mediaWidth,
    inspectorWidth: state.inspectorWidth,
    timelineHeight: state.timelineHeight,
    mediaCollapsed: state.mediaCollapsed,
    inspectorCollapsed: state.inspectorCollapsed,
    agentCollapsed: state.agentCollapsed,
    scriptTable: state.scriptTable,
    mediaViewMode: state.mediaViewMode,
    activeRightTab: state.activeRightTab,
    timelineZoom: state.timelineZoom,
  };
  return JSON.stringify(prefs);
}

/** Parses stored layout preferences safely, falling back on invalid/corrupt payloads. */
export function parseLayoutPrefs(raw: string | null | undefined): Partial<WorkspaceLayoutPrefs> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const record = parsed as Record<string, unknown>;
    const prefs: {
      mediaWidth?: number;
      inspectorWidth?: number;
      timelineHeight?: number;
      mediaCollapsed?: boolean;
      inspectorCollapsed?: boolean;
      agentCollapsed?: boolean;
      scriptTable?: boolean;
      mediaViewMode?: MediaViewMode;
      activeRightTab?: RightPanelTab;
      timelineZoom?: number;
    } = {};

    if (typeof record.mediaWidth === 'number' && Number.isFinite(record.mediaWidth)) {
      prefs.mediaWidth = clampNumber(
        record.mediaWidth,
        LAYOUT_LIMITS.mediaWidth.min,
        LAYOUT_LIMITS.mediaWidth.max,
      );
    }
    if (typeof record.inspectorWidth === 'number' && Number.isFinite(record.inspectorWidth)) {
      prefs.inspectorWidth = clampNumber(
        record.inspectorWidth,
        LAYOUT_LIMITS.inspectorWidth.min,
        LAYOUT_LIMITS.inspectorWidth.max,
      );
    }
    if (typeof record.timelineHeight === 'number' && Number.isFinite(record.timelineHeight)) {
      prefs.timelineHeight = clampNumber(
        record.timelineHeight,
        LAYOUT_LIMITS.timelineHeight.min,
        LAYOUT_LIMITS.timelineHeight.max,
      );
    }
    if (typeof record.mediaCollapsed === 'boolean') {
      prefs.mediaCollapsed = record.mediaCollapsed;
    }
    if (typeof record.inspectorCollapsed === 'boolean') {
      prefs.inspectorCollapsed = record.inspectorCollapsed;
    }
    if (typeof record.agentCollapsed === 'boolean') {
      prefs.agentCollapsed = record.agentCollapsed;
    }
    if (typeof record.scriptTable === 'boolean') prefs.scriptTable = record.scriptTable;
    if (record.mediaViewMode === 'grid' || record.mediaViewMode === 'list') {
      prefs.mediaViewMode = record.mediaViewMode;
    }
    if (
      record.activeRightTab === 'inspector' ||
      record.activeRightTab === 'captions' ||
      record.activeRightTab === 'transcript'
    ) {
      prefs.activeRightTab = record.activeRightTab;
    }
    if (typeof record.timelineZoom === 'number' && Number.isFinite(record.timelineZoom)) {
      prefs.timelineZoom = clampTimelineZoom(record.timelineZoom);
    }

    return prefs;
  } catch {
    return {};
  }
}

export type TransientUiToolCommand =
  | {
      readonly tool: 'seek';
      readonly targetClientId: string;
      readonly targetProjectId: string;
      readonly expectedRevision?: string | undefined;
      readonly time: RationalTime;
    }
  | {
      readonly tool: 'select_clip';
      readonly targetClientId: string;
      readonly targetProjectId: string;
      readonly expectedRevision?: string | undefined;
      readonly clipId: string;
    }
  | {
      readonly tool: 'select_media';
      readonly targetClientId: string;
      readonly targetProjectId: string;
      readonly expectedRevision?: string | undefined;
      readonly mediaId: string;
    }
  | {
      readonly tool: 'open_panel';
      readonly targetClientId: string;
      readonly targetProjectId: string;
      readonly expectedRevision?: string | undefined;
      readonly panel: WorkspacePanel;
    }
  | {
      readonly tool: 'set_zoom';
      readonly targetClientId: string;
      readonly targetProjectId: string;
      readonly expectedRevision?: string | undefined;
      readonly pxPerSecond: number;
    };

export type TransientUiToolErrorCode =
  | 'CLIENT_UNAVAILABLE'
  | 'PROJECT_MISMATCH'
  | 'TARGET_NOT_FOUND'
  | 'INVALID_ARGUMENT'
  | 'STALE_REVISION'
  | 'OUT_OF_RANGE';

export type TransientUiToolResult =
  | { readonly ok: true; readonly state: WorkspaceUiState }
  | {
      readonly ok: false;
      readonly code: TransientUiToolErrorCode;
      readonly reason: string;
    };

/**
 * Executes a scoped transient UI tool for a specific client and open project.
 * Validates arguments, revision freshness, and seek range; never mutates canonical project state.
 */
export function executeTransientUiTool(
  state: WorkspaceUiState,
  project: WorkspaceProjectView | null,
  command: TransientUiToolCommand,
): TransientUiToolResult {
  if (!command.targetClientId.trim() || !command.targetProjectId.trim()) {
    return {
      ok: false,
      code: 'INVALID_ARGUMENT',
      reason: 'targetClientId and targetProjectId must be non-empty strings.',
    };
  }
  if (command.targetClientId !== state.clientId) {
    return {
      ok: false,
      code: 'CLIENT_UNAVAILABLE',
      reason: `Target client "${command.targetClientId}" is unavailable or disconnected.`,
    };
  }
  if (!project || command.targetProjectId !== project.projectId) {
    return {
      ok: false,
      code: 'PROJECT_MISMATCH',
      reason: `Target project "${command.targetProjectId}" is not active in this client.`,
    };
  }
  if (command.expectedRevision !== undefined) {
    if (!command.expectedRevision.trim()) {
      return {
        ok: false,
        code: 'INVALID_ARGUMENT',
        reason: 'expectedRevision must be a non-empty revision string.',
      };
    }
    if (command.expectedRevision !== project.revision) {
      return {
        ok: false,
        code: 'STALE_REVISION',
        reason: `Expected revision ${command.expectedRevision}, but active project is ${project.revision}.`,
      };
    }
  }

  switch (command.tool) {
    case 'seek': {
      let validatedTime: RationalTime;
      try {
        validatedTime = createRationalTime(
          command.time.ticks,
          command.time.rateNumerator,
          command.time.rateDenominator,
        );
      } catch (err) {
        return {
          ok: false,
          code: 'INVALID_ARGUMENT',
          reason:
            err instanceof CoreValidationError
              ? err.message
              : 'Malformed rational time payload for seek.',
        };
      }
      const zero = createRationalTime('0', project.fpsNumerator, project.fpsDenominator);
      const duration = getProjectDuration(project);
      if (
        compareRationalTime(validatedTime, zero) < 0 ||
        compareRationalTime(validatedTime, duration) > 0
      ) {
        return {
          ok: false,
          code: 'OUT_OF_RANGE',
          reason: `Seek time ${formatTimecode(validatedTime)} is outside [0, ${formatTimecode(duration)}].`,
        };
      }
      return {
        ok: true,
        state: workspaceReducer(state, { type: 'set_playhead', time: validatedTime }),
      };
    }
    case 'select_clip': {
      if (!command.clipId.trim()) {
        return {
          ok: false,
          code: 'INVALID_ARGUMENT',
          reason: 'clipId must be a non-empty string.',
        };
      }
      const orderedClipIds = project.clips.map((clip) => clip.id);
      if (!orderedClipIds.includes(command.clipId)) {
        return {
          ok: false,
          code: 'TARGET_NOT_FOUND',
          reason: `Clip "${command.clipId}" was not found in the active project.`,
        };
      }
      return {
        ok: true,
        state: workspaceReducer(state, {
          type: 'select_timeline',
          id: command.clipId,
          mode: 'replace',
          orderedIds: orderedClipIds,
        }),
      };
    }
    case 'select_media': {
      if (!command.mediaId.trim()) {
        return {
          ok: false,
          code: 'INVALID_ARGUMENT',
          reason: 'mediaId must be a non-empty string.',
        };
      }
      const orderedMediaIds = project.media.map((item) => item.id);
      if (!orderedMediaIds.includes(command.mediaId)) {
        return {
          ok: false,
          code: 'TARGET_NOT_FOUND',
          reason: `Media item "${command.mediaId}" was not found in the active project.`,
        };
      }
      return {
        ok: true,
        state: workspaceReducer(state, {
          type: 'select_media',
          id: command.mediaId,
          mode: 'replace',
          orderedIds: orderedMediaIds,
        }),
      };
    }
    case 'open_panel':
      return {
        ok: true,
        state: workspaceReducer(
          state,
          command.panel === 'agent'
            ? { type: 'toggle_agent_collapsed', collapsed: false }
            : { type: 'set_right_tab', tab: command.panel },
        ),
      };
    case 'set_zoom':
      if (!Number.isFinite(command.pxPerSecond) || command.pxPerSecond <= 0) {
        return {
          ok: false,
          code: 'INVALID_ARGUMENT',
          reason: 'pxPerSecond must be a positive finite number.',
        };
      }
      return {
        ok: true,
        state: workspaceReducer(state, {
          type: 'set_timeline_zoom',
          pxPerSecond: command.pxPerSecond,
        }),
      };
  }
}

/**
 * True when the playhead is inside the clip: start <= playhead < end. Compared as exact rational
 * times, because summing floating-point seconds for adjacent clips (for example the pieces a
 * split leaves) can put a boundary on the wrong side and leave playback stuck between clips.
 */
export function clipCoversTime(clip: TimelineClipView, time: RationalTime): boolean {
  return (
    compareRationalTime(time, clip.startTime) >= 0 &&
    compareRationalTime(time, addRationalTime(clip.startTime, clip.durationTime)) < 0
  );
}
