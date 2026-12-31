import { describe, expect, it } from 'vitest';
import {
  ContactSheetCache,
  deriveContactSheetUrl,
  deriveProxyUrl,
  resolveContactSheetTile,
  tilePicture,
  type ContactSheetDescriptor,
} from './contact-sheet.js';

const SHEET: ContactSheetDescriptor = {
  assetId: 'm1',
  imageUrl: '/api/projects/p/media/m1/contact-sheet?grant=g',
  intervalSeconds: 1,
  cols: 5,
  rows: 2,
  tileWidth: 160,
  tileHeight: 90,
  frameCount: 10,
};

describe('Gate 6 / Track B2 contact-sheet resolver & cache', () => {
  it('maps offsets to nearest tile coordinates and clamps out-of-range offsets', () => {
    const t0 = resolveContactSheetTile(SHEET, -2);
    expect(t0.index).toBe(0);
    expect(t0.offsetX).toBe(0);
    expect(t0.offsetY).toBe(0);

    const t6 = resolveContactSheetTile(SHEET, 6.2);
    expect(t6.index).toBe(6);
    expect(t6.col).toBe(1);
    expect(t6.row).toBe(1);
    expect(t6.offsetX).toBe(160);
    expect(t6.offsetY).toBe(90);

    const tMax = resolveContactSheetTile(SHEET, 999);
    expect(tMax.index).toBe(9);
    expect(tMax.col).toBe(4);
    expect(tMax.row).toBe(1);
  });

  it('derives authorized proxy and contact-sheet URLs only for server media grant URLs', () => {
    const mediaUrl = 'http://127.0.0.1:4173/api/projects/p1/media/a1?grant=123.abc';
    expect(deriveProxyUrl(mediaUrl)).toBe(
      'http://127.0.0.1:4173/api/projects/p1/media/a1/proxy?grant=123.abc',
    );
    expect(deriveContactSheetUrl(mediaUrl)).toBe(
      'http://127.0.0.1:4173/api/projects/p1/media/a1/contact-sheet?grant=123.abc',
    );
    expect(deriveContactSheetUrl(mediaUrl, true)).toBe(
      'http://127.0.0.1:4173/api/projects/p1/media/a1/contact-sheet?grant=123.abc&meta=1',
    );
    expect(deriveProxyUrl('/local-dev.mp4')).toBeUndefined();
    expect(deriveContactSheetUrl('blob:http://localhost/123')).toBeUndefined();
  });

  it('evicts least-recently-used descriptors when exceeding maxEntries', () => {
    const cache = new ContactSheetCache(2);
    cache.set({ ...SHEET, assetId: 'a1' });
    cache.set({ ...SHEET, assetId: 'a2' });
    // Touch a1 so a2 becomes LRU.
    expect(cache.get('a1')?.assetId).toBe('a1');
    cache.set({ ...SHEET, assetId: 'a3' });

    expect(cache.size).toBe(2);
    expect(cache.get('a2')).toBeUndefined();
    expect(cache.get('a1')?.assetId).toBe('a1');
    expect(cache.get('a3')?.assetId).toBe('a3');
  });
});

describe('the picture within a tile', () => {
  const tile = { tileWidth: 160, tileHeight: 90 };

  it('leaves out the bars beside an upright or square video', () => {
    // FFmpeg draws 1080x1920 as 50x90 from pixel 54 on, and 1080x1080 as 90x90 from 34 on.
    expect(tilePicture(tile, { width: 1080, height: 1920 })).toEqual({
      ...{ x: 54.5, y: 0, width: 49, height: 90 },
    });
    expect(tilePicture(tile, { width: 1080, height: 1080 })).toEqual({
      ...{ x: 34.5, y: 0, width: 89, height: 90 },
    });
  });

  it('leaves out the bars above and below a very wide video, and uses all of a 16:9 one', () => {
    expect(tilePicture(tile, { width: 2560, height: 1080 })).toEqual({
      ...{ x: 0, y: 10.5, width: 160, height: 67 },
    });
    const all = { x: 0, y: 0, width: 160, height: 90 };
    expect(tilePicture(tile, { width: 1920, height: 1080 })).toEqual(all);
    expect(tilePicture(tile, null)).toEqual(all);
  });
});
