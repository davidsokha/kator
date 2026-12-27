import { type ReactNode } from 'react';
import type { ClipBlend, ClipLook } from '@kator/contracts';
import { CLIP_BLENDS, DEFAULT_LOOK, FADE_MAX_MS } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { FlipHorizontalIcon, FlipVerticalIcon, RotateIcon } from '../ui/icons.js';
import { Button, IconButton, NumberField, RangeField, Select } from '../ui/primitives.js';
import type { WorkspaceDraft } from './clip-draft.js';
import type { EditPlan } from './edit-planning.js';
import { InspectorSection } from './InspectorSection.js';
import { planBlend, planFades, planLook, planTurn } from './look-planning.js';
import { blendCommands } from './transition-planning.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

const APPEARANCE = [['opacity', 'inspector.opacity', 0, '%']] as const;
const COLOR = [
  ['brightness', 'inspector.brightness', -100, ''],
  ['contrast', 'inspector.contrast', -100, ''],
  ['saturation', 'inspector.saturation', -100, ''],
] as const;

interface SectionProps {
  readonly clip: TimelineClipView;
  readonly disabled: boolean;
  readonly onSend: (plan: EditPlan) => void;
}

/** Quarter turns and flips of the picture as it is shown. */
export function TurnButtons({ clip, disabled, onSend }: SectionProps) {
  const { t } = useI18n();
  return (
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
  );
}

/** How see-through a picture is and how it blends, or its basic colours. */
export function LookSection({
  project,
  clip,
  disabled,
  onSend,
  onDraft,
  part,
  children,
}: SectionProps & {
  /** As saved, without what keyframes make of it now. */
  readonly project: WorkspaceProjectView;
  /** Shown under the sliders. */
  readonly children?: ReactNode;
  readonly onDraft: (draft: WorkspaceDraft | null) => void;
  readonly part: 'appearance' | 'color';
}) {
  const sliders = part === 'color' ? COLOR : APPEARANCE;
  const { t } = useI18n();
  const look = clip.look ?? DEFAULT_LOOK;
  const blended = part === 'appearance' && Boolean(clip.blend);
  const changed = blended || sliders.some(([key]) => look[key] !== DEFAULT_LOOK[key]);
  // Only this section's settings; turning belongs to the picture's position.
  const plain: ClipLook = {
    ...look,
    ...Object.fromEntries(sliders.map(([key]) => [key, DEFAULT_LOOK[key]])),
  };
  const withValue = (
    key: (typeof APPEARANCE | typeof COLOR)[number][0],
    value: number,
  ): ClipLook => ({
    ...look,
    [key]: value,
  });
  return (
    <InspectorSection
      title={t(part === 'color' ? 'inspector.color' : 'inspector.appearance')}
      actions={
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || !changed}
          onClick={() =>
            onSend(planLook(clip.id, plain, blended ? blendCommands(project, clip.id, null) : []))
          }
        >
          {t('common.reset')}
        </Button>
      }
    >
      {sliders.map(([key, label, min, unit]) => (
        <RangeField
          key={key}
          label={t(label)}
          value={Math.round(look[key])}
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
      {children}
      {part === 'appearance' ? (
        <BlendField project={project} clip={clip} disabled={disabled} onSend={onSend} />
      ) : null}
    </InspectorSection>
  );
}

/** How the picture mixes with what lies below it. */
function BlendField({
  project,
  clip,
  disabled,
  onSend,
}: SectionProps & { readonly project: WorkspaceProjectView }) {
  const { t } = useI18n();
  const blend = clip.blend ?? 'normal';
  return (
    <>
      <div className="kator-template-composer__field">
        <span className="kator-template-composer__label">{t('inspector.blend')}</span>
        <Select<ClipBlend | 'normal'>
          ariaLabel={t('inspector.blendAria')}
          size="sm"
          value={blend}
          options={(['normal', ...CLIP_BLENDS] as const).map((value) => ({
            value,
            label: t(`inspector.blend.${value}`),
          }))}
          disabled={disabled}
          onChange={(value) => {
            if (value === blend) return;
            onSend(planBlend(project, clip.id, value === 'normal' ? null : value));
          }}
        />
      </div>
      {blend === 'normal' ? null : (
        <p className="kator-inspector-hint">{t(`inspector.blendHint.${blend}`)}</p>
      )}
    </>
  );
}

/** Fade in and fade out of one or more clips, in seconds. */
export function FadeSection({
  clips,
  disabled,
  onSend,
}: Omit<SectionProps, 'clip'> & {
  readonly clips: readonly TimelineClipView[];
}) {
  const { t } = useI18n();
  const valueOf = (clip: TimelineClipView | undefined, key: 'inMs' | 'outMs') =>
    clip?.fades?.[key] ?? 0;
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
    </InspectorSection>
  );
}
