import { memo, type ReactNode } from 'react';
import {
  TEMPLATE_MOTIONS,
  rationalTimeToSeconds,
  secondsToRationalTime,
  type FreeTitleProps,
  type TitleTemplateId,
} from '@kator/core';
import { useI18n, type MessageKey } from '../i18n/index.js';
import {
  AlertTriangleIcon,
  AudioWaveformIcon,
  CaptionsIcon,
  CloseIcon,
  FilmIcon,
  ImageIcon,
  ListIcon,
  LockIcon,
  ShapesIcon,
  StackIcon,
} from '../ui/icons.js';
import {
  Button,
  EmptyState,
  IconButton,
  PanelHeader,
  StatusBadge,
  ToggleButton,
} from '../ui/primitives.js';
import type { PlannedEdit } from './edit-planning.js';
import { toFrames } from './edit-planning.js';
import type { AudioTrackApi } from './AudioTrackSection.js';
import { AlignControls } from './AlignControls.js';
import { alignableClips } from './align-planning.js';
import { GroupSection } from './GroupSection.js';
import { FadeSection } from './LookSections.js';
import { playsSound, SharedVolumeSection } from './SharedVolumeSection.js';
import { ClipInspector } from './ClipInspector.js';
import { InspectorSection } from './InspectorSection.js';
import type { KeyframeTools } from './KeyframeControls.js';
import type { WorkspaceDraft } from './clip-draft.js';
import { StageSettings } from './StageSettings.js';
import { TransitionSection } from './TransitionSection.js';
import { TemplateComposer } from './TemplateComposer.js';
import { MotionComposer, type MotionComposerProps } from './MotionComposer.js';
import type { SubmitEditOptions } from './optimistic-edit.js';
import { DrawnShapeSection } from './DrawnShapeSection.js';
import { isDrawnShape } from './drawn-shape-planning.js';
import { isSheet } from './picture-layout.js';
import type { EditIntent } from './shortcuts.js';
import { TitleSections } from './TitleSections.js';
import {
  formatTimecode,
  type RightPanelTab,
  type SelectionContext,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';

export interface RightPanelProps {
  readonly project: WorkspaceProjectView | null;
  readonly width?: number | undefined;
  readonly activeTab: RightPanelTab;
  readonly activeSelectionContext: SelectionContext;
  readonly mediaSelection: readonly string[];
  readonly timelineSelection: readonly string[];
  readonly reviewSlot?: ReactNode | undefined;
  readonly captionsSlot?: ReactNode | undefined;
  /** The transcript panel appears only when this is given. */
  readonly transcriptSlot?: ReactNode | undefined;
  /** The standalone Khmer voice panel appears only when this is given. */
  readonly voiceSlot?: ReactNode | undefined;
  /** Subtitles shown as a wide table rather than a side list. */
  readonly scriptTable?: boolean | undefined;
  readonly onScriptTableChange?: ((open: boolean) => void) | undefined;
  /** Previews a change while a control is held, without saving it. */
  readonly onDraft?: ((draft: WorkspaceDraft | null) => void) | undefined;
  /** Saves a project-level edit, such as the stage size, through the timeline's edit path. */
  readonly onSubmitEdit?:
    ((plan: PlannedEdit, options?: SubmitEditOptions) => Promise<unknown>) | undefined;
  /** Plans and bakes an edited motion sequence through the same revision-checked path. */
  readonly onSubmitMotionSequence?: MotionComposerProps['onSubmitMotionSequence'] | undefined;
  /** Requests an edit of the selection as a whole, such as grouping it. */
  readonly onEditIntent?: ((intent: EditIntent) => void) | undefined;
  readonly onOpenGroup?: ((groupId: string) => void) | undefined;
  readonly editingDisabled?: boolean | undefined;
  /** Leaves an opened panel for what was shown before it. */
  readonly onClosePanel?: (() => void) | undefined;
  /** Lists and chooses a video's audio track (Matroska files, ADR-M1-02). */
  readonly audioTracks?: AudioTrackApi | undefined;
  /** Shows the keyframe buttons. Clips with keyframes are given as they are at the playhead. */
  readonly keyframeTools?: KeyframeTools | undefined;
}

const PANEL_TITLE_KEYS = {
  inspector: 'right.tab.inspector',
  captions: 'right.tab.captions',
  transcript: 'right.tab.transcript',
  voice: 'right.tab.voice',
  review: 'header.history',
} as const satisfies Record<RightPanelTab, MessageKey>;

function formatMediaRate(numerator: number, denominator: number, fpsTemplate: string): string {
  if (!denominator) return '—';
  const fps = numerator / denominator;
  return fpsTemplate.replace('{fps}', Number.isInteger(fps) ? String(fps) : fps.toFixed(2));
}

function templateText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The look of a free-text title, for its form. */
function freeTitleStyle(
  template: TimelineClipView['template'],
): Partial<FreeTitleProps> | undefined {
  if (template?.templateId !== 'free_text') return undefined;
  const { text: _text, motion: _motion, ...style } = template.props ?? {};
  return style as Partial<FreeTitleProps>;
}

/** Memoized: the subtitle list redraws this panel during playback while the inspector is hidden. */
const InspectorBody = memo(function InspectorBody({
  project,
  activeSelectionContext,
  mediaSelection,
  timelineSelection,
  onSubmitEdit,
  onSubmitMotionSequence,
  onDraft,
  onEditIntent,
  onOpenGroup,
  editingDisabled,
  audioTracks,
  keyframeTools,
}: Pick<
  RightPanelProps,
  | 'project'
  | 'activeSelectionContext'
  | 'mediaSelection'
  | 'timelineSelection'
  | 'onSubmitEdit'
  | 'onSubmitMotionSequence'
  | 'onDraft'
  | 'onEditIntent'
  | 'onOpenGroup'
  | 'editingDisabled'
  | 'audioTracks'
  | 'keyframeTools'
>) {
  const { t } = useI18n();
  if (!project) {
    return <EmptyState title={t('right.noProject')} description={t('right.noProjectDesc')} />;
  }

  if (activeSelectionContext === 'timeline' && timelineSelection.length > 0) {
    const selectedClips = project.clips.filter((clip) => timelineSelection.includes(clip.id));
    if (selectedClips.length === 0) {
      return (
        <div className="kator-inspector-stack">
          <EmptyState
            title={t('right.selectionCleared')}
            description={t('right.selectionClearedDesc')}
          />
        </div>
      );
    }
    if (selectedClips.length > 1) {
      const totalDurationSec = selectedClips.reduce(
        (sum, clip) => sum + rationalTimeToSeconds(clip.durationTime),
        0,
      );
      const fading = selectedClips.filter((clip) => !clip.caption && !clip.template);
      const sounding = selectedClips.filter((clip) => playsSound(project, clip));
      const pictures = alignableClips(project, timelineSelection);
      const trackCount = new Set(selectedClips.map((clip) => clip.trackId)).size;
      return (
        <div className="kator-inspector-stack">
          <div className="kator-section kator-section--divided kator-section--first">
            <span className="kator-section-label">{t('right.selection')}</span>
            <dl className="kator-kv-list">
              <dt>{t('right.clips')}</dt>
              <dd>{t('right.selectedMixed', { count: selectedClips.length })}</dd>
              <dt>{t('right.tracks')}</dt>
              <dd className="kator-num">{trackCount}</dd>
              <dt>{t('right.totalDuration')}</dt>
              <dd className="kator-num">
                {formatTimecode(
                  secondsToRationalTime(
                    totalDurationSec,
                    project.fpsNumerator,
                    project.fpsDenominator,
                  ),
                )}
              </dd>
              <dt>{t('right.revision')}</dt>
              <dd className="kator-num">{project.revision}</dd>
            </dl>
            {onEditIntent && !project.inside ? (
              <div className="kator-group-actions">
                <Button
                  size="sm"
                  disabled={Boolean(editingDisabled)}
                  title={`${t('group.make')} (Ctrl+G)`}
                  onClick={() => onEditIntent({ kind: 'group' })}
                >
                  <StackIcon size={16} />
                  {t('group.make')}
                </Button>
              </div>
            ) : null}
          </div>
          {onSubmitEdit && pictures.length > 0 ? (
            <InspectorSection title={t('inspector.align')}>
              <AlignControls
                project={project}
                clipIds={pictures.map((clip) => clip.id)}
                disabled={Boolean(editingDisabled) || pictures.some((clip) => clip.locked)}
                onAlign={(plan) => void onSubmitEdit(plan)}
              />
            </InspectorSection>
          ) : null}
          {onSubmitEdit && fading.length > 0 ? (
            <FadeSection
              clips={fading}
              disabled={Boolean(editingDisabled) || fading.some((clip) => clip.locked)}
              onSend={(plan) => {
                if (plan.ok) void onSubmitEdit(plan);
              }}
            />
          ) : null}
          {onSubmitEdit && sounding.length > 0 ? (
            <SharedVolumeSection
              key={sounding.map((clip) => clip.id).join(',')}
              clips={sounding}
              disabled={Boolean(editingDisabled) || sounding.some((clip) => clip.locked)}
              onSend={(plan) => {
                if (plan.ok) void onSubmitEdit(plan);
              }}
            />
          ) : null}
        </div>
      );
    }
    const clip = selectedClips[0]!;
    const clipMediaKind = project.media.find((item) => item.id === clip.mediaId)?.kind;
    const ClipIcon = clip.caption
      ? CaptionsIcon
      : clipMediaKind === 'audio' ||
          project.tracks.find((track) => track.id === clip.trackId)?.kind === 'audio'
        ? AudioWaveformIcon
        : clipMediaKind === 'image'
          ? ImageIcon
          : isDrawnShape(clip)
            ? ShapesIcon
            : clip.group
              ? StackIcon
              : FilmIcon;
    const clipStartSec = rationalTimeToSeconds(clip.startTime);
    const clipDurationSec = Number(rationalTimeToSeconds(clip.durationTime).toFixed(3));
    const clipEndTime = secondsToRationalTime(
      clipStartSec + rationalTimeToSeconds(clip.durationTime),
      project.fpsNumerator,
      project.fpsDenominator,
      'round',
    );
    const editable = onSubmitEdit && onDraft && !isSheet(clip) && !clip.caption;
    return (
      <div className="kator-inspector-stack">
        <div className="kator-inspector-header">
          <div className="kator-inspector-header__title">
            <ClipIcon size={16} />
            <strong>{clip.label}</strong>
          </div>
          <div className="kator-inspector-header__badges">
            {clip.locked ? (
              <StatusBadge tone="warning" icon={<LockIcon size={12} />} label={t('right.locked')} />
            ) : null}
            {clip.missing ? (
              <StatusBadge
                tone="danger"
                icon={<AlertTriangleIcon size={12} />}
                label={t('right.missingMedia')}
              />
            ) : null}
          </div>
        </div>

        {clip.motion && onSubmitMotionSequence ? (
          <InspectorSection title={t('right.motionSection')}>
            <MotionComposer
              key={`motion-${project.projectId}:${clip.id}`}
              project={project}
              initialSequenceId={clip.motion.sequenceId}
              initialMoves={clip.motion.sequence.moves}
              startSeconds={clipStartSec}
              trackId={clip.trackId}
              submitLabel={t('right.updateMotion')}
              onSubmitMotionSequence={onSubmitMotionSequence}
              disabled={Boolean(editingDisabled) || clip.locked}
            />
          </InspectorSection>
        ) : null}

        {editable ? (
          <ClipInspector
            key={`${project.projectId}:${clip.id}`}
            project={project}
            clip={clip}
            disabled={Boolean(editingDisabled)}
            onDraft={onDraft}
            onSubmitEdit={onSubmitEdit}
            audioTracks={audioTracks}
            keyframeTools={keyframeTools}
          />
        ) : null}

        {clip.group && onSubmitEdit ? (
          <GroupSection
            key={`group-${project.projectId}:${clip.id}`}
            clip={clip}
            disabled={Boolean(editingDisabled) || clip.locked}
            onSubmitEdit={onSubmitEdit}
            onEditIntent={onEditIntent}
            onOpen={onOpenGroup}
          />
        ) : null}

        {clip.group && project && onSubmitEdit ? (
          <TransitionSection
            key={`transition-${clip.id}`}
            project={keyframeTools?.saved ?? project}
            clip={clip}
            disabled={Boolean(editingDisabled) || clip.locked}
            onSend={(plan) => {
              if (plan.ok) void onSubmitEdit(plan);
            }}
          />
        ) : null}

        {editable ? null : (
          <InspectorSection title={t('right.timing')}>
            <dl className="kator-kv-list">
              <dt>{t('right.start')}</dt>
              <dd className="kator-num">{formatTimecode(clip.startTime)}</dd>
              <dt>{t('right.end')}</dt>
              <dd className="kator-num">{formatTimecode(clipEndTime)}</dd>
              <dt>{t('right.duration')}</dt>
              <dd className="kator-num">{t('right.secondsShort', { value: clipDurationSec })}</dd>
            </dl>
          </InspectorSection>
        )}

        {isDrawnShape(clip) && onSubmitEdit && onDraft ? (
          <DrawnShapeSection
            key={`shape-${clip.id}`}
            project={project}
            clip={clip}
            disabled={Boolean(editingDisabled) || clip.locked}
            onSubmitEdit={onSubmitEdit}
            onDraft={onDraft}
          />
        ) : clip.template && onSubmitEdit ? (
          <InspectorSection title={t('right.titleSection')}>
            <TemplateComposer
              key={`${project.projectId}:${clip.id}`}
              project={project}
              clipId={clip.id}
              trackId={clip.trackId}
              frame={toFrames(clip.startTime, project)}
              initialTemplateId={clip.template.templateId as TitleTemplateId}
              initialText={templateText(clip.template.props?.['text'])}
              initialSubtitle={templateText(clip.template.props?.['subtitle'])}
              initialAnchor={templateText(clip.template.props?.['anchor']) || undefined}
              initialMotion={TEMPLATE_MOTIONS.find(
                (item) => item === clip.template?.props?.['motion'],
              )}
              initialStyle={freeTitleStyle(clip.template)}
              initialDurationSeconds={clipDurationSec}
              submitLabel={t('right.updateTitle')}
              onSubmitEdit={onSubmitEdit}
              disabled={editingDisabled || clip.locked}
            />
          </InspectorSection>
        ) : null}

        {isSheet(clip) && onSubmitEdit && onDraft ? (
          <TitleSections
            key={`settings-${project.projectId}:${clip.id}`}
            project={project}
            clip={clip}
            disabled={Boolean(editingDisabled) || clip.locked}
            onDraft={onDraft}
            onSubmitEdit={onSubmitEdit}
            keyframeTools={keyframeTools}
          />
        ) : null}

        {clip.group && onSubmitEdit ? (
          <FadeSection
            clips={[clip]}
            disabled={Boolean(editingDisabled) || clip.locked}
            onSend={(plan) => {
              if (plan.ok) void onSubmitEdit(plan);
            }}
          />
        ) : null}

        <InspectorSection title={t('right.details')} defaultOpen={false}>
          <dl className="kator-kv-list">
            <dt>{t('right.track')}</dt>
            <dd>{clip.trackId.toUpperCase()}</dd>
            <dt>{t('right.clipId')}</dt>
            <dd title={clip.id}>{clip.id}</dd>
            <dt>{t('right.revision')}</dt>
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
            title={t('right.selectionCleared')}
            description={t('right.selectionClearedMediaDesc')}
          />
        </div>
      );
    }
    if (selectedMedia.length > 1) {
      return (
        <div className="kator-inspector-stack">
          <div className="kator-section kator-section--divided kator-section--first">
            <span className="kator-section-label">{t('right.selection')}</span>
            <dl className="kator-kv-list">
              <dt>{t('right.items')}</dt>
              <dd>{t('right.mediaSelectedMixed', { count: selectedMedia.length })}</dd>
            </dl>
          </div>
        </div>
      );
    }
    const media = selectedMedia[0]!;
    const MediaKindIcon =
      media.kind === 'audio' ? AudioWaveformIcon : media.kind === 'image' ? ImageIcon : FilmIcon;
    const kindLabel =
      media.kind === 'audio'
        ? t('right.kind.audio')
        : media.kind === 'image'
          ? t('right.kind.image')
          : t('right.kind.video');
    const mediaStatusLabel =
      media.status === 'ready'
        ? t('right.ready')
        : media.status === 'missing'
          ? t('media.status.missing')
          : t('media.status.unreadable');
    return (
      <div className="kator-inspector-stack">
        <div className="kator-inspector-header">
          <div className="kator-inspector-header__title">
            <MediaKindIcon size={16} />
            <strong>{media.name}</strong>
          </div>
          <StatusBadge
            tone={media.status === 'ready' ? 'success' : 'danger'}
            label={mediaStatusLabel}
          />
        </div>

        <InspectorSection title={t('right.properties')}>
          <dl className="kator-kv-list">
            <dt>{t('right.duration')}</dt>
            <dd className="kator-num">{media.durationSeconds.toFixed(2)}s</dd>
            <dt>{t('right.fps')}</dt>
            <dd className="kator-num">
              {formatMediaRate(
                media.timebaseNumerator,
                media.timebaseDenominator,
                t('header.fpsValue'),
              )}
            </dd>
            <dt>{t('right.type')}</dt>
            <dd>{kindLabel}</dd>
            <dt>{t('right.mediaId')}</dt>
            <dd className="kator-num">{media.id}</dd>
          </dl>
        </InspectorSection>
      </div>
    );
  }

  return (
    <div className="kator-inspector-stack">
      <StageSettings
        key={project.projectId}
        project={project}
        onSubmitEdit={onSubmitEdit}
        disabled={editingDisabled}
      />
      <EmptyState title={t('right.nothingSelected')} description={t('right.nothingSelectedDesc')} />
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
  reviewSlot,
  captionsSlot,
  transcriptSlot,
  voiceSlot,
  scriptTable,
  onScriptTableChange,
  onSubmitEdit,
  onSubmitMotionSequence,
  onDraft,
  onEditIntent,
  onOpenGroup,
  editingDisabled,
  onClosePanel,
  audioTracks,
  keyframeTools,
}: RightPanelProps) {
  const { t } = useI18n();
  const closeLabel = activeTab === 'review' ? t('header.historyClose') : t('right.closePanel');
  return (
    <aside
      className="kator-side-panel kator-side-panel--right"
      style={width !== undefined ? { width: `${width}px` } : undefined}
      aria-label={t('right.panelAria')}
    >
      <PanelHeader
        title={t(PANEL_TITLE_KEYS[activeTab])}
        actions={
          activeTab === 'inspector' ? undefined : (
            <>
              {activeTab === 'captions' && project && onScriptTableChange ? (
                <ToggleButton
                  variant="ghost"
                  pressed={Boolean(scriptTable)}
                  onPressedChange={onScriptTableChange}
                  aria-label={t('right.wideTable')}
                  title={scriptTable ? t('right.tableBackToList') : t('right.tableOpenWide')}
                >
                  <ListIcon size={16} />
                  <span>{t('right.wideTable')}</span>
                </ToggleButton>
              ) : null}
              <IconButton aria-label={closeLabel} title={closeLabel} onClick={onClosePanel}>
                <CloseIcon size={16} />
              </IconButton>
            </>
          )
        }
      />

      <div
        id="panel-inspector"
        role="region"
        aria-label={t(PANEL_TITLE_KEYS.inspector)}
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
          onSubmitMotionSequence={onSubmitMotionSequence}
          onDraft={onDraft}
          onEditIntent={onEditIntent}
          onOpenGroup={onOpenGroup}
          editingDisabled={editingDisabled}
          audioTracks={audioTracks}
          keyframeTools={keyframeTools}
        />
      </div>

      <div
        id="panel-captions"
        role="region"
        aria-label={t(PANEL_TITLE_KEYS.captions)}
        className="kator-tabpanel"
        data-agent-confirm="Edits subtitle lines, timing, or styling"
        hidden={activeTab !== 'captions'}
      >
        {captionsSlot ?? (
          <EmptyState title={t('right.noProject')} description={t('right.captionsEmptyDesc')} />
        )}
      </div>

      {transcriptSlot ? (
        <div
          id="panel-transcript"
          role="region"
          aria-label={t(PANEL_TITLE_KEYS.transcript)}
          className="kator-tabpanel"
          data-agent-confirm="Edits transcript sources, cues, or subtitle output"
          hidden={activeTab !== 'transcript'}
        >
          {transcriptSlot}
        </div>
      ) : null}

      {voiceSlot ? (
        <div
          id="panel-voice"
          role="region"
          aria-label={t(PANEL_TITLE_KEYS.voice)}
          className="kator-tabpanel"
          hidden={activeTab !== 'voice'}
        >
          {voiceSlot}
        </div>
      ) : null}

      <div
        id="panel-review"
        role="region"
        aria-label={t('header.history')}
        className="kator-tabpanel"
        data-agent-confirm="Approves, rejects, or restores project revisions"
        hidden={activeTab !== 'review'}
      >
        {reviewSlot ?? (
          <EmptyState title={t('review.emptyTitle')} description={t('review.emptyDesc')} />
        )}
      </div>
    </aside>
  );
});
