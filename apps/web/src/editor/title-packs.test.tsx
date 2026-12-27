// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TITLE_PACK_DEFAULTS } from '@kator/core';
import type { PlannedEdit } from './edit-planning.js';
import { TemplateComposer } from './TemplateComposer.js';
import { planInsertTitlePack } from './title-pack-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const PROJECT_16X9: WorkspaceProjectView = {
  projectId: 'proj-pack-web',
  projectName: 'Pack Web Test',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  stage: { width: 1280, height: 720 },
  originalStage: { width: 1280, height: 720 },
  media: [],
  tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, hidden: false, muted: false }],
  clips: [],
};

HTMLElement.prototype.showPopover = function () {};
HTMLElement.prototype.hidePopover = function () {};
Element.prototype.getAnimations ??= () => [];
document.head.append(
  Object.assign(document.createElement('style'), {
    textContent: '[popover] { display: block !important; }',
  }),
);

describe('title pack planning & composer UI', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it('produces one atomic command batch ending in makeGroup', () => {
    const plan = planInsertTitlePack(PROJECT_16X9, {
      packId: 'broadsheet_news',
      frame: 15,
      durationSeconds: 4,
      primaryText: TITLE_PACK_DEFAULTS.broadsheet_news.primaryText,
      secondaryText: TITLE_PACK_DEFAULTS.broadsheet_news.secondaryText,
      eyebrow: TITLE_PACK_DEFAULTS.broadsheet_news.eyebrow,
      badge: TITLE_PACK_DEFAULTS.broadsheet_news.badge,
      footer: '',
      tone: 'light_text',
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.commands.at(-1)?.kind).toBe('makeGroup');
    const makeGroup = plan.commands.at(-1);
    expect(makeGroup?.kind === 'makeGroup' && makeGroup.name).toBe('Broadsheet News');
  });

  it('refuses insertion inside an open group and when track headroom is exhausted', () => {
    const insideProject: WorkspaceProjectView = {
      ...PROJECT_16X9,
      inside: {
        groupId: 'g-open',
        film: PROJECT_16X9,
      },
    };
    const nested = planInsertTitlePack(insideProject, {
      packId: 'still_water_opener',
      frame: 0,
      durationSeconds: 4,
      primaryText: 'ទន្លេដែលចងចាំ',
      secondaryText: '',
      eyebrow: '',
      badge: '',
      footer: '',
      tone: 'light_text',
    });
    expect(nested.ok).toBe(false);
    if (!nested.ok) expect(nested.reason).toContain('group cannot hold another');

    const fullTracks: WorkspaceProjectView = {
      ...PROJECT_16X9,
      tracks: Array.from({ length: 22 }, (_, i) => ({
        id: `v${String(i + 1)}`,
        label: `V${String(i + 1)}`,
        kind: 'video' as const,
        locked: false,
        hidden: false,
        muted: false,
      })),
    };
    const noRoom = planInsertTitlePack(fullTracks, {
      packId: 'sela_opener',
      frame: 0,
      durationSeconds: 4,
      primaryText: 'សិល្បៈចម្លាក់ថ្ម',
      secondaryText: 'THE ART OF STONE CARVING',
      eyebrow: 'ភាគ ១',
      badge: '',
      footer: 'ANGKOR',
      tone: 'light_text',
    });
    expect(noRoom.ok).toBe(false);
    if (!noRoom.ok) expect(noRoom.reason).toContain('free tracks');

    for (const bad of [NaN, Infinity, -Infinity, 0, -1]) {
      const res = planInsertTitlePack(PROJECT_16X9, {
        packId: 'broadsheet_news',
        frame: 0,
        durationSeconds: bad,
        primaryText: 'Hello',
        secondaryText: '',
        eyebrow: '',
        badge: '',
        footer: '',
        tone: 'light_text',
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toMatch(/finite positive/i);
    }
  });

  it('allows selecting a title pack from TemplateComposer, clearing one language, and refusing empty/bad input', () => {
    const plans: PlannedEdit[] = [];
    const onSubmitEdit = vi.fn((plan: PlannedEdit) => {
      plans.push(plan);
      return Promise.resolve();
    });
    render(
      <TemplateComposer
        project={PROJECT_16X9}
        frame={0}
        submitLabel="Insert at playhead"
        onSubmitEdit={onSubmitEdit}
      />,
    );

    const styleCombo = screen.getByRole('combobox', { name: 'Title or subtitle style' });
    fireEvent.click(styleCombo);
    fireEvent.click(screen.getByRole('option', { name: 'Sela opener' }));

    const primary = screen.getByRole('textbox', { name: 'Primary title text' }) as HTMLInputElement;
    const secondary = screen.getByRole('textbox', {
      name: 'Secondary title text',
    }) as HTMLInputElement;
    expect(primary.value).toBe('សិល្បៈចម្លាក់ថ្ម');
    expect(secondary.value).toBe('THE ART OF STONE CARVING');

    // Clear English -> allowed, collapses divider ornament cleanly!
    fireEvent.input(secondary, { target: { value: '' } });
    const submit = screen.getByRole('button', { name: 'Insert at playhead' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);

    // Clear Khmer too -> blocked with clear status notice!
    fireEvent.input(primary, { target: { value: '' } });
    expect(submit.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('at least one line');

    // Unsupported char -> blocked!
    fireEvent.input(primary, { target: { value: 'Stone 🔥' } });
    expect(submit.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('not emoji');

    // Restore Khmer only & switch to Dark text -> submits cleanly with no divider ornament!
    fireEvent.input(primary, { target: { value: 'សិល្បៈចម្លាក់ថ្ម' } });
    fireEvent.click(screen.getByRole('button', { name: 'Dark text' }));
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    const applyCmds = plans[0]!.commands.filter((c) => c.kind === 'applyTemplate');
    expect(
      applyCmds.some((c) => c.kind === 'applyTemplate' && c.props['shape'] === 'rectangle'),
    ).toBe(false);
    expect(plans[0]!.commands.at(-1)?.kind).toBe('makeGroup');
  });

  it('hides title pack creation options when editing an existing single title clip', () => {
    render(
      <TemplateComposer
        project={PROJECT_16X9}
        clipId="tpl-existing"
        trackId="t1"
        frame={0}
        initialTemplateId="free_text"
        initialText="Hello"
        submitLabel="Update title"
        onSubmitEdit={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Title or subtitle style' }));
    expect(screen.queryByRole('option', { name: 'Sela opener' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Broadsheet news' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Still Water opening' })).toBeNull();
  });
});
