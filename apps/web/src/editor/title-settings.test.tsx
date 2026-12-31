// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  ClipBlend,
  ClipFraming,
  ClipKeyframe,
  ClipShape,
  EditCommand,
} from '@kator/contracts';
import { DEFAULT_LOOK, titleBox } from '@kator/core';
import { planAlign } from './align-planning.js';
import { applyDraft } from './clip-draft.js';
import { copyClips, planPaste } from './clipboard-planning.js';
import type { PlannedEdit } from './edit-planning.js';
import { Film, t } from './film-fixture.test-support.js';
import { losesSettings } from './group-planning.js';
import { flatProject } from './group-view.js';
import { keyframedPlan, projectAtTime } from './keyframe-view.js';
import { pictureRect, shapeMaskId, shapeRect, titleLayout } from './picture-layout.js';
import { clipAtPreviewPoint, clipOutline } from './preview-hit-test.js';
import { PreviewTransform } from './PreviewTransform.js';
import { TemplateOverlays, type TemplateImageLoader } from './template-overlay.js';
import { TitleSections } from './TitleSections.js';
import { stageOf, type WorkspaceProjectView } from './workspace-store.js';

beforeAll(() => {
  Element.prototype.getAnimations ??= () => [];
  Object.assign(URL, { createObjectURL: () => 'blob:title', revokeObjectURL: () => undefined });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const PROPS = { text: 'CUT', size: 24, weight: 'heavy' };
const edit = (...commands: EditCommand[]): PlannedEdit => ({
  ok: true,
  commands,
  preview: { start: 0, length: 0 },
  summary: '',
});
/** A title over p1, from frame 24 to 72, with its words as the server sends them. */
function titled(...commands: EditCommand[]) {
  const film = new Film();
  film.run(
    edit(
      { kind: 'addTrack', trackId: 'v2', trackKind: 'video' },
      {
        kind: 'applyTemplate',
        clipId: 'cut',
        trackId: 'v2',
        at: t(24),
        duration: t(48),
        templateId: 'free_text',
        version: 1,
        props: PROPS,
      },
      ...commands,
    ),
  );
  return film;
}
const viewOf = (film: Film): WorkspaceProjectView => ({
  ...film.view,
  clips: film.view.clips.map((clip) =>
    clip.template ? { ...clip, template: { ...clip.template, props: PROPS } } : clip,
  ),
});
const place = (framing: ClipFraming): EditCommand => ({
  kind: 'setFraming',
  clipId: 'cut',
  framing,
});
const keys = (...keyframes: ClipKeyframe[]): EditCommand => ({
  kind: 'setKeyframes',
  clipId: 'cut',
  keyframes,
});
const TOP: ClipShape = { kind: 'rectangle', x: 0.5, y: -0.5, width: 4, height: 2 };
const mask = (shape: ClipShape): EditCommand => ({ kind: 'setShape', clipId: 'cut', shape });
const clipOf = (view: WorkspaceProjectView) => view.clips.find((clip) => clip.id === 'cut')!;

async function drawn(view: WorkspaceProjectView, frame: number) {
  const loadImage: TemplateImageLoader = async () => ({ image: new Blob([]), durationSeconds: 2 });
  const { container } = render(
    <TemplateOverlays project={view} playhead={t(frame)} loadImage={loadImage} />,
  );
  await waitFor(() => expect(container.querySelector('[data-template-clip="cut"]')).toBeTruthy());
  return container.querySelector<HTMLElement>('[data-template-clip="cut"]')!.style;
}

describe('a title in the preview', () => {
  it('moves, grows and turns around the middle of its words, and shows its mask', async () => {
    const film = titled(
      mask(TOP),
      keys(
        { atMs: 0, x: 0, zoom: 1, angle: 0, ease: 'linear' },
        { atMs: 1000, x: 0.2, zoom: 2, angle: 10 },
      ),
    );
    const view = viewOf(film);
    const style = await drawn(view, 36);
    expect(style.transform).toBe('translate(10%, 0%) rotate(5deg) scale(1.5)');
    const [across, down] = style.transformOrigin.split(' ').map(parseFloat);
    expect(across).toBeCloseTo(50, 1);
    expect(down).toBeCloseTo(50, 1);
    expect(style.mask).toContain(shapeMaskId('cut'));
  });

  it('keeps its fades until the opacity has keyframes, which then say all of it', async () => {
    const dim: EditCommand = {
      kind: 'setClipLook',
      clipId: 'cut',
      look: { ...DEFAULT_LOOK, opacity: 50 },
    };
    expect((await drawn(viewOf(titled(dim)), 24)).opacity).toBe('0');
    cleanup();
    expect((await drawn(viewOf(titled(dim)), 48)).opacity).toBe('0.5');
    cleanup();
    const hard = viewOf(titled(keys({ atMs: 0, opacity: 100 })));
    expect((await drawn(hard, 24)).opacity).toBe('1');
    cleanup();
    // Also while the opacity is being dragged.
    const look = { ...DEFAULT_LOOK, opacity: 70 };
    const dragged = applyDraft(hard, { kind: 'clip', clipId: 'cut', look });
    expect((await drawn(dragged, 24)).opacity).toBe('0.7');
  });

  it('stays on screen while it is moved, and goes when its words change', async () => {
    const answers: (() => void)[] = [];
    let count = 0;
    Object.assign(URL, { createObjectURL: () => `blob:${String((count += 1))}` });
    const loadImage: TemplateImageLoader = () =>
      new Promise((resolve) => {
        answers.push(() => resolve({ image: new Blob([]), durationSeconds: 2 }));
      });
    const show = (view: WorkspaceProjectView, revision: string) => (
      <TemplateOverlays project={{ ...view, revision }} playhead={t(48)} loadImage={loadImage} />
    );
    const plain = viewOf(titled());
    const { container, rerender } = render(show(plain, 'r1'));
    const picture = () => container.querySelector<HTMLImageElement>('[data-template-clip="cut"]');
    answers.shift()!();
    await waitFor(() => expect(picture()?.src).toBe('blob:1'));

    const moved = viewOf(titled(place({ mode: 'fit', zoom: 1, x: 0.2, y: 0 })));
    rerender(show(moved, 'r2'));
    expect(picture()?.src).toBe('blob:1');
    expect(picture()?.style.transform).toBe('translate(20%, 0%)');
    expect(screen.queryByText('Preparing template')).toBeNull();
    // A second change before the server has answered the first.
    rerender(show(plain, 'r3'));
    expect(picture()?.src).toBe('blob:1');
    answers.at(-1)!();
    await waitFor(() => expect(picture()?.src).toBe('blob:2'));

    const words = {
      ...plain,
      clips: plain.clips.map((clip) =>
        clip.template
          ? { ...clip, template: { ...clip.template, props: { ...PROPS, text: 'JOIN' } } }
          : clip,
      ),
    };
    rerender(show(words, 'r4'));
    expect(picture()).toBeNull();
    expect(screen.getByText('Preparing template')).toBeTruthy();
  });

  it('is clicked where it is shown', () => {
    const at = (view: WorkspaceProjectView, x: number, y: number) =>
      clipAtPreviewPoint(view, t(48), { x: x * 1920, y: y * 1080 })?.id;
    const plain = viewOf(titled());
    expect(at(plain, 0.5, 0.5)).toBe('cut');
    expect(at(plain, 0.8, 0.5)).toBe('p1');
    const moved = viewOf(titled(place({ mode: 'fit', zoom: 1, x: 0.3, y: 0 })));
    expect(at(moved, 0.5, 0.5)).toBe('p1');
    expect(at(moved, 0.8, 0.5)).toBe('cut');
    const upright = viewOf(titled(place({ mode: 'fit', zoom: 2, x: 0, y: 0, angle: 90 })));
    expect(at(upright, 0.5, 0.85)).toBe('cut');
    expect(at(upright, 0.75, 0.5)).toBe('p1');
    const cut = viewOf(titled(mask(TOP), place({ mode: 'fit', zoom: 1, x: 0, y: 0.2 })));
    expect(at(cut, 0.5, 0.68)).toBe('cut');
    expect(at(cut, 0.5, 0.72)).toBe('p1');
    expect(clipOutline(upright, clipOf(upright), t(48))?.angle).toBe(90);
  });

  it('has handles to move, resize and turn it, but no crop', () => {
    const view = viewOf(titled(mask(TOP), place({ mode: 'fit', zoom: 2, x: 0, y: 0 })));
    const handlers = {
      onDraftFraming: vi.fn(),
      onCommitFraming: vi.fn(),
      onDraftMasks: vi.fn(),
      onCommitMasks: vi.fn(),
      onDraftShape: vi.fn(),
      onCommitShape: vi.fn(),
      onCancel: vi.fn(),
    };
    const { container } = render(
      <PreviewTransform
        clip={clipOf(view)}
        media={undefined}
        stage={stageOf(view)}
        handlers={handlers}
      />,
    );
    expect(container.querySelectorAll('[data-picture-corner]')).toHaveLength(4);
    expect(container.querySelectorAll('[data-picture-turn]')).toHaveLength(4);
    expect(container.querySelectorAll('[data-picture-side]')).toHaveLength(0);
    expect(container.querySelector('.kator-transform__knob')).toBeTruthy();
    expect(container.querySelector('[data-shape-kind="rectangle"]')).toBeTruthy();
    // The mask is measured on the whole stage, twice as large around the words.
    expect(shapeRect(clipOf(view), undefined, stageOf(view))).toMatchObject({
      width: 3840,
      height: 2160,
    });
  });
});

describe('a blended title or group', () => {
  it('mixes with what is below in the preview, a group as one picture', async () => {
    const blend = (clipId: string, value: ClipBlend): EditCommand => ({
      ...{ kind: 'setClipBlend', clipId, blend: value },
    });
    const film = titled(blend('cut', 'multiply'));
    expect((await drawn(viewOf(film), 24)).mixBlendMode).toBe('multiply');
    film.run(
      edit(
        { kind: 'setClipBlend', clipId: 'cut', blend: null },
        { kind: 'makeGroup', groupId: 'g', clipIds: ['cut'], name: 'Words' },
      ),
    );
    const boxed = () => flatProject(film.view).clips.find(({ id }) => id === 'cut')?.piece?.boxed;
    expect(boxed()).toBe(false);
    film.run(edit(blend('g', 'screen')));
    expect(boxed()).toBe(true);
    // Taking the group apart would lose it, so Kator asks first.
    expect(losesSettings(film.clip('g'))).toBe(true);
  });
});

describe('a title in the Inspector', () => {
  function open(film: Film, frame: number) {
    let at = frame;
    const show = () => {
      const shown = projectAtTime(viewOf(film), ['cut'], t(at))!;
      return (
        <TitleSections
          project={shown}
          clip={clipOf(shown)}
          disabled={false}
          onDraft={vi.fn()}
          keyframeTools={{
            saved: null,
            playhead: t(at),
            readPlayhead: () => t(at),
            onSeek: vi.fn(),
            isPlaying: false,
          }}
          onSubmitEdit={async (plan) => {
            film.run(keyframedPlan(viewOf(film), plan, t(at)));
            view.rerender(show());
          }}
        />
      );
    };
    const view = render(show());
    return (next: number) => {
      at = next;
      view.rerender(show());
    };
  }

  it('moves with keyframes, and offers no flips', () => {
    const film = titled();
    const goTo = open(film, 24);
    expect(screen.queryByRole('button', { name: 'Flip left to right' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a keyframe: Position and size' }));
    goTo(48);
    const angle = screen.getByRole('textbox', { name: 'Angle, degrees clockwise' });
    fireEvent.change(angle, { target: { value: '12' } });
    fireEvent.blur(angle);
    expect(film.clip('cut').keyframes).toEqual([
      { atMs: 0, zoom: 1, x: 0, y: 0, angle: 0 },
      { atMs: 1000, angle: 12 },
    ]);
  });

  it('is blended by name, and copied with it', () => {
    const film = titled();
    open(film, 24);
    fireEvent.click(screen.getByRole('combobox', { name: 'Blend with what is below' }));
    fireEvent.click(screen.getByRole('option', { name: 'Overlay', hidden: true }));
    expect(film.clip('cut').blend).toBe('overlay');
    const view = viewOf(film);
    film.run(planPaste(view, copyClips(view, ['cut'])!, 96));
    expect(film.view.clips.filter(({ blend }) => blend === 'overlay')).toHaveLength(2);
    const section = screen.getByText('Appearance').closest('section')!;
    fireEvent.click(within(section).getByRole('button', { name: 'Reset' }));
    expect(film.clip('cut').blend).toBeUndefined();
  });

  it('starts a mask on the words', () => {
    const film = titled(place({ mode: 'fit', zoom: 1, x: 0.2, y: 0 }));
    open(film, 24);
    fireEvent.click(screen.getByRole('button', { name: 'Mask' }));
    fireEvent.click(
      screen.getByRole('group', { name: 'Mask shape' }).querySelector('button:nth-child(2)')!,
    );
    const view = viewOf(film);
    const box = titleBox(titleLayout(clipOf(view), stageOf(view))!);
    const shape = film.clip('cut').shape!;
    expect(shape.x).toBeCloseTo(0.5, 2);
    expect(shape.width * 1920).toBeCloseTo(0.6 * box.width, 0);
    expect(shape.height! * 1080).toBeCloseTo(0.6 * box.height, 0);
  });

  it('is put against the edge of the frame by the space of its words', () => {
    const film = titled();
    film.run(planAlign(viewOf(film), ['cut'], 'left'));
    film.run(planAlign(viewOf(film), ['cut'], 'bottom'));
    const view = viewOf(film);
    const rect = pictureRect(clipOf(view), undefined, stageOf(view))!;
    expect(Math.abs(rect.x)).toBeLessThan(0.5);
    expect(Math.abs(rect.y + rect.height - 1080)).toBeLessThan(0.5);
  });
});

it('is copied with its place, mask and movement', () => {
  const film = titled(
    place({ mode: 'fit', zoom: 1.5, x: 0, y: 0 }),
    mask(TOP),
    keys({ atMs: 0, x: 0 }, { atMs: 1000, x: 0.5 }),
  );
  const view = viewOf(film);
  const plan = planPaste(view, copyClips(view, ['cut'])!, 100);
  if (!plan.ok) throw new Error(plan.reason);
  film.run(plan);
  const copy = film.clip(plan.pastedClipIds[0]!);
  const original = film.clip('cut');
  expect(copy.framing).toEqual(original.framing);
  expect(copy.shape).toEqual(original.shape);
  expect(copy.keyframes).toEqual(original.keyframes);
});
