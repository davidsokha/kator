import type { DubbingSession, DubbingCue, DubbingMode } from '@kator/contracts';
import {
  captionTrackCues,
  flattenGroups,
  isCaptionTrack,
  rationalTimeToSeconds,
  clipSpeed,
  clipTimelineDuration,
} from '@kator/core';
import type { ProjectManager } from './project/project-manager.js';
import { detectSourceLanguage } from './dubbing-translation.js';

export interface DubLine {
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string | null | undefined;
}
export function resolveDubPlacement(
  state: ReturnType<ProjectManager['readState']>,
  assetId: string,
  clipId: string,
  revision: string,
) {
  const { document, metadata } = state;
  const asset = metadata.assets.find((a) => a.assetId === assetId);
  const clip = flattenGroups(document)
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === clipId);
  if (
    !asset ||
    !clip ||
    clip.disabled ||
    // Source lines and generated speech are placed one to one, so a changed speed is refused.
    clipSpeed(clip) !== 1 ||
    !['video', 'audio'].includes(clip.tag) ||
    ![asset.assetId, asset.aliasPath, asset.locator].includes(clip.sourcePath) ||
    metadata.activeRevision !== revision
  )
    return null;
  const atMs = Math.round(rationalTimeToSeconds(clip.at) * 1000);
  const inMs = Math.round(rationalTimeToSeconds(clip.sourceIn) * 1000);
  const durationMs = Math.round(rationalTimeToSeconds(clipTimelineDuration(clip)) * 1000);
  const captions = document.tracks
    .filter(isCaptionTrack)
    .flatMap(captionTrackCues)
    .sort((a, b) => a.startMs - b.startMs);
  return { clip, atMs, inMs, durationMs, captions };
}

export function linesInRange(lines: readonly DubLine[], start: number, duration: number) {
  const overlapping = lines.filter((l) => l.startMs < start + duration && l.endMs > start);
  if (
    overlapping.some(
      (l, i) =>
        l.startMs < start ||
        l.endMs > start + duration ||
        l.endMs <= l.startMs ||
        !l.text.trim() ||
        (i > 0 && overlapping[i - 1]!.endMs > l.startMs),
    )
  )
    return null;
  return overlapping.map((l) => ({ ...l, startMs: l.startMs - start, endMs: l.endMs - start }));
}

export function seedDub(
  session: DubbingSession,
  lines: readonly DubLine[],
  mode: DubbingMode,
): DubbingSession {
  const speakers = new Map<string, string>();
  const cues = lines.map((line, index): DubbingCue => {
    const khmer = detectSourceLanguage([line.text]) === 'km';
    const key = line.speaker ?? '';
    if (!speakers.has(key))
      speakers.set(key, session.voices[speakers.size]?.speakerId ?? session.voices[0]!.speakerId);
    return {
      id: 'dub-cue-' + (index + 1),
      index,
      startMs: line.startMs,
      endMs: line.endMs,
      speakerId: mode === 'dialogue' ? speakers.get(key)! : 'narrator',
      sourceText: line.text,
      sourceOrigin: 'imported',
      captionText: khmer ? line.text : '',
      spokenText: khmer ? line.text : '',
      status: 'pending',
      locked: false,
      generationId: null,
      generatedDurationMs: null,
      appliedTempo: null,
      appliedPitch: null,
      warnings: [],
      cacheKey: null,
    };
  });
  return {
    ...session,
    cues,
    sourceLanguage: detectSourceLanguage(lines.map((l) => l.text)),
    quality: { ...session.quality, totalCues: cues.length },
  };
}
