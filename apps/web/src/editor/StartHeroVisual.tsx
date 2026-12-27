import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { PlayIcon, PlusIcon } from '../ui/icons.js';
import './start-hero-visual.css';

export interface StartHeroVisualProps {
  /** True when the user already has recent projects (hero is compact). */
  readonly compact?: boolean | undefined;
  /** True while the user is dragging files over the start screen. */
  readonly dragActive?: boolean | undefined;
}

/** One telling of the story, and the names of the animations that tell it. Both as in the CSS. */
const STORY_MS = 12_000;
const STORY_PREFIX = 'kator-hero-story';
/** The part of the story where every picture sits in the timeline. */
const JOINED = { from: 0.35 * STORY_MS, to: 0.8 * STORY_MS };
const SEEK_MS = 280;

/**
 * Winds the story to the nearest moment its pictures are joined and holds it there, so the timeline
 * can part for the dropped files whatever was happening; then lets it play on.
 */
function useHoldJoined(scene: RefObject<HTMLElement | null>, hold: boolean) {
  useEffect(() => {
    const root = scene.current;
    if (!hold || !root || typeof root.getAnimations !== 'function') return;
    // Empty with reduced motion: the still picture is already joined.
    const story = root
      .getAnimations({ subtree: true })
      .filter(
        (animation) =>
          animation instanceof CSSAnimation && animation.animationName.startsWith(STORY_PREFIX),
      );
    const start = Number(story[0]?.currentTime ?? 0) % STORY_MS;
    const goal = Math.min(Math.max(start, JOINED.from), JOINED.to);
    const seek = (time: number) => {
      for (const animation of story) animation.currentTime = time;
    };
    for (const animation of story) animation.pause();
    seek(start);

    const began = performance.now();
    let frame = requestAnimationFrame(function wind(now) {
      const progress = Math.min(Math.max((now - began) / SEEK_MS, 0), 1);
      seek(start + (goal - start) * (1 - (1 - progress) ** 3));
      if (progress < 1) frame = requestAnimationFrame(wind);
    });
    return () => {
      cancelAnimationFrame(frame);
      for (const animation of story) animation.play();
    };
  }, [scene, hold]);
}

/** Sound as bars every 4 units, with the swell and pauses of speech. */
const WAVE = Array.from({ length: 81 }, (_, bar) => {
  const swell = 0.35 + 0.65 * Math.abs(Math.sin(bar * 0.17 + 0.5));
  const half = 1.5 + 9.5 * swell * Math.abs(Math.sin(bar * 1.9) * Math.cos(bar * 0.61));
  return `M${String(4 + bar * 4)} ${(15 - half).toFixed(1)}v${(half * 2).toFixed(1)}`;
}).join('');

/** Subtitles without words: each box, and the strokes that stand for its text. */
const LINES = [
  { x: 14, width: 96, words: 'M24 8h16m7 0h26m7 0h20' },
  { x: 138, width: 68, words: 'M148 8h22m7 0h19' },
  { x: 224, width: 92, words: 'M234 8h12m7 0h28m7 0h18' },
] as const;

function Wave() {
  return (
    <svg className="kator-start-hero__wave" viewBox="0 0 328 30">
      <path d={WAVE} />
    </svg>
  );
}

/** A picture that is loose at first and a clip once it lands. */
function Picture({
  kind,
  width,
  video = false,
  children,
}: {
  readonly kind: 'view' | 'people' | 'cat';
  readonly width: number;
  readonly video?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span className="kator-start-hero__card" data-kind={kind}>
      <svg className="kator-start-hero__picture" viewBox={`0 0 ${String(width)} 72`}>
        {children}
      </svg>
      <span className="kator-start-hero__lift">
        {video ? (
          <span className="kator-start-hero__badge">
            <PlayIcon />
          </span>
        ) : null}
      </span>
    </span>
  );
}

/**
 * Beside "Make a new video": loose pictures drop into a timeline, gain sound and subtitles, come
 * alive as the playhead passes, and lift off again. While files are dragged over the page the
 * timeline parts to make room for them. Decorative and without words; the box says it all.
 */
export function StartHeroVisual({ compact = false, dragActive = false }: StartHeroVisualProps) {
  const scene = useRef<HTMLDivElement>(null);
  useHoldJoined(scene, dragActive);

  return (
    <div
      className="kator-start-hero"
      data-compact={compact || undefined}
      data-drag={dragActive || undefined}
      aria-hidden="true"
    >
      <div ref={scene} className="kator-start-hero__scene">
        <span className="kator-start-hero__lane" data-lane="captions" />
        <span className="kator-start-hero__lane" data-lane="video" />
        <span className="kator-start-hero__lane" data-lane="audio" />

        <span className="kator-start-hero__extras">
          <svg className="kator-start-hero__lines" viewBox="0 0 328 16">
            {LINES.map(({ x, width, words }) => (
              <g key={x} className="kator-start-hero__line">
                <rect x={x} y="0.5" width={width} height="15" rx="3" />
                <path d={words} />
              </g>
            ))}
          </svg>
          <span className="kator-start-hero__sound">
            <Wave />
          </span>
        </span>

        <Picture kind="view" width={128} video>
          <circle className="kator-start-hero__sun" cx="33" cy="23" r="10" />
          <path
            className="kator-start-hero__hills"
            d="M0 49C16 39 32 39 52 46S96 35 128 45V72H0Z"
          />
          <path className="kator-start-hero__field" d="M0 58C34 52 78 57 128 53V72H0Z" />
          <path className="kator-start-hero__trunk" d="M70 62C72 50 71 39 74 27" />
          <path
            className="kator-start-hero__fronds"
            d="M74 27q-7-8-16-2M74 27q-9-1-12 9M74 27q7-8 16-2M74 27q9-1 12 9M74 27q-2-8-9-11M74 27q2-8 9-11"
          />
        </Picture>
        <Picture kind="cat" width={112} video>
          <path className="kator-start-hero__floor" d="M0 63H112V72H0Z" />
          <path className="kator-start-hero__tail" d="M72 67C88 67 94 55 87 43" />
          <path
            className="kator-start-hero__cat"
            d="M33 72C33 56 42 49 54 49S75 56 75 72ZM39 33 40.5 14.5 51 22.5H57L67.5 14.5 69 33C71 44 63 50 54 50S37 44 39 33Z"
          />
          <g className="kator-start-hero__eyes">
            <ellipse cx="47" cy="34.5" rx="2.1" ry="2.8" />
            <ellipse cx="61" cy="34.5" rx="2.1" ry="2.8" />
          </g>
          <path className="kator-start-hero__nose" d="M52.2 40h3.6L54 42.2Z" />
        </Picture>
        <Picture kind="people" width={84}>
          <g className="kator-start-hero__adult">
            <path d="M11 84V70C11 54 21 47 33 47S55 54 55 70V84Z" />
            <circle cx="33" cy="30" r="12" />
          </g>
          <g className="kator-start-hero__child">
            <path d="M43 84V71C43 61 50 56 59 56S75 61 75 71V84Z" />
            <circle cx="59" cy="44" r="9" />
          </g>
        </Picture>

        <span className="kator-start-hero__snap" data-joint="1" />
        <span className="kator-start-hero__snap" data-joint="2" />

        <span className="kator-start-hero__playing">
          <span className="kator-start-hero__played">
            <span className="kator-start-hero__played-window">
              <svg className="kator-start-hero__lines" viewBox="0 0 328 16">
                <path d={LINES.map((line) => line.words).join('')} />
              </svg>
              <Wave />
            </span>
          </span>
          <span className="kator-start-hero__playhead" />
        </span>

        <span className="kator-start-hero__slot">
          <PlusIcon />
        </span>
      </div>
    </div>
  );
}
