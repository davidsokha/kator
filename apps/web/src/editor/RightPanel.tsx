import type { ReactNode } from 'react';
import { rationalTimeToSeconds } from '@kator/core';
import {
  EmptyState,
  IconButton,
  PanelHeader,
  StatusBadge,
  Tabs,
  type TabItem,
} from '../ui/primitives.js';
import {
  formatTimecode,
  type RightPanelTab,
  type SelectionContext,
  type WorkspaceProjectView,
} from './workspace-store.js';

export interface RightPanelProps {
  readonly project: WorkspaceProjectView | null;
  readonly width: number;
  readonly activeTab: RightPanelTab;
  readonly activeSelectionContext: SelectionContext;
  readonly mediaSelection: readonly string[];
  readonly timelineSelection: readonly string[];
  readonly onTabChange: (tab: RightPanelTab) => void;
  readonly onCollapse: () => void;
  readonly agentSlot?: ReactNode | undefined;
  readonly reviewSlot?: ReactNode | undefined;
}

const RIGHT_TABS: readonly TabItem<RightPanelTab>[] = [
  { id: 'inspector', label: 'Inspector', panelId: 'panel-inspector' },
  { id: 'agent', label: 'Agent', panelId: 'panel-agent' },
  { id: 'review', label: 'Review', panelId: 'panel-review' },
];

function InspectorBody({
  project,
  activeSelectionContext,
  mediaSelection,
  timelineSelection,
}: Pick<
  RightPanelProps,
  'project' | 'activeSelectionContext' | 'mediaSelection' | 'timelineSelection'
>) {
  if (!project) {
    return (
      <EmptyState
        title="No project open"
        description="Committed clip and media properties appear here once a project is loaded."
      />
    );
  }

  if (activeSelectionContext === 'timeline' && timelineSelection.length > 0) {
    const selectedClips = project.clips.filter((clip) => timelineSelection.includes(clip.id));
    if (selectedClips.length === 0) {
      return (
        <EmptyState
          title="Selection cleared"
          description="The previously selected timeline item is no longer present in this revision."
        />
      );
    }
    if (selectedClips.length > 1) {
      return (
        <dl className="kator-kv-list">
          <dt>Selection</dt>
          <dd>{selectedClips.length} timeline clips (mixed values)</dd>
          <dt>Revision</dt>
          <dd className="kator-mono">r{project.revision}</dd>
        </dl>
      );
    }
    const clip = selectedClips[0]!;
    return (
      <>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--kator-space-2)' }}>
          <strong>{clip.label}</strong>
          {clip.locked ? <StatusBadge tone="warning" label="Locked" /> : null}
          {clip.missing ? <StatusBadge tone="danger" label="Missing media" /> : null}
        </div>
        <dl className="kator-kv-list">
          <dt>Clip ID</dt>
          <dd className="kator-mono">{clip.id}</dd>
          <dt>Track</dt>
          <dd className="kator-mono">{clip.trackId}</dd>
          <dt>Start</dt>
          <dd className="kator-mono">{formatTimecode(clip.startTime)}</dd>
          <dt>Duration</dt>
          <dd className="kator-mono">{rationalTimeToSeconds(clip.durationTime).toFixed(3)}s</dd>
          <dt>Authority</dt>
          <dd>Read-only committed state (r{project.revision})</dd>
        </dl>
      </>
    );
  }

  if (activeSelectionContext === 'media' && mediaSelection.length > 0) {
    const selectedMedia = project.media.filter((item) => mediaSelection.includes(item.id));
    if (selectedMedia.length === 0) {
      return (
        <EmptyState
          title="Selection cleared"
          description="The previously selected media item is no longer present."
        />
      );
    }
    if (selectedMedia.length > 1) {
      return (
        <dl className="kator-kv-list">
          <dt>Selection</dt>
          <dd>{selectedMedia.length} media items (mixed values)</dd>
        </dl>
      );
    }
    const media = selectedMedia[0]!;
    return (
      <>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--kator-space-2)' }}>
          <strong>{media.name}</strong>
          <StatusBadge
            tone={media.status === 'ready' ? 'success' : 'danger'}
            label={media.status === 'ready' ? 'Ready' : media.status}
          />
        </div>
        <dl className="kator-kv-list">
          <dt>Media ID</dt>
          <dd className="kator-mono">{media.id}</dd>
          <dt>Kind</dt>
          <dd>{media.kind}</dd>
          <dt>Duration</dt>
          <dd className="kator-mono">{media.durationSeconds.toFixed(3)}s</dd>
          <dt>Timebase</dt>
          <dd className="kator-mono">
            {media.timebaseNumerator}/{media.timebaseDenominator}
          </dd>
        </dl>
      </>
    );
  }

  return (
    <EmptyState
      title="Nothing selected"
      description="Select a media item or timeline clip to inspect its committed properties."
    />
  );
}

/** Right-docked tabbed panel for Inspector, Agent session status, and Proposal review. */
export function RightPanel({
  project,
  width,
  activeTab,
  activeSelectionContext,
  mediaSelection,
  timelineSelection,
  onTabChange,
  onCollapse,
  agentSlot,
  reviewSlot,
}: RightPanelProps) {
  return (
    <aside
      className="kator-side-panel kator-side-panel--right"
      style={{ width: `${width}px` }}
      aria-label="Inspector and agent panel"
    >
      <PanelHeader
        title="Context"
        actions={
          <IconButton
            aria-label="Collapse inspector and agent panel"
            title="Collapse right panel (])"
            onClick={onCollapse}
          >
            &rsaquo;
          </IconButton>
        }
      />

      <Tabs
        items={RIGHT_TABS}
        activeId={activeTab}
        onSelect={onTabChange}
        ariaLabel="Inspector, agent, and review tabs"
      />

      <div
        id="panel-inspector"
        role="tabpanel"
        aria-labelledby="tab-inspector"
        className="kator-tabpanel"
        hidden={activeTab !== 'inspector'}
      >
        <InspectorBody
          project={project}
          activeSelectionContext={activeSelectionContext}
          mediaSelection={mediaSelection}
          timelineSelection={timelineSelection}
        />
      </div>

      <div
        id="panel-agent"
        role="tabpanel"
        aria-labelledby="tab-agent"
        className="kator-tabpanel"
        hidden={activeTab !== 'agent'}
      >
        {agentSlot ?? (
          <>
            <StatusBadge tone="neutral" label="Disconnected — awaiting server session" />
            <dl className="kator-kv-list">
              <dt>Provider</dt>
              <dd>Unavailable</dd>
              <dt>Usage</dt>
              <dd>Unavailable</dd>
            </dl>
            <EmptyState
              title="No active agent session"
              description="Connect to the local Kator server to start a provider-backed editing session."
            />
          </>
        )}
      </div>

      <div
        id="panel-review"
        role="tabpanel"
        aria-labelledby="tab-review"
        className="kator-tabpanel"
        hidden={activeTab !== 'review'}
      >
        {reviewSlot ?? (
          <EmptyState
            title="No pending proposals"
            description="Staged agent proposals will appear here with base revision, clip diffs, and lock conflicts before apply."
          />
        )}
      </div>
    </aside>
  );
}
