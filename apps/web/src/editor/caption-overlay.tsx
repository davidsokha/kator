import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { CaptionStyle, RationalTime } from '@kator/contracts';
import { DEFAULT_CAPTION_STYLE, rationalTimeToSeconds } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { AlertTriangleIcon } from '../ui/icons.js';
import { StatusBadge } from '../ui/primitives.js';
import { clipCoversTime, stageOf, type WorkspaceProjectView } from './workspace-store.js';

export interface CaptionImageInput {
  readonly text: string;
  readonly style: CaptionStyle;
  readonly width: number;
  readonly height: number;
  readonly speaker?: string | undefined;
}

/** Draws one subtitle with the export's renderer, as a transparent picture of the whole stage. */
export type CaptionImageLoader = (input: CaptionImageInput, signal: AbortSignal) => Promise<Blob>;

const MAX_CACHED = 48;
/** Subtitles fetched ahead of the playhead, so they are ready when playback reaches them. */
const PREFETCH = 4;

type Entry =
  | { readonly status: 'ready'; readonly url: string }
  | { readonly status: 'error'; readonly message: string };

/**
 * The subtitle layer of the preview. Pictures are kept by what they show (text, style and stage
 * size), so moving or retiming a subtitle never draws it again.
 */
export function CaptionOverlay({
  project,
  playhead,
  loadImage,
  isDraftingStyle = false,
  isScrubbing = false,
}: {
  readonly project: WorkspaceProjectView;
  readonly playhead: RationalTime;
  readonly loadImage?: CaptionImageLoader | undefined;
  readonly isDraftingStyle?: boolean | undefined;
  readonly isScrubbing?: boolean | undefined;
}) {
  const { t } = useI18n();
  const track = project.tracks.find((item) => item.kind === 'captions');
  const { width, height } = stageOf(project);
  const style = track?.captionStyle ?? DEFAULT_CAPTION_STYLE;
  const styleKey = JSON.stringify([style, width, height]);
  const cues = useMemo(
    () =>
      project.clips
        .filter((clip) => clip.caption)
        .sort((a, b) => a.caption!.startMs - b.caption!.startMs),
    [project.clips],
  );
  const active = track?.hidden ? [] : cues.filter((clip) => clipCoversTime(clip, playhead));
  const nowMs = rationalTimeToSeconds(playhead) * 1000;
  const firstAhead = cues.findIndex((clip) => clip.caption!.endMs > nowMs);
  const wanted = JSON.stringify(
    track?.hidden || firstAhead < 0
      ? []
      : [
          ...new Map(
            [...active, ...cues.slice(firstAhead, firstAhead + PREFETCH)].map((clip) => {
              const speaker = clip.caption!.speaker;
              const entry = speaker
                ? { text: clip.caption!.text, speaker }
                : { text: clip.caption!.text };
              return [JSON.stringify(entry), entry] as const;
            }),
          ).values(),
        ],
  );

  const cacheRef = useRef(new Map<string, Entry>());
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!loadImage || isDraftingStyle || isScrubbing) return undefined;
    const controller = new AbortController();
    const cache = cacheRef.current;
    const items = JSON.parse(wanted) as { text: string; speaker?: string }[];
    const wantedKeys = new Set(items.map((item) => `${styleKey}\n${JSON.stringify(item)}`));
    void (async () => {
      for (const item of items) {
        const key = `${styleKey}\n${JSON.stringify(item)}`;
        if (cache.get(key)?.status === 'ready') continue;
        try {
          const blob = await loadImage({ ...item, style, width, height }, controller.signal);
          if (controller.signal.aborted) return;
          cache.set(key, { status: 'ready', url: URL.createObjectURL(blob) });
        } catch (err) {
          if (controller.signal.aborted) return;
          cache.set(key, {
            status: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        }
        for (const [old, entry] of cache) {
          if (cache.size <= MAX_CACHED) break;
          if (wantedKeys.has(old)) continue;
          if (entry.status === 'ready') URL.revokeObjectURL(entry.url);
          cache.delete(old);
        }
        redraw((n) => n + 1);
      }
    })();
    return () => controller.abort();
  }, [loadImage, isDraftingStyle, isScrubbing, styleKey, wanted]);

  useEffect(
    () => () => {
      for (const entry of cacheRef.current.values()) {
        if (entry.status === 'ready') URL.revokeObjectURL(entry.url);
      }
      cacheRef.current.clear();
    },
    [],
  );

  if (active.length === 0) return null;
  let problem: string | null = null;
  const draftStyleVars = {
    '--kator-caption-size': String(style.size),
    '--kator-caption-bottom': `${String(style.bottom)}%`,
    '--kator-caption-color': `#${style.color}`,
  } as CSSProperties;
  const layers = active.map((clip) => {
    const item = clip.caption!.speaker
      ? { text: clip.caption!.text, speaker: clip.caption!.speaker }
      : { text: clip.caption!.text };
    const entry = isDraftingStyle
      ? undefined
      : cacheRef.current.get(`${styleKey}\n${JSON.stringify(item)}`);
    if (entry?.status === 'error') problem = entry.message;
    if (entry?.status === 'ready') {
      return (
        <img
          key={clip.id}
          decoding="sync"
          src={entry.url}
          alt={clip.caption!.text}
          className="kator-preview-caption"
          data-caption-clip={clip.id}
          data-caption-current="true"
        />
      );
    }
    if (!loadImage) return null;
    // Show an instant CSS approximation while the server renders the exact export PNG.
    return (
      <div
        key={clip.id}
        className="kator-preview-caption-draft"
        data-caption-clip={clip.id}
        data-preset={style.preset}
        style={draftStyleVars}
      >
        <span className="kator-preview-caption-draft__text">{clip.caption!.text}</span>
      </div>
    );
  });
  return (
    <>
      {layers}
      {problem ? (
        <div className="kator-preview-template-status" role="status" title={problem}>
          <StatusBadge
            tone="danger"
            icon={<AlertTriangleIcon size={12} />}
            label={t('overlay.exactSubtitleUnavailable')}
          />
        </div>
      ) : null}
    </>
  );
}
