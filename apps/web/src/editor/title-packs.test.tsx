// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    expect(screen.getByRole('status').textContent).toContain('without emoji');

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
    expect(screen.queryByRole('option', { name: 'Sela verse' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Sela artist credit' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Broadsheet news' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Still Water opening' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Still Water location' })).toBeNull();
  });

  it('supports wave-two packs with contextual labels, safe missing-field collapse, and atomic groups', async () => {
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
    const submit = screen.getByRole('button', { name: 'Insert at playhead' }) as HTMLButtonElement;

    // 02 Sela verse: shows Attribution, hides Label & Badge; clearing attribution removes line rule.
    fireEvent.click(styleCombo);
    fireEvent.click(screen.getByRole('option', { name: 'Sela verse' }));
    expect(screen.queryByRole('textbox', { name: 'Optional index badge' })).toBeNull();
    expect(
      screen.queryByRole('textbox', { name: 'Optional eyebrow or location label' }),
    ).toBeNull();
    const attrib = screen.getByRole('textbox', { name: 'Optional verse attribution' });
    fireEvent.input(attrib, { target: { value: '' } });
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submit.disabled).toBe(false));
    const verseApplies = plans.at(-1)!.commands.filter((c) => c.kind === 'applyTemplate');
    expect(
      verseApplies.some((c) => c.kind === 'applyTemplate' && c.props['shape'] === 'line'),
    ).toBe(false);
    expect(plans.at(-1)!.commands.at(-1)?.kind).toBe('makeGroup');

    // 03 Sela artist credit: shows Name & Role; clearing role removes inner rule, keeps fitted plate.
    fireEvent.click(styleCombo);
    fireEvent.click(screen.getByRole('option', { name: 'Sela artist credit' }));
    expect(screen.queryByRole('textbox', { name: 'Optional verse attribution' })).toBeNull();
    const nameInput = screen.getByRole('textbox', {
      name: 'Artist or subject name',
    }) as HTMLInputElement;
    const roleInput = screen.getByRole('textbox', {
      name: 'Optional role or location',
    }) as HTMLInputElement;
    expect(nameInput.value).toBe('សុខា ចាន់');
    expect(roleInput.value).toBe('ជាងចម្លាក់ថ្ម · SIEM REAP');
    fireEvent.input(roleInput, { target: { value: '' } });
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(submit.disabled).toBe(false));
    const creditApplies = plans.at(-1)!.commands.filter((c) => c.kind === 'applyTemplate');
    expect(
      creditApplies.some((c) => c.kind === 'applyTemplate' && c.props['shape'] === 'rectangle'),
    ).toBe(true);
    expect(
      creditApplies.some((c) => c.kind === 'applyTemplate' && c.props['shape'] === 'line'),
    ).toBe(false);

    // 08 Still Water location: shows Place name & Metadata; zero shapes or rules.
    fireEvent.click(styleCombo);
    fireEvent.click(screen.getByRole('option', { name: 'Still Water location' }));
    const placeInput = screen.getByRole('textbox', {
      name: 'Location place name',
    }) as HTMLInputElement;
    const metaInput = screen.getByRole('textbox', {
      name: 'Optional metadata line',
    }) as HTMLInputElement;
    expect(placeInput.value).toBe('កំពង់ឆ្នាំង');
    expect(metaInput.value).toBe('Kampong Chhnang · ២០២៦');
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(3));
    const locApplies = plans.at(-1)!.commands.filter((c) => c.kind === 'applyTemplate');
    expect(
      locApplies.every((c) => c.kind === 'applyTemplate' && c.templateId === 'free_text'),
    ).toBe(true);
    expect(plans.at(-1)!.commands.at(-1)?.kind).toBe('makeGroup');
  });

  it('exposes Wave 3 lower-third fields, full place string, and missing-role collapse', async () => {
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
    const submit = screen.getByRole('button', { name: 'Insert at playhead' }) as HTMLButtonElement;

    // LT-01: bare documentary interview (zero shapes, bold role)
    fireEvent.click(styleCombo);
    fireEvent.click(screen.getByRole('option', { name: 'Still Water interview' }));
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submit.disabled).toBe(false));
    const lt01Applies = plans.at(-1)!.commands.filter((c) => c.kind === 'applyTemplate');
    expect(
      lt01Applies.every((c) => c.kind === 'applyTemplate' && c.templateId === 'free_text'),
    ).toBe(true);
    expect(plans.at(-1)!.commands.at(-1)?.kind).toBe('makeGroup');

    // LT-02: correspondent accepts full place string (>12 chars) and collapses missing role
    fireEvent.click(styleCombo);
    fireEvent.click(screen.getByRole('option', { name: 'Broadsheet correspondent' }));
    const placeInput = screen.getByRole('textbox', {
      name: 'Location place name',
    }) as HTMLInputElement;
    expect(placeInput.value).toBe('ភ្នំពេញ · PHNOM PENH');
    const roleInput = screen.getByRole('textbox', {
      name: 'Optional role or location',
    }) as HTMLInputElement;
    fireEvent.input(roleInput, { target: { value: '' } });
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(submit.disabled).toBe(false));
    const lt02Applies = plans.at(-1)!.commands.filter((c) => c.kind === 'applyTemplate');
    expect(
      lt02Applies.some((c) => c.kind === 'applyTemplate' && c.props['shape'] === 'rectangle'),
    ).toBe(true);
    expect(plans.at(-1)!.commands.at(-1)?.kind).toBe('makeGroup');

    // LT-03: quiet speaker collapses missing role with zero dots
    fireEvent.click(styleCombo);
    fireEvent.click(screen.getByRole('option', { name: 'Quiet speaker' }));
    const spRole = screen.getByRole('textbox', {
      name: 'Optional role or location',
    }) as HTMLInputElement;
    fireEvent.input(spRole, { target: { value: '' } });
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(3));
    const lt03Applies = plans.at(-1)!.commands.filter((c) => c.kind === 'applyTemplate');
    expect(lt03Applies.some((c) => c.kind === 'applyTemplate' && c.props['text'] === '·')).toBe(
      false,
    );
    expect(plans.at(-1)!.commands.at(-1)?.kind).toBe('makeGroup');
  });
});
