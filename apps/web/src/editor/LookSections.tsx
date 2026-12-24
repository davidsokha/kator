import { useState } from 'react';
import type { ClipLook } from '@kator/contracts';
import { DEFAULT_LOOK, FADE_MAX_MS } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { FlipHorizontalIcon, FlipVerticalIcon, RotateIcon } from '../ui/icons.js';
import { Button, IconButton, NumberField, RangeField } from '../ui/primitives.js';
import type { WorkspaceDraft } from './clip-draft.js';
import type { EditPlan } from './edit-planning.js';
import { InspectorSection } from './InspectorSection.js';
import { planFades, planLook, planTurn } from './look-planning.js';
import type { TimelineClipView } from './workspace-store.js';

const SLIDERS = [
  ['opacity', 'inspector.opacity', 0, '%'],
  ['brightness', 'inspector.brightness', -100, ''],
  ['contrast', 'inspector.contrast', -100, ''],
  ['saturation', 'inspector.saturation', -100, ''],
] as const;

interface SectionProps {
  readonly clip: TimelineClipView;
  readonly disabled: boolean;
  readonly onSend: (plan: EditPlan) => void;
}

/** Turning, opacity and basic colour of a picture. */
export function LookSection({
  clip,
  disabled,
  onSend,
  onDraft,
}: SectionProps & { readonly onDraft: (draft: WorkspaceDraft | null) => void }) {
  const { t } = useI18n();
  const look = clip.look ?? DEFAULT_LOOK;
  const withValue = (key: (typeof SLIDERS)[number][0], value: number): ClipLook => ({
    ...look,
    [key]: value,
  });
  return (
    <InspectorSection
      title={t('inspector.look')}
      actions={
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || !clip.look}
          onClick={() => onSend(planLook(clip.id, null))}
        >
          {t('common.reset')}
        </Button>
      }
    >
      <div className="kator-look-turns" role="group" aria-label={t('inspector.turn')}>
        {(
          [
            ['clockwise', 'inspector.rotate', RotateIcon],
            ['flipX', 'inspector.flipX', FlipHorizontalIcon],
            ['flipY', 'inspector.flipY', FlipVerticalIcon],
          ] as const
        ).map(([turn, label, Icon]) => (
          <IconButton
            key={turn}
            size="sm"
            variant="secondary"
            disabled={disabled}
            aria-label={t(label)}
            title={t(label)}
            onClick={() => onSend(planTurn(clip, turn))}
          >
            <Icon size={16} />
          </IconButton>
        ))}
      </div>
      {SLIDERS.map(([key, label, min, unit]) => (
        <RangeField
          key={key}
          label={t(label)}
          value={look[key]}
          min={min}
          max={100}
          step={1}
          unit={unit}
          disabled={disabled}
          onChange={(value) =>
            onDraft({ kind: 'clip', clipId: clip.id, look: withValue(key, value) })
          }
          onCommit={(value) => onSend(planLook(clip.id, withValue(key, value)))}
        />
      ))}
    </InspectorSection>
  );
}

/** Fade in and fade out of one or more clips, in seconds. */
export function FadeSection({
  clips,
  disabled,
  onSend,
  onDissolve,
}: Omit<SectionProps, 'clip'> & {
  readonly clips: readonly TimelineClipView[];
  /** Starts a dissolve from the clip before; returns why when it cannot be done. */
  readonly onDissolve?: (() => string | null) | undefined;
}) {
  const { t } = useI18n();
  const valueOf = (clip: TimelineClipView | undefined, key: 'inMs' | 'outMs') =>
    clip?.fades?.[key] ?? 0;
  const [refusal, setRefusal] = useState<string | null>(null);
  const mixed = clips.some((clip) =>
    (['inMs', 'outMs'] as const).some((key) => valueOf(clip, key) !== valueOf(clips[0], key)),
  );
  return (
    <InspectorSection title={t('inspector.fades')}>
      <div className="kator-field-pair">
        {(
          [
            ['inMs', 'inspector.fadeIn', 'inspector.fadeInAria'],
            ['outMs', 'inspector.fadeOut', 'inspector.fadeOutAria'],
          ] as const
        ).map(([key, label, aria]) => (
          <NumberField
            key={key}
            label={t(label)}
            ariaLabel={t(aria)}
            value={valueOf(clips[0], key) / 1000}
            digits={2}
            min={0}
            max={FADE_MAX_MS / 1000}
            step={0.1}
            unit="s"
            disabled={disabled}
            onCommit={(value) => onSend(planFades(clips, { [key]: value * 1000 }))}
          />
        ))}
      </div>
      {mixed ? <p className="kator-inspector-hint">{t('inspector.fadesMixed')}</p> : null}
      {onDissolve ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled}
          onClick={() => setRefusal(onDissolve())}
        >
          {t('timeline.ctx.dissolve')}
        </Button>
      ) : null}
      {refusal ? (
        <p className="kator-inspector-hint" role="alert">
          {refusal}
        </p>
      ) : null}
    </InspectorSection>
  );
}
