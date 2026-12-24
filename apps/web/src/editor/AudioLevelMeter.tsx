import { memo, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.js';

export interface AudioLevelMeterProps {
  readonly videoElement: HTMLVideoElement | null;
  readonly audioElement?: HTMLAudioElement | null | undefined;
  readonly isPlaying: boolean;
  readonly muted: boolean;
}

interface SharedAudioBus {
  readonly ctx: AudioContext;
  readonly splitter: ChannelSplitterNode;
  readonly left: AnalyserNode;
  readonly right: AnalyserNode;
}

const MIN_DB = -60;
const MAX_DB = 0;
const CLIP_THRESHOLD_DB = -0.5;
const PEAK_HOLD_MS = 1200;
const SCALE_MARKS = [
  '0',
  '-6',
  '-12',
  '-18',
  '-24',
  '-30',
  '-36',
  '-42',
  '-48',
  '-54',
  'dB',
] as const;

let sharedAudioBus: SharedAudioBus | null = null;
/** The gain of each element that plays through Web Audio, and the boost wanted for the others. */
const elementGains = new WeakMap<HTMLMediaElement, GainNode>();
const wantedBoosts = new WeakMap<HTMLMediaElement, number>();

function getOrCreateSharedAudioBus(): SharedAudioBus | null {
  if (sharedAudioBus) return sharedAudioBus;
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  try {
    const ctx = new AudioCtx();
    const splitter = ctx.createChannelSplitter(2);
    const left = ctx.createAnalyser();
    const right = ctx.createAnalyser();
    left.fftSize = 1024;
    right.fftSize = 1024;
    left.smoothingTimeConstant = 0;
    right.smoothingTimeConstant = 0;
    splitter.connect(left, 0);
    splitter.connect(right, 1);
    sharedAudioBus = { ctx, splitter, left, right };
    return sharedAudioBus;
  } catch {
    return null;
  }
}

/**
 * Starts the shared Web Audio context. Call it from a user gesture: browsers keep a new context
 * suspended until one, and opening the sound device can take a moment, so doing this on the first
 * click or key press means it is usually ready before Play is pressed.
 */
export function resumeSharedAudioContext(): void {
  const bus = getOrCreateSharedAudioBus();
  if (bus && bus.ctx.state === 'suspended') {
    void bus.ctx.resume().catch(() => {});
  }
}

function connectMediaElementToBus(
  element: HTMLMediaElement | null | undefined,
): SharedAudioBus | null {
  if (!element) return sharedAudioBus;
  const bus = getOrCreateSharedAudioBus();
  if (!bus) return null;
  if (elementGains.has(element)) return bus;
  // Routing an element into a context that is not running yet silences it and holds its playback
  // until the context starts (opening the sound device can take seconds). Until then the element
  // plays through the browser's normal output and the meter waits; the meter connects it once the
  // context is running.
  if (bus.ctx.state !== 'running') return null;

  try {
    const source = bus.ctx.createMediaElementSource(element);
    const gain = bus.ctx.createGain();
    gain.gain.value = wantedBoosts.get(element) ?? 1;
    source.connect(gain);
    gain.connect(bus.splitter);
    gain.connect(bus.ctx.destination);
    elementGains.set(element, gain);
    return bus;
  } catch {
    return bus;
  }
}

/**
 * Sets how loud an element plays. An element's own volume ends at 100%, so anything above it is
 * added in Web Audio, as soon as the browser allows that (after the first click or key press).
 */
export function setMediaGain(element: HTMLMediaElement | null, gain: number): void {
  if (!element) return;
  element.volume = Math.min(1, Math.max(0, gain));
  const boost = Math.max(1, gain);
  wantedBoosts.set(element, boost);
  const node = elementGains.get(element);
  if (node) {
    node.gain.value = boost;
    return;
  }
  if (boost === 1) return;
  const bus = connectMediaElementToBus(element) ?? getOrCreateSharedAudioBus();
  if (bus && !elementGains.has(element) && bus.ctx.state !== 'running') {
    bus.ctx.addEventListener('statechange', () => connectMediaElementToBus(element), {
      once: true,
    });
  }
}

function readAnalyserDb(analyser: AnalyserNode, buffer: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(buffer);
  let peak = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const sample = Math.abs(buffer[i] ?? 0);
    if (sample > peak) peak = sample;
  }
  if (peak <= 0.00001) return MIN_DB;
  const db = 20 * Math.log10(peak);
  return Math.max(MIN_DB, Math.min(MAX_DB, db));
}

function dbToNormalized(db: number): number {
  return Math.max(0, Math.min(1, (db - MIN_DB) / (MAX_DB - MIN_DB)));
}

/**
 * Stereo dB audio level meter inspired by audiocn.dev, painting 60fps ballistics,
 * peak-hold ticks, and clip LEDs directly via refs without triggering React re-renders.
 */
export const AudioLevelMeter = memo(function AudioLevelMeter({
  videoElement,
  audioElement = null,
  isPlaying,
  muted,
}: AudioLevelMeterProps) {
  const { t } = useI18n();
  const leftBarRef = useRef<HTMLDivElement | null>(null);
  const rightBarRef = useRef<HTMLDivElement | null>(null);
  const leftMaskRef = useRef<HTMLDivElement | null>(null);
  const rightMaskRef = useRef<HTMLDivElement | null>(null);
  const leftPeakRef = useRef<HTMLDivElement | null>(null);
  const rightPeakRef = useRef<HTMLDivElement | null>(null);
  const leftClipRef = useRef<HTMLDivElement | null>(null);
  const rightClipRef = useRef<HTMLDivElement | null>(null);
  const leftMeterRef = useRef<HTMLDivElement | null>(null);
  const rightMeterRef = useRef<HTMLDivElement | null>(null);

  // Re-run the metering effect when the context starts, so waiting elements get connected.
  const [contextState, setContextState] = useState<AudioContextState | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const warm = () => resumeSharedAudioContext();
    window.addEventListener('pointerdown', warm, { capture: true, once: true });
    window.addEventListener('keydown', warm, { capture: true, once: true });
    const bus = getOrCreateSharedAudioBus();
    const onStateChange = () => setContextState(bus?.ctx.state ?? null);
    bus?.ctx.addEventListener('statechange', onStateChange);
    onStateChange();
    return () => {
      window.removeEventListener('pointerdown', warm, { capture: true });
      window.removeEventListener('keydown', warm, { capture: true });
      bus?.ctx.removeEventListener('statechange', onStateChange);
    };
  }, []);

  const stateRef = useRef({
    leftDb: MIN_DB,
    rightDb: MIN_DB,
    leftPeakDb: MIN_DB,
    rightPeakDb: MIN_DB,
    leftPeakAt: 0,
    rightPeakAt: 0,
    leftClipped: false,
    rightClipped: false,
  });

  function applyChannelVisuals(
    maskEl: HTMLDivElement | null,
    peakEl: HTMLDivElement | null,
    barEl: HTMLDivElement | null,
    clipEl: HTMLDivElement | null,
    meterEl: HTMLDivElement | null,
    levelDb: number,
    peakDb: number,
    clipped: boolean,
  ) {
    const levelNorm = dbToNormalized(levelDb);
    if (maskEl) {
      maskEl.style.transform = `scaleY(${(1 - levelNorm).toFixed(4)})`;
    }
    if (peakEl && barEl) {
      const peakNorm = dbToNormalized(peakDb);
      if (peakNorm > 0.01) {
        const barHeight = barEl.clientHeight;
        const yPx = Math.max(0, Math.min(Math.max(0, barHeight - 2), (1 - peakNorm) * barHeight));
        peakEl.style.transform = `translate3d(0, ${yPx.toFixed(1)}px, 0)`;
        peakEl.style.opacity = '1';
      } else {
        peakEl.style.opacity = '0';
      }
    }
    if (clipEl) {
      if (clipped) {
        clipEl.dataset.clipped = 'true';
      } else {
        delete clipEl.dataset.clipped;
      }
    }
    if (meterEl) {
      meterEl.setAttribute('aria-valuenow', String(Math.round(levelDb)));
    }
  }

  function handleResetClip() {
    stateRef.current.leftClipped = false;
    stateRef.current.rightClipped = false;
    if (leftClipRef.current) delete leftClipRef.current.dataset.clipped;
    if (rightClipRef.current) delete rightClipRef.current.dataset.clipped;
  }

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return undefined;
    }

    const hasActiveMedia = Boolean(videoElement || audioElement);
    const videoBus = connectMediaElementToBus(videoElement);
    const audioBus = connectMediaElementToBus(audioElement);
    const bus = videoBus ?? audioBus;
    if (bus && isPlaying && bus.ctx.state === 'suspended') {
      void bus.ctx.resume().catch(() => {});
    }

    const leftBuffer = bus
      ? new Float32Array(new ArrayBuffer(bus.left.fftSize * Float32Array.BYTES_PER_ELEMENT))
      : null;
    const rightBuffer = bus
      ? new Float32Array(new ArrayBuffer(bus.right.fftSize * Float32Array.BYTES_PER_ELEMENT))
      : null;

    let rafId = 0;
    let lastTime = performance.now();

    function tick(now: number) {
      const dtSec = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      let targetLeftDb = MIN_DB;
      let targetRightDb = MIN_DB;

      if (bus && hasActiveMedia && leftBuffer && rightBuffer && isPlaying && !muted) {
        targetLeftDb = readAnalyserDb(bus.left, leftBuffer);
        targetRightDb = readAnalyserDb(bus.right, rightBuffer);
      }

      const s = stateRef.current;
      const decayPerSec = 36; // Smooth NLE ballistic decay rate in dB/s
      const decayStep = decayPerSec * dtSec;

      s.leftDb =
        targetLeftDb >= s.leftDb ? targetLeftDb : Math.max(targetLeftDb, s.leftDb - decayStep);
      s.rightDb =
        targetRightDb >= s.rightDb ? targetRightDb : Math.max(targetRightDb, s.rightDb - decayStep);

      if (s.leftDb >= s.leftPeakDb) {
        s.leftPeakDb = s.leftDb;
        s.leftPeakAt = now;
      } else if (now - s.leftPeakAt > PEAK_HOLD_MS) {
        s.leftPeakDb = Math.max(s.leftDb, s.leftPeakDb - 24 * dtSec);
      }

      if (s.rightDb >= s.rightPeakDb) {
        s.rightPeakDb = s.rightDb;
        s.rightPeakAt = now;
      } else if (now - s.rightPeakAt > PEAK_HOLD_MS) {
        s.rightPeakDb = Math.max(s.rightDb, s.rightPeakDb - 24 * dtSec);
      }

      if (s.leftDb >= CLIP_THRESHOLD_DB) s.leftClipped = true;
      if (s.rightDb >= CLIP_THRESHOLD_DB) s.rightClipped = true;

      applyChannelVisuals(
        leftMaskRef.current,
        leftPeakRef.current,
        leftBarRef.current,
        leftClipRef.current,
        leftMeterRef.current,
        s.leftDb,
        s.leftPeakDb,
        s.leftClipped,
      );
      applyChannelVisuals(
        rightMaskRef.current,
        rightPeakRef.current,
        rightBarRef.current,
        rightClipRef.current,
        rightMeterRef.current,
        s.rightDb,
        s.rightPeakDb,
        s.rightClipped,
      );

      const isQuiet =
        (!isPlaying || muted || !bus || !hasActiveMedia) &&
        s.leftDb <= MIN_DB + 0.05 &&
        s.rightDb <= MIN_DB + 0.05 &&
        s.leftPeakDb <= MIN_DB + 0.05 &&
        s.rightPeakDb <= MIN_DB + 0.05;

      if (!isQuiet) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    }

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [videoElement, audioElement, isPlaying, muted, contextState]);

  return (
    <aside
      className="kator-audio-meter"
      aria-label={t('meter.aria')}
      title={t('meter.title')}
      onClick={handleResetClip}
    >
      <div className="kator-audio-meter__body">
        <div className="kator-audio-meter__channels">
          <div
            ref={leftMeterRef}
            className="kator-audio-meter__channel"
            role="meter"
            aria-label={t('meter.leftAria')}
            aria-valuemin={MIN_DB}
            aria-valuemax={MAX_DB}
            aria-valuenow={MIN_DB}
          >
            <div ref={leftClipRef} className="kator-audio-meter__clip" aria-hidden="true" />
            <div ref={leftBarRef} className="kator-audio-meter__bar">
              <div className="kator-audio-meter__fill" />
              <div ref={leftMaskRef} className="kator-audio-meter__mask" />
              <div ref={leftPeakRef} className="kator-audio-meter__peak" />
            </div>
            <span className="kator-audio-meter__badge" aria-hidden="true">
              L
            </span>
          </div>

          <div
            ref={rightMeterRef}
            className="kator-audio-meter__channel"
            role="meter"
            aria-label={t('meter.rightAria')}
            aria-valuemin={MIN_DB}
            aria-valuemax={MAX_DB}
            aria-valuenow={MIN_DB}
          >
            <div ref={rightClipRef} className="kator-audio-meter__clip" aria-hidden="true" />
            <div ref={rightBarRef} className="kator-audio-meter__bar">
              <div className="kator-audio-meter__fill" />
              <div ref={rightMaskRef} className="kator-audio-meter__mask" />
              <div ref={rightPeakRef} className="kator-audio-meter__peak" />
            </div>
            <span className="kator-audio-meter__badge" aria-hidden="true">
              R
            </span>
          </div>
        </div>

        <div className="kator-audio-meter__scale" aria-hidden="true">
          {SCALE_MARKS.map((mark) => (
            <span key={mark} className="kator-audio-meter__scale-mark">
              {mark}
            </span>
          ))}
        </div>
      </div>
    </aside>
  );
});
