import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import {
  createRationalTime,
  filmGroups,
  groupMiddle,
  type ParsedFilmDocument,
  type ProposalComparison,
} from '@kator/core';
import {
  MockProviderAdapter,
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
} from './index.js';
import { closeTrackedProjects, trackProject } from './test-support/tracked-projects.js';

const tempDirs: string[] = [];

afterEach(() => {
  closeTrackedProjects();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createReviewServerFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-review-srv-'));
  tempDirs.push(root);
  const cacheTmp = path.join(root, 'tmp');
  fs.mkdirSync(cacheTmp, { recursive: true });
  vi.stubEnv('TMPDIR', cacheTmp);
  vi.stubEnv('TMP', cacheTmp);
  vi.stubEnv('TEMP', cacheTmp);
  const projectDir = path.join(root, 'Review.kator');
  const runtimeDir = path.join(root, 'runtime');
  const originalsDir = path.join(root, 'originals');
  fs.mkdirSync(originalsDir, { recursive: true });

  const mediaPath = path.join(originalsDir, 'clip-01.mp4');
  const buf = Buffer.from('synthetic-review-media');
  fs.writeFileSync(mediaPath, buf);

  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'proj-rev',
    name: 'Review Project',
    defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
    activeRevision: 'rev-0001',
    locks: [],
    assets: [
      {
        assetId: 'asset-01',
        aliasPath: 'assets/originals/clip-01.mp4',
        locator: mediaPath,
        sha256: sha256Hex(buf),
        duration: createRationalTime('300', 30, 1),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
    ],
  };

  const initialFilmHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head>
<body>
<section id="v1">
  <video id="clip-01" src="assets/originals/clip-01.mp4#t=0,4" at="0"></video>
</section>
</body>
</html>`;

  const pm = trackProject(
    ProjectManager.initialize({ projectDir, runtimeDir, metadata, initialFilmHtml }),
  );
  return { root, projectDir, runtimeDir, pm };
}

describe('Gate 5 PR F: proposal review endpoints & stale refusal', () => {
  it('serves revision-derived comparison and non-destructive proposed template PNG, and refuses stale approval after a human edit', async () => {
    const { root, pm, runtimeDir } = createReviewServerFixture();
    const sm = new SessionManager(pm, {
      adapters: [new MockProviderAdapter()],
    });

    const config = createDefaultServerConfig(0);
    const srv = await startLocalServer(config, {
      projectManager: pm,
      sessionManager: sm,
    });
    try {
      const baseUrl = `http://127.0.0.1:${String(srv.port)}`;
      const headers = {
        authorization: `Bearer ${config.capabilityToken}`,
        'content-type': 'application/json',
      };

      const staged = await pm.stageProposal({
        sessionId: null,
        summary: 'Trim clip-01 and add title',
        request: {
          projectId: 'proj-rev',
          baseRevision: 'rev-0001',
          requestId: 'req-rev-1',
          actor: 'agent',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('60', 30, 1),
            },
            {
              kind: 'applyTemplate',
              clipId: 'tpl-review',
              trackId: 'v1',
              at: createRationalTime('0', 30, 1),
              duration: createRationalTime('60', 30, 1),
              templateId: 'editorial_title',
              version: 1,
              props: { text: 'Review Title' },
            },
          ],
        },
      });

      const beforeHtml = pm.readState().filmHtml;

      // 1. Fetch revision-derived review comparison.
      const reviewRes = await fetch(
        `${baseUrl}/api/projects/proj-rev/proposals/${staged.proposalId}/review`,
        { headers },
      );
      expect(reviewRes.status).toBe(200);
      const reviewBody = (await reviewRes.json()) as { comparison: ProposalComparison };
      expect(reviewBody.comparison.stale).toBe(false);
      expect(reviewBody.comparison.trimmedClips).toHaveLength(1);
      expect(reviewBody.comparison.templateChanges).toHaveLength(1);
      expect(reviewBody.comparison.deltaSeconds).toBe(-2);

      // 2. Non-destructive proposed template PNG works without writing shots/tpl-review.html.
      expect(fs.existsSync(path.join(pm.projectDir, 'shots', 'tpl-review.html'))).toBe(false);
      const tplRes = await fetch(
        `${baseUrl}/api/projects/proj-rev/proposals/${staged.proposalId}/templates/tpl-review?baseRevision=rev-0001`,
        { headers },
      );
      expect(tplRes.status).toBe(200);
      expect(tplRes.headers.get('content-type')).toBe('image/png');
      expect(fs.existsSync(path.join(root, 'tmp', 'kator-derived-cache', 'proj-rev'))).toBe(true);
      expect(Number(tplRes.headers.get('x-kator-template-duration'))).toBe(2);
      expect(fs.existsSync(path.join(pm.projectDir, 'shots', 'tpl-review.html'))).toBe(false);
      expect(pm.readState().filmHtml).toBe(beforeHtml);

      // 3. Human edits the project while the proposal is under review.
      await pm.applyHumanEdit({
        projectId: 'proj-rev',
        baseRevision: 'rev-0001',
        requestId: 'human-mid-review',
        actor: 'human',
        commands: [
          {
            kind: 'move',
            clipId: 'clip-01',
            trackId: 'v1',
            at: createRationalTime('30', 30, 1),
          },
        ],
      });
      const afterHumanHtml = pm.readState().filmHtml;
      const newRev = pm.readState().metadata.activeRevision;
      expect(newRev).not.toBe('rev-0001');

      // 4. Review now reports stale, template preview refuses 409, and approve refuses without overwriting human edit.
      const staleReview = await fetch(
        `${baseUrl}/api/projects/proj-rev/proposals/${staged.proposalId}/review`,
        { headers },
      );
      expect(staleReview.status).toBe(200);
      const staleBody = (await staleReview.json()) as { comparison: ProposalComparison };
      expect(staleBody.comparison.stale).toBe(true);
      expect(staleBody.comparison.proposedDocument).toBeNull();

      const staleTpl = await fetch(
        `${baseUrl}/api/projects/proj-rev/proposals/${staged.proposalId}/templates/tpl-review?baseRevision=rev-0001`,
        { headers },
      );
      expect(staleTpl.status).toBe(409);

      const approveRes = await fetch(
        `${baseUrl}/api/projects/proj-rev/proposals/${staged.proposalId}/approve`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ baseRevision: newRev }),
        },
      );
      expect(approveRes.status).toBe(409);
      expect(pm.readState().filmHtml).toBe(afterHumanHtml);
      expect(pm.readState().metadata.activeRevision).toBe(newRev);
    } finally {
      await srv.close();
    }
  });

  it('groups titles that are already there around their middle, in review as when it is saved', async () => {
    const { pm } = createReviewServerFixture();
    const sm = new SessionManager(pm, { adapters: [new MockProviderAdapter()] });
    const config = createDefaultServerConfig(0);
    const srv = await startLocalServer(config, { projectManager: pm, sessionManager: sm });
    try {
      const label = (clipId: string, trackId: string, x: number, size: number) => ({
        kind: 'applyTemplate' as const,
        ...{ clipId, trackId, at: createRationalTime('0', 30, 1) },
        duration: createRationalTime('60', 30, 1),
        templateId: 'free_text' as const,
        version: 1 as const,
        props: { text: 'Label', size, x, y: 75, align: 'center' },
      });
      await pm.applyHumanEdit({
        projectId: 'proj-rev',
        baseRevision: 'rev-0001',
        requestId: 'titles',
        actor: 'human',
        commands: [
          { kind: 'addTrack', trackId: 't1', trackKind: 'overlay' },
          { kind: 'addTrack', trackId: 't2', trackKind: 'overlay' },
          label('left', 't1', 20, 5),
          label('right', 't2', 30, 5),
        ],
      });
      const baseRevision = pm.readState().metadata.activeRevision;
      const shrink = { mode: 'fit', zoom: 0.4, x: 0, y: 0 } as const;
      const staged = await pm.stageProposal({
        sessionId: 'sess-1',
        summary: 'Group the labels',
        request: {
          ...{ projectId: 'proj-rev', baseRevision, requestId: 'group', actor: 'agent' },
          commands: [
            { kind: 'makeGroup', groupId: 'labels', clipIds: ['left', 'right'], name: 'Labels' },
            { kind: 'setFraming', clipId: 'labels', framing: shrink },
          ],
        },
      });
      expect(staged.status).toBe('reviewable');
      expect(staged.diff.diagnostics).toMatchObject([
        { code: 'TEXT_TOO_SMALL', clipId: 'left', severity: 'warning' },
      ]);

      const middle = (doc: ParsedFilmDocument) => groupMiddle(filmGroups(doc).get('labels')!.clip);
      const res = await fetch(
        `http://127.0.0.1:${String(srv.port)}/api/projects/proj-rev/proposals/${staged.proposalId}/review`,
        { headers: { authorization: `Bearer ${config.capabilityToken}` } },
      );
      const { comparison } = (await res.json()) as { comparison: ProposalComparison };
      expect(middle(comparison.proposedDocument!).x).toBeCloseTo(0.25, 2);
      expect(middle(comparison.proposedDocument!).y).toBeGreaterThan(0.7);
      expect(comparison.settingChanges).toContainEqual({
        clipId: 'labels',
        setting: 'group',
        before: 'None',
        after: expect.stringContaining('“Labels”, 2 pieces') as string,
      });

      await pm.approveProposal(staged.proposalId, baseRevision);
      expect(middle(pm.readState().document)).toEqual(middle(comparison.proposedDocument!));
    } finally {
      await srv.close();
    }
  });

  it('returns staged media assets and signed preview grants for newly added library sounds', async () => {
    const { pm } = createReviewServerFixture();
    const sm = new SessionManager(pm, { adapters: [new MockProviderAdapter()] });
    const config = createDefaultServerConfig(0);
    const srv = await startLocalServer(config, { projectManager: pm, sessionManager: sm });
    try {
      const baseRevision = pm.readState().metadata.activeRevision;
      const staged = await pm.stageProposal({
        sessionId: 'sess-sfx',
        summary: 'Add whoosh accent',
        request: {
          projectId: 'proj-rev',
          baseRevision,
          requestId: 'req-sfx-1',
          actor: 'agent',
          commands: [
            { kind: 'addTrack', trackId: 'a1', trackKind: 'audio' },
            {
              kind: 'insertClip',
              clipId: 'sfx-clip-1',
              trackId: 'a1',
              mediaId: 'sound-whoosh',
              at: createRationalTime('0', 30, 1),
              sourceIn: createRationalTime('0', 30, 1),
              sourceOut: createRationalTime('10', 30, 1),
            },
          ],
        },
      });
      expect(staged.status).toBe('reviewable');

      const reviewRes = await fetch(
        `http://127.0.0.1:${String(srv.port)}/api/projects/proj-rev/proposals/${staged.proposalId}/review`,
        { headers: { authorization: `Bearer ${config.capabilityToken}` } },
      );
      expect(reviewRes.status).toBe(200);
      const body = (await reviewRes.json()) as {
        comparison: ProposalComparison;
        stagedAssets?: { assetId: string }[];
        stagedMediaGrants?: { assetId: string; path: string; available: boolean }[];
      };
      expect(body.stagedAssets?.length).toBe(1);
      expect(body.stagedMediaGrants?.length).toBe(1);
      const grant = body.stagedMediaGrants![0]!;
      expect(grant.available).toBe(true);
      expect(grant.path).toContain(`proposalId=${staged.proposalId}`);

      const mediaRes = await fetch(`http://127.0.0.1:${String(srv.port)}${grant.path}`);
      expect(mediaRes.status).toBe(200);
      const bytes = new Uint8Array(await mediaRes.arrayBuffer());
      expect(bytes.byteLength).toBeGreaterThan(0);

      // Without a valid grant, staged media and proxy routes are refused before proposal lookup.
      const unauthUrl = grant.path.replace(/grant=[^&]+/, 'grant=invalid');
      const refusedRes = await fetch(`http://127.0.0.1:${String(srv.port)}${unauthUrl}`);
      expect(refusedRes.status).toBe(401);
      const unauthProxyUrl = unauthUrl.replace('/media/', '/media-proxy/');
      const refusedProxyRes = await fetch(`http://127.0.0.1:${String(srv.port)}${unauthProxyUrl}`);
      expect(refusedProxyRes.status).toBe(401);
    } finally {
      await srv.close();
    }
  });

  it('supersedes a pending chat proposal across turns when refiningProposalId is authorized', async () => {
    const { pm } = createReviewServerFixture();
    const sm = new SessionManager(pm, {
      adapters: [new MockProviderAdapter()],
      autoApprovePermissions: true,
    });
    try {
      const baseRevision = pm.readState().metadata.activeRevision;
      const first = await pm.stageProposal({
        sessionId: 'sess-first',
        summary: 'First draft',
        request: {
          projectId: 'proj-rev',
          baseRevision,
          requestId: 'req-first',
          actor: 'agent',
          commands: [{ kind: 'addTrack', trackId: 't-first', trackKind: 'overlay' }],
        },
      });
      expect(first.status).toBe('reviewable');

      const secondSession = sm.startSession({
        provider: 'mock',
        model: 'mock-v1',
        prompt: 'trim the intro',
        consentGranted: true,
        refiningProposalId: first.proposalId,
      });
      await sm.waitForSessionSettled(secondSession.sessionId);

      const updatedFirst = pm.store.getProposal(first.proposalId);
      expect(updatedFirst?.status).toBe('superseded');
      const secondProposals = pm.store
        .listProposals('proj-rev')
        .filter((p) => p.sessionId === secondSession.sessionId);
      expect(secondProposals.some((p) => p.status === 'reviewable')).toBe(true);
    } finally {
      sm.diagnostics.stopIdleRetention();
      await sm.diagnostics.flush();
    }
  });
});
