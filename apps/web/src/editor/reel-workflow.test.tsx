// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

// jsdom keeps popovers hidden, so show them the way a browser does.
HTMLElement.prototype.showPopover = function () {};
HTMLElement.prototype.hidePopover = function () {};
document.head.append(
  Object.assign(document.createElement('style'), {
    textContent: '[popover] { display: block !important; }',
  }),
);

describe('Short-Drama to Reel UX workflow', () => {
  afterEach(() => {
    cleanup();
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
  });
});
