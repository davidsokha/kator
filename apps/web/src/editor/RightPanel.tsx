import { memo, type ReactNode } from 'react';
import { rationalTimeToSeconds, secondsToRationalTime } from '@kator/core';
import {
  AlertTriangleIcon,
  AudioWaveformIcon,
  CaptionsIcon,
  FileTextIcon,
  FilmIcon,
  GitCompareIcon,
  ImageIcon,
  ListIcon,
  LockIcon,
  SlidersIcon,
} from '../ui/icons.js';
import { EmptyState, StatusBadge, Tabs, ToggleButton, type TabItem } from '../ui/primitives.js';
import type { PlannedEdit } from './edit-planning.js';
import { toFrames } from './edit-planning.js';
import type { AudioTrackApi } from './AudioTrackSection.js';
import { ClipInspector } from './ClipInspector.js';
import { InspectorSection } from './InspectorSection.js';
import type { WorkspaceDraft } from './clip-draft.js';
import { StageSettings } from './StageSettings.js';
import { TemplateComposer } from './TemplateComposer.js';
import type { TemplateId } from '@kator/contracts';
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
  readonly onTabChange: (tab: RightPanelTab) => void;
  readonly reviewSlot?: ReactNode | undefined;
  readonly captionsSlot?: ReactNode | undefined;
  /** The transcript tab appears only when this is given. */
  readonly transcriptSlot?: ReactNode | undefined;
  /** Subtitles shown as a wide table rather than a side list. */
  readonly scriptTable?: boolean | undefined;
  readonly onScriptTableChange?: ((open: boolean) => void) | undefined;
  /** Previews a change while a control is held, without saving it. */
  readonly onDraft?: ((draft: WorkspaceDraft | null) => void) | undefined;
  /** Saves a project-level edit, such as the stage size, through the timeline's edit path. */
  readonly onSubmitEdit?: ((plan: PlannedEdit) => Promise<unknown>) | undefined;
  readonly editingDisabled?: boolean | undefined;
  readonly hasReviewableProposal?: boolean | undefined;
  /** Lists and chooses a video's audio track (Matroska files, ADR-M1-02). */
  readonly audioTracks?: AudioTrackApi | undefined;
}

const RIGHT_TABS: readonly TabItem<RightPanelTab>[] = [
  {
    id: 'inspector',
    label: 'Inspector',
    panelId: 'panel-inspector',
    icon: <SlidersIcon size={14} />,
  },
  {
    id: 'captions',
    label: 'Subtitles',
    panelId: 'panel-captions',
    icon: <CaptionsIcon size={14} />,
  },
  {
    id: 'transcript',
    label: 'Transcript',
    panelId: 'panel-transcript',
    icon: <FileTextIcon size={14} />,
  },
  { id: 'review', label: 'Review', panelId: 'panel-review', icon: <GitCompareIcon size={14} /> },
];

function formatMediaRate(numerator: number, denominator: number): string {
  if (!denominator) return '—';
  const fps = numerator / denominator;
  return `${Number.isInteger(fps) ? String(fps) : fps.toFixed(2)} fps`;
}

function formatKindLabel(kind: 'video' | 'audio' | 'image'): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function templateText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Memoized: the subtitle list redraws this panel during playback while the inspector is hidden. */
const InspectorBody = memo(function InspectorBody({
  project,
  activeSelectionContext,
  mediaSelection,
  timelineSelection,
  onSubmitEdit,
  onDraft,
  editingDisabled,
  audioTracks,
}: Pick<
  RightPanelProps,
  | 'project'
  | 'activeSelectionContext'
  | 'mediaSelection'
  | 'timelineSelection'
  | 'onSubmitEdit'
  | 'onDraft'
  | 'editingDisabled'
  | 'audioTracks'
>) {
  if (!project) {
    return (
      <EmptyState
        title="No project open"
        description="Clip and stage properties appear here once a project is loaded."
      />
    );
  }

  if (activeSelectionContext === 'timeline' && timelineSelection.length > 0) {
    const selectedClips = project.clips.filter((clip) => timelineSelection.includes(clip.id));
    if (selectedClips.length === 0) {
      return (
        <div className="kator-inspector-stack">
          <EmptyState
            title="Selection cleared"
            description="The previously selected timeline item is no longer present in this revision."
          />
        </div>
      );
    }
    if (selectedClips.length > 1) {
      const totalDurationSec = selectedClips.reduce(
        (sum, clip) => sum + rationalTimeToSeconds(clip.durationTime),
        0,
      );
      const trackCount = new Set(selectedClips.map((clip) => clip.trackId)).size;
      return (
        <div className="kator-inspector-stack">
          <div className="kator-section kator-section--divided kator-section--first">
            <span className="kator-section-label">Selection</span>
            <dl className="kator-kv-list">
              <dt>Clips</dt>
              <dd>{selectedClips.length} selected (mixed values)</dd>
              <dt>Tracks</dt>
              <dd className="kator-num">{trackCount}</dd>
              <dt>Total duration</dt>
              <dd className="kator-num">
                {formatTimecode(
                  secondsToRationalTime(
                    totalDurationSec,
                    project.fpsNumerator,
                    project.fpsDenominator,
                  ),
                )}
              </dd>
              <dt>Revision</dt>
              <dd className="kator-num">{project.revision}</dd>
            </dl>
          </div>
        </div>
      );
    }
    const clip = selectedClips[0]!;
    const clipMediaKind = project.media.find((item) => item.id === clip.mediaId)?.kind;
    const ClipIcon = clip.caption
      ? CaptionsIcon
      : clipMediaKind === 'audio'
        ? AudioWaveformIcon
        : clipMediaKind === 'image'
          ? ImageIcon
          : FilmIcon;
    const clipStartSec = rationalTimeToSeconds(clip.startTime);
    const clipDurationSec = Number(rationalTimeToSeconds(clip.durationTime).toFixed(3));
    const clipEndTime = secondsToRationalTime(
      clipStartSec + rationalTimeToSeconds(clip.durationTime),
      project.fpsNumerator,
      project.fpsDenominator,
      'round',
    );
    return (
      <div className="kator-inspector-stack">
        <div className="kator-inspector-header">
          <div className="kator-inspector-header__title">
            <ClipIcon size={16} />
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

        {onSubmitEdit && onDraft && !clip.template && !clip.caption ? (
          <ClipInspector
            key={clip.id}
            project={project}
            clip={clip}
            disabled={Boolean(editingDisabled)}
            onDraft={onDraft}
            onSubmitEdit={onSubmitEdit}
            audioTracks={audioTracks}
          />
        ) : null}

        <InspectorSection title="Timing">
          <dl className="kator-kv-list">
            <dt>Start</dt>
            <dd className="kator-num">{formatTimecode(clip.startTime)}</dd>
            <dt>End</dt>
            <dd className="kator-num">{formatTimecode(clipEndTime)}</dd>
            <dt>Duration</dt>
            <dd className="kator-num">{clipDurationSec} s</dd>
          </dl>
        </InspectorSection>

        {clip.template && onSubmitEdit ? (
          <InspectorSection title="Title">
            <TemplateComposer
              key={`${clip.id}:${JSON.stringify(clip.template.props ?? null)}`}
              project={project}
              clipId={clip.id}
              trackId={clip.trackId}
              frame={toFrames(clip.startTime, project)}
              initialTemplateId={clip.template.templateId as TemplateId}
              initialText={templateText(clip.template.props?.['text'])}
              initialSubtitle={templateText(clip.template.props?.['subtitle'])}
              initialAnchor={templateText(clip.template.props?.['anchor']) || undefined}
              initialDurationSeconds={clipDurationSec}
              submitLabel="Update title"
              onSubmitEdit={onSubmitEdit}
              disabled={editingDisabled || clip.locked}
            />
          </InspectorSection>
        ) : null}

        <InspectorSection title="Details" defaultOpen={false}>
          <dl className="kator-kv-list">
            <dt>Track</dt>
            <dd>{clip.trackId.toUpperCase()}</dd>
            <dt>Clip ID</dt>
            <dd title={clip.id}>{clip.id}</dd>
            <dt>Revision</dt>
            <dd>{project.revision}</dd>
          </dl>
        </InspectorSection>
      </div>
    );
  }

  if (activeSelectionContext === 'media' && mediaSelection.length > 0) {
    const selectedMedia = project.media.filter((item) => mediaSelection.includes(item.id));
    if (selectedMedia.length === 0) {
      return (
        <div className="kator-inspector-stack">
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
          <div className="kator-section kator-section--divided kator-section--first">
            <span className="kator-section-label">Selection</span>
            <dl className="kator-kv-list">
              <dt>Items</dt>
              <dd>{selectedMedia.length} media items (mixed values)</dd>
            </dl>
          </div>
        </div>
      );
    }
    const media = selectedMedia[0]!;
    const MediaKindIcon =
      media.kind === 'audio' ? AudioWaveformIcon : media.kind === 'image' ? ImageIcon : FilmIcon;
    return (
      <div className="kator-inspector-stack">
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

        <InspectorSection title="Properties">
          <dl className="kator-kv-list">
            <dt>Duration</dt>
            <dd className="kator-num">{media.durationSeconds.toFixed(2)}s</dd>
            <dt>Frame rate</dt>
            <dd className="kator-num">
              {formatMediaRate(media.timebaseNumerator, media.timebaseDenominator)}
            </dd>
            <dt>Type</dt>
            <dd>{formatKindLabel(media.kind)}</dd>
            <dt>Media ID</dt>
            <dd className="kator-num">{media.id}</dd>
          </dl>
        </InspectorSection>
      </div>
    );
  }

  return (
    <div className="kator-inspector-stack">
      <StageSettings project={project} onSubmitEdit={onSubmitEdit} disabled={editingDisabled} />
      <EmptyState
        title="Nothing selected"
        description="Select a clip to change its framing, covered areas and sound."
      />
    </div>
  );
});

/** Right-docked tabbed panel for the inspector, subtitles and proposal review. */
export const RightPanel = memo(function RightPanel({
  project,
  width,
  activeTab,
  activeSelectionContext,
  mediaSelection,
  timelineSelection,
  onTabChange,
  reviewSlot,
  captionsSlot,
  transcriptSlot,
  scriptTable,
  onScriptTableChange,
  onSubmitEdit,
  onDraft,
  editingDisabled,
  hasReviewableProposal,
  audioTracks,
}: RightPanelProps) {
  const available = transcriptSlot ? RIGHT_TABS : RIGHT_TABS.filter((t) => t.id !== 'transcript');
  const tabs: readonly TabItem<RightPanelTab>[] = hasReviewableProposal
    ? available.map((t) => (t.id === 'review' ? { ...t, dot: true } : t))
    : available;
  return (
    <aside
      className="kator-side-panel kator-side-panel--right"
      style={width !== undefined ? { width: `${width}px` } : undefined}
      aria-label="Inspector panel"
    >
      <div className="kator-right-panel__bar">
        <Tabs
          items={tabs}
          activeId={activeTab}
          onSelect={onTabChange}
          ariaLabel="Inspector, subtitles, transcript and review tabs"
        />
        {activeTab === 'captions' && project && onScriptTableChange ? (
          <ToggleButton
            variant="ghost"
            pressed={Boolean(scriptTable)}
            onPressedChange={onScriptTableChange}
            className="kator-right-panel__table"
            aria-label="Table"
            title={scriptTable ? 'Back to the side list' : 'Work on subtitles in a wide table'}
          >
            <ListIcon size={14} />
            <span>Table</span>
          </ToggleButton>
        ) : null}
      </div>

      <div
        id="panel-inspector"
        role="tabpanel"
        aria-labelledby="tab-inspector"
        className="kator-tabpanel"
        data-agent-confirm="Changes the selected clip or stage through the inspector"
        hidden={activeTab !== 'inspector'}
      >
        <InspectorBody
          project={project}
          activeSelectionContext={activeSelectionContext}
          mediaSelection={mediaSelection}
          timelineSelection={timelineSelection}
          onSubmitEdit={onSubmitEdit}
          onDraft={onDraft}
          editingDisabled={editingDisabled}
          audioTracks={audioTracks}
        />
      </div>

      <div
        id="panel-captions"
        role="tabpanel"
        aria-labelledby="tab-captions"
        className="kator-tabpanel"
        data-agent-confirm="Edits subtitle lines, timing, or styling"
        hidden={activeTab !== 'captions'}
      >
        {captionsSlot ?? (
          <EmptyState title="No project open" description="Open a project to write subtitles." />
        )}
      </div>

      {transcriptSlot ? (
        <div
          id="panel-transcript"
          role="tabpanel"
          aria-labelledby="tab-transcript"
          className="kator-tabpanel"
          data-agent-confirm="Edits transcript sources, cues, or subtitle output"
          hidden={activeTab !== 'transcript'}
        >
          {transcriptSlot}
        </div>
      ) : null}

      <div
        id="panel-review"
        role="tabpanel"
        aria-labelledby="tab-review"
        className="kator-tabpanel"
        data-agent-confirm="Approves, rejects, or restores project revisions"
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
