/**
 * Runs in the page before its own scripts. The page's time stands still between frames and moves
 * only when Kator asks for the next one, so a clip looks the same however slow the computer is.
 * Everything a page can animate with follows it: CSS and Web Animations, SVG, timers, Date and
 * requestAnimationFrame, and `window.seek(seconds)` if the page defines it. Math.random repeats.
 *
 * Plain JavaScript text: it runs in Chrome, not here.
 */
export const PAGE_CLOCK_SCRIPT = `(() => {
  'use strict';
  let now = 0;
  let nextId = 1;
  let frames = new Map();
  const timers = new Map();
  const started = new WeakMap();
  const epoch = Date.UTC(2026, 0, 1);
  const RealDate = Date;
  const report = (error) => console.error(error);

  window.Date = class Date extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(epoch + now);
      else super(...args);
    }
    static now() {
      return epoch + now;
    }
  };
  let seed = 0x2f6e2b1;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  performance.now = () => now;
  const timer = (repeats) => (run, delay, ...args) => {
    const id = nextId++;
    const wait = Math.max(repeats ? 1 : 0, Number(delay) || 0);
    if (typeof run === 'function') {
      timers.set(id, { at: now + wait, every: repeats ? wait : null, run: () => run(...args) });
    }
    return id;
  };
  window.setTimeout = timer(false);
  window.setInterval = timer(true);
  window.clearTimeout = window.clearInterval = (id) => void timers.delete(id);
  window.requestAnimationFrame = (run) => {
    frames.set(nextId, run);
    return nextId++;
  };
  window.cancelAnimationFrame = (id) => void frames.delete(id);

  const runTimers = (until) => {
    // Bounded, so that a timer that keeps adding timers cannot hold a frame for ever.
    for (let left = 10000; left > 0; left -= 1) {
      let due = null;
      for (const entry of timers) {
        if (entry[1].at <= until && (!due || entry[1].at < due[1].at)) due = entry;
      }
      if (!due) return;
      const [id, item] = due;
      now = Math.max(now, item.at);
      if (item.every === null) timers.delete(id);
      else item.at += item.every;
      try {
        item.run();
      } catch (error) {
        report(error);
      }
    }
  };

  Object.defineProperty(window, '__katorFrame', {
    value: async (ms) => {
      runTimers(ms);
      now = ms;
      const due = frames;
      frames = new Map();
      for (const run of due.values()) {
        try {
          run(ms);
        } catch (error) {
          report(error);
        }
      }
      if (typeof window.seek === 'function') await window.seek(ms / 1000);
      for (const animation of document.getAnimations()) {
        if (!started.has(animation)) started.set(animation, ms);
        animation.pause();
        animation.currentTime = ms - started.get(animation);
      }
      for (const svg of document.querySelectorAll('svg')) {
        svg.pauseAnimations();
        svg.setCurrentTime(ms / 1000);
      }
    },
  });
})()`;
