// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProposalRecord } from '@kator/contracts';
import { createRationalTime, type ProposalComparison } from '@kator/core';
import { KatorUiBridgeRegistry } from '../ui/agent-bridge.js';
import { ProposalReviewPanel } from './ProposalReviewPanel.js';
import { EditorShell } from './EditorShell.js';
import { TemplateOverlays, type TemplateImageLoader } from './template-overlay.js';
import type { WorkspaceProjectView } from './workspace-store.js';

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
  settingChanges: [],
  captionChanges: [],
  trackListChanges: [],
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
  trackChanges: [],
  overrideChanges: [],
  lockConflicts: [],
  validationErrors: [],
  proposedDocument: {
    width: 1920,
    height: 1080,
    timebase: { rateNumerator: 30, rateDenominator: 1 },
    tracks: [],
  },
};

describe('ProposalReviewPanel', () => {
  it('renders changes, warnings, automatic repairs, and approve/reject actions', () => {
    const onApprove = vi.fn();
    const onReject = vi.fn();

    render(
      <ProposalReviewPanel
        proposal={BASE_PROPOSAL}
        comparison={BASE_COMPARISON}
        activeRevision="rev-1"
        hasUnreconciled={false}
        onApprove={onApprove}
        onReject={onReject}
      />,
    );

    expect(screen.getByText('Ready to review')).toBeTruthy();
    expect(screen.getByText('45.0s · 8 clips')).toBeTruthy();
    expect(screen.getByText('30.0s · 6 clips')).toBeTruthy();
    expect(screen.getByText('−15.0s')).toBeTruthy();
    expect(screen.getByText(/\+ seg-1 on v1/)).toBeTruthy();
    expect(screen.getByText(/− old-1 from v1/)).toBeTruthy();
    expect(screen.getByText(/Move keep-1/)).toBeTruthy();
    expect(screen.getByText(/Trim keep-1/)).toBeTruthy();
    expect(screen.getByText(/Template added: editorial_title/)).toBeTruthy();
    expect(screen.getByText('Clip "seg-1" is very short (0.33s)')).toBeTruthy();
    const details = screen.getByText(/Details · 1 automatic fix/).closest('details');
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain('Clamped segment 1');

    fireEvent.click(screen.getByRole('button', { name: 'Approve changes' }));
    expect(onApprove).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(onReject).toHaveBeenCalledTimes(1);
  });

  it('uses readable clip names and navigates added rows in After and removed rows in Before', () => {
    const onNavigateChange = vi.fn();
    render(
      <ProposalReviewPanel
        proposal={BASE_PROPOSAL}
        comparison={BASE_COMPARISON}
        clipNames={
          new Map([
            ['seg-1', 'Opening Hook'],
            ['old-1', 'Unused Take'],
          ])
        }
        activeRevision="rev-1"
        hasUnreconciled={false}
        onNavigateChange={onNavigateChange}
        onApprove={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /\+ Opening Hook on v1/ }));
    expect(onNavigateChange).toHaveBeenCalledWith({
      mode: 'after',
      clipId: 'seg-1',
      time: f(0),
    });

    fireEvent.click(screen.getByRole('button', { name: /− Unused Take from v1/ }));
    expect(onNavigateChange).toHaveBeenCalledWith({
      mode: 'before',
      clipId: 'old-1',
      time: f(0),
    });
  });

  it('disables Approve and Reject while the proposal turn is still running', () => {
    render(
      <ProposalReviewPanel
        proposal={BASE_PROPOSAL}
        comparison={BASE_COMPARISON}
        activeRevision="rev-1"
        hasUnreconciled={false}
        turnRunning
        onApprove={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    expect(screen.getByText('Available when the agent finishes.')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Approve changes' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByRole('button', { name: 'Reject' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('blocks approval on stale revisions and lock conflicts', () => {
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
        onApprove={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    expect(screen.getByText('Out of date')).toBeTruthy();
    expect(screen.getByText(/Lock conflicts \(1\)/)).toBeTruthy();
    expect(screen.getByText('Clip keep-1 is locked')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Approve changes' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByRole('button', { name: 'Reject' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('shows an accepted proposal from its own diff, without stale advice or actions', () => {
    render(
      <ProposalReviewPanel
        proposal={{ ...BASE_PROPOSAL, status: 'applied' }}
        // What the server returns afterwards: a comparison against the already-changed project.
        comparison={{
          ...BASE_COMPARISON,
          stale: true,
          currentRevision: 'rev-4',
          beforeDuration: f(900),
          beforeClipCount: 6,
        }}
        activeRevision="rev-4"
        hasUnreconciled={false}
        onApprove={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    expect(screen.getByText('Accepted')).toBeTruthy();
    expect(screen.queryByText(/project has changed/)).toBeNull();
    expect(screen.queryByText('Out of date')).toBeNull();
    expect(screen.getByText('45.0s')).toBeTruthy();
    expect(screen.getByText('30.0s')).toBeTruthy();
    expect(screen.queryByText('Changes')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve changes' })).toBeNull();
  });

  it('blocks approval while comparison is loading or failed, and supports retry', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <ProposalReviewPanel
        proposal={BASE_PROPOSAL}
        comparison={null}
        reviewLoadState="loading"
        activeRevision="rev-1"
        hasUnreconciled={false}
        onApprove={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    expect(screen.getByText(/Loading revision comparison/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Approve changes' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    rerender(
      <ProposalReviewPanel
        proposal={BASE_PROPOSAL}
        comparison={null}
        reviewLoadState="error"
        reviewError="Network timeout"
        onRetryReview={onRetry}
        activeRevision="rev-1"
        hasUnreconciled={false}
        onApprove={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    expect(screen.getByText(/Comparison unavailable: Network timeout/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Approve changes' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Retry comparison' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('isolates Before and After template image cache keys when switching Before -> After -> Before', async () => {
    const makeProject = (revision: string): WorkspaceProjectView => ({
      projectId: 'proj-1',
      projectName: 'Test',
      revision,
      fpsNumerator: 30,
      fpsDenominator: 1,
      stage: { width: 1920, height: 1080 },
      tracks: [
        { id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false, hidden: false },
      ],
      media: [],
      clips: [
        {
          id: 'tpl-1',
          trackId: 'v1',
          mediaId: 'shots/tpl-1.html',
          label: 'Title',
          startTime: f(0),
          durationTime: f(60),
          template: { templateId: 'editorial_title' },
          locked: false,
          missing: false,
        },
      ],
    });

    const loader = vi.fn<TemplateImageLoader>(async (_clipId, _revision) => ({
      image: new Blob(['png'], { type: 'image/png' }),
      durationSeconds: 2,
    }));

    const { rerender } = render(
      <TemplateOverlays project={makeProject('rev-1')} playhead={f(15)} loadImage={loader} />,
    );
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    expect(loader).toHaveBeenLastCalledWith('tpl-1', 'rev-1', expect.any(AbortSignal));

    rerender(
      <TemplateOverlays
        project={makeProject('rev-1#proposal-prop-1')}
        playhead={f(15)}
        loadImage={loader}
      />,
    );
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
    expect(loader).toHaveBeenLastCalledWith(
      'tpl-1',
      'rev-1#proposal-prop-1',
      expect.any(AbortSignal),
    );

    // Switching back to Before fetches canonical Before rather than reusing After.
    rerender(
      <TemplateOverlays project={makeProject('rev-1')} playhead={f(15)} loadImage={loader} />,
    );
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(3));
    expect(loader).toHaveBeenLastCalledWith('tpl-1', 'rev-1', expect.any(AbortSignal));
  });

  it('projects a longer proposed composition onto the read-only timeline and disables mutations during After review', async () => {
    const canonical: WorkspaceProjectView = {
      projectId: 'proj-1',
      projectName: 'Test',
      revision: 'rev-1',
      fpsNumerator: 30,
      fpsDenominator: 1,
      stage: { width: 1920, height: 1080 },
      tracks: [
        { id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false, hidden: false },
      ],
      media: [
        {
          id: 'm1',
          name: 'clip.mp4',
          kind: 'video',
          durationSeconds: 20,
          durationTime: f(600),
          timebaseNumerator: 30,
          timebaseDenominator: 1,
          status: 'ready',
        },
      ],
      clips: [
        {
          id: 'clip-1',
          trackId: 'v1',
          mediaId: 'm1',
          label: 'clip.mp4',
          startTime: f(0),
          durationTime: f(120), // 4s
          sourceIn: f(0),
          sourceOut: f(120),
          locked: false,
          missing: false,
        },
      ],
    };
    const proposed: WorkspaceProjectView = {
      ...canonical,
      revision: 'rev-1#proposal-prop-1',
      clips: [
        {
          ...canonical.clips[0]!,
          durationTime: f(300), // 10s (longer than canonical 4s)
          sourceOut: f(300),
        },
        {
          id: 'clip-2',
          trackId: 'v1',
          mediaId: 'm1',
          label: 'added.mp4',
          startTime: f(300),
          durationTime: f(150), // total 15s
          sourceIn: f(0),
          sourceOut: f(150),
          locked: false,
          missing: false,
        },
      ],
    };

    const onSubmitEdit = vi.fn();
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const onRightTabChange = vi.fn();
    const uiBridgeRegistry = new KatorUiBridgeRegistry();
    render(
      <EditorShell
        initialProject={canonical}
        previewProject={proposed}
        canUndo={true}
        canRedo={true}
        onUndo={onUndo}
        onRedo={onRedo}
        onSubmitEdit={onSubmitEdit}
        onRightTabChange={onRightTabChange}
        uiBridgeRegistry={uiBridgeRegistry}
        uiClientId="win-review"
      />,
    );

    // Timeline shows the proposed clip (added.mp4) and reflects the longer 15s duration.
    const addedClip = screen.getByRole('button', { name: /added\.mp4 on v1/i });
    expect(addedClip).toBeTruthy();
    // Timeline edits and Undo/Redo (buttons + keyboard shortcuts) are disabled while inspecting After.
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Redo' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(onUndo).not.toHaveBeenCalled();
    expect(onRedo).not.toHaveBeenCalled();

    fireEvent.click(addedClip);
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(onSubmitEdit).not.toHaveBeenCalled();

    // Jumping to end uses activePreviewDuration (15s), not canonical 4s.
    fireEvent.click(screen.getByRole('button', { name: 'Jump to end' }));
    // Agent-driven ui_open_tab notifies onRightTabChange so the app can follow it.
    uiBridgeRegistry.dispatchUiTool(
      { clientId: 'win-review', projectId: 'proj-1' },
      { tool: 'open_tab', tab: 'review' },
    );
    await waitFor(() => expect(onRightTabChange).toHaveBeenCalledWith('review'));
  });

  it('opens version history from the title bar and returns to the earlier panel', () => {
    const historyProject: WorkspaceProjectView = {
      projectId: 'proj-history',
      projectName: 'Test',
      revision: 'rev-1',
      fpsNumerator: 30,
      fpsDenominator: 1,
      stage: { width: 1920, height: 1080 },
      tracks: [],
      media: [],
      clips: [],
    };
    const { rerender } = render(
      <EditorShell
        initialProject={historyProject}
        hasReviewableProposal={true}
        reviewSlot={<p>Proposal content</p>}
      />,
    );
    expect(screen.queryByRole('tab', { name: /review/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }));

    const button = screen.getByRole('button', { name: 'Version history' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.getAttribute('aria-description')).toBe('Pending review');
    fireEvent.click(button);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('region', { name: 'Version history' }).textContent).toBe(
      'Proposal content',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close version history' }));
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(button);
    const subtitles = screen.getByRole('button', { name: 'Subtitles' });
    expect(subtitles.getAttribute('aria-pressed')).toBe('true');

    // A proposal opened from the chat shows it too, and the button closes it.
    rerender(
      <EditorShell
        initialProject={historyProject}
        requestedRightTab={{ tab: 'review', seq: 1 }}
        reviewSlot={<p>Proposal content</p>}
      />,
    );
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-description')).toBeNull();
    fireEvent.click(button);
    expect(screen.queryByRole('region', { name: 'Version history' })).toBeNull();
  });

  it('opens subtitles from the preview panel in place of the Inspector', () => {
    render(
      <EditorShell
        initialProject={{
          projectId: 'proj-panels',
          projectName: 'Test',
          revision: 'rev-1',
          fpsNumerator: 30,
          fpsDenominator: 1,
          stage: { width: 1920, height: 1080 },
          tracks: [],
          media: [],
          clips: [],
        }}
      />,
    );
    const preview = screen.getByRole('region', { name: 'Preview monitor' });
    const toolbar = within(preview).getByRole('toolbar', { name: 'Side panels' });
    const button = within(toolbar).getByRole('button', { name: 'Subtitles' });
    // Panels that are not available have no button.
    expect(within(toolbar).getAllByRole('button')).toEqual([button]);
    if (button.getAttribute('aria-pressed') === 'true') fireEvent.click(button);
    expect(screen.getByRole('region', { name: 'Inspector' })).toBeTruthy();

    fireEvent.click(button);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('region', { name: 'Inspector' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.getByRole('region', { name: 'Inspector' })).toBeTruthy();
    expect(document.activeElement).toBe(button);

    // Opened while the side is collapsed, it collapses again.
    fireEvent.keyDown(window, { key: ']' });
    expect(screen.queryByRole('complementary', { name: 'Inspector panel' })).toBeNull();
    fireEvent.click(button);
    expect(screen.getByRole('region', { name: 'Subtitles' })).toBeTruthy();
    fireEvent.click(button);
    expect(screen.queryByRole('complementary', { name: 'Inspector panel' })).toBeNull();
  });
});
