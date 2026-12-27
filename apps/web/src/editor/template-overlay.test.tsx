// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import type { RationalTime } from '@kator/contracts';
import {
  createRationalTime,
  parseFilmComposition,
  templateOffset,
  templateOpacity,
  templateSlide,
  validateAndCompileEditBatch,
} from '@kator/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PreviewMonitor, type PreviewMonitorProps } from './PreviewMonitor.js';
import {
  MAX_CONCURRENT_TEMPLATE_LOADS,
  MAX_LOADED_TEMPLATES,
  TEMPLATE_BUSY_RETRY_MS,
  TEMPLATE_RETRY_DELAYS_MS,
  activeTemplates,
  type TemplateImageLoader,
} from './template-overlay.js';
import {
  projectSnapshotToWorkspaceView,
  stageOf,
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
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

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
    template: { templateId: 'lower_third' },
    ...extra,
  };
}

function picture(id: string, start: number, frames: number): TimelineClipView {
  return {
    id,
    mediaId: 'm1',
    trackId: 'v1',
    label: id,
    startTime: t(start),
    durationTime: t(frames),
    locked: false,
    missing: false,
  };
}

const VIDEO = picture('c1', 0, 100);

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
    tracks: [
      { id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false },
      { id: 'v2', label: 'V2', kind: 'video', locked: false, muted: false },
    ],
    clips,
    ...extra,
  } satisfies WorkspaceProjectView;
}

const loaded = (durationSeconds = 1) => ({ image: new Blob(['png']), durationSeconds });

describe('activeTemplates', () => {
  it('gives the template-local time on the half-open interval, including split parts', () => {
    // One 1 s template from frame 10, split at frame 21 into two clips.
    const first = templateClip('lt', 10, 11);
    const second = templateClip('lt-b', 21, 14, { sourceIn: t(11), sourceOut: t(25) });
    const view = project([VIDEO, first, second]);
    const at = (frame: number) =>
      activeTemplates(view, t(frame)).map((v) => [v.clip.id, Number(v.localSeconds.toFixed(6))]);
    expect(at(9)).toEqual([]);
    expect(at(10)).toEqual([['lt', 0]]);
    expect(at(20)).toEqual([['lt', 0.4]]);
    expect(at(21)).toEqual([['lt-b', 0.44]]);
    expect(at(34)).toEqual([['lt-b', 0.96]]);
    expect(at(35)).toEqual([]);
  });

  it('stacks as export does: the topmost picture covers templates beneath it', () => {
    // Two overlapping pictures with a title between them. The monitor plays the first
    // picture it finds (A); export draws B on top of the title, so the title is covered.
    const view = project([
      picture('A', 0, 100),
      templateClip('title', 0, 50),
      picture('B', 0, 100),
    ]);
    expect(activeTemplates(view, t(20))).toEqual([]);
    // Once B ends, the title is the top layer again.
    const shorter = project([
      picture('A', 0, 100),
      templateClip('title', 0, 50),
      picture('B', 0, 10),
    ]);
    expect(activeTemplates(shorter, t(20)).map((v) => v.clip.id)).toEqual(['title']);
    // Across tracks: a picture on a later track covers a template on an earlier one.
    const crossTrack = project([
      templateClip('title', 0, 50),
      { ...picture('B', 0, 100), trackId: 'v2' },
    ]);
    expect(activeTemplates(crossTrack, t(20))).toEqual([]);
  });

  it('leaves out hidden tracks, and hidden pictures cover nothing', () => {
    const hiddenV2 = {
      id: 'v2',
      label: 'V2',
      kind: 'video' as const,
      locked: false,
      muted: false,
      hidden: true,
    };
    const v1 = { id: 'v1', label: 'V1', kind: 'video' as const, locked: false, muted: false };
    const coveredByHidden = project(
      [templateClip('title', 0, 50), { ...picture('B', 0, 100), trackId: 'v2' }],
      { tracks: [v1, hiddenV2] },
    );
    expect(activeTemplates(coveredByHidden, t(20)).map((v) => v.clip.id)).toEqual(['title']);
    const hiddenTemplate = project([VIDEO, { ...templateClip('title', 0, 50), trackId: 'v2' }], {
      tracks: [v1, hiddenV2],
    });
    expect(activeTemplates(hiddenTemplate, t(20))).toEqual([]);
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

const templateImgs = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLImageElement>('img[data-template-clip]'),
];

describe('preview template layer', () => {
  it('steps through the entrance export plays, then shows the finished title', async () => {
    const sheet = {
      frames: 5,
      fps: 25,
      columns: 2,
      rows: 3,
      cell: { w: 100, h: 50 },
      box: { x: 192, y: 108, w: 960, h: 540 },
    };
    const loader = vi.fn<TemplateImageLoader>(() =>
      Promise.resolve({
        ...loaded(1),
        motion: 'words_rise' as const,
        entrance: { image: new Blob(['sheet']), sheet },
      }),
    );
    const { view, props } = renderPreview({ loadTemplateImage: loader, playhead: t(10) });
    await act(async () => {});
    const entering = () => view.container.querySelector<HTMLElement>('[data-title-entrance]');
    // The first frame is not faded: each word has its own way in.
    expect(entering()?.dataset['frame']).toBe('0');
    expect(entering()?.style.opacity).toBe('1');
    expect(entering()?.style.left).toBe('10%');
    expect(entering()?.style.width).toBe('50%');
    expect(templateImgs(view.container)).toHaveLength(0);
    view.rerender(<PreviewMonitor {...props} playhead={t(13)} />);
    expect(entering()?.dataset['frame']).toBe('3');
    expect(entering()?.style.backgroundSize).toBe('200% 300%');
    expect(entering()?.style.backgroundPosition).toBe('100% 50%');
    view.rerender(<PreviewMonitor {...props} playhead={t(15)} />);
    expect(entering()).toBeNull();
    expect(templateImgs(view.container)[0]?.style.opacity).toBe('1');
    // Nothing is fetched again while it plays.
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('keeps playing the video beneath and fades with the server-reported duration', async () => {
    // The server reports a 2 s template (e.g. a split first-version clip whose shot file
    // states it); the clip's own 1 s range must not be used.
    const loader = vi.fn<TemplateImageLoader>(() => Promise.resolve(loaded(2)));
    const { view, props } = renderPreview({ loadTemplateImage: loader, playhead: t(13) });
    expect(view.container.querySelector('video')?.getAttribute('src')).toContain('/media/m1');
    expect(screen.getByText('Preparing template')).toBeTruthy();
    await act(async () => {});
    expect(loader).toHaveBeenCalledWith('lt', 'rev-0002', expect.any(AbortSignal));
    expect(Number(templateImgs(view.container)[0]!.style.opacity)).toBeCloseTo(
      templateOpacity(3 / 25, 2),
      9,
    );
    // Frame 33 is 0.92 s in: fully opaque in a 2 s template, mid-fade in a 1 s one.
    view.rerender(<PreviewMonitor {...props} loadTemplateImage={loader} playhead={t(33)} />);
    expect(templateImgs(view.container)[0]!.style.opacity).toBe('1');
    // Scrubbing backwards recomputes opacity from the playhead; no timers or transitions.
    view.rerender(<PreviewMonitor {...props} loadTemplateImage={loader} playhead={t(11)} />);
    expect(Number(templateImgs(view.container)[0]!.style.opacity)).toBeCloseTo(
      templateOpacity(1 / 25, 2),
      9,
    );
    view.rerender(<PreviewMonitor {...props} loadTemplateImage={loader} playhead={t(35)} />);
    expect(templateImgs(view.container)).toEqual([]);
  });

  it('slides a moving template from the playhead, in stage pixels', async () => {
    const loader = vi.fn<TemplateImageLoader>(() =>
      Promise.resolve({ ...loaded(1), motion: 'slide_up' }),
    );
    const { view, props } = renderPreview({ loadTemplateImage: loader, playhead: t(12) });
    await act(async () => {});
    const stage = stageOf(props.project);
    const offset = templateOffset(templateSlide('slide_up', 1, stage), 2 / 25).y;
    expect(offset).toBeGreaterThan(0);
    const { transform } = templateImgs(view.container)[0]!.style;
    expect(transform).toMatch(/^translate\(0%, [\d.]+%\)$/);
    expect(parseFloat(transform.slice('translate(0%, '.length))).toBeCloseTo(
      (offset / stage.height) * 100,
      3,
    );
    view.rerender(<PreviewMonitor {...props} loadTemplateImage={loader} playhead={t(22)} />);
    expect(templateImgs(view.container)[0]!.style.transform).toBe('');
  });

  it('never shows an image from another revision', async () => {
    let resolveSecond: (value: ReturnType<typeof loaded>) => void = () => undefined;
    const loader = vi.fn<TemplateImageLoader>((_id, revision) =>
      revision === 'rev-0002'
        ? Promise.resolve(loaded())
        : new Promise((resolve) => {
            resolveSecond = resolve;
          }),
    );
    const { view, props } = renderPreview({ loadTemplateImage: loader });
    await act(async () => {});
    const oldSrc = templateImgs(view.container)[0]!.src;
    const next = { ...props.project!, revision: 'rev-0003' };
    view.rerender(<PreviewMonitor {...props} project={next} loadTemplateImage={loader} />);
    expect(templateImgs(view.container)).toEqual([]);
    expect(screen.getByText('Preparing template')).toBeTruthy();
    await act(async () => {
      resolveSecond(loaded());
    });
    expect(templateImgs(view.container)[0]!.src).not.toBe(oldSrc);
  });

  it('loads templates on screen first, a few at a time', async () => {
    // 20 templates: 3 on screen at frame 60, the rest elsewhere on the timeline.
    const clips = [VIDEO];
    for (let i = 0; i < 17; i += 1) clips.push(templateClip(`far-${String(i)}`, 200 + i * 30, 25));
    clips.push(
      templateClip('on-a', 50, 25),
      templateClip('on-b', 55, 25),
      templateClip('on-c', 58, 25),
    );
    const pending: (() => void)[] = [];
    const order: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const loader = vi.fn<TemplateImageLoader>(
      (id) =>
        new Promise((resolve) => {
          order.push(id);
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          pending.push(() => {
            inFlight -= 1;
            resolve(loaded());
          });
        }),
    );
    const { view } = renderPreview({
      project: project(clips),
      playhead: t(60),
      loadTemplateImage: loader,
    });
    for (let i = 0; i < 40 && pending.length > 0; i += 1) {
      await act(async () => {
        pending.shift()!();
      });
    }
    expect(maxInFlight).toBe(MAX_CONCURRENT_TEMPLATE_LOADS);
    expect(order.slice(0, 3).sort()).toEqual(['on-a', 'on-b', 'on-c']);
    expect(order).toHaveLength(MAX_LOADED_TEMPLATES);
    expect(templateImgs(view.container).map((img) => img.dataset['templateClip'])).toEqual([
      'on-a',
      'on-b',
      'on-c',
    ]);
  });

  it('retries while the server queue is full, then shows an explicit busy state', async () => {
    vi.useFakeTimers();
    const busy = Object.assign(new Error('queue full'), { code: 'MEDIA_JOB_QUEUE_FULL' });
    let failures = 2;
    const loader = vi.fn<TemplateImageLoader>(() =>
      failures-- > 0 ? Promise.reject(busy) : Promise.resolve(loaded()),
    );
    const { view } = renderPreview({ loadTemplateImage: loader });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        TEMPLATE_RETRY_DELAYS_MS[0]! + TEMPLATE_RETRY_DELAYS_MS[1]!,
      );
    });
    expect(loader).toHaveBeenCalledTimes(3);
    expect(templateImgs(view.container)).toHaveLength(1);
    cleanup();

    let busyFor = TEMPLATE_RETRY_DELAYS_MS.length + 1;
    const recovering = vi.fn<TemplateImageLoader>(() =>
      busyFor-- > 0 ? Promise.reject(busy) : Promise.resolve(loaded()),
    );
    const second = renderPreview({ loadTemplateImage: recovering });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TEMPLATE_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0));
    });
    expect(recovering).toHaveBeenCalledTimes(TEMPLATE_RETRY_DELAYS_MS.length + 1);
    const status = screen.getByText('Template unavailable: lt');
    expect(status.closest('[role="status"]')?.getAttribute('title')).toMatch(/busy/);
    // It is never left waiting: the slower retry draws the template once the server has room.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TEMPLATE_BUSY_RETRY_MS);
    });
    expect(recovering).toHaveBeenCalledTimes(TEMPLATE_RETRY_DELAYS_MS.length + 2);
    expect(templateImgs(second.view.container)).toHaveLength(1);
    expect(screen.queryByText('Template unavailable: lt')).toBeNull();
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
    expect(loader).toHaveBeenCalledTimes(1);
    expect(templateImgs(view.container)).toEqual([]);
    const status = screen.getByText('Template unavailable: lt');
    expect(status.closest('[role="status"]')?.getAttribute('title')).toContain('does not fit');
  });

  it('says so when more templates overlap than the preview holds', async () => {
    const clips = [VIDEO];
    for (let i = 0; i < MAX_LOADED_TEMPLATES + 2; i += 1)
      clips.push(templateClip(`t-${String(i)}`, 0, 50));
    const loader = vi.fn<TemplateImageLoader>(() => Promise.resolve(loaded()));
    const { view } = renderPreview({ project: project(clips), loadTemplateImage: loader });
    for (let i = 0; i < 10; i += 1) await act(async () => {});
    expect(templateImgs(view.container)).toHaveLength(MAX_LOADED_TEMPLATES);
    // The topmost ones are drawn.
    expect(templateImgs(view.container).at(-1)!.dataset['templateClip']).toBe(
      `t-${String(MAX_LOADED_TEMPLATES + 1)}`,
    );
    expect(
      screen.getByText(
        `Preview shows the top ${String(MAX_LOADED_TEMPLATES)} of ${String(MAX_LOADED_TEMPLATES + 2)} overlapping templates; export draws all`,
      ),
    ).toBeTruthy();
  });

  it('shows a black frame where nothing is on the timeline, as export draws none', async () => {
    const loader = vi.fn<TemplateImageLoader>(() => Promise.resolve(loaded()));
    const { view, props } = renderPreview({
      project: project([templateClip('title', 10, 25)]),
      loadTemplateImage: loader,
    });
    await act(async () => {});
    expect(templateImgs(view.container)).toHaveLength(1);
    expect(screen.queryByText('Paused')).toBeNull();
    view.rerender(<PreviewMonitor {...props} loadTemplateImage={loader} playhead={t(40)} />);
    expect(templateImgs(view.container)).toHaveLength(0);
    expect(screen.queryByText('Paused')).toBeNull();
  });

  it('renders nothing extra for projects without templates', () => {
    const loader = vi.fn<TemplateImageLoader>();
    const { view } = renderPreview({ project: project([VIDEO]), loadTemplateImage: loader });
    expect(templateImgs(view.container)).toEqual([]);
    expect(view.container.querySelector('.kator-preview-template-status')).toBeNull();
    expect(loader).not.toHaveBeenCalled();
  });
});

describe('template clips in the workspace view', () => {
  it('marks template clips, including split parts, so they are not played as media', () => {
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
