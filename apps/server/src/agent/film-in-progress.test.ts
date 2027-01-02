import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { MadeClip } from '../clips/generated-clips.js';
import type { ProjectManager } from '../project/project-manager.js';
import { ProjectLibrary } from '../project-library.js';
import { ServerOperationError } from '../project/project-manager.js';
import { FilmInProgress } from './film-in-progress.js';
import type { ProviderTurnContext } from './provider-adapter.js';
import { SessionManager } from './session-manager.js';

const MIN = 60_000;
const timebase = { rateNumerator: 30, rateDenominator: 1 };
const clip = (name: string, ticks: number, extra: Partial<MadeClip> = {}): MadeClip => ({
  ...{ mediaId: `made-${name}`, name, seconds: ticks / 30, sourceOutTicks: String(ticks) },
  ...{ width: 1080, height: 1920, ...extra },
});
const placed = (commands: readonly Record<string, unknown>[]) =>
  commands
    .filter(({ kind }) => kind === 'insertClip')
    .map(({ mediaId, trackId, at }) => [mediaId, trackId, (at as { ticks: string }).ticks]);

describe('a film in progress', () => {
  it('tells the agent of the time only when it must act on it', () => {
    let now = 0;
    const film = new FilmInProgress(30 * MIN, () => now);
    // The storyboard, then a shot that is looked at three times.
    expect([1, 2, 3].map(() => film.hint('preview'))).toEqual([null, null, null]);
    expect(film.hint('preview')).toMatch(/^3 previews since/);
    expect(film.hint('order')).toBeNull();
    expect(film.hint('preview')).toBeNull();
    now = 16 * MIN;
    expect(film.hint('preview')).toMatch(/About 14 min left.*without more previews/);
    now = 22 * MIN;
    expect(film.hint('collect')).toMatch(/About 8 min left.*propose_revision now/);
    film.staged = true;
    expect(film.hint('collect')).toMatch(/Finish the edit/);
  });

  it('lays finished shots in the order they were begun, with the narration over them', () => {
    const film = new FilmInProgress(30 * MIN);
    for (const name of ['one', 'two', 'three', 'never']) film.begun(name);
    film.ready(clip('two', 60));
    film.ready(clip('one', 90, { subjectMediaId: 'made-one-s' }));
    film.ready(clip('three', 30));
    // Only its background was made again.
    film.ready(clip('one', 90, { mediaId: 'made-one-b' }));
    film.spoken({ status: 'running', jobId: 'x' });
    film.spoken({
      lines: [
        { mediaId: 'generated-a', sourceOutTicks: '60' },
        { problem: 'not spoken' },
        { mediaId: 'generated-b', sourceOutTicks: '60' },
      ],
    });
    film.spoken({ lines: [{ mediaId: 'generated-retake', sourceOutTicks: '50' }] });
    const rescue = film.rescue(timebase, ['v1', 't1'])!;
    expect(rescue.shots).toBe(3);
    expect(placed(rescue.commands)).toEqual([
      ['made-one-b', 'v1', '0'],
      ['made-one-s', 'v2', '0'],
      ['made-two', 'v1', '90'],
      ['made-three', 'v1', '150'],
      ['generated-a', 'a1', '20'],
      ['generated-b', 'a1', '100'],
    ]);
  });

  it('keeps no line without a picture, and nothing without a shot', () => {
    const film = new FilmInProgress(30 * MIN);
    film.begun('one');
    film.spoken({
      lines: [1, 2].map((n) => ({ mediaId: `g-${String(n)}`, sourceOutTicks: '50' })),
    });
    expect(film.rescue(timebase, [])).toBeNull();
    film.ready(clip('one', 60));
    expect(placed(film.rescue(timebase, [])!.commands)).toEqual([
      ['made-one', 'v1', '0'],
      ['g-1', 'a1', '0'],
    ]);
  });
});

describe('a turn that fails while it makes a film', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const clean of cleanups.splice(0).reverse()) clean();
  });

  async function turn(
    work: (ctx: ProviderTurnContext, manager: ProjectManager) => Promise<void>,
    stop = false,
  ) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-film-'));
    const library = new ProjectLibrary({
      ...{ stateDir: path.join(root, 'state'), projectsDir: path.join(root, 'projects') },
      roots: [root],
    });
    const { manager } = library.create({ name: 'Film', width: 320, height: 180 });
    const made = path.join(manager.madeMediaDir, 'generated-clips');
    fs.mkdirSync(made, { recursive: true });
    const draw = (colour: string) => {
      const file = path.join(root, 'clip.mp4');
      execFileSync('ffmpeg', [
        ...['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${colour}:s=320x180:r=30:d=1`],
        ...['-pix_fmt', 'yuv420p', file],
      ]);
      const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      fs.renameSync(file, path.join(made, `${hash}.mp4`));
      fs.writeFileSync(path.join(made, `${hash}.txt`), colour);
      return `made-${hash}`;
    };
    const ticks = { ticks: '30', seconds: 1 };
    const clips = {
      // Ready while nobody waits for it, as when the agent goes on with the next shot.
      make: (input: {
        request: { name: string };
        observer?: {
          onProgress: (name: string, done: number | null) => void;
          onReady: (made: MadeClip) => void;
        };
      }) => {
        const { name } = input.request;
        input.observer?.onProgress(name, 0);
        input.observer?.onReady(clip(name, Number(ticks.ticks), { mediaId: draw(name) }));
        return Promise.resolve({ status: 'running', jobId: name, percent: 0, note: '' });
      },
    };
    const sessions = new SessionManager(manager, {
      adapters: [
        {
          kind: 'claude',
          runTurn: async (ctx) => {
            await work(ctx, manager);
            if (stop) sessions.cancelSession(ctx.sessionId);
            throw new ServerOperationError('PROVIDER_UNAVAILABLE', 'It timed out.', 504);
          },
        },
      ],
      policy: { allowLiveExecution: true },
      autoApprovePermissions: true,
      mediaTools: { generatedClips: clips } as never,
    });
    cleanups.push(
      () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
      () => manager.close(),
      () => sessions.close(),
    );
    const { sessionId } = sessions.startSession({
      ...{ provider: 'claude', model: 'm', prompt: 'a film', consentGranted: true },
    });
    await expect
      .poll(() => sessions.getSessionSnapshot(sessionId).session.status, { timeout: 15_000 })
      .not.toBe('running');
    return { manager, ...sessions.getSessionSnapshot(sessionId) };
  }
  const shot = async (ctx: ProviderTurnContext, name: string) => {
    await ctx.requestPermission('make_clip', 'x', 'propose');
    return ctx.callTool('make_clip', { html: '<p>x', name, seconds: 1 });
  };

  it('leaves the finished shots in an edit for the user to accept', async () => {
    const { manager, session, proposals } = await turn(async (ctx) => {
      await shot(ctx, 'red');
      await shot(ctx, 'blue');
    });
    expect(session).toMatchObject({ status: 'failed' });
    expect(session.errorMessage).toMatch(/^It timed out\. Kator put the 2 shots that were ready/);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ status: 'reviewable' });
    // Nothing changes until the user accepts it.
    const { metadata } = manager.readState();
    await manager.approveProposal(proposals[0]!.proposalId, metadata.activeRevision);
    const video = manager.readState().document.tracks.flatMap((track) => track.clips);
    expect(video.map(({ at }) => at.ticks)).toEqual(['0', '30']);
  }, 30_000);

  it('adds nothing when no shot is ready, or the user stopped the turn', async () => {
    const empty = await turn(() => Promise.resolve());
    expect(empty.session.errorMessage).toBe('It timed out.');
    expect(empty.proposals).toEqual([]);
    const stopped = await turn(async (ctx) => {
      await shot(ctx, 'red');
    }, true);
    expect(stopped.session.status).toBe('cancelled');
    expect(stopped.proposals).toEqual([]);
  }, 30_000);
});
