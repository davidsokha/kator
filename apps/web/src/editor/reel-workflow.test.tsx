// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRationalTime } from '@kator/core';
import { EditorShell } from './EditorShell.js';
import { TemplateComposer } from './TemplateComposer.js';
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

  it('warns clearly when Khmer script is entered into a title and disables submit', () => {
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

    expect(screen.getByRole('status').textContent).toContain('Subtitles tab');
    const submitBtn = screen.getByRole('button', { name: 'Insert at playhead' });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);
    expect(onSubmitEdit).not.toHaveBeenCalled();

    fireEvent.input(textInput, { target: { value: 'Episode 1' } });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(submitBtn);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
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
