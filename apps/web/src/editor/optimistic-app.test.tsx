// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EditRequest, ProjectMetadata, ProposalRecord, ProviderKind } from '@kator/contracts';
import {
  DEFAULT_CAPTION_STYLE,
  createRationalTime,
  parseFilmComposition,
  serializeFilmComposition,
  validateAndCompileEditBatch,
} from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshotResponse, SessionSnapshotResponse } from '../agent-client.js';
import { App } from '../App.js';
import { StrictMode } from 'react';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const FILM = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-01" src="assets/originals/a.mp4#t=0,2" at="0"></video>
<video id="clip-02" src="assets/originals/a.mp4#t=4,6" at="4"></video>
</section>
</body></html>`;

function metadata(revision: string): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-1',
    name: 'Optimistic',
    defaultTimebase: TB,
    activeRevision: revision,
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
    ],
  };
}

/**
 * A fake local server that compiles edits with the real `@kator/core`, holds each /commands
 * response until the test releases it, and can refuse the next edit.
 */
class FakeServer {
  html = serializeFilmComposition(parseFilmComposition(FILM, TB));
  revision = 1;
  refuseNext: string | null = null;
  refuseNextCode = 'LOCKED_PROPERTY';
  /** Optional raw reply for the next /commands request (e.g. accepted without document). */
  rawNextCommandReply: { status: number; body: unknown } | null = null;
  /** Optional translation response returned by POST /captions/translate. */
  translationReply: {
    targetLanguage: 'km' | 'en';
    provider: string;
    model: string;
    cues: { id: string; text: string }[];
  } | null = null;
  availableProviders: ProviderKind[] = [];
  providerCatalog: ProjectSnapshotResponse['providerCatalog'] = [];
  readonly received: EditRequest[] = [];
  readonly prompts: string[] = [];
  /** Bodies of new and resumed sessions. When `answersAgent`, each settles at once. */
  readonly turns: (Record<string, unknown> & { readonly resumed: boolean })[] = [];
  answersAgent = false;
  /** Keeps turns running until `endTurn`. */
  holdsTurns = false;
  sceneStillReads = 0;
  failSceneStillOnce = false;
  failRenderedGrantOnce = false;
  snapshotDelayMs = 0;
  pendingSnapshots = 0;
  maxPendingSnapshots = 0;
  sceneDraftId: string | null = null;
  /** Status checks to refuse before answering again. */
  failingChecks = 0;
  /** Edits of outside agents, and the notices the open window has not collected yet. */
  readonly proposals: ProposalRecord[] = [];
  readonly notices: string[] = [];
  readonly answered: string[] = [];
  private session: SessionSnapshotResponse | null = null;
  readonly restores: { target: string; expectedRevision: string }[] = [];
  private readonly checkpoints = new Map([[this.rev, this.html]]);
  /** Answers a held request; the promise settles once the app has read the reply. */
  private readonly held: Array<() => Promise<void>> = [];

  get rev() {
    return `rev-${String(this.revision).padStart(4, '0')}`;
  }

  snapshot() {
    return {
      metadata: metadata(this.rev),
      document: parseFilmComposition(this.html, TB),
      checkpoints: [],
      proposals: [...this.proposals],
      sessions: [],
      availableProviders: this.availableProviders,
      ...(this.providerCatalog ? { providerCatalog: this.providerCatalog } : {}),
      unreconciledJournals: [],
    };
  }

  /**
   * Lets the oldest held /commands response through. Waits for the request to arrive and for the
   * app to read the reply: neither is guaranteed to take one tick on a loaded machine.
   */
  async release() {
    await waitFor(() => expect(this.held.length).toBeGreaterThan(0));
    const answer = this.held.shift()!;
    await act(async () => {
      await answer();
      await new Promise((r) => setTimeout(r, 0));
    });
  }

  /** Whether review says which clip an outside agent's edit removes. */
  reviewShowsEdit = true;

  /** An outside agent stages an edit that removes clip-02. */
  stage(proposalId: string, severity?: 'info' | 'warning') {
    this.proposals.push({
      proposalId,
      projectId: 'proj-1',
      sessionId: null,
      agentName: 'Outside Agent',
      baseRevision: this.rev,
      proposalHash: `hash-${proposalId}`,
      status: 'reviewable',
      summary: 'Remove a clip',
      commands: [],
      diff: {
        beforeDuration: f(180),
        afterDuration: f(60),
        deltaSeconds: -4,
        diagnostics: severity ? [{ severity, code: 'TEST', message: 'Look' }] : [],
      },
    } as unknown as ProposalRecord);
    this.notices.push(proposalId);
  }

  /** Kator's own agent stages the same edit and ends its turn. */
  finishWithEdit(proposalId: string, severity?: 'info' | 'warning') {
    this.stage(proposalId, severity);
    this.notices.length = 0;
    const last = this.proposals.length - 1;
    const { agentName: _outside, ...edit } = this.proposals[last]!;
    this.proposals[last] = {
      ...edit,
      sessionId: this.session!.session.sessionId,
      diff: { ...edit.diff, affectedClipIds: ['clip-02'] },
    };
    this.endTurn('completed', proposalId);
  }

  /** The agent asks to export and waits for the answer; allowed, the window gets the request. */
  askToExport() {
    const { session, events } = this.session!;
    const seq = session.lastSeq + 1;
    this.session = {
      ...this.session!,
      session: { ...session, status: 'awaiting_permission', lastSeq: seq },
      events: [
        ...events,
        {
          seq,
          sessionId: session.sessionId,
          type: 'permission.requested',
          payload: { permissionId: 'perm-1', toolName: 'export_sequence', scope: 'propose' },
          timestamp: session.updatedAt,
        },
      ],
    };
  }

  readonly exports: Record<string, unknown>[] = [];
  readonly exportAnswers: unknown[] = [];
  exportDone = false;
  exportAsked = false;
  exportSource: 'chat' | 'outside' = 'chat';
  /** The turn that ends next also asked to export its edit. */
  exportsAfterEdit = false;
  refuseApproval = false;
  /** Projects made from Home, and the media sent to them. */
  startsHome = false;
  readonly created: unknown[] = [];
  readonly imported: unknown[] = [];
  unreadable: string[] = [];

  /** Holds the review of an edit back until it resolves. */
  reviewGate: Promise<void> = Promise.resolve();

  private answerProposal(proposalId: string, approve: boolean): unknown {
    const index = this.proposals.findIndex((p) => p.proposalId === proposalId);
    const proposal = this.proposals[index]!;
    if (!approve) {
      return {
        proposal,
        comparison: {
          proposalId,
          currentRevision: this.rev,
          baseRevision: proposal.baseRevision,
          stale: proposal.baseRevision !== this.rev,
          lockConflicts: [],
          validationErrors: [],
          addedClips: [],
          removedClips: this.reviewShowsEdit
            ? [
                {
                  clipId: 'clip-02',
                  trackId: 'v1',
                  tag: 'video',
                  sourcePath: 'assets/originals/b.mp4',
                  at: f(60),
                  duration: f(120),
                },
              ]
            : [],
          movedClips: [],
          trimmedClips: [],
          templateChanges: [],
          trackChanges: [],
          overrideChanges: [],
          settingChanges: [],
          captionChanges: [],
          trackListChanges: [],
          stageChange: null,
          ...(proposalId === this.sceneDraftId
            ? {
                beforeDuration: f(0),
                afterDuration: f(180),
                proposedDocument: parseFilmComposition(FILM, TB),
                removedClips: [],
                addedClips: [
                  {
                    clipId: 'clip-01',
                    trackId: 'v1',
                    tag: 'video',
                    sourcePath: 'assets/originals/a.mp4',
                    at: f(0),
                    duration: f(60),
                  },
                ],
              }
            : {}),
        },
      };
    }
    this.proposals[index] = { ...proposal, status: 'applied' };
    this.html = this.html.replace(/<video id="clip-02"[^>]*><\/video>/, '');
    this.revision += 1;
    this.checkpoints.set(this.rev, this.html);
    return this.snapshot();
  }

  get pending() {
    return this.held.length;
  }

  private runTurn(raw: unknown, resumed: SessionSnapshotResponse | null) {
    const body = JSON.parse(String(raw)) as Record<string, unknown> & {
      handoff?: { messages: unknown[]; omitted: number };
    };
    this.turns.push({ ...body, resumed: resumed !== null });
    const n = this.turns.length;
    const sessionId = resumed?.session.sessionId ?? `sess-${String(n)}`;
    const timestamp = '2026-12-25T10:00:00Z';
    const seq = resumed?.session.lastSeq ?? 0;
    const event = (offset: number, type: string, payload: object) => ({
      eventId: `e-${String(n)}-${String(offset)}`,
      sessionId,
      seq: seq + offset,
      type,
      payload,
      timestamp,
    });
    this.session = {
      session: {
        ...resumed?.session,
        ...(resumed ? {} : { provider: body['provider'], model: body['model'] }),
        sessionId,
        projectId: 'proj-1',
        status: this.holdsTurns ? 'running' : 'completed',
        lastSeq: seq + (this.holdsTurns ? 1 : 2),
        usage: { available: false },
        updatedAt: timestamp,
      },
      events: [
        ...(resumed?.events ?? []),
        event(1, resumed ? 'session.resumed' : 'session.started', {
          ...(body.handoff
            ? {
                handoff: {
                  included: body.handoff.messages.length,
                  omitted: body.handoff.omitted,
                },
              }
            : {}),
        }),
        ...(this.holdsTurns
          ? []
          : [event(2, 'session.completed', { message: `Reply ${String(n)}` })]),
      ],
      pendingPermissions: [],
      continuity: { canResumeProvider: true },
    } as unknown as SessionSnapshotResponse;
    return this.session;
  }

  showSceneStill() {
    this.session = {
      ...this.session!,
      sceneStillReady: true,
      sceneProgress: { name: 'Outro', fraction: 0.36 },
    };
  }

  finishScene(name: string, seconds: number) {
    this.session = {
      ...this.session!,
      renderedClips: [
        ...(this.session?.renderedClips ?? []),
        { mediaId: `made-${name}`, name, seconds },
      ],
    };
  }

  stageSceneDraft() {
    const proposalId = 'first-draft';
    this.stage(proposalId);
    this.notices.length = 0;
    this.sceneDraftId = proposalId;
    this.session = {
      ...this.session!,
      proposals: this.proposals.map((proposal) => ({
        ...proposal,
        sessionId: this.session!.session.sessionId,
      })),
    };
  }

  /** Ends the running turn the way a real one would. */
  endTurn(status: 'completed' | 'failed' | 'cancelled', proposalId?: string) {
    const { session, events } = this.session!;
    const seq = session.lastSeq + (proposalId ? 2 : 1);
    this.session = {
      ...this.session!,
      proposals: this.proposals.filter((p) => p.proposalId === proposalId),
      session: {
        ...session,
        status,
        lastSeq: seq,
        ...(status === 'failed' ? { errorMessage: 'The sign-in expired' } : {}),
      },
      events: [
        ...events,
        ...(proposalId
          ? [
              {
                seq: seq - 1,
                sessionId: session.sessionId,
                type: 'proposal.staged' as const,
                payload: { proposalId },
                timestamp: session.updatedAt,
              },
            ]
          : []),
        {
          seq,
          sessionId: session.sessionId,
          type: `session.${status}`,
          payload:
            status === 'completed'
              ? {
                  message: `Reply ${String(this.turns.length)}`,
                  proposalId: proposalId ?? null,
                  exportRequestedForProposalId: this.exportsAfterEdit ? (proposalId ?? null) : null,
                }
              : {},
          timestamp: session.updatedAt,
        },
      ],
    };
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    if (url.endsWith('/__kator-dev-server/connection.json')) {
      return json({
        serverUrl: 'http://127.0.0.1:4173',
        projectId: this.startsHome ? null : 'proj-1',
        token: 't',
      });
    }
    if (url.endsWith('/api/library')) {
      return json({
        projectId: null,
        projectPath: null,
        projectsDir: '/p',
        projects: [],
        availableProviders: this.availableProviders,
        providerCatalog: this.providerCatalog,
      });
    }
    if (url.endsWith('/api/library/create')) {
      this.created.push(JSON.parse(String(init?.body)));
      return json({ projectId: 'proj-1' });
    }
    if (url.endsWith('/api/projects/proj-1/media')) {
      this.imported.push((JSON.parse(String(init?.body)) as { paths: unknown }).paths);
      this.revision += 1;
      return json({
        result: { metadata: metadata(this.rev), document: parseFilmComposition(this.html, TB) },
        importedIds: ['asset-a'],
        existingIds: [],
        relinkedIds: [],
        unreadable: this.unreadable,
        refusedLogos: [],
        logosWithText: [],
      });
    }
    if (url.endsWith('/media-grants')) return json({ grants: [] });
    if (/\/ui-clients$/.test(url)) return json({});
    const poll = /\/ui-clients\/([^/]+)\/commands$/.exec(url);
    if (/\/permissions\/perm-1/.test(url)) {
      const { session } = this.session!;
      this.session = { ...this.session!, session: { ...session, status: 'running' } };
      this.exportAsked = true;
      return json({});
    }
    if (url.endsWith('/commands/uic-export/result')) {
      this.exportAnswers.push((JSON.parse(String(init?.body)) as { result: unknown }).result);
      return json({});
    }
    if (/\/export(\/exp-1)?$/.test(url)) {
      if (init?.method === 'POST') {
        this.exports.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      return json({
        ...{ jobId: 'exp-1', projectId: 'proj-1', revision: this.rev, startedAt: '' },
        ...(this.exportDone
          ? { status: 'completed', progress: 1, outputPath: '/videos/Film.mp4' }
          : { status: 'running', progress: 0.4 }),
      });
    }
    if (poll) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (this.exportAsked) {
        this.exportAsked = false;
        return json({
          commands: [
            {
              commandId: 'uic-export',
              clientId: poll[1],
              projectId: 'proj-1',
              command: { tool: 'start_export', source: this.exportSource },
              expiresAt: new Date(Date.now() + 5_000).toISOString(),
            },
          ],
        });
      }
      return json({
        commands: this.notices.splice(0).map((proposalId) => ({
          commandId: `uic-${proposalId}`,
          clientId: poll[1],
          projectId: 'proj-1',
          command: { tool: 'proposal_staged', proposalId },
          expiresAt: new Date(Date.now() + 5_000).toISOString(),
        })),
      });
    }
    const answer = /\/commands\/uic-([^/]+)\/result$/.exec(url);
    if (answer?.[1]) {
      this.answered.push(answer[1]);
      return json({});
    }
    const decision = /\/proposals\/([^/]+)\/(review|approve)$/.exec(url);
    if (decision?.[2] === 'review') await this.reviewGate;
    if (decision?.[2] === 'approve' && this.refuseApproval) {
      return json({ error: 'STALE_REVISION', message: 'Changed' }, 409);
    }
    if (/\/proposals\/[^/]+\/reject$/.test(url)) return json({});
    if (decision?.[1]) return json(this.answerProposal(decision[1], decision[2] === 'approve'));
    if (/\/api\/projects\/[^/]+\/sessions$/.test(url) && init?.method === 'POST') {
      this.prompts.push((JSON.parse(String(init.body)) as { prompt: string }).prompt);
      if (this.answersAgent) return json(this.runTurn(init.body, null).session);
      return json({ error: 'TEST', message: 'captured' }, 500);
    }
    if (/\/sessions\/[^/]+\/resume$/.test(url)) {
      return json(this.runTurn(init?.body, this.session).session);
    }
    if (/\/sessions\/[^/]+\/cancel$/.test(url)) {
      this.endTurn('cancelled');
      return json({ session: this.session?.session });
    }
    if (/\/sessions\/[^/?]+\/rendered-clips\/[^/?]+\/grant\?clientId=/.test(url)) {
      if (this.failRenderedGrantOnce) {
        this.failRenderedGrantOnce = false;
        return json({ error: 'TEST', message: 'Grant temporarily unavailable' }, 503);
      }
      return json({ path: '/signed-rendered-preview.mp4' });
    }
    if (/\/sessions\/[^/?]+\/scene-still\?clientId=/.test(url)) {
      this.sceneStillReads += 1;
      if (this.failSceneStillOnce) {
        this.failSceneStillOnce = false;
        return json({ error: 'TEST', message: 'Still temporarily unavailable' }, 503);
      }
      return json({
        name: 'Opening scene',
        pngBase64:
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      });
    }
    if (/\/sessions\/[^/?]+\?sinceSeq=/.test(url)) {
      if (this.session?.session.status === 'running' && this.failingChecks > 0) {
        this.failingChecks -= 1;
        return json({ error: 'TEST', message: 'Connection lost' }, 500);
      }
      const detail = this.session;
      if (this.snapshotDelayMs > 0) {
        this.pendingSnapshots += 1;
        this.maxPendingSnapshots = Math.max(this.maxPendingSnapshots, this.pendingSnapshots);
        await new Promise((resolve) => setTimeout(resolve, this.snapshotDelayMs));
        this.pendingSnapshots -= 1;
      }
      if (detail && !url.includes('clientId=')) {
        const { sceneProgress, sceneStillReady, renderedClips, ...unbound } = detail;
        return json(unbound);
      }
      return json(detail);
    }
    if (url.endsWith('/api/projects/proj-1') && (init?.method ?? 'GET') === 'GET') {
      return json(this.snapshot());
    }
    const restore = /\/checkpoints\/([^/]+)\/restore$/.exec(url);
    if (restore?.[1]) {
      const target = restore[1];
      const { expectedRevision } = JSON.parse(String(init?.body)) as { expectedRevision: string };
      this.restores.push({ target, expectedRevision });
      if (expectedRevision !== this.rev)
        return json({ error: 'STALE_REVISION', message: 'Changed' }, 409);
      const checkpoint = this.checkpoints.get(target);
      if (!checkpoint) return json({ error: 'MISSING_ASSET', message: 'Missing checkpoint' }, 404);
      this.html = checkpoint;
      this.revision += 1;
      this.checkpoints.set(this.rev, this.html);
      return json(this.snapshot());
    }
    if (url.endsWith('/captions/translate') && init?.method === 'POST') {
      return json(
        this.translationReply ?? {
          targetLanguage: 'km',
          provider: 'codex',
          model: 'gpt-test',
          cues: [],
        },
      );
    }
    if (url.endsWith('/commands')) {
      const request = JSON.parse(String(init?.body)) as EditRequest;
      this.received.push(request);
      let markRead!: () => void;
      const read = new Promise<void>((resolve) => (markRead = resolve));
      await new Promise<void>((resolve) =>
        this.held.push(() => {
          resolve();
          return read;
        }),
      );
      const reply = (body: unknown, status = 200) => {
        const response = json(body, status);
        const parse = response.json.bind(response);
        response.json = () => parse().finally(markRead);
        return response;
      };
      if (this.rawNextCommandReply) {
        const { body, status } = this.rawNextCommandReply;
        this.rawNextCommandReply = null;
        return reply(body, status);
      }
      if (this.refuseNext) {
        const message = this.refuseNext;
        const error = this.refuseNextCode;
        this.refuseNextCode = 'LOCKED_PROPERTY';
        this.refuseNext = null;
        return reply({ error, message }, 409);
      }
      try {
        const compiled = validateAndCompileEditBatch({
          html: this.html,
          metadata: metadata(this.rev),
          currentRevision: this.rev,
          request,
        });
        this.html = compiled.nextHtml;
        this.revision += 1;
        this.checkpoints.set(this.rev, this.html);
        return reply({
          revisionId: this.rev,
          metadata: metadata(this.rev),
          document: parseFilmComposition(this.html, TB),
          filmHtml: this.html,
          deduplicated: false,
        });
      } catch (err) {
        const e = err as { code?: string; message: string };
        return reply({ error: e.code ?? 'RPC_ERROR', message: e.message }, 409);
      }
    }
    return new Response('{}', { status: 404 });
  };
}

let server: FakeServer;

beforeEach(() => {
  server = new FakeServer();
  vi.stubGlobal('fetch', server.fetch);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function useFakeAppTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
}

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

// Clips are labelled with their media name, so find them by ID.
const clip = (id: string) => document.querySelector<HTMLElement>(`[data-clip-id="${id}"]`);
const leftOf = (id: string) => clip(id)?.style.left;

async function openProjectAndSelect(id: string) {
  render(<App />);
  await waitFor(() => expect(clip(id)).not.toBeNull());
  fireEvent.click(clip(id)!);
}

function press(key: string, init: KeyboardEventInit = {}) {
  fireEvent.keyDown(window, { key, ...init });
}

describe('edits show before the server answers', () => {
  it('shows a nudge at once, queues the next one on the confirmed revision, and keeps both', async () => {
    await openProjectAndSelect('clip-01');
    const start = leftOf('clip-01');

    press('.');
    const afterOne = leftOf('clip-01');
    expect(afterOne).not.toBe(start);
    await waitFor(() => expect(server.pending).toBe(1));

    press('.');
    const afterTwo = leftOf('clip-01');
    expect(afterTwo).not.toBe(afterOne);
    // The second edit waits for the first, so it can be sent against the revision it produces.
    expect(server.pending).toBe(1);

    await server.release();
    await waitFor(() => expect(server.pending).toBe(1));
    expect(server.received.map((r) => r.baseRevision)).toEqual(['rev-0001', 'rev-0002']);
    expect(leftOf('clip-01')).toBe(afterTwo);

    await server.release();
    await waitFor(() => expect(server.revision).toBe(3));
    expect(leftOf('clip-01')).toBe(afterTwo);
  });

  it('puts the server state back and drops later edits when the server refuses one', async () => {
    await openProjectAndSelect('clip-01');
    const start = leftOf('clip-01');

    server.refuseNext = 'Property "move" on clip "clip-01" is manually locked';
    press('.');
    press('.');
    expect(leftOf('clip-01')).not.toBe(start);

    await server.release();
    await waitFor(() => expect(leftOf('clip-01')).toBe(start));
    expect(document.querySelector('.kator-timeline-notice')?.textContent).toContain(
      'a lock protects it',
    );
    // The second nudge was dropped, never sent.
    expect(server.received).toHaveLength(1);
    expect(server.revision).toBe(1);
  });

  it('undoes at once by clip, through the same queue', async () => {
    await openProjectAndSelect('clip-01');
    const start = leftOf('clip-01');

    press('.');
    await server.release();
    await waitFor(() => expect(server.revision).toBe(2));

    press('z', { ctrlKey: true });
    expect(leftOf('clip-01')).toBe(start);
    await server.release();
    await waitFor(() => expect(server.revision).toBe(3));
    expect(server.received[1]?.commands).toEqual([
      { kind: 'move', clipId: 'clip-01', trackId: 'v1', at: f(0) },
    ]);
    expect(leftOf('clip-01')).toBe(start);
  });
});

describe('TemplateComposer acknowledgement through real App edit queue', () => {
  async function openTitlePopover() {
    Element.prototype.getAnimations ??= () => [];
    render(<App />);
    const trigger = await screen.findByRole('button', { name: 'Add title' });
    fireEvent.click(trigger);
    await screen.findByRole('button', { name: 'Insert at playhead' });
  }

  it('keeps single title form open with text on 409, deduplicates pending submit, disables inputs while keeping Cancel usable, and closes on retry commit', async () => {
    await openTitlePopover();
    const textInput = screen.getByLabelText('Title or subtitle text') as HTMLInputElement;
    fireEvent.input(textInput, { target: { value: 'Episode One' } });
    const submitBtn = screen.getByRole('button', {
      name: 'Insert at playhead',
    }) as HTMLButtonElement;
    const cancelBtn = screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement;

    server.refuseNextCode = 'STALE_REVISION';
    server.refuseNext = 'Base revision "rev-0001" is stale';

    // Submit once and click again while deferred /commands is pending: inputs locked, Cancel enabled, no duplicate.
    fireEvent.click(submitBtn);
    await waitFor(() => expect(server.pending).toBe(1));
    expect(submitBtn.disabled).toBe(true);
    expect(textInput.disabled).toBe(true);
    expect(cancelBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);
    expect(server.received).toHaveLength(1);
    expect(screen.getByLabelText('Title or subtitle text')).toBeTruthy();

    // 409 rolls back, re-enables editing, and preserves the user's input and error alert.
    await server.release();
    expect(await screen.findByRole('alert')).toBeTruthy();
    const retryInput = screen.getByLabelText('Title or subtitle text') as HTMLInputElement;
    expect(retryInput.value).toBe('Episode One');
    expect(retryInput.disabled).toBe(false);
    expect(
      (screen.getByRole('button', { name: 'Insert at playhead' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    // Retry commits on HTTP 200 and closes the popover.
    fireEvent.click(screen.getByRole('button', { name: 'Insert at playhead' }));
    await waitFor(() => expect(server.pending).toBe(1));
    await server.release();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Insert at playhead' })).toBeNull(),
    );
    expect(server.revision).toBe(2);
  });

  it('keeps title pack form open with inputs on 409 and closes only after retry commits', async () => {
    await openTitlePopover();
    fireEvent.click(screen.getByRole('combobox', { name: 'Title or subtitle style' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Sela opener', hidden: true }));
    const primaryInput = (await screen.findByRole('textbox', {
      name: 'Primary title text',
    })) as HTMLInputElement;
    fireEvent.input(primaryInput, { target: { value: 'សិល្បៈចម្លាក់' } });
    const submitBtn = screen.getByRole('button', {
      name: 'Insert at playhead',
    }) as HTMLButtonElement;
    const cancelBtn = screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement;

    server.refuseNextCode = 'STALE_REVISION';
    server.refuseNext = 'Base revision "rev-0001" is stale';

    fireEvent.click(submitBtn);
    await waitFor(() => expect(server.pending).toBe(1));
    expect(submitBtn.disabled).toBe(true);
    expect(primaryInput.disabled).toBe(true);
    expect(cancelBtn.disabled).toBe(false);

    await server.release();
    expect(await screen.findByRole('alert')).toBeTruthy();
    const retryPrimary = screen.getByRole('textbox', {
      name: 'Primary title text',
    }) as HTMLInputElement;
    expect(retryPrimary.value).toBe('សិល្បៈចម្លាក់');
    expect(retryPrimary.disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Insert at playhead' }));
    await waitFor(() => expect(server.pending).toBe(1));
    await server.release();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Insert at playhead' })).toBeNull(),
    );
    expect(server.revision).toBe(2);
  });

  it('waits for the combined title+whoosh /commands commit before closing', async () => {
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/sound-effect')) {
        const soundMeta = {
          ...metadata(server.rev),
          assets: [
            ...metadata(server.rev).assets,
            {
              assetId: 'asset-whoosh',
              aliasPath: 'assets/originals/whoosh-low.wav',
              locator: '/readonly/whoosh-low.wav',
              sha256: 'b'.repeat(64),
              duration: f(15),
              codec: 'pcm_s16le',
              readOnly: true,
            },
          ],
        };
        return json({
          result: { metadata: soundMeta, document: parseFilmComposition(server.html, TB) },
          importedIds: ['asset-whoosh'],
          existingIds: [],
          relinkedIds: [],
          unreadable: [],
          refusedLogos: [],
          logosWithText: [],
        });
      }
      return server.fetch(input, init);
    });

    await openTitlePopover();
    fireEvent.input(screen.getByLabelText('Title or subtitle text'), {
      target: { value: 'Whoosh Title' },
    });
    fireEvent.click(screen.getByRole('combobox', { name: 'How the title enters' }));
    fireEvent.click(
      await screen.findByRole('option', { name: 'Slide in from the right', hidden: true }),
    );
    fireEvent.click(await screen.findByRole('switch', { name: 'Add a soft whoosh' }));

    server.refuseNextCode = 'STALE_REVISION';
    server.refuseNext = 'Base revision "rev-0001" is stale';

    const submitBtn = screen.getByRole('button', {
      name: 'Insert at playhead',
    }) as HTMLButtonElement;
    fireEvent.click(submitBtn);
    await waitFor(() => expect(server.pending).toBe(1));
    expect(submitBtn.disabled).toBe(true);
    expect(screen.getByLabelText('Title or subtitle text')).toBeTruthy();

    await server.release();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
      'Whoosh Title',
    );
  });

  it('closes and resets the title composer draft across project switch while preserving same-project drafts', async () => {
    let openName: 'one' | 'two' = 'one';
    const proj2Html = serializeFilmComposition(parseFilmComposition(FILM, TB));
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    let proj2Commands = 0;

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/library/open')) {
        const body = JSON.parse(String(init?.body)) as { path: string };
        openName = body.path.endsWith('/two') ? 'two' : 'one';
        return json({ projectId: openName === 'one' ? 'proj-1' : 'proj-2' });
      }
      if (url.endsWith('/api/library')) {
        return json({
          projectId: openName === 'one' ? 'proj-1' : 'proj-2',
          projectPath: `/p/${openName}`,
          projectsDir: '/p',
          projects: ['one', 'two'].map((name) => ({
            path: `/p/${name}`,
            name,
            openedAt: '2026-12-30T10:00:00Z',
            available: true,
          })),
          backgroundAgents: [],
        });
      }
      if (url.endsWith('/api/projects/proj-2') && (init?.method ?? 'GET') === 'GET') {
        return json({
          metadata: { ...metadata('rev-0001'), projectId: 'proj-2', name: 'Project Two' },
          document: parseFilmComposition(proj2Html, TB),
          checkpoints: [],
          proposals: [],
          sessions: [],
          availableProviders: [],
          unreconciledJournals: [],
        });
      }
      if (url.endsWith('/api/projects/proj-2/commands')) {
        proj2Commands += 1;
        return json({ error: 'STALE_REVISION', message: 'unexpected' }, 409);
      }
      return server.fetch(input, init);
    });

    await openTitlePopover();
    const textInput = screen.getByLabelText('Title or subtitle text') as HTMLInputElement;
    fireEvent.input(textInput, { target: { value: 'Project One Secret' } });

    // Same-project refresh must preserve the open composer draft.
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
      'Project One Secret',
    );

    // Switch to Project Two: composer must close so Project One's draft cannot leak or submit.
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    const projTwoBtn = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('.kator-start__project[title="/p/two"]');
      if (!el) throw new Error('missing project two button');
      return el;
    });
    fireEvent.click(projTwoBtn);
    await screen.findByRole('button', { name: /Project Two/ });

    expect(screen.queryByLabelText('Title or subtitle text')).toBeNull();
    expect(proj2Commands).toBe(0);

    // Re-opening Add title on Project Two must start clean with no carried-over text.
    fireEvent.click(await screen.findByRole('button', { name: 'Add title' }));
    const freshInput = (await screen.findByLabelText('Title or subtitle text')) as HTMLInputElement;
    expect(freshInput.value).toBe('');
  });
});

describe('changes made by a kator command', () => {
  it('shows them when the window is used again, without disturbing an edit being saved', async () => {
    await openProjectAndSelect('clip-01');
    const start = leftOf('clip-01');
    server.html = server.html.replace('id="clip-02"', 'id="clip-03"');
    server.revision += 1;
    fireEvent.focus(window);
    await waitFor(() => expect(clip('clip-03')).not.toBeNull());

    press('.');
    const moved = leftOf('clip-01');
    expect(moved).not.toBe(start);
    await waitFor(() => expect(server.pending).toBe(1));
    fireEvent.focus(window);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(leftOf('clip-01')).toBe(moved);
    await server.release();
    expect(server.received[0]?.baseRevision).toBe('rev-0002');
    expect(leftOf('clip-01')).toBe(moved);
  });
});

describe('edits of an outside agent', () => {
  afterEach(() => localStorage.clear());
  async function stageIn(mode: 'propose' | 'auto' | 'full', severity?: 'info' | 'warning') {
    localStorage.setItem('kator.agent.editMode', mode);
    await openProjectAndSelect('clip-01');
    server.stage('prop-1', severity);
    await waitFor(() => expect(server.answered).toEqual(['prop-1']));
  }

  it.each([
    ['propose', undefined, false],
    ['auto', undefined, true],
    ['auto', 'info', false],
    ['auto', 'warning', false],
    ['full', undefined, true],
    ['full', 'info', true],
    ['full', 'warning', true],
  ] as const)('in %s mode with %s: applied is %s', async (mode, severity, applied) => {
    await stageIn(mode, severity);
    expect(server.rev).toBe(applied ? 'rev-0002' : 'rev-0001');
    if (applied) await waitFor(() => expect(clip('clip-02')).toBeNull());
    else expect(clip('clip-02')).not.toBeNull();
  });

  it.each(['auto', 'full'] as const)(
    'in %s mode leaves an edit that review cannot show',
    async (mode) => {
      server.reviewShowsEdit = false;
      await stageIn(mode);
      expect(server.rev).toBe('rev-0001');
      expect(server.proposals[0]?.status).toBe('reviewable');
    },
  );

  it('can be undone', async () => {
    await stageIn('auto');
    await waitFor(() => expect(clip('clip-02')).toBeNull());
    press('z', { ctrlKey: true });
    await waitFor(() => expect(clip('clip-02')).not.toBeNull());
    expect(server.restores).toEqual([{ target: 'rev-0001', expectedRevision: 'rev-0002' }]);
  });

  it('applies the first of two edits made at once and leaves the other', async () => {
    localStorage.setItem('kator.agent.editMode', 'auto');
    await openProjectAndSelect('clip-01');
    server.stage('prop-1');
    server.stage('prop-2');
    await waitFor(() => expect(server.answered).toEqual(['prop-1', 'prop-2']));
    expect(server.proposals.map((p) => p.status)).toEqual(['applied', 'reviewable']);
    expect(server.rev).toBe('rev-0002');
  });

  it('leaves edits that waited before the window opened or the mode changed', async () => {
    server.stage('prop-1');
    server.notices.length = 0;
    localStorage.setItem('kator.agent.editMode', 'full');
    await openProjectAndSelect('clip-01');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(server.rev).toBe('rev-0001');
  });

  it('puts an edit of the user that is being saved first', async () => {
    localStorage.setItem('kator.agent.editMode', 'auto');
    await openProjectAndSelect('clip-01');
    press('.');
    await waitFor(() => expect(server.pending).toBe(1));
    server.stage('prop-1');
    await waitFor(() => expect(server.answered).toEqual(['prop-1']));
    await server.release();
    expect(server.rev).toBe('rev-0002');
    expect(server.proposals[0]?.status).toBe('reviewable');
    expect(clip('clip-02')).not.toBeNull();
  });
});

describe('edits of a turn in this chat', () => {
  afterEach(() => localStorage.clear());
  const setMode = (mode: string) => {
    localStorage.setItem('kator.agent.editMode', mode);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'kator.agent.editMode' }));
    });
  };
  async function startTurn(mode: string) {
    localStorage.setItem('kator.agent.editMode', mode);
    server.answersAgent = true;
    server.holdsTurns = true;
    server.availableProviders = ['codex'];
    server.providerCatalog = [
      { provider: 'codex', models: [{ id: 'large', label: 'large', reasoningEfforts: [] }] },
    ];
    render(<App />);
    await waitFor(() => expect(clip('clip-02')).not.toBeNull());
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message the agent' }), {
      target: { value: 'cut it' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('button', { name: 'Stop the agent' });
  }
  const card = () => screen.queryByRole('region', { name: 'Proposed edit' });

  /** Two projects in the list; proj-1 is at /p/one. What the server says of its agent is `away`. */
  function withSecondProject() {
    HTMLElement.prototype.showPopover ??= () => {};
    HTMLElement.prototype.hidePopover ??= () => {};
    localStorage.setItem('kator.projects.sidebar.open.v1', 'true');
    const state = { open: 'one', away: null as 'working' | 'waiting' | null };
    const answered = vi.fn();
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      const id = () => (state.open === 'one' ? 'proj-1' : 'proj-2');
      if (url.endsWith('/api/library/open')) {
        state.open = (JSON.parse(String(init?.body)) as { path: string }).path.slice(3);
        return json({ projectId: id() });
      }
      if (url.endsWith('/api/library')) {
        return json({
          projectId: id(),
          projectPath: `/p/${state.open}`,
          projectsDir: '/p',
          projects: ['one', 'two'].map((name) => ({
            path: `/p/${name}`,
            name,
            openedAt: '2026-12-30T10:00:00Z',
            available: true,
          })),
          backgroundAgents:
            state.away && state.open === 'two'
              ? [{ path: '/p/one', projectId: 'proj-1', state: state.away }]
              : [],
        });
      }
      if (url.includes('/permissions/')) {
        answered();
        state.away = 'working';
      }
      if (url.endsWith('/api/projects/proj-2')) {
        const snap = server.snapshot();
        return json({
          ...snap,
          metadata: { ...snap.metadata, projectId: 'proj-2' },
          proposals: [],
        });
      }
      return server.fetch(input, init);
    });
    const row = (name: string) =>
      document.querySelector<HTMLButtonElement>(`.kator-start__project[title="/p/${name}"]`)!;
    const open = async (name: string) => {
      await waitFor(() => expect(row(name)?.disabled).toBe(false));
      fireEvent.click(row(name));
      await waitFor(() => expect(row(name).getAttribute('aria-current')).toBe('true'));
    };
    return { state, answered, row, open };
  }

  it.each(['full', 'propose'] as const)(
    'goes on when another project is opened, in %s mode',
    async (mode) => {
      const { state, answered, row } = withSecondProject();
      useFakeAppTimers();
      try {
        localStorage.setItem('kator.agent.editMode', mode);
        server.answersAgent = true;
        server.holdsTurns = true;
        server.availableProviders = ['codex'];
        server.providerCatalog = [
          { provider: 'codex', models: [{ id: 'large', label: 'large', reasoningEfforts: [] }] },
        ];
        render(<App />);
        await tick(20);
        expect(clip('clip-02')).not.toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Message the agent' }), {
          target: { value: 'cut it' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await tick(20);
        expect(screen.getByRole('button', { name: 'Stop the agent' })).toBeTruthy();

        state.away = 'working';
        expect(row('two')?.disabled).toBe(false);
        fireEvent.click(row('two'));
        await tick(20);
        expect(row('two').getAttribute('aria-current')).toBe('true');
        expect(row('one').textContent).toContain('Working');
        expect(screen.queryByRole('button', { name: 'Stop the agent' })).toBeNull();

        server.askToExport();
        state.away = 'waiting';
        await tick(1500);
        if (mode === 'full') {
          await tick(1500);
          expect(answered).toHaveBeenCalledOnce();
        } else {
          expect(row('one').textContent).toContain('Needs approval');
          expect(answered).not.toHaveBeenCalled();
        }
        server.exportAsked = false;
        server.finishWithEdit('prop-1');
        state.away = null;
        await tick(1500);
        expect(row('one').textContent).toContain('Done');
        expect(server.rev).toBe('rev-0001');

        expect(row('one')?.disabled).toBe(false);
        fireEvent.click(row('one'));
        await tick(20);
        expect(row('one').getAttribute('aria-current')).toBe('true');
        expect(screen.getByText('Reply 1')).toBeTruthy();
        expect(row('one').textContent).not.toContain('Done');
        if (mode === 'full') expect(clip('clip-02')).toBeNull();
        else expect(card()).not.toBeNull();
        expect(server.rev).toBe(mode === 'full' ? 'rev-0002' : 'rev-0001');
      } finally {
        cleanup();
        vi.useRealTimers();
      }
    },
    15_000,
  );

  it('shows the running turn again when its project is opened again', async () => {
    const { state, row, open } = withSecondProject();
    await startTurn('propose');
    state.away = 'working';
    await open('two');
    await open('one');
    await screen.findByRole('button', { name: 'Stop the agent' });
    expect(row('one').textContent).toContain('Working');
    server.finishWithEdit('prop-1');
    await screen.findByText('Reply 1');
    await waitFor(() => expect(card()).not.toBeNull());
  });

  it('applies an edit with a warning in Full access without asking, and lists the warning', async () => {
    await startTurn('full');
    let open!: () => void;
    server.reviewGate = new Promise((resolve) => (open = resolve));
    server.finishWithEdit('prop-1', 'warning');
    await screen.findByText('Reply 1');
    expect(card()).toBeNull();
    expect(screen.queryByTitle('Version history: changes are waiting for review')).toBeNull();
    open();
    await waitFor(() => expect(clip('clip-02')).toBeNull());
    await waitFor(() =>
      expect(document.querySelector('.chat-receipt')?.textContent).toContain('Look'),
    );
    expect(card()).toBeNull();
  });

  it.each([
    ['propose', 'full', true],
    ['full', 'propose', false],
  ] as const)('switched from %s to %s while working: applied is %s', async (from, to, applied) => {
    await startTurn(from);
    setMode(to);
    server.finishWithEdit('prop-1');
    await screen.findByText('Reply 1');
    if (applied) await waitFor(() => expect(clip('clip-02')).toBeNull());
    else await waitFor(() => expect(card()).not.toBeNull());
    expect(server.rev).toBe(applied ? 'rev-0002' : 'rev-0001');
  });

  it.each(['full', 'propose'] as const)('exports from the chat in %s mode', async (mode) => {
    await startTurn(mode);
    localStorage.setItem('kator.export.location', '/videos');
    const asked = vi.fn();
    const watch = new MutationObserver(() => {
      if (screen.queryByRole('group', { name: 'Agent permission request' })) asked();
    });
    watch.observe(document.body, { childList: true, subtree: true });
    server.askToExport();
    if (mode === 'propose') {
      await screen.findByText('Allow the agent to export the video?');
      expect(server.exports).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    }
    const shown = await screen.findByRole('region', { name: 'Export MP4' });
    watch.disconnect();
    expect(asked.mock.calls.length > 0).toBe(mode === 'propose');
    await within(shown).findByText('40%');
    expect(server.exports).toMatchObject([
      { baseRevision: 'rev-0001', outputDirectory: '/videos' },
    ]);
    await waitFor(() => expect(server.exportAnswers).toHaveLength(1));
    expect(server.exportAnswers[0]).toMatchObject({ ok: true, state: { revision: 'rev-0001' } });
    expect(JSON.stringify(server.exportAnswers)).not.toContain('videos');
    server.exportDone = true;
    await within(shown).findByText('/videos/Film.mp4');
  });

  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  const queuedNote = () => screen.queryByText('The export starts after you accept this edit.');

  it.each(['auto', 'full', 'propose'] as const)(
    'exports the new revision once its edit is in, in %s mode',
    async (mode) => {
      await startTurn(mode);
      server.exportsAfterEdit = true;
      server.finishWithEdit('prop-1');
      if (mode === 'propose') {
        await waitFor(() => expect(queuedNote()).not.toBeNull());
        expect(server.exports).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
      }
      await waitFor(() => expect(server.exports).toHaveLength(1));
      expect(server.exports).toMatchObject([{ baseRevision: 'rev-0002' }]);
      await screen.findByRole('region', { name: 'Export MP4' });
      await settle();
      expect(server.exports).toHaveLength(1);
    },
  );

  it.each(['Reject', 'Accept'] as const)(
    'forgets the export when the edit does not go in after %s',
    async (action) => {
      await startTurn('propose');
      server.exportsAfterEdit = true;
      server.refuseApproval = true;
      server.finishWithEdit('prop-1');
      await waitFor(() => expect(queuedNote()).not.toBeNull());
      fireEvent.click(screen.getByRole('button', { name: action }));
      await waitFor(() => expect(queuedNote()).toBeNull());
      await settle();
      expect(server.exports).toEqual([]);
    },
  );

  it('does not export a queued edit that is accepted after a reload', async () => {
    await startTurn('propose');
    server.exportsAfterEdit = true;
    server.finishWithEdit('prop-1');
    await waitFor(() => expect(queuedNote()).not.toBeNull());
    await settle();
    cleanup();
    render(<App />);
    fireEvent.click(await screen.findByRole('tab', { name: /^Agent/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(clip('clip-02')).toBeNull());
    await settle();
    expect(server.exports).toEqual([]);
  });

  it.each([
    ['propose', 0],
    ['auto', 0],
    ['full', 1],
  ] as const)('answers an outside export in %s mode with %i exports', async (mode, count) => {
    localStorage.setItem('kator.agent.editMode', mode);
    server.exportSource = 'outside';
    server.exportAsked = true;
    render(<App />);
    await waitFor(() => expect(server.exportAnswers).toHaveLength(1));
    expect(server.exports).toHaveLength(count);
    expect(server.exportAnswers[0]).toMatchObject(
      count
        ? { ok: true, state: { started: true } }
        : {
            ok: false,
            error: {
              code: 'UNAVAILABLE',
              message: 'Ask the user to export, or choose Full access in Kator.',
            },
          },
    );
  });

  it('leaves an edit that already waits when the mode changes', async () => {
    await startTurn('propose');
    server.finishWithEdit('prop-1');
    await waitFor(() => expect(card()).not.toBeNull());
    setMode('full');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(card()).not.toBeNull();
    expect(server.rev).toBe('rev-0001');
  });
});

describe('checkpoint-backed deletion undo', () => {
  async function deleteWhileMoveIsSaving() {
    await openProjectAndSelect('clip-01');
    press('.');
    const moved = leftOf('clip-01');
    fireEvent.click(clip('clip-02')!);
    press('Delete');
    await server.release();
    await waitFor(() => expect(server.received[1]?.baseRevision).toBe('rev-0002'));
    await server.release();
    await waitFor(() => expect(server.rev).toBe('rev-0003'));
    return moved;
  }

  it('undoes a queued deletion from its actual base, keeping the earlier move', async () => {
    const moved = await deleteWhileMoveIsSaving();
    press('z', { ctrlKey: true });
    await waitFor(() => expect(clip('clip-02')).not.toBeNull());
    expect(leftOf('clip-01')).toBe(moved);
    expect(server.restores).toEqual([{ target: 'rev-0002', expectedRevision: 'rev-0003' }]);
  });

  async function deleteThenEdit(edit: '.' | 'w') {
    await openProjectAndSelect('clip-02');
    press('Delete');
    await server.release();
    expect(server.rev).toBe('rev-0002');
    fireEvent.click(clip('clip-01')!);
    if (edit === 'w') press('ArrowRight', { shiftKey: true });
    press(edit);
    await server.release();
    expect(server.rev).toBe('rev-0003');
  }

  it.each(['.', 'w'] as const)(
    'undoes deletion after reversing the following %s edit',
    async (edit) => {
      await deleteThenEdit(edit);
      press('z', { ctrlKey: true });
      await server.release();
      expect(server.rev).toBe('rev-0004');
      press('z', { ctrlKey: true });
      await waitFor(() => expect(clip('clip-02')).not.toBeNull());
      expect(server.restores).toEqual([{ target: 'rev-0001', expectedRevision: 'rev-0004' }]);
    },
  );

  it('repeatedly traverses mixed command and checkpoint history in both directions', async () => {
    await deleteThenEdit('.');
    const moved = leftOf('clip-01');
    for (let cycle = 0; cycle < 2; cycle += 1) {
      press('z', { ctrlKey: true });
      await server.release();
      expect(leftOf('clip-01')).not.toBe(moved);
      const inverseRevision = server.rev;
      press('z', { ctrlKey: true });
      await waitFor(() => expect(clip('clip-02')).not.toBeNull());
      expect(server.restores.at(-1)?.expectedRevision).toBe(inverseRevision);
      press('z', { ctrlKey: true, shiftKey: true });
      await waitFor(() => expect(clip('clip-02')).toBeNull());
      press('z', { ctrlKey: true, shiftKey: true });
      await server.release();
      expect(leftOf('clip-01')).toBe(moved);
    }
    expect(server.restores).toHaveLength(4);
  });

  it('refuses checkpoint undo after a local inverse on a base changed by another writer', async () => {
    await deleteThenEdit('.');
    server.revision += 1;
    server.html = server.html.replace('id="v1"', 'id="v1" muted');
    // The first undo observes the stale base and refreshes. Retrying reverses the move while
    // keeping the other writer's mute flag.
    press('z', { ctrlKey: true });
    await server.release();
    await waitFor(() => expect(screen.getByText(/project changed first/)).toBeTruthy());
    press('z', { ctrlKey: true });
    await server.release();
    expect(server.rev).toBe('rev-0005');
    press('z', { ctrlKey: true });
    await waitFor(() => expect(screen.getByText(/Later edits are protected/)).toBeTruthy());
    expect(server.html).toContain('muted');
    expect(clip('clip-02')).toBeNull();
  });

  it('undoes one edit for every press, also when pressed while one is saving', async () => {
    await deleteThenEdit('.');
    const moved = leftOf('clip-01');
    // The first press reverses the move and is still saving when the second one arrives.
    press('z', { ctrlKey: true });
    press('z', { ctrlKey: true });
    expect(server.restores).toEqual([]);
    await server.release();
    await waitFor(() => expect(clip('clip-02')).not.toBeNull());
    expect(server.restores).toEqual([{ target: 'rev-0001', expectedRevision: 'rev-0004' }]);
    expect(leftOf('clip-01')).not.toBe(moved);
  });

  it('undoes a deletion pressed before the deletion was saved', async () => {
    await openProjectAndSelect('clip-02');
    press('Delete');
    press('z', { ctrlKey: true });
    expect(clip('clip-02')).toBeNull();
    await server.release();
    await waitFor(() => expect(clip('clip-02')).not.toBeNull());
    expect(server.restores).toEqual([{ target: 'rev-0001', expectedRevision: 'rev-0002' }]);
  });

  it('refuses deletion undo if another writer has advanced the revision', async () => {
    await deleteWhileMoveIsSaving();
    server.revision += 1;
    press('z', { ctrlKey: true });
    await waitFor(() => expect(screen.getByText(/Later edits are protected/)).toBeTruthy());
    expect(server.rev).toBe('rev-0004');
    expect(clip('clip-02')).toBeNull();
  });
});

describe('provider availability from the connected server', () => {
  it('keeps the composer away when the normal project has no providers', async () => {
    await openProjectAndSelect('clip-01');
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
    expect(screen.getByRole('heading', { name: 'No agent providers available' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Agent provider' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Message the agent' })).toBeNull();
  });

  it('shows the configured provider without a mock or a preselected model', async () => {
    server.availableProviders = ['claude'];
    await openProjectAndSelect('clip-01');
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
    // The provider choice lives in the composer's model menu.
    expect(screen.queryByRole('group', { name: 'Agent provider' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Model: default' }));
    expect(
      within(screen.getByRole('group', { name: 'Agent provider' }))
        .getByRole('button', { name: 'Claude Code' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.queryByText('Mock (CI)')).toBeNull();
  });

  it('shows the catalog model and reasoning by default', async () => {
    server.availableProviders = ['claude'];
    server.providerCatalog = [
      {
        provider: 'claude',
        models: [
          {
            id: 'claude-opus-5-5',
            label: 'Claude Opus 5.5',
            isDefault: true,
            defaultReasoningEffort: 'medium',
            reasoningEfforts: [
              { id: 'low', label: 'Low' },
              { id: 'medium', label: 'Medium' },
              { id: 'high', label: 'High' },
            ],
          },
        ],
      },
    ];
    await openProjectAndSelect('clip-01');
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
    expect(
      screen.getByRole('button', { name: 'Model: Claude Opus 5.5, reasoning Medium' }),
    ).toBeTruthy();
  });
});

describe('selection sent with an agent message', () => {
  async function send(text: string) {
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message the agent' }), {
      target: { value: text },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(server.prompts).toHaveLength(1));
    return server.prompts[0]!;
  }

  it('names the selected clip by ID, and shows only the typed text in the thread', async () => {
    server.availableProviders = ['claude'];
    await openProjectAndSelect('clip-02');
    const sent = await send('make this shorter');
    expect(sent).toMatch(/^make this shorter\n\nSelected on the timeline:\n- clip clip-02 /);
    expect(sent).toContain('on track v1');
    expect(sent).not.toContain('clip-01');
    expect(document.querySelector('.kator-chat-bubble')?.textContent).toBe('make this shorter');
  });

  it('sends only the typed text when nothing is selected', async () => {
    server.availableProviders = ['claude'];
    render(<App />);
    await waitFor(() => expect(clip('clip-01')).not.toBeNull());
    expect(await send('make a teaser')).toBe('make a teaser');
  });
});

describe('earlier messages when the provider or model changes', () => {
  const models = ['large', 'small'].map((id) => ({ id, label: id, reasoningEfforts: [] }));

  const sharedLine = (provider: string) =>
    [...document.querySelectorAll('.kator-chat-shared')].find(
      (line) => line.textContent === `Earlier messages shared with ${provider}`,
    );

  async function send(text: string) {
    const turn = server.turns.length + 1;
    fireEvent.change(screen.getByRole('textbox', { name: 'Message the agent' }), {
      target: { value: text },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText(`Reply ${String(turn)}`);
    return server.turns[turn - 1]!;
  }

  it('shares them with each new session and says so, but not when a session continues', async () => {
    window.localStorage.clear();
    server.answersAgent = true;
    server.availableProviders = ['claude', 'codex'];
    server.providerCatalog = [{ provider: 'codex', models }];
    render(<App />);
    await waitFor(() => expect(clip('clip-01')).not.toBeNull());
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));

    const first = await send('fix the subtitles');
    expect(first).toMatchObject({ resumed: false, provider: 'codex', model: 'large' });
    expect(first).not.toHaveProperty('handoff');
    const second = await send('and the title');
    expect(second.resumed).toBe(true);
    expect(screen.queryByText(/earlier messages shared/i)).toBeNull();

    // Another model of the same provider needs a session of its own.
    fireEvent.click(screen.getByRole('button', { name: /^Model: large/ }));
    fireEvent.click(screen.getByRole('button', { name: 'small' }));
    expect(await send('still bad')).toMatchObject({
      resumed: false,
      model: 'small',
      prompt: 'still bad',
      handoff: {
        messages: [
          { role: 'user', text: 'fix the subtitles' },
          { role: 'assistant', text: 'Reply 1' },
          { role: 'user', text: 'and the title' },
          { role: 'assistant', text: 'Reply 2' },
        ],
        omitted: 0,
      },
    });
    expect(sharedLine('Codex')).toBeTruthy();

    // The model menu is still open.
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Agent provider' })).getByRole('button', {
        name: 'Claude Code',
      }),
    );
    const switched = await send('try again');
    expect(switched).toMatchObject({ resumed: false, provider: 'claude' });
    expect((switched['handoff'] as { messages: unknown[] }).messages).toHaveLength(6);
    expect(sharedLine('Claude Code')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(await send('make a teaser')).not.toHaveProperty('handoff');
  });
});

describe('a turn that is still going, stops or fails', () => {
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the agent' });
  function write(text: string) {
    fireEvent.change(box(), { target: { value: text } });
    fireEvent.keyDown(box(), { key: 'Enter' });
  }
  const bubbles = () =>
    [...document.querySelectorAll('.kator-chat-bubble')].map(({ textContent }) => textContent);

  async function startTurn(empty = false) {
    window.localStorage.clear();
    server.answersAgent = true;
    server.holdsTurns = true;
    server.availableProviders = ['claude'];
    if (empty) server.html = FILM.replace(/<video[^>]+><\/video>/g, '');
    render(<App />);
    if (empty) await screen.findByText('Timeline is empty');
    else await waitFor(() => expect(clip('clip-01')).not.toBeNull());
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
    write('make a reel');
    await screen.findByRole('button', { name: 'Stop the agent' });
  }

  it('shows an early still without editing the timeline and clears it on stop', async () => {
    await startTurn(true);
    expect(screen.getByText('Preparing your video')).toBeTruthy();
    expect(screen.queryByText('Timeline is empty')).toBeNull();
    server.showSceneStill();

    expect(await screen.findByRole('img', { name: 'Opening scene · Still preview' })).toBeTruthy();
    const progress = screen.getByRole('progressbar', { name: 'Rendering Outro' });
    expect(progress.getAttribute('aria-valuenow')).toBe('36');
    expect(progress.closest('.kator-preview-controls')).not.toBeNull();
    expect(screen.getByText('Still preview').closest('.kator-preview-controls')).not.toBeNull();
    expect(screen.getByRole('combobox', { name: 'Preview zoom' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop the agent' })).toBeTruthy();
    expect(server.received).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Stop the agent' }));
    await screen.findByText('Timeline is empty');
    expect(screen.queryByRole('img', { name: 'Opening scene · Still preview' })).toBeNull();
  });

  it('retries a failed still while keeping one status poll in flight', async () => {
    await startTurn(true);
    server.snapshotDelayMs = 500;
    server.failSceneStillOnce = true;
    server.showSceneStill();

    await screen.findByRole('img', { name: 'Opening scene · Still preview' }, { timeout: 3000 });
    expect(server.sceneStillReads).toBe(2);
    expect(server.maxPendingSnapshots).toBe(1);
  });

  it('retries a failed grant or video when the same clip is clicked again', async () => {
    await startTurn(true);
    server.finishScene('Opening scene', 4);
    server.failRenderedGrantOnce = true;
    const play = await screen.findByRole('button', { name: 'Play Opening scene' });
    fireEvent.click(play);
    const source = () => screen.getByRole('region', { name: 'Source preview: Opening scene' });
    await within(source()).findByText('Media unavailable');

    fireEvent.click(play);
    await waitFor(() =>
      expect(source().querySelector('video')?.getAttribute('src')).toContain(
        '/signed-rendered-preview.mp4',
      ),
    );
    const failedVideo = source().querySelector('video')!;
    fireEvent.error(failedVideo);
    await within(source()).findByText('Media unavailable');
    fireEvent.click(play);
    await waitFor(() => {
      const retriedVideo = source().querySelector('video');
      expect(retriedVideo?.getAttribute('src')).toContain('/signed-rendered-preview.mp4');
      expect(retriedVideo).not.toBe(failedVideo);
    });
  });

  it('adds ready clips to the read-only lane in completion order and clears it on stop', async () => {
    await startTurn(true);
    server.showSceneStill();
    await screen.findByRole('img', { name: 'Opening scene · Still preview' });
    const label = 'Rendered clips in completion order';
    expect(screen.queryByRole('list', { name: label })).toBeNull();

    server.finishScene('Opening scene', 4);
    const lane = await screen.findByRole('list', { name: label });
    expect(within(lane).getByRole('listitem').textContent).toBe('Opening scene');

    server.finishScene('Outro', 6);
    await waitFor(() => {
      expect(
        within(lane)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['Opening scene', 'Outro']);
    });
    fireEvent.click(within(lane).getByRole('button', { name: 'Play Opening scene' }));
    const source = await screen.findByRole('region', { name: 'Source preview: Opening scene' });
    await waitFor(() =>
      expect(source.querySelector('video')?.getAttribute('src')).toContain(
        '/signed-rendered-preview.mp4',
      ),
    );
    expect(source.querySelector('video')?.autoplay).toBe(true);
    expect(within(source).getByRole('progressbar', { name: 'Rendering Outro' })).toBeTruthy();
    expect(within(source).queryByRole('button', { name: /Add to timeline|Mark in/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop the agent' })).toBeTruthy();

    fireEvent.click(within(source).getByRole('button', { name: 'Close source preview' }));
    expect(screen.queryByRole('region', { name: 'Source preview: Opening scene' })).toBeNull();
    expect(screen.getByRole('img', { name: 'Opening scene · Still preview' })).toBeTruthy();
    expect(server.received).toHaveLength(0);
    expect(server.rev).toBe('rev-0001');

    fireEvent.click(screen.getByRole('button', { name: 'Stop the agent' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: label })).toBeNull());
  });

  it('keeps a playing preview open when the agent gets permission', async () => {
    await startTurn(true);
    server.finishScene('Opening scene', 4);
    fireEvent.click(await screen.findByRole('button', { name: 'Play Opening scene' }));
    const source = await screen.findByRole('region', { name: 'Source preview: Opening scene' });
    await waitFor(() => expect(source.querySelector('video')).not.toBeNull());
    const video = source.querySelector('video');

    server.askToExport();
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull());
    expect(screen.getByRole('region', { name: 'Source preview: Opening scene' })).toBe(source);
    expect(source.querySelector('video')).toBe(video);
  });

  it('hands off the still to the staged draft while the agent is still running', async () => {
    await startTurn(true);
    server.showSceneStill();
    await screen.findByRole('img', { name: 'Opening scene · Still preview' });
    server.finishScene('Opening scene', 4);
    fireEvent.click(await screen.findByRole('button', { name: 'Play Opening scene' }));
    await screen.findByRole('region', { name: 'Source preview: Opening scene' });
    server.stageSceneDraft();

    await waitFor(() => expect(clip('clip-01')).not.toBeNull());
    expect(screen.getByRole('button', { name: 'Stop the agent' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Opening scene · Still preview' })).toBeNull();
    expect(server.rev).toBe('rev-0001');
    expect(screen.queryByRole('list', { name: 'Rendered clips in completion order' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Source preview: Opening scene' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Before' }));
    expect(await screen.findByText('Timeline is empty')).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Opening scene · Still preview' })).toBeNull();
  });

  it('keeps a populated timeline in the monitor while the agent generates a scene', async () => {
    await startTurn();
    server.showSceneStill();
    await waitFor(() => expect(server.sceneStillReads).toBeGreaterThan(0));
    expect(clip('clip-01')).not.toBeNull();
    expect(screen.queryByRole('img', { name: 'Opening scene · Still preview' })).toBeNull();
  });

  it('sends a waiting message when the turn ends, and keeps the next draft', async () => {
    await startTurn();
    write('add a title');
    write('in blue');
    expect(screen.getByRole('group', { name: 'Sends next' }).textContent).toContain('add a title');
    expect(server.turns).toHaveLength(1);
    fireEvent.change(box(), { target: { value: 'half a thought' } });
    server.endTurn('completed');
    await waitFor(() => expect(server.turns).toHaveLength(2));
    expect(server.turns[1]).toMatchObject({ prompt: 'add a title\n\nin blue' });
    await waitFor(() => expect(bubbles()).toEqual(['make a reel', 'add a title\n\nin blue']));
    expect(screen.queryByRole('group', { name: 'Sends next' })).toBeNull();
    expect(box().value).toBe('half a thought');
  });

  it('says it was stopped and gives the waiting message back', async () => {
    await startTurn();
    write('add a title');
    fireEvent.click(screen.getByRole('button', { name: 'Stop the agent' }));
    expect(await screen.findByText('Stopped.')).toBeTruthy();
    await waitFor(() => expect(box().value).toBe('add a title'));
    expect(server.turns).toHaveLength(1);
  });

  it('steers a running turn immediately when Steer now is clicked', async () => {
    await startTurn();
    write('make it vertical instead');
    fireEvent.click(screen.getByRole('button', { name: 'Steer now' }));
    await waitFor(() => expect(server.turns).toHaveLength(2));
    expect(server.turns[1]).toMatchObject({ prompt: 'make it vertical instead' });
    expect(screen.queryByRole('group', { name: 'Sends next' })).toBeNull();
  });

  it('tries a failed message again in its place', async () => {
    await startTurn();
    server.endTurn('failed');
    expect(await screen.findByText('The sign-in expired')).toBeTruthy();
    server.holdsTurns = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Reply 2')).toBeTruthy();
    expect(server.turns[1]).toMatchObject({ prompt: 'make a reel' });
    expect(bubbles()).toEqual(['make a reel']);
    expect(screen.queryByText('The sign-in expired')).toBeNull();
  });

  const newChat = () => screen.getByRole<HTMLButtonElement>('button', { name: 'New chat' });
  function openList() {
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }));
    return within(screen.getByRole('dialog', { name: 'Chats' }));
  }
  const openChat = (name: RegExp) => fireEvent.click(openList().getByRole('button', { name }));

  it('keeps each chat with its messages, draft and session', async () => {
    await startTurn();
    server.endTurn('completed');
    await waitFor(() => expect(newChat().disabled).toBe(false));
    fireEvent.change(box(), { target: { value: 'half a thought' } });
    fireEvent.click(newChat());
    expect(bubbles()).toEqual([]);
    expect(box().value).toBe('');
    expect(newChat().disabled).toBe(true);

    server.holdsTurns = false;
    write('find the best quote');
    await waitFor(() => expect(newChat().disabled).toBe(false));
    expect(server.turns[1]).toMatchObject({ resumed: false });
    expect(server.turns[1]).not.toHaveProperty('handoff');

    openChat(/^make a reel/);
    expect(bubbles()).toEqual(['make a reel']);
    expect(box().value).toBe('half a thought');
  });

  it('shows other chats only to read while the agent works', async () => {
    await startTurn();
    server.endTurn('completed');
    await waitFor(() => expect(newChat().disabled).toBe(false));
    fireEvent.click(newChat());
    write('find the best quote');
    await screen.findByRole('button', { name: 'Stop the agent' });
    expect(newChat().disabled).toBe(true);

    openChat(/^make a reel/);
    expect(bubbles()).toEqual(['make a reel']);
    expect(screen.queryByRole('textbox', { name: 'Message the agent' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Go to that chat' }));
    expect(bubbles()).toEqual(['find the best quote']);

    // The chat being read can be written in once the agent is done.
    openChat(/^make a reel/);
    server.endTurn('completed');
    await waitFor(() => expect(box().value).toBe(''));
    expect(bubbles()).toEqual(['make a reel']);
    openChat(/^find the best quote/);
    expect(bubbles()).toEqual(['find the best quote']);
  });

  it('shows a reply that came while the project was closed', async () => {
    await startTurn();
    cleanup();
    server.endTurn('completed');
    const turns = server.turns.length;
    render(<App />);
    await waitFor(() => expect(clip('clip-01')).not.toBeNull());
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
    expect(await screen.findByText('Reply 1')).toBeTruthy();
    expect(bubbles()).toEqual(['make a reel']);
    // The same session continues, and the reply is not added twice.
    server.holdsTurns = false;
    write('add a title');
    await screen.findByText('Reply 2');
    expect(server.turns).toHaveLength(turns + 1);
    expect(server.turns.at(-1)).toMatchObject({ resumed: true });
    expect(screen.getAllByText('Reply 1')).toHaveLength(1);
  });

  it('offers to try again when the turn could not start', async () => {
    window.localStorage.clear();
    server.availableProviders = ['claude'];
    render(<App />);
    await waitFor(() => expect(clip('clip-01')).not.toBeNull());
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
    write('make a reel');
    expect(await screen.findByText('TEST: captured')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('shows a lost connection only while it lasts', async () => {
    window.localStorage.clear();
    server.answersAgent = true;
    server.holdsTurns = true;
    server.availableProviders = ['claude'];
    useFakeAppTimers();
    try {
      render(<App />);
      await tick(20);
      expect(clip('clip-01')).not.toBeNull();
      fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
      write('make a reel');
      await tick(20);
      expect(screen.getByRole('button', { name: 'Stop the agent' })).toBeTruthy();

      server.failingChecks = 9;
      await tick(180 * 4);
      expect(screen.queryByRole('alert')).toBeNull();
      await tick(180);
      expect(screen.getByRole('alert').textContent).toBe('TEST: Connection lost');
      await tick(180 * 5);
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });
});

describe('a video started from a prompt on Home', () => {
  const PROMPT = 'Make a short film about rice fields at sunrise';
  beforeEach(() => {
    HTMLElement.prototype.showPopover ??= () => {};
    HTMLElement.prototype.hidePopover ??= () => {};
    Element.prototype.getAnimations ??= () => [];
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.checkVisibility ??= () => true;
    server.startsHome = true;
    server.answersAgent = true;
    server.holdsTurns = true;
    server.availableProviders = ['codex'];
  });
  afterEach(() => {
    localStorage.clear();
    Reflect.deleteProperty(window, '__TAURI__');
  });
  const write = async () => {
    const box = await screen.findByRole('textbox', { name: 'Describe your video' });
    fireEvent.change(box, { target: { value: PROMPT } });
    return box;
  };
  const attach = async () => {
    Object.defineProperty(window, '__TAURI__', {
      configurable: true,
      value: {
        core: {
          invoke: async (command: string) =>
            command === 'pick_media_files' ? ['/media/a.mp4'] : null,
        },
        event: { listen: async () => () => {} },
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Attach videos, photos or audio' }));
    await screen.findByRole('button', { name: 'Remove a.mp4' });
  };
  const chatBox = () => screen.findByRole('textbox', { name: 'Message the agent' });

  it('creates one project in the chosen shape and sends the prompt once', async () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    const box = await write();
    fireEvent.click(screen.getByRole('button', { name: 'Video shape' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Portrait/i, hidden: true }));
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Create video' }));
    await screen.findByRole('button', { name: 'Stop the agent' });
    expect(server.created).toEqual([
      { name: 'Make a short film about rice fields at', width: 1080, height: 1920 },
    ]);
    expect(server.prompts).toEqual([PROMPT]);
    expect((await chatBox()) as HTMLTextAreaElement).toHaveProperty('value', '');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(server.prompts).toHaveLength(1);
  });

  it('imports the attached media first, leaves the timeline alone and names it to the agent', async () => {
    render(<App />);
    await write();
    await attach();
    fireEvent.click(screen.getByRole('button', { name: 'Create video' }));
    await waitFor(() => expect(server.prompts).toHaveLength(1));
    expect(server.imported).toEqual([['/media/a.mp4']]);
    expect(server.prompts[0]).toBe(`${PROMPT}\n\nAttached project media:\n- a.mp4 (asset-a)`);
    expect(server.received).toEqual([]);
  });

  it('keeps the prompt as a draft when some media could not be read', async () => {
    server.unreadable = ['a.mp4'];
    render(<App />);
    await write();
    await attach();
    fireEvent.click(screen.getByRole('button', { name: 'Create video' }));
    await waitFor(() => expect(server.imported).toHaveLength(1));
    await waitFor(async () => expect(await chatBox()).toHaveProperty('value', PROMPT));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(server.prompts).toEqual([]);
  });
});

describe('Apply translation acknowledgement through real App edit queue', () => {
  function seedCaptionProject() {
    const compiled = validateAndCompileEditBatch({
      html: server.html,
      metadata: metadata(server.rev),
      currentRevision: server.rev,
      request: {
        projectId: 'proj-1',
        baseRevision: server.rev,
        requestId: 'seed-captions',
        actor: 'human',
        commands: [
          {
            kind: 'setCaptions',
            trackId: 't-captions',
            style: DEFAULT_CAPTION_STYLE,
            cues: [{ clipId: 'c1', startMs: 0, endMs: 2000, text: 'Hello world' }],
          },
        ],
      },
    });
    server.html = compiled.nextHtml;
    server.availableProviders = ['codex'];
    server.providerCatalog = [
      {
        provider: 'codex',
        models: [{ id: 'gpt-test', label: 'GPT Test', isDefault: true, reasoningEfforts: [] }],
      },
    ];
    server.translationReply = {
      targetLanguage: 'km',
      provider: 'codex',
      model: 'gpt-test',
      cues: [{ id: 'c1', text: 'សួស្តីពិភពលោក' }],
    };
  }

  async function openSubtitlesAndTranslate() {
    render(<App />);
    const tab = await screen.findByRole('button', { name: 'Subtitles' });
    if (tab.getAttribute('aria-pressed') !== 'true') fireEvent.click(tab);
    const translateBtn = await screen.findByRole('button', { name: 'Translate to Khmer' });
    fireEvent.click(translateBtn);
    const applyBtn = (await screen.findByRole('button', {
      name: 'Apply translation',
    })) as HTMLButtonElement;
    return applyBtn;
  }

  it('shows optimistic edit while pending, rolls back on 409 preserving preview, and commits on retry', async () => {
    seedCaptionProject();
    const applyBtn = await openSubtitlesAndTranslate();
    const captionInput = () => screen.getByLabelText('Subtitle 1 text') as HTMLTextAreaElement;
    expect(captionInput().value).toBe('Hello world');

    server.refuseNextCode = 'STALE_REVISION';
    server.refuseNext = 'Base revision "rev-0001" is stale';

    // Click Apply translation: optimistic update appears immediately, NO premature success notice, button disabled.
    fireEvent.click(applyBtn);
    await waitFor(() => expect(captionInput().value).toBe('សួស្តីពិភពលោក'));
    await waitFor(() => expect(server.pending).toBe(1));
    expect(applyBtn.disabled).toBe(true);
    expect(screen.queryByText(/Translated 1 lines to Khmer/i)).toBeNull();

    // Server returns 409: optimistic update rolls back, preview stays preserved, error displays, retry enabled.
    await server.release();
    await waitFor(() => expect(captionInput().value).toBe('Hello world'));
    expect(await screen.findByText(/Base revision "rev-0001" is stale/i)).toBeTruthy();
    expect(screen.queryByText(/Translated 1 lines to Khmer/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Apply translation' })).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Apply translation' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    // Retry succeeds: optimistic update appears, success banner waits for HTTP 200 commit, preview clears.
    fireEvent.click(screen.getByRole('button', { name: 'Apply translation' }));
    await waitFor(() => expect(captionInput().value).toBe('សួស្តីពិភពលោក'));
    await waitFor(() => expect(server.pending).toBe(1));
    expect(screen.queryByText(/Translated 1 lines to Khmer/i)).toBeNull();

    await server.release();
    expect(await screen.findByText(/Translated 1 lines to Khmer with gpt-test/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Apply translation' })).toBeNull();
    expect(captionInput().value).toBe('សួស្តីពិភពលោក');
    expect(server.revision).toBe(2);
  });

  it('rejects Apply translation on preflight refusal while an earlier edit is still saving', async () => {
    seedCaptionProject();
    render(<App />);
    // Select clip-02 before opening Subtitles so deleting it does not switch away from the panel.
    await waitFor(() => expect(clip('clip-02')).not.toBeNull());
    fireEvent.click(clip('clip-02')!);
    const tab = await screen.findByRole('button', { name: 'Subtitles' });
    if (tab.getAttribute('aria-pressed') !== 'true') fireEvent.click(tab);
    fireEvent.click(await screen.findByRole('button', { name: 'Translate to Khmer' }));
    const applyBtn = (await screen.findByRole('button', {
      name: 'Apply translation',
    })) as HTMLButtonElement;
    const subtitles = () => within(screen.getByRole('region', { name: 'Subtitles' }));
    const captionInput = () => subtitles().getByLabelText('Subtitle 1 text') as HTMLTextAreaElement;

    // Start an unrelated deletion (no command inverse) that will be refused so rev-0001 stays current.
    server.refuseNext = 'Property "delete" on clip "clip-02" is manually locked';
    press('Delete');
    await waitFor(() => expect(server.pending).toBe(1));

    // Clicking Apply translation while the earlier edit has no inverse triggers preflight refusal.
    fireEvent.click(applyBtn);
    expect(
      await subtitles().findByText(
        /Wait for the previous edit to finish saving before editing again\./i,
      ),
    ).toBeTruthy();
    expect(subtitles().queryByText(/Translated 1 lines to Khmer/i)).toBeNull();
    expect(captionInput().value).toBe('Hello world');
    expect(server.received).toHaveLength(1);
    expect(
      (subtitles().getByRole('button', { name: 'Apply translation' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    // Once the refused deletion finishes and rolls back, retry Apply translation against rev-0001.
    await server.release();
    await waitFor(() => expect(server.pending).toBe(0));
    fireEvent.click(subtitles().getByRole('button', { name: 'Apply translation' }));
    await waitFor(() => expect(server.pending).toBe(1));
    await server.release();
    expect(await subtitles().findByText(/Translated 1 lines to Khmer with gpt-test/i)).toBeTruthy();
    expect(captionInput().value).toBe('សួស្តីពិភពលោក');
    expect(server.revision).toBe(2);
  });

  it('rejects Apply translation when the server replies without updated project state', async () => {
    seedCaptionProject();
    const applyBtn = await openSubtitlesAndTranslate();
    const captionInput = () => screen.getByLabelText('Subtitle 1 text') as HTMLTextAreaElement;

    server.rawNextCommandReply = { status: 200, body: { ok: true } };
    fireEvent.click(applyBtn);
    await waitFor(() => expect(server.pending).toBe(1));
    expect(screen.queryByText(/Translated 1 lines to Khmer/i)).toBeNull();

    await server.release();
    expect(await screen.findByText(/did not return the updated project state/i)).toBeTruthy();
    expect(screen.queryByText(/Translated 1 lines to Khmer/i)).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Apply translation' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    // Refreshes from the server instead of claiming the unconfirmed optimistic text committed.
    await waitFor(() => expect(captionInput().value).toBe('Hello world'));
  });

  it('settles cleanly on unmount without throwing when the deferred server reply later resolves', async () => {
    seedCaptionProject();
    const { unmount } = render(<App />);
    const tab = await screen.findByRole('button', { name: 'Subtitles' });
    if (tab.getAttribute('aria-pressed') !== 'true') fireEvent.click(tab);
    fireEvent.click(await screen.findByRole('button', { name: 'Translate to Khmer' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply translation' }));
    await waitFor(() => expect(server.pending).toBe(1));

    unmount();
    await server.release();
    expect(server.received).toHaveLength(1);
  });

  it('keeps non-translation subtitle edits fire-and-forget on 409 without unhandled rejections', async () => {
    const compiled = validateAndCompileEditBatch({
      html: server.html,
      metadata: metadata(server.rev),
      currentRevision: server.rev,
      request: {
        projectId: 'proj-1',
        baseRevision: server.rev,
        requestId: 'seed-bilingual',
        actor: 'human',
        commands: [
          {
            kind: 'setCaptions',
            trackId: 't-captions',
            style: DEFAULT_CAPTION_STYLE,
            cues: [
              {
                clipId: 'c1',
                startMs: 0,
                endMs: 2000,
                text: 'សួស្តី',
                originalText: 'Hello',
              },
            ],
          },
        ],
      },
    });
    server.html = compiled.nextHtml;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      render(<App />);
      const tab = await screen.findByRole('button', { name: 'Subtitles' });
      if (tab.getAttribute('aria-pressed') !== 'true') fireEvent.click(tab);
      const captionInput = () => screen.getByLabelText('Subtitle 1 text') as HTMLTextAreaElement;
      expect(captionInput().value).toBe('សួស្តី');

      server.refuseNextCode = 'STALE_REVISION';
      server.refuseNext = 'Base revision "rev-0001" is stale';
      fireEvent.click(screen.getByRole('button', { name: 'Original' }));
      await waitFor(() => expect(captionInput().value).toBe('Hello'));

      await server.release();
      await waitFor(() => expect(captionInput().value).toBe('សួស្តី'));
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('does not strand project B edits, leak stale refresh, or fail B when project A finishes after switch', async () => {
    seedCaptionProject();
    HTMLElement.prototype.showPopover ??= () => {};
    HTMLElement.prototype.hidePopover ??= () => {};
    localStorage.setItem('kator.projects.sidebar.open.v1', 'true');

    const compileWithCaption = (projectId: string, rev: string, text: string) =>
      validateAndCompileEditBatch({
        html: serializeFilmComposition(parseFilmComposition(FILM, TB)),
        metadata: { ...metadata(rev), projectId, name: projectId },
        currentRevision: rev,
        request: {
          projectId,
          baseRevision: rev,
          requestId: `seed-${projectId}`,
          actor: 'human',
          commands: [
            {
              kind: 'setCaptions',
              trackId: 't-captions',
              style: DEFAULT_CAPTION_STYLE,
              cues: [{ clipId: 'c1', startMs: 0, endMs: 2000, text }],
            },
          ],
        },
      }).nextHtml;

    let openName = 'one';
    let proj2Html = compileWithCaption('proj-2', 'rev-0001', 'Hello two');
    let proj2Rev = 1;
    const revStr = (n: number) => `rev-${String(n).padStart(4, '0')}`;
    const snapFor = (projectId: string, html: string, rev: number) => ({
      metadata: { ...metadata(revStr(rev)), projectId, name: projectId },
      document: parseFilmComposition(html, TB),
      checkpoints: [],
      proposals: [],
      sessions: [],
      availableProviders: ['codex'] as ProviderKind[],
      providerCatalog: server.providerCatalog,
      unreconciledJournals: [],
    });

    let releaseOpen!: () => void;
    let releaseCmdA!: () => void;
    let releaseCmdB!: () => void;
    const cmdRequests: string[] = [];
    const proj1GetsAfterSwitch: string[] = [];
    let switched = false;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/library/open')) {
        await new Promise<void>((resolve) => {
          releaseOpen = resolve;
        });
        openName = 'two';
        switched = true;
        return json({ projectId: 'proj-2' });
      }
      if (url.endsWith('/api/library')) {
        return json({
          projectId: openName === 'one' ? 'proj-1' : 'proj-2',
          projectPath: `/p/${openName}`,
          projectsDir: '/p',
          projects: ['one', 'two'].map((name) => ({
            path: `/p/${name}`,
            name,
            openedAt: '2026-12-30T10:00:00Z',
            available: true,
          })),
          backgroundAgents: [],
        });
      }
      if (url.endsWith('/api/projects/proj-1') && (init?.method ?? 'GET') === 'GET') {
        if (switched) proj1GetsAfterSwitch.push(url);
        return json(snapFor('proj-1', server.html, server.revision));
      }
      if (url.endsWith('/api/projects/proj-2') && (init?.method ?? 'GET') === 'GET') {
        return json(snapFor('proj-2', proj2Html, proj2Rev));
      }
      if (url.endsWith('/api/projects/proj-1/commands')) {
        cmdRequests.push('proj-1');
        await new Promise<void>((resolve) => {
          releaseCmdA = resolve;
        });
        return json({ error: 'STALE_REVISION', message: 'OLD_PROJECT_FAILURE' }, 409);
      }
      if (url.endsWith('/api/projects/proj-2/commands')) {
        const req = JSON.parse(String(init?.body)) as EditRequest;
        cmdRequests.push('proj-2');
        await new Promise<void>((resolve) => {
          releaseCmdB = resolve;
        });
        const compiled = validateAndCompileEditBatch({
          html: proj2Html,
          metadata: { ...metadata(revStr(proj2Rev)), projectId: 'proj-2', name: 'proj-2' },
          currentRevision: revStr(proj2Rev),
          request: req,
        });
        proj2Html = compiled.nextHtml;
        proj2Rev += 1;
        return json({
          revisionId: revStr(proj2Rev),
          metadata: { ...metadata(revStr(proj2Rev)), projectId: 'proj-2', name: 'proj-2' },
          document: parseFilmComposition(proj2Html, TB),
          filmHtml: proj2Html,
          deduplicated: false,
        });
      }
      return server.fetch(input, init);
    });

    try {
      const applyA = await openSubtitlesAndTranslate();

      // Begin opening project B while A's queue is empty (passes assertCanSwitchProject).
      const twoBtn = () =>
        document.querySelector<HTMLButtonElement>('.kator-start__project[title="/p/two"]');
      await waitFor(() => expect(twoBtn()?.disabled).toBe(false));
      fireEvent.click(twoBtn()!);
      await waitFor(() => expect(releaseOpen).toBeTypeOf('function'));

      // While openProject is still pending, submit A1 on project A.
      fireEvent.click(applyA);
      await waitFor(() => expect(cmdRequests).toEqual(['proj-1']));

      // Complete openProject so showOpenedProject('proj-2') runs while A1 is still in flight.
      await act(async () => {
        releaseOpen();
      });
      await waitFor(() =>
        expect((screen.getByLabelText('Subtitle 1 text') as HTMLTextAreaElement).value).toBe(
          'Hello two',
        ),
      );

      // Queue B1 on project B while A1 is still hanging on the wire.
      fireEvent.click(await screen.findByRole('button', { name: 'Translate to Khmer' }));
      const applyB = (await screen.findByRole('button', {
        name: 'Apply translation',
      })) as HTMLButtonElement;
      fireEvent.click(applyB);
      // B1 must start immediately and not be stranded behind A1's processing flag.
      await waitFor(() => expect(cmdRequests).toEqual(['proj-1', 'proj-2']));
      expect(applyB.disabled).toBe(true);

      // Release A1 with a late 409; it must not fail B, clear B's pending button, or refresh proj-1.
      await act(async () => {
        releaseCmdA();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(screen.queryByText(/OLD_PROJECT_FAILURE/i)).toBeNull();
      expect(proj1GetsAfterSwitch).toEqual([]);
      expect(applyB.disabled).toBe(true);

      // Release B1 with 200; B1 commits cleanly on proj-2.
      await act(async () => {
        releaseCmdB();
      });
      expect(await screen.findByText(/Translated 1 lines to Khmer with gpt-test/i)).toBeTruthy();
      expect((screen.getByLabelText('Subtitle 1 text') as HTMLTextAreaElement).value).toBe(
        'សួស្តីពិភពលោក',
      );
      expect(proj2Rev).toBe(2);
      expect(proj1GetsAfterSwitch).toEqual([]);
    } finally {
      localStorage.removeItem('kator.projects.sidebar.open.v1');
    }
  });
});

describe('TranscriptPanel add acknowledgement through real App edit queue', () => {
  it('waits for commit, hides added actions on 409, surfaces error, and succeeds on retry', async () => {
    const trId = 'tr-0123456789abcdef';
    const msTime = (v: number) => createRationalTime(String(v), 1000, 1);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/projects/proj-1/transcripts')) {
        return json({
          transcripts: [
            {
              transcriptId: trId,
              assetId: 'asset-a',
              origin: { kind: 'external-file', format: 'srt', sourceName: 'ep1.srt' },
              language: { tag: 'en', basis: 'user' },
              cueCount: 1,
              dropped: 0,
              supersedes: null,
              status: 'current',
              acquiredAt: '2026-12-14T00:00:00.000Z',
            },
          ],
        });
      }
      if (url.endsWith(`/api/projects/proj-1/transcripts/${trId}/review`)) {
        return json({
          status: 'current',
          review: {
            schemaVersion: 'kator.transcript-review.v1',
            transcriptId: trId,
            baseContentHash: 'c'.repeat(64),
            version: 1,
            cues: { 'cue-00001': { status: 'reviewed' } },
          },
        });
      }
      if (url.endsWith(`/api/projects/proj-1/transcripts/${trId}`)) {
        return json({
          status: 'current',
          transcript: {
            schemaVersion: 'kator.source-transcript.v1',
            transcriptId: trId,
            supersedes: null,
            asset: { assetId: 'asset-a', sha256: 'a'.repeat(64) },
            origin: {
              kind: 'external-file',
              fileSha256: 'b'.repeat(64),
              format: 'srt',
              offset: null,
              parserVersion: 'p1',
            },
            language: { tag: 'en', basis: 'user' },
            timePrecision: { rateNumerator: 1000, rateDenominator: 1 },
            cues: [
              {
                cueId: 'cue-00001',
                ordinal: 0,
                start: msTime(1000),
                end: msTime(2000),
                text: 'Transcript line',
                speaker: null,
              },
            ],
            report: { dropped: 0, ignoredConstructs: {}, warnings: [], truncated: false },
            contentHash: 'c'.repeat(64),
          },
        });
      }
      return server.fetch(input, init);
    });

    render(<App />);
    const tab = await screen.findByRole('button', { name: 'Transcript' });
    if (tab.getAttribute('aria-pressed') !== 'true') fireEvent.click(tab);
    const list = await screen.findByRole('list', { name: 'Transcripts' });
    fireEvent.click(within(list).getByRole('button', { name: /^ep1\.srt/ }));
    const addBtn = (await screen.findByRole('button', {
      name: 'Add 1 subtitle',
    })) as HTMLButtonElement;

    server.refuseNextCode = 'STALE_REVISION';
    server.refuseNext = 'Base revision "rev-0001" is stale';

    // Click Add 1 subtitle: while deferred /commands is pending, no false success or added actions.
    fireEvent.click(addBtn);
    await waitFor(() => expect(server.pending).toBe(1));
    expect(addBtn.disabled).toBe(true);
    expect(screen.queryByText(/1 subtitle added/i)).toBeNull();
    expect(screen.queryByText(/already/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Subtitles' })).toBeNull();

    // Server refuses with 409: error shown, no false success, retry stays available.
    await server.release();
    expect(await screen.findByText(/Base revision "rev-0001" is stale/i)).toBeTruthy();
    expect(screen.queryByText(/1 subtitle added/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Subtitles' })).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Add 1 subtitle' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    // Retry commits on HTTP 200 and only then displays success summary and added actions.
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 subtitle' }));
    await waitFor(() => expect(server.pending).toBe(1));
    expect(screen.queryByText(/1 subtitle added/i)).toBeNull();
    await server.release();
    expect(await screen.findByText(/1 subtitle added/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open Subtitles' })).toBeTruthy();
    expect(server.revision).toBe(2);
  });

  it('invalidates deferred apply when switching to another transcript in the same project', async () => {
    const trA = 'tr-0123456789abcdea';
    const trB = 'tr-0123456789abcdeb';
    const msTime = (v: number) => createRationalTime(String(v), 1000, 1);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const makeTranscript = (id: string, cueId: string, text: string, startMs = 1000) => ({
      schemaVersion: 'kator.source-transcript.v1',
      transcriptId: id,
      supersedes: null,
      asset: { assetId: 'asset-a', sha256: 'a'.repeat(64) },
      origin: {
        kind: 'external-file',
        fileSha256: 'b'.repeat(64),
        format: 'srt',
        offset: null,
        parserVersion: 'p1',
      },
      language: { tag: 'en', basis: 'user' },
      timePrecision: { rateNumerator: 1000, rateDenominator: 1 },
      cues: [
        {
          cueId,
          ordinal: 0,
          start: msTime(startMs),
          end: msTime(startMs + 1000),
          text,
          speaker: null,
        },
      ],
      report: { dropped: 0, ignoredConstructs: {}, warnings: [], truncated: false },
      contentHash: 'c'.repeat(64),
    });

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/projects/proj-1/transcripts')) {
        return json({
          transcripts: [
            {
              transcriptId: trA,
              assetId: 'asset-a',
              origin: { kind: 'external-file', format: 'srt', sourceName: 'ep1.srt' },
              language: { tag: 'en', basis: 'user' },
              cueCount: 1,
              dropped: 0,
              supersedes: null,
              status: 'current',
              acquiredAt: '2026-12-14T00:00:00.000Z',
            },
            {
              transcriptId: trB,
              assetId: 'asset-a',
              origin: { kind: 'external-file', format: 'srt', sourceName: 'ep2.srt' },
              language: { tag: 'en', basis: 'user' },
              cueCount: 1,
              dropped: 0,
              supersedes: null,
              status: 'current',
              acquiredAt: '2026-12-14T00:01:00.000Z',
            },
          ],
        });
      }
      if (url.endsWith(`/api/projects/proj-1/transcripts/${trA}/review`)) {
        return json({
          status: 'current',
          review: {
            schemaVersion: 'kator.transcript-review.v1',
            transcriptId: trA,
            baseContentHash: 'c'.repeat(64),
            version: 1,
            cues: { 'cue-a': { status: 'reviewed' } },
          },
        });
      }
      if (url.endsWith(`/api/projects/proj-1/transcripts/${trB}/review`)) {
        return json({
          status: 'current',
          review: {
            schemaVersion: 'kator.transcript-review.v1',
            transcriptId: trB,
            baseContentHash: 'c'.repeat(64),
            version: 1,
            cues: { 'cue-b': { status: 'reviewed' } },
          },
        });
      }
      if (url.endsWith(`/api/projects/proj-1/transcripts/${trA}`)) {
        return json({ status: 'current', transcript: makeTranscript(trA, 'cue-a', 'Line A') });
      }
      if (url.endsWith(`/api/projects/proj-1/transcripts/${trB}`)) {
        return json({
          status: 'current',
          transcript: makeTranscript(trB, 'cue-b', 'Line B', 4500),
        });
      }
      return server.fetch(input, init);
    });

    render(<App />);
    const tab = await screen.findByRole('button', { name: 'Transcript' });
    if (tab.getAttribute('aria-pressed') !== 'true') fireEvent.click(tab);
    const list = await screen.findByRole('list', { name: 'Transcripts' });
    fireEvent.click(within(list).getByRole('button', { name: /^ep1\.srt/ }));
    const addA = (await screen.findByRole('button', {
      name: 'Add 1 subtitle',
    })) as HTMLButtonElement;

    // Start deferred apply on transcript A.
    fireEvent.click(addA);
    await waitFor(() => expect(server.pending).toBe(1));

    // Switch to transcript B while A's commit is still in flight.
    fireEvent.click(within(list).getByRole('button', { name: /^ep2\.srt/ }));
    await waitFor(() => expect(screen.getByText(/Line B/i)).toBeTruthy());

    // Transcript B's Add button must not stay disabled by A's pending apply.
    const addB = screen.getByRole('button', { name: 'Add 1 subtitle' });
    expect((addB as HTMLButtonElement).disabled).toBe(false);

    // Late completion of A must not show success notice or Open Subtitles action on B.
    await server.release();
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByText(/1 subtitle added/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Subtitles' })).toBeNull();
  });
});
