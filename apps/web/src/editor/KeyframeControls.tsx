import type { KeyframeEase, RationalTime } from '@kator/contracts';
import { secondsToRationalTime } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { ChevronLeftIcon, ChevronRightIcon, KeyframeIcon } from '../ui/icons.js';
import { Button, IconButton, Select, ToggleButton } from '../ui/primitives.js';
import type { EditPlan } from './edit-planning.js';
import {
  keyframeState,
  planClearKeyframes,
  planKeyframeEase,
  planToggleKeyframe,
  type KeyframeGroup,
} from './keyframe-view.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

/** What the keyframe buttons need from the editor. */
export interface KeyframeTools {
  /** The project without what its keyframes say at the playhead. */
  readonly saved: WorkspaceProjectView | null;
  /** The playhead, for a clip that has keyframes; null for others, which need not follow it. */
  readonly playhead: RationalTime | null;
  readonly readPlayhead: () => RationalTime;
  readonly onSeek: (time: RationalTime) => void;
  readonly isPlaying: boolean;
}

const EASES = [
  ['smooth', 'keyframes.ease.smooth'],
  ['linear', 'keyframes.ease.linear'],
  ['in', 'keyframes.ease.in'],
  ['out', 'keyframes.ease.out'],
  ['hold', 'keyframes.ease.hold'],
] as const satisfies readonly (readonly [KeyframeEase, string])[];

const GROUP_LABELS = {
  motion: 'inspector.position',
  opacity: 'inspector.opacity',
  volume: 'inspector.volume',
  shape: 'mask.title',
} as const satisfies Record<KeyframeGroup, string>;

/** Adds, removes and steps through the keyframes of one group of settings. */
export function KeyframeControls({
  project,
  clip,
  group,
  tools,
  disabled,
  onSend,
}: {
  readonly project: WorkspaceProjectView;
  /** As it is at the playhead. */
  readonly clip: TimelineClipView;
  readonly group: KeyframeGroup;
  readonly tools: KeyframeTools | undefined;
  readonly disabled: boolean;
  readonly onSend: (plan: EditPlan) => void;
}) {
  const { t } = useI18n();
  if (!tools) return null;
  const setting = t(GROUP_LABELS[group]);
  const time = tools.playhead ?? tools.readPlayhead();
  const { any, here, before, after, secondsOf } = keyframeState(project, clip, group, time);
  const off = disabled || tools.isPlaying;
  const seek = (atMs: number) =>
    tools.onSeek(
      secondsToRationalTime(secondsOf(atMs), project.fpsNumerator, project.fpsDenominator, 'round'),
    );
  const toggle = () =>
    onSend(planToggleKeyframe(project, clip, group, tools.playhead ?? tools.readPlayhead()));
  if (!any) {
    return (
      <Button
        size="sm"
        variant="ghost"
        className="kator-keyframes__add"
        aria-label={t('keyframes.addAria', { setting })}
        title={t('keyframes.addHint')}
        disabled={off}
        onClick={toggle}
      >
        <KeyframeIcon size={14} />
        <span>{t('keyframes.add')}</span>
      </Button>
    );
  }
  return (
    <div
      className="kator-keyframes"
      role="group"
      aria-label={t('keyframes.groupAria', { setting })}
    >
      <IconButton
        aria-label={t('keyframes.previousAria', { setting })}
        title={t('keyframes.previous')}
        disabled={!before}
        onClick={() => before && seek(before.atMs)}
      >
        <ChevronLeftIcon size={14} />
      </IconButton>
      <ToggleButton
        variant="ghost"
        className="kator-btn--icon"
        pressed={here !== null}
        aria-label={t('keyframes.hereAria', { setting })}
        title={t(here ? 'keyframes.remove' : 'keyframes.add')}
        disabled={off}
        onPressedChange={toggle}
      >
        <KeyframeIcon size={14} filled={here !== null} />
      </ToggleButton>
      <IconButton
        aria-label={t('keyframes.nextAria', { setting })}
        title={t('keyframes.next')}
        disabled={!after}
        onClick={() => after && seek(after.atMs)}
      >
        <ChevronRightIcon size={14} />
      </IconButton>
      {here && after ? (
        <Select
          size="sm"
          ariaLabel={t('keyframes.easeAria', { setting })}
          value={here.ease ?? 'smooth'}
          disabled={off}
          options={EASES.map(([value, label]) => ({ value, label: t(label) }))}
          onChange={(ease) => onSend(planKeyframeEase(clip, here, ease))}
        />
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        className="kator-keyframes__clear"
        aria-label={t('keyframes.clearAria', { setting })}
        disabled={off}
        onClick={() => onSend(planClearKeyframes(clip, group))}
      >
        {t('keyframes.clear')}
      </Button>
    </div>
  );
}
