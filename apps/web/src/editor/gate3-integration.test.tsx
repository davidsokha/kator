import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectMetadata, ProposalRecord } from '@kator/contracts';
import { createRationalTime, type ParsedFilmDocument } from '@kator/core';
import { App } from '../App.js';
import { canApproveProposal } from '../agent-client.js';
import { DEMO_WORKSPACE_FIXTURE, resolveDevDemoFixture } from './demo-fixture.js';
import {
  createInitialWorkspaceState,
  executeTransientUiTool,
  projectSnapshotToWorkspaceView,
  reconcileSelection,
  workspaceReducer,
} from './workspace-store.js';

function createGate3Snapshot(
  projectId: string,
  revision: string,
): {
  readonly metadata: ProjectMetadata;
  readonly document: ParsedFilmDocument;
} {
  return {
    metadata: {
      schemaVersion: 1,
      projectId,
      name: `Project ${projectId}`,
      defaultTimebase: { rateNumerator: 30000, rateDenominator: 1001 },
      activeRevision: revision,
      locks: [{ clipId: 'clip-02', property: 'trim' }],
      assets: [
        {
          assetId: 'asset-01',
          aliasPath: 'assets/originals/clip-01.mp4',
          locator: '/originals/clip-01.mp4',
          sha256: 'abc123',
          duration: createRationalTime('150', 30000, 1001),
          codec: 'h264',
          width: 1920,
          height: 1080,
          readOnly: true,
        },
        {
          assetId: 'asset-02',
          aliasPath: 'assets/originals/clip-02.mp4',
          locator: '/originals/clip-02.mp4',
          sha256: 'def456',
          duration: createRationalTime('180', 30000, 1001),
          codec: 'h264',
          width: 1920,
          height: 1080,
          readOnly: true,
        },
      ],
    },
    document: {
      width: 1920,
      height: 1080,
      timebase: { rateNumerator: 30000, rateDenominator: 1001 },
      tracks: [
        {
          id: 'v1',
          locked: false,
          attrs: {},
          clips: [
            {
              id: 'clip-01',
              tag: 'video',
              src: 'assets/originals/clip-01.mp4#t=0,3',
              sourcePath: 'assets/originals/clip-01.mp4',
              sourceIn: createRationalTime('0', 30000, 1001),
              sourceOut: createRationalTime('90', 30000, 1001),
              at: createRationalTime('0', 30000, 1001),
              disabled: false,
              attrs: { 'data-label': 'Opening Shot' },
            },
            {
              id: 'clip-02',
              tag: 'video',
              src: 'assets/originals/clip-02.mp4#t=0,4',
              sourcePath: 'assets/originals/clip-02.mp4',
              sourceIn: createRationalTime('0', 30000, 1001),
              sourceOut: createRationalTime('120', 30000, 1001),
              at: createRationalTime('90', 30000, 1001),
              disabled: false,
              attrs: {},
            },
          ],
        },
      ],
    },
  };
}

describe('Gate 3 + Track B integration', () => {
  it('derives read-only WorkspaceProjectView from canonical Gate 3 metadata and ParsedFilmDocument', () => {
    const snapshot = createGate3Snapshot('proj-alpha', 'rev-0002');
    const view = projectSnapshotToWorkspaceView(snapshot);

    expect(view.projectId).toBe('proj-alpha');
    expect(view.revision).toBe('rev-0002');
    expect(view.media).toHaveLength(2);
    expect(view.media[0]).toMatchObject({
      id: 'asset-01',
      name: 'clip-01.mp4',
      kind: 'video',
      status: 'ready',
    });
    expect(view.tracks).toHaveLength(1);
    expect(view.clips).toHaveLength(2);
    expect(view.clips[0]).toMatchObject({
      id: 'clip-01',
      label: 'Opening Shot',
      locked: false,
      missing: false,
    });
    expect(view.clips[0]?.durationTime.ticks).toBe('90');
    expect(view.clips[1]).toMatchObject({
      id: 'clip-02',
      label: 'clip-02',
      locked: true,
      missing: false,
    });
  });

  it('reconciles selections across project switching and blocks stale UI tool targeting', () => {
    const projectA = projectSnapshotToWorkspaceView(createGate3Snapshot('proj-a', 'rev-0001'));
    const projectB = projectSnapshotToWorkspaceView({
      metadata: {
        ...createGate3Snapshot('proj-b', 'rev-0005').metadata,
        assets: [],
      },
      document: {
        width: 1920,
        height: 1080,
        timebase: { rateNumerator: 30000, rateDenominator: 1001 },
        tracks: [{ id: 'v1', locked: false, attrs: {}, clips: [] }],
      },
    });

    let uiState = createInitialWorkspaceState('client-1');
    uiState = workspaceReducer(uiState, {
      type: 'select_timeline',
      id: 'clip-01',
      mode: 'replace',
      orderedIds: ['clip-01', 'clip-02'],
    });
    expect(uiState.timelineSelection).toEqual(['clip-01']);

    // Switching to project B clears disappeared selections cleanly
    const switched = reconcileSelection(uiState, projectB);
    expect(switched.timelineSelection).toEqual([]);
    expect(switched.activeSelectionContext).toBeNull();

    // Transient UI tool targeting old project A or stale revision on project B is rejected
    expect(
      executeTransientUiTool(switched, projectB, {
        tool: 'select_clip',
        targetClientId: 'client-1',
        targetProjectId: 'proj-a',
        clipId: 'clip-01',
      }),
    ).toMatchObject({ ok: false, code: 'PROJECT_MISMATCH' });

    expect(
      executeTransientUiTool(uiState, projectA, {
        tool: 'seek',
        targetClientId: 'client-1',
        targetProjectId: 'proj-a',
        expectedRevision: 'rev-0000',
        time: createRationalTime('30', 30000, 1001),
      }),
    ).toMatchObject({ ok: false, code: 'STALE_REVISION' });
  });

  it('enforces Gate 3 stale-revision and unreconciled-recovery approval gates', () => {
    const proposal: ProposalRecord = {
      proposalId: 'prop-99',
      sessionId: 'sess-1',
      projectId: 'proj-alpha',
      requestId: 'req-1',
      baseRevision: 'rev-0001',
      proposalHash: 'hash',
      status: 'reviewable',
      summary: 'Trim clip-01',
      commands: [],
      diff: {
        baseRevision: 'rev-0001',
        affectedClipIds: ['clip-01'],
        beforeDuration: createRationalTime('90', 30000, 1001),
        afterDuration: createRationalTime('60', 30000, 1001),
        deltaSeconds: -1.001,
        diagnostics: [],
      },
      createdAt: '2026-12-08T00:00:00.000Z',
      updatedAt: '2026-12-08T00:00:00.000Z',
    };

    expect(canApproveProposal(proposal, 'rev-0001', false)).toEqual({
      allowed: true,
      reason: null,
    });
    expect(canApproveProposal(proposal, 'rev-0002', false)).toMatchObject({
      allowed: false,
    });
    expect(canApproveProposal(proposal, 'rev-0001', true)).toMatchObject({
      allowed: false,
    });
  });

  it('restricts ?fixture=demo strictly to dev/test mode and renders integrated App shell', () => {
    expect(resolveDevDemoFixture('?fixture=demo', false)).toBeNull();
    expect(resolveDevDemoFixture('?fixture=other', true)).toBeNull();
    expect(resolveDevDemoFixture('?fixture=demo', true)).toBe(DEMO_WORKSPACE_FIXTURE);

    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('No project open');
    expect(html).toContain('Connect &amp; Refresh');
    expect(html).toContain('Not connected to a project.');
    expect(html).toContain('aria-label="Message the agent"');
    expect(html).toContain('Server: disconnected');
  });
});
