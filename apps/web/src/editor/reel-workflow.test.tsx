// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRationalTime } from '@kator/core';
import { EditorShell } from './EditorShell.js';
import { planPlaceSound, type PlannedEdit } from './edit-planning.js';
import { TemplateComposer, type TemplateComposerProps } from './TemplateComposer.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const REEL_PROJECT: WorkspaceProjectView = {
  projectId: 'proj-reel',
  projectName: 'Khmer Drama Reel',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  stage: { width: 1080, height: 1920 },
  originalStage: { width: 1920, height: 1080 },
  media: [
    {
      id: 'm1',
      name: 'drama_ep1.mp4',
      kind: 'video',
      durationSeconds: 10,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: [
    { id: 'v1', label: 'V1', kind: 'video', locked: false, hidden: false, muted: false },
    { id: 'a1', label: 'A1', kind: 'audio', locked: false, hidden: false, muted: false },
  ],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'Drama Ep1',
      startTime: createRationalTime('0', 30, 1),
      durationTime: createRationalTime('300', 30, 1),
      locked: false,
      missing: false,
    },
  ],
};

// jsdom keeps popovers hidden and omits WAAPI getAnimations, so stub them like a browser.
HTMLElement.prototype.showPopover = function () {};
HTMLElement.prototype.hidePopover = function () {};
Element.prototype.getAnimations ??= () => [];
document.head.append(
  Object.assign(document.createElement('style'), {
    textContent: '[popover] { display: block !important; }',
  }),
);

describe('Short-Drama to Reel UX workflow', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it('points Khmer text to the style that can draw it, and disables submit until then', () => {
    const onSubmitEdit = vi.fn().mockResolvedValue(undefined);
    render(
      <TemplateComposer
        project={REEL_PROJECT}
        frame={0}
        submitLabel="Insert at playhead"
        onSubmitEdit={onSubmitEdit}
      />,
    );

    const textInput = screen.getByLabelText('Title or subtitle text');
    fireEvent.input(textInput, { target: { value: 'សួស្តី' } });

    expect(screen.getByRole('status').textContent).toContain('Free text');
    const submitBtn = screen.getByRole('button', { name: 'Insert at playhead' });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);
    expect(onSubmitEdit).not.toHaveBeenCalled();

    fireEvent.input(textInput, { target: { value: 'Episode 1' } });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(submitBtn);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
  });

  it('designs a free-text title in Khmer, and opens one as it was left', () => {
    const plans: PlannedEdit[] = [];
    const form = (initial: Partial<TemplateComposerProps>) => (
      <TemplateComposer
        project={REEL_PROJECT}
        frame={0}
        initialTemplateId="free_text"
        submitLabel="Insert"
        onSubmitEdit={(plan) => {
          plans.push(plan);
          return Promise.resolve();
        }}
        {...initial}
      />
    );
    const propsOf = (plan: PlannedEdit | undefined) => {
      const command = plan?.commands.find((item) => item.kind === 'applyTemplate');
      return command?.kind === 'applyTemplate' ? command.props : null;
    };
    const first = render(form({ initialMotion: 'words_rise' }));
    const text = screen.getByLabelText('Title or subtitle text');
    fireEvent.change(text, { target: { value: 'Fire 🔥' } });
    expect(screen.getByRole('status').textContent).toContain('without emoji');
    fireEvent.change(text, { target: { value: 'សួស្តី\nKator' } });
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Heavy' }));
    // The serif font has no heavy weight, so choosing it steps down to bold.
    fireEvent.click(screen.getByRole('button', { name: 'Serif' }));
    fireEvent.click(screen.getByRole('button', { name: 'Left' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yellow' }));
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    expect(propsOf(plans[0])).toEqual({
      text: 'សួស្តី\nKator',
      font: 'serif',
      weight: 'bold',
      size: 9,
      x: 50,
      y: 50,
      align: 'left',
      color: 'FFE14D',
      letterSpacing: 0,
      lineHeight: 125,
      shadow: true,
      motion: 'words_rise',
    });
    first.unmount();

    render(form({ initialText: 'Kator', initialStyle: { size: 20, shadow: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    expect(propsOf(plans[1])).toMatchObject({ size: 20, shadow: false });
  });

  it('sends a title entrance only when one is chosen', async () => {
    const plans: PlannedEdit[] = [];
    const onSubmitEdit = (plan: PlannedEdit) => {
      plans.push(plan);
      return Promise.resolve();
    };
    const form = (initialMotion?: 'slide_up') => (
      <TemplateComposer
        project={REEL_PROJECT}
        frame={0}
        initialText="Episode 1"
        initialMotion={initialMotion}
        submitLabel="Insert"
        onSubmitEdit={onSubmitEdit}
      />
    );
    const first = render(form());
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    first.unmount();
    render(form('slide_up'));
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    const props = plans.map((plan) => {
      const command = plan.commands.find((item) => item.kind === 'applyTemplate');
      return command?.kind === 'applyTemplate' ? command.props : null;
    });
    expect(props).toEqual([{ text: 'Episode 1' }, { text: 'Episode 1', motion: 'slide_up' }]);
  });

  it('offers a whoosh for moving titles only, and adds nothing when it fails', async () => {
    const onSubmitEdit = vi.fn(() => Promise.resolve());
    const onCancel = vi.fn();
    const onSubmitWithWhoosh = vi
      .fn<NonNullable<TemplateComposerProps['onSubmitWithWhoosh']>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    const form = (initialMotion?: 'slide_left') => (
      <TemplateComposer
        key={initialMotion ?? 'fade'}
        project={REEL_PROJECT}
        frame={12}
        initialText="Episode 1"
        initialMotion={initialMotion}
        submitLabel="Insert"
        onSubmitEdit={onSubmitEdit}
        onSubmitWithWhoosh={onSubmitWithWhoosh}
        onCancel={onCancel}
      />
    );
    const view = render(form());
    expect(screen.queryByRole('switch', { name: 'Add a soft whoosh' })).toBeNull();
    view.rerender(form('slide_left'));
    fireEvent.click(screen.getByRole('switch', { name: 'Add a soft whoosh' }));
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    expect((await screen.findByRole('alert')).textContent).toContain('could not be added');
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(onSubmitWithWhoosh.mock.lastCall![1]).toBe(12);

    // The title and its sound are one edit, and the sound is quieter.
    const media = { ...REEL_PROJECT.media[0]!, id: 'snd', kind: 'audio', durationSeconds: 0.4 };
    const project = {
      ...REEL_PROJECT,
      media: [...REEL_PROJECT.media, media],
    } as WorkspaceProjectView;
    const plan = planPlaceSound(project, 'snd', 12, {
      volume: 50,
      alongside: onSubmitWithWhoosh.mock.lastCall![0],
    });
    if (!plan.ok) throw new Error(plan.reason);
    const kinds = plan.commands.map((command) => command.kind);
    expect(kinds).toEqual(expect.arrayContaining(['applyTemplate', 'insertClip', 'setClipAudio']));
    expect(plan.commands.at(-1)).toMatchObject({ kind: 'setClipAudio', volume: 50 });
  });

  it('ignores a late submit resolution or rejection after cancel or project switch', async () => {
    const deferred: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    const onSubmitEdit = vi.fn<TemplateComposerProps['onSubmitEdit']>(
      () =>
        new Promise<void>((resolve, reject) => {
          deferred.push({ resolve, reject });
        }),
    );
    const onCancel = vi.fn();
    const renderForm = (project: WorkspaceProjectView) => (
      <TemplateComposer
        project={project}
        frame={0}
        initialText="Draft one"
        submitLabel="Insert"
        onSubmitEdit={onSubmitEdit}
        onCancel={onCancel}
      />
    );

    const view = render(renderForm(REEL_PROJECT));
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    // Duplicate click while pending is ignored.
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(onSubmitEdit.mock.calls[0]![1]).toEqual({ waitForCommit: true });

    // Switch project A -> B -> A while Draft #1 is still pending, then start Draft #2.
    view.rerender(renderForm({ ...REEL_PROJECT, projectId: 'other-project' }));
    view.rerender(renderForm(REEL_PROJECT));
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    expect(onSubmitEdit).toHaveBeenCalledTimes(2);

    // Late rejection from Draft #1 must not affect Draft #2's pending state or show an error.
    deferred[0]!.reject(new Error('OLD_FAILURE'));
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();

    // Resolving Draft #2 closes cleanly.
    deferred[1]!.resolve();
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));

    // Also verify Cancel invalidates a pending submit before a fresh submit.
    onCancel.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    expect(onSubmitEdit).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    deferred[2]!.resolve();
    await Promise.resolve();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('toggles optional safe-zone guide and supports export preflight, progress cancel, and error retry', () => {
    const onExport = vi.fn();
    const onCancelExport = vi.fn();
    const { rerender } = render(
      <EditorShell
        initialProject={REEL_PROJECT}
        onExport={onExport}
        onCancelExport={onCancelExport}
        exportState={{ status: 'failed', progress: 0, error: 'Disk full' }}
      />,
    );

    const safeToggle = screen.getByRole('button', { name: 'Toggle safe zones' });
    fireEvent.click(safeToggle);
    expect(screen.getByText(/Reels guide/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const dialog = screen.getByRole('dialog', { name: 'Export MP4' });
    expect(dialog.textContent).toContain('9:16 Vertical');
    expect(dialog.textContent).toContain('1080 × 1920');
    expect(dialog.textContent).toContain('Disk full');

    fireEvent.click(screen.getByRole('button', { name: 'Retry Export' }));
    expect(onExport).toHaveBeenCalledTimes(1);

    rerender(
      <EditorShell
        initialProject={REEL_PROJECT}
        onExport={onExport}
        onCancelExport={onCancelExport}
        exportState={{ status: 'running', progress: 0.45 }}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Export MP4' }).textContent).toContain('45%');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Export' }));
    expect(onCancelExport).toHaveBeenCalledTimes(1);

    rerender(
      <EditorShell
        initialProject={REEL_PROJECT}
        onExport={onExport}
        onCancelExport={onCancelExport}
        exportState={{
          status: 'completed',
          progress: 1,
          fileUrl: '/api/export/job-1/file?token=abc',
          outputPath: '/tmp/out.mp4',
        }}
      />,
    );
    const completedDialog = screen.getByRole('dialog', { name: 'Export MP4' });
    const footer = completedDialog.querySelector('.kator-modal__footer');
    expect(footer).toBeTruthy();
    const openFolder = within(footer as HTMLElement).getByRole('button', { name: 'Open folder' });
    expect(openFolder.textContent).toContain('Open folder');
    expect(completedDialog.querySelector('a[download]')).toBeNull();
    expect(within(completedDialog).queryByRole('textbox', { name: 'File name' })).toBeNull();
    fireEvent.click(within(completedDialog).getByRole('button', { name: 'Export again' }));
    expect(within(completedDialog).getByRole('textbox', { name: 'File name' })).toBeTruthy();
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it('shows and sends a chosen export save location', () => {
    const onExport = vi.fn();
    render(
      <EditorShell
        initialProject={REEL_PROJECT}
        defaultExportDirectory={'C:\\Kator\\exports'}
        onExport={onExport}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const saveLocation = screen.getByRole('textbox', { name: 'Save location' }) as HTMLInputElement;
    expect(saveLocation.value).toBe('C:\\Kator\\exports');

    fireEvent.input(saveLocation, { target: { value: 'C:\\Users\\David\\Videos' } });
    const dialog = screen.getByRole('dialog', { name: 'Export MP4' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Export' }));
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onExport.mock.calls[0]![0]).toMatchObject({
      outputDirectory: 'C:\\Users\\David\\Videos',
    });
  });

  it('handles native Save As cancellation and opens the finished export folder', async () => {
    const pick = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(['D:\\Renders', 'Chosen.mp4']);
    const invoke = vi.fn(async (command: string) =>
      command === 'pick_export_file' ? pick() : undefined,
    );
    const tauri = {
      core: { invoke },
      event: { listen: vi.fn().mockResolvedValue(() => undefined) },
    };
    Object.defineProperty(window, '__TAURI__', { configurable: true, value: tauri });
    try {
      const onExport = vi.fn();
      render(<EditorShell initialProject={REEL_PROJECT} onExport={onExport} />);
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      const dialog = screen.getByRole('dialog', { name: 'Export MP4' });
      const save = within(dialog).getByRole('button', { name: 'Export' });
      fireEvent.click(save);
      await waitFor(() => expect(save.hasAttribute('disabled')).toBe(false));
      expect(invoke).toHaveBeenCalledWith('pick_export_file', {
        title: 'Export MP4',
        filename: expect.stringMatching(/\.mp4$/),
      });
      expect(onExport).not.toHaveBeenCalled();
      fireEvent.click(save);
      await waitFor(() =>
        expect(onExport).toHaveBeenCalledWith(
          expect.objectContaining({ outputDirectory: 'D:\\Renders', outputFilename: 'Chosen.mp4' }),
        ),
      );
      cleanup();

      render(
        <EditorShell
          initialProject={REEL_PROJECT}
          exportState={{
            status: 'completed',
            progress: 1,
            outputPath: 'D:\\Renders\\Testing.mp4',
          }}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith('open_folder', { path: 'D:\\Renders' }),
      );
    } finally {
      delete (window as { __TAURI__?: unknown }).__TAURI__;
    }
  });

  it('opens, focuses, and restores focus cleanly for the Add Title popover', () => {
    const onSubmitEdit = vi.fn().mockResolvedValue(undefined);
    render(<EditorShell initialProject={REEL_PROJECT} onSubmitEdit={onSubmitEdit} />);

    const trigger = screen.getByRole('button', { name: 'Add title' });
    trigger.focus();
    fireEvent.click(trigger);

    const popover = screen.getByRole('dialog', { name: 'Add title' });
    expect(popover).toBeTruthy();
    expect(popover.contains(document.activeElement)).toBe(true);

    const cancelBtn = within(popover).getByRole('button', { name: 'Cancel' });
    fireEvent.click(cancelBtn);
    expect(screen.queryByRole('dialog', { name: 'Add title' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
