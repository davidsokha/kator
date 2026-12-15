// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PHASE_0_PROJECT_SCHEMA_VERSION, type ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import type { AudioTrackListing } from '../agent-client.js';
import { AudioTrackSection, type AudioTrackApi } from './AudioTrackSection.js';
import { deriveContactSheetUrl, deriveProxyUrl } from './contact-sheet.js';
import {
  applyServerMediaUrls,
  projectSnapshotToWorkspaceView,
  serverMediaRouteUrl,
  type MediaItemView,
} from './workspace-store.js';

// jsdom keeps popovers hidden and omits the animation API, so stub them like a browser.
beforeAll(() => {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  document.head.append(
    Object.assign(document.createElement('style'), {
      textContent: '[popover] { display: block !important }',
    }),
  );
});

afterEach(cleanup);

const GRANT = 'http://127.0.0.1:4173/api/projects/p/media/asset-01?grant=g1';

function metadata(overrides: Partial<ProjectMetadata['assets'][number]> = {}): ProjectMetadata {
  return {
    schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
    projectId: 'p',
    name: 'P',
    defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
    activeRevision: 'rev-0001',
    locks: [],
    assets: [
      {
        assetId: 'asset-01',
        aliasPath: 'assets/originals/episode.mkv',
        locator: '/media/episode.mkv',
        sha256: 'a'.repeat(64),
        duration: createRationalTime('90', 30, 1),
        codec: 'h264',
        width: 320,
        height: 240,
        readOnly: true,
        container: 'matroska',
        ...overrides,
      },
      {
        assetId: 'asset-02',
        aliasPath: 'assets/originals/plain.mp4',
        locator: '/media/plain.mp4',
        sha256: 'b'.repeat(64),
        duration: createRationalTime('90', 30, 1),
        codec: 'h264',
        width: 320,
        height: 240,
        readOnly: true,
      },
    ],
  };
}

describe('Matroska preview', () => {
  it('carries the container and the chosen track into the workspace view', () => {
    const view = projectSnapshotToWorkspaceView({
      metadata: metadata({ selectedAudioStream: { streamIndex: 2, codecName: 'aac' } }),
    });
    const [mkv, mp4] = view.media;
    expect(mkv).toMatchObject({ container: 'matroska', audioStreamIndex: 2, kind: 'video' });
    expect(mp4?.container).toBeUndefined();
    expect(mp4?.audioStreamIndex).toBeUndefined();
  });

  it('previews a Matroska asset only through its proxy, with the chosen track in the address', () => {
    const base = projectSnapshotToWorkspaceView({
      metadata: metadata({ selectedAudioStream: { streamIndex: 2, codecName: 'aac' } }),
    });
    const view = applyServerMediaUrls(
      base,
      new Map([
        ['asset-01', GRANT],
        ['asset-02', 'http://127.0.0.1:4173/api/projects/p/media/asset-02?grant=g2'],
      ]),
    );
    const [mkv, mp4] = view.media;
    expect(mkv?.previewUrl).toBe(
      'http://127.0.0.1:4173/api/projects/p/media/asset-01/proxy?grant=g1&audio=2',
    );
    // The original-bytes address is never the preview of a Matroska file.
    expect(mkv?.previewUrl).not.toBe(GRANT);
    // Frames still come from the grant itself, and the waveform follows the preview address.
    expect(mkv?.thumbnailUrl).toBe(
      'http://127.0.0.1:4173/api/projects/p/media/asset-01/thumbnail?grant=g1',
    );
    expect(mkv?.filmstripUrl).toBe(
      'http://127.0.0.1:4173/api/projects/p/media/asset-01/filmstrip?grant=g1',
    );
    expect(serverMediaRouteUrl(mkv!.previewUrl!, 'peaks')).toBe(
      'http://127.0.0.1:4173/api/projects/p/media/asset-01/peaks?grant=g1&audio=2',
    );
    // Every other asset keeps its address.
    expect(mp4?.previewUrl).toBe('http://127.0.0.1:4173/api/projects/p/media/asset-02?grant=g2');
  });

  it('keeps a different address when no track is chosen and when another one is', () => {
    const urlFor = (selected: ProjectMetadata['assets'][number]['selectedAudioStream']) =>
      applyServerMediaUrls(
        projectSnapshotToWorkspaceView({
          metadata: metadata(selected ? { selectedAudioStream: selected } : {}),
        }),
        new Map([['asset-01', GRANT]]),
      ).media[0]!.previewUrl;
    const none = urlFor(undefined);
    const first = urlFor({ streamIndex: 1, codecName: 'aac' });
    const second = urlFor({ streamIndex: 2, codecName: 'aac' });
    expect(new Set([none, first, second]).size).toBe(3);
  });

  it('derives the proxy and contact-sheet addresses without doubling /proxy', () => {
    const proxy = 'http://127.0.0.1:4173/api/projects/p/media/asset-01/proxy?grant=g1&audio=2';
    expect(deriveProxyUrl(proxy)).toBe(proxy);
    expect(deriveProxyUrl(GRANT)).toBe(
      'http://127.0.0.1:4173/api/projects/p/media/asset-01/proxy?grant=g1',
    );
    expect(deriveContactSheetUrl(proxy)).toContain('/media/asset-01/contact-sheet');
    expect(deriveContactSheetUrl(proxy)).not.toContain('/proxy');
    // A clip played from its proxy asks for the sheet read from that proxy; others do not.
    expect(deriveContactSheetUrl(GRANT, true, true)).toBe(
      'http://127.0.0.1:4173/api/projects/p/media/asset-01/contact-sheet?grant=g1&source=proxy&meta=1',
    );
    expect(deriveContactSheetUrl(GRANT, false, true)).toContain('source=proxy');
    expect(deriveContactSheetUrl(GRANT, true)).not.toContain('source=proxy');
  });
});

const MKV_MEDIA: MediaItemView = {
  id: 'asset-01',
  name: 'episode.mkv',
  kind: 'video',
  durationSeconds: 3,
  timebaseNumerator: 30,
  timebaseDenominator: 1,
  status: 'ready',
  container: 'matroska',
};

const TWO_TRACKS = [
  { index: 1, codecName: 'aac', language: 'eng', channels: 2, sampleRate: 48000, isDefault: false },
  { index: 2, codecName: 'aac', language: 'khm', channels: 2, sampleRate: 48000, isDefault: false },
];

function api(
  listing: AudioTrackListing,
  choose: AudioTrackApi['choose'] = () => Promise.resolve(),
): AudioTrackApi {
  return { list: vi.fn(() => Promise.resolve(listing)), choose };
}

describe('AudioTrackSection', () => {
  it('says nothing plays until a track is chosen, and does not guess from the language', async () => {
    render(
      <AudioTrackSection
        media={MKV_MEDIA}
        api={api({ state: 'choice-required', tracks: TWO_TRACKS, selectedIndex: null })}
        disabled={false}
      />,
    );
    expect(await screen.findByText(/plays without sound until you choose one/i)).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Audio track' }).textContent).toContain(
      'Choose a track',
    );
  });

  it('saves the chosen track and reports a refusal in words', async () => {
    const choose = vi
      .fn<(assetId: string, streamIndex: number) => Promise<void>>()
      .mockRejectedValueOnce(new Error('The project changed; reload and try again.'))
      .mockResolvedValue(undefined);
    render(
      <AudioTrackSection
        media={MKV_MEDIA}
        api={api({ state: 'choice-required', tracks: TWO_TRACKS, selectedIndex: null }, choose)}
        disabled={false}
      />,
    );
    const trigger = await screen.findByRole('combobox', { name: 'Audio track' });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: /Track 2 · khm · aac · 2 ch/ }));
    await waitFor(() => expect(choose).toHaveBeenCalledWith('asset-01', 2));
    expect(await screen.findByText('The project changed; reload and try again.')).toBeTruthy();
  });

  it('shows a lone track as text, a file without audio as such, and a stale choice as a warning', async () => {
    const { unmount } = render(
      <AudioTrackSection
        media={{ ...MKV_MEDIA, audioStreamIndex: 1 }}
        api={api({ state: 'selected', tracks: [TWO_TRACKS[0]!], selectedIndex: 1 })}
        disabled={false}
      />,
    );
    expect(await screen.findByText(/Track 1 · eng · aac · 2 ch/)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    unmount();

    const silent = render(
      <AudioTrackSection
        media={MKV_MEDIA}
        api={api({ state: 'no-audio', tracks: [], selectedIndex: null })}
        disabled={false}
      />,
    );
    expect(await screen.findByText('This file has no audio.')).toBeTruthy();
    silent.unmount();

    render(
      <AudioTrackSection
        media={{ ...MKV_MEDIA, audioStreamIndex: 2 }}
        api={api({ state: 'invalid', tracks: TWO_TRACKS, selectedIndex: null })}
        disabled={false}
      />,
    );
    expect(await screen.findByText(/no longer matches this file/i)).toBeTruthy();
  });

  it('reports an unreadable file instead of listing nothing', async () => {
    render(
      <AudioTrackSection
        media={MKV_MEDIA}
        api={{ list: () => Promise.reject(new Error('gone')), choose: vi.fn() }}
        disabled={false}
      />,
    );
    expect(await screen.findByText(/audio tracks of this file could not be read/i)).toBeTruthy();
  });

  it('cannot be changed while editing is disabled', async () => {
    render(
      <AudioTrackSection
        media={MKV_MEDIA}
        api={api({ state: 'selected', tracks: TWO_TRACKS, selectedIndex: 1 })}
        disabled
      />,
    );
    const trigger = await screen.findByRole('combobox', { name: 'Audio track' });
    expect(
      (trigger as HTMLButtonElement).disabled || trigger.getAttribute('aria-disabled'),
    ).toBeTruthy();
  });
});
