/**
 * Gate 6 / Track B2 (PERF-02) — Bounded contact-sheet tile resolver for fast-drag scrub feedback.
 *
 * Maps a source offset to the nearest precomputed JPEG contact-sheet tile using CSS background
 * coordinates. Does not decode video frames, allocate a canvas renderer, or open a second decoder.
 */

// A Matroska asset's preview URL already is its proxy address, so `/proxy` is accepted and the
// derived addresses stay correct (never `/proxy/proxy`).
const SERVER_MEDIA_PATH =
  /(\/api\/projects\/[A-Za-z0-9._-]{1,128}\/media\/[A-Za-z0-9._-]{1,128})(?:\/proxy)?(\?.*)?$/;

/**
 * Derives the authorized 540p proxy URL from a server-issued media grant URL.
 * Returns `undefined` for non-server URLs (e.g. dev fixtures, blob URLs).
 */
export function deriveProxyUrl(previewUrl: string | undefined): string | undefined {
  if (!previewUrl) return undefined;
  const match = SERVER_MEDIA_PATH.exec(previewUrl);
  if (!match) return undefined;
  return previewUrl.replace(SERVER_MEDIA_PATH, '$1/proxy$2');
}

/**
 * Derives the authorized contact-sheet URL (image or `?meta=1` descriptor) from a media grant URL.
 * Returns `undefined` for non-server URLs.
 */
export function deriveContactSheetUrl(
  previewUrl: string | undefined,
  meta = false,
  fromProxy = false,
): string | undefined {
  if (!previewUrl) return undefined;
  const match = SERVER_MEDIA_PATH.exec(previewUrl);
  if (!match) return undefined;
  let url = previewUrl.replace(SERVER_MEDIA_PATH, '$1/contact-sheet$2');
  // A clip played from its preview proxy asks for the sheet read from that proxy; the server uses
  // it for long sources only and otherwise keeps the full-decode sheet.
  if (fromProxy) url = url.includes('?') ? `${url}&source=proxy` : `${url}?source=proxy`;
  if (!meta) return url;
  return url.includes('?') ? `${url}&meta=1` : `${url}?meta=1`;
}

export interface ContactSheetDescriptor {
  readonly assetId: string;
  readonly imageUrl: string;
  readonly intervalSeconds: number;
  readonly cols: number;
  readonly rows: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly frameCount: number;
}

export interface ContactSheetTile {
  readonly index: number;
  readonly col: number;
  readonly row: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly sheetWidth: number;
  readonly sheetHeight: number;
  readonly approximateSeconds: number;
}

/** Resolves the nearest precomputed contact-sheet tile for `offsetSeconds`. */
export function resolveContactSheetTile(
  sheet: ContactSheetDescriptor,
  offsetSeconds: number,
): ContactSheetTile {
  const safeInterval = Math.max(0.001, sheet.intervalSeconds);
  const safeCols = Math.max(1, sheet.cols);
  const safeRows = Math.max(1, sheet.rows);
  const maxIndex = Math.max(0, Math.min(sheet.frameCount, safeCols * safeRows) - 1);
  const rawIndex = Math.round(Math.max(0, offsetSeconds) / safeInterval);
  const index = Math.min(maxIndex, Math.max(0, rawIndex));
  const col = index % safeCols;
  const row = Math.floor(index / safeCols);

  return {
    index,
    col,
    row,
    offsetX: col * sheet.tileWidth,
    offsetY: row * sheet.tileHeight,
    tileWidth: sheet.tileWidth,
    tileHeight: sheet.tileHeight,
    sheetWidth: safeCols * sheet.tileWidth,
    sheetHeight: safeRows * sheet.tileHeight,
    approximateSeconds: index * safeInterval,
  };
}

/**
 * Where a picture of `source` size lies within a tile. The server fits it in and fills the rest
 * with bars, so a tile stretched over an upright or square video would squeeze it. Half a pixel is
 * left off beside a bar, so that the bar does not shine through when the tile is enlarged.
 */
export function tilePicture(
  tile: Pick<ContactSheetTile, 'tileWidth' | 'tileHeight'>,
  source: { readonly width: number; readonly height: number } | null,
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  const { tileWidth, tileHeight } = tile;
  if (!source || !(source.width > 0) || !(source.height > 0)) {
    return { x: 0, y: 0, width: tileWidth, height: tileHeight };
  }
  const scale = Math.min(tileWidth / source.width, tileHeight / source.height);
  const along = (size: number, whole: number) => {
    const shown = Math.min(whole, Math.max(2, Math.round(size * scale)));
    if (shown >= whole) return [0, whole] as const;
    // FFmpeg starts and ends the picture on an even pixel, as colours are stored for two at a time.
    return [2 * Math.floor((whole - shown) / 4) + 0.5, 2 * Math.floor(shown / 2) - 1] as const;
  };
  const [x, width] = along(source.width, tileWidth);
  const [y, height] = along(source.height, tileHeight);
  return { x, y, width, height };
}

/**
 * Bounded LRU cache of active/recent contact-sheet descriptors so fast-drag scrubbing
 * never retains unbounded sheet metadata or image references across large projects.
 */
export class ContactSheetCache {
  readonly #maxEntries: number;
  readonly #entries = new Map<string, ContactSheetDescriptor>();

  constructor(maxEntries = 8) {
    this.#maxEntries = Math.max(1, maxEntries);
  }

  get size(): number {
    return this.#entries.size;
  }

  get(assetId: string): ContactSheetDescriptor | undefined {
    const existing = this.#entries.get(assetId);
    if (!existing) return undefined;
    // Refresh recency.
    this.#entries.delete(assetId);
    this.#entries.set(assetId, existing);
    return existing;
  }

  set(descriptor: ContactSheetDescriptor): void {
    if (this.#entries.has(descriptor.assetId)) {
      this.#entries.delete(descriptor.assetId);
    }
    this.#entries.set(descriptor.assetId, descriptor);
    while (this.#entries.size > this.#maxEntries) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.#entries.delete(oldestKey);
      } else {
        break;
      }
    }
  }

  clear(): void {
    this.#entries.clear();
  }
}
