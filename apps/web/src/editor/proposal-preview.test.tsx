// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProposalRecord } from '@kator/contracts';
import {
  createRationalTime,
  rationalTimeToSeconds,
  type ParsedFilmDocument,
  type ProposalComparison,
} from '@kator/core';
import {
  buildProposalChangeStops,
  effectiveProposalPreviewMode,
  findFirstProposalChangeTime,
  isProposalPreviewable,
  selectActiveProposal,
} from './proposal-preview.js';
import { playheadContext } from './selection-reference.js';
import { TimelinePanel } from './TimelinePanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

afterEach(cleanup);

const f = (frames: number) => createRationalTime(String(frames), 30, 1);

function makeProposal(overrides: Partial<ProposalRecord> = {}): ProposalRecord {
  return {
    proposalId: 'prop-1',
    sessionId: 'sess-1',
    projectId: 'proj-1',
    requestId: 'req-1',
    baseRevision: 'rev-1',
    proposalHash: 'a'.repeat(64),
    status: 'reviewable',
    summary: 'Add intro title and whoosh',
    commands: [],
    diff: {
      baseRevision: 'rev-1',
      affectedClipIds: ['c1'],
      beforeDuration: f(0),
      afterDuration: f(90),
      deltaSeconds: 3,
      diagnostics: [],
    },
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
    ...overrides,
  };
}

const PROPOSED_DOC: ParsedFilmDocument = {
  width: 1920,
  height: 1080,
  timebase: { rateNumerator: 30, rateDenominator: 1 },
  tracks: [],
};

function makeComparison(overrides: Partial<ProposalComparison> = {}): ProposalComparison {
  return {
    proposalId: 'prop-1',
    baseRevision: 'rev-1',
    currentRevision: 'rev-1',
    stale: false,
    beforeDuration: f(0),
    afterDuration: f(90),
    deltaSeconds: 3,
    beforeClipCount: 0,
    afterClipCount: 1,
    settingChanges: [],
    captionChanges: [],
    trackListChanges: [],
    stageChange: null,
    addedClips: [],
    removedClips: [],
    movedClips: [],
    trimmedClips: [],
    templateChanges: [],
    trackChanges: [],
    overrideChanges: [],
    lockConflicts: [],
    validationErrors: [],
    proposedDocument: PROPOSED_DOC,
    ...overrides,
  };
}

const MINIMAL_PROJECT: WorkspaceProjectView = {
  projectId: 'proj-1',
  projectName: 'Intro',
  revision: 'rev-1#proposal-prop-1',
  fpsNumerator: 30,
  fpsDenominator: 1,
  stage: { width: 1920, height: 1080 },
  tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
  clips: [],
  media: [],
  markers: [],
};

describe('proposal live preview helpers', () => {
  it('treats a clean, up-to-date reviewable proposal as previewable and rejects stale/conflicting ones', () => {
    const proposal = makeProposal();
    const comparison = makeComparison();
    expect(isProposalPreviewable(proposal, comparison, 'rev-1')).toBe(true);
    expect(isProposalPreviewable(proposal, comparison, 'rev-2')).toBe(false);
    expect(isProposalPreviewable(makeProposal({ status: 'applied' }), comparison, 'rev-1')).toBe(
      false,
    );
    expect(isProposalPreviewable(proposal, makeComparison({ stale: true }), 'rev-1')).toBe(false);
    expect(
      isProposalPreviewable(
        proposal,
        makeComparison({ lockConflicts: [{ clipId: 'c1', reason: 'locked' }] }),
        'rev-1',
      ),
    ).toBe(false);
    expect(
      isProposalPreviewable(proposal, makeComparison({ validationErrors: ['bad'] }), 'rev-1'),
    ).toBe(false);
  });

  it('defaults to "after" when previewable, respects user "before", and falls back to "before" when unavailable', () => {
    expect(effectiveProposalPreviewMode('after', true)).toBe('after');
    expect(effectiveProposalPreviewMode('before', true)).toBe('before');
    expect(effectiveProposalPreviewMode('after', false)).toBe('before');
  });

  it('lets a newly staged reviewable session proposal supersede an old settled selectedProposalId', () => {
    const oldApplied = makeProposal({ proposalId: 'prop-old', status: 'applied' });
    const liveStaged = makeProposal({ proposalId: 'prop-live', status: 'reviewable' });
    const picked = selectActiveProposal({
      allProposals: [liveStaged, oldApplied],
      selectedProposalId: 'prop-old',
      sessionProposals: [liveStaged],
      projectProposals: [oldApplied],
      activeRevision: 'rev-1',
    });
    expect(picked?.proposalId).toBe('prop-live');
  });

  it('picks the earliest content change past fade-in, ignores pure moves when content changed, and returns null for stage-only edits', () => {
    const project: WorkspaceProjectView = {
      ...MINIMAL_PROJECT,
      clips: [
        {
          id: 'moved-1',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Moved',
          startTime: f(0),
          durationTime: f(90),
          locked: false,
          missing: false,
        },
        {
          id: 'added-1',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Added',
          startTime: f(150),
          durationTime: f(90),
          fades: { inMs: 500, outMs: 0 },
          locked: false,
          missing: false,
        },
      ],
    };
    const contentTarget = findFirstProposalChangeTime(
      makeComparison({
        movedClips: [
          {
            clipId: 'moved-1',
            fromTrackId: 'v1',
            toTrackId: 'v1',
            beforeAt: f(30),
            afterAt: f(0),
          },
        ],
        addedClips: [
          {
            clipId: 'added-1',
            trackId: 'v1',
            tag: 'video',
            sourcePath: 'a.mp4',
            at: f(150),
            duration: f(90),
          },
        ],
      }),
      project,
    );
    expect(contentTarget).not.toBeNull();
    // 5.0s start + 0.55s (past 500ms fade-in) = ~5.55s
    expect(rationalTimeToSeconds(contentTarget!)).toBeCloseTo(5.55, 1);

    const stageOnly = findFirstProposalChangeTime(
      makeComparison({
        stageChange: {
          before: { width: 1920, height: 1080 },
          after: { width: 1080, height: 1920 },
        },
      }),
      project,
    );
    expect(stageOnly).toBeNull();
  });

  it('groups linked clips and nearby captions into chronological change stops and formats playhead context', () => {
    const afterProject: WorkspaceProjectView = {
      ...MINIMAL_PROJECT,
      clips: [
        {
          id: 'v-1',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Intro Shot',
          linkId: 'link-1',
          startTime: f(30),
          durationTime: f(90),
          locked: false,
          missing: false,
        },
        {
          id: 'a-1',
          mediaId: 'm1',
          trackId: 'a1',
          label: 'Intro Audio',
          linkId: 'link-1',
          startTime: f(30),
          durationTime: f(90),
          locked: false,
          missing: false,
        },
      ],
    };
    const stops = buildProposalChangeStops(
      makeComparison({
        addedClips: [
          {
            clipId: 'v-1',
            trackId: 'v1',
            tag: 'video',
            sourcePath: 'a.mp4',
            at: f(30),
            duration: f(90),
          },
          {
            clipId: 'a-1',
            trackId: 'a1',
            tag: 'audio',
            sourcePath: 'a.mp4',
            at: f(30),
            duration: f(90),
          },
        ],
        removedClips: [
          {
            clipId: 'old-1',
            trackId: 'v1',
            tag: 'video',
            sourcePath: 'b.mp4',
            at: f(180),
            duration: f(60),
          },
        ],
        stageChange: {
          before: { width: 1920, height: 1080 },
          after: { width: 1080, height: 1920 },
        },
      }),
      afterProject,
      MINIMAL_PROJECT,
    );
    expect(stops).toHaveLength(2);
    expect(stops[0]?.mode).toBe('after');
    expect(stops[1]?.mode).toBe('before');

    const hintAfter = playheadContext(afterProject, f(45), true);
    expect(hintAfter).toContain('Viewing proposed edit (After');
    expect(hintAfter).toContain('v-1 "Intro Shot"');
  });
});

describe('TimelinePanel proposal preview toolbar controls', () => {
  it('shows Live agent preview badge and Before/After toggle while an agent turn is running', () => {
    const onModeChange = vi.fn();
    render(
      <TimelinePanel
        project={MINIMAL_PROJECT}
        zoomPxPerSecond={40}
        playhead={f(0)}
        selectedClipIds={[]}
        proposalDiff={{ addedIds: new Set(['c1']), modifiedIds: new Set() }}
        proposalPreview={{ mode: 'after', live: true, onModeChange }}
        onZoomStep={() => {}}
        onZoomChange={() => {}}
        onZoomReset={() => {}}
        onSeekTime={() => {}}
        onSelectClip={() => {}}
      />,
    );

    expect(screen.getByText('Live agent preview')).toBeTruthy();
    const beforeBtn = screen.getByRole('button', { name: 'Before' });
    const afterBtn = screen.getByRole('button', { name: 'After' });
    expect(afterBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(beforeBtn);
    expect(onModeChange).toHaveBeenCalledWith('before');
  });

  it('shows Previewing proposal badge when a staged proposal is waiting after the turn finishes', () => {
    render(
      <TimelinePanel
        project={MINIMAL_PROJECT}
        zoomPxPerSecond={40}
        playhead={f(0)}
        selectedClipIds={[]}
        proposalDiff={{ addedIds: new Set(['c1']), modifiedIds: new Set() }}
        proposalPreview={{ mode: 'after', live: false, onModeChange: () => {} }}
        onZoomStep={() => {}}
        onZoomChange={() => {}}
        onZoomReset={() => {}}
        onSeekTime={() => {}}
        onSelectClip={() => {}}
      />,
    );

    expect(screen.getByText('Previewing proposal')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Step through proposed changes' })).toBeNull();
  });

  it('shows the conditional change stepper only when 2 or more change groups exist', () => {
    const onStepChange = vi.fn();
    render(
      <TimelinePanel
        project={MINIMAL_PROJECT}
        zoomPxPerSecond={40}
        playhead={f(0)}
        selectedClipIds={[]}
        proposalDiff={{ addedIds: new Set(['c1']), modifiedIds: new Set() }}
        proposalPreview={{
          mode: 'after',
          live: false,
          onModeChange: () => {},
          changeCount: 3,
          changeIndex: 0,
          onStepChange,
        }}
        onZoomStep={() => {}}
        onZoomChange={() => {}}
        onZoomReset={() => {}}
        onSeekTime={() => {}}
        onSelectClip={() => {}}
      />,
    );

    expect(screen.getByText('1 of 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next change' }));
    expect(onStepChange).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: 'Previous change' }));
    expect(onStepChange).toHaveBeenCalledWith(-1);
  });
});
