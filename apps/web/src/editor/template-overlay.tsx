import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { RationalTime } from '@kator/contracts';
import {
  rationalTimeToSeconds,
  shapeEntrance,
  subtractRationalTime,
  templateOffset,
  templateOpacity,
  templateSlide,
  type TemplateMotion,
  type TitleEntranceSheet,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { AlertTriangleIcon } from '../ui/icons.js';
import { StatusBadge } from '../ui/primitives.js';
import { DrawnShape } from './DrawnShape.js';
import { isDrawnShape, shapeDesign } from './drawn-shape-planning.js';
import { clipAtSource } from './keyframe-view.js';
import {
  isPlaced,
  isPlacedTitle,
  isSheet,
  placedTitleStyle,
  titleLayout,
} from './picture-layout.js';
import {
  clipCoversTime,
  stageOf,
  type StageSize,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';

/** A template PNG with the template's own duration and motion, all as the server uses them for export. */
export interface TemplateImage {
  readonly image: Blob;
  readonly durationSeconds: number;
  readonly motion?: TemplateMotion;
  /** Titles that come in piece by piece: the frames export plays before the finished title. */
  readonly entrance?: { readonly image: Blob; readonly sheet: TitleEntranceSheet };
}

/**
 * Fetches a template's PNG for one revision. The server draws it with the same renderer and
 * cache as export; a refusal carries the server's error code.
 */
export type TemplateImageLoader = (
  clipId: string,
  revision: string,
  signal: AbortSignal,
) => Promise<TemplateImage>;

/** At most this many template PNGs are held per revision: those on screen first, then nearest. */
export const MAX_LOADED_TEMPLATES = 12;
/** Requests in flight at once, so a burst of templates cannot fill the server's job queue. */
export const MAX_CONCURRENT_TEMPLATE_LOADS = 2;
/** Back-off before retrying when the server's media queue is full or the request failed. */
export const TEMPLATE_RETRY_DELAYS_MS: readonly number[] = [250, 500, 1000, 2000, 4000];
/** After those, the busy state is shown and the load is retried at this slower interval. */
export const TEMPLATE_BUSY_RETRY_MS = 10_000;

export interface ActiveTemplate {
  /** As it is at the playhead. */
  readonly clip: TimelineClipView;
  /** Seconds into the template's own time. */
  readonly localSeconds: number;
}

function visualClipsInOrder(
  project: WorkspaceProjectView,
  playhead: RationalTime,
): TimelineClipView[] {
  const trackOrder = new Map<string, number>();
  const tracks = new Map(project.tracks.map((track) => [track.id, track]));
  project.tracks.forEach((track, index) => {
    if (track.kind !== 'audio' && !track.hidden) {
      trackOrder.set(track.id, index);
    }
  });
  return project.clips
    .map((clip, clipIndex) => ({ clip, clipIndex, trackIdx: trackOrder.get(clip.trackId) }))
    .filter(
      (entry): entry is { clip: TimelineClipView; clipIndex: number; trackIdx: number } =>
        entry.trackIdx !== undefined &&
        Boolean(tracks.get(entry.clip.trackId)) &&
        clipCoversTime(entry.clip, playhead),
    )
    .sort((a, b) => a.trackIdx - b.trackIdx || a.clipIndex - b.clipIndex)
    .map((entry) => entry.clip);
}

/**
 * Unified composition-order z-index (0, 1, 2, ...) across all active non-hidden visual clips
 * (videos, transparent images, and templates) so stacking matches export.
 */
export function compositionZOrder(
  project: WorkspaceProjectView,
  playhead: RationalTime,
): ReadonlyMap<string, number> {
  const order = new Map<string, number>();
  visualClipsInOrder(project, playhead).forEach((clip, index) => {
    order.set(clip.id, index);
  });
  return order;
}

/**
 * Templates drawn at `playhead`, bottom to top, by the export's rules: the half-open clip
 * interval, hidden tracks left out, and composition order (track, then clip) for stacking. An
 * opaque video clip covers the whole stage in export, so templates below the topmost active
 * video are covered; transparent images do not hide templates beneath them.
 */
export function activeTemplates(
  project: WorkspaceProjectView,
  playhead: RationalTime,
  /** The moment keyframed settings are drawn at, which may lie between two frames. */
  drawn = playhead,
): ActiveTemplate[] {
  const mediaById = new Map(project.media.map((item) => [item.id, item]));
  const ordered = visualClipsInOrder(project, playhead);
  let topOpaqueVideo = -1;
  ordered.forEach((clip, index) => {
    // A placed or see-through video may leave part of the stage open, so it hides nothing by rule.
    if (!isSheet(clip) && !isPlaced(clip) && mediaById.get(clip.mediaId)?.kind === 'video') {
      topOpaqueVideo = index;
    }
  });
  const out: ActiveTemplate[] = [];
  ordered.forEach((clip, index) => {
    if (!clip.template || index < topOpaqueVideo) return;
    const sourceIn = clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0;
    const localSeconds =
      sourceIn + rationalTimeToSeconds(subtractRationalTime(playhead, clip.startTime));
    const drawnSeconds =
      sourceIn + Math.max(0, rationalTimeToSeconds(drawn) - rationalTimeToSeconds(clip.startTime));
    out.push({ clip: clipAtSource(clip, drawnSeconds * 1000), localSeconds });
  });
  return out;
}

interface ReadyImage {
  readonly status: 'ready';
  readonly url: string;
  readonly durationSeconds: number;
  readonly motion?: TemplateMotion | undefined;
  readonly entrance?: { readonly url: string; readonly sheet: TitleEntranceSheet } | undefined;
  /** What was drawn, when that is known. */
  readonly design: string | null;
  /** Holds the pictures in memory, so that an element that gets one of them shows it at once. */
  readonly held: readonly HTMLImageElement[];
}

type ImageEntry =
  /** `earlier` is the picture of the revision before, for a title that looks the same. */
  | { readonly status: 'loading'; readonly earlier?: ReadyImage | undefined }
  | ReadyImage
  | { readonly status: 'error'; readonly message: string };

/** Loads a picture ahead: an element that is the first to ask for it is empty for a frame or two. */
function loadAhead(url: string): HTMLImageElement {
  const image = new Image();
  image.decoding = 'sync';
  image.src = url;
  return image;
}

function releaseImages(entry: ImageEntry | undefined): void {
  if (entry?.status === 'loading') releaseImages(entry.earlier);
  if (entry?.status !== 'ready') return;
  URL.revokeObjectURL(entry.url);
  if (entry.entrance) URL.revokeObjectURL(entry.entrance.url);
}

/** All that decides how a title is drawn, before its own settings place it. */
function designOf(clip: TimelineClipView | undefined, stage: StageSize): string | null {
  const { templateId, props } = clip?.template ?? {};
  return props ? JSON.stringify([templateId, props, stage.width, stage.height]) : null;
}

/** Frame of the entrance on screen, or null once the finished title or shape is. */
export function entranceFrame(
  sheet: Pick<TitleEntranceSheet, 'frames' | 'fps'> | null | undefined,
  localSeconds: number,
): number | null {
  if (!sheet) return null;
  const frame = Math.max(0, Math.floor(localSeconds * sheet.fps + 1e-6));
  return frame < sheet.frames ? frame : null;
}

/** Shows one frame of the sheet over the part of the stage it was cut from. */
function entranceStyle(sheet: TitleEntranceSheet, frame: number, stage: StageSize) {
  const { box, columns, rows } = sheet;
  const percent = (part: number, whole: number) => `${String((part / whole) * 100)}%`;
  const along = (index: number, count: number) => (count > 1 ? percent(index, count - 1) : '0%');
  return {
    left: percent(box.x, stage.width),
    top: percent(box.y, stage.height),
    width: percent(box.w, stage.width),
    height: percent(box.h, stage.height),
    backgroundSize: `${String(columns * 100)}% ${String(rows * 100)}%`,
    backgroundPosition: `${along(frame % columns, columns)} ${along(Math.floor(frame / columns), rows)}`,
  };
}

/** How a title or shape is shown at a moment of its own time, by the rules the export uses. */
function settingsAt(
  clip: TimelineClipView,
  stage: StageSize,
  design: { readonly durationSeconds: number; readonly motion?: TemplateMotion | undefined },
  localSeconds: number,
) {
  const { durationSeconds, motion } = design;
  const offset = templateOffset(templateSlide(motion, durationSeconds, stage), localSeconds);
  // Keyframes of the opacity say all of it, so they replace the title's own fades.
  const opacity =
    (clip.keyframes?.some((keyframe) => keyframe.opacity !== undefined)
      ? 1
      : templateOpacity(localSeconds, durationSeconds, motion)) *
    ((clip.look?.opacity ?? 100) / 100);
  const placed = isPlacedTitle(clip) ? placedTitleStyle(clip, stage, offset) : null;
  return { opacity, offset, placed };
}

/** The element covers the stage, so its own size turns stage pixels into percent. */
function movedStyle(offset: { readonly x: number; readonly y: number }, stage: StageSize) {
  if (!offset.x && !offset.y) return {};
  return {
    transform: `translate(${String((offset.x / stage.width) * 100)}%, ${String((offset.y / stage.height) * 100)}%)`,
  };
}

function errorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  // fetch rejects with a TypeError when the request itself failed.
  return err instanceof TypeError ? 'NETWORK_ERROR' : 'TEMPLATE_RENDER_FAILED';
}

const TRANSIENT_CODES = new Set(['MEDIA_JOB_QUEUE_FULL', 'NETWORK_ERROR']);

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** A group with settings of its own: what is in it is drawn first and then placed as one picture. */
export interface GroupLayer {
  readonly id: string;
  readonly style: CSSProperties;
  /** Its pictures and videos. */
  readonly pictures: ReactNode;
}

/**
 * Template layer of the preview monitor: one `<img>` per template on screen, its opacity
 * and offset computed from the playhead on every render (never a CSS transition or timer), so scrubbing
 * either way shows what export draws. Images are keyed by clip and revision; an image from
 * another revision is shown only until the new one is there, and only for a title whose design is
 * the same, so that it does not blink when it is moved. Loads are prioritized, bounded and retried while the
 * server is busy; nothing waits without a visible state.
 */
export function TemplateOverlays({
  project,
  playhead,
  drawnTime = playhead,
  loadImage,
  zIndexByClipId,
  groups = [],
}: {
  readonly project: WorkspaceProjectView;
  readonly playhead: RationalTime;
  /** The moment keyframed settings are drawn at, which may lie between two frames. */
  readonly drawnTime?: RationalTime | undefined;
  readonly loadImage?: TemplateImageLoader | undefined;
  readonly zIndexByClipId?: ReadonlyMap<string, number> | undefined;
  /** Groups that are drawn as one picture; their titles are drawn into it. */
  readonly groups?: readonly GroupLayer[] | undefined;
}) {
  const { t } = useI18n();
  const [images, setImages] = useState<ReadonlyMap<string, ImageEntry>>(() => new Map());
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const projectRef = useRef(project);
  projectRef.current = project;
  const revision = project.revision;
  const active = activeTemplates(project, playhead, drawnTime);
  // Shapes are drawn here, so only the others need a picture. The topmost are drawn when more
  // overlap than can be held.
  const loaded = active.filter(({ clip }) => !isDrawnShape(clip));
  const omitted = Math.max(0, loaded.length - MAX_LOADED_TEMPLATES);
  const left = new Set(loaded.slice(0, omitted));
  const drawn = active.filter((entry) => !left.has(entry));
  const activeKey = loaded
    .slice(omitted)
    .map((entry) => entry.clip.id)
    .join('\n');
  const playheadSeconds = rationalTimeToSeconds(playhead);
  // Coarse playhead buckets keep the nearest set current without refetching every frame.
  const playheadBucket = Math.floor(playheadSeconds / 5);

  // Load order: templates on screen, then the nearest others, up to the limit.
  const wanted = useMemo(() => {
    const onScreen = activeKey ? activeKey.split('\n') : [];
    const taken = new Set(onScreen);
    const bucketStart = playheadBucket * 5;
    const others = project.clips
      .filter((clip) => clip.template && !isDrawnShape(clip) && !taken.has(clip.id))
      .map((clip) => {
        const start = rationalTimeToSeconds(clip.startTime);
        const end = start + rationalTimeToSeconds(clip.durationTime);
        const distance = bucketStart < start ? start - bucketStart : Math.max(0, bucketStart - end);
        return { id: clip.id, distance };
      })
      .sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id))
      .map((entry) => entry.id);
    return [...onScreen, ...others].slice(0, MAX_LOADED_TEMPLATES).join('\n');
  }, [project.clips, activeKey, playheadBucket]);

  useEffect(() => {
    if (!loadImage) return;
    const ids = wanted ? wanted.split('\n') : [];
    const controller = new AbortController();
    const { signal } = controller;
    const keyOf = (id: string) => `${id}@${revision}`;
    const keep = new Set(ids.map(keyOf));
    const designs = new Map(
      ids.map((id) => [
        id,
        designOf(
          projectRef.current.clips.find((clip) => clip.id === id),
          stageOf(projectRef.current),
        ),
      ]),
    );
    setImages((prev) => {
      const next = new Map<string, ImageEntry>();
      const earlier = new Map<string, ReadyImage>();
      for (const [key, entry] of prev) {
        if (keep.has(key)) {
          next.set(key, entry);
          continue;
        }
        const id = key.slice(0, key.lastIndexOf('@'));
        const image = entry.status === 'loading' ? entry.earlier : entry;
        const usable =
          image?.status === 'ready' && image.design !== null && image.design === designs.get(id);
        if (usable && !prev.has(keyOf(id))) earlier.set(id, image);
        else releaseImages(entry);
      }
      for (const id of ids) {
        if (!next.has(keyOf(id))) {
          next.set(keyOf(id), { status: 'loading', earlier: earlier.get(id) });
        }
      }
      return next;
    });
    const set = (key: string, entry: ImageEntry) =>
      setImages((prev) => {
        if (!prev.has(key) || prev.get(key)?.status === 'ready') {
          releaseImages(entry);
          return prev;
        }
        releaseImages(prev.get(key));
        return new Map(prev).set(key, entry);
      });

    // Already loaded or failed for this revision: not fetched again by this pass.
    const queue = ids.filter((id) => imagesRef.current.get(keyOf(id))?.status !== 'ready');
    const load = async (id: string) => {
      const key = keyOf(id);
      for (let attempt = 0; ; attempt += 1) {
        try {
          const result = await loadImage(id, revision, signal);
          if (signal.aborted) return;
          const url = URL.createObjectURL(result.image);
          const entranceUrl = result.entrance && URL.createObjectURL(result.entrance.image);
          set(key, {
            status: 'ready',
            url,
            held: [url, ...(entranceUrl ? [entranceUrl] : [])].map(loadAhead),
            durationSeconds: result.durationSeconds,
            design: designs.get(id) ?? null,
            motion: result.motion,
            entrance:
              result.entrance && entranceUrl
                ? { url: entranceUrl, sheet: result.entrance.sheet }
                : undefined,
          });
          return;
        } catch (err) {
          if (signal.aborted) return;
          const code = errorCode(err);
          // The editor is about to receive the newer revision; it will ask again then.
          if (code === 'STALE_REVISION') return;
          if (TRANSIENT_CODES.has(code)) {
            const delay = TEMPLATE_RETRY_DELAYS_MS[attempt];
            if (delay === undefined) {
              // Shown, not silent: the badge stays until the server has room.
              set(key, {
                status: 'error',
                message: 'Kator is busy preparing other media; the preview keeps trying.',
              });
            }
            await wait(delay ?? TEMPLATE_BUSY_RETRY_MS, signal);
            if (signal.aborted) return;
            continue;
          }
          set(key, {
            status: 'error',
            message:
              err instanceof Error && err.message
                ? err.message
                : 'The template could not be drawn.',
          });
          return;
        }
      }
    };
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined && !signal.aborted; id = queue.shift()) {
        await load(id);
      }
    };
    for (let i = 0; i < MAX_CONCURRENT_TEMPLATE_LOADS; i += 1) void worker();
    return () => controller.abort();
  }, [loadImage, revision, wanted]);

  // Release every object URL when the monitor goes away.
  useEffect(
    () => () => {
      for (const entry of imagesRef.current.values()) releaseImages(entry);
    },
    [],
  );

  if (active.length === 0 && groups.length === 0) return null;
  let pending = false;
  let failure: { label: string; message: string } | null = null;
  const drawLayer = ({ clip, localSeconds }: ActiveTemplate) => {
    const stage = stageOf(project);
    const layer = {
      zIndex: zIndexByClipId?.get(clip.id),
      mixBlendMode: clip.blend ?? undefined,
    };
    if (isDrawnShape(clip)) {
      const { durationSeconds = rationalTimeToSeconds(clip.durationTime) } = clip.template!;
      const design = shapeDesign(clip);
      const motion = design?.motion;
      const fps = project.fpsNumerator / project.fpsDenominator;
      const finished = titleLayout(clip, stage)?.shape;
      const entrance =
        finished && design ? shapeEntrance(design, motion, stage, { durationSeconds, fps }) : null;
      const entering = entrance && entranceFrame({ frames: entrance.frames, fps }, localSeconds);
      const layout = entrance && entering !== null ? entrance.at(entering) : finished;
      const { opacity, offset, placed } = settingsAt(
        clip,
        stage,
        { durationSeconds, motion },
        localSeconds,
      );
      return layout ? (
        <DrawnShape
          key={clip.id}
          clipId={clip.id}
          layout={layout}
          stage={stage}
          style={{ opacity, ...layer, ...(placed ?? movedStyle(offset, stage)) }}
        />
      ) : null;
    }
    const current = images.get(`${clip.id}@${revision}`);
    // Until the new revision is asked for, the entry of the one before is still there.
    const known = current ?? [...images].find(([key]) => key.startsWith(`${clip.id}@`))?.[1];
    const earlier = known?.status === 'loading' ? known.earlier : known;
    const entry =
      current && current.status !== 'loading'
        ? current
        : earlier?.status === 'ready' &&
            earlier.design !== null &&
            earlier.design === designOf(clip, stage)
          ? earlier
          : null;
    if (!entry) {
      pending = true;
      return null;
    }
    if (entry.status === 'error') {
      failure ??= { label: clip.label, message: entry.message };
      return null;
    }
    const { opacity, offset, placed } = settingsAt(clip, stage, entry, localSeconds);
    const entering = entranceFrame(entry.entrance?.sheet, localSeconds);
    if (entry.entrance && entering !== null) {
      const frame = (
        <div
          key={`${clip.id}:entrance`}
          aria-hidden="true"
          className="kator-preview-title-entrance"
          data-title-entrance={clip.id}
          data-frame={entering}
          style={{
            ...entranceStyle(entry.entrance.sheet, entering, stage),
            backgroundImage: `url("${entry.entrance.url}")`,
            ...(placed ? {} : { opacity, ...layer }),
          }}
        />
      );
      // The frames are a part of the stage; the settings are for all of it.
      return placed ? (
        <div
          key={`${clip.id}:entrance`}
          className="kator-preview-template"
          style={{ ...placed, opacity, ...layer }}
        >
          {frame}
        </div>
      ) : (
        frame
      );
    }
    return (
      <img
        key={clip.id}
        // Otherwise the browser may draw the stage before the picture is decoded.
        decoding="sync"
        src={entry.url}
        alt=""
        aria-hidden="true"
        className="kator-preview-template"
        data-template-clip={clip.id}
        style={{
          opacity,
          ...layer,
          ...(placed ?? movedStyle(offset, stage)),
        }}
      />
    );
  };
  const boxOf = ({ clip }: ActiveTemplate) => (clip.piece?.boxed ? clip.piece.groupId : null);
  const layers = [
    ...drawn.filter((entry) => boxOf(entry) === null).map(drawLayer),
    ...groups.map(({ id, style, pictures }) => (
      <div
        key={id}
        className="kator-preview-group kator-preview-group--boxed"
        data-group={id}
        style={style}
      >
        {pictures}
        {drawn.filter((entry) => boxOf(entry) === id).map(drawLayer)}
      </div>
    )),
  ];
  const status = failure as { label: string; message: string } | null;
  return (
    <>
      {layers}
      {status ? (
        <div className="kator-preview-template-status" role="status" title={status.message}>
          <StatusBadge
            tone="danger"
            icon={<AlertTriangleIcon size={12} />}
            label={t('overlay.templateUnavailable', { label: status.label })}
          />
        </div>
      ) : omitted > 0 ? (
        <div className="kator-preview-template-status" role="status">
          <StatusBadge
            tone="warning"
            label={t('overlay.templatesCapped', {
              limit: MAX_LOADED_TEMPLATES,
              total: loaded.length,
            })}
          />
        </div>
      ) : pending ? (
        <div className="kator-preview-template-status" role="status">
          <StatusBadge tone="neutral" label={t('overlay.preparingTemplate')} />
        </div>
      ) : null}
    </>
  );
}
