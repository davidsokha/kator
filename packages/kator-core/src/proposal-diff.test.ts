import type { ProjectMetadata, ProposalRecord } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import { buildProposalComparison, createRationalTime } from './index.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const META: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'proj-diff',
  name: 'Diff test',
  defaultTimebase: TB,
  activeRevision: 'rev-1',
  locks: [],
  assets: [
    {
      assetId: 'asset-a',
      aliasPath: 'assets/originals/a.mp4',
      locator: '/readonly/a.mp4',
      sha256: 'a'.repeat(64),
      duration: f(300),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    },
    {
      assetId: 'asset-b',
      aliasPath: 'assets/originals/b.mp4',
      locator: '/readonly/b.mp4',
      sha256: 'b'.repeat(64),
      duration: f(300),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    },
  ],
};

const BASE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head>
<body>
<section id="v1">
  <video id="clip-keep" src="assets/originals/a.mp4#t=0,4" at="0"></video>
  <video id="clip-drop" src="assets/originals/b.mp4#t=0,2" at="4"></video>
</section>
</body>
</html>`;

function makeProposal(
  commands: ProposalRecord['commands'],
  baseRevision = 'rev-1',
): ProposalRecord {
  return {
    proposalId: 'prop-1',
    sessionId: 'sess-1',
    projectId: 'proj-diff',
    requestId: 'req-1',
    baseRevision,
    proposalHash: 'h'.repeat(64),
    status: 'reviewable',
    summary: 'Agent summary (ignored for diff)',
    commands,
    diff: {
      baseRevision,
      affectedClipIds: [],
      beforeDuration: f(180),
      afterDuration: f(180),
      deltaSeconds: 0,
      diagnostics: [],
    },
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
  };
}

describe('buildProposalComparison', () => {
  it('derives added, removed, moved, trimmed, template, and duration changes from compiled compositions', () => {
    const proposal = makeProposal([
      { kind: 'removeClip', clipId: 'clip-drop' },
      { kind: 'trim', clipId: 'clip-keep', sourceIn: f(0), sourceOut: f(60) },
      { kind: 'move', clipId: 'clip-keep', trackId: 'v1', at: f(30) },
      {
        kind: 'insertClip',
        clipId: 'clip-new',
        mediaId: 'asset-b',
        trackId: 'v1',
        at: f(90),
        sourceIn: f(0),
        sourceOut: f(90),
      },
      {
        kind: 'applyTemplate',
        clipId: 'tpl-1',
        trackId: 'v1',
        at: f(30),
        duration: f(60),
        templateId: 'editorial_title',
        version: 1,
        props: { text: 'Highlight Reel', subtitle: 'Day 1' },
      },
    ]);

    const { comparison, shotFiles } = buildProposalComparison({
      baseHtml: BASE_HTML,
      metadata: META,
      currentRevision: 'rev-1',
      proposal,
    });

    expect(comparison.stale).toBe(false);
    expect(comparison.beforeClipCount).toBe(2);
    expect(comparison.afterClipCount).toBe(3);
    expect(comparison.beforeDuration.ticks).toBe('180'); // 6s
    expect(comparison.afterDuration.ticks).toBe('180'); // 3s..6s = 6s
    expect(comparison.addedClips.map((c) => c.clipId)).toEqual(['clip-new', 'tpl-1']);
    expect(comparison.removedClips.map((c) => c.clipId)).toEqual(['clip-drop']);
    expect(comparison.movedClips).toHaveLength(1);
    expect(comparison.movedClips[0]).toMatchObject({
      clipId: 'clip-keep',
      beforeAt: f(0),
      afterAt: f(30),
    });
    expect(comparison.trimmedClips).toHaveLength(1);
    expect(comparison.trimmedClips[0]).toMatchObject({
      clipId: 'clip-keep',
      beforeSourceOut: f(120),
      afterSourceOut: f(60),
    });
    expect(comparison.templateChanges).toEqual([
      {
        clipId: 'tpl-1',
        kind: 'added',
        templateId: 'editorial_title',
        afterProps: { text: 'Highlight Reel', subtitle: 'Day 1' },
      },
    ]);
    expect(comparison.proposedDocument).not.toBeNull();
    expect(shotFiles['shots/tpl-1.html']).toContain('Highlight Reel');
  });

  it('reports lock conflicts and stale revisions without mutating base composition', () => {
    const lockedMeta: ProjectMetadata = {
      ...META,
      locks: [{ clipId: 'clip-keep', property: 'trim' }],
    };
    const proposal = makeProposal([
      { kind: 'trim', clipId: 'clip-keep', sourceIn: f(0), sourceOut: f(60) },
    ]);

    const lockedRes = buildProposalComparison({
      baseHtml: BASE_HTML,
      metadata: lockedMeta,
      currentRevision: 'rev-1',
      proposal,
    });
    expect(lockedRes.comparison.lockConflicts).toHaveLength(1);
    expect(lockedRes.comparison.lockConflicts[0]!.clipId).toBe('clip-keep');
    expect(lockedRes.comparison.proposedDocument).toBeNull();

    const staleRes = buildProposalComparison({
      baseHtml: BASE_HTML,
      metadata: META,
      currentRevision: 'rev-2',
      proposal,
    });
    expect(staleRes.comparison.stale).toBe(true);
    expect(staleRes.comparison.proposedDocument).toBeNull();
  });
});
