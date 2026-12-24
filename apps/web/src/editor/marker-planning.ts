import type { TimelineMarker } from '@kator/contracts';
import { clipSettingPlan, fromFrames, toFrames, type EditPlan } from './edit-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

export function markerAt(project: WorkspaceProjectView, frame: number): TimelineMarker | undefined {
  return project.markers?.find((marker) => toFrames(marker.at, project) === frame);
}

export function planAddMarker(project: WorkspaceProjectView, frame: number): EditPlan {
  return clipSettingPlan('Add marker', [
    {
      kind: 'setMarkers',
      markers: [
        {
          markerId: `marker-${crypto.randomUUID().slice(0, 12)}`,
          at: fromFrames(Math.max(0, frame), project),
          name: '',
        },
      ],
    },
  ]);
}

export function planRenameMarker(marker: TimelineMarker, name: string): EditPlan {
  const next = name.trim();
  return clipSettingPlan(
    'Rename marker',
    next === marker.name ? [] : [{ kind: 'setMarkers', markers: [{ ...marker, name: next }] }],
  );
}

export function planRemoveMarker(markerId: string): EditPlan {
  return clipSettingPlan('Remove marker', [{ kind: 'removeMarker', markerId }]);
}

/** The frame of the marker before or after `frame`, or null when there is none. */
export function nextMarkerFrame(
  project: WorkspaceProjectView,
  frame: number,
  direction: -1 | 1,
): number | null {
  const frames = (project.markers ?? []).map((marker) => toFrames(marker.at, project));
  const ahead = frames.filter((at) => (at - frame) * direction > 0);
  if (!ahead.length) return null;
  return direction > 0 ? Math.min(...ahead) : Math.max(...ahead);
}
