// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ExportDialog, parsePartLength, type ExportState } from './ExportDialog.js';
import type { WorkspaceProjectView } from './workspace-store.js';

afterEach(cleanup);

const project = {
  projectName: 'Episode',
  fpsNumerator: 30,
  fpsDenominator: 1,
  stageWidth: 1920,
  stageHeight: 1080,
  tracks: [],
  clips: [],
  media: [],
} as unknown as WorkspaceProjectView;

function show(exportState?: ExportState) {
  const onExport = vi.fn();
  render(
    <ExportDialog
      open
      onClose={vi.fn()}
      project={project}
      durationSeconds={720}
      playheadSeconds={0}
      exportState={exportState}
      onExport={onExport}
      onCancelExport={vi.fn()}
    />,
  );
  return onExport;
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name, hidden: true }));

it('reads a part length as minutes or as a time', () => {
  expect(['5', '7.5', '7,5', '7:30', '0:45', '1:00:00'].map(parsePartLength)).toEqual([
    300, 450, 450, 450, 45, 3600,
  ]);
  expect(['', 'five', '-5'].map(parsePartLength)).toEqual([null, null, null]);
});

it('splits into five-minute files by default and shows how many', () => {
  const onExport = show();
  press('Split into parts');
  expect(screen.getByText('3 files, 5:00 each. The last is 2:00.')).toBeTruthy();
  press('10 min');
  expect(screen.getByText('2 files, 10:00 each. The last is 2:00.')).toBeTruthy();
  press('1 min');
  expect(screen.getByText('12 files, 1:00 each')).toBeTruthy();
  press('5 min');
  press('Export');
  expect(onExport).toHaveBeenCalledWith(expect.objectContaining({ splitSec: 300 }));
});

it('takes a custom length and refuses unusable ones', () => {
  const onExport = show();
  press('Split into parts');
  press('Custom');
  const input = screen.getByRole('textbox', {
    name: 'Custom part length',
    hidden: true,
  });
  const exportButton = () =>
    screen.getByRole<HTMLButtonElement>('button', { name: 'Export', hidden: true });
  fireEvent.input(input, { target: { value: 'abc' } });
  expect(screen.getByText(/Write the part length in minutes/)).toBeTruthy();
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(exportButton().disabled).toBe(true);
  fireEvent.input(input, { target: { value: '0:01' } });
  expect(screen.getByText(/more than 200 files/)).toBeTruthy();
  fireEvent.input(input, { target: { value: '60' } });
  expect(screen.getByText(/fits in one part/)).toBeTruthy();
  fireEvent.input(input, { target: { value: '7:30' } });
  press('Export');
  expect(onExport).toHaveBeenCalledWith(expect.objectContaining({ splitSec: 450 }));
});

it('does not split a whole-timeline export', () => {
  const onExport = show();
  press('Export');
  expect(onExport.mock.calls[0]![0]).not.toHaveProperty('splitSec');
});

it('names the part being rendered and lists the finished files', () => {
  show({ status: 'running', progress: 0.4, partCount: 3, currentPart: 2 });
  expect(screen.getByText('Rendering part 2 of 3')).toBeTruthy();
  cleanup();
  const outputPaths = [1, 2].map((n) => `C:\\Videos\\Episode - part 0${String(n)}.mp4`);
  show({
    status: 'completed',
    progress: 1,
    outputPath: outputPaths[0],
    outputPaths,
    fileUrl: 'http://kator.test/e?grant=g',
  });
  expect(screen.getByText('Exported 2 files')).toBeTruthy();
  expect(screen.getByText('Saved in C:\\Videos')).toBeTruthy();
  expect(screen.getByText('Episode - part 02.mp4')).toBeTruthy();
  expect(screen.getByLabelText('Exported part 1').getAttribute('src')).toMatch(/&part=1$/);
  press('Episode - part 02.mp4');
  expect(screen.getByLabelText('Exported part 2').getAttribute('src')).toMatch(/&part=2$/);
});

it('warns when the finished sound goes over the limit, and only then', () => {
  const done = { status: 'completed', progress: 1, outputPath: 'C:\\Videos\\a.mp4' } as const;
  show({ ...done, peakDb: 1.42 });
  expect(screen.getByText(/1\.4 dB over the limit/)).toBeTruthy();
  cleanup();
  show({ ...done, peakDb: 0.4 });
  expect(screen.queryByText(/over the limit/)).toBeNull();
  cleanup();
  show(done);
  expect(screen.queryByText(/over the limit/)).toBeNull();
});
