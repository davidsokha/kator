import { memo, type ReactNode } from 'react';
import type { RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds } from '@kator/core';
import {
  AlertTriangleIcon,
  AudioWaveformIcon,
  FilmIcon,
  GitCompareIcon,
  ImageIcon,
  LockIcon,
  SlidersIcon,
  TerminalIcon,
} from '../ui/icons.js';
import { EmptyState, NumberInput, StatusBadge, Tabs, type TabItem } from '../ui/primitives.js';
import type { PlannedEdit } from './edit-planning.js';
import { StageSettings } from './StageSettings.js';
import {
  formatTimecode,
  type RightPanelTab,
  type SelectionContext,
  type WorkspaceProjectView,
} from './workspace-store.js';

export interface RightPanelProps {
  readonly project: WorkspaceProjectView | null;
  readonly width?: number | undefined;
  readonly activeTab: RightPanelTab;
  readonly activeSelectionContext: SelectionContext;
  readonly mediaSelection: readonly string[];
  readonly timelineSelection: readonly string[];
  readonly playhead?: RationalTime | undefined;
  readonly durationSeconds?: number | undefined;
  readonly onSeekSeconds?: ((seconds: number) => void) | undefined;
  readonly onTabChange: (tab: RightPanelTab) => void;
  /** Actions shown beside the tabs while that tab is open, such as New chat for the agent. */
  readonly tabActions?: Partial<Record<RightPanelTab, ReactNode>> | undefined;
  readonly agentSlot?: ReactNode | undefined;
  readonly reviewSlot?: ReactNode | undefined;
  /** Saves a project-level edit, such as the stage size, through the timeline's edit path. */
  readonly onSubmitEdit?: ((plan: PlannedEdit) => Promise<unknown>) | undefined;
  readonly editingDisabled?: boolean | undefined;
}

const RIGHT_TABS: readonly TabItem<RightPanelTab>[] = [
  {
    id: 'inspector',
    label: 'Inspector',
    panelId: 'panel-inspector',
    icon: <SlidersIcon size={16} />,
  },
  { id: 'agent', label: 'Agent', panelId: 'panel-agent', icon: <TerminalIcon size={16} /> },
  { id: 'review', label: 'Review', panelId: 'panel-review', icon: <GitCompareIcon size={16} /> },
];

function PlayheadTransportControl({
  playhead,
  durationSeconds,
  onSeekSeconds,
}: Pick<RightPanelProps, 'playhead' | 'durationSeconds' | 'onSeekSeconds'>) {
  const currentSec = playhead ? rationalTimeToSeconds(playhead) : 0;
  const maxSec = Math.max(0, durationSeconds ?? 0);
  return (
    <div className="kator-inspector-section">
      <span className="kator-section-label">Transport (Transient)</span>
      <dl className="kator-kv-list">
        <dt>Playhead</dt>
        <dd>
          <NumberInput
            ariaLabel="Playhead position"
            value={Number(currentSec.toFixed(2))}
            min={0}
            max={maxSec}
            step={0.1}
            unit="s"
            {...(onSeekSeconds ? { onValueChange: onSeekSeconds } : { readOnly: true })}
          />
        </dd>
      </dl>
    </div>
  );
}

function InspectorBody({
  project,
  activeSelectionContext,
  mediaSelection,
  timelineSelection,
  playhead,
  durationSeconds,
  onSeekSeconds,
  onSubmitEdit,
  editingDisabled,
}: Pick<
  RightPanelProps,
  | 'project'
  | 'activeSelectionContext'
  | 'mediaSelection'
  | 'timelineSelection'
  | 'playhead'
  | 'durationSeconds'
  | 'onSeekSeconds'
  | 'onSubmitEdit'
  | 'editingDisabled'
>) {
  if (!project) {
    return (
      <EmptyState
        title="No project open"
        description="Committed clip and media properties appear here once a project is loaded."
      />
    );
  }

  const transportSection = (
    <PlayheadTransportControl
      playhead={playhead}
      durationSeconds={durationSeconds}
      onSeekSeconds={onSeekSeconds}
    />
  );

  if (activeSelectionContext === 'timeline' && timelineSelection.length > 0) {
    const selectedClips = project.clips.filter((clip) => timelineSelection.includes(clip.id));
    if (selectedClips.length === 0) {
      return (
        <div className="kator-inspector-stack">
          {transportSection}
          <EmptyState
            title="Selection cleared"
            description="The previously selected timeline item is no longer present in this revision."
          />
        </div>
      );
    }
    if (selectedClips.length > 1) {
      return (
        <div className="kator-inspector-stack">
          {transportSection}
          <dl className="kator-kv-list">
            <dt>Selection</dt>
            <dd>{selectedClips.length} timeline clips (mixed values)</dd>
            <dt>Revision</dt>
            <dd className="kator-mono">{project.revision}</dd>
          </dl>
        </div>
      );
    }
    const clip = selectedClips[0]!;
    const clipDurationSec = Number(rationalTimeToSeconds(clip.durationTime).toFixed(3));
    return (
      <div className="kator-inspector-stack">
        {transportSection}
        <div className="kator-inspector-header">
          <div className="kator-inspector-header__title">
            <FilmIcon size={16} />
            <strong>{clip.label}</strong>
          </div>
          <div className="kator-inspector-header__badges">
            {clip.locked ? (
              <StatusBadge tone="warning" icon={<LockIcon size={12} />} label="Locked" />
            ) : null}
            {clip.missing ? (
              <StatusBadge
                tone="danger"
                icon={<AlertTriangleIcon size={12} />}
                label="Missing media"
              />
            ) : null}
          </div>
        </div>

        <div className="kator-inspector-section">
          <span className="kator-section-label">Timing</span>
          <dl className="kator-kv-list">
            <dt>Start</dt>
            <dd className="kator-mono kator-kv-accent">{formatTimecode(clip.startTime)}</dd>
            <dt>Duration</dt>
            <dd>
              <NumberInput
                ariaLabel="Committed clip duration"
                value={clipDurationSec}
                unit="s"
                readOnly
              />
            </dd>
          </dl>
        </div>

        <div className="kator-inspector-section">
          <span className="kator-section-label">Source &amp; Authority</span>
          <dl className="kator-kv-list">
            <dt>Clip ID</dt>
            <dd className="kator-mono">{clip.id}</dd>
            <dt>Track</dt>
            <dd className="kator-mono">{clip.trackId}</dd>
            <dt>Authority</dt>
            <dd>Read-only committed state ({project.revision})</dd>
          </dl>
        </div>
      </div>
    );
  }

  if (activeSelectionContext === 'media' && mediaSelection.length > 0) {
    const selectedMedia = project.media.filter((item) => mediaSelection.includes(item.id));
    if (selectedMedia.length === 0) {
      return (
        <div className="kator-inspector-stack">
          {transportSection}
          <EmptyState
            title="Selection cleared"
            description="The previously selected media item is no longer present."
          />
        </div>
      );
    }
    if (selectedMedia.length > 1) {
      return (
        <div className="kator-inspector-stack">
          {transportSection}
          <dl className="kator-kv-list">
            <dt>Selection</dt>
            <dd>{selectedMedia.length} media items (mixed values)</dd>
          </dl>
        </div>
      );
    }
    const media = selectedMedia[0]!;
    const MediaKindIcon =
      media.kind === 'audio' ? AudioWaveformIcon : media.kind === 'image' ? ImageIcon : FilmIcon;
    return (
      <div className="kator-inspector-stack">
        {transportSection}
        <div className="kator-inspector-header">
          <div className="kator-inspector-header__title">
            <MediaKindIcon size={16} />
            <strong>{media.name}</strong>
          </div>
          <StatusBadge
            tone={media.status === 'ready' ? 'success' : 'danger'}
            label={media.status === 'ready' ? 'Ready' : media.status}
          />
        </div>

        <div className="kator-inspector-section">
          <span className="kator-section-label">Timing</span>
          <dl className="kator-kv-list">
            <dt>Duration</dt>
            <dd className="kator-mono kator-kv-accent">{media.durationSeconds.toFixed(3)}s</dd>
            <dt>Timebase</dt>
            <dd className="kator-mono kator-kv-accent">
              {media.timebaseNumerator}/{media.timebaseDenominator}
            </dd>
          </dl>
        </div>

        <div className="kator-inspector-section">
          <span className="kator-section-label">Source</span>
          <dl className="kator-kv-list">
            <dt>Media ID</dt>
            <dd className="kator-mono">{media.id}</dd>
            <dt>Kind</dt>
            <dd>{media.kind}</dd>
          </dl>
        </div>
      </div>
    );
  }

  return (
    <div className="kator-inspector-stack">
      <StageSettings project={project} onSubmitEdit={onSubmitEdit} disabled={editingDisabled} />
      {transportSection}
      <EmptyState
        title="Nothing selected"
        description="Select a media item or timeline clip to inspect its committed properties."
      />
    </div>
  );
}

/** Right-docked tabbed panel for Inspector, Agent session status, and Proposal review. */
export const RightPanel = memo(function RightPanel({
  project,
  width,
  activeTab,
  activeSelectionContext,
  mediaSelection,
  timelineSelection,
  playhead,
  durationSeconds,
  onSeekSeconds,
  onTabChange,
  tabActions,
  agentSlot,
  reviewSlot,
  onSubmitEdit,
  editingDisabled,
}: RightPanelProps) {
  return (
    <aside
      className="kator-side-panel kator-side-panel--right"
      style={width !== undefined ? { width: `${width}px` } : undefined}
      aria-label="Inspector and agent panel"
    >
      <div className="kator-right-panel__bar">
        <Tabs
          items={RIGHT_TABS}
          activeId={activeTab}
          onSelect={onTabChange}
          ariaLabel="Inspector, agent, and review tabs"
        />
        {tabActions?.[activeTab] ? (
          <div className="kator-right-panel__actions">{tabActions[activeTab]}</div>
        ) : null}
      </div>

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
          playhead={playhead}
          durationSeconds={durationSeconds}
          onSeekSeconds={onSeekSeconds}
          onSubmitEdit={onSubmitEdit}
          editingDisabled={editingDisabled}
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
});
