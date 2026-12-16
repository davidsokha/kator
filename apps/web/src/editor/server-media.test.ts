import { afterEach, describe, expect, it, vi } from 'vitest';
import { KatorAgentRpcClient } from '../agent-client.js';
import { DEMO_WORKSPACE_FIXTURE } from './demo-fixture.js';
import { filmstripSpriteUrl } from './filmstrip.js';
import {
  applyServerMediaUrls,
  markUnavailableMedia,
  serverMediaRouteUrl,
  type WorkspaceProjectView,
} from './workspace-store.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('server preview media', () => {
  it('uses signed URLs for playback and the server frame routes for thumbnails', () => {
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
        ['m4', 'http://127.0.0.1:4173/api/projects/p/media/m4?grant=c'],
        ['m5', 'http://127.0.0.1:4173/api/projects/p/media/m5?grant=b'],
      ]),
    );
    const byId = new Map(result.media.map((item) => [item.id, item]));
    expect(byId.get('m1')?.previewUrl).toBe(
      'http://127.0.0.1:4173/api/projects/p/media/m1?grant=a',
    );
    expect(byId.get('m1')?.thumbnailUrl).toBe(
      'http://127.0.0.1:4173/api/projects/p/media/m1/thumbnail?grant=a',
    );
    expect(byId.get('m1')?.filmstripUrl).toBe(
      'http://127.0.0.1:4173/api/projects/p/media/m1/filmstrip?grant=a',
    );
    // Photos get the small server thumbnail, not the full-size original, and no filmstrip.
    expect(byId.get('m5')?.previewUrl).toContain('/media/m5?grant=b');
    expect(byId.get('m5')?.thumbnailUrl).toBe(
      'http://127.0.0.1:4173/api/projects/p/media/m5/thumbnail?grant=b',
    );
    expect(byId.get('m5')?.filmstripUrl).toBeUndefined();
    // Audio has neither.
    expect(byId.get('m4')?.thumbnailUrl).toBeUndefined();
    expect(byId.get('m4')?.filmstripUrl).toBeUndefined();
    expect(byId.get('m2')).toEqual(view.media.find((item) => item.id === 'm2'));
    expect(result.clips.find((clip) => clip.id === 'c9')?.thumbnailUrl).toContain(
      '/media/m5/thumbnail?grant=b',
    );
    expect(result.clips.find((clip) => clip.id === 'c1')?.thumbnailUrl).toContain(
      '/media/m1/thumbnail?grant=a',
    );
    expect(applyServerMediaUrls(view, new Map())).toBe(view);
  });

  it('marks media the server cannot find, and every clip using it, as missing', () => {
    const served = applyServerMediaUrls(
      DEMO_WORKSPACE_FIXTURE,
      new Map([
        ['m1', 'http://127.0.0.1:4173/api/projects/p/media/m1?grant=a'],
        ['m2', 'http://127.0.0.1:4173/api/projects/p/media/m2?grant=b'],
      ]),
    );
    const result = markUnavailableMedia(served, new Set(['m1']));
    const m1 = result.media.find((item) => item.id === 'm1');
    expect(m1?.status).toBe('missing');
    expect(m1?.thumbnailUrl).toBeUndefined();
    expect(m1?.filmstripUrl).toBeUndefined();
    expect(result.media.find((item) => item.id === 'm2')).toEqual(
      served.media.find((item) => item.id === 'm2'),
    );
    const m1Clips = result.clips.filter((clip) => clip.mediaId === 'm1');
    expect(m1Clips.length).toBeGreaterThan(0);
    for (const clip of m1Clips) {
      expect(clip.missing).toBe(true);
      expect(clip.thumbnailUrl).toBeUndefined();
    }
    for (const clip of result.clips.filter((c) => c.mediaId !== 'm1')) {
      expect(clip.missing).toBe(served.clips.find((c) => c.id === clip.id)?.missing);
    }
    expect(markUnavailableMedia(served, new Set())).toBe(served);
  });

  it('keeps the original as an image thumbnail for URLs without server frame routes', () => {
    const result = applyServerMediaUrls(
      DEMO_WORKSPACE_FIXTURE,
      new Map([['m1', '/__kator-dev-media/files/a.mp4']]),
    );
    const m1 = result.media.find((item) => item.id === 'm1');
    expect(m1?.previewUrl).toBe('/__kator-dev-media/files/a.mp4');
    expect(m1?.filmstripUrl).toBe(DEMO_WORKSPACE_FIXTURE.media[0]?.filmstripUrl);
  });

  it('builds sprite URLs that keep the grant', () => {
    expect(
      filmstripSpriteUrl('http://127.0.0.1:4173/api/projects/p/media/m1/filmstrip?grant=a', 12),
    ).toBe('http://127.0.0.1:4173/api/projects/p/media/m1/filmstrip?grant=a&frames=12');
    expect(filmstripSpriteUrl('/__kator-dev-media/filmstrip/a.mp4.jpg', 3)).toBe(
      '/__kator-dev-media/filmstrip/a.mp4.jpg?frames=3',
    );
    expect(
      serverMediaRouteUrl('http://127.0.0.1:4173/api/projects/p/media/m1?grant=a', 'thumbnail'),
    ).toBe('http://127.0.0.1:4173/api/projects/p/media/m1/thumbnail?grant=a');
    expect(serverMediaRouteUrl('/__kator-dev-media/files/a.mp4', 'thumbnail')).toBeNull();
  });

  it('requests grants with the bearer token and never puts the token in a URL', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        grants: [
          {
            assetId: 'asset-01',
            path: '/api/projects/proj/media/asset-01?grant=123.abc',
            expiresAt: '2026-12-09T00:00:00.000Z',
            available: true,
          },
          {
            assetId: 'asset-02',
            path: '/api/projects/proj/media/asset-02?grant=456.def',
            expiresAt: '2026-12-09T00:00:00.000Z',
            available: false,
          },
          // A server that does not report availability.
          {
            assetId: 'asset-03',
            path: '/api/projects/proj/media/asset-03?grant=789.abc',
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
        available: true,
      },
      {
        assetId: 'asset-02',
        url: 'http://127.0.0.1:4173/api/projects/proj/media/asset-02?grant=456.def',
        expiresAt: '2026-12-09T00:00:00.000Z',
        available: false,
      },
      {
        assetId: 'asset-03',
        url: 'http://127.0.0.1:4173/api/projects/proj/media/asset-03?grant=789.abc',
        expiresAt: '2026-12-09T00:00:00.000Z',
        available: true,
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

describe('loopback server URL validation', () => {
  it('accepts only a loopback origin for the capability token', async () => {
    const { validateLoopbackServerUrl } = await import('../agent-client.js');
    expect(validateLoopbackServerUrl('http://127.0.0.1:4173', '127.0.0.1')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:4173',
    });
    expect(validateLoopbackServerUrl('http://localhost:4173', '127.0.0.1')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:4173',
    });
    expect(validateLoopbackServerUrl('https://evil.example:4173').ok).toBe(false);
    expect(validateLoopbackServerUrl('http://192.168.1.5:4173').ok).toBe(false);
    expect(validateLoopbackServerUrl('file:///tmp/connection.json').ok).toBe(false);
    expect(validateLoopbackServerUrl('   ').ok).toBe(false);
  });
});
