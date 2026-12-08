import { afterEach, describe, expect, it, vi } from 'vitest';
import { KatorAgentRpcClient } from '../agent-client.js';
import { DEMO_WORKSPACE_FIXTURE } from './demo-fixture.js';
import { applyServerMediaUrls, type WorkspaceProjectView } from './workspace-store.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('server preview media', () => {
  it('uses signed URLs for playable media and image thumbnails only', () => {
    const view: WorkspaceProjectView = {
      ...DEMO_WORKSPACE_FIXTURE,
      media: [
        ...DEMO_WORKSPACE_FIXTURE.media,
        {
          id: 'm5',
          name: 'title-card.png',
          kind: 'image',
          durationSeconds: 3,
          timebaseNumerator: 1,
          timebaseDenominator: 1,
          status: 'ready',
        },
      ],
      clips: [
        ...DEMO_WORKSPACE_FIXTURE.clips,
        { ...DEMO_WORKSPACE_FIXTURE.clips[0]!, id: 'c9', mediaId: 'm5', label: 'Title card' },
      ],
    };
    const result = applyServerMediaUrls(
      view,
      new Map([
        ['m1', 'http://127.0.0.1:4173/api/projects/p/media/m1?grant=a'],
        ['m5', 'http://127.0.0.1:4173/api/projects/p/media/m5?grant=b'],
      ]),
    );
    const byId = new Map(result.media.map((item) => [item.id, item]));
    expect(byId.get('m1')?.previewUrl).toContain('/media/m1?grant=a');
    expect(byId.get('m1')?.thumbnailUrl).toBeUndefined();
    expect(byId.get('m5')?.previewUrl).toContain('/media/m5?grant=b');
    expect(byId.get('m5')?.thumbnailUrl).toContain('/media/m5?grant=b');
    expect(byId.get('m2')).toEqual(view.media.find((item) => item.id === 'm2'));
    expect(result.clips.find((clip) => clip.id === 'c9')?.thumbnailUrl).toContain('grant=b');
    expect(result.clips.find((clip) => clip.id === 'c1')?.thumbnailUrl).toBeUndefined();
    expect(applyServerMediaUrls(view, new Map())).toBe(view);
  });

  it('requests grants with the bearer token and never puts the token in a URL', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        grants: [
          {
            assetId: 'asset-01',
            path: '/api/projects/proj/media/asset-01?grant=123.abc',
            expiresAt: '2026-12-09T00:00:00.000Z',
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const client = new KatorAgentRpcClient({
      baseUrl: 'http://127.0.0.1:4173',
      capabilityToken: 'secret-token',
    });
    const grants = await client.createMediaGrants('proj');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:4173/api/projects/proj/media-grants',
      expect.objectContaining({
        method: 'POST',
        headers: { authorization: 'Bearer secret-token' },
      }),
    );
    expect(grants).toEqual([
      {
        assetId: 'asset-01',
        url: 'http://127.0.0.1:4173/api/projects/proj/media/asset-01?grant=123.abc',
        expiresAt: '2026-12-09T00:00:00.000Z',
      },
    ]);
    expect(grants[0]!.url).not.toContain('secret-token');
  });
});

describe('loopback server URL alignment', () => {
  it('reaches a loopback server under the page’s loopback name', async () => {
    const { alignLoopbackServerUrl } = await import('../agent-client.js');
    expect(alignLoopbackServerUrl('http://127.0.0.1:4173', 'localhost')).toBe(
      'http://localhost:4173',
    );
    expect(alignLoopbackServerUrl('http://localhost:4173', '127.0.0.1')).toBe(
      'http://127.0.0.1:4173',
    );
    expect(alignLoopbackServerUrl('http://127.0.0.1:4173', '::1')).toBe('http://[::1]:4173');
    expect(alignLoopbackServerUrl('http://127.0.0.1:4173', '127.0.0.1')).toBe(
      'http://127.0.0.1:4173',
    );
    // Non-loopback pages or servers are left alone.
    expect(alignLoopbackServerUrl('http://127.0.0.1:4173', 'example.com')).toBe(
      'http://127.0.0.1:4173',
    );
    expect(alignLoopbackServerUrl('http://192.168.1.5:4173', 'localhost')).toBe(
      'http://192.168.1.5:4173',
    );
    expect(alignLoopbackServerUrl('not a url', 'localhost')).toBe('not a url');
  });
});
