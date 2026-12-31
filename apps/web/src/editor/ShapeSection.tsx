import { useId, useState } from 'react';
import type { ClipShape } from '@kator/contracts';
import {
  SHAPE_POSITION_RANGE,
  SHAPE_SIZE_MAX,
  shapeGeometry,
  titleBox,
  validateShape,
  type PixelRect,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import {
  CheckField,
  InlineError,
  NumberField,
  RangeField,
  Segmented,
  SwitchField,
} from '../ui/primitives.js';
import type { WorkspaceDraft } from './clip-draft.js';
import type { PlannedEdit } from './edit-planning.js';
import { FontFields } from './FontFields.js';
import { InspectorSection } from './InspectorSection.js';
import { KeyframeControls, type KeyframeTools } from './KeyframeControls.js';
import { planShape } from './keyframe-view.js';
import { isSheet, shownSize, tidyAngle, titleLayout } from './picture-layout.js';
import { useInspectorTextDraft } from './useInspectorTextDraft.js';
import {
  stageOf,
  type MediaItemView,
  type StageSize,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';

const round = (value: number) => Math.round(value * 10_000) / 10_000;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Another kind of mask, where the last one was and as soft and turned as it was. */
export function changeShapeKind(
  now: ClipShape | null | undefined,
  kind: ClipShape['kind'],
  picture: StageSize,
  text: string,
  /** Where a first mask goes; for a title, the space of its words on the stage. */
  around: PixelRect = { x: 0, y: 0, ...picture },
): ClipShape {
  const {
    x = round((around.x + around.width / 2) / picture.width),
    y = round((around.y + around.height / 2) / picture.height),
    angle,
    feather,
    invert,
    open,
  } = now ?? {};
  const kept = {
    x,
    y,
    ...(angle ? { angle } : {}),
    ...(feather ? { feather } : {}),
    ...(invert ? { invert } : {}),
    ...(open ? { open } : {}),
  };
  const across = (part: number) => round((part * around.width) / picture.width);
  if (kind === 'text') {
    return { kind, ...kept, width: across(0.8), text, font: 'sans', weight: 'heavy' };
  }
  if (now && now.kind !== 'text') {
    const { width, height } = now;
    return { kind, ...kept, width, ...(height === undefined ? {} : { height }) };
  }
  return kind === 'rectangle'
    ? { kind, ...kept, width: across(0.6), height: round((0.6 * around.height) / picture.height) }
    : {
        kind,
        ...kept,
        width: round((0.7 * Math.min(around.width, around.height)) / picture.width),
      };
}

/** The mask of a clip: a shape or a text that its picture is seen through. */
export function ShapeSection({
  project,
  clip,
  media,
  disabled,
  onSend,
  onDraft,
  keyframeTools,
}: {
  readonly project: WorkspaceProjectView;
  /** As it is at the playhead. */
  readonly clip: TimelineClipView;
  /** Absent for a title. */
  readonly media?: MediaItemView | undefined;
  readonly disabled: boolean;
  readonly onSend: (plan: PlannedEdit) => void;
  readonly onDraft: (draft: WorkspaceDraft | null) => void;
  readonly keyframeTools?: KeyframeTools | undefined;
}) {
  const { t } = useI18n();
  const stage = stageOf(project);
  const layout = titleLayout(clip, stage);
  // The mask of a title or group is measured on the stage it was made on.
  const picture = isSheet(clip) ? stage : shownSize(clip, media);
  if (!picture) return null;
  const shape = clip.shape ?? null;
  const commit = (next: ClipShape | null) => onSend(planShape(clip, next));
  const set = (change: Partial<ClipShape>): ClipShape => ({ ...shape!, ...change });
  const draft = (change: Partial<ClipShape>) =>
    onDraft({ kind: 'clip', clipId: clip.id, shape: set(change) });
  const height = shape ? shapeGeometry(shape, picture).height / picture.height : 0;
  const percentField = (
    key: 'x' | 'y' | 'width' | 'height',
    label: string,
    ariaLabel: string,
    value: number,
  ) => {
    const [min, max] = key === 'x' || key === 'y' ? SHAPE_POSITION_RANGE : [0, SHAPE_SIZE_MAX];
    const change = (percent: number) => ({ [key]: round(clamp(percent / 100, min, max)) });
    return (
      <NumberField
        key={key}
        label={label}
        ariaLabel={ariaLabel}
        value={value * 100}
        digits={Number.isInteger(round(value * 100)) ? 0 : 1}
        min={min * 100}
        max={max * 100}
        unit="%"
        disabled={disabled}
        onChange={(percent) => draft(change(percent))}
        onCommit={(percent) => commit(set(change(percent)))}
      />
    );
  };
  const amount = (key: 'round' | 'feather' | 'open', label: string) => (
    <RangeField
      label={label}
      value={Math.round(shape?.[key] ?? 0)}
      min={0}
      max={100}
      step={1}
      unit="%"
      disabled={disabled}
      onChange={(value) => draft({ [key]: value })}
      onCommit={(value) => commit(set({ [key]: value }))}
    />
  );
  return (
    <InspectorSection title={t('mask.title')} defaultOpen={shape !== null}>
      <Segmented
        ariaLabel={t('mask.kindAria')}
        value={shape?.kind ?? 'none'}
        disabled={disabled}
        options={[
          { value: 'none', label: t('mask.none') },
          { value: 'rectangle', label: t('mask.rectangle') },
          { value: 'ellipse', label: t('mask.ellipse') },
          { value: 'text', label: t('mask.text') },
        ]}
        onChange={(kind) =>
          commit(
            kind === 'none'
              ? null
              : changeShapeKind(
                  shape,
                  kind,
                  picture,
                  t('mask.defaultText'),
                  clip.group ? clip.group.box : layout ? titleBox(layout) : undefined,
                ),
          )
        }
      />
      {shape ? (
        <>
          {shape.kind === 'text' ? (
            <>
              <ShapeTextField shape={shape} disabled={disabled} onCommit={commit} />
              <FontFields
                font={shape.font ?? 'sans'}
                weight={shape.weight ?? 'heavy'}
                disabled={disabled}
                onChange={(choice) => commit(set(choice))}
              />
            </>
          ) : null}
          <div className="kator-field-pair">
            {percentField('x', t('inspector.axisX'), t('mask.xAria'), shape.x)}
            {percentField('y', t('inspector.axisY'), t('mask.yAria'), shape.y)}
            {percentField('width', t('inspector.sizeW'), t('mask.widthAria'), shape.width)}
            {shape.kind === 'text'
              ? null
              : percentField('height', t('inspector.sizeH'), t('mask.heightAria'), height)}
            <NumberField
              label={t('inspector.angle')}
              ariaLabel={t('mask.angleAria')}
              value={shape.angle ?? 0}
              digits={Number.isInteger(shape.angle ?? 0) ? 0 : 1}
              min={-360}
              max={360}
              unit="°"
              disabled={disabled}
              onChange={(value) => draft({ angle: tidyAngle(value) })}
              onCommit={(value) => commit(set({ angle: tidyAngle(value) }))}
            />
          </div>
          {shape.kind === 'text' ? null : (
            <CheckField
              label={t('mask.equalSides')}
              checked={shape.height === undefined}
              disabled={disabled}
              onChange={(equal) => commit(set({ height: equal ? undefined : round(height) }))}
            />
          )}
          {shape.kind === 'rectangle' ? amount('round', t('mask.round')) : null}
          {amount('feather', t('mask.feather'))}
          {amount('open', t('mask.open'))}
          <SwitchField
            label={t('mask.invert')}
            checked={shape.invert ?? false}
            disabled={disabled}
            onChange={(invert) => commit(set({ invert }))}
          />
          <KeyframeControls
            project={project}
            clip={clip}
            group="shape"
            tools={keyframeTools}
            disabled={disabled}
            onSend={(plan) => {
              if (plan.ok) onSend(plan);
            }}
          />
        </>
      ) : null}
    </InspectorSection>
  );
}

function ShapeTextField({
  shape,
  disabled,
  onCommit,
}: {
  readonly shape: ClipShape;
  readonly disabled: boolean;
  readonly onCommit: (shape: ClipShape) => void;
}) {
  const { t } = useI18n();
  const draft = useInspectorTextDraft(shape.text ?? '');
  const [error, setError] = useState(false);
  const errorId = useId();
  const commit = () => {
    if (draft.conflicted) return;
    if (draft.value === shape.text) return;
    try {
      const next = validateShape({ ...shape, text: draft.value })!;
      setError(false);
      draft.markSubmitted(next.text ?? '');
      if (next.text !== shape.text) onCommit(next);
    } catch {
      setError(true);
    }
  };
  const showError = draft.conflicted || error;
  return (
    <>
      <textarea
        className="kator-textarea"
        aria-label={t('mask.textAria')}
        aria-invalid={showError || undefined}
        aria-describedby={showError ? errorId : undefined}
        rows={Math.min(5, Math.max(1, draft.value.split('\n').length))}
        value={draft.value}
        disabled={disabled}
        onChange={(event) => draft.setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape') {
            event.stopPropagation();
            draft.reload();
            setError(false);
          }
        }}
      />
      {draft.conflicted ? (
        <InlineError id={errorId}>{t('mask.textChangedExternally')}</InlineError>
      ) : error ? (
        <InlineError id={errorId}>{t('mask.textProblem')}</InlineError>
      ) : null}
    </>
  );
}
