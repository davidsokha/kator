import { useEffect, useState } from 'react';

function readMediaQuery(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(query).matches;
}

/** Subscribes to a CSS media query; falls back to false where matchMedia is unavailable. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => readMediaQuery(query));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, [query]);
  return matches;
}

/** Compact layout: side panels collapse by default below 1200 CSS pixels. */
export function useNarrowLayout(): boolean {
  return useMediaQuery('(max-width: 1200px)');
}

/** Dialogue layout: below 1400 pixels the character rail collapses into an on-demand inspector. */
export function useCollapsedRailLayout(): boolean {
  return useMediaQuery('(max-width: 1400px)');
}
