// @vitest-environment jsdom
import { MUSIC_TRACKS, type MusicTrackId } from '@kator/contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/index.js';
import { MusicLibrary } from './MusicLibrary.js';

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const names = () => [...document.querySelectorAll('.kator-sounds__name')].map((n) => n.textContent);

describe('music library', () => {
  const play = vi.fn(() => Promise.resolve());
  const pause = vi.fn();
  const revoke = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      'Audio',
      class {
        onended: (() => void) | null = null;
        play = play;
        pause = pause;
      },
    );
    URL.createObjectURL = vi.fn(() => 'blob:music');
    URL.revokeObjectURL = revoke;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const show = (props: Partial<Parameters<typeof MusicLibrary>[0]> = {}) => {
    const load = vi.fn((_id: MusicTrackId) => Promise.resolve(new Blob(['x'])));
    const view = (extra = props) => (
      <I18nProvider locale="en">
        <MusicLibrary load={load} query="" favoritesOnly={false} {...extra} />
      </I18nProvider>
    );
    return { load, view, ...render(view()) };
  };

  it('lists every track under its group and finds them by name or group', () => {
    const { rerender, view } = show();
    expect(names()).toHaveLength(MUSIC_TRACKS.length);
    expect(
      within(screen.getByRole('region', { name: 'Chill and lo-fi' })).getAllByRole('listitem'),
    ).toHaveLength(2);
    rerender(view({ query: 'snowfall' }));
    expect(names()).toEqual(['Snowfall']);
    rerender(view({ query: 'cinematic' }));
    expect(names()).toEqual(['Field of dreams', 'Battle theme']);
    rerender(view({ query: 'zzz' }));
    expect(screen.getByText('No matching tracks')).toBeTruthy();
  });

  it('plays one track at a time and stops when it closes', async () => {
    const { load, unmount } = show();
    await act(async () => fireEvent.click(button('Play Snowfall')));
    expect(load).toHaveBeenCalledWith('snowfall');
    await act(async () => fireEvent.click(button('Play Apple cider')));
    expect(pause).toHaveBeenCalledTimes(1);
    expect(button('Play Snowfall')).toBeTruthy();
    expect(button('Stop Apple cider')).toBeTruthy();
    unmount();
    expect(pause).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it('stays silent when a track loads after it was stopped', async () => {
    let arrive = (_track: Blob) => {};
    show({ load: () => new Promise<Blob>((resolve) => (arrive = resolve)) });
    fireEvent.click(button('Play Snowfall'));
    fireEvent.click(button('Stop Snowfall'));
    await act(async () => arrive(new Blob(['x'])));
    expect(play).not.toHaveBeenCalled();
  });

  it('says when a track cannot be played', async () => {
    show({ load: () => Promise.reject(new Error('gone')) });
    await act(async () => fireEvent.click(button('Play Snowfall')));
    expect(screen.getByText('Kator could not play this track.')).toBeTruthy();
    expect(button('Play Snowfall')).toBeTruthy();
  });

  it('keeps favorites for every project', () => {
    show();
    fireEvent.click(button('Add Snowfall to favorites'));
    cleanup();
    show({ favoritesOnly: true });
    expect(names()).toEqual(['Snowfall']);
    fireEvent.click(button('Remove Snowfall from favorites'));
    expect(screen.getByText('No favorite tracks yet')).toBeTruthy();
  });

  it('adds one track at a time, and none while editing is off', async () => {
    let finish = () => {};
    const onAdd = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { rerender, view } = show({ onAdd });
    fireEvent.click(button('Insert Snowfall at playhead'));
    expect(onAdd).toHaveBeenCalledWith('snowfall');
    expect(button('Insert Apple cider at playhead').disabled).toBe(true);
    await act(async () => finish());
    expect(button('Insert Apple cider at playhead').disabled).toBe(false);
    expect(button('Insert Apple cider at playhead').hasAttribute('data-agent-confirm')).toBe(true);
    rerender(view({}));
    expect(button('Insert Apple cider at playhead').disabled).toBe(true);
  });
});
