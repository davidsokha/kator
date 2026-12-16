import { useEffect, useState } from 'react';
import type { AudioTrackListing } from '../agent-client.js';
import { translate, type SupportedLocale, useI18n } from '../i18n/index.js';
import { InlineError, Notice, Select } from '../ui/primitives.js';
import type { MediaItemView } from './workspace-store.js';

/** What the inspector needs to list and choose the audio track of one video (ADR-M1-02). */
export interface AudioTrackApi {
  readonly list: (assetId: string) => Promise<AudioTrackListing>;
  /** Resolves when the choice is saved as a project revision; rejects with a readable message. */
  readonly choose: (assetId: string, streamIndex: number) => Promise<void>;
}

const NOT_CHOSEN = 'not-chosen';

function trackLabel(
  track: AudioTrackListing['tracks'][number],
  position: number,
  locale: SupportedLocale,
): string {
  const parts = [
    translate(locale, 'audio.trackItem', { num: position + 1 }),
    track.language ?? translate(locale, 'audio.langUnset'),
    track.codecName ?? translate(locale, 'audio.formatUnknown'),
    ...(track.channels === null
      ? []
      : [translate(locale, 'audio.channels', { count: track.channels })]),
    ...(track.isDefault ? [translate(locale, 'audio.markedDefault')] : []),
  ];
  return parts.join(' · ');
}

/**
 * The audio a video plays, is exported with and shows a waveform for. A file with several audio
 * tracks and no clear default has no sound until one is chosen, so the choice is shown plainly
 * instead of being guessed from the language.
 */
export function AudioTrackSection({
  media,
  api,
  disabled,
}: {
  readonly media: MediaItemView;
  readonly api: AudioTrackApi;
  readonly disabled: boolean;
}) {
  const { locale, t } = useI18n();
  const [listing, setListing] = useState<AudioTrackListing | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A new choice (from here or an undo) changes this, which reads the tracks again.
  const choiceKey = media.audioStreamIndex ?? -1;

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    api.list(media.id).then(
      (next) => {
        if (!cancelled) setListing(next);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, media.id, choiceKey]);

  if (failed) {
    return <InlineError>{t('audio.readFailed')}</InlineError>;
  }
  if (!listing) return <p className="kator-muted">{t('audio.reading')}</p>;
  if (listing.state === 'no-audio' || listing.tracks.length === 0) {
    return <p className="kator-muted">{t('audio.noAudio')}</p>;
  }

  const choose = (value: string) => {
    if (value === NOT_CHOSEN) return;
    setError(null);
    setSaving(true);
    api.choose(media.id, Number(value)).then(
      () => setSaving(false),
      (err: unknown) => {
        setSaving(false);
        setError(err instanceof Error ? err.message : t('audio.changeFailed'));
      },
    );
  };

  const options = [
    ...(listing.selectedIndex === null
      ? [{ value: NOT_CHOSEN, label: t('audio.chooseTrack') }]
      : []),
    ...listing.tracks.map((track, position) => ({
      value: String(track.index),
      label: trackLabel(track, position, locale),
    })),
  ];
  const needsChoice = listing.state === 'choice-required' || listing.state === 'invalid';

  return (
    <>
      {listing.state === 'choice-required' ? (
        <Notice tone="warning">{t('audio.choiceRequired')}</Notice>
      ) : null}
      {listing.state === 'invalid' ? (
        <Notice tone="warning">{t('audio.invalidChoice')}</Notice>
      ) : null}
      {listing.tracks.length === 1 && !needsChoice ? (
        <p className="kator-muted">{trackLabel(listing.tracks[0]!, 0, locale)}</p>
      ) : (
        <Select
          ariaLabel={t('audio.trackAria')}
          value={listing.selectedIndex === null ? NOT_CHOSEN : String(listing.selectedIndex)}
          options={options}
          disabled={disabled || saving}
          onChange={choose}
        />
      )}
      {error ? <InlineError>{error}</InlineError> : null}
    </>
  );
}
