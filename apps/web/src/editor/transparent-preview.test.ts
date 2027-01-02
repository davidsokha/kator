import { expect, it } from 'vitest';
import { resolveRawClipPreviewUrl } from './PreviewMonitor.js';
import type { MediaItemView } from './workspace-store.js';

it('plays footage with see-through parts from the original, as its proxy would be opaque', () => {
  const previewUrl = '/api/projects/p/media/made-1?grant=g';
  const media = { id: 'made-1', kind: 'video', previewUrl } as MediaItemView;
  const resolve = (item: MediaItemView) =>
    resolveRawClipPreviewUrl(item, false, true, new Set<string>());
  expect(resolve(media).usingProxy).toBe(true);
  expect(resolve({ ...media, transparent: true })).toMatchObject({ previewUrl, usingProxy: false });
});
