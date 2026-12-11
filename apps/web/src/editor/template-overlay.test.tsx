// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import type { RationalTime } from '@kator/contracts';
import {
  createRationalTime,
  parseFilmComposition,
  templateOpacity,
  validateAndCompileEditBatch,
} from '@kator/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PreviewMonitor, type PreviewMonitorProps } from './PreviewMonitor.js';
import { visibleTemplates, type TemplateImageLoader } from './template-overlay.js';
import {
  projectSnapshotToWorkspaceView,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';

let urlCounter = 0;
beforeAll(() => {
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: () => Promise.resolve(),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
    configurable: true,
    value: () => undefined,
  });
  // jsdom has no object URLs.
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: () => `blob:kator-test/${String((urlCounter += 1))}`,
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined });
});
afterEach(() => cleanup());

const t = (frames: number): RationalTime => createRationalTime(String(frames), 25, 1);

function templateClip(
  id: string,
  start: number,
  frames: number,
  extra: Partial<TimelineClipView> = {},
): TimelineClipView {
  return {
    id,
    mediaId: `shots/${id}.html`,
    trackId: 'v1',
    label: id,
    startTime: t(start),
    durationTime: t(frames),
    sourceIn: t(0),
    sourceOut: t(frames),
    locked: false,
    missing: false,
    template: { templateId: 'lower_third', durationSeconds: frames / 25 },
    ...extra,
  };
}

const VIDEO: TimelineClipView = {
  id: 'c1',
  mediaId: 'm1',
  trackId: 'v1',
  label: 'clip-a',
  startTime: t(0),
  durationTime: t(100),
  locked: false,
  missing: false,
};

function project(clips: TimelineClipView[], extra: Partial<WorkspaceProjectView> = {}) {
  return {
    projectId: 'proj',
    projectName: 'Templates',
    revision: 'rev-0002',
    fpsNumerator: 25,
    fpsDenominator: 1,
    media: [
      {
        id: 'm1',
        name: 'clip-a.mp4',
        kind: 'video',
        durationSeconds: 4,
        timebaseNumerator: 25,
        timebaseDenominator: 1,
        status: 'ready',
        previewUrl: 'http://127.0.0.1:4173/api/projects/proj/media/m1?grant=g',
      },
    ],
    tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
    clips,
    ...extra,
  } satisfies WorkspaceProjectView;
}

describe('visibleTemplates', () => {
  it('follows the half-open interval and the shared fade, including split parts', () => {
    // One 1 s template from frame 10, split at frame 21 into two clips.
    const first = templateClip('lt', 10, 11, {
      template: { templateId: 'lower_third', durationSeconds: 1 },
    });
    const second = templateClip('lt-b', 21, 14, {
      sourceIn: t(11),
      sourceOut: t(25),
      template: { templateId: 'lower_third', durationSeconds: 1 },
    });
    const view = project([VIDEO, first, second]);
    const at = (frame: number) =>
      visibleTemplates(view, t(frame), 'c1').map((v) => [v.clip.id, v.opacity]);
    expect(at(9)).toEqual([]);
    expect(at(10)).toEqual([['lt', 0]]);
    expect(at(13)).toEqual([['lt', templateOpacity(3 / 25, 1)]]);
    expect(at(20)).toEqual([['lt', 1]]);
    expect(at(21)).toEqual([['lt-b', 1]]);
    expect(at(32)).toEqual([['lt-b', templateOpacity(22 / 25, 1)]]);
    expect(at(35)).toEqual([]);
  });

  it('leaves out hidden tracks and templates beneath the clip on screen', () => {
    const below = templateClip('below', 0, 50);
    const above = templateClip('above', 0, 50);
    const view = project([below, VIDEO, above]);
    expect(visibleTemplates(view, t(20), 'c1').map((v) => v.clip.id)).toEqual(['above']);
    expect(visibleTemplates(view, t(20), null).map((v) => v.clip.id)).toEqual(['below', 'above']);
    const hidden = project([VIDEO, above], {
      tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false, hidden: true }],
    });
    expect(visibleTemplates(hidden, t(20), null)).toEqual([]);
  });
});

function renderPreview(overrides: Partial<PreviewMonitorProps>) {
  const props: PreviewMonitorProps = {
    project: project([VIDEO, templateClip('lt', 10, 25)]),
    playhead: t(20),
    projectDuration: t(100),
    isPlaying: false,
    zoom: 'fit',
    onTogglePlay: vi.fn(),
    onStepFrames: vi.fn(),
    onSeekTime: vi.fn(),
    onJumpStart: vi.fn(),
    onJumpEnd: vi.fn(),
    onZoomChange: vi.fn(),
    onPlaybackStop: vi.fn(),
    ...overrides,
  };
  const view = render(<PreviewMonitor {...props} />);
  return { props, view };
}

const templateImg = (container: HTMLElement) =>
  container.querySelector<HTMLImageElement>('img[data-template-clip]');

describe('preview template layer', () => {
  it('keeps playing the video beneath and draws the template at its playhead opacity', async () => {
    const loader = vi.fn<TemplateImageLoader>(() => Promise.resolve(new Blob(['png'])));
    const { view, props } = renderPreview({ loadTemplateImage: loader, playhead: t(13) });
    // The template clip on v1 does not replace the video clip as the media being played.
    expect(view.container.querySelector('video')?.getAttribute('src')).toContain('/media/m1');
    expect(screen.getByText('Preparing template')).toBeTruthy();
    await act(async () => {});
    expect(loader).toHaveBeenCalledWith('lt', 'rev-0002', expect.any(AbortSignal));
    const img = templateImg(view.container)!;
    expect(Number(img.style.opacity)).toBeCloseTo(templateOpacity(3 / 25, 1), 9);
    expect(screen.queryByText('Preparing template')).toBeNull();

    // Scrubbing backwards recomputes opacity from the playhead; no timers or transitions.
    view.rerender(<PreviewMonitor {...props} loadTemplateImage={loader} playhead={t(11)} />);
    expect(Number(templateImg(view.container)!.style.opacity)).toBeCloseTo(
      templateOpacity(1 / 25, 1),
      9,
    );
    view.rerender(<PreviewMonitor {...props} loadTemplateImage={loader} playhead={t(35)} />);
    expect(templateImg(view.container)).toBeNull();
  });

  it('never shows an image from another revision', async () => {
    let resolveSecond: (blob: Blob) => void = () => undefined;
    const loader = vi.fn<TemplateImageLoader>((_id, revision) =>
      revision === 'rev-0002'
        ? Promise.resolve(new Blob(['old']))
        : new Promise<Blob>((resolve) => {
            resolveSecond = resolve;
          }),
    );
    const { view, props } = renderPreview({ loadTemplateImage: loader });
    await act(async () => {});
    const oldSrc = templateImg(view.container)!.src;

    const next = { ...props.project!, revision: 'rev-0003' };
    view.rerender(<PreviewMonitor {...props} project={next} loadTemplateImage={loader} />);
    expect(templateImg(view.container)).toBeNull();
    expect(screen.getByText('Preparing template')).toBeTruthy();
    await act(async () => {
      resolveSecond(new Blob(['new']));
    });
    expect(templateImg(view.container)!.src).not.toBe(oldSrc);
  });

  it('shows an explicit error when the server cannot draw the template', async () => {
    const loader = vi.fn<TemplateImageLoader>(() =>
      Promise.reject(
        Object.assign(new Error('Template prop "text" does not fit'), {
          code: 'TEMPLATE_PROPS_INVALID',
        }),
      ),
    );
    const { view } = renderPreview({ loadTemplateImage: loader });
    await act(async () => {});
    expect(templateImg(view.container)).toBeNull();
    const status = screen.getByText('Template unavailable: lt');
    expect(status.closest('[role="status"]')?.getAttribute('title')).toContain('does not fit');
  });

  it('renders nothing extra for projects without templates', () => {
    const loader = vi.fn<TemplateImageLoader>();
    const { view } = renderPreview({ project: project([VIDEO]), loadTemplateImage: loader });
    expect(templateImg(view.container)).toBeNull();
    expect(view.container.querySelector('.kator-preview-template-status')).toBeNull();
    expect(loader).not.toHaveBeenCalled();
  });
});

describe('template clips in the workspace view', () => {
  it('projects a template clip with its own duration, kept by split parts', () => {
    const timebase = { rateNumerator: 25, rateDenominator: 1 };
    const metadata = {
      schemaVersion: 1 as const,
      projectId: 'proj',
      name: 'Templates',
      defaultTimebase: timebase,
      activeRevision: 'rev-0001',
      locks: [],
      assets: [],
    };
    const html = `<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
</section>
</body></html>
`;
    const result = validateAndCompileEditBatch({
      html,
      metadata,
      currentRevision: 'rev-0001',
      request: {
        projectId: 'proj',
        baseRevision: 'rev-0001',
        requestId: 'tpl',
        actor: 'human',
        commands: [
          {
            kind: 'applyTemplate',
            clipId: 'lt',
            trackId: 'v1',
            at: t(10),
            duration: t(25),
            templateId: 'lower_third',
            version: 1,
            props: { text: 'Sokha Chan' },
          },
          { kind: 'split', clipId: 'lt', at: t(21), newClipId: 'lt-b' },
        ],
      },
    });
    const view = projectSnapshotToWorkspaceView({
      metadata,
      document: parseFilmComposition(result.nextHtml, timebase),
    });
    expect(view.clips.map((clip) => [clip.id, clip.missing, clip.template])).toEqual([
      ['lt', false, { templateId: 'lower_third', durationSeconds: 1 }],
      ['lt-b', false, { templateId: 'lower_third', durationSeconds: 1 }],
    ]);
  });
});
