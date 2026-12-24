import type { TimelineMarker } from '@kator/contracts';
import { reconstructRationalSeconds, type TimebaseSpec } from './film.js';
import { CoreValidationError, compareRationalTime, formatMediaFragmentSeconds } from './timing.js';

/**
 * Named points on the timeline. They are saved on `<body>` of film.html, never drawn on the
 * picture and never exported. A film without markers is written exactly as before.
 */
export const MARKERS_ATTR = 'data-kator-markers';
export const MAX_MARKERS = 500;
export const MARKER_NAME_MAX = 120;

const MARKER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function reject(message: string): never {
  throw new CoreValidationError('UNSUPPORTED_MUTATION', message);
}

export function validateMarkerName(value: unknown): string {
  if (typeof value !== 'string' || CONTROL_RE.test(value)) reject('marker.name must be one line');
  const name = value.trim();
  if (name.length > MARKER_NAME_MAX) {
    reject(`marker.name can hold ${String(MARKER_NAME_MAX)} characters`);
  }
  return name;
}

export function sortMarkers(markers: readonly TimelineMarker[]): TimelineMarker[] {
  return [...markers].sort(
    (a, b) => compareRationalTime(a.at, b.at) || (a.markerId < b.markerId ? -1 : 1),
  );
}

export function parseMarkers(raw: string | true | undefined, timebase: TimebaseSpec) {
  if (raw === undefined) return [];
  let saved: unknown;
  try {
    saved = JSON.parse(raw === true ? '' : raw);
  } catch {
    reject('film.html has an unreadable marker list');
  }
  if (!Array.isArray(saved) || saved.length > MAX_MARKERS) reject('film.html has too many markers');
  const seen = new Set<string>();
  return sortMarkers(
    saved.map((item: unknown): TimelineMarker => {
      const { id, at, name } = (item ?? {}) as Record<string, unknown>;
      if (typeof id !== 'string' || !MARKER_ID_RE.test(id) || seen.has(id)) {
        reject('film.html has a marker without its own id');
      }
      seen.add(id);
      return {
        markerId: id,
        at: reconstructRationalSeconds(typeof at === 'string' ? at : '', timebase, `marker ${id}`),
        name: validateMarkerName(name ?? ''),
      };
    }),
  );
}

export function serializeMarkers(markers: readonly TimelineMarker[]): string {
  return JSON.stringify(
    sortMarkers(markers).map(({ markerId, at, name }) => ({
      id: markerId,
      at: formatMediaFragmentSeconds(at, 3),
      ...(name ? { name } : {}),
    })),
  );
}
