import { createRationalTime } from '@kator/core';
import type { MediaItemView, TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

export interface DevLocalMediaEntry {
  readonly name: string;
  readonly kind: 'video' | 'audio' | 'image';
  readonly url: string;
  readonly thumbnailUrl?: string | undefined;
  readonly sizeBytes: number;
}

function formatMediaClipLabel(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').replace(/_/g, ' ');
}

/**
 * Builds a read-only dev workspace projection from a local media manifest served by Vite dev middleware.
 */
export function buildLocalMediaWorkspaceView(
  entries: readonly DevLocalMediaEntry[],
): WorkspaceProjectView {
  const fpsNumerator = 24;
  const fpsDenominator = 1;

  const media: MediaItemView[] = entries.map((entry, index) => {
    const durationSeconds = entry.kind === 'image' ? 3 : 10;
    return {
      id: `local-${index + 1}`,
      name: entry.name,
      kind: entry.kind,
      durationSeconds,
      timebaseNumerator: fpsNumerator,
      timebaseDenominator: fpsDenominator,
      status: 'ready',
      thumbnailUrl: entry.thumbnailUrl ?? (entry.kind === 'image' ? entry.url : undefined),
      previewUrl: entry.url,
    };
  });

  const clips: TimelineClipView[] = [];
  let videoCursorTicks = 0;

  const videoMedia = media.filter((item) => item.kind === 'video').slice(0, 4);
  const imageMedia = media.filter((item) => item.kind === 'image').slice(0, 2);
  const audioMedia = media.filter((item) => item.kind === 'audio');

  for (const item of [...videoMedia, ...imageMedia]) {
    const durationTicks = Math.round(item.durationSeconds * fpsNumerator);
    clips.push({
      id: `clip-${item.id}`,
      mediaId: item.id,
      trackId: 'v1',
      label: formatMediaClipLabel(item.name),
      startTime: createRationalTime(String(videoCursorTicks), fpsNumerator, fpsDenominator),
      durationTime: createRationalTime(String(durationTicks), fpsNumerator, fpsDenominator),
      locked: false,
      missing: false,
      thumbnailUrl: item.thumbnailUrl,
    });
    videoCursorTicks += durationTicks;
  }

  let audioCursorTicks = 0;
  for (const item of audioMedia) {
    const durationTicks = Math.round(item.durationSeconds * fpsNumerator);
    clips.push({
      id: `clip-${item.id}`,
      mediaId: item.id,
      trackId: 'a1',
      label: formatMediaClipLabel(item.name),
      startTime: createRationalTime(String(audioCursorTicks), fpsNumerator, fpsDenominator),
      durationTime: createRationalTime(String(durationTicks), fpsNumerator, fpsDenominator),
      locked: false,
      missing: false,
    });
    audioCursorTicks += durationTicks;
  }

  return {
    projectId: 'proj-local-dev',
    projectName: 'Local Media Test',
    revision: 'rev-local-0001',
    fpsNumerator,
    fpsDenominator,
    media,
    tracks: [
      { id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false },
      { id: 'a1', label: 'A1 Audio', kind: 'audio', locked: false, muted: false },
    ],
    clips,
  };
}

/**
 * Returns true when running in development mode with `?fixture=local`.
 */
export function isLocalFixtureRequested(search: string, isDev: boolean): boolean {
  if (!isDev) return false;
  const params = new URLSearchParams(search);
  return params.get('fixture') === 'local';
}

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
      durationSeconds: 4.0,
      timebaseNumerator: 30000,
      timebaseDenominator: 1001,
      status: 'ready',
      thumbnailUrl: '/dev-fixtures/intro-aerial.jpg',
      previewUrl: '/dev-fixtures/intro-aerial.mp4',
    },
    {
      id: 'm2',
      name: 'interview-cam-a.mp4',
      kind: 'video',
      durationSeconds: 5.0,
      timebaseNumerator: 30000,
      timebaseDenominator: 1001,
      status: 'ready',
      thumbnailUrl: '/dev-fixtures/interview-cam-a.jpg',
      previewUrl: '/dev-fixtures/interview-cam-a.mp4',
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
      thumbnailUrl: '/dev-fixtures/intro-aerial.jpg',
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
      thumbnailUrl: '/dev-fixtures/interview-cam-a.jpg',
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
