import path from 'node:path';
import { computeCompositionDuration, rationalTimeToSeconds } from '@kator/core';
import { originalIsPresent } from './agent/media-context.js';
import type { ProjectManager } from './project/project-manager.js';

/** What `kator info` shows. Media are named as in the project; no full path is included. */
export interface ProjectInfo {
  readonly projectId: string;
  readonly name: string;
  readonly revision: string;
  readonly durationSeconds: number;
  readonly width: number;
  readonly height: number;
  readonly frameRate: { readonly numerator: number; readonly denominator: number };
  readonly tracks: readonly { readonly id: string; readonly clips: number }[];
  readonly mediaCount: number;
  /** Media whose original file is not where it was. A changed file is only found on export. */
  readonly missingMedia: readonly string[];
  /** Proposed edits that are not part of the project until someone accepts them. */
  readonly waitingProposals: number;
  /** Edits are refused until an interrupted operation is resolved in the editor. */
  readonly needsRecovery: boolean;
}

export function describeProject(manager: ProjectManager): ProjectInfo {
  const { metadata, document } = manager.readState();
  return {
    projectId: metadata.projectId,
    name: metadata.name,
    revision: metadata.activeRevision,
    durationSeconds: rationalTimeToSeconds(computeCompositionDuration(document)),
    width: document.width,
    height: document.height,
    frameRate: {
      numerator: document.timebase.rateNumerator,
      denominator: document.timebase.rateDenominator,
    },
    tracks: document.tracks.map((track) => ({ id: track.id, clips: track.clips.length })),
    mediaCount: metadata.assets.length,
    missingMedia: metadata.assets
      .filter((asset) => !originalIsPresent(asset.locator))
      .map((asset) => path.posix.basename(asset.aliasPath)),
    waitingProposals: manager.store
      .listProposals(metadata.projectId)
      .filter(
        (proposal) =>
          proposal.status === 'reviewable' && proposal.baseRevision === metadata.activeRevision,
      ).length,
    needsRecovery: manager.store.getOpenRecoveryJournals(metadata.projectId).length > 0,
  };
}
