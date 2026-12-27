// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { CAPTION_PRESETS, createRationalTime } from '@kator/core';
import type { CaptionStyle } from '@kator/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CaptionOverlay, type CaptionImageLoader } from './caption-overlay.js';
import { CaptionsPanel } from './CaptionsPanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function projectWithStyle(style: CaptionStyle): WorkspaceProjectView {
  const startTime = createRationalTime('0', 30, 1);
  const durationTime = createRationalTime('90', 30, 1);
  return {
    projectId: 'proj-cap',
    projectName: 'Captions',
    revision: 'rev-0001',
    fpsNumerator: 30,
    fpsDenominator: 1,
    media: [],
    tracks: [
      {
        id: 't-captions',
        label: 'Subtitles',
        kind: 'captions',
        locked: false,
        muted: false,
        captionStyle: style,
      },
    ],
    clips: [
      {
        id: 'c1',
        mediaId: '',
        trackId: 't-captions',
        label: 'Hello',
        startTime,
        durationTime,
        locked: false,
        missing: false,
        caption: {
          startMs: 0,
          endMs: 3000,
          text: 'Hello',
        },
      },
    ],
  };
}

describe('CaptionOverlay', () => {
  it('shows an instant draft style immediately and swaps to the rendered PNG when ready', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:caption-1');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    let resolveFirst!: (blob: Blob) => void;
    let resolveSecond!: (blob: Blob) => void;
    const signals: AbortSignal[] = [];
    const loadImage = vi.fn<CaptionImageLoader>((_input, signal) => {
      signals.push(signal);
      return new Promise<Blob>((resolve) => {
        if (signals.length === 1) resolveFirst = resolve;
        else resolveSecond = resolve;
      });
    });

    const playhead = createRationalTime('15', 30, 1);
    const { container, rerender } = render(
      <CaptionOverlay
        project={projectWithStyle({ preset: 'outline', size: 4, bottom: 15, color: 'FFFFFF' })}
        playhead={playhead}
        loadImage={loadImage}
      />,
    );

    const draft1 = container.querySelector<HTMLElement>('.kator-preview-caption-draft');
    expect(draft1?.dataset['preset']).toBe('outline');
    expect(container.querySelector('img.kator-preview-caption')).toBeNull();

    await act(async () => {
      await Promise.resolve();
    });
    expect(loadImage).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst(new Blob(['png1'], { type: 'image/png' }));
      await Promise.resolve();
    });

    const img1 = container.querySelector<HTMLImageElement>('img.kator-preview-caption');
    expect(img1?.getAttribute('data-caption-current')).toBe('true');
    expect(container.querySelector('.kator-preview-caption-draft')).toBeNull();

    // A slider drag previews the new style immediately without starting FFmpeg work.
    const nextProject = projectWithStyle({ preset: 'box', size: 6, bottom: 25, color: 'FFE066' });
    rerender(
      <CaptionOverlay
        project={nextProject}
        playhead={playhead}
        loadImage={loadImage}
        isDraftingStyle
      />,
    );

    const draft2 = container.querySelector<HTMLElement>('.kator-preview-caption-draft');
    expect(draft2?.dataset['preset']).toBe('box');
    expect(draft2?.style.getPropertyValue('--kator-caption-bottom')).toBe('25%');
    expect(draft2?.style.getPropertyValue('--kator-caption-color')).toBe('#FFE066');
    expect(container.querySelector('img.kator-preview-caption')).toBeNull();
    expect(loadImage).toHaveBeenCalledTimes(1);

    rerender(<CaptionOverlay project={nextProject} playhead={playhead} loadImage={loadImage} />);
    expect(loadImage).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveSecond(new Blob(['png2'], { type: 'image/png' }));
      await Promise.resolve();
    });
    expect(
      container.querySelector('img.kator-preview-caption')?.getAttribute('data-caption-current'),
    ).toBe('true');
  });

  it('propagates new Khmer-first caption presets to draft previews', () => {
    const playhead = createRationalTime('15', 30, 1);
    const loadImage = vi.fn<CaptionImageLoader>(() => new Promise(() => undefined));
    for (const preset of CAPTION_PRESETS) {
      const { container, unmount } = render(
        <CaptionOverlay
          project={projectWithStyle({ preset, size: 6.5, bottom: 24, color: 'FFFFFF' })}
          playhead={playhead}
          loadImage={loadImage}
          isDraftingStyle
        />,
      );
      expect(
        container.querySelector<HTMLElement>('.kator-preview-caption-draft')?.dataset['preset'],
      ).toBe(preset);
      unmount();
    }
  });

  it('renders all 8 named caption presets in CaptionsPanel and submits setCaptionStyle on click', () => {
    const onSubmitEdit = vi.fn(async () => undefined);
    const { getByRole } = render(
      <CaptionsPanel
        project={projectWithStyle({ preset: 'outline', size: 6.5, bottom: 24, color: 'FFFFFF' })}
        playheadSeconds={0}
        mediaEndSeconds={10}
        selectedClipIds={[]}
        disabled={false}
        onSeekSeconds={() => undefined}
        onSelectClip={() => undefined}
        onPlayLine={() => undefined}
        onDraft={() => undefined}
        onSubmitEdit={onSubmitEdit}
      />,
    );
    const group = getByRole('group', { name: 'Subtitle background' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons).toHaveLength(CAPTION_PRESETS.length);
    const noir = within(group).getByRole('button', { name: 'Noir strip' });
    expect(noir.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(within(group).getByRole('button', { name: 'Outline' }));
    expect(onSubmitEdit).not.toHaveBeenCalled();
    fireEvent.click(noir);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(onSubmitEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        commands: [
          {
            kind: 'setCaptionStyle',
            trackId: 't-captions',
            style: { preset: 'noir_strip', size: 6.5, bottom: 24, color: 'FFFFFF' },
          },
        ],
      }),
    );
  });

  it('warns without silently overriding color when switching an explicit dark color onto noir_strip', () => {
    const onSubmitEdit = vi.fn(async () => undefined);
    const { getByRole } = render(
      <CaptionsPanel
        project={projectWithStyle({ preset: 'cream_pill', size: 6.5, bottom: 24, color: '171916' })}
        playheadSeconds={0}
        mediaEndSeconds={10}
        selectedClipIds={[]}
        disabled={false}
        onSeekSeconds={() => undefined}
        onSelectClip={() => undefined}
        onPlayLine={() => undefined}
        onDraft={() => undefined}
        onSubmitEdit={onSubmitEdit}
      />,
    );
    const group = getByRole('group', { name: 'Subtitle background' });
    fireEvent.click(within(group).getByRole('button', { name: 'Noir strip' }));
    expect(onSubmitEdit).not.toHaveBeenCalled();
    const fixBtn = getByRole('button', { name: 'Use #FBF3E4' });
    fireEvent.click(fixBtn);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(onSubmitEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        commands: [
          {
            kind: 'setCaptionStyle',
            trackId: 't-captions',
            style: { preset: 'noir_strip', size: 6.5, bottom: 24, color: 'FBF3E4' },
          },
        ],
      }),
    );
  });
});
