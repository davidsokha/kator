import { useEffect, useMemo, useRef, useState } from 'react';
import type { RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds, subtractRationalTime, templateOpacity } from '@kator/core';
import { AlertTriangleIcon } from '../ui/icons.js';
import { StatusBadge } from '../ui/primitives.js';
import {
  clipCoversTime,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';

/**
 * Fetches a template's PNG for one revision. The server draws it with the same renderer and
 * cache as export; a refusal carries the server's error code.
 */
export type TemplateImageLoader = (
  clipId: string,
  revision: string,
  signal: AbortSignal,
) => Promise<Blob>;

/** At most this many template PNGs are fetched and held per revision, nearest first. */
export const MAX_LOADED_TEMPLATES = 12;

export interface VisibleTemplate {
  readonly clip: TimelineClipView;
  readonly opacity: number;
}

/**
 * Templates drawn at `playhead`, bottom to top, with their opacity. Same rules as export:
 * the half-open clip interval, the core fade on the template's own time, hidden tracks left
 * out, and composition order (track, then clip) for stacking. A template below the clip the
 * monitor is showing is covered by it, as in export, and is left out.
 */
export function visibleTemplates(
  project: WorkspaceProjectView,
  playhead: RationalTime,
  coveringClipId: string | null,
): VisibleTemplate[] {
  const hiddenTracks = new Set(project.tracks.filter((t) => t.hidden).map((t) => t.id));
  const coverIndex = coveringClipId
    ? project.clips.findIndex((clip) => clip.id === coveringClipId)
    : -1;
  const out: VisibleTemplate[] = [];
  project.clips.forEach((clip, index) => {
    if (!clip.template || index < coverIndex || hiddenTracks.has(clip.trackId)) return;
    if (!clipCoversTime(clip, playhead)) return;
    const sourceIn = clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0;
    const local = sourceIn + rationalTimeToSeconds(subtractRationalTime(playhead, clip.startTime));
    const opacity = templateOpacity(local, clip.template.durationSeconds);
    out.push({ clip, opacity });
  });
  return out;
}

type ImageEntry =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly url: string }
  | { readonly status: 'error'; readonly message: string };

function errorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return 'TEMPLATE_RENDER_FAILED';
}

/**
 * Template layer of the preview monitor: one `<img>` per visible template over the stage, its
 * opacity derived from the playhead on every render (never a CSS transition or timer), so
 * scrubbing backwards and forwards shows the same frame as export. Images are keyed by clip
 * and revision; an image from another revision is never shown.
 */
export function TemplateOverlays({
  project,
  playhead,
  coveringClipId,
  loadImage,
}: {
  readonly project: WorkspaceProjectView;
  readonly playhead: RationalTime;
  readonly coveringClipId: string | null;
  readonly loadImage?: TemplateImageLoader | undefined;
}) {
  const [images, setImages] = useState<ReadonlyMap<string, ImageEntry>>(() => new Map());
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const revision = project.revision;
  const playheadSeconds = rationalTimeToSeconds(playhead);
  // Coarse playhead buckets keep the nearest set current without refetching every frame.
  const playheadBucket = Math.floor(playheadSeconds / 5);

  // Which templates to hold: the nearest to the playhead, as a stable string so the effect
  // below only reruns when that set or the revision changes, not on every frame.
  const wanted = useMemo(() => {
    const ids = project.clips
      .filter((clip) => clip.template)
      .map((clip) => {
        const start = rationalTimeToSeconds(clip.startTime);
        const end = start + rationalTimeToSeconds(clip.durationTime);
        const distance =
          playheadSeconds < start ? start - playheadSeconds : Math.max(0, playheadSeconds - end);
        return { id: clip.id, distance };
      })
      .sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id))
      .slice(0, MAX_LOADED_TEMPLATES)
      .map((entry) => entry.id)
      .sort();
    return ids.join('\n');
    // The bucket, not the exact playhead, is the intended dependency.
  }, [project.clips, playheadBucket]);

  useEffect(() => {
    if (!loadImage) return;
    const ids = wanted ? wanted.split('\n') : [];
    const controller = new AbortController();
    const keep = new Set(ids.map((id) => `${id}@${revision}`));
    setImages((prev) => {
      const next = new Map<string, ImageEntry>();
      for (const [key, entry] of prev) {
        if (keep.has(key)) next.set(key, entry);
        else if (entry.status === 'ready') URL.revokeObjectURL(entry.url);
      }
      for (const key of keep) if (!next.has(key)) next.set(key, { status: 'loading' });
      return next;
    });
    for (const id of ids) {
      const key = `${id}@${revision}`;
      loadImage(id, revision, controller.signal).then(
        (blob) => {
          if (controller.signal.aborted) return;
          const url = URL.createObjectURL(blob);
          setImages((prev) => {
            if (!prev.has(key)) {
              URL.revokeObjectURL(url);
              return prev;
            }
            const current = prev.get(key);
            if (current?.status === 'ready') {
              URL.revokeObjectURL(url);
              return prev;
            }
            return new Map(prev).set(key, { status: 'ready', url });
          });
        },
        (err: unknown) => {
          if (controller.signal.aborted) return;
          const code = errorCode(err);
          // The editor is about to receive the newer revision; it will ask again then.
          if (code === 'STALE_REVISION') return;
          const message =
            err instanceof Error && err.message ? err.message : 'The template could not be drawn.';
          setImages((prev) =>
            prev.has(key) ? new Map(prev).set(key, { status: 'error', message }) : prev,
          );
        },
      );
    }
    return () => controller.abort();
  }, [loadImage, revision, wanted]);

  // Release every object URL when the monitor goes away.
  useEffect(
    () => () => {
      for (const entry of imagesRef.current.values()) {
        if (entry.status === 'ready') URL.revokeObjectURL(entry.url);
      }
    },
    [],
  );

  const visible = visibleTemplates(project, playhead, coveringClipId);
  if (visible.length === 0) return null;
  let pending = false;
  let failure: { label: string; message: string } | null = null;
  const layers = visible.map(({ clip, opacity }) => {
    const entry = images.get(`${clip.id}@${revision}`);
    if (!entry || entry.status === 'loading') {
      pending = true;
      return null;
    }
    if (entry.status === 'error') {
      failure ??= { label: clip.label, message: entry.message };
      return null;
    }
    return (
      <img
        key={clip.id}
        src={entry.url}
        alt=""
        aria-hidden="true"
        className="kator-preview-template"
        data-template-clip={clip.id}
        style={{ opacity }}
      />
    );
  });
  const status = failure as { label: string; message: string } | null;
  return (
    <>
      {layers}
      {status ? (
        <div className="kator-preview-template-status" role="status" title={status.message}>
          <StatusBadge
            tone="danger"
            icon={<AlertTriangleIcon size={12} />}
            label={`Template unavailable: ${status.label}`}
          />
        </div>
      ) : pending ? (
        <div className="kator-preview-template-status" role="status">
          <StatusBadge tone="neutral" label="Preparing template" />
        </div>
      ) : null}
    </>
  );
}
