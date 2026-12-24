import type { TimelineMarker } from '@kator/contracts';
import { MARKER_NAME_MAX, rationalTimeToSeconds } from '@kator/core';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { MarkerIcon } from '../ui/icons.js';
import { Button, Input, Popover } from '../ui/primitives.js';
import type { PlannedEdit } from './edit-planning.js';
import { planRemoveMarker, planRenameMarker } from './marker-planning.js';

export interface TimelineMarkersProps {
  readonly markers: readonly TimelineMarker[];
  readonly zoomPxPerSecond: number;
  /** Space before time zero in the ruler lane. */
  readonly leadPx: number;
  readonly formatTime: (marker: TimelineMarker) => string;
  /** The marker whose name is being edited. */
  readonly openMarkerId: string | null;
  readonly onOpenMarkerChange: (markerId: string | null) => void;
  readonly onSeek: (marker: TimelineMarker) => void;
  readonly onSubmitEdit?: ((plan: PlannedEdit) => Promise<unknown>) | undefined;
  readonly disabled: boolean;
}

/** Closest two flags may stand; between them the ruler stays free to press. */
const MIN_FLAG_GAP_PX = 24;

/**
 * Markers that get a flag. Where unnamed ones (such as beats) crowd together, the rest are drawn as
 * ticks until the timeline is zoomed in. Named ones and the open one always have a flag.
 */
export function flaggedMarkers(
  markers: readonly TimelineMarker[],
  zoomPxPerSecond: number,
  openMarkerId: string | null,
): ReadonlySet<string> {
  const x = (marker: TimelineMarker) => rationalTimeToSeconds(marker.at) * zoomPxPerSecond;
  const always = markers.filter((marker) => marker.name || marker.markerId === openMarkerId);
  const flagged = new Set(always.map((marker) => marker.markerId));
  let last = -Infinity;
  let next = 0;
  for (const marker of markers) {
    if (flagged.has(marker.markerId)) {
      last = x(marker);
      continue;
    }
    while (next < always.length && x(always[next]!) < x(marker)) next += 1;
    const ahead = always[next];
    if (x(marker) - last < MIN_FLAG_GAP_PX) continue;
    if (ahead && x(ahead) - x(marker) < MIN_FLAG_GAP_PX) continue;
    flagged.add(marker.markerId);
    last = x(marker);
  }
  return flagged;
}

/** Markers on the timeline ruler. Choosing one goes to it and opens its name. */
export function TimelineMarkers({
  markers,
  zoomPxPerSecond,
  leadPx,
  formatTime,
  openMarkerId,
  onOpenMarkerChange,
  onSeek,
  onSubmitEdit,
  disabled,
}: TimelineMarkersProps) {
  const { t } = useI18n();
  const flagged = flaggedMarkers(markers, zoomPxPerSecond, openMarkerId);
  return markers.map((marker) => {
    const left = leadPx + rationalTimeToSeconds(marker.at) * zoomPxPerSecond;
    if (!flagged.has(marker.markerId)) {
      return (
        <div
          key={marker.markerId}
          className="kator-timeline-marker-tick"
          data-marker-id={marker.markerId}
          style={{ left: `${String(left)}px` }}
          aria-hidden="true"
        />
      );
    }
    const time = formatTime(marker);
    const label = marker.name
      ? t('timeline.marker.named', { name: marker.name, time })
      : t('timeline.marker.unnamed', { time });
    return (
      <div
        key={marker.markerId}
        className="kator-timeline-marker"
        data-marker-id={marker.markerId}
        style={{ left: `${String(left)}px` }}
        // The ruler below scrubs from wherever it is pressed.
        onPointerDown={(event) => event.stopPropagation()}
      >
        <Popover
          open={openMarkerId === marker.markerId}
          onOpenChange={(open) => {
            if (open) onSeek(marker);
            onOpenMarkerChange(open ? marker.markerId : null);
          }}
          triggerLabel={<MarkerIcon size={12} />}
          triggerClassName="kator-timeline-marker__flag"
          triggerAriaLabel={label}
          triggerTitle={label}
          ariaLabel={t('timeline.marker.editAria')}
          side="top"
          align="center"
          width={240}
        >
          <MarkerForm
            marker={marker}
            time={time}
            disabled={disabled || !onSubmitEdit}
            onSubmit={(plan) => {
              if (plan) void onSubmitEdit?.(plan);
              onOpenMarkerChange(null);
            }}
          />
        </Popover>
      </div>
    );
  });
}

function MarkerForm({
  marker,
  time,
  disabled,
  onSubmit,
}: {
  readonly marker: TimelineMarker;
  readonly time: string;
  readonly disabled: boolean;
  readonly onSubmit: (plan: PlannedEdit | null) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(marker.name);
  useEffect(() => setName(marker.name), [marker.name]);
  return (
    <form
      className="kator-timeline-marker__form"
      onSubmit={(event) => {
        event.preventDefault();
        const plan = planRenameMarker(marker, name);
        onSubmit(plan.ok ? plan : null);
      }}
    >
      <span className="kator-section-label">{t('timeline.marker.unnamed', { time })}</span>
      <Input
        ariaLabel={t('timeline.marker.nameLabel')}
        placeholder={t('timeline.marker.nameLabel')}
        value={name}
        disabled={disabled}
        onValueChange={(value) => setName(value.slice(0, MARKER_NAME_MAX))}
      />
      <div className="kator-timeline-marker__actions">
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => {
            const plan = planRemoveMarker(marker.markerId);
            if (plan.ok) onSubmit(plan);
          }}
        >
          {t('timeline.marker.remove')}
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={disabled}>
          {t('timeline.marker.save')}
        </Button>
      </div>
    </form>
  );
}
