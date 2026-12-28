import type { RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds, secondsToRationalTime } from '@kator/core';
import { useMemo } from 'react';
import { useI18n } from '../i18n/index.js';
import { keyframeParts } from './keyframe-view.js';
import { formatTimecode, type WorkspaceProjectView } from './workspace-store.js';

export interface TimelineKeyframesProps {
  readonly project: WorkspaceProjectView;
  readonly selectedClipIds: ReadonlySet<string>;
  readonly zoomPxPerSecond: number;
  /** Space before time zero in the ruler lane. */
  readonly leadPx: number;
  readonly onSeek: (time: RationalTime) => void;
}

/** The frames on which the given clips have keyframes, each once, in order. */
export function keyframeTimes(
  project: WorkspaceProjectView,
  clipIds: ReadonlySet<string>,
): readonly RationalTime[] {
  const times = new Map<string, RationalTime>();
  for (const clip of project.clips) {
    if (!clipIds.has(clip.id)) continue;
    const start = rationalTimeToSeconds(clip.startTime);
    const length = rationalTimeToSeconds(clip.durationTime);
    for (const part of keyframeParts(clip)) {
      const time = secondsToRationalTime(
        Math.max(0, start + part * length),
        project.fpsNumerator,
        project.fpsDenominator,
        'round',
      );
      times.set(time.ticks, time);
    }
  }
  return [...times.values()].sort((a, b) => rationalTimeToSeconds(a) - rationalTimeToSeconds(b));
}

/** Keyframes of the selected clips on the timeline ruler. Choosing one goes to it. */
export function TimelineKeyframes({
  project,
  selectedClipIds,
  zoomPxPerSecond,
  leadPx,
  onSeek,
}: TimelineKeyframesProps) {
  const { t } = useI18n();
  const times = useMemo(() => keyframeTimes(project, selectedClipIds), [project, selectedClipIds]);
  return times.map((time) => {
    const label = t('timeline.keyframeAt', { time: formatTimecode(time) });
    return (
      <button
        key={time.ticks}
        type="button"
        className="kator-timeline-keyframe"
        style={{ left: `${String(leadPx + rationalTimeToSeconds(time) * zoomPxPerSecond)}px` }}
        aria-label={label}
        title={label}
        // From the keyboard, the arrows beside each setting in the Inspector go between them.
        tabIndex={-1}
        // The ruler below scrubs from wherever it is pressed.
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => onSeek(time)}
      />
    );
  });
}
