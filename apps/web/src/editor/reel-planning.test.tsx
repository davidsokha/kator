// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportErrorText, exportFolderFromPath } from './ExportDialog.js';
import type { EditCommand } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { CaptionsPanel, decodeSubtitleFile, newCaptionSpan } from './CaptionsPanel.js';
import { applyDraft } from './clip-draft.js';
import { formatClock, parseClock } from './clock.js';
import {
  captionCuesOf,
  planMove,
  planPlaceImported,
  planPlaceMedia,
  planReplaceText,
  planSetCaption,
  snapDelta,
} from './edit-planning.js';
import { exportFilename } from './ExportDialog.js';
import { subtitleBand } from './ClipInspector.js';
import {
  isTooFast,
  readableLetters,
  replaceInLines,
  scriptLeftovers,
  speakerColors,
} from './script-lines.js';
import { dragFraming, dragMask, scaleFraming } from './PreviewTransform.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

const t = (frames: number) => createRationalTime(String(frames), 30, 1);
const media = (id: string, kind: 'video' | 'audio' | 'image', seconds: number) => ({
  id,
  name: `${id}.mp4`,
  kind,
  durationSeconds: seconds,
  timebaseNumerator: 30,
  timebaseDenominator: 1,
  status: 'ready' as const,
});
const clip = (
  id: string,
  trackId: string,
  start: number,
  length: number,
  extra: Partial<TimelineClipView> = {},
): TimelineClipView => ({
  id,
  mediaId: 'ep',
  trackId,
  label: id,
  startTime: t(start),
  durationTime: t(length),
  locked: false,
  missing: false,
  ...extra,
});
const project = (clips: readonly TimelineClipView[] = []): WorkspaceProjectView => ({
  projectId: 'p',
  projectName: 'Reel',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  stage: { width: 1080, height: 1920 },
  media: [media('ep', 'video', 10), media('ep2', 'video', 5), media('voice', 'audio', 4)],
  tracks: [{ id: 'v1', label: 'v1', kind: 'video', locked: false, muted: false }],
  clips,
});

const cue = (id: string, startMs: number, endMs: number, text: string) =>
  clip(id, 't-captions', (startMs * 30) / 1000, ((endMs - startMs) * 30) / 1000, {
    label: text,
    caption: { text, startMs, endMs },
  });

afterEach(cleanup);

describe('typed times', () => {
  it('reads and writes minutes and seconds', () => {
    expect(formatClock(83.46, 2)).toBe('1:23.46');
    expect(formatClock(59.999, 2)).toBe('1:00.00');
    expect(parseClock('1:23,5')).toBe(83.5);
    expect(parseClock('1:02:03')).toBe(3723);
    expect(parseClock('1:75')).toBeNull();
    expect(parseClock('soon')).toBeNull();
  });
});

describe('placing and snapping', () => {
  it('adds an audio track for a voiceover when the project has none', () => {
    const plan = planPlaceMedia(project([clip('c1', 'v1', 0, 300)]), 'voice', 45);
    expect(plan.ok && plan.commands.map((c) => c.kind)).toEqual(['addTrack', 'insertClip']);
    expect(plan.ok && plan.preview.start).toBe(45);
  });

  it('places imported episodes end to end and sound from the start', () => {
    const plan = planPlaceImported(project(), ['ep', 'voice', 'ep2']);
    if (!plan.ok) throw new Error(plan.reason);
    const inserts = plan.commands.filter(
      (c): c is Extract<EditCommand, { kind: 'insertClip' }> => c.kind === 'insertClip',
    );
    // Each episode is a picture with its linked sound on a1; the voiceover gets its own track.
    expect(inserts.map((c) => [c.mediaId, c.trackId, Number(c.at.ticks)])).toEqual([
      ['ep', 'v1', 0],
      ['ep', 'a1', 0],
      ['voice', 'a2', 0],
      ['ep2', 'v1', 300],
      ['ep2', 'a1', 300],
    ]);
  });

  it('gives a project made from footage the shape of the first picture', () => {
    const view = project();
    const media = view.media.map((item) =>
      item.id === 'ep' ? { ...item, width: 1080, height: 1920 } : item,
    );
    const kinds = (width: number, height: number) => {
      const plan = planPlaceImported(
        { ...view, media, stage: { width, height } },
        ['voice', 'ep'],
        true,
      );
      if (!plan.ok) throw new Error(plan.reason);
      return plan.commands.filter((c) => c.kind === 'setStage');
    };
    expect(kinds(1920, 1080)).toEqual([{ kind: 'setStage', width: 1080, height: 1920 }]);
    expect(kinds(1080, 1920)).toEqual([]);
  });

  it('snaps the nearest edge within reach and leaves other drags alone', () => {
    const view = project([clip('a', 'v1', 0, 100), clip('b', 'v1', 150, 50)]);
    expect(snapDelta(view, 'b', 'move', -47, 5, 900)).toBe(-50);
    expect(snapDelta(view, 'b', 'move', -40, 5, 900)).toBe(-40);
    expect(snapDelta(view, 'b', 'end', 18, 5, 220)).toBe(20);
  });
});

describe('dragging in the preview', () => {
  it('moves framing, settling on the centre', () => {
    const start = { mode: 'fill', zoom: 1, x: 0.2, y: 0 } as const;
    expect(dragFraming(start, 0.1, 0.005)).toEqual({ ...start, x: 0.3, y: 0 });
    expect(dragFraming(start, -0.195, 0)).toEqual({ ...start, x: 0 });
  });

  it('zooms about the centre when a corner is pulled, within limits and settling on 100%', () => {
    const start = { mode: 'fill', zoom: 1, x: 0.1, y: 0 } as const;
    const corner = { x: 500, y: 900 };
    expect(scaleFraming(start, corner, { x: 250, y: 450 }, 1080)).toEqual({ ...start, zoom: 1.5 });
    expect(scaleFraming(start, corner, { x: 5, y: 9 }, 1080).zoom).toBe(1);
    expect(scaleFraming(start, corner, { x: -5000, y: -9000 }, 1080).zoom).toBe(0.05);
    expect(scaleFraming(start, corner, { x: 5000, y: 9000 }, 1080).zoom).toBe(4);
  });

  it('starts the cover where the episode shape usually has its subtitles', () => {
    expect(subtitleBand({ width: 1920, height: 1080 }).y).toBe(0.8);
    expect(subtitleBand({ width: 1080, height: 1920 }).y).toBe(0.62);
  });

  it('keeps covered areas inside the picture', () => {
    const start = { x: 0.1, y: 0.8, width: 0.8, height: 0.15, mode: 'blur' } as const;
    expect(dragMask(start, null, 0.5, 0.5)).toMatchObject({ x: 0.2, y: 0.85, width: 0.8 });
    expect(dragMask(start, 'se', 1, -1)).toMatchObject({ y: 0.8, width: 0.9, height: 0.01 });
  });

  it('previews a draft without touching the saved project', () => {
    const view = project([clip('c1', 'v1', 0, 300)]);
    const next = applyDraft(view, { kind: 'clip', clipId: 'c1', volume: 40 });
    expect(next?.clips[0]?.volume).toBe(40);
    expect(view.clips[0]?.volume).toBeUndefined();
  });
});

describe('subtitles', () => {
  it('finds room for a new subtitle', () => {
    const cues = [{ startMs: 1000, endMs: 2000, text: 'a' }];
    expect(newCaptionSpan(cues, 0)).toEqual({ startMs: 0, endMs: 1000 });
    expect(newCaptionSpan(cues, 1500)).toEqual({ startMs: 2000, endMs: 4000 });
    expect(newCaptionSpan(cues, 980)).toBeNull();
  });

  it('reads UTF-8 and UTF-16 files and refuses others', () => {
    expect(decodeSubtitleFile(new TextEncoder().encode('សួស្តី'))).toBe('សួស្តី');
    expect(decodeSubtitleFile(new Uint8Array([0xff, 0xfe, 0x41, 0x00]))).toBe('A');
    expect(decodeSubtitleFile(new Uint8Array([0x41, 0xe9, 0x20]))).toBeNull();
  });

  function panel(view: WorkspaceProjectView, playheadSeconds = 0) {
    const onSubmitEdit = vi.fn().mockResolvedValue(undefined);
    render(
      <CaptionsPanel
        project={view}
        playheadSeconds={playheadSeconds}
        mediaEndSeconds={10}
        selectedClipIds={[]}
        disabled={false}
        onSeekSeconds={vi.fn()}
        onPlayLine={vi.fn()}
        onSelectClip={vi.fn()}
        onDraft={vi.fn()}
        onSubmitEdit={onSubmitEdit}
      />,
    );
    return onSubmitEdit;
  }

  it('writes a Khmer subtitle at the playhead with Enter', () => {
    const onSubmitEdit = panel(project([clip('c1', 'v1', 0, 300)]), 1);
    fireEvent.click(screen.getByRole('button', { name: 'Add at playhead' }));
    const box = screen.getByLabelText('New subtitle text');
    fireEvent.change(box, { target: { value: 'សួស្តី' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(onSubmitEdit.mock.calls[0]![0].commands)).toContain('សួស្តី');
    expect(screen.queryByLabelText('New subtitle text')).toBeNull();
  });

  it('saves an edited line once and refuses a bad time without losing the old one', () => {
    const view: WorkspaceProjectView = {
      ...project([cue('cap-1', 0, 1000, 'one')]),
      tracks: [
        { id: 'v1', label: 'v1', kind: 'video', locked: false, muted: false },
        { id: 't-captions', label: 'Subtitles', kind: 'captions', locked: false, muted: false },
      ],
    };
    const onSubmitEdit = panel(view);
    const text = screen.getByLabelText('Subtitle 1 text');
    fireEvent.blur(text);
    expect(onSubmitEdit).not.toHaveBeenCalled();
    fireEvent.change(text, { target: { value: 'two' } });
    fireEvent.blur(text);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);

    const end = screen.getByLabelText<HTMLInputElement>('Subtitle 1 end');
    fireEvent.change(end, { target: { value: 'later' } });
    fireEvent.blur(end);
    expect(end.value).toBe('0:01.00');
    expect(screen.getByRole('alert').textContent).toContain('minutes and seconds');
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
  });
});

describe('script table', () => {
  const line = (id: string, start: number, end: number, text: string, speaker?: string) => ({
    clipId: id,
    startMs: start,
    endMs: end,
    text,
    ...(speaker ? { speaker } : {}),
  });
  const script = (lines: readonly ReturnType<typeof line>[], extra: TimelineClipView[] = []) => ({
    ...project([
      ...lines.map(({ clipId, startMs, endMs, text, speaker }) => {
        const view = cue(clipId, startMs, endMs, text);
        return { ...view, caption: { ...view.caption!, ...(speaker ? { speaker } : {}) } };
      }),
      ...extra,
    ]),
    tracks: [
      { id: 'a1', label: 'a1', kind: 'audio' as const, locked: false, muted: false },
      {
        id: 't-captions',
        label: 'Subtitles',
        kind: 'captions' as const,
        locked: false,
        muted: false,
      },
    ],
  });

  it('counts Khmer letters as a reader sees them', () => {
    // ស្រី: one letter with a subscript and a vowel.
    expect(readableLetters('ស្រី')).toBe(1);
    expect(readableLetters('ខ្ញុំ ទៅ\u200bផ្ទះ')).toBe(3);
    expect(readableLetters('Hi, you')).toBe(6);
    expect(isTooFast(line('a', 0, 1000, 'x'.repeat(17)))).toBe(false);
    expect(isTooFast(line('a', 0, 1000, 'x'.repeat(18)))).toBe(true);
  });

  it('flags untranslated and unvoiced lines only when that work has begun', () => {
    const english = [line('a', 0, 1000, 'One'), line('b', 1000, 2000, 'Two')];
    const none = scriptLeftovers(script(english), english);
    expect([none.untranslated.size, none.unvoiced.size]).toEqual([0, 0]);
    const mixed = [line('a', 0, 1000, 'សួស្តី'), line('b', 1000, 2000, 'Two')];
    const music = clip('m1', 'a1', 0, 300);
    expect(scriptLeftovers(script(mixed, [music]), mixed).unvoiced.size).toBe(0);
    const voice = { ...clip('voice', 'a1', 0, 15), duckOthers: 30 };
    const left = scriptLeftovers(script(mixed, [voice]), mixed);
    expect([...left.untranslated]).toEqual(['b']);
    expect([...left.unvoiced]).toEqual(['b']);
  });

  it('replaces literally in every line as one edit, keeping IDs, times and speakers', () => {
    const lines = [line('a', 0, 1000, 'Li\u200b Na (1)', 'Yan'), line('b', 1000, 2000, 'li na')];
    expect(replaceInLines(lines, 'Li Na', '$&')).toEqual({
      ok: true,
      changed: 2,
      cues: [line('a', 0, 1000, '$& (1)', 'Yan'), line('b', 1000, 2000, '$&')],
    });
    expect(replaceInLines(lines, '(1)', '')).toMatchObject({ ok: true, changed: 1 });
    expect(replaceInLines(lines, 'li na', '')).toEqual({
      ok: false,
      reason: 'Line 2: A caption needs some text.',
    });
    const plan = planReplaceText(script(lines), 'na', 'No');
    expect(plan.ok && plan.commands).toHaveLength(1);
  });

  it('keeps the speaker when a subtitle is edited or moved on the timeline', () => {
    const view = script([line('a', 0, 1000, 'One', 'Yan')]);
    const edited = planSetCaption(view, { ...captionCuesOf(view)[0]!, text: 'Two' });
    expect(edited.ok && edited.commands[0]).toMatchObject({ cue: { text: 'Two', speaker: 'Yan' } });
    const moved = planMove(view, 'a', 30);
    expect(moved.ok && moved.commands[0]).toMatchObject({ cue: { speaker: 'Yan' } });
  });

  it('gives each speaker one colour, in order of appearance', () => {
    const colors = speakerColors([line('b', 5, 9, 'x', 'Yan'), line('a', 0, 5, 'x', 'Li')]);
    expect([...colors]).toEqual([
      ['Li', 1],
      ['Yan', 2],
    ]);
  });

  it('filters to flagged lines and moves down the speaker column with Enter', () => {
    const onSubmitEdit = vi.fn().mockResolvedValue(undefined);
    const onPlayLine = vi.fn();
    render(
      <CaptionsPanel
        project={script([line('a', 0, 1000, 'One'), line('b', 1000, 1200, 'Much too fast')])}
        playheadSeconds={0}
        mediaEndSeconds={10}
        selectedClipIds={[]}
        disabled={false}
        table
        onSeekSeconds={vi.fn()}
        onPlayLine={onPlayLine}
        onSelectClip={vi.fn()}
        onDraft={vi.fn()}
        onSubmitEdit={onSubmitEdit}
      />,
    );
    const first = screen.getByLabelText<HTMLInputElement>('Subtitle 1 speaker');
    first.focus();
    fireEvent.change(first, { target: { value: 'Yan' } });
    fireEvent.keyDown(first, { key: 'Enter' });
    expect(document.activeElement).toBe(screen.getByLabelText('Subtitle 2 speaker'));
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(onSubmitEdit.mock.calls[0]![0].commands[0].cue.speaker).toBe('Yan');

    fireEvent.click(screen.getByRole('button', { name: 'Play subtitle 2' }));
    expect(onPlayLine.mock.calls[0]![0].clipId).toBe('b');
    fireEvent.click(screen.getByRole('button', { name: '1 too fast' }));
    expect(screen.queryByLabelText('Subtitle 1 text')).toBeNull();
    expect(screen.getByLabelText('Subtitle 2 text')).not.toBeNull();
  });

  it('keeps every line in one accessible list when a long script is grouped into chunks', () => {
    const lines = Array.from({ length: 9 }, (_, i) =>
      line(`cue-${String(i + 1)}`, i * 1000, i * 1000 + 900, `Line ${String(i + 1)}`),
    );
    render(
      <CaptionsPanel
        project={script(lines)}
        playheadSeconds={0}
        mediaEndSeconds={10}
        selectedClipIds={[]}
        disabled={false}
        table
        onSeekSeconds={vi.fn()}
        onPlayLine={vi.fn()}
        onSelectClip={vi.fn()}
        onDraft={vi.fn()}
        onSubmitEdit={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const list = screen.getByRole('list', { name: 'Subtitles' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(9);
    expect(within(list).getByRole('button', { name: 'Go to subtitle 9' })).toBeTruthy();
    expect(list.querySelectorAll(':scope > .kator-captions__chunk')).toHaveLength(3);
  });
});

describe('export file names', () => {
  it('keeps Khmer, adds .mp4 and removes path characters', () => {
    expect(exportFilename('ភាគ ១')).toBe('ភាគ ១.mp4');
    expect(exportFilename('../ep/1.mp4')).toBe('ep-1.mp4');
    expect(exportFilename('  ')).toBeNull();
  });

  it('finds the containing folder from Windows and Unix export paths', () => {
    expect(exportFolderFromPath('C:\\Users\\David\\Videos\\Testing.mp4')).toBe(
      'C:\\Users\\David\\Videos',
    );
    expect(exportFolderFromPath('/home/david/Videos/Testing.mp4')).toBe('/home/david/Videos');
    expect(exportFolderFromPath('C:\\Testing.mp4')).toBe('C:\\');
    expect(exportFolderFromPath('/Testing.mp4')).toBe('/');
    expect(exportFolderFromPath('')).toBeNull();
  });
});

describe('exportErrorText', () => {
  it('explains a known failure in words and keeps the code', () => {
    expect(exportErrorText('EXPORT_OUTPUT_VALIDATION_TIMEOUT')).toBe(
      'The finished file did not pass its check, so it was not saved. Try again. (EXPORT_OUTPUT_VALIDATION_TIMEOUT)',
    );
    expect(exportErrorText('ORIGINAL_MEDIA_CHANGED:ep.mp4')).toMatch(/\(ORIGINAL_MEDIA_CHANGED\)$/);
    expect(exportErrorText('EXPORT_DIRECTORY_INVALID')).toContain('save location');
  });

  it('still shows an unknown one', () => {
    expect(exportErrorText('SOMETHING')).toBe('Export failed: SOMETHING');
    expect(exportErrorText(undefined)).toMatch(/disk space/);
  });
});
