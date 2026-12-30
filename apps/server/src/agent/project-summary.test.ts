import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import { createRationalTime, parseFilmComposition } from '@kator/core';
import { ProjectManager, sha256Hex } from '../index.js';
import {
  DEFAULT_MAX_LINE_BYTES,
  MAX_TOOL_CALLS_PER_TURN,
  callNativeKatorTool,
  validateProposalPayload,
  type NativeTurnState,
} from './cli-runner.js';
import { MAX_SHEET_BYTES } from './media-context.js';
import type { ProviderTurnContext } from './provider-adapter.js';
import { buildProjectSummary } from './project-summary.js';
import { findTemplateClip } from '../templates/template-clips.js';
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
  it('tells a drawn shape from a title', async () => {
    const { pm, router } = fixture();
    const props = { shape: 'rectangle', x: 50, y: 80, width: 60, height: 12, color: '101820' };
    const staged = await router.execute({
      sessionId: 'sess-1',
      toolName: 'propose_revision',
      permissionApproved: true,
      args: {
        summary: 'Add a bar',
        requestId: 'req-bar',
        commands: [
          {
            kind: 'applyTemplate',
            clipId: 'bar',
            trackId: 'v2',
            at: f(0),
            duration: f(60),
            templateId: 'shape',
            version: 1,
            props,
          },
        ],
      },
    });
    const waiting = () =>
      router.execute({
        sessionId: 'sess-1',
        toolName: 'get_project_summary',
        args: { edit: 'waiting' },
      });
    expect((await waiting()).result).toMatchObject({
      clips: expect.arrayContaining([
        expect.objectContaining({ id: 'bar', props: expect.objectContaining(props) }),
      ]),
    });
    expect((await summaryOf(router)).clips.some((c) => c.id === 'bar')).toBe(false);
    await pm.approveProposal(staged.stagedProposal!.proposalId, 'rev-0001');
    await expect(waiting()).rejects.toThrow('No edit');
    expect((await summaryOf(router)).clips).toContainEqual(
      expect.objectContaining({
        id: 'bar',
        kind: 'shape',
        templateId: 'shape',
        props: expect.objectContaining(props),
      }),
    );
  });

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

  it('lets an agent change how a clip plays and looks, and then shows it what is set', async () => {
    const { pm, router } = fixture();
    const framing = {
      mode: 'fill',
      zoom: 1,
      x: 0,
      y: 0,
      angle: 5,
      crop: { top: 0.1, right: 0, bottom: 0, left: 0 },
    };
    const look = {
      rotate: 0,
      flipX: true,
      flipY: false,
      opacity: 100,
      brightness: 0,
      contrast: 10,
      saturation: -100,
    };
    const { summary, commands } = validateProposalPayload({
      summary: 'Restyle the clip',
      commands: [
        { kind: 'setSpeed', clipId: 'clip-01', speed: 2 },
        { kind: 'setClipFades', clipId: 'clip-01', fades: { inMs: 500, outMs: 250 } },
        { kind: 'setClipLook', clipId: 'clip-01', look },
        { kind: 'setClipBlend', clipId: 'clip-01', blend: 'screen' },
        { kind: 'setFraming', clipId: 'clip-01', framing },
        { kind: 'setClipAudio', clipId: 'clip-01', volume: 150, duckOthers: 20 },
        { kind: 'setTrack', trackId: 'v2', hidden: true },
      ],
    });
    const staged = await router.execute({
      sessionId: 'sess-1',
      toolName: 'propose_revision',
      permissionApproved: true,
      args: { summary, commands, requestId: 'req-all' },
    });
    await pm.approveProposal(staged.stagedProposal!.proposalId, 'rev-0001');

    const marker = { markerId: 'm1', at: f(30), name: 'Beat' };
    await pm.applyHumanEdit({
      projectId: 'proj-summary',
      baseRevision: pm.readState().metadata.activeRevision,
      requestId: 'req-marker',
      actor: 'human',
      commands: [{ kind: 'setMarkers', markers: [marker] }],
    });

    expect(await summaryOf(router)).toMatchObject({
      tracks: [{ id: 'v1' }, { id: 'v2', hidden: true }],
      markers: [{ markerId: 'm1', name: 'Beat' }],
      clips: [
        {
          id: 'clip-01',
          startSeconds: 0,
          durationSeconds: 2,
          speed: 2,
          fades: { inMs: 500, outMs: 250 },
          look,
          blend: 'screen',
          framing,
          volume: 150,
          duckOthers: 20,
        },
      ],
    });
  });

  it('says how to make an edit with too many commands fit', () => {
    const commands = Array.from({ length: 501 }, (_, i) => ({
      kind: 'removeClip',
      clipId: `c${String(i)}`,
    }));
    expect(() => validateProposalPayload({ summary: 'Clear', commands })).toThrow(
      /up to 500 commands, and this one has 501/,
    );
  });

  it('can still stage the edit when a turn has used up its tool calls', async () => {
    const ctx = {
      provider: 'codex',
      baseRevision: 'rev-0001',
      sessionId: 'sess-1',
      callTool: async () => ({
        proposalId: 'prop-1',
        status: 'reviewable',
        diff: { diagnostics: [] },
      }),
      requestPermission: async () => true,
      recordToolAttempt: () => undefined,
    } as unknown as ProviderTurnContext;
    const state: NativeTurnState = { toolCalls: MAX_TOOL_CALLS_PER_TURN };
    const read = await callNativeKatorTool(ctx, state, 'get_project_summary', {});
    expect(read).toMatchObject({ isError: true, text: expect.stringContaining('Stage the edit') });
    const staged = await callNativeKatorTool(ctx, state, 'propose_revision', {
      summary: 'Remove it',
      commands: [{ kind: 'removeClip', clipId: 'clip-01' }],
    });
    expect(staged.isError).toBe(false);
  });

  it('takes a transition from an agent and shows it in the form it was sent', async () => {
    const { pm, router } = fixture();
    const transition = { type: 'slide', durationMs: 500, from: 'left' };
    const { summary, commands } = validateProposalPayload({
      summary: 'Slide in a second clip',
      commands: [
        {
          ...{ kind: 'insertClip', clipId: 'clip-02', mediaId: 'asset-a', trackId: 'v1' },
          ...{ at: f(120), sourceIn: f(150), sourceOut: f(270) },
        },
        { kind: 'setTransition', clipId: 'clip-02', transition },
      ],
    });
    const staged = await router.execute({
      sessionId: 'sess-1',
      toolName: 'propose_revision',
      permissionApproved: true,
      args: { summary, commands, requestId: 'req-slide' },
    });
    await pm.approveProposal(staged.stagedProposal!.proposalId, 'rev-0001');
    const { clips } = await summaryOf(router);
    expect(clips.map(({ id, transition: shown }) => [id, shown])).toEqual([
      ['clip-01', undefined],
      ['clip-02', transition],
    ]);
  });

  it('lists the pieces of a group by their times on the timeline, and says which group', async () => {
    const { pm } = fixture();
    const title = (clipId: string, trackId: string, text: string) =>
      ({
        ...{ kind: 'applyTemplate', clipId, trackId, at: f(60), duration: f(60) },
        ...{ templateId: 'free_text', version: 1, props: { text } },
      }) as const satisfies EditCommand;
    const { metadata } = pm.readState();
    await pm.applyHumanEdit({
      projectId: metadata.projectId,
      baseRevision: metadata.activeRevision,
      requestId: 'req-group',
      actor: 'human',
      commands: [
        title('w1', 'v2', 'One'),
        { kind: 'addTrack', trackId: 't2', trackKind: 'overlay' },
        title('w2', 't2', 'Two'),
        { kind: 'makeGroup', groupId: 'card', clipIds: ['w1', 'w2'], name: 'Card' },
      ],
    });
    const state = pm.readState();
    const summary = buildProjectSummary({ projectDir: pm.projectDir, ...state });
    expect(
      summary.clips
        .filter(({ id }) => id !== 'clip-01')
        .map(({ id, kind, groupId, name, startSeconds, props }) => ({
          ...{ id, kind, groupId, name, startSeconds, text: props?.text },
        })),
    ).toEqual([
      { id: 'card', kind: 'group', groupId: undefined, name: 'Card', startSeconds: 2 },
      { id: 'w1', kind: 'title', groupId: 'card', startSeconds: 2, text: 'One' },
      { id: 'w2', kind: 'title', groupId: 'card', startSeconds: 2, text: 'Two' },
    ]);
    expect(summary.tracks.filter(({ groupId }) => groupId === 'card')).toHaveLength(2);
    expect(findTemplateClip(state.document, 'w2')?.id).toBe('w2');
  });

  it('accepts an agent output line that repeats the largest contact sheet', () => {
    expect(DEFAULT_MAX_LINE_BYTES).toBeGreaterThan(2 * Math.ceil((MAX_SHEET_BYTES * 4) / 3));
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

it('adds only to a current chat proposal and preserves it on failure', async () => {
  const { router, pm } = fixture();
  const ctx = {
    sessionId: 'sess-1',
    provider: 'codex',
    baseRevision: 'rev-0001',
    requestPermission: async () => true,
    callTool: async (toolName: string, args: Record<string, unknown>) =>
      (await router.execute({ sessionId: 'sess-1', toolName, args, permissionApproved: true }))
        .result,
  };
  const state: NativeTurnState = { toolCalls: 0 };
  const stage = (width: number, mode = 'add') =>
    callNativeKatorTool(ctx, state, 'propose_revision', {
      mode,
      summary: 'Resize',
      commands: [{ kind: 'setStage', width, height: 1080 }],
    });
  expect((await stage(1280)).isError).toBe(true);
  expect(await stage(1280, 'replace')).toMatchObject({ isError: false });
  const first = state.stagedProposal!;
  state.exportRequestedForProposalId = first.proposalId;
  expect((await stage(101)).isError).toBe(true);
  expect(state.stagedProposal).toBe(first);
  expect(await stage(1920)).toMatchObject({ isError: false });
  expect(state.stagedProposal?.commands).toHaveLength(2);
  expect(state.exportRequestedForProposalId).toBeUndefined();
  expect(pm.store.getProposal(first.proposalId)?.status).toBe('superseded');
});
