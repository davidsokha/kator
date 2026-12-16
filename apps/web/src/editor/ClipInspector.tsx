import { useState } from 'react';
import type { ClipFraming, ClipMask } from '@kator/contracts';
import { DEFAULT_FRAMING, FRAMING_ZOOM_MAX, FRAMING_ZOOM_MIN, MAX_CLIP_MASKS } from '@kator/core';
import { PlusIcon, TrashIcon } from '../ui/icons.js';
import {
  Button,
  CheckField,
  IconButton,
  NumberField,
  RangeField,
  Segmented,
} from '../ui/primitives.js';
import {
  planClipAudio,
  planFraming,
  planMasks,
  type EditPlan,
  type PlannedEdit,
} from './edit-planning.js';
import { AudioTrackSection, type AudioTrackApi } from './AudioTrackSection.js';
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
  const media = project.media.find((item) => item.id === clip.mediaId);
  const framing = clip.framing ?? DEFAULT_FRAMING;
  const masks = clip.masks ?? [];
  const volume = clip.volume ?? 100;
  const duckOthers = clip.duckOthers ?? null;
  const locked = disabled || clip.locked;
  const band = subtitleBand(media ?? {});
  const hasPicture = media?.kind === 'video' || media?.kind === 'image';
  const hasSound = media?.kind === 'video' || media?.kind === 'audio';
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
          title="Framing"
          actions={
            <Button
              size="sm"
              variant="ghost"
              disabled={locked || !clip.framing}
              onClick={() => send(planFraming([clip.id], null))}
            >
              Reset
            </Button>
          }
        >
          <Segmented
            ariaLabel="Framing"
            value={framing.mode}
            disabled={locked}
            options={[
              { value: 'fit', label: 'Whole picture' },
              { value: 'fill', label: 'Fill frame' },
            ]}
            onChange={(mode) => commitFraming({ ...framing, mode, zoom: 1, x: 0, y: 0 })}
          />
          <RangeField
            label="Zoom"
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
                ['X', 'Left–right', 'x'],
                ['Y', 'Up–down', 'y'],
              ] as const
            ).map(([label, name, axis]) => (
              <NumberField
                key={axis}
                label={label}
                ariaLabel={`${name}, exact value`}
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
          <p className="kator-inspector-hint">Drag the picture in the preview to move it.</p>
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
              {`Use on ${siblings.length === 1 ? 'the other clip' : `all ${String(siblings.length + 1)} clips`} on this track`}
            </Button>
          ) : null}
        </InspectorSection>
      ) : null}

      {hasPicture && media?.width ? (
        <InspectorSection
          title="Covered areas"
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
              <span>Cover subtitles</span>
            </Button>
          }
        >
          {masks.length === 0 ? (
            <p className="kator-inspector-hint">
              Hide subtitles or a logo that are part of the picture.
            </p>
          ) : (
            <>
              <ul className="kator-mask-list">
                {masks.map((mask, index) => (
                  <li key={index} className="kator-mask-list__row">
                    <Segmented
                      ariaLabel={`Covered area ${String(index + 1)} style`}
                      value={mask.mode}
                      disabled={locked}
                      options={[
                        { value: 'blur', label: 'Blur' },
                        { value: 'solid', label: 'Black' },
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
                      aria-label={`Remove covered area ${String(index + 1)}`}
                      title="Remove"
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
              <p className="kator-inspector-hint">Drag or resize the outline in the preview.</p>
              {siblings.length > 0 ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={locked}
                  onClick={() =>
                    send(planMasks(siblings.map((other) => other.id).slice(0, 100), masks))
                  }
                >
                  {`Cover ${siblings.length === 1 ? 'the other clip' : `all ${String(siblings.length + 1)} clips`} the same way`}
                </Button>
              ) : null}
            </>
          )}
        </InspectorSection>
      ) : null}

      {hasSound ? (
        <InspectorSection title="Sound">
          {audioTracks &&
          media?.kind === 'video' &&
          (media.container === 'matroska' || media.audioStreamIndex !== undefined) ? (
            <AudioTrackSection media={media} api={audioTracks} disabled={disabled} />
          ) : null}
          <RangeField
            label="Volume"
            value={volume}
            min={0}
            max={100}
            step={1}
            unit="%"
            disabled={locked}
            onChange={(next) => onDraft({ kind: 'clip', clipId: clip.id, volume: next })}
            onCommit={(next) => send(planClipAudio(clip.id, next, duckOthers))}
          />
          <CheckField
            label="Lower other tracks while this plays"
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
        </InspectorSection>
      ) : null}
    </>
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
          ariaLabel={`Covered area ${String(index + 1)} ${key}, percent`}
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
  const [value, setValue] = useState(level);
  return (
    <RangeField
      label="Others at"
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
