// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MediaPanel } from './MediaPanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

afterEach(() => cleanup());

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj',
  projectName: 'Thumbnails',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'unreadable.mp4',
      kind: 'video',
      durationSeconds: 3,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
      previewUrl: 'http://127.0.0.1:4173/api/projects/proj/media/m1?grant=g',
      thumbnailUrl: 'http://127.0.0.1:4173/api/projects/proj/media/m1/thumbnail?grant=g',
    },
  ],
  tracks: [],
  clips: [],
};

function renderPanel() {
  return render(
    <MediaPanel
      project={PROJECT}
      searchQuery=""
      viewMode="grid"
      selectedIds={[]}
      onSearchChange={vi.fn()}
      onViewModeChange={vi.fn()}
      onSelectMedia={vi.fn()}
    />,
  );
}

describe('media card thumbnails', () => {
  it('replaces a thumbnail that fails to load with the kind icon, not a broken image', () => {
    const { container } = renderPanel();
    const img = container.querySelector('img.kator-media-thumb__img');
    expect(img).not.toBeNull();
    fireEvent.error(img as Element);
    expect(container.querySelector('img.kator-media-thumb__img')).toBeNull();
    expect(container.querySelector('.kator-media-thumb svg')).not.toBeNull();
  });
});
