import { execFileSync } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { TITLE_FONTS, createRationalTime } from '@kator/core';
import type { AgentMediaToolsHost } from '../agent/agent-media-tools.js';
import { ScopedProjectToolRouter } from '../agent/tool-router.js';
import {
  createDefaultServerConfig,
  ProjectManager,
  SessionManager,
  startLocalServer,
} from '../index.js';
import { LocalModelManager } from '../local-models.js';
import { buildCompositionRenderPlan, renderComposition } from '../media-export.js';
import { canDownload } from '../model-download.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { clipBrowserPackage, clipBrowserSources } from './clip-browser.js';
import { pageFontScript } from './clip-fonts.js';
import { withClipPage } from './clip-page.js';
import { inkKitScript } from './ink-kit.js';
import { sceneKitScript } from './scene-kit.js';
import { sculptKitScript } from './sculpt-kit.js';
import {
  BOARD_EXAMPLE,
  INK_EXAMPLE,
  SCENE_EXAMPLE,
  SCULPT_EXAMPLE,
} from '../agent/video-production-guide.js';
import {
  clipPreviewFile,
  GeneratedClipMaker,
  keptGeneratedClip,
  MAX_CLIP_PAGE_BYTES,
  type ClipPreviewObserver,
} from './generated-clips.js';
import { HARD_GLOW_NOTE } from './hard-glow.js';

/**
 * These need a Chrome that the system lets use its sandbox: one named by KATOR_CLIP_BROWSER, or
 * Kator's own package, installed for the test as a user would (Windows in CI).
 */
const DOWNLOAD = process.env['KATOR_TEST_CLIP_BROWSER'] === 'download';
const BROWSER = process.env['KATOR_CLIP_BROWSER'];
const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const clean of cleanups.splice(0).reverse()) clean();
});

const f = (frames: number) => createRationalTime(String(frames), 30, 1);

function project(maker?: GeneratedClipMaker, assets: ProjectMetadata['assets'] = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-clips-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const pm = ProjectManager.initialize({
    projectDir: path.join(root, 'Clips.kator'),
    runtimeDir: path.join(root, 'runtime'),
    metadata: {
      schemaVersion: 1,
      projectId: 'proj-clips',
      name: 'Clips',
      defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
      activeRevision: 'rev-0001',
      locks: [],
      assets,
    },
    initialFilmHtml:
      '<!doctype html><html><head><meta name="viewport" content="width=320, height=180"></head><body>\n<section id="v1"></section>\n</body></html>',
  });
  cleanups.push(() => pm.close());
  if (maker) cleanups.push(() => maker.close());
  const router = new ScopedProjectToolRouter(pm, undefined, {
    generatedClips: maker,
  } as unknown as AgentMediaToolsHost);
  const run = async (toolName: string, args: Record<string, unknown>, signal?: AbortSignal) =>
    (await router.execute({ sessionId: 's', toolName, args, permissionApproved: true, signal }))
      .result as Record<string, unknown>;
  return { root, pm, router, run };
}

/** Decodes a video once into packed rgb24 frames so multi-region checks avoid repeated FFmpeg spawns. */
function decodeRgbFrames(file: string): Buffer {
  return execFileSync(
    resolveRuntimeTool('ffmpeg'),
    ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    { maxBuffer: 16 * 1024 * 1024 },
  );
}

/** Average colour of a cropped region of one decoded rgb24 frame. */
function averageBoxColour(
  frames: Buffer,
  width: number,
  height: number,
  frame: number,
  cropW: number,
  cropH: number,
  x0: number,
  y0: number,
): [number, number, number] {
  const frameBytes = width * height * 3;
  const base = frame * frameBytes;
  if (base + frameBytes > frames.length) {
    throw new Error(`Decoded video missing frame ${String(frame)}`);
  }
  const stride = width * 3;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let y = y0; y < y0 + cropH; y += 1) {
    let idx = base + y * stride + x0 * 3;
    for (let x = 0; x < cropW; x += 1) {
      sr += frames[idx]!;
      sg += frames[idx + 1]!;
      sb += frames[idx + 2]!;
      idx += 3;
    }
  }
  const pixels = cropW * cropH;
  return [Math.round(sr / pixels), Math.round(sg / pixels), Math.round(sb / pixels)];
}

describe('the browser package', () => {
  it.each(['win32', 'linux'] as const)('is pinned file by file on %s', (platform) => {
    const pkg = clipBrowserPackage(platform, 'x64')!;
    const sources = clipBrowserSources(platform, 'x64');
    expect(canDownload(pkg, { 'clip-browser': sources })).toBe(true);
    for (const source of Object.values(sources)) {
      expect(source).toMatchObject({
        archive: expect.stringMatching(
          /^https:\/\/storage\.googleapis\.com\/chrome-for-testing-public\//,
        ) as string,
      });
    }
    expect(pkg.artifacts.every((file) => /^[a-f0-9]{64}$/.test(file.sha256))).toBe(true);
  });

  it('is not offered where Kator has no pinned browser', () => {
    expect(clipBrowserPackage('darwin', 'arm64')).toBeNull();
    expect(clipBrowserPackage('win32', 'arm64')).toBeNull();
  });
});

describe('the fonts of a page', () => {
  it('are only those it names, however it writes them', () => {
    const families = (html: string) => {
      const script = pageFontScript(html);
      if (!script) return [];
      const list = JSON.parse(/ of (\[.*\])\) \{\n/.exec(script)![1]!) as string[][];
      return list.map(([family, weight]) => `${family!} ${weight!}`);
    };
    expect(families('<p style="font-family: sans-serif">International printer</p>')).toEqual([]);
    expect(families('<style>p{font:800 40px inter}</style>')).toEqual([
      'Inter 400',
      'Inter 600',
      'Inter 800',
    ]);
    expect(families('<style>p{font-family:"Noto Sans\n Khmer"}</style>')).toEqual([
      'Noto Sans Khmer 400',
      'Noto Sans Khmer 700',
    ]);
  });
});

describe('the scene kit', () => {
  it('is added only to a page that calls it, and is valid script', () => {
    expect(sceneKitScript('<p>A first-aid kit. Small</p>')).toBeNull();
    expect(sceneKitScript('<script>window.seek = (t) => {}</script>')).toBeNull();
    const script = sceneKitScript('<script>kit.scene((t) => {})</script>')!;
    expect(() => new Function(script)).not.toThrow();
    expect(sculptKitScript('<script>kit.scene((t) => {})</script>')).toBeNull();
    expect(() => new Function(sculptKitScript(SCULPT_EXAMPLE)!)).not.toThrow();
    expect(inkKitScript(SCULPT_EXAMPLE)).toBeNull();
    expect(() => new Function(inkKitScript(INK_EXAMPLE)!)).not.toThrow();
  });
});

it('delivers the first scene and completed clips of a running turn only to its bound window', async () => {
  const maker = new GeneratedClipMaker(undefined);
  const { pm } = project(maker);
  let markStillReady!: () => void;
  const stillReady = new Promise<void>((resolve) => (markStillReady = resolve));
  let finishRender!: () => void;
  const renderDone = new Promise<void>((resolve) => (finishRender = resolve));
  let lateObserver: ClipPreviewObserver | undefined;
  const opening = {
    mediaId: `made-${'a'.repeat(64)}`,
    name: 'Opening scene',
    seconds: 2,
    sourceOutTicks: '60',
    width: 320,
    height: 180,
  };
  const closing = { ...opening, mediaId: `made-${'b'.repeat(64)}`, name: 'Closing scene' };
  const generatedDir = path.join(pm.madeMediaDir, 'generated-clips');
  fs.mkdirSync(generatedDir, { recursive: true });
  fs.writeFileSync(path.join(generatedDir, `${opening.mediaId.slice(5)}.mp4`), 'opening-frame');
  fs.writeFileSync(path.join(generatedDir, `${closing.mediaId.slice(5)}.mp4`), 'closing-frame');
  vi.spyOn(maker, 'make').mockImplementation(async ({ observer, request }) => {
    lateObserver = observer;
    observer?.onStill(request.name, Buffer.from('opening-frame'));
    observer?.onStill('Later scene', Buffer.from('later-frame'));
    observer?.onReady(opening);
    observer?.onProgress('Outro', 0.36);
    markStillReady();
    await renderDone;
    return { status: 'running', jobId: 'clip', percent: 36, note: 'Still drawing' };
  });
  const sessions = new SessionManager(pm, {
    autoApprovePermissions: true,
    adapters: [
      {
        kind: 'mock',
        async runTurn(ctx) {
          await ctx.requestPermission('make_clip', 'Render a scene', 'propose');
          await ctx.callTool('make_clip', {
            name: 'Opening scene',
            html: '<p>Opening</p>',
            seconds: 2,
          });
          return {
            threadId: ctx.threadId,
            message: 'Done',
            usage: {
              available: false,
              inputTokens: null,
              outputTokens: null,
              estimatedCostUsd: null,
              latencyMs: null,
            },
          };
        },
      },
    ],
  });
  const token = 'clip-test-token';
  const server = await startLocalServer(createDefaultServerConfig(0, token), {
    projectManager: pm,
    sessionManager: sessions,
  });
  sessions.setMediaToolsHost({ generatedClips: maker } as AgentMediaToolsHost);
  const { sessionId } = sessions.startSession({
    provider: 'mock',
    model: 'mock-default',
    prompt: 'Make an opening scene',
    consentGranted: true,
    uiClientId: 'window-one',
  });
  const url = `${server.url}/api/projects/proj-clips/sessions/${sessionId}`;
  const get = (suffix: string) =>
    fetch(url + suffix, { headers: { authorization: `Bearer ${token}` } });
  const clipGrant = `/rendered-clips/${opening.mediaId}/grant`;
  let playbackUrl = '';
  try {
    await Promise.race([
      stillReady,
      sessions.waitForSessionSettled(sessionId).then((session) => {
        throw new Error(session.errorMessage ?? 'Turn ended before generating a scene');
      }),
    ]);
    const poll = await (await get('?clientId=window-one')).json();
    expect(poll).toMatchObject({
      session: { status: 'running' },
      sceneStillReady: true,
      sceneProgress: { name: 'Outro', fraction: 0.36 },
      renderedClips: [{ mediaId: opening.mediaId, name: opening.name, seconds: 2 }],
    });
    lateObserver?.onReady(opening);
    lateObserver?.onReady(closing);
    const nextPoll = await (await get('?clientId=window-one')).json();
    expect(nextPoll.renderedClips).toEqual([
      { mediaId: opening.mediaId, name: opening.name, seconds: 2 },
      { mediaId: closing.mediaId, name: closing.name, seconds: 2 },
    ]);
    expect(JSON.stringify(poll)).not.toContain(Buffer.from('opening-frame').toString('base64'));
    expect(await (await get('/scene-still?clientId=window-one')).json()).toEqual({
      name: 'Opening scene',
      pngBase64: Buffer.from('opening-frame').toString('base64'),
    });
    expect((await get('/scene-still?clientId=window-two')).status).toBe(404);
    const otherPoll = await (await get('?clientId=window-two')).json();
    expect(otherPoll).not.toHaveProperty('sceneStillReady');
    expect(otherPoll).not.toHaveProperty('renderedClips');
    expect((await fetch(url + '/scene-still?clientId=window-one')).status).toBe(401);
    expect((await get(`${clipGrant}?clientId=window-two`)).status).toBe(404);
    const grant = await get(`${clipGrant}?clientId=window-one`);
    expect(grant.status).toBe(200);
    playbackUrl = new URL(((await grant.json()) as { path: string }).path, server.url).href;
    const range = await fetch(playbackUrl, { headers: { range: 'bytes=0-6' } });
    expect(range.status).toBe(206);
    expect(range.headers.get('content-type')).toBe('video/mp4');
    expect(await range.text()).toBe('opening');
    expect((await fetch(playbackUrl.replace(opening.mediaId, closing.mediaId))).status).toBe(401);
    expect((await fetch(playbackUrl.replace('window-one', 'window-two'))).status).toBe(401);
    expect(pm.readState().metadata.activeRevision).toBe('rev-0001');
  } finally {
    finishRender();
    await sessions.waitForSessionSettled(sessionId);
    try {
      if (playbackUrl) expect((await fetch(playbackUrl)).status).toBe(401);
      lateObserver?.onStill('Late scene', Buffer.from('late-frame'));
      lateObserver?.onReady(closing);
      expect(await (await get('?clientId=window-one')).json()).not.toHaveProperty('renderedClips');
      expect((await get('/scene-still?clientId=window-one')).status).toBe(404);
    } finally {
      await server.close();
    }
  }
});

describe('make_clip without a browser', () => {
  const args = { html: '<p>Hi</p>', name: 'Hi', seconds: 1 };

  it('says what to install, and needs the session permission', async () => {
    vi.stubEnv('KATOR_CLIP_BROWSER', '');
    const models = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-models-'));
    cleanups.push(() => fs.rmSync(models, { recursive: true, force: true }));
    const events: unknown[] = [];
    const { router, run, pm } = project(
      new GeneratedClipMaker(new LocalModelManager({ modelsDir: models }), undefined, (event) =>
        events.push(event),
      ),
    );
    await expect(run('make_clip', args)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect(events).toEqual([
      {
        type: 'local_ai.task.failed',
        taskKind: 'generated_clip',
        modelId: 'clip-browser',
        outcome: 'failure',
        localTaskErrorCode: 'CLIP_BROWSER_UNAVAILABLE',
        durationMs: 0,
      },
    ]);
    await expect(
      router.execute({ sessionId: 's', toolName: 'make_clip', args }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(fs.existsSync(path.join(pm.madeMediaDir, 'generated-clips'))).toBe(false);
  });

  it.each([
    { ...args, html: '' },
    { ...args, html: 'x'.repeat(MAX_CLIP_PAGE_BYTES + 1) },
    { ...args, seconds: 31 },
    { ...args, seconds: Number.NaN },
    { ...args, name: ' \n ' },
  ])('refuses request %#', async (bad) => {
    const { run } = project(new GeneratedClipMaker(undefined));
    await expect(run('make_clip', bad)).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION' });
  });

  it('refuses a clip that was not made here, and one that changed', async () => {
    const { run, pm } = project();
    const id = `made-${'a'.repeat(64)}`;
    const insert = {
      summary: 'x',
      commands: [{ kind: 'insertClip', clipId: 'c', mediaId: id, trackId: 'v1' }].map(
        (command) => ({ ...command, at: f(0), sourceIn: f(0), sourceOut: f(5) }),
      ),
    };
    await expect(run('propose_revision', insert)).rejects.toMatchObject({ code: 'MISSING_ASSET' });
    const dir = path.join(pm.madeMediaDir, 'generated-clips');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${'a'.repeat(64)}.mp4`), 'not a video');
    await expect(run('propose_revision', insert)).rejects.toMatchObject({ code: 'MISSING_ASSET' });
    for (const mediaId of ['made-../../x', 'asset-1', id, 7]) {
      await expect(run('get_clip_page', { mediaId })).rejects.toMatchObject({
        code: 'MISSING_ASSET',
      });
    }
  });
});

describe.skipIf(!BROWSER && !DOWNLOAD)('make_clip in the sandboxed browser', () => {
  const box = { executable: BROWSER ?? '', width: 320, height: 180, scale: 1 };
  let models = '';

  beforeAll(async () => {
    if (BROWSER) return;
    models = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-clip-models-'));
    const manager = new LocalModelManager({ modelsDir: models });
    await manager.installDownload('clip-browser', true);
    box.executable = (await new GeneratedClipMaker(manager).browser())!;
    expect(box.executable).toBeTruthy();
    process.env['KATOR_CLIP_BROWSER'] = box.executable;
  }, 180_000);

  afterAll(() => {
    if (!models) return;
    delete process.env['KATOR_CLIP_BROWSER'];
    fs.rmSync(models, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('draws every frame at its own time and joins the project with the edit', async () => {
    const picture = path.join(os.tmpdir(), `kator-clip-${String(process.pid)}.png`);
    cleanups.push(() => fs.rmSync(picture, { force: true }));
    execFileSync(resolveRuntimeTool('ffmpeg'), [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=16x16', '-frames:v', '1'],
      picture,
    ]);
    const { run, pm } = project(new GeneratedClipMaker(undefined), [
      {
        ...{ assetId: 'logo', aliasPath: 'assets/originals/logo.png', locator: picture },
        ...{ sha256: 'x', duration: f(90), codec: 'png', width: 16, height: 16, readOnly: true },
      },
    ]);
    // Four bands, each brightening with time in its own way, and a project picture.
    const html = `<!doctype html><style>
      body{margin:0;background:#000} div{position:absolute;width:64px;height:180px}
      @keyframes up{from{background:#000}to{background:#fff}}
      #a{left:0;animation:up 1s linear both} #b{left:64px} #c{left:128px} #d{left:192px}
      img{position:absolute;left:256px;width:64px;height:180px}</style>
      <div id=a></div><div id=b></div><div id=c></div><div id=d></div>
      <img src="kator-media:logo">
      <script>
        const grey=(id,t)=>{const v=Math.round(255*Math.min(1,t));document.getElementById(id).style.background='rgb('+v+','+v+','+v+')'};
        const loop=(ms)=>{grey('b',ms/1000);requestAnimationFrame(loop)};requestAnimationFrame(loop);
        const from=Date.now();setInterval(()=>grey('c',(Date.now()-from)/1000),10);
        window.seek=(s)=>grey('d',s);
      </script>`;
    const made = await run('make_clip', { html, name: 'Four  greys', seconds: 1 });
    expect(made).toMatchObject({ status: 'completed', sourceOutTicks: '30', width: 320 });
    expect(made).not.toHaveProperty('notes');
    const mediaId = String(made['mediaId']);
    const file = path.join(pm.madeMediaDir, 'generated-clips', `${mediaId.slice(5)}.mp4`);
    const frames = decodeRgbFrames(file);
    for (const frame of [0, 6, 15, 24]) {
      for (const left of [0, 64, 128, 192]) {
        const [r] = averageBoxColour(frames, 320, 180, frame, 40, 160, left + 12, 10);
        // CSS colours change in the same steps; timers run every 10 ms.
        expect(Math.abs(r - (255 * frame) / 30), `${String(frame)}/${String(left)}`).toBeLessThan(
          6,
        );
      }
    }
    const [r, g, b] = averageBoxColour(frames, 320, 180, 10, 40, 160, 268, 10);
    expect(b > 230 && r < 20 && g < 20).toBe(true);

    // The page comes back as written, without the picture's data.
    expect(await run('get_clip_page', { mediaId })).toEqual({ mediaId, html });
    // The same page gives the same clip.
    expect(await run('make_clip', { html, name: 'Again', seconds: 1 })).toMatchObject({ mediaId });

    const proposal = await run('propose_revision', {
      summary: 'Add it',
      commands: [
        {
          ...{ kind: 'insertClip', clipId: 'greys', mediaId, trackId: 'v1' },
          ...{ at: f(0), sourceIn: f(0), sourceOut: f(30) },
        },
      ],
    });
    expect(proposal['status'], JSON.stringify(proposal['diff'])).toBe('reviewable');
    expect(pm.readState().metadata.assets).toHaveLength(1);
    await pm.approveProposal(String(proposal['proposalId']), 'rev-0001');
    expect(pm.readState().metadata.assets[1]).toMatchObject({
      ...{ assetId: mediaId, locator: file, displayName: 'Again', width: 320, hasAudio: false },
    });
  }, 60_000);

  it('gives the page no network, files, windows or environment', async () => {
    let hits = 0;
    const server = http.createServer((_req, res) => {
      hits += 1;
      res.setHeader('access-control-allow-origin', '*');
      res.end('x');
    });
    server.on('upgrade', (_req, socket) => {
      hits += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => server.close());
    const { port } = server.address() as AddressInfo;
    const local = `127.0.0.1:${String(port)}`;
    // WebRTC would ask a STUN server over UDP, past any proxy.
    const udp = dgram.createSocket('udp4', () => (hits += 1));
    await new Promise<void>((resolve) => udp.bind(port, '127.0.0.1', resolve));
    cleanups.push(() => udp.close());
    const html = `<body style="margin:0;background:#0f0"><iframe src="http://${local}/frame"></iframe>
      <img src="http://${local}/img"><img src="file:///etc/hostname" onload="bad('file')">
      <link rel=stylesheet href="http://${local}/css"><script src="http://${local}/js"></script><script>
      const bad=(what)=>{document.body.style.background='#f00';console.error('REACHED '+what)};
      const urls=['http://${local}/','http://localhost:${local.split(':')[1]}/','https://example.com/','file:///etc/hostname'];
      window.seek=async()=>{
        for(const u of urls){try{await fetch(u,{mode:'no-cors'});bad(u)}catch{}}
        await new Promise((done)=>{const w=new WebSocket('ws://${local}');w.onopen=()=>{bad('ws');done()};w.onerror=done});
        try{const w=window.open('http://${local}/popup');if(w)w.location='http://${local}/popup2'}catch{}
        navigator.sendBeacon('http://${local}/beacon','x');
        try{const p=new RTCPeerConnection({iceServers:[{urls:'stun:${local}'}]});p.createDataChannel('x');await p.setLocalDescription()}catch(e){console.error('no webrtc '+e)}
      };</script>`;
    const result = await withClipPage({ ...box, html }, async (page) => {
      const png = await page.frame(0);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return { png, messages: page.messages() };
    });
    expect(hits).toBe(0);
    expect(result.messages.join('\n')).not.toContain('REACHED');
    expect(result.messages.length).toBeGreaterThan(0);
  }, 30_000);

  it('ends a page that never finishes, and reports one that fails', async () => {
    const { run } = project(new GeneratedClipMaker(undefined));
    const broken = '<script>window.seek=()=>{throw new Error("no such thing")}</script>';
    await expect(run('make_clip', { html: broken, name: 'x', seconds: 1 })).rejects.toThrow(
      /no such thing/,
    );
    expect(
      await run('make_clip', {
        ...{ html: '<p>Still</p><script>nope()</script>', name: 'x', seconds: 0.2 },
      }),
    ).toMatchObject({
      notes: ['Nothing moves: every frame is the same', expect.stringContaining('nope') as string],
    });

    const before = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('kator-clip-'));
    const stop = new AbortController();
    const endless = run(
      'make_clip',
      { html: '<script>window.seek=()=>{for(;;);}</script>', name: 'x', seconds: 1 },
      stop.signal,
    );
    setTimeout(() => stop.abort(), 1500);
    await expect(endless).rejects.toMatchObject({ statusCode: 409 });
    await vi.waitFor(
      () => {
        const now = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('kator-clip-'));
        expect(now.filter((name) => !before.includes(name))).toEqual([]);
      },
      { timeout: 5000 },
    );
    // The next clip is not held up.
    expect(await run('make_clip', { html: '<p>ok', name: 'ok', seconds: 0.1 })).toMatchObject({
      status: 'completed',
    });
  }, 40_000);

  it('draws words with the fonts of titles, also on a canvas and in Khmer', async () => {
    const widthOf = (key: keyof typeof TITLE_FONTS, text: string) =>
      [...text].reduce(
        (sum, char) => sum + 100 * TITLE_FONTS[key]!.advance(char.codePointAt(0)!),
        0,
      );
    // Letters without kerning between them, and two Khmer consonants. Linux rounds each of them
    // to whole pixels.
    const cases = [
      ['800 100px Inter', 'nnnn', widthOf('sans-heavy', 'nnnn')],
      ['400 100px Inter', 'nnnn', widthOf('sans-regular', 'nnnn')],
      ['700 100px "Noto Serif"', 'nnnn', widthOf('serif-bold', 'nnnn')],
      ['400 100px Anton', 'nnnn', widthOf('display', 'nnnn')],
      ['400 100px "Playfair Display"', 'nnnn', widthOf('editorial', 'nnnn')],
      ['italic 400 100px "Playfair Display"', 'nnnn', widthOf('editorial-italic', 'nnnn')],
      ['700 100px Inter, "Noto Sans Khmer"', 'កខ', widthOf('khmer-sans-bold', 'កខ')],
      ['400 100px "Noto Serif Khmer"', 'កខ', widthOf('khmer-serif-regular', 'កខ')],
    ] as const;
    const html = `<body></body><script>
      const pen = document.createElement('canvas').getContext('2d');
      for (const [font, text, wanted] of ${JSON.stringify(cases)}) {
        pen.font = font;
        const line = document.createElement('span');
        line.style.font = font;
        line.textContent = text;
        document.body.append(line);
        const got = [pen.measureText(text).width, line.getBoundingClientRect().width];
        if (got.some((width) => Math.abs(width - wanted) > 3)) console.error(font, wanted, ...got);
      }
    </script>`;
    const measure = (fontScript: string | null) =>
      withClipPage({ ...box, html, scripts: fontScript ? [fontScript] : [] }, async (page) => {
        await page.frame(0);
        return page.messages();
      });
    expect(await measure(pageFontScript(html))).toEqual([]);
    expect(await measure(null)).not.toEqual([]);
    // The page an agent reads back does not carry them.
    const { run } = project(new GeneratedClipMaker(undefined));
    const made = await run('make_clip', { html, name: 'Words', seconds: 0.1 });
    expect(made['notes']).toEqual(['Nothing moves: every frame is the same']);
    expect(await run('get_clip_page', { mediaId: made['mediaId'] })).toMatchObject({ html });
  }, 30_000);

  it('tells of a light that shows as a disc', async () => {
    const { run } = project(new GeneratedClipMaker(undefined));
    const notes = async (shape: string) => {
      const html = `<style>body{margin:0;background:#024}svg{position:fixed;inset:0;width:100%;height:100%}</style>
        <svg viewBox="0 0 1080 1920"><defs><filter id="b"><feGaussianBlur stdDeviation="36"/></filter>
        <radialGradient id="g"><stop stop-color="#3da" stop-opacity=".5"/><stop offset="1" stop-color="#3da" stop-opacity="0"/></radialGradient></defs>${shape}</svg>`;
      const made = await run('make_clip', { html, name: 'Light', seconds: 0.1 });
      return (made['notes'] ?? []) as string[];
    };
    const disc = 'cx="500" cy="900" rx="400" ry="500"';
    expect(await notes(`<ellipse ${disc} fill="#3da" opacity=".4" filter="url(#b)"/>`)).toContain(
      HARD_GLOW_NOTE,
    );
    for (const fine of [
      `<ellipse ${disc} fill="url(#g)" filter="url(#b)"/>`,
      // A thing, a small light, a rim and a shape with a wide blur.
      `<ellipse ${disc} fill="#3da" filter="url(#b)"/>`,
      `<circle cx="500" cy="900" r="90" fill="#3da" opacity=".4" filter="url(#b)"/>`,
      `<ellipse ${disc} fill="none" stroke="#3da" opacity=".4" filter="url(#b)"/>`,
      `<ellipse ${disc} fill="#3da" opacity=".4" style="filter:blur(140px)"/>`,
    ]) {
      expect(await notes(fine), fine).not.toContain(HARD_GLOW_NOTE);
    }
  }, 60_000);

  it('makes the subject a clip of its own that goes back over the background unchanged', async () => {
    const maker = new GeneratedClipMaker(undefined);
    const { run, pm, root } = project(maker);
    // A solid part, a half see-through one and light mixed with what is behind it.
    const page = (ground: string) => `<style>html,body{margin:0;height:100%;background:${ground}}
      div{position:absolute;height:60px;width:60px;top:20px}</style>
      <div style="left:230px;background:#102030"></div>
      <div data-layer="subject" id="s" style="left:20px;background:#d04020">
        <div style="left:70px;top:0;background:rgba(255,255,255,.5)"></div>
        <div style="left:140px;top:0;background:#404040;mix-blend-mode:plus-lighter"></div></div>
      <script>window.seek=t=>{document.getElementById('s').style.top=20+t*60+'px'}</script>`;
    const html = page('#2a6a9c');
    const args = { html, name: 'Parts', seconds: 1 };
    const made = await run('make_clip', args);
    const [mediaId, subjectMediaId] = [String(made['mediaId']), String(made['subjectMediaId'])];
    expect(made, JSON.stringify(made)).toMatchObject({ status: 'completed', sourceOutTicks: '30' });
    expect(made).not.toHaveProperty('notes');
    // The editor shows the scene in one piece meanwhile, at half the size.
    const shown = clipPreviewFile(pm.madeMediaDir, mediaId.slice(5))!;
    const red = (file: string, size: number) =>
      averageBoxColour(
        decodeRgbFrames(file),
        320 / size,
        180 / size,
        0,
        8,
        8,
        40 / size,
        40 / size,
      );
    expect(red(shown, 2)[0]).toBeGreaterThan(180);
    expect(red(keptGeneratedClip(pm.madeMediaDir, mediaId.slice(5))!.file, 1)[0]).toBeLessThan(70);
    expect(await run('get_clip_page', { mediaId })).toEqual({ mediaId, html });
    expect(await run('get_clip_page', { mediaId: subjectMediaId })).toEqual({
      ...{ mediaId: subjectMediaId, layer: 'subject', html },
    });

    const put = (clipId: string, media: string, trackId: string, from = 0) => ({
      ...{ kind: 'insertClip', clipId, mediaId: media, trackId },
      ...{ at: f(0), sourceIn: f(from), sourceOut: f(30) },
    });
    const drawn = async (commands: readonly object[], name: string) => {
      const proposal = await run('propose_revision', { summary: name, mode: 'replace', commands });
      expect(proposal['status'], JSON.stringify(proposal['diff'])).toBe('reviewable');
      const { activeRevision } = pm.readState().metadata;
      await pm.approveProposal(String(proposal['proposalId']), activeRevision);
      const { metadata, filmHtml } = pm.readState();
      const plan = await buildCompositionRenderPlan(filmHtml, metadata);
      const file = path.join(root, `${name}.mp4`);
      await renderComposition(
        plan,
        file,
        { videoEncoder: 'libx264' },
        { signal: new AbortController().signal, onProgress: () => undefined },
      );
      return decodeRgbFrames(file);
    };
    const both = await drawn(
      [
        { kind: 'addTrack', trackId: 'v2', trackKind: 'video' },
        put('ground', mediaId, 'v1'),
        put('subject', subjectMediaId, 'v2'),
      ],
      'both',
    );
    expect(pm.readState().metadata.assets[1]).toMatchObject({ codec: 'vp9', transparent: true });
    const near = (frames: Buffer, frame: number, x: number, colour: readonly number[]) => {
      const top = 20 + frame * 2;
      const found = averageBoxColour(frames, 320, 180, frame, 40, 40, x + 10, top + 10);
      const off = Math.max(...found.map((value, n) => Math.abs(value - colour[n]!)));
      expect(off, `${String(frame)} ${String(x)} ${String(found)}`).toBeLessThan(7);
    };
    const expected = [
      ...[
        { x: 20, colour: [208, 64, 32] },
        { x: 90, colour: [148, 180, 205] },
      ],
      { x: 160, colour: [106, 170, 220] },
    ];
    for (const frame of [0, 14, 29]) {
      for (const { x, colour } of expected) near(both, frame, x, colour);
    }
    // Kator sees that the subject passes behind a title, and where there is room for it.
    const title = (y: number) => ({
      ...{ kind: 'applyTemplate', clipId: 'words', trackId: 't1', at: f(0), duration: f(30) },
      ...{ templateId: 'free_text', version: 1 },
      props: { text: 'Some words here', size: 12, align: 'left', x: 8, y },
    });
    const codes = async (y: number) => {
      const proposal = await run('propose_revision', {
        ...{ summary: 'Title', mode: 'replace' },
        commands: [{ kind: 'addTrack', trackId: 't1', trackKind: 'overlay' }, title(y)],
      });
      const { diagnostics } = proposal['diff'] as { diagnostics: { code: string }[] };
      return diagnostics.map(({ code }) => code);
    };
    expect(await codes(35)).toContain('TITLE_OVER_SUBJECT');
    expect(await codes(88)).not.toContain('TITLE_OVER_SUBJECT');

    // No dark line around the subject, where its colour meets another.
    const at = (frames: Buffer, x: number) => averageBoxColour(frames, 320, 180, 0, 1, 20, x, 40);
    for (const x of [18, 19, 20, 21]) expect(at(both, x)[0], String(x)).toBeGreaterThan(30);

    // Cut at any frame, the subject does not slip.
    for (const from of [1, 7, 11]) {
      const cut = await drawn(
        [
          { kind: 'removeClip', clipId: 'ground' },
          { kind: 'removeClip', clipId: 'subject' },
          put('ground', mediaId, 'v1', from),
          put('subject', subjectMediaId, 'v2', from),
        ],
        `cut${String(from)}`,
      );
      for (const frame of [0, 5, 29 - from]) {
        const edge = averageBoxColour(cut, 320, 180, frame, 40, 2, 30, 20 + (frame + from) * 2);
        const above = averageBoxColour(cut, 320, 180, frame, 40, 1, 30, 18 + (frame + from) * 2);
        expect(edge[0], `${String(from)} ${String(frame)}`).toBeGreaterThan(170);
        expect(above[0], `${String(from)} ${String(frame)}`).toBeLessThan(80);
      }
    }

    // Another background under the same subject, made alone.
    const other = await run('make_clip', { ...args, html: page('#9c6a2a'), only: 'background' });
    expect(other).not.toHaveProperty('subjectMediaId');
    await expect(
      run('make_clip', { ...args, html: '<p>x', only: 'subject' }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION' });
  }, 60_000);

  it.each([
    ['flat', SCENE_EXAMPLE],
    ['storyboard', BOARD_EXAMPLE],
    ['illustrated', INK_EXAMPLE],
    ['sculpted', SCULPT_EXAMPLE],
  ])(
    'draws the %s example of the guide, the same way twice',
    async (_kind, html) => {
      const draw = () =>
        withClipPage(
          {
            ...box,
            ...{ width: 1080, height: 1920, scale: 0.1 },
            html,
            scripts: [sceneKitScript(html), sculptKitScript(html), inkKitScript(html)].filter(
              (script) => script !== null,
            ),
          },
          async (page) => ({
            frames: [await page.frame(0), await page.frame(2500)],
            notes: page.messages(),
          }),
        );
      const [first, second] = await Promise.all([draw(), draw()]);
      expect(first.notes).toEqual([]);
      expect(first.frames[0]!.equals(first.frames[1]!)).toBe(false);
      expect(first.frames.every((frame, i) => frame.equals(second.frames[i]!))).toBe(true);
    },
    30_000,
  );

  it('tells of a shot in which only the camera moves, in the preview and the clip', async () => {
    const { run } = project(new GeneratedClipMaker(undefined));
    const page = (walks: boolean) => `<body style="margin:0;background:#123"><div id="all">
      <div style="position:absolute;left:40px;top:30px;width:90px;height:70px;background:#c84"></div>
      <div id="one" style="position:absolute;left:200px;top:90px;width:20px;height:40px;background:#fff"></div>
      </div><script>window.seek=(t)=>{
        document.getElementById('all').style.transform='scale('+(1+t*.02)+')';
        if(${String(walks)})document.getElementById('one').style.left=200+t*20+'px'}</script>`;
    const told = expect.arrayContaining([expect.stringContaining('Nothing happens in this shot')]);
    const clip = { name: 'Shot', seconds: 3 };
    expect(await run('make_clip', { ...clip, html: page(false) })).toMatchObject({ notes: told });
    expect(await run('make_clip', { ...clip, html: page(true) })).not.toHaveProperty('notes');
    const preview = async (walks: boolean) =>
      JSON.stringify(await run('make_clip', { ...clip, html: page(walks), previewAt: [0.2, 2.8] }));
    expect(await preview(false)).toContain('Nothing happens in this shot');
    expect(await preview(true)).not.toContain('Nothing happens in this shot');
  }, 40_000);

  it('shades a ball from the side of the light, and refuses a place that is not a number', async () => {
    const html = `<body style="margin:0;background:#000"><script>
      const s = kit.sculpt({ light: [-1, 0, 0.2], rimPower: 0, scale: 1 });
      const at = (x) => s.canvas.getContext('2d').getImageData(x, innerHeight / 2, 1, 1).data;
      kit.scene(() => {
        s.ball(innerWidth / 2, innerHeight / 2, 0, 40, { color: '#888' });
        s.show();
        const [left, right, out] = [at(innerWidth / 2 - 25), at(innerWidth / 2 + 25), at(innerWidth / 2 + 60)];
        if (!(left[0] > right[0] + 60)) console.error('the light is on the wrong side');
        if (out[3] !== 0) console.error('drawn outside the ball');
        try { s.ball(NaN, 0, 0, 5); console.error('took NaN'); } catch {}
      }, false);</script>`;
    const notes = await withClipPage(
      { ...box, html, scripts: [sceneKitScript(html)!, sculptKitScript(html)!] },
      async (page) => {
        await page.frame(0);
        return page.messages();
      },
    );
    expect(notes).toEqual([]);
  }, 30_000);

  it('bakes layers, moves the camera and brings words in, Khmer uncut', async () => {
    const html = `<style>svg,canvas{position:fixed;inset:0;width:100%;height:100%}</style>
      <svg class="still" data-depth="1"><rect width="100%" height="100%" fill="#00ff00"/></svg>
      <h1 id="a">Two words</h1><h1 id="b">ខ្មែរ ល្អ</h1><script>
      const check = (ok, what) => ok || console.error(what);
      kit.bake('.still');
      kit.scene((t) => {
        kit.camera(t, [{ at: 0, zoom: 1 }, { at: 1, zoom: 2 }]);
        kit.type('#a', t, { by: 'letter' });
        kit.type('#b', t, { by: 'letter', from: 'blur' });
        const canvas = document.querySelector('canvas.still');
        const [, green] = canvas.getContext('2d').getImageData(9, 9, 1, 1).data;
        check(green === 255, 'not baked');
        if (t === 1) check(canvas.style.transform.includes('scale(2)'), canvas.style.transform);
        check(a.textContent === 'Two words' && b.textContent === 'ខ្មែរ ល្អ', 'text changed');
        check(a.querySelectorAll('span span').length === 8, 'letters');
        check(b.querySelectorAll('span span').length === 2, 'Khmer was cut');
      }, false);
      </script>`;
    const notes = await withClipPage(
      { ...box, html, scripts: [sceneKitScript(html)!] },
      async (page) => {
        await page.frame(0);
        await page.frame(1000);
        return page.messages();
      },
    );
    expect(notes).toEqual([]);
  }, 30_000);

  it('lets a long clip be waited for in several calls', async () => {
    const maker = new GeneratedClipMaker(undefined, 50);
    const { run } = project(maker);
    const args = { html: '<canvas></canvas>', name: 'Long', seconds: 2 };
    let reply = await run('make_clip', args);
    expect(reply).toMatchObject({ status: 'running', jobId: expect.any(String) as string });
    const { jobId } = reply;
    for (let left = 400; reply['status'] === 'running' && left > 0; left -= 1) {
      reply = await run('make_clip', { jobId });
    }
    expect(reply).toMatchObject({ status: 'completed', seconds: 2 });
    await expect(run('make_clip', { jobId: 'unknown' })).rejects.toMatchObject({
      code: 'MISSING_ASSET',
    });
  }, 40_000);
});
