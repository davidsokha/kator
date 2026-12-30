import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRationalTime } from '@kator/core';
import { EditorShell } from './EditorShell.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const POPULATED_PROJECT: WorkspaceProjectView = {
  projectId: 'proj-fixture',
  projectName: 'Kator Fixture Edit',
  revision: 'rev-0002',
  fpsNumerator: 30000,
  fpsDenominator: 1001,
  media: [
    {
      id: 'm1',
      name: 'intro.mp4',
      kind: 'video',
      durationSeconds: 6.0,
      timebaseNumerator: 30000,
      timebaseDenominator: 1001,
      status: 'ready',
    },
    {
      id: 'm2',
      name: 'missing-broll.mp4',
      kind: 'video',
      durationSeconds: 4.5,
      timebaseNumerator: 30000,
      timebaseDenominator: 1001,
      status: 'missing',
    },
  ],
  tracks: [
    { id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false },
    { id: 'a1', label: 'A1 Audio', kind: 'audio', locked: true, muted: true },
  ],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'Intro Clip',
      startTime: createRationalTime('0', 30000, 1001),
      durationTime: createRationalTime('180', 30000, 1001),
      locked: true,
      missing: false,
    },
    {
      id: 'c2',
      mediaId: 'm2',
      trackId: 'v1',
      label: 'Offline B-Roll',
      startTime: createRationalTime('180', 30000, 1001),
      durationTime: createRationalTime('90', 30000, 1001),
      locked: false,
      missing: true,
    },
  ],
};

describe('EditorShell accessible workspace rendering', () => {
  it('renders empty workspace landmarks and honest unavailable/empty states', () => {
    const html = renderToStaticMarkup(<EditorShell />);

    expect(html).toContain('<header class="kator-editor-header">');
    expect(html).not.toContain('data-tauri-drag-region');
    expect(html).not.toContain('kator-window-control');
    expect(html).toContain('<main class="kator-center-column" aria-label="Editor workspace">');
    expect(html).toContain('aria-label="Editor workspace"');
    expect(html).toContain('aria-label="Inspector panel"');
    expect(html).not.toContain('kator-editor-statusbar');
    expect(html).toContain('role="separator"');
    expect(html).toContain('No project open');
    expect(html).toContain('Not connected');
  });

  it('offers a prompt on Home only when projects can start from one', () => {
    const projects = {
      library: { projectId: null, projectPath: null, projectsDir: '/p', projects: [] },
      listFolder: () => Promise.reject(new Error('unused')),
      onCreate: () => Promise.resolve(),
      onOpen: () => Promise.resolve(),
      onRefresh: () => {},
    };
    expect(renderToStaticMarkup(<EditorShell projects={projects} />)).not.toContain('Create video');
    const html = renderToStaticMarkup(
      <EditorShell projects={{ ...projects, onStartPrompt: () => Promise.resolve() }} />,
    );
    expect(html).toContain('aria-label="Describe your video"');
    expect(html).toContain(
      'data-agent-confirm="Creates a new project folder on disk and starts an AI session"',
    );
  });

  it('renders populated timeline clips with locked and missing media indicators', () => {
    const html = renderToStaticMarkup(<EditorShell initialProject={POPULATED_PROJECT} />);

    expect(html).toContain('Kator Fixture Edit');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('29.97 fps');
    expect(html).toContain('Intro Clip');
    expect(html).toContain('Offline B-Roll');
    expect(html).toContain('Locked');
    expect(html).toContain('Missing');
    // A muted track shows its Mute toggle pressed.
    expect(html).toMatch(/aria-label="Mute [^"]+" aria-pressed="true"/);
  });

  it('mounts the reviewSlot inside the right panel', () => {
    const html = renderToStaticMarkup(
      <EditorShell
        initialProject={POPULATED_PROJECT}
        serverStatusLabel="Server: connected (127.0.0.1:4173)"
        reviewSlot={<div>Gate 3 Staged Proposal Review</div>}
      />,
    );

    expect(html).toContain('Gate 3 Staged Proposal Review');
  });
});
