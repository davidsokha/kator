import { useEffect, useState } from 'react';
import type { AudioTrackListing } from '../agent-client.js';
import { InlineError, Notice, Select } from '../ui/primitives.js';
import type { MediaItemView } from './workspace-store.js';

/** What the inspector needs to list and choose the audio track of one video (ADR-M1-02). */
export interface AudioTrackApi {
  readonly list: (assetId: string) => Promise<AudioTrackListing>;
  /** Resolves when the choice is saved as a project revision; rejects with a readable message. */
  readonly choose: (assetId: string, streamIndex: number) => Promise<void>;
}

const NOT_CHOSEN = 'not-chosen';

function trackLabel(track: AudioTrackListing['tracks'][number], position: number): string {
  const parts = [
    `Track ${String(position + 1)}`,
    track.language ?? 'language not set',
    track.codecName ?? 'unknown format',
    ...(track.channels === null ? [] : [`${String(track.channels)} ch`]),
    ...(track.isDefault ? ['marked default'] : []),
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
    return (
      <InlineError>
        The audio tracks of this file could not be read. Check that it is available.
      </InlineError>
    );
  }
  if (!listing) return <p className="kator-muted">Reading the audio tracks…</p>;
  if (listing.state === 'no-audio' || listing.tracks.length === 0) {
    return <p className="kator-muted">This file has no audio.</p>;
  }

  const choose = (value: string) => {
    if (value === NOT_CHOSEN) return;
    setError(null);
    setSaving(true);
    api.choose(media.id, Number(value)).then(
      () => setSaving(false),
      (err: unknown) => {
        setSaving(false);
        setError(err instanceof Error ? err.message : 'The audio track could not be changed.');
      },
    );
  };

  const options = [
    ...(listing.selectedIndex === null ? [{ value: NOT_CHOSEN, label: 'Choose a track…' }] : []),
    ...listing.tracks.map((track, position) => ({
      value: String(track.index),
      label: trackLabel(track, position),
    })),
  ];
  const needsChoice = listing.state === 'choice-required' || listing.state === 'invalid';

  return (
    <>
      {listing.state === 'choice-required' ? (
        <Notice tone="warning">
          This file has several audio tracks and none is chosen, so it plays without sound until you
          choose one. Language is not used to guess.
        </Notice>
      ) : null}
      {listing.state === 'invalid' ? (
        <Notice tone="warning">
          The chosen track no longer matches this file. Choose a track again.
        </Notice>
      ) : null}
      {listing.tracks.length === 1 && !needsChoice ? (
        <p className="kator-muted">{trackLabel(listing.tracks[0]!, 0)}</p>
      ) : (
        <Select
          ariaLabel="Audio track"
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
