import { describe, expect, it } from 'vitest';
import { createRationalTime } from '@kator/core';
import {
  createInitialWorkspaceState,
  executeTransientUiTool,
  formatTimebaseLabel,
  formatTimecode,
  LAYOUT_LIMITS,
  parseLayoutPrefs,
  reconcileSelection,
  clipCoversTime,
  serializeLayoutPrefs,
  workspaceReducer,
  type WorkspaceProjectView,
} from './workspace-store.js';

function createFixtureProject(): WorkspaceProjectView {
  return {
    projectId: 'proj-01',
    projectName: 'Kator Demo',
    revision: 'rev-0003',
    fpsNumerator: 30000,
    fpsDenominator: 1001,
    media: [
      {
        id: 'm1',
        name: 'shot-a.mp4',
        kind: 'video',
        durationSeconds: 12.5,
        timebaseNumerator: 30000,
        timebaseDenominator: 1001,
        status: 'ready',
      },
      {
        id: 'm2',
        name: 'shot-b.mp4',
        kind: 'video',
        durationSeconds: 8.0,
        timebaseNumerator: 30000,
        timebaseDenominator: 1001,
        status: 'ready',
      },
      {
        id: 'm3',
        name: 'voiceover.wav',
        kind: 'audio',
        durationSeconds: 10.0,
        timebaseNumerator: 48000,
        timebaseDenominator: 1,
        status: 'missing',
      },
    ],
    tracks: [
      { id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false },
      { id: 'a1', label: 'A1 Audio', kind: 'audio', locked: true, muted: false },
    ],
    clips: [
      {
        id: 'c1',
        mediaId: 'm1',
        trackId: 'v1',
        label: 'Opening shot',
        startTime: createRationalTime('0', 30000, 1001),
        durationTime: createRationalTime('150', 30000, 1001),
        locked: false,
        missing: false,
      },
      {
        id: 'c2',
        mediaId: 'm2',
        trackId: 'v1',
        label: 'Cutaway',
        startTime: createRationalTime('150', 30000, 1001),
        durationTime: createRationalTime('90', 30000, 1001),
        locked: true,
        missing: false,
      },
      {
        id: 'c3',
        mediaId: 'm3',
        trackId: 'a1',
        label: 'Narration',
        startTime: createRationalTime('0', 30000, 1001),
        durationTime: createRationalTime('240', 30000, 1001),
        locked: false,
        missing: true,
      },
    ],
  };
}

describe('workspaceReducer layout and preferences', () => {
  it('clamps panel sizes and zoom within documented bounds', () => {
    let state = createInitialWorkspaceState('client-1');
    state = workspaceReducer(state, { type: 'set_media_width', width: 9999 });
    expect(state.mediaWidth).toBe(LAYOUT_LIMITS.mediaWidth.max);

    state = workspaceReducer(state, { type: 'set_media_width', width: 10 });
    expect(state.mediaWidth).toBe(LAYOUT_LIMITS.mediaWidth.min);

    state = workspaceReducer(state, { type: 'set_inspector_width', width: 600 });
    expect(state.inspectorWidth).toBe(LAYOUT_LIMITS.inspectorWidth.max);

    state = workspaceReducer(state, { type: 'set_timeline_height', height: 50 });
    expect(state.timelineHeight).toBe(LAYOUT_LIMITS.timelineHeight.min);

    state = workspaceReducer(state, { type: 'set_timeline_zoom', pxPerSecond: 1000 });
    expect(state.timelineZoom).toBe(LAYOUT_LIMITS.timelineZoom.max);
  });

  it('toggles panel collapse state and falls back safely on invalid layout prefs', () => {
    let state = createInitialWorkspaceState('client-1');
    state = workspaceReducer(state, { type: 'toggle_media_collapsed' });
    state = workspaceReducer(state, { type: 'toggle_inspector_collapsed', collapsed: true });
    expect(state.mediaCollapsed).toBe(true);
    expect(state.inspectorCollapsed).toBe(true);

    const serialized = serializeLayoutPrefs(state);
    const parsed = parseLayoutPrefs(serialized);
    const restored = createInitialWorkspaceState('client-1', parsed);
    expect(restored.mediaCollapsed).toBe(true);
    expect(restored.inspectorCollapsed).toBe(true);

    expect(parseLayoutPrefs('{corrupt json')).toEqual({});
    expect(
      parseLayoutPrefs(JSON.stringify({ mediaWidth: 'bad', activeRightTab: 'bogus' })),
    ).toEqual({});
  });
});

describe('workspace selection and reconciliation', () => {
  it('supports distinct media and timeline selections with toggle, range, and clear', () => {
    const orderedMedia = ['m1', 'm2', 'm3'];
    const orderedClips = ['c1', 'c2', 'c3'];

    let state = createInitialWorkspaceState('client-1');
    state = workspaceReducer(state, {
      type: 'select_media',
      id: 'm1',
      mode: 'replace',
      orderedIds: orderedMedia,
    });
    expect(state.mediaSelection).toEqual(['m1']);
    expect(state.activeSelectionContext).toBe('media');

    // Shift range selection from anchor m1 -> m3
    state = workspaceReducer(state, {
      type: 'select_media',
      id: 'm3',
      mode: 'range',
      orderedIds: orderedMedia,
    });
    expect(state.mediaSelection).toEqual(['m1', 'm2', 'm3']);

    // Ctrl/Cmd toggle removes m2 while keeping m1 and m3
    state = workspaceReducer(state, {
      type: 'select_media',
      id: 'm2',
      mode: 'toggle',
      orderedIds: orderedMedia,
    });
    expect(state.mediaSelection).toEqual(['m1', 'm3']);

    // Timeline selection stays independent from media selection
    state = workspaceReducer(state, {
      type: 'select_timeline',
      id: 'c2',
      mode: 'replace',
      orderedIds: orderedClips,
    });
    expect(state.activeSelectionContext).toBe('timeline');
    expect(state.timelineSelection).toEqual(['c2']);
    expect(state.mediaSelection).toEqual(['m1', 'm3']);

    // Clear active selection reverts cleanly without silently inventing another clip
    state = workspaceReducer(state, { type: 'clear_active_selection' });
    expect(state.timelineSelection).toEqual([]);
    expect(state.activeSelectionContext).toBe('media');
  });

  it('reconciles disappeared IDs without silently retargeting', () => {
    const project = createFixtureProject();
    let state = createInitialWorkspaceState('client-1');
    state = workspaceReducer(state, {
      type: 'select_timeline',
      id: 'c2',
      mode: 'replace',
      orderedIds: ['c1', 'c2', 'c3'],
    });

    const updatedProject: WorkspaceProjectView = {
      ...project,
      revision: 'rev-0004',
      clips: project.clips.filter((clip) => clip.id !== 'c2'),
    };
    // While the selected clip still exists, the same state object comes back, so memoized
    // panels do not re-render on every playhead frame.
    expect(reconcileSelection(state, project)).toBe(state);

    const reconciled = reconcileSelection(state, updatedProject);
    expect(reconciled.timelineSelection).toEqual([]);
    expect(reconciled.activeSelectionContext).toBeNull();
  });
});

describe('rational playhead and timecode formatting', () => {
  it('steps playhead in rational 29.97 fps frames and clamps at zero and maxTime', () => {
    const project = createFixtureProject();
    const maxTime = createRationalTime('240', project.fpsNumerator, project.fpsDenominator);
    let state = createInitialWorkspaceState('client-1');

    state = workspaceReducer(state, {
      type: 'step_playhead_frames',
      frames: -5,
      fpsNumerator: project.fpsNumerator,
      fpsDenominator: project.fpsDenominator,
      maxTime,
    });
    expect(state.playhead.ticks).toBe('0');

    state = workspaceReducer(state, {
      type: 'step_playhead_frames',
      frames: 30,
      fpsNumerator: project.fpsNumerator,
      fpsDenominator: project.fpsDenominator,
      maxTime,
    });
    expect(state.playhead.ticks).toBe('30');
    expect(formatTimecode(state.playhead)).toBe('00:00:01.001');
    expect(formatTimebaseLabel(30000, 1001)).toBe('29.97 fps');

    state = workspaceReducer(state, {
      type: 'step_playhead_frames',
      frames: 500,
      fpsNumerator: project.fpsNumerator,
      fpsDenominator: project.fpsDenominator,
      maxTime,
    });
    expect(state.playhead).toEqual(maxTime);
  });
});

describe('executeTransientUiTool scoped bridge', () => {
  it('targets matching client and project without mutating canonical project data', () => {
    const project = createFixtureProject();
    const snapshot = JSON.stringify(project);
    const state = createInitialWorkspaceState('window-a');

    const seekRes = executeTransientUiTool(state, project, {
      tool: 'seek',
      targetClientId: 'window-a',
      targetProjectId: 'proj-01',
      time: createRationalTime('60', 30000, 1001),
    });
    expect(seekRes.ok).toBe(true);
    if (seekRes.ok) {
      expect(seekRes.state.playhead.ticks).toBe('60');
    }

    const selectRes = executeTransientUiTool(state, project, {
      tool: 'select_clip',
      targetClientId: 'window-a',
      targetProjectId: 'proj-01',
      clipId: 'c2',
    });
    expect(selectRes.ok).toBe(true);
    if (selectRes.ok) {
      expect(selectRes.state.timelineSelection).toEqual(['c2']);
      expect(selectRes.state.activeSelectionContext).toBe('timeline');
    }

    const openPanelRes = executeTransientUiTool(state, project, {
      tool: 'open_panel',
      targetClientId: 'window-a',
      targetProjectId: 'proj-01',
      panel: 'review',
    });
    expect(openPanelRes.ok).toBe(true);
    if (openPanelRes.ok) {
      expect(openPanelRes.state.activeRightTab).toBe('review');
    }

    expect(JSON.stringify(project)).toBe(snapshot);
  });

  it('rejects disconnected/mismatched client, wrong project, or missing target', () => {
    const project = createFixtureProject();
    const state = createInitialWorkspaceState('window-a');

    const wrongClient = executeTransientUiTool(state, project, {
      tool: 'open_panel',
      targetClientId: 'window-b',
      targetProjectId: 'proj-01',
      panel: 'agent',
    });
    expect(wrongClient).toEqual({
      ok: false,
      code: 'CLIENT_UNAVAILABLE',
      reason: 'Target client "window-b" is unavailable or disconnected.',
    });

    const wrongProject = executeTransientUiTool(state, project, {
      tool: 'seek',
      targetClientId: 'window-a',
      targetProjectId: 'proj-99',
      time: createRationalTime('0', 30000, 1001),
    });
    expect(wrongProject).toEqual({
      ok: false,
      code: 'PROJECT_MISMATCH',
      reason: 'Target project "proj-99" is not active in this client.',
    });

    const missingClip = executeTransientUiTool(state, project, {
      tool: 'select_clip',
      targetClientId: 'window-a',
      targetProjectId: 'proj-01',
      clipId: 'missing-clip',
    });
    expect(missingClip).toEqual({
      ok: false,
      code: 'TARGET_NOT_FOUND',
      reason: 'Clip "missing-clip" was not found in the active project.',
    });
  });

  it('rejects invalid IDs, malformed rational time, stale revisions, and out-of-range seeks', () => {
    const project = createFixtureProject();
    const snapshot = JSON.stringify(project);
    const state = createInitialWorkspaceState('window-a');

    expect(
      executeTransientUiTool(state, project, {
        tool: 'select_clip',
        targetClientId: '  ',
        targetProjectId: 'proj-01',
        clipId: 'c1',
      }),
    ).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' });

    expect(
      executeTransientUiTool(state, project, {
        tool: 'select_media',
        targetClientId: 'window-a',
        targetProjectId: 'proj-01',
        mediaId: ' ',
      }),
    ).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' });

    expect(
      executeTransientUiTool(state, project, {
        tool: 'set_zoom',
        targetClientId: 'window-a',
        targetProjectId: 'proj-01',
        pxPerSecond: -10,
      }),
    ).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' });

    expect(
      executeTransientUiTool(state, project, {
        tool: 'seek',
        targetClientId: 'window-a',
        targetProjectId: 'proj-01',
        time: { ticks: 'not-an-int', rateNumerator: 30000, rateDenominator: 1001 },
      }),
    ).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' });

    expect(
      executeTransientUiTool(state, project, {
        tool: 'seek',
        targetClientId: 'window-a',
        targetProjectId: 'proj-01',
        expectedRevision: 'rev-0002',
        time: createRationalTime('30', 30000, 1001),
      }),
    ).toMatchObject({ ok: false, code: 'STALE_REVISION' });

    expect(
      executeTransientUiTool(state, project, {
        tool: 'seek',
        targetClientId: 'window-a',
        targetProjectId: 'proj-01',
        time: createRationalTime('-1', 30000, 1001),
      }),
    ).toMatchObject({ ok: false, code: 'OUT_OF_RANGE' });

    expect(
      executeTransientUiTool(state, project, {
        tool: 'seek',
        targetClientId: 'window-a',
        targetProjectId: 'proj-01',
        time: createRationalTime('999', 30000, 1001),
      }),
    ).toMatchObject({ ok: false, code: 'OUT_OF_RANGE' });

    expect(JSON.stringify(project)).toBe(snapshot);
  });
});

describe('exact clip boundaries', () => {
  it('puts a playhead on a clip boundary in the next clip, as rational times', () => {
    // From a split project at 29.97 fps: a piece at frames 76-119, then the next clip at 119.
    const t = (frames: number) => createRationalTime(String(frames), 30000, 1001);
    const piece = {
      id: 'clip-05',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'piece',
      startTime: t(76),
      durationTime: t(43),
      locked: false,
      missing: false,
    };
    const next = { ...piece, id: 'clip-02', startTime: t(119), durationTime: t(89) };
    expect(clipCoversTime(piece, t(118))).toBe(true);
    expect(clipCoversTime(piece, t(119))).toBe(false);
    expect(clipCoversTime(next, t(119))).toBe(true);
    expect(clipCoversTime(next, t(208))).toBe(false);
  });
});
