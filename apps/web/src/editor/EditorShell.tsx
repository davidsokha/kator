import { useEffect, useReducer, useRef, type ReactNode } from 'react';
import { PHASE_0_PROJECT_SCHEMA_VERSION } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { Button, SplitHandle, StatusBadge, ToggleButton } from '../ui/primitives.js';
import { MediaPanel } from './MediaPanel.js';
import { PreviewMonitor } from './PreviewMonitor.js';
import { RightPanel } from './RightPanel.js';
import { TimelinePanel } from './TimelinePanel.js';
import { resolveEditorShortcut } from './shortcuts.js';
import {
  createInitialWorkspaceState,
  formatTimecode,
  getProjectDuration,
  LAYOUT_LIMITS,
  reconcileSelection,
  workspaceReducer,
  type WorkspaceProjectView,
} from './workspace-store.js';

export interface EditorShellProps {
  readonly initialProject?: WorkspaceProjectView | null | undefined;
  readonly clientId?: string | undefined;
  readonly agentSlot?: ReactNode | undefined;
  readonly reviewSlot?: ReactNode | undefined;
  readonly serverStatusLabel?: string | undefined;
}

/** Persistent viewport-bounded Phase 0 editor shell (docs/09-ux-ui-guidelines.md). */
export function EditorShell({
  initialProject = null,
  clientId = 'client-local-1',
  agentSlot,
  reviewSlot,
  serverStatusLabel = 'Server: disconnected',
}: EditorShellProps) {
  const project = initialProject;
  const [rawState, dispatch] = useReducer(workspaceReducer, clientId, (id) =>
    createInitialWorkspaceState(id),
  );
  const state = reconcileSelection(rawState, project);

  const fpsNumerator = project?.fpsNumerator ?? 30000;
  const fpsDenominator = project?.fpsDenominator ?? 1001;
  const projectDuration = getProjectDuration(project);
  const shortcutContextRef = useRef({
    state,
    fpsNumerator,
    fpsDenominator,
    projectDuration,
  });
  shortcutContextRef.current = {
    state,
    fpsNumerator,
    fpsDenominator,
    projectDuration,
  };

  // Sync document title cleanly without mutating project state.
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = project ? `${project.projectName} — Kator` : 'Kator — Phase 0 Workspace';
    }
  }, [project]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    function handleWindowKeyDown(event: globalThis.KeyboardEvent) {
      const action = resolveEditorShortcut(event, shortcutContextRef.current);
      if (!action) return;
      event.preventDefault();
      dispatch(action);
    }
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, []);

  return (
    <div className="kator-editor-shell">
      <header className="kator-editor-header">
        <div className="kator-editor-header__left">
          <span className="kator-editor-header__title">Kator</span>
          <StatusBadge tone="neutral" label={`Schema v${PHASE_0_PROJECT_SCHEMA_VERSION}`} />
          <span className="kator-editor-header__project">
            {project ? `${project.projectName} (r${project.revision})` : 'No project open'}
          </span>
        </div>

        <div className="kator-editor-header__right">
          <ToggleButton
            pressed={!state.mediaCollapsed}
            aria-label="Toggle media panel"
            title="Toggle media panel ([)"
            onClick={() => dispatch({ type: 'toggle_media_collapsed' })}
          >
            Media
          </ToggleButton>
          <ToggleButton
            pressed={!state.inspectorCollapsed}
            aria-label="Toggle inspector and agent panel"
            title="Toggle right panel (])"
            onClick={() => dispatch({ type: 'toggle_inspector_collapsed' })}
          >
            Inspector
          </ToggleButton>
          <Button
            variant="primary"
            size="sm"
            disabled={!project}
            title={
              project
                ? 'Export requires server render integration'
                : 'Open a project before exporting'
            }
          >
            Export
          </Button>
        </div>
      </header>

      <div className="kator-editor-workspace">
        {!state.mediaCollapsed ? (
          <>
            <MediaPanel
              project={project}
              width={state.mediaWidth}
              searchQuery={state.mediaSearch}
              viewMode={state.mediaViewMode}
              selectedIds={state.mediaSelection}
              onSearchChange={(query) => dispatch({ type: 'set_media_search', query })}
              onViewModeChange={(mode) => dispatch({ type: 'set_media_view_mode', mode })}
              onSelectMedia={(id, mode, orderedIds) =>
                dispatch({ type: 'select_media', id, mode, orderedIds })
              }
              onCollapse={() => dispatch({ type: 'toggle_media_collapsed', collapsed: true })}
            />
            <SplitHandle
              orientation="vertical"
              label="Resize media panel"
              value={state.mediaWidth}
              min={LAYOUT_LIMITS.mediaWidth.min}
              max={LAYOUT_LIMITS.mediaWidth.max}
              onResize={(width) => dispatch({ type: 'set_media_width', width })}
            />
          </>
        ) : null}

        <main className="kator-center-column" aria-label="Editor workspace">
          <PreviewMonitor
            project={project}
            playhead={state.playhead}
            isPlaying={state.isPlaying}
            zoom={state.previewZoom}
            onTogglePlay={() => dispatch({ type: 'toggle_playing' })}
            onStepFrames={(frames) =>
              dispatch({
                type: 'step_playhead_frames',
                frames,
                fpsNumerator,
                fpsDenominator,
                maxTime: projectDuration,
              })
            }
            onJumpStart={() =>
              dispatch({
                type: 'set_playhead',
                time: createRationalTime('0', fpsNumerator, fpsDenominator),
              })
            }
            onJumpEnd={() => dispatch({ type: 'set_playhead', time: projectDuration })}
            onZoomChange={(zoom) => dispatch({ type: 'set_preview_zoom', zoom })}
          />

          <SplitHandle
            orientation="horizontal"
            label="Resize timeline height"
            value={state.timelineHeight}
            min={LAYOUT_LIMITS.timelineHeight.min}
            max={LAYOUT_LIMITS.timelineHeight.max}
            invertDrag
            onResize={(height) => dispatch({ type: 'set_timeline_height', height })}
          />

          <TimelinePanel
            project={project}
            height={state.timelineHeight}
            zoomPxPerSecond={state.timelineZoom}
            playhead={state.playhead}
            selectedClipIds={state.timelineSelection}
            onZoomStep={(delta) => dispatch({ type: 'step_timeline_zoom', delta })}
            onZoomReset={() =>
              dispatch({
                type: 'set_timeline_zoom',
                pxPerSecond: LAYOUT_LIMITS.timelineZoom.default,
              })
            }
            onSelectClip={(id, mode, orderedIds) =>
              dispatch({ type: 'select_timeline', id, mode, orderedIds })
            }
          />
        </main>

        {!state.inspectorCollapsed ? (
          <>
            <SplitHandle
              orientation="vertical"
              label="Resize inspector and agent panel"
              value={state.inspectorWidth}
              min={LAYOUT_LIMITS.inspectorWidth.min}
              max={LAYOUT_LIMITS.inspectorWidth.max}
              invertDrag
              onResize={(width) => dispatch({ type: 'set_inspector_width', width })}
            />
            <RightPanel
              project={project}
              width={state.inspectorWidth}
              activeTab={state.activeRightTab}
              activeSelectionContext={state.activeSelectionContext}
              mediaSelection={state.mediaSelection}
              timelineSelection={state.timelineSelection}
              onTabChange={(tab) => dispatch({ type: 'set_right_tab', tab })}
              onCollapse={() => dispatch({ type: 'toggle_inspector_collapsed', collapsed: true })}
              agentSlot={agentSlot}
              reviewSlot={reviewSlot}
            />
          </>
        ) : null}
      </div>

      <footer className="kator-editor-statusbar" aria-label="Status bar">
        <div className="kator-editor-statusbar__group">
          <span>
            {project
              ? `${project.media.length} media · ${project.clips.length} clips`
              : 'No project open — Phase 0 Gate 4 shell ready'}
          </span>
        </div>
        <div className="kator-editor-statusbar__group">
          <span className="kator-mono">Playhead: {formatTimecode(state.playhead)}</span>
          <span className="kator-mono">{serverStatusLabel}</span>
        </div>
      </footer>
    </div>
  );
}
