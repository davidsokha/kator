import { useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { LockIcon, VolumeIcon, VolumeXIcon } from '../../ui/icons.js';
import type { Character, DialogueLine, TimelineClip } from './data.js';
import { formatShortTime, TIMELINE_DURATION } from './data.js';

export type AudioComponentId = 'A1' | 'A2' | 'A3';

export interface AudioMixState {
  readonly A1: { readonly muted: boolean; readonly solo: boolean };
  readonly A2: { readonly muted: boolean; readonly solo: boolean };
  readonly A3: { readonly muted: boolean; readonly solo: boolean };
}

interface TimelinePanelMockProps {
  readonly lines: readonly DialogueLine[];
  readonly characters: readonly Character[];
  readonly playhead: number;
  readonly duration?: number;
  readonly selectedLineId: string | null;
  readonly selectedClipId: string | null;
  readonly separationApplied: boolean;
  readonly audioMix: AudioMixState;
  readonly onSeek: (seconds: number) => void;
  readonly onSelectLine: (lineId: string) => void;
  readonly onSelectClip: (clipId: string) => void;
  readonly onToggleMute: (track: AudioComponentId) => void;
  readonly onToggleSolo: (track: AudioComponentId) => void;
}

const TICK_STEP = 5;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function shortLabel(text: string, limit = 16): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return 'Empty';
  const chars = [...flat];
  return chars.length > limit ? `${chars.slice(0, limit - 1).join('')}…` : flat;
}

function buildMelodyClips(
  lines: readonly DialogueLine[],
  separationApplied: boolean,
): readonly TimelineClip[] {
  const clips: TimelineClip[] = [
    {
      id: 'clip-v1',
      track: 'V1',
      start: 0,
      end: TIMELINE_DURATION,
      label: 'episode-03.mkv',
      detail: 'Original picture',
    },
    {
      id: 'clip-a1',
      track: 'A1',
      start: 0,
      end: TIMELINE_DURATION,
      label: 'Original soundtrack',
      detail: separationApplied ? 'Replaced by separated audio' : 'Original mix',
    },
  ];
  if (separationApplied) {
    clips.push({
      id: 'clip-a2',
      track: 'A2',
      start: 0,
      end: TIMELINE_DURATION,
      label: 'Music & effects',
      detail: 'Separated from episode-03.mkv',
    });
  }
  return clips;
}

function TrackClip({
  clip,
  leftPct,
  widthPct,
  selected,
  muted,
  playheadInside,
  onSelect,
}: {
  readonly clip: TimelineClip;
  readonly leftPct: number;
  readonly widthPct: number;
  readonly selected: boolean;
  readonly muted: boolean;
  readonly playheadInside: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={`kator-la-clip kator-la-clip--${clip.track.toLowerCase()}`}
      style={{ left: `${String(leftPct)}%`, width: `${String(widthPct)}%` }}
      aria-label={`${clip.label}, ${formatShortTime(clip.start)} to ${formatShortTime(clip.end)}${
        muted ? ', muted' : ''
      }`}
      aria-pressed={selected}
      data-selected={selected ? 'true' : undefined}
      data-muted={muted ? 'true' : undefined}
      data-current={playheadInside ? 'true' : undefined}
      title={clip.detail ? `${clip.label} — ${clip.detail}` : clip.label}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
    >
      <span className="kator-la-clip__text">{clip.label}</span>
      {clip.track === 'A1' || clip.track === 'A2' ? (
        <span className="kator-la-clip__wave" aria-hidden="true">
          {Array.from({ length: 28 }, (_, index) => (
            <i
              key={index}
              style={{
                height: `${String(24 + ((index * 37) % 64))}%`,
              }}
            />
          ))}
        </span>
      ) : null}
      {clip.track === 'V1' ? (
        <span className="kator-la-clip__frames" aria-hidden="true">
          {Array.from({ length: 12 }, (_, index) => (
            <i key={index} />
          ))}
        </span>
      ) : null}
    </button>
  );
}

export function TimelinePanelMock({
  lines,
  characters,
  playhead,
  duration = TIMELINE_DURATION,
  selectedLineId,
  selectedClipId,
  separationApplied,
  audioMix,
  onSeek,
  onSelectLine,
  onSelectClip,
  onToggleMute,
  onToggleSolo,
}: TimelinePanelMockProps) {
  const draggingRef = useRef(false);
  const rulerRef = useRef<HTMLDivElement>(null);
  const characterName = (id: string | null) =>
    characters.find((character) => character.id === id)?.name ?? 'Unassigned';

  function seekFromPointer(event: ReactPointerEvent<HTMLElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    onSeek(ratio * duration);
  }

  function handleRulerKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onSeek(clamp(playhead - 1, 0, duration));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onSeek(clamp(playhead + 1, 0, duration));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onSeek(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onSeek(duration);
    }
  }

  const audioClips = buildMelodyClips(lines, separationApplied);
  const ticks: number[] = [];
  for (let second = 0; second <= duration; second += TICK_STEP) ticks.push(second);

  const playheadPct = clamp((playhead / duration) * 100, 0, 100);

  const renderPlayhead = (withCap = false) => (
    <div
      className="kator-la-playhead"
      style={{ left: `${String(playheadPct)}%` }}
      aria-hidden="true"
    >
      {withCap ? <span className="kator-la-playhead__cap" /> : null}
      <span className="kator-la-playhead__line" />
    </div>
  );

  const renderAudioHead = (track: AudioComponentId, label: string) => {
    const mix = audioMix[track];
    const lockedMuted = separationApplied && track === 'A1';
    return (
      <div className="kator-la-track-head">
        <span className="kator-la-track-code">{track}</span>
        <span className="kator-la-track-name">{label}</span>
        <span className="kator-la-track-toggles">
          <button
            type="button"
            className="kator-la-track-toggle"
            disabled={lockedMuted}
            aria-label={
              lockedMuted
                ? `${label} muted while separated audio is in use`
                : `${mix.muted ? 'Unmute' : 'Mute'} ${label}`
            }
            aria-pressed={mix.muted}
            title={
              lockedMuted
                ? 'Original soundtrack stays muted while separated audio is on the timeline'
                : mix.muted
                  ? `Unmute ${label}`
                  : `Mute ${label}`
            }
            onClick={() => onToggleMute(track)}
          >
            {mix.muted ? <VolumeXIcon size={12} /> : <VolumeIcon size={12} />}
          </button>
          <button
            type="button"
            className="kator-la-track-toggle"
            disabled={lockedMuted}
            aria-label={`Solo ${label}`}
            aria-pressed={mix.solo}
            title={
              lockedMuted ? 'Remove separated audio before soloing the original' : `Solo ${label}`
            }
            onClick={() => onToggleSolo(track)}
          >
            S
          </button>
        </span>
      </div>
    );
  };

  return (
    <section className="kator-la-timeline" aria-label="Timeline">
      <div className="kator-la-timeline__bar">
        <span className="kator-la-timeline__title">Timeline</span>
        <span className="kator-la-timeline__meta kator-num">30 fps · 00:38.00</span>
        <span className="kator-la-timeline__hint">
          Generated speech is ordinary audio you can trim, move and undo.
        </span>
      </div>
      <div className="kator-la-timeline__body">
        <div className="kator-la-timeline__ruler-row">
          <div className="kator-la-timeline__corner">Time</div>
          <div
            ref={rulerRef}
            className="kator-la-timeline__ruler kator-la-lane"
            role="slider"
            tabIndex={0}
            aria-label="Playhead position"
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={Number(playhead.toFixed(2))}
            aria-valuetext={formatShortTime(playhead)}
            onPointerDown={(event) => {
              draggingRef.current = true;
              event.currentTarget.setPointerCapture?.(event.pointerId);
              seekFromPointer(event);
            }}
            onPointerMove={(event) => {
              if (draggingRef.current) seekFromPointer(event);
            }}
            onPointerUp={(event) => {
              draggingRef.current = false;
              if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }}
            onPointerCancel={() => {
              draggingRef.current = false;
            }}
            onKeyDown={handleRulerKey}
          >
            {ticks.map((tick) => (
              <span
                key={tick}
                className="kator-la-tick kator-la-tick--major"
                style={{ left: `${String((tick / duration) * 100)}%` }}
              >
                <span className="kator-la-tick__label kator-num">{formatShortTime(tick)}</span>
              </span>
            ))}
            {renderPlayhead(true)}
          </div>
        </div>

        {/* Subtitles sit at the top of the stack, then picture, then sound (docs/09). */}
        <div className="kator-la-track-row">
          <div className="kator-la-track-head">
            <span className="kator-la-track-code">S1</span>
            <span className="kator-la-track-name">Subtitles</span>
          </div>
          <div className="kator-la-lane">
            {lines
              .filter((line) => line.translated.trim() !== '')
              .map((line) => {
                const selected = selectedLineId === line.id;
                const clip: TimelineClip = {
                  id: `caption-${line.id}`,
                  track: 'S1',
                  start: line.start,
                  end: line.end,
                  label: shortLabel(line.translated, 13),
                  detail: `${characterName(line.characterId)} · Khmer subtitle`,
                  lineId: line.id,
                };
                const leftPct = (line.start / duration) * 100;
                const widthPct = Math.max(0.8, ((line.end - line.start) / duration) * 100);
                return (
                  <TrackClip
                    key={clip.id}
                    clip={clip}
                    leftPct={leftPct}
                    widthPct={widthPct}
                    selected={selected || selectedClipId === clip.id}
                    muted={false}
                    playheadInside={playhead >= line.start && playhead <= line.end}
                    onSelect={() => onSelectLine(line.id)}
                  />
                );
              })}
            {renderPlayhead()}
          </div>
        </div>

        <div className="kator-la-track-row">
          <div className="kator-la-track-head">
            <span className="kator-la-track-code">V1</span>
            <span className="kator-la-track-name">Video</span>
            <span className="kator-la-track-toggles">
              <button
                type="button"
                className="kator-la-track-toggle"
                aria-label="Video track locked"
                aria-pressed="true"
                title="Video track locked"
              >
                <LockIcon size={12} />
              </button>
            </span>
          </div>
          <div className="kator-la-lane">
            {audioClips
              .filter((clip) => clip.track === 'V1')
              .map((clip) => (
                <TrackClip
                  key={clip.id}
                  clip={clip}
                  leftPct={(clip.start / duration) * 100}
                  widthPct={((clip.end - clip.start) / duration) * 100}
                  selected={selectedClipId === clip.id}
                  muted={false}
                  playheadInside={playhead >= clip.start && playhead <= clip.end}
                  onSelect={() => onSelectClip(clip.id)}
                />
              ))}
            {renderPlayhead()}
          </div>
        </div>

        <div className="kator-la-track-row">
          {renderAudioHead('A1', 'Original soundtrack')}
          <div className="kator-la-lane">
            {audioClips
              .filter((clip) => clip.track === 'A1')
              .map((clip) => {
                const muted = audioMix.A1.muted || separationApplied;
                return (
                  <TrackClip
                    key={clip.id}
                    clip={{
                      ...clip,
                      label: muted ? 'Original soundtrack · muted' : clip.label,
                    }}
                    leftPct={(clip.start / duration) * 100}
                    widthPct={((clip.end - clip.start) / duration) * 100}
                    selected={selectedClipId === clip.id}
                    muted={muted}
                    playheadInside={playhead >= clip.start && playhead <= clip.end}
                    onSelect={() => onSelectClip(clip.id)}
                  />
                );
              })}
            {renderPlayhead()}
          </div>
        </div>

        {separationApplied ? (
          <div className="kator-la-track-row">
            {renderAudioHead('A2', 'Music & effects')}
            <div className="kator-la-lane">
              {audioClips
                .filter((clip) => clip.track === 'A2')
                .map((clip) => (
                  <TrackClip
                    key={clip.id}
                    clip={clip}
                    leftPct={(clip.start / duration) * 100}
                    widthPct={((clip.end - clip.start) / duration) * 100}
                    selected={selectedClipId === clip.id}
                    muted={audioMix.A2.muted}
                    playheadInside={playhead >= clip.start && playhead <= clip.end}
                    onSelect={() => onSelectClip(clip.id)}
                  />
                ))}
              {renderPlayhead()}
            </div>
          </div>
        ) : null}

        <div className="kator-la-track-row">
          {renderAudioHead('A3', 'Khmer dialogue')}
          <div className="kator-la-lane">
            {lines
              .filter((line) => line.generated !== null)
              .map((line) => {
                const clip: TimelineClip = {
                  id: `voice-${line.id}`,
                  track: 'A3',
                  start: line.start,
                  end: line.end,
                  label: `${characterName(line.characterId)} · ${shortLabel(line.translated, 12)}`,
                  detail: 'Generated Khmer voice',
                  lineId: line.id,
                };
                return (
                  <TrackClip
                    key={clip.id}
                    clip={clip}
                    leftPct={(line.start / duration) * 100}
                    widthPct={Math.max(0.8, ((line.end - line.start) / duration) * 100)}
                    selected={selectedLineId === line.id || selectedClipId === clip.id}
                    muted={audioMix.A3.muted}
                    playheadInside={playhead >= line.start && playhead <= line.end}
                    onSelect={() => onSelectLine(line.id)}
                  />
                );
              })}
            {renderPlayhead()}
          </div>
        </div>
      </div>
    </section>
  );
}
