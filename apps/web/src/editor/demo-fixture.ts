import { createRationalTime } from '@kator/core';
import type { WorkspaceProjectView } from './workspace-store.js';

/**
 * Synthetic read-only fixture enabled only via `?fixture=demo` for manual UX review
 * and browser interaction testing. Never used as production default project state.
 */
export const DEMO_WORKSPACE_FIXTURE: WorkspaceProjectView = {
  projectId: 'proj-demo-fixture',
  projectName: 'Gate 4 Review Fixture',
  revision: 4,
  fpsNumerator: 30000,
  fpsDenominator: 1001,
  media: [
    {
      id: 'm1',
      name: 'intro-aerial.mp4',
      kind: 'video',
      durationSeconds: 8.5,
      timebaseNumerator: 30000,
      timebaseDenominator: 1001,
      status: 'ready',
    },
    {
      id: 'm2',
      name: 'interview-cam-a.mp4',
      kind: 'video',
      durationSeconds: 14.0,
      timebaseNumerator: 30000,
      timebaseDenominator: 1001,
      status: 'ready',
    },
    {
      id: 'm3',
      name: 'broll-missing.mp4',
      kind: 'video',
      durationSeconds: 5.0,
      timebaseNumerator: 30000,
      timebaseDenominator: 1001,
      status: 'missing',
    },
    {
      id: 'm4',
      name: 'narration-mix.wav',
      kind: 'audio',
      durationSeconds: 12.0,
      timebaseNumerator: 48000,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: [
    { id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false },
    { id: 't1', label: 'T1 Title', kind: 'overlay', locked: false, muted: false },
    { id: 'a1', label: 'A1 Audio', kind: 'audio', locked: true, muted: false },
  ],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'Intro Aerial',
      startTime: createRationalTime('0', 30000, 1001),
      durationTime: createRationalTime('120', 30000, 1001),
      locked: false,
      missing: false,
    },
    {
      id: 'c2',
      mediaId: 'm2',
      trackId: 'v1',
      label: 'Interview A',
      startTime: createRationalTime('120', 30000, 1001),
      durationTime: createRationalTime('150', 30000, 1001),
      locked: true,
      missing: false,
    },
    {
      id: 'c3',
      mediaId: 'm3',
      trackId: 'v1',
      label: 'Offline B-Roll',
      startTime: createRationalTime('270', 30000, 1001),
      durationTime: createRationalTime('90', 30000, 1001),
      locked: false,
      missing: true,
    },
    {
      id: 'c4',
      mediaId: 'm4',
      trackId: 'a1',
      label: 'Narration Bed',
      startTime: createRationalTime('0', 30000, 1001),
      durationTime: createRationalTime('360', 30000, 1001),
      locked: true,
      missing: false,
    },
  ],
};
