import {
  SOUND_EFFECTS,
  SOUND_EFFECT_GROUPS,
  type SoundEffectGroup,
  type SoundEffectId,
} from '@kator/contracts';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { PlayIcon, PlusIcon, StarFilledIcon, StarIcon, StopIcon } from '../ui/icons.js';
import { EmptyState, IconButton, InlineError } from '../ui/primitives.js';
import type { planPlaceSound } from './edit-planning.js';
import { SOUND_FAVORITES_ID, loadFavoriteMediaIds, saveFavoriteMediaIds } from './asset-library.js';

export interface SoundLibraryApi {
  readonly load: (soundId: SoundEffectId) => Promise<Blob>;
  /** Adds the sound to the project and places it at the frame, in one edit with `alongside`. */
  readonly add: (
    soundId: SoundEffectId,
    frame: number,
    options?: Parameters<typeof planPlaceSound>[3] & {
      readonly waitForCommit?: boolean | undefined;
    },
  ) => Promise<void>;
}

const GROUP_LABELS = {
  whoosh: 'sounds.group.whoosh',
  pop: 'sounds.group.pop',
  impact: 'sounds.group.impact',
  riser: 'sounds.group.riser',
  other: 'sounds.group.other',
} as const satisfies Record<SoundEffectGroup, string>;

/** Kator's own sound effects: listen, star, or put one at the playhead. */
export function SoundLibrary({
  load,
  query,
  favoritesOnly,
  onAdd,
}: {
  readonly load: SoundLibraryApi['load'];
  readonly query: string;
  readonly favoritesOnly: boolean;
  readonly onAdd?: ((soundId: SoundEffectId) => Promise<void>) | undefined;
}) {
  const { t } = useI18n();
  const [favorites, setFavorites] = useState(() => loadFavoriteMediaIds(SOUND_FAVORITES_ID));
  const [playing, setPlaying] = useState<SoundEffectId | null>(null);
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState(false);
  const playerRef = useRef<{ readonly audio: HTMLAudioElement; readonly url: string } | null>(null);
  // Counts plays and stops, so a sound that loads after another was chosen stays silent.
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

  const play = async (soundId: SoundEffectId) => {
    stop();
    const turn = turnRef.current;
    setFailed(false);
    setPlaying(soundId);
    try {
      const sound = await load(soundId);
      if (turn !== turnRef.current) return;
      const url = URL.createObjectURL(sound);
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

  const toggleFavorite = (soundId: SoundEffectId) => {
    const next = new Set(favorites);
    if (!next.delete(soundId)) next.add(soundId);
    setFavorites(next);
    saveFavoriteMediaIds(SOUND_FAVORITES_ID, next);
  };

  const wanted = query.trim().toLowerCase();
  const shown = SOUND_EFFECTS.filter(
    ({ id, group }) =>
      (!favoritesOnly || favorites.has(id)) &&
      (!wanted ||
        id.includes(wanted) ||
        t(`sounds.item.${id}`).toLowerCase().includes(wanted) ||
        t(GROUP_LABELS[group]).toLowerCase().includes(wanted)),
  );
  if (!shown.length) {
    return favoritesOnly && !wanted ? (
      <EmptyState title={t('sounds.noFavorites')} description={t('sounds.noFavoritesDesc')} />
    ) : (
      <EmptyState
        title={t('sounds.noMatches')}
        description={t('media.noMatchesQuery', { query })}
      />
    );
  }

  return (
    <div className="kator-sounds">
      {failed ? <InlineError>{t('sounds.playFailed')}</InlineError> : null}
      {SOUND_EFFECT_GROUPS.map((group) => {
        const sounds = shown.filter((sound) => sound.group === group);
        if (!sounds.length) return null;
        const label = t(GROUP_LABELS[group]);
        return (
          <section key={group} aria-label={label}>
            <h3 className="kator-section-label">{label}</h3>
            <ul className="kator-sounds__list">
              {sounds.map(({ id, seconds }) => {
                const name = t(`sounds.item.${id}`);
                const isPlaying = playing === id;
                const isFavorite = favorites.has(id);
                return (
                  <li key={id} className="kator-sounds__row" data-sound-id={id}>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-label={t(isPlaying ? 'sounds.stop' : 'sounds.play', { name })}
                      title={t(isPlaying ? 'sounds.stop' : 'sounds.play', { name })}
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
                      {t('sounds.seconds', { count: seconds.toFixed(1) })}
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
                      aria-label={t('sounds.add', { name })}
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
