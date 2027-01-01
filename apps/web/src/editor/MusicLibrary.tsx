import {
  MUSIC_TRACKS,
  MUSIC_TRACK_GROUPS,
  type MusicTrackGroup,
  type MusicTrackId,
} from '@kator/contracts';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { PlayIcon, PlusIcon, StarFilledIcon, StarIcon, StopIcon } from '../ui/icons.js';
import { EmptyState, IconButton, InlineError } from '../ui/primitives.js';
import { formatLength } from './clock.js';
import type { planPlaceSound } from './edit-planning.js';
import { MUSIC_FAVORITES_ID, loadFavoriteMediaIds, saveFavoriteMediaIds } from './asset-library.js';

export interface MusicLibraryApi {
  readonly load: (trackId: MusicTrackId) => Promise<Blob>;
  /** Adds the music track to the project and places it at the frame, in one edit. */
  readonly add: (
    trackId: MusicTrackId,
    frame: number,
    options?: Parameters<typeof planPlaceSound>[3] & {
      readonly waitForCommit?: boolean | undefined;
    },
  ) => Promise<void>;
}

const GROUP_LABELS = {
  chill: 'music.group.chill',
  calm: 'music.group.calm',
  acoustic: 'music.group.acoustic',
  cinematic: 'music.group.cinematic',
  ambient: 'music.group.ambient',
  upbeat: 'music.group.upbeat',
} as const satisfies Record<MusicTrackGroup, string>;

/** Kator's built-in CC0 music library: listen, star, or put one at the playhead. */
export function MusicLibrary({
  load,
  query,
  favoritesOnly,
  onAdd,
}: {
  readonly load: MusicLibraryApi['load'];
  readonly query: string;
  readonly favoritesOnly: boolean;
  readonly onAdd?: ((trackId: MusicTrackId) => Promise<void>) | undefined;
}) {
  const { t } = useI18n();
  const [favorites, setFavorites] = useState(() => loadFavoriteMediaIds(MUSIC_FAVORITES_ID));
  const [playing, setPlaying] = useState<MusicTrackId | null>(null);
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState(false);
  const playerRef = useRef<{ readonly audio: HTMLAudioElement; readonly url: string } | null>(null);
  // Counts plays and stops, so a track that loads after another was chosen stays silent.
  const turnRef = useRef(0);

  const stop = () => {
    turnRef.current += 1;
    const player = playerRef.current;
    playerRef.current = null;
    if (!player) return;
    player.audio.onended = null;
    player.audio.pause();
    URL.revokeObjectURL(player.url);
  };
  useEffect(() => stop, []);

  const play = async (trackId: MusicTrackId) => {
    stop();
    const turn = turnRef.current;
    setFailed(false);
    setPlaying(trackId);
    try {
      const track = await load(trackId);
      if (turn !== turnRef.current) return;
      const url = URL.createObjectURL(track);
      const audio = new Audio(url);
      playerRef.current = { audio, url };
      audio.onended = () => {
        stop();
        setPlaying(null);
      };
      await audio.play();
    } catch {
      if (turn !== turnRef.current) return;
      stop();
      setPlaying(null);
      setFailed(true);
    }
  };

  const toggleFavorite = (trackId: MusicTrackId) => {
    const next = new Set(favorites);
    if (!next.delete(trackId)) next.add(trackId);
    setFavorites(next);
    saveFavoriteMediaIds(MUSIC_FAVORITES_ID, next);
  };

  const wanted = query.trim().toLowerCase();
  const shown = MUSIC_TRACKS.filter(
    ({ id, group }) =>
      (!favoritesOnly || favorites.has(id)) &&
      (!wanted ||
        id.includes(wanted) ||
        t(`music.item.${id}`).toLowerCase().includes(wanted) ||
        t(GROUP_LABELS[group]).toLowerCase().includes(wanted)),
  );
  if (!shown.length) {
    return favoritesOnly && !wanted ? (
      <EmptyState title={t('music.noFavorites')} description={t('music.noFavoritesDesc')} />
    ) : (
      <EmptyState title={t('music.noMatches')} description={t('media.noMatchesQuery', { query })} />
    );
  }

  return (
    <div className="kator-sounds">
      {failed ? <InlineError>{t('music.playFailed')}</InlineError> : null}
      {MUSIC_TRACK_GROUPS.map((group) => {
        const tracks = shown.filter((track) => track.group === group);
        if (!tracks.length) return null;
        const label = t(GROUP_LABELS[group]);
        return (
          <section key={group} aria-label={label}>
            <h3 className="kator-section-label">{label}</h3>
            <ul className="kator-sounds__list">
              {tracks.map(({ id, seconds }) => {
                const name = t(`music.item.${id}`);
                const isPlaying = playing === id;
                const isFavorite = favorites.has(id);
                return (
                  <li key={id} className="kator-sounds__row" data-music-id={id}>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-label={t(isPlaying ? 'music.stop' : 'music.play', { name })}
                      title={t(isPlaying ? 'music.stop' : 'music.play', { name })}
                      onClick={() => {
                        if (isPlaying) {
                          stop();
                          setPlaying(null);
                        } else void play(id);
                      }}
                    >
                      {isPlaying ? <StopIcon size={16} /> : <PlayIcon size={16} />}
                    </IconButton>
                    <span className="kator-sounds__name" title={name}>
                      {name}
                    </span>
                    <span className="kator-num kator-media-card__duration">
                      {formatLength(seconds)}
                    </span>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-pressed={isFavorite}
                      aria-label={t(isFavorite ? 'assets.favorite.remove' : 'assets.favorite.add', {
                        name,
                      })}
                      title={t(
                        isFavorite ? 'assets.favorite.removeTitle' : 'assets.favorite.addTitle',
                      )}
                      onClick={() => toggleFavorite(id)}
                    >
                      {isFavorite ? <StarFilledIcon size={16} /> : <StarIcon size={16} />}
                    </IconButton>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      disabled={!onAdd || adding}
                      aria-label={t('music.add', { name })}
                      title={t('media.insertAtPlayhead')}
                      data-agent-confirm={`Adds ${name} to the timeline at the playhead`}
                      onClick={() => {
                        setAdding(true);
                        void onAdd?.(id).finally(() => setAdding(false));
                      }}
                    >
                      <PlusIcon size={16} />
                    </IconButton>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
