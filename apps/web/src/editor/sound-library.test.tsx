// @vitest-environment jsdom
import { SOUND_EFFECTS, type SoundEffectId } from '@kator/contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/index.js';
import { SoundLibrary } from './SoundLibrary.js';

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const names = () => [...document.querySelectorAll('.kator-sounds__name')].map((n) => n.textContent);

describe('sound library', () => {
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
    URL.createObjectURL = vi.fn(() => 'blob:sound');
    URL.revokeObjectURL = revoke;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const show = (props: Partial<Parameters<typeof SoundLibrary>[0]> = {}) => {
    const load = vi.fn((_id: SoundEffectId) => Promise.resolve(new Blob(['x'])));
    const view = (extra = props) => (
      <I18nProvider locale="en">
        <SoundLibrary load={load} query="" favoritesOnly={false} {...extra} />
      </I18nProvider>
    );
    return { load, view, ...render(view()) };
  };

  it('lists every sound under its group and finds them by name or group', () => {
    const { rerender, view } = show();
    expect(names()).toHaveLength(SOUND_EFFECTS.length);
    expect(
      within(screen.getByRole('region', { name: 'Risers' })).getAllByRole('listitem'),
    ).toHaveLength(3);
    rerender(view({ query: 'bell' }));
    expect(names()).toEqual(['Bell']);
    rerender(view({ query: 'risers' }));
    expect(names()).toHaveLength(3);
    rerender(view({ query: 'zzz' }));
    expect(screen.getByText('No matching sounds')).toBeTruthy();
  });

  it('plays one sound at a time and stops when it closes', async () => {
    const { load, unmount } = show();
    await act(async () => fireEvent.click(button('Play Pop')));
    expect(load).toHaveBeenCalledWith('pop');
    await act(async () => fireEvent.click(button('Play Bell')));
    expect(pause).toHaveBeenCalledTimes(1);
    expect(button('Play Pop')).toBeTruthy();
    expect(button('Stop Bell')).toBeTruthy();
    unmount();
    expect(pause).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it('stays silent when a sound loads after it was stopped', async () => {
    let arrive = (_sound: Blob) => {};
    show({ load: () => new Promise<Blob>((resolve) => (arrive = resolve)) });
    fireEvent.click(button('Play Pop'));
    fireEvent.click(button('Stop Pop'));
    await act(async () => arrive(new Blob(['x'])));
    expect(play).not.toHaveBeenCalled();
  });

  it('says when a sound cannot be played', async () => {
    show({ load: () => Promise.reject(new Error('gone')) });
    await act(async () => fireEvent.click(button('Play Pop')));
    expect(screen.getByText('Kator could not play this sound.')).toBeTruthy();
    expect(button('Play Pop')).toBeTruthy();
  });

  it('keeps favorites for every project', () => {
    show();
    fireEvent.click(button('Add Pop to favorites'));
    cleanup();
    show({ favoritesOnly: true });
    expect(names()).toEqual(['Pop']);
    fireEvent.click(button('Remove Pop from favorites'));
    expect(screen.getByText('No favorite sounds yet')).toBeTruthy();
  });

  it('adds one sound at a time, and none while editing is off', async () => {
    let finish = () => {};
    const onAdd = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { rerender, view } = show({ onAdd });
    fireEvent.click(button('Insert Pop at playhead'));
    expect(onAdd).toHaveBeenCalledWith('pop');
    expect(button('Insert Bell at playhead').disabled).toBe(true);
    await act(async () => finish());
    expect(button('Insert Bell at playhead').disabled).toBe(false);
    expect(button('Insert Bell at playhead').hasAttribute('data-agent-confirm')).toBe(true);
    rerender(view({}));
    expect(button('Insert Bell at playhead').disabled).toBe(true);
  });
});
