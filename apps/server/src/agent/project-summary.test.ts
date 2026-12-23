import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime, parseFilmComposition } from '@kator/core';
import { ProjectManager, sha256Hex } from '../index.js';
import { callNativeKatorTool, type NativeTurnState } from './cli-runner.js';
import type { ProviderTurnContext } from './provider-adapter.js';
import { buildProjectSummary } from './project-summary.js';
import { ScopedProjectToolRouter } from './tool-router.js';
import { closeTrackedProjects, trackProject } from '../test-support/tracked-projects.js';

const tempDirs: string[] = [];
afterEach(() => {
  closeTrackedProjects();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-summary-'));
  tempDirs.push(root);
  const media = path.join(root, 'a.mp4');
  const bytes = Buffer.from('synthetic-media');
  fs.writeFileSync(media, bytes);
  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'proj-summary',
    name: 'Summary Test',
    defaultTimebase: TB,
    activeRevision: 'rev-0001',
    locks: [],
    assets: [
      {
        assetId: 'asset-a',
        aliasPath: 'assets/originals/a.mp4',
        locator: media,
        sha256: sha256Hex(bytes),
        duration: f(300),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
    ],
  };
  const pm = trackProject(
    ProjectManager.initialize({
      projectDir: path.join(root, 'Summary.kator'),
      runtimeDir: path.join(root, 'runtime'),
      metadata,
      initialFilmHtml: `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1"><video id="clip-01" src="assets/originals/a.mp4#t=1,5" at="0"></video></section>
<section id="v2"></section>
</body></html>`,
    }),
  );
  return { root, pm, router: new ScopedProjectToolRouter(pm) };
}

interface Summary {
  activeRevision: string;
  clips: Array<Record<string, unknown> & { id: string }>;
  nextCursor?: string;
}

async function summaryOf(router: ScopedProjectToolRouter): Promise<Summary> {
  const out = await router.execute({
    sessionId: 'sess-1',
    toolName: 'get_project_summary',
    args: {},
  });
  return out.result as Summary;
}

describe('get_project_summary', () => {
  it('gives an agent enough to shorten the intro title without being told its ID', async () => {
    const { pm, router } = fixture();
    const titled = await router.execute({
      sessionId: 'sess-1',
      toolName: 'propose_revision',
      permissionApproved: true,
      args: {
        summary: 'Add intro title',
        requestId: 'req-title',
        commands: [
          {
            kind: 'applyTemplate',
            clipId: 'intro-title',
            trackId: 'v2',
            at: f(0),
            duration: f(120),
            templateId: 'editorial_title',
            version: 1,
            props: { text: 'Live in Concert' },
          },
        ],
      },
    });
    await pm.approveProposal(titled.stagedProposal!.proposalId, 'rev-0001');

    const summary = await summaryOf(router);
    expect(summary.clips).toContainEqual(
      expect.objectContaining({
        id: 'clip-01',
        trackId: 'v1',
        kind: 'video',
        startSeconds: 0,
        durationSeconds: 4,
        assetId: 'asset-a',
        file: 'a.mp4',
      }),
    );
    const title = summary.clips.find((clip) => clip.kind === 'title');
    expect(title).toMatchObject({
      id: 'intro-title',
      trackId: 'v2',
      durationSeconds: 4,
      templateId: 'editorial_title',
      props: { text: 'Live in Concert' },
    });

    // Only values from the summary go into the edit.
    const staged = await router.execute({
      sessionId: 'sess-2',
      toolName: 'propose_revision',
      permissionApproved: true,
      args: {
        summary: 'Shorten the intro',
        requestId: 'req-shorten',
        baseRevision: summary.activeRevision,
        commands: [
          { kind: 'trim', clipId: title!.id, sourceIn: title!['sourceIn'], sourceOut: f(60) },
        ],
      },
    });
    expect(staged.stagedProposal?.status).toBe('reviewable');
  });

  it('lists a subtitle by ID and timing without sending its text', () => {
    const { pm } = fixture();
    const document = parseFilmComposition(
      `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="subs"><iframe id="cue-1" src="captions#t=0,2" at="1" data-kator-caption="words someone said"></iframe></section>
</body></html>`,
      TB,
    );
    const page = buildProjectSummary({
      projectDir: pm.projectDir,
      metadata: pm.readState().metadata,
      document,
    });
    expect(page.clips).toEqual([
      expect.objectContaining({
        id: 'cue-1',
        kind: 'subtitle',
        startSeconds: 1,
        durationSeconds: 2,
      }),
    ]);
    expect(JSON.stringify(page)).not.toContain('words someone said');
  });

  it('does not expose where the original media lives on disk', async () => {
    const { root, router } = fixture();
    expect(JSON.stringify(await summaryOf(router))).not.toContain(root);
  });

  it('pages a long timeline, in order, with every clip exactly once', async () => {
    const { pm } = fixture();
    const count = 400;
    const clips = Array.from(
      { length: count },
      (_, i) =>
        `<video id="clip-${String(i).padStart(3, '0')}" src="assets/originals/a.mp4#t=0,1" at="${String(i)}"></video>`,
    ).join('\n');
    const document = parseFilmComposition(
      `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body><section id="v1">${clips}</section></body></html>`,
      TB,
    );
    const { metadata } = pm.readState();

    const ids: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = buildProjectSummary({ projectDir: pm.projectDir, metadata, document, cursor });
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(32 * 1024);
      ids.push(...page.clips.map((clip) => clip.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== undefined && pages < count);

    expect(pages).toBeGreaterThan(1);
    expect(ids).toEqual(document.tracks[0]!.clips.map((clip) => clip.id));
    expect(() =>
      buildProjectSummary({ projectDir: pm.projectDir, metadata, document, cursor: 'nope' }),
    ).toThrow(/nextCursor/);
  });

  it('passes the cursor through the native tool call', async () => {
    const callTool = async (name: string, args: Readonly<Record<string, unknown>>) => ({
      name,
      args,
    });
    const ctx = { callTool, recordToolAttempt: () => undefined } as unknown as ProviderTurnContext;
    const state: NativeTurnState = { toolCalls: 0 };
    const outcome = await callNativeKatorTool(ctx, state, 'get_project_summary', { cursor: '42' });
    expect(JSON.parse(outcome.text)).toEqual({
      name: 'get_project_summary',
      args: { cursor: '42' },
    });
  });
});
