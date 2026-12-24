import { useState } from 'react';
import type { ClipFraming, ClipMask } from '@kator/contracts';
import {
  DEFAULT_FRAMING,
  FRAMING_ZOOM_MAX,
  FRAMING_ZOOM_MIN,
  MAX_CLIP_MASKS,
  SPEED_MAX,
  SPEED_MIN,
  VOLUME_MAX,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { AudioWaveformIcon, PlusIcon, TrashIcon, VolumeIcon } from '../ui/icons.js';
import {
  Button,
  CheckField,
  IconButton,
  InlineError,
  NumberField,
  RangeField,
  Segmented,
} from '../ui/primitives.js';
import {
  canInsertPart,
  linkedPartners,
  planClipAudio,
  planFraming,
  planMasks,
  planRestoreAudio,
  planSeparateAudio,
  toFrames,
  type EditPlan,
  type PlannedEdit,
} from './edit-planning.js';
import { planSpeed, speedForDuration } from './ripple-planning.js';
import { AudioTrackSection, type AudioTrackApi } from './AudioTrackSection.js';
import { FadeSection, LookSection } from './LookSections.js';
import { planDissolve } from './look-planning.js';
import { AlignControls } from './AlignControls.js';
import { InspectorSection } from './InspectorSection.js';
import type { WorkspaceDraft } from './clip-draft.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

/**
 * Where a drama's own subtitles usually are: near the bottom of a wide picture, and about two
 * thirds down a vertical one. A starting place to drag from, not a detection.
 */
export function subtitleBand(picture: {
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}): ClipMask {
  const vertical = (picture.height ?? 0) > (picture.width ?? 0);
  return vertical
    ? { x: 0.05, y: 0.62, width: 0.9, height: 0.085, mode: 'blur' }
    : { x: 0.05, y: 0.8, width: 0.9, height: 0.13, mode: 'blur' };
}
const DEFAULT_DUCK = 25;

export interface ClipInspectorProps {
  readonly project: WorkspaceProjectView;
  readonly clip: TimelineClipView;
  readonly disabled: boolean;
  readonly onDraft: (draft: WorkspaceDraft | null) => void;
  readonly onSubmitEdit: (plan: PlannedEdit) => Promise<unknown>;
  /** Lists and chooses a video's audio track; shown for Matroska files and chosen tracks. */
  readonly audioTracks?: AudioTrackApi | undefined;
}

/** Framing, covered areas and sound of one media clip. */
export function ClipInspector({
  project,
  clip,
  disabled,
  onDraft,
  onSubmitEdit,
  audioTracks,
}: ClipInspectorProps) {
  const { t } = useI18n();
  const media = project.media.find((item) => item.id === clip.mediaId);
  const framing = clip.framing ?? DEFAULT_FRAMING;
  const masks = clip.masks ?? [];
  const volume = clip.volume ?? 100;
  const duckOthers = clip.duckOthers ?? null;
  const locked = disabled || clip.locked;
  const band = subtitleBand(media ?? {});
  const onPicture = project.tracks.find((track) => track.id === clip.trackId)?.kind !== 'audio';
  // The sound of a video, on an audio track, has no picture to change.
  const hasPicture = onPicture && (media?.kind === 'video' || media?.kind === 'image');
  const hasSound = media?.kind === 'audio' || (media ? canInsertPart(media, 'audio') : false);
  /** A picture whose sound plays from another clip, or not at all. */
  const soundOff = clip.embeddedAudio === false;
  const soundClip = soundOff
    ? linkedPartners(project, clip).find((partner) => partner.mediaId === clip.mediaId)
    : undefined;
  // Clips that can take the same framing: other unlocked pictures on the same track.
  const siblings = project.clips.filter(
    (other) =>
      other.id !== clip.id &&
      other.trackId === clip.trackId &&
      !other.locked &&
      !other.template &&
      !other.caption,
  );

  const send = (plan: EditPlan) => {
    if (plan.ok) void onSubmitEdit(plan);
    onDraft(null);
  };
  const commitFraming = (next: ClipFraming) => send(planFraming([clip.id], next));
  const draftFraming = (next: ClipFraming) =>
    onDraft({ kind: 'clip', clipId: clip.id, framing: next });

  return (
    <>
      {hasPicture && media?.width ? (
        <InspectorSection
          title={t('inspector.framing')}
          actions={
            <Button
              size="sm"
              variant="ghost"
              disabled={locked || !clip.framing}
              onClick={() => send(planFraming([clip.id], null))}
            >
              {t('common.reset')}
            </Button>
          }
        >
          <Segmented
            ariaLabel={t('inspector.framing')}
            value={framing.mode}
            disabled={locked}
            options={[
              { value: 'fit', label: t('inspector.wholePicture') },
              { value: 'fill', label: t('inspector.fillFrame') },
            ]}
            onChange={(mode) => commitFraming({ ...framing, mode, zoom: 1, x: 0, y: 0 })}
          />
          <RangeField
            label={t('inspector.zoom')}
            value={Math.round(framing.zoom * 100)}
            min={FRAMING_ZOOM_MIN * 100}
            max={Math.min(400, FRAMING_ZOOM_MAX * 100)}
            step={1}
            unit="%"
            disabled={locked}
            onChange={(zoom) => draftFraming({ ...framing, zoom: zoom / 100 })}
            onCommit={(zoom) => commitFraming({ ...framing, zoom: zoom / 100 })}
          />
          <div className="kator-field-pair">
            {(
              [
                [t('inspector.axisX'), t('inspector.leftRight'), 'x'],
                [t('inspector.axisY'), t('inspector.upDown'), 'y'],
              ] as const
            ).map(([label, name, axis]) => (
              <NumberField
                key={axis}
                label={label}
                ariaLabel={t('common.exactValue', { label: name })}
                value={Math.round(framing[axis] * 1000) / 10}
                digits={1}
                min={-150}
                max={150}
                step={0.5}
                unit="%"
                disabled={locked}
                onCommit={(value) => commitFraming({ ...framing, [axis]: value / 100 })}
              />
            ))}
          </div>
          <AlignControls project={project} clipIds={[clip.id]} disabled={locked} onAlign={send} />
          <p className="kator-inspector-hint">{t('inspector.dragHint')}</p>
          {siblings.length > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={locked}
              onClick={() =>
                send(
                  planFraming(
                    siblings.map((other) => other.id).slice(0, 100),
                    clip.framing ?? null,
                  ),
                )
              }
            >
              {siblings.length === 1
                ? t('inspector.useFramingOther')
                : t('inspector.useFramingAll', { count: siblings.length + 1 })}
            </Button>
          ) : null}
        </InspectorSection>
      ) : null}

      {hasPicture ? (
        <LookSection clip={clip} disabled={locked} onSend={send} onDraft={onDraft} />
      ) : null}

      <FadeSection
        key={clip.id}
        clips={[clip]}
        disabled={locked}
        onSend={send}
        onDissolve={
          hasPicture
            ? () => {
                const plan = planDissolve(project, clip.id);
                send(plan);
                return plan.ok ? null : plan.reason;
              }
            : undefined
        }
      />

      {hasPicture && media?.width ? (
        <InspectorSection
          title={t('inspector.coveredAreas')}
          defaultOpen={masks.length > 0}
          actions={
            <Button
              size="sm"
              variant="ghost"
              disabled={locked || masks.length >= MAX_CLIP_MASKS}
              onClick={() =>
                send(
                  planMasks(
                    [clip.id],
                    [
                      ...masks,
                      // Step later areas up so a new one is never hidden behind the last.
                      { ...band, y: Math.max(0, band.y - masks.length * 0.16) },
                    ],
                  ),
                )
              }
            >
              <PlusIcon size={14} />
              <span>{t('inspector.coverSubtitles')}</span>
            </Button>
          }
        >
          {masks.length === 0 ? (
            <p className="kator-inspector-hint">{t('inspector.coverHintEmpty')}</p>
          ) : (
            <>
              <ul className="kator-mask-list">
                {masks.map((mask, index) => (
                  <li key={index} className="kator-mask-list__row">
                    <Segmented
                      ariaLabel={t('inspector.maskStyleAria', { index: index + 1 })}
                      value={mask.mode}
                      disabled={locked}
                      options={[
                        { value: 'blur', label: t('inspector.maskBlur') },
                        { value: 'solid', label: t('inspector.maskBlack') },
                      ]}
                      onChange={(mode) =>
                        send(
                          planMasks(
                            [clip.id],
                            masks.map((item, i) => (i === index ? { ...item, mode } : item)),
                          ),
                        )
                      }
                    />
                    <MaskFields
                      index={index}
                      mask={mask}
                      disabled={locked}
                      onCommit={(next) =>
                        send(
                          planMasks(
                            [clip.id],
                            masks.map((item, i) => (i === index ? next : item)),
                          ),
                        )
                      }
                    />
                    <IconButton
                      aria-label={t('inspector.maskRemoveAria', { index: index + 1 })}
                      title={t('common.remove')}
                      disabled={locked}
                      onClick={() =>
                        send(
                          planMasks(
                            [clip.id],
                            masks.filter((_, i) => i !== index),
                          ),
                        )
                      }
                    >
                      <TrashIcon size={14} />
                    </IconButton>
                  </li>
                ))}
              </ul>
              <p className="kator-inspector-hint">{t('inspector.maskDragHint')}</p>
              {siblings.length > 0 ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={locked}
                  onClick={() =>
                    send(planMasks(siblings.map((other) => other.id).slice(0, 100), masks))
                  }
                >
                  {siblings.length === 1
                    ? t('inspector.maskApplyOther')
                    : t('inspector.maskApplyAll', { count: siblings.length + 1 })}
                </Button>
              ) : null}
            </>
          )}
        </InspectorSection>
      ) : null}

      {media?.kind === 'video' || media?.kind === 'audio' ? (
        <SpeedSection project={project} clip={clip} disabled={locked} onSubmitEdit={onSubmitEdit} />
      ) : null}

      {hasSound ? (
        <InspectorSection
          title={t('inspector.sound')}
          actions={
            media?.kind === 'video' && onPicture && !soundClip ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={locked}
                onClick={() =>
                  send(
                    soundOff
                      ? planRestoreAudio(project, clip.id)
                      : planSeparateAudio(project, clip.id),
                  )
                }
              >
                {soundOff ? <VolumeIcon size={14} /> : <AudioWaveformIcon size={14} />}
                <span>
                  {soundOff ? t('timeline.ctx.useClipSound') : t('timeline.ctx.separateAudio')}
                </span>
              </Button>
            ) : undefined
          }
        >
          {audioTracks &&
          media?.kind === 'video' &&
          (media.container === 'matroska' || media.audioStreamIndex !== undefined) ? (
            <AudioTrackSection media={media} api={audioTracks} disabled={disabled} />
          ) : null}
          {soundOff ? (
            <p className="kator-inspector-hint">
              {soundClip
                ? t('inspector.soundOnTrack', {
                    track: soundClip.trackId.toUpperCase(),
                  })
                : t('inspector.soundOff')}
            </p>
          ) : (
            <>
              <RangeField
                label={t('inspector.volume')}
                value={volume}
                min={0}
                max={VOLUME_MAX}
                step={1}
                unit="%"
                disabled={locked}
                onChange={(next) => onDraft({ kind: 'clip', clipId: clip.id, volume: next })}
                onCommit={(next) => send(planClipAudio(clip.id, next, duckOthers))}
              />
              <CheckField
                label={t('inspector.duckOthers')}
                checked={duckOthers !== null}
                disabled={locked}
                onChange={(on) => send(planClipAudio(clip.id, volume, on ? DEFAULT_DUCK : null))}
              />
              {duckOthers !== null ? (
                <DuckLevel
                  key={duckOthers}
                  level={duckOthers}
                  disabled={locked}
                  onCommit={(level) => send(planClipAudio(clip.id, volume, level))}
                />
              ) : null}
            </>
          )}
        </InspectorSection>
      ) : null}
    </>
  );
}

const SPEED_RIPPLE_KEY = 'kator.inspector.speedRipple';

function readSpeedRipple(): boolean {
  try {
    return window.localStorage.getItem(SPEED_RIPPLE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Speed as a percentage or as the length it gives, and what happens to the clips behind it. */
function SpeedSection({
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

  return (
    <InspectorSection
      title={t('inspector.speed')}
      actions={
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || !clip.speed}
          onClick={() => apply(1)}
        >
          {t('common.reset')}
        </Button>
      }
    >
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
      {error ? <InlineError>{error}</InlineError> : null}
    </InspectorSection>
  );
}

function MaskFields({
  index,
  mask,
  disabled,
  onCommit,
}: {
  readonly index: number;
  readonly mask: ClipMask;
  readonly disabled: boolean;
  readonly onCommit: (mask: ClipMask) => void;
}) {
  const { t } = useI18n();
  const fields = [
    ['X', 'x'],
    ['Y', 'y'],
    ['W', 'width'],
    ['H', 'height'],
  ] as const;
  return (
    <span className="kator-mask-fields">
      {fields.map(([label, key]) => (
        <NumberField
          key={key}
          label={label}
          ariaLabel={t('inspector.maskFieldAria', { index: index + 1, axis: key })}
          value={Math.round(mask[key] * 100)}
          disabled={disabled}
          onCommit={(percent) => {
            const next = percent / 100;
            const start = key === 'x' || key === 'width' ? mask.x : mask.y;
            const size = key === 'x' || key === 'width' ? mask.width : mask.height;
            const value =
              key === 'x' || key === 'y'
                ? Math.min(1 - size, Math.max(0, next))
                : Math.min(1 - start, Math.max(0.01, next));
            onCommit({ ...mask, [key]: Math.round(value * 10_000) / 10_000 });
          }}
        />
      ))}
    </span>
  );
}

function DuckLevel({
  level,
  disabled,
  onCommit,
}: {
  readonly level: number;
  readonly disabled: boolean;
  readonly onCommit: (level: number) => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(level);
  return (
    <RangeField
      label={t('inspector.othersAt')}
      value={value}
      min={0}
      max={100}
      step={5}
      unit="%"
      disabled={disabled}
      onChange={setValue}
      onCommit={onCommit}
    />
  );
}
