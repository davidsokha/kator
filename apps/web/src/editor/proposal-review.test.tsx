// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProposalRecord } from '@kator/contracts';
import { createRationalTime, type ProposalComparison } from '@kator/core';
import { ProposalReviewPanel } from './ProposalReviewPanel.js';

afterEach(cleanup);

const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const BASE_PROPOSAL: ProposalRecord = {
  proposalId: 'prop-ui-1',
  sessionId: 'sess-1',
  projectId: 'proj-1',
  requestId: 'req-1',
  baseRevision: 'rev-1',
  proposalHash: 'a'.repeat(64),
  status: 'reviewable',
  summary: 'Assemble 30s highlight reel',
  commands: [],
  diff: {
    baseRevision: 'rev-1',
    affectedClipIds: ['seg-1', 'tpl-1'],
    beforeDuration: f(1350),
    afterDuration: f(900),
    deltaSeconds: -15,
    diagnostics: [
      {
        code: 'VERY_SHORT_CLIP',
        clipId: 'seg-1',
        message: 'Clip "seg-1" is very short (0.33s)',
        severity: 'warning',
      },
      {
        code: 'REPAIR_APPLIED',
        message: 'Clamped segment 1 duration to selected source bound',
        severity: 'info',
      },
    ],
  },
  createdAt: '2026-12-11T00:00:00.000Z',
  updatedAt: '2026-12-11T00:00:00.000Z',
};

const BASE_COMPARISON: ProposalComparison = {
  proposalId: 'prop-ui-1',
  baseRevision: 'rev-1',
  currentRevision: 'rev-1',
  stale: false,
  beforeDuration: f(1350),
  afterDuration: f(900),
  deltaSeconds: -15,
  beforeClipCount: 8,
  afterClipCount: 6,
  stageChange: null,
  addedClips: [
    {
      clipId: 'seg-1',
      trackId: 'v1',
      tag: 'video',
      sourcePath: 'assets/originals/a.mp4',
      at: f(0),
      duration: f(180),
    },
  ],
  removedClips: [
    {
      clipId: 'old-1',
      trackId: 'v1',
      tag: 'video',
      sourcePath: 'assets/originals/b.mp4',
      at: f(0),
      duration: f(90),
    },
  ],
  movedClips: [
    {
      clipId: 'keep-1',
      fromTrackId: 'v1',
      toTrackId: 'v1',
      beforeAt: f(0),
      afterAt: f(180),
    },
  ],
  trimmedClips: [
    {
      clipId: 'keep-1',
      trackId: 'v1',
      beforeSourceIn: f(0),
      beforeSourceOut: f(120),
      afterSourceIn: f(0),
      afterSourceOut: f(90),
    },
  ],
  templateChanges: [
    {
      clipId: 'tpl-1',
      kind: 'added',
      templateId: 'editorial_title',
      afterProps: { text: 'Highlight Reel' },
    },
  ],
  lockConflicts: [],
  proposedDocument: {
    width: 1920,
    height: 1080,
    timebase: { rateNumerator: 30, rateDenominator: 1 },
    tracks: [],
  },
};

describe('ProposalReviewPanel', () => {
  it('renders changes, warnings, automatic repairs, and before/after preview toggle', () => {
    const onPreviewModeChange = vi.fn();
    const onApprove = vi.fn();
    const onReject = vi.fn();

    render(
      <ProposalReviewPanel
        proposal={BASE_PROPOSAL}
        comparison={BASE_COMPARISON}
        activeRevision="rev-1"
        hasUnreconciled={false}
        previewMode="before"
        onPreviewModeChange={onPreviewModeChange}
        onApprove={onApprove}
        onReject={onReject}
      />,
    );

    expect(screen.getByText('Ready to review')).toBeTruthy();
    expect(screen.getByText(/45\.00s · 8 clips/)).toBeTruthy();
    expect(screen.getByText(/30\.00s · 6 clips \(−15\.00s\)/)).toBeTruthy();
    expect(screen.getByText(/\+ seg-1 on v1/)).toBeTruthy();
    expect(screen.getByText(/− old-1 from v1/)).toBeTruthy();
    expect(screen.getByText(/Move keep-1/)).toBeTruthy();
    expect(screen.getByText(/Trim keep-1/)).toBeTruthy();
    expect(screen.getByText(/Template added: editorial_title/)).toBeTruthy();
    expect(screen.getByText(/Warning \(VERY_SHORT_CLIP\)/)).toBeTruthy();
    expect(screen.getByText(/Automatic repair: Clamped segment 1/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'After' }));
    expect(onPreviewModeChange).toHaveBeenCalledWith('after');

    fireEvent.click(screen.getByRole('button', { name: 'Approve changes' }));
    expect(onApprove).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(onReject).toHaveBeenCalledTimes(1);
  });

  it('blocks approval and after-preview on stale revisions and lock conflicts', () => {
    render(
      <ProposalReviewPanel
        proposal={BASE_PROPOSAL}
        comparison={{
          ...BASE_COMPARISON,
          stale: true,
          currentRevision: 'rev-2',
          lockConflicts: [{ clipId: 'keep-1', property: 'trim', reason: 'Clip keep-1 is locked' }],
          proposedDocument: null,
        }}
        activeRevision="rev-2"
        hasUnreconciled={false}
        previewMode="before"
        onPreviewModeChange={vi.fn()}
        onApprove={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    expect(screen.getByText('Out of date')).toBeTruthy();
    expect(screen.getByText(/Lock conflicts \(1\)/)).toBeTruthy();
    expect(screen.getByText('Clip keep-1 is locked')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'After' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByRole('button', { name: 'Approve changes' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByRole('button', { name: 'Reject' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});
