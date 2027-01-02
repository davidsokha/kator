// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditRequest, MediaAssetRecord, ProjectMetadata } from '@kator/contracts';
import {
  MANNEQUIN_PACK_ID,
  createRationalTime,
  parseFilmComposition,
  planMotionSequence,
  validateAndCompileEditBatch,
  validateMotionSequence,
} from '@kator/core';
import { App } from '../App.js';
import type { PreparedMotionSequence } from './motion-sequence-planning.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const BASE_FILM = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-01" src="assets/originals/a.mp4#t=0,2" at="0"></video>
</section>
</body></html>`;

function baseAsset(): MediaAssetRecord {
  return {
    assetId: 'asset-a',
    aliasPath: 'assets/originals/a.mp4',
    locator: '/readonly/a.mp4',
    sha256: 'a'.repeat(64),
    duration: f(300),
    codec: 'h264',
    width: 1920,
    height: 1080,
    readOnly: true,
  };
}

function metadataFor(revision: string, assets: MediaAssetRecord[]): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-1',
    name: 'Motion UI',
    defaultTimebase: TB,
    activeRevision: revision,
    locks: [],
    assets,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function setupServer() {
  let revision = 1;
  const rev = () => `rev-${String(revision).padStart(4, '0')}`;
  let metadata = metadataFor(rev(), [baseAsset()]);
  let html = BASE_FILM;
  let prepareCount = 0;
  let lastPictureClipId: string | null = null;
  const prepareRequests: Record<string, unknown>[] = [];
  const commandRequests: EditRequest[] = [];
  const preparedCommands: EditRequest['commands'][] = [];

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/__kator-dev-server/connection.json')) {
      return json({ serverUrl: 'http://127.0.0.1:4173', projectId: 'proj-1', token: 't' });
    }
    if (url.endsWith('/api/library')) {
      return json({ projectId: 'proj-1', projectPath: '/p/one', projectsDir: '/p', projects: [] });
    }
    if (url.endsWith('/api/projects/proj-1') && (init?.method ?? 'GET') === 'GET') {
      return json({
        metadata,
        document: parseFilmComposition(html, TB),
        templateProps: {},
        checkpoints: [],
        proposals: [],
        sessions: [],
        availableProviders: [],
        unreconciledJournals: [],
      });
    }
    if (url.endsWith('/api/projects/proj-1/motion-sequence/prepare')) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      prepareRequests.push(body);
      if (body['baseRevision'] !== metadata.activeRevision) {
        return json({ error: 'STALE_REVISION', message: 'The project changed; try again' }, 409);
      }
      prepareCount += 1;
      const sequenceId = String(body['sequenceId']);
      const sequence = validateMotionSequence({
        packId: MANNEQUIN_PACK_ID,
        moves: body['moves'],
      });
      const plan = planMotionSequence(sequence, TB);
      const hex = prepareCount.toString(16).padStart(2, '0').repeat(32);
      const mediaId = `motion-${hex}`;
      const clipId = `motion-${sequenceId}-${hex.slice(0, 12)}-picture`;
      const commands: EditRequest['commands'] = [
        ...(lastPictureClipId ? [{ kind: 'removeClip' as const, clipId: lastPictureClipId }] : []),
        {
          kind: 'insertClip',
          clipId,
          mediaId,
          trackId: typeof body['trackId'] === 'string' ? body['trackId'] : 'v1',
          at: createRationalTime(String(Math.round(Number(body['atSeconds']) * 30)), 30, 1),
          sourceIn: f(0),
          sourceOut: f(plan.frameCount),
          motion: { sequenceId, sequence },
        },
      ];
      lastPictureClipId = clipId;
      revision += 1;
      const motionAsset: MediaAssetRecord = {
        assetId: mediaId,
        aliasPath: `assets/originals/${mediaId}.mp4`,
        locator: `/cache/${mediaId}.mp4`,
        sha256: hex,
        duration: f(plan.frameCount),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
        displayName: 'Mannequin motion',
      };
      metadata = metadataFor(rev(), [...metadata.assets, motionAsset]);
      const prepared: PreparedMotionSequence = {
        sequenceId,
        mediaId,
        frameCount: plan.frameCount,
        durationSeconds: plan.frameCount / 30,
        width: 1920,
        height: 1080,
        clipIds: {
          picture: clipId,
          hudBase: `${clipId}-hud-base`,
          hudActive: [],
          sfx: [],
        },
        commands,
        media: {
          result: { metadata, document: parseFilmComposition(html, TB) },
          importedIds: [mediaId],
          existingIds: [],
          relinkedIds: [],
        },
      };
      preparedCommands.push(commands);
      return json(prepared);
    }
    if (url.endsWith('/api/projects/proj-1/commands')) {
      const req = JSON.parse(String(init?.body)) as EditRequest;
      commandRequests.push(req);
      const compiled = validateAndCompileEditBatch({
        html,
        metadata,
        currentRevision: metadata.activeRevision,
        request: req,
      });
      revision += 1;
      metadata = { ...metadata, activeRevision: rev() };
      html = compiled.nextHtml;
      return json({
        revisionId: rev(),
        metadata,
        document: parseFilmComposition(html, TB),
        filmHtml: html,
      });
    }
    if (url.endsWith('/media-grants')) return json({ grants: [] });
    if (/\/ui-clients$/.test(url)) return json({});
    if (/\/ui-clients\/[^/]+\/commands$/.test(url)) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return json({ commands: [] });
    }
    return json({}, 404);
  });

  return { prepareRequests, commandRequests, preparedCommands };
}

beforeEach(() => {
  Element.prototype.getAnimations ??= () => [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('manual motion sequence editor', () => {
  it('adds from the toolbar and updates from the Inspector through the shared human edit path', async () => {
    const server = setupServer();
    render(<App />);

    const addTrigger = await screen.findByRole('button', { name: 'Add motion sequence' });
    fireEvent.click(addTrigger);
    const addSubmit = await screen.findByRole('button', { name: 'Add at playhead' });
    fireEvent.click(addSubmit);

    await waitFor(() => expect(server.prepareRequests).toHaveLength(1));
    expect(server.prepareRequests[0]).toMatchObject({
      baseRevision: 'rev-0001',
      sequenceId: 'motion-1',
      atSeconds: 0,
      moves: [{ moveId: 'jab', speed: 1, pauseAfterMs: 0 }],
    });
    await waitFor(() => expect(server.commandRequests).toHaveLength(1));
    expect(server.commandRequests[0]?.baseRevision).toBe('rev-0002');
    expect(server.commandRequests[0]?.commands).toEqual(server.preparedCommands[0]);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Add at playhead' })).toBeNull(),
    );
    expect(await screen.findByRole('button', { name: /^Mannequin motion/ })).toBeTruthy();
    const update = await screen.findByRole('button', { name: 'Update motion sequence' });

    fireEvent.click(screen.getByRole('button', { name: 'Add move' }));
    fireEvent.click(update);
    await waitFor(() => expect(server.prepareRequests).toHaveLength(2));
    expect(server.prepareRequests[1]).toMatchObject({
      baseRevision: 'rev-0003',
      sequenceId: 'motion-1',
      atSeconds: 0,
      trackId: 'v1',
      moves: [
        { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
        { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
      ],
    });
    await waitFor(() => expect(server.commandRequests).toHaveLength(2));
    expect(server.commandRequests[1]?.baseRevision).toBe('rev-0004');
    expect(server.commandRequests[1]?.commands).toEqual(server.preparedCommands[1]);
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /^Mannequin motion/ })).toHaveLength(1),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Update motion sequence' })).toHaveProperty(
        'disabled',
        false,
      ),
    );
  });
});
