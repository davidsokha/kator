import type { ClipCrop, ClipFraming } from '@kator/contracts';
import {
  CROP_KEEP_MIN,
  DEFAULT_FRAMING,
  FRAMING_OFFSET_MAX,
  FRAMING_ZOOM_MIN,
  NO_CROP,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { Button, NumberField, RangeField, Segmented } from '../ui/primitives.js';
import { AlignControls } from './AlignControls.js';
import type { WorkspaceDraft } from './clip-draft.js';
import { planFraming, type EditPlan } from './edit-planning.js';
import { InspectorSection } from './InspectorSection.js';
import { KeyframeControls, type KeyframeTools } from './KeyframeControls.js';
import { TurnButtons } from './LookSections.js';
import { homeMiddle, isSheet, pictureRect, shownSize, tidyAngle } from './picture-layout.js';
import { PICTURE_ZOOM_MAX } from './PreviewTransform.js';
import {
  stageOf,
  type MediaItemView,
  type StageSize,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';

const round = (value: number) => Math.round(value * 10_000) / 10_000;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Without parts that change nothing, or null when all of it does. */
export function tidyFraming({ angle, crop, ...place }: ClipFraming): ClipFraming | null {
  const cropped = crop && Object.values(crop).some((part) => part > 0);
  const plain =
    place.mode === 'fit' && place.zoom === 1 && !place.x && !place.y && !angle && !cropped;
  return plain ? null : { ...place, ...(angle ? { angle } : {}), ...(cropped ? { crop } : {}) };
}

interface SectionProps {
  readonly clip: TimelineClipView;
  readonly disabled: boolean;
  readonly onSend: (plan: EditPlan) => void;
  readonly onDraft: (draft: WorkspaceDraft | null) => void;
}

/** Where the picture or title is, how large, and how it is turned. Sizes are pixels of the frame. */
export function PositionSection({
  project,
  clip,
  media,
  disabled,
  onSend,
  onDraft,
  keyframeTools,
}: SectionProps & {
  readonly project: WorkspaceProjectView;
  /** Absent for a title. */
  readonly media?: MediaItemView | undefined;
  readonly keyframeTools?: KeyframeTools | undefined;
}) {
  const { t } = useI18n();
  const framing = clip.framing ?? DEFAULT_FRAMING;
  const stage = stageOf(project);
  const rect = pictureRect(clip, media, stage);
  if (!rect) return null;
  const home = homeMiddle(clip, stage);
  const commit = (next: ClipFraming) => onSend(planFraming([clip.id], tidyFraming(next)));
  const draft = (next: ClipFraming) => onDraft({ kind: 'clip', clipId: clip.id, framing: next });
  const moved = (axis: 'x' | 'y', corner: number): ClipFraming => {
    const side = axis === 'x' ? 'width' : 'height';
    const offset = (corner + rect[side] / 2 - home[axis]) / stage[side];
    return { ...framing, [axis]: round(clamp(offset, -FRAMING_OFFSET_MAX, FRAMING_OFFSET_MAX)) };
  };
  const sized = (side: 'width' | 'height', value: number): ClipFraming => ({
    ...framing,
    zoom: round(clamp((framing.zoom * value) / rect[side], FRAMING_ZOOM_MIN, PICTURE_ZOOM_MAX)),
  });
  const placed = framing.zoom !== 1 || framing.x !== 0 || framing.y !== 0 || framing.angle;
  return (
    <InspectorSection
      title={t('inspector.position')}
      actions={
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || !placed}
          onClick={() => commit({ ...framing, zoom: 1, x: 0, y: 0, angle: 0 })}
        >
          {t('common.reset')}
        </Button>
      }
    >
      <AlignControls project={project} clipIds={[clip.id]} disabled={disabled} onAlign={onSend} />
      <div className="kator-field-pair">
        {(
          [
            ['x', t('inspector.axisX'), t('inspector.leftRight')],
            ['y', t('inspector.axisY'), t('inspector.upDown')],
          ] as const
        ).map(([axis, label, name]) => (
          <NumberField
            key={axis}
            label={label}
            ariaLabel={t('common.exactValue', { label: name })}
            value={rect[axis]}
            unit="px"
            disabled={disabled}
            onChange={(value) => draft(moved(axis, value))}
            onCommit={(value) => commit(moved(axis, value))}
          />
        ))}
        {(
          [
            ['width', t('inspector.sizeW'), t('inspector.pictureWidth')],
            ['height', t('inspector.sizeH'), t('inspector.pictureHeight')],
          ] as const
        ).map(([side, label, name]) => (
          <NumberField
            key={side}
            label={label}
            ariaLabel={name}
            value={rect[side]}
            min={2}
            step={2}
            unit="px"
            disabled={disabled}
            onCommit={(value) => commit(sized(side, value))}
          />
        ))}
        <NumberField
          label={t('inspector.angle')}
          ariaLabel={t('inspector.angleAria')}
          value={framing.angle ?? 0}
          digits={Number.isInteger(framing.angle ?? 0) ? 0 : 1}
          min={-360}
          max={360}
          unit="°"
          disabled={disabled}
          onChange={(value) => draft({ ...framing, angle: tidyAngle(value) })}
          onCommit={(value) => commit({ ...framing, angle: tidyAngle(value) })}
        />
        {isSheet(clip) ? null : <TurnButtons clip={clip} disabled={disabled} onSend={onSend} />}
      </div>
      <RangeField
        label={t('inspector.zoom')}
        value={Math.round(framing.zoom * 100)}
        min={FRAMING_ZOOM_MIN * 100}
        max={PICTURE_ZOOM_MAX * 100}
        step={1}
        unit="%"
        disabled={disabled}
        onChange={(zoom) => draft({ ...framing, zoom: zoom / 100 })}
        onCommit={(zoom) => commit({ ...framing, zoom: zoom / 100 })}
      />
      <KeyframeControls
        project={project}
        clip={clip}
        group="motion"
        tools={keyframeTools}
        disabled={disabled}
        onSend={onSend}
      />
    </InspectorSection>
  );
}

const SIDES = [
  ['top', 'bottom', 'inspector.cropTop', 'inspector.cropTopAria'],
  ['bottom', 'top', 'inspector.cropBottom', 'inspector.cropBottomAria'],
  ['left', 'right', 'inspector.cropLeft', 'inspector.cropLeftAria'],
  ['right', 'left', 'inspector.cropRight', 'inspector.cropRightAria'],
] as const;

const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const;
type Ratio = (typeof RATIOS)[number];
const ratioOf = (name: Ratio) => {
  const [w, h] = name.split(':').map(Number);
  return w! / h!;
};
const sameRatio = (a: number, b: number) => Math.abs(a / b - 1) < 0.005;

/** The largest crop with these proportions, around the middle of what is shown now. */
export function cropToRatio(size: StageSize, ratio: number, now: ClipCrop = NO_CROP): ClipCrop {
  const width = Math.min(1, (size.height * ratio) / size.width);
  const height = Math.min(1, size.width / ratio / size.height);
  const from = (start: number, end: number, part: number) =>
    round(clamp((start + 1 - end) / 2 - part / 2, 0, 1 - part));
  const left = from(now.left, now.right, width);
  const top = from(now.top, now.bottom, height);
  return {
    top,
    right: round(Math.max(0, 1 - width - left)),
    bottom: round(Math.max(0, 1 - height - top)),
    left,
  };
}

/** Whether the picture fits in the frame or fills it, and how much of its edges is hidden. */
export function CropSection({
  clip,
  media,
  siblings,
  disabled,
  onSend,
  onDraft,
}: SectionProps & {
  readonly media: MediaItemView;
  /** Clips that can take the same framing. */
  readonly siblings: readonly TimelineClipView[];
}) {
  const { t } = useI18n();
  const framing = clip.framing ?? DEFAULT_FRAMING;
  const crop = framing.crop ?? NO_CROP;
  const commit = (next: ClipFraming) => onSend(planFraming([clip.id], tidyFraming(next)));
  const size = shownSize(clip, media);
  const across = 1 - crop.left - crop.right;
  const down = 1 - crop.top - crop.bottom;
  // Omit any preset that already matches the picture's uncropped proportions ("Original").
  const ratioOptions = size
    ? RATIOS.filter((name) => !sameRatio(size.width / size.height, ratioOf(name)))
    : RATIOS;
  const ratio =
    size && framing.crop
      ? (ratioOptions.find((name) =>
          sameRatio((size.width * across) / (size.height * down), ratioOf(name)),
        ) ?? null)
      : 'original';
  /** Moves the crop over the picture: 0 is left or top, 100 right or bottom. */
  const slid = (start: 'left' | 'top', end: 'right' | 'bottom', percent: number): ClipFraming => {
    const hidden = crop[start] + crop[end];
    const first = round((hidden * percent) / 100);
    return { ...framing, crop: { ...crop, [start]: first, [end]: round(hidden - first) } };
  };
  const withSide = (side: keyof ClipCrop, percent: number): ClipFraming => ({
    ...framing,
    crop: { ...crop, [side]: round(percent / 100) },
  });
  return (
    <InspectorSection
      title={t('inspector.cropFill')}
      actions={
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || (!framing.crop && framing.mode === 'fit')}
          onClick={() => commit({ ...framing, mode: 'fit', crop: NO_CROP })}
        >
          {t('common.reset')}
        </Button>
      }
    >
      <Segmented
        ariaLabel={t('inspector.cropFill')}
        value={framing.mode}
        disabled={disabled}
        options={[
          { value: 'fit', label: t('inspector.wholePicture') },
          { value: 'fill', label: t('inspector.fillFrame') },
        ]}
        onChange={(mode) => commit({ ...framing, mode, zoom: 1, x: 0, y: 0 })}
      />
      <div className="kator-field-pair">
        {SIDES.map(([side, opposite, label, aria]) => (
          <NumberField
            key={side}
            label={t(label)}
            ariaLabel={t(aria)}
            value={crop[side] * 100}
            digits={Number.isInteger(round(crop[side] * 100)) ? 0 : 1}
            min={0}
            max={Math.floor((1 - CROP_KEEP_MIN - crop[opposite]) * 1000) / 10}
            unit="%"
            disabled={disabled}
            onChange={(value) =>
              onDraft({ kind: 'clip', clipId: clip.id, framing: withSide(side, value) })
            }
            onCommit={(value) => commit(withSide(side, value))}
          />
        ))}
      </div>
      {size ? (
        <Segmented
          ariaLabel={t('inspector.cropRatio')}
          value={ratio}
          disabled={disabled}
          options={[
            { value: 'original', label: t('inspector.cropOriginal') },
            ...ratioOptions.map((name) => ({ value: name, label: name })),
          ]}
          onChange={(name) =>
            commit({
              ...framing,
              crop: name === 'original' ? NO_CROP : cropToRatio(size, ratioOf(name), crop),
            })
          }
        />
      ) : null}
      {framing.crop ? (
        <div className="kator-field-pair">
          {(
            [
              ['left', 'right', 'inspector.axisX', 'inspector.cropAcross'],
              ['top', 'bottom', 'inspector.axisY', 'inspector.cropDown'],
            ] as const
          ).map(([start, end, label, aria]) => {
            const hidden = crop[start] + crop[end];
            return (
              <NumberField
                key={start}
                label={t(label)}
                ariaLabel={t(aria)}
                value={hidden ? (crop[start] / hidden) * 100 : 50}
                min={0}
                max={100}
                unit="%"
                disabled={disabled || !hidden}
                onChange={(value) =>
                  onDraft({ kind: 'clip', clipId: clip.id, framing: slid(start, end, value) })
                }
                onCommit={(value) => commit(slid(start, end, value))}
              />
            );
          })}
        </div>
      ) : null}
      {siblings.length > 0 ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled}
          onClick={() =>
            onSend(
              planFraming(siblings.map((other) => other.id).slice(0, 100), clip.framing ?? null),
            )
          }
        >
          {siblings.length === 1
            ? t('inspector.useFramingOther')
            : t('inspector.useFramingAll', { count: siblings.length + 1 })}
        </Button>
      ) : null}
    </InspectorSection>
  );
}
