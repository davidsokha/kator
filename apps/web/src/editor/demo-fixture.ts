import { createRationalTime } from '@kator/core';
import type { WorkspaceProjectView } from './workspace-store.js';

/**
 * Synthetic read-only fixture enabled only in dev/test via `?fixture=demo` for manual UX review
 * and browser interaction testing. Never used as production default project state.
 */
export const DEMO_WORKSPACE_FIXTURE: WorkspaceProjectView = {
  projectId: 'proj-demo-fixture',
  projectName: 'Gate 4 Review Fixture',
  revision: 'rev-0004',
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

/**
 * Resolves the synthetic demo fixture strictly in development/test contexts (`isDev === true`)
 * when `?fixture=demo` is present; always returns `null` in production builds.
 */
export function resolveDevDemoFixture(search: string, isDev: boolean): WorkspaceProjectView | null {
  if (!isDev) return null;
  const params = new URLSearchParams(search);
  return params.get('fixture') === 'demo' ? DEMO_WORKSPACE_FIXTURE : null;
}
