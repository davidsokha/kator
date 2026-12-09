import { memo, useEffect, useState, type CSSProperties } from 'react';

/** Most tiles drawn for one clip; past this, tiles widen instead of multiplying. */
const MAX_TILES = 200;
/** Sprite frames per second of source, bounded so long files stay one small image. */
const FRAMES_PER_SECOND = 2;
const MAX_FRAMES = 60;

/** How many frames to request in a clip's filmstrip sprite for a source of this length. */
export function filmstripFrameCount(sourceSeconds: number): number {
  if (!Number.isFinite(sourceSeconds) || sourceSeconds <= 0) return 1;
  return Math.max(1, Math.min(MAX_FRAMES, Math.round(sourceSeconds * FRAMES_PER_SECOND)));
}

/** The sprite URL for `frames` frames; server URLs already carry a grant query. */
export function filmstripSpriteUrl(filmstripUrl: string, frames: number): string {
  return `${filmstripUrl}${filmstripUrl.includes('?') ? '&' : '?'}frames=${String(frames)}`;
}

export interface FilmstripTile {
  readonly width: number;
  readonly frame: number;
}

/**
 * Lays out tiles across a clip and picks, for each, the sprite frame nearest the source time at
 * the tile's centre, so the strip shows the clip's own trimmed range rather than one repeated frame.
 */
export function planFilmstripTiles(input: {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly frameAspect: number;
  readonly frames: number;
  readonly startRatio: number;
  readonly endRatio: number;
}): FilmstripTile[] {
  const { widthPx, heightPx, frameAspect, frames, startRatio, endRatio } = input;
  if (widthPx <= 0 || heightPx <= 0 || frameAspect <= 0 || frames < 1) return [];
  const naturalWidth = heightPx * frameAspect;
  const count = Math.max(1, Math.min(MAX_TILES, Math.ceil(widthPx / naturalWidth)));
  const width = Math.max(naturalWidth, widthPx / count);
  const tiles: FilmstripTile[] = [];
  for (let i = 0; i < count; i += 1) {
    const centre = Math.min(1, ((i + 0.5) * width) / widthPx);
    const ratio = startRatio + centre * (endRatio - startRatio);
    const frame = Math.max(0, Math.min(frames - 1, Math.floor(ratio * frames)));
    tiles.push({ width, frame });
  }
  return tiles;
}

// Sprite sizes, shared by every clip that uses the same file.
const spriteSizes = new Map<string, { width: number; height: number } | null>();
const pendingSprites = new Map<string, Promise<void>>();

function loadSpriteSize(url: string): Promise<void> {
  const pending = pendingSprites.get(url);
  if (pending) return pending;
  const promise = new Promise<void>((resolve) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      spriteSizes.set(url, { width: image.naturalWidth, height: image.naturalHeight });
      resolve();
    };
    image.onerror = () => {
      spriteSizes.set(url, null);
      resolve();
    };
    image.src = url;
  });
  pendingSprites.set(url, promise);
  return promise;
}

export interface FilmstripProps {
  /** Sprite URL including `?frames=N`. */
  readonly url: string;
  readonly frames: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly startRatio: number;
  readonly endRatio: number;
  /** Single thumbnail shown while the sprite loads, or if it cannot be made. */
  readonly fallbackUrl?: string | undefined;
}

export const Filmstrip = memo(function Filmstrip({
  url,
  frames,
  widthPx,
  heightPx,
  startRatio,
  endRatio,
  fallbackUrl,
}: FilmstripProps) {
  const [size, setSize] = useState(() => spriteSizes.get(url));
  useEffect(() => {
    let active = true;
    setSize(spriteSizes.get(url));
    if (!spriteSizes.has(url)) {
      void loadSpriteSize(url).then(() => {
        if (active) setSize(spriteSizes.get(url));
      });
    }
    return () => {
      active = false;
    };
  }, [url]);

  if (!size) {
    return fallbackUrl ? (
      <span
        className="kator-timeline-clip__filmstrip"
        style={{ backgroundImage: `url("${fallbackUrl}")` }}
      />
    ) : (
      <span className="kator-timeline-clip__filmstrip" />
    );
  }

  const frameAspect = size.width / frames / size.height;
  const tiles = planFilmstripTiles({
    widthPx,
    heightPx,
    frameAspect,
    frames,
    startRatio,
    endRatio,
  });
  const background = `url("${url}")`;
  const backgroundSize = `${String(frames * 100)}% 100%`;
  return (
    <span className="kator-timeline-clip__filmstrip kator-timeline-clip__filmstrip--tiles">
      {tiles.map((tile, index) => (
        <span
          key={index}
          className="kator-timeline-clip__frame"
          style={
            {
              width: `${tile.width.toFixed(2)}px`,
              backgroundImage: background,
              backgroundSize,
              backgroundPosition: `${frames > 1 ? String((tile.frame / (frames - 1)) * 100) : '0'}% 0`,
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
});
