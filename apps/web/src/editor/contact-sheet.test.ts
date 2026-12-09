import { describe, expect, it } from 'vitest';
import {
  ContactSheetCache,
  resolveContactSheetTile,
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
