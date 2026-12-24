import { useState } from 'react';
import { SPEED_MAX, SPEED_MIN } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { Button, CheckField, InlineError, NumberField, Segmented } from '../ui/primitives.js';
import {
  clipFrames,
  planMoveClips,
  planSlip,
  toFrames,
  type EditPlan,
  type PlannedEdit,
} from './edit-planning.js';
import { InspectorSection } from './InspectorSection.js';
import { planSpeed, speedForDuration } from './ripple-planning.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

const SPEEDS = ['0.5', '1', '1.5', '2', '4'] as const;
const SPEED_RIPPLE_KEY = 'kator.inspector.speedRipple';

function readSpeedRipple(): boolean {
  try {
    return window.localStorage.getItem(SPEED_RIPPLE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/**
 * When a clip starts, which part of its source it plays, and how fast. Length changes the speed;
 * trimming on the timeline changes the length without it.
 */
export function TimingSection({
  project,
  clip,
  disabled,
  onSubmitEdit,
}: {
  readonly project: WorkspaceProjectView;
  readonly clip: TimelineClipView;
  readonly disabled: boolean;
  readonly onSubmitEdit: (plan: PlannedEdit) => Promise<unknown>;
}) {
  const { t } = useI18n();
  const [ripple, setRipple] = useState(readSpeedRipple);
  const [error, setError] = useState<string | null>(null);
  const percent = (clip.speed ?? 1) * 100;
  const seconds =
    (toFrames(clip.durationTime, project) * project.fpsDenominator) / project.fpsNumerator;

  const apply = (speed: number) => {
    const plan = planSpeed(project, clip.id, { speed, ripple });
    setError(plan.ok || plan.reason === 'No change.' ? null : plan.reason);
    if (plan.ok) void onSubmitEdit(plan);
  };
  const media = project.media.find((item) => item.id === clip.mediaId);
  const playable = media?.kind === 'video' || media?.kind === 'audio';
  const perSecond = project.fpsNumerator / project.fpsDenominator;
  const { start, sourceIn, sourceOut, sourceLength } = clipFrames(clip, project);
  const send = (plan: EditPlan) => {
    setError(plan.ok || plan.reason === 'No change.' ? null : plan.reason);
    if (plan.ok) void onSubmitEdit(plan);
  };

  return (
    <InspectorSection
      title={t('inspector.timing')}
      actions={
        playable ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || !clip.speed}
            title={t('inspector.timingReset')}
            onClick={() => apply(1)}
          >
            {t('common.reset')}
          </Button>
        ) : undefined
      }
    >
      <div className="kator-field-pair">
        <NumberField
          label={t('inspector.startLabel')}
          ariaLabel={t('inspector.startAria')}
          value={start / perSecond}
          digits={2}
          min={0}
          step={0.1}
          unit="s"
          disabled={disabled}
          onCommit={(value) =>
            send(planMoveClips(project, clip.id, [clip.id], Math.round(value * perSecond) - start))
          }
        />
        {playable && sourceLength ? (
          <NumberField
            label={t('inspector.sourceLabel')}
            ariaLabel={t('inspector.sourceAria')}
            value={sourceIn / perSecond}
            digits={2}
            min={0}
            max={Math.max(0, (sourceLength - (sourceOut - sourceIn)) / perSecond)}
            step={0.1}
            unit="s"
            disabled={disabled}
            onCommit={(value) =>
              send(planSlip(project, clip.id, Math.round(value * perSecond) - sourceIn))
            }
          />
        ) : null}
      </div>
      {playable && sourceLength ? (
        <div
          className="kator-source-part"
          role="img"
          aria-label={t('inspector.sourcePart', {
            from: (sourceIn / perSecond).toFixed(1),
            to: (sourceOut / perSecond).toFixed(1),
            length: (sourceLength / perSecond).toFixed(1),
          })}
          title={t('inspector.sourcePart', {
            from: (sourceIn / perSecond).toFixed(1),
            to: (sourceOut / perSecond).toFixed(1),
            length: (sourceLength / perSecond).toFixed(1),
          })}
        >
          <span
            style={{
              left: `${String((sourceIn / sourceLength) * 100)}%`,
              width: `${String((Math.min(sourceLength, sourceOut) - sourceIn) * (100 / sourceLength))}%`,
            }}
          />
        </div>
      ) : null}
      {playable ? (
        <>
          <Segmented
            ariaLabel={t('inspector.speedPresets')}
            value={SPEEDS.find((speed) => Number(speed) === (clip.speed ?? 1)) ?? null}
            disabled={disabled}
            options={SPEEDS.map((speed) => ({ value: speed, label: `${speed}×` }))}
            onChange={(speed) => apply(Number(speed))}
          />
          <div className="kator-field-pair">
            <NumberField
              label={t('inspector.speedLabel')}
              ariaLabel={t('inspector.speedAria')}
              value={percent}
              digits={Number.isInteger(Number(percent.toFixed(2))) ? 0 : 2}
              min={SPEED_MIN * 100}
              max={SPEED_MAX * 100}
              step={5}
              unit="%"
              disabled={disabled}
              onCommit={(value) => apply(value / 100)}
            />
            <NumberField
              label={t('inspector.durationLabel')}
              ariaLabel={t('inspector.durationAria')}
              value={seconds}
              digits={2}
              min={project.fpsDenominator / project.fpsNumerator}
              step={0.1}
              unit="s"
              disabled={disabled}
              onCommit={(value) => {
                const frames = Math.max(
                  1,
                  Math.round((value * project.fpsNumerator) / project.fpsDenominator),
                );
                apply(speedForDuration(project, clip, frames));
              }}
            />
          </div>
          <CheckField
            label={t('inspector.speedRipple')}
            checked={ripple}
            disabled={disabled}
            onChange={(on) => {
              setRipple(on);
              setError(null);
              try {
                window.localStorage.setItem(SPEED_RIPPLE_KEY, on ? 'on' : 'off');
              } catch {
                // The choice still applies to this clip.
              }
            }}
          />
        </>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
    </InspectorSection>
  );
}
