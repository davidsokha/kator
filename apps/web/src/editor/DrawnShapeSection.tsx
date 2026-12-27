import {
  DRAWN_SHAPES,
  DRAWN_SHAPE_LIMITS,
  rationalTimeToSeconds,
  type TemplateMotion,
} from '@kator/core';
import { useState } from 'react';
import { useI18n, type MessageKey } from '../i18n/index.js';
import {
  CheckField,
  InlineError,
  NumberField,
  RangeField,
  Segmented,
  Select,
  SwitchField,
} from '../ui/primitives.js';
import type { WorkspaceDraft } from './clip-draft.js';
import { ColorSwatches } from './ColorSwatches.js';
import {
  changeDrawnShape,
  planShapeDesign,
  shapeDesign,
  shapeEntrances,
  shapeProps,
  type ShapeDesign,
} from './drawn-shape-planning.js';
import { toFrames, type PlannedEdit } from './edit-planning.js';
import { InspectorSection } from './InspectorSection.js';
import { stageOf, type TimelineClipView, type WorkspaceProjectView } from './workspace-store.js';

type Measure = keyof typeof DRAWN_SHAPE_LIMITS;
const MAX_SECONDS = 600;

/** What a box, circle, line or arrow looks like. Every change shows at once and is one edit. */
export function DrawnShapeSection({
  project,
  clip,
  disabled,
  onSubmitEdit,
  onDraft,
}: {
  readonly project: WorkspaceProjectView;
  readonly clip: TimelineClipView;
  readonly disabled: boolean;
  readonly onSubmitEdit: (plan: PlannedEdit) => Promise<unknown>;
  readonly onDraft: (draft: WorkspaceDraft | null) => void;
}) {
  const { t } = useI18n();
  const design = shapeDesign(clip);
  const [linked, setLinked] = useState(design !== null && design.width === design.height);
  const [problem, setProblem] = useState<string | null>(null);
  if (!design) return null;
  const stage = stageOf(project);
  const short = Math.min(stage.width, stage.height);
  const equal = linked && design.width === design.height;
  const isLine = design.shape === 'line' || design.shape === 'arrow';

  const draft = (change: Partial<ShapeDesign>) =>
    onDraft({
      kind: 'clip',
      clipId: clip.id,
      template: { ...clip.template!, props: shapeProps({ ...design, ...change }) },
    });
  const commit = (change: Partial<ShapeDesign>, until?: number) => {
    const plan = planShapeDesign(project, clip, { ...design, ...change }, until);
    setProblem(plan.ok ? null : plan.reason);
    if (plan.ok) void onSubmitEdit(plan);
    onDraft(null);
  };
  const range = (key: Measure, label: MessageKey, max?: number, step = 1) => {
    const [least, high] = DRAWN_SHAPE_LIMITS[key];
    // Without a fill, nothing would show without an outline.
    const low = key === 'outline' && !design.filled ? step : least;
    const change = (value: number): Partial<ShapeDesign> =>
      equal && (key === 'width' || key === 'height')
        ? { width: value, height: value }
        : { [key]: value };
    return (
      <RangeField
        label={t(label)}
        value={design[key]}
        min={low}
        // One an agent made larger keeps its size.
        max={Math.max(design[key], max ?? high)}
        step={step}
        unit="%"
        disabled={disabled}
        onChange={(value) => draft(change(value))}
        onCommit={(value) => commit(change(value))}
      />
    );
  };
  const color = (key: 'color' | 'outlineColor', label: MessageKey) => (
    <ColorSwatches
      label={t(label)}
      ariaLabel={t(label)}
      customLabel={t('shape.customColor', { name: t(label) })}
      value={design[key]}
      disabled={disabled}
      onPreview={(value) => draft({ [key]: value })}
      onChange={(value) => commit({ [key]: value })}
    />
  );
  const across = Math.round((stage.width / short) * 100);
  const down = Math.round((stage.height / short) * 100);
  const from = clip.sourceIn ? toFrames(clip.sourceIn, project) : 0;

  return (
    <InspectorSection title={t('shape.title')}>
      <Segmented
        ariaLabel={t('shape.kindAria')}
        value={design.shape}
        disabled={disabled}
        options={DRAWN_SHAPES.map((value) => ({ value, label: t(`shape.${value}`) }))}
        onChange={(kind) => commit(changeDrawnShape(design, kind, stage))}
      />
      {isLine ? (
        <>
          {range('x', 'shape.fromX')}
          {range('y', 'shape.fromY')}
          {range('toX', 'shape.toX')}
          {range('toY', 'shape.toY')}
          {range('thickness', 'shape.thickness', 15, 0.1)}
          {color('color', 'shape.lineColor')}
        </>
      ) : (
        <>
          {range('width', 'shape.width', equal ? Math.min(across, down) : across)}
          {equal ? null : range('height', 'shape.height', down)}
          <CheckField
            label={t('mask.equalSides')}
            checked={equal}
            disabled={disabled}
            onChange={(next) => {
              setLinked(next);
              const side = Math.min(design.width, design.height);
              if (next && design.width !== design.height) commit({ width: side, height: side });
            }}
          />
          {range('x', 'template.free.x')}
          {range('y', 'template.free.y')}
          {design.shape === 'rectangle' ? range('round', 'mask.round') : null}
          <SwitchField
            label={t('shape.filled')}
            checked={design.filled}
            disabled={disabled}
            onChange={(filled) =>
              commit({ filled, ...(filled || design.outline ? {} : { outline: 1 }) })
            }
          />
          {design.filled ? color('color', 'shape.fillColor') : null}
          {range('outline', 'shape.outline', 15, 0.1)}
          {design.outline > 0 ? color('outlineColor', 'shape.outlineColor') : null}
        </>
      )}
      <SwitchField
        label={t('template.free.shadow')}
        checked={design.shadow}
        disabled={disabled}
        onChange={(shadow) => commit({ shadow })}
      />
      <div className="kator-template-composer__field">
        <span className="kator-template-composer__label">{t('template.motion')}</span>
        <Select<TemplateMotion | 'fade'>
          ariaLabel={t('shape.motionAria')}
          size="sm"
          value={design.motion ?? 'fade'}
          options={[
            { value: 'fade', label: t('template.motion.fade') },
            ...shapeEntrances(design).map((value) => ({
              value,
              label: t(
                value === 'draw' && !isLine
                  ? 'template.motion.drawOutline'
                  : `template.motion.${value}`,
              ),
            })),
          ]}
          onChange={(motion) => commit({ motion: motion === 'fade' ? undefined : motion })}
          disabled={disabled}
        />
      </div>
      <div className="kator-field-pair">
        <NumberField
          label={t('template.duration')}
          ariaLabel={t('shape.durationAria')}
          value={rationalTimeToSeconds(clip.durationTime)}
          digits={1}
          min={0.1}
          max={MAX_SECONDS}
          step={0.5}
          unit="s"
          disabled={disabled}
          onCommit={(seconds) =>
            commit(
              {},
              from +
                Math.max(1, Math.round((seconds * project.fpsNumerator) / project.fpsDenominator)),
            )
          }
        />
      </div>
      {problem ? <InlineError>{problem}</InlineError> : null}
      <p className="kator-inspector-hint">{t('shape.dragHint')}</p>
    </InspectorSection>
  );
}
