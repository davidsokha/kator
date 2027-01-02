import type { ProjectMetadata } from '@kator/contracts';
import { inferTrackKind } from '@kator/core';
import type { MadeClip } from '../clips/generated-clips.js';

/** From here on the shots that are left are ordered without more previews. */
const ORDER_THE_REST_MINUTES = 15;
/** Assembly, titles, captions and checks took 4 to 5 minutes in the films made to try this. */
const ASSEMBLE_MINUTES = 9;
const ENOUGH_PREVIEWS = 3;
const LINE_PAUSE_SECONDS = 0.25;

interface SpokenPart {
  readonly mediaId: string;
  readonly ticks: number;
}

/**
 * What a turn that makes a film from nothing has finished so far. It tells the agent how much time
 * is left, and lets Kator keep the finished shots when the turn ends before they are in an edit.
 */
export class FilmInProgress {
  /** By name, in the order they were begun. A shot that is not ready has no clip. */
  private readonly shots = new Map<string, MadeClip | null>();
  private lines: readonly SpokenPart[] = [];
  private previews = 0;
  private sheets = 0;
  /** The agent has an edit of its own. */
  staged = false;

  constructor(
    private readonly timeoutMs: number,
    private readonly now: () => number = () => performance.now(),
    private readonly startedAt = now(),
  ) {}

  begun(name: string): void {
    if (!this.shots.has(name)) this.shots.set(name, null);
  }

  /** A shot made again takes the place of the first; a layer made again only that of the layer. */
  ready(clip: MadeClip): void {
    const before = this.shots.get(clip.name);
    const sameLength = before?.sourceOutTicks === clip.sourceOutTicks;
    this.shots.set(clip.name, sameLength ? { ...before, ...clip } : clip);
  }

  /** Lines made again one by one cannot be told apart, so the largest batch is kept. */
  spoken(result: unknown): void {
    const lines = (result as { lines?: unknown } | null)?.lines;
    if (!Array.isArray(lines)) return;
    const parts = lines.flatMap((line: { mediaId?: unknown; sourceOutTicks?: unknown }) => {
      const ticks = Number(line.sourceOutTicks);
      return typeof line.mediaId === 'string' && ticks > 0
        ? [{ mediaId: line.mediaId, ticks }]
        : [];
    });
    if (parts.length >= this.lines.length) this.lines = parts;
  }

  /** What to tell the agent with the result of `make_clip`, if anything. */
  hint(call: 'preview' | 'order' | 'collect'): string | null {
    if (call === 'order') this.previews = 0;
    if (call === 'preview') {
      // The first sheet of a film is its storyboard.
      this.sheets += 1;
      if (this.sheets > 1) this.previews += 1;
    }
    const left = Math.floor((this.timeoutMs - (this.now() - this.startedAt)) / 60_000);
    const time = `About ${String(Math.max(0, left))} min left in this turn.`;
    if (left < ASSEMBLE_MINUTES) {
      return this.staged
        ? `${time} Draw nothing more. Finish the edit and end the turn.`
        : `${time} Draw nothing more. Stage the finished shots and the narration with propose_revision now, then add titles, captions and sound.`;
    }
    if (left < ORDER_THE_REST_MINUTES && !this.staged) {
      return `${time} Order the shots that are left without more previews, or leave one out: assembly needs about 6 min.`;
    }
    return this.previews >= ENOUGH_PREVIEWS
      ? `${String(this.previews)} previews since the last clip you ordered. Order this shot now unless something in it is wrong.`
      : null;
  }

  /**
   * Commands that lay the finished shots one after another with the narration spread over them, for
   * an empty timeline; null when no shot is finished.
   */
  rescue(
    timebase: ProjectMetadata['defaultTimebase'],
    trackIds: readonly string[],
  ): { readonly commands: Record<string, unknown>[]; readonly shots: number } | null {
    const shots = [...this.shots.values()].filter((clip) => clip?.mediaId);
    if (!shots.length) return null;
    const time = (ticks: number) => ({ ticks: String(ticks), ...timebase });
    const commands: Record<string, unknown>[] = [];
    const ids = new Set(trackIds);
    const track = (kind: 'video' | 'audio', above = false) => {
      const found = !above && trackIds.find((id) => inferTrackKind(id) === kind);
      if (found) return found;
      const letter = kind === 'video' ? 'v' : 'a';
      let n = above ? 2 : 1;
      while (ids.has(`${letter}${String(n)}`)) n += 1;
      const trackId = `${letter}${String(n)}`;
      ids.add(trackId);
      commands.push({ kind: 'addTrack', trackId, trackKind: kind });
      return trackId;
    };
    const insert = (clipId: string, mediaId: string, trackId: string, at: number, ticks: number) =>
      commands.push({
        ...{ kind: 'insertClip', clipId, mediaId, trackId },
        ...{ at: time(at), sourceIn: time(0), sourceOut: time(ticks) },
      });
    const ground = track('video');
    const subjects = shots.some((clip) => clip?.subjectMediaId) ? track('video', true) : '';
    let end = 0;
    for (const [index, clip] of shots.entries()) {
      const ticks = Number(clip!.sourceOutTicks);
      const id = `shot-${String(index + 1)}`;
      insert(id, clip!.mediaId!, ground, end, ticks);
      if (clip!.subjectMediaId) insert(`${id}-subject`, clip!.subjectMediaId, subjects, end, ticks);
      end += ticks;
    }
    if (this.lines.length) {
      const voice = track('audio');
      const spoken = this.lines.reduce((sum, { ticks }) => sum + ticks, 0);
      const pause = Math.max(
        Math.ceil((LINE_PAUSE_SECONDS * timebase.rateNumerator) / timebase.rateDenominator),
        Math.floor((end - spoken) / (this.lines.length + 1)),
      );
      let at = Math.min(pause, Math.max(0, end - spoken));
      for (const [index, { mediaId, ticks }] of this.lines.entries()) {
        // Without a picture under it a line would play over black.
        if (at + ticks > end) break;
        insert(`line-${String(index + 1)}`, mediaId, voice, at, ticks);
        at += ticks + pause;
      }
    }
    return { commands, shots: shots.length };
  }
}
