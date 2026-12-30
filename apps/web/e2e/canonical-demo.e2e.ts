import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  connectionFile,
  expect,
  newProject,
  openEditor,
  revisionNumber,
  runDir,
  test,
  waitForMediaSettled,
} from './harness.js';

const at30 = (frames: number) => ({
  ticks: String(frames),
  rateNumerator: 30,
  rateDenominator: 1,
});

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function createSourceClip(outPath: string, color: string, freqHz: number, durationSec = 12): void {
  execFileSync('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=1280x720:r=30:d=${String(durationSec)}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${String(freqHz)}:sample_rate=48000:duration=${String(durationSec)}`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '15',
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-ac',
    '1',
    '-movflags',
    '+faststart',
    outPath,
  ]);
}

function readConnection(): { serverUrl: string; projectId: string; token: string } {
  return JSON.parse(fs.readFileSync(connectionFile(), 'utf8')) as {
    serverUrl: string;
    projectId: string;
    token: string;
  };
}

test.describe('Canonical 30-second demonstration (offline validation)', () => {
  test('imports 3 clips, reviews/rejects & accepts proposals, locks & refuses stale/locked edits, restores checkpoint, exports 1080p 30s MP4, and preserves originals', async ({
    page,
  }) => {
    const mediaDir = fs.mkdtempSync(path.join(runDir(), 'canonical-demo-media-'));
    const clipPaths = [
      path.join(mediaDir, 'clip-a.mp4'),
      path.join(mediaDir, 'clip-b.mp4'),
      path.join(mediaDir, 'clip-c.mp4'),
    ];
    createSourceClip(clipPaths[0]!, '0x1e3a5f', 440);
    createSourceClip(clipPaths[1]!, '0x2d5a27', 554);
    createSourceClip(clipPaths[2]!, '0x6b2d5c', 659);
    const initialHashes = clipPaths.map(sha256File);

    const project = newProject(mediaDir);
    await project.start();
    await project.stop();
    const filmPath = path.join(project.projectDir, 'film.html');
    const filmHtml = fs.readFileSync(filmPath, 'utf8');
    fs.writeFileSync(
      filmPath,
      filmHtml.replace('</body>', '<section id="v2"></section></body>'),
      'utf8',
    );
    await project.start();

    try {
      const snap0 = await project.snapshot();
      const assets = (
        snap0.metadata as {
          assets?: readonly { assetId: string; aliasPath: string; sha256: string }[];
        }
      ).assets!;
      expect(assets.length).toBe(3);
      for (let i = 0; i < clipPaths.length; i += 1) {
        const asset = assets.find((a) => a.aliasPath.endsWith(path.basename(clipPaths[i]!)));
        expect(asset).toBeDefined();
        expect(asset!.sha256).toBe(initialHashes[i]);
      }

      // 1. Manual initial assembly (1080p stage + 30-second 3-clip sequence).
      const removeExisting = snap0.document.tracks.flatMap((tr) =>
        tr.clips.map((c) => ({ kind: 'removeClip', clipId: c.id })),
      );
      const assetA = assets.find((a) => a.aliasPath.endsWith('clip-a.mp4'))!;
      const assetB = assets.find((a) => a.aliasPath.endsWith('clip-b.mp4'))!;
      const assetC = assets.find((a) => a.aliasPath.endsWith('clip-c.mp4'))!;

      const rev0 = await project.revision();
      expect(
        await project.postEdit(rev0, [
          ...removeExisting,
          { kind: 'setStage', width: 1920, height: 1080 },
          {
            kind: 'insertClip',
            clipId: 'clip-01',
            mediaId: assetA.assetId,
            trackId: 'v1',
            at: at30(0),
            sourceIn: at30(0),
            sourceOut: at30(300),
          },
          {
            kind: 'insertClip',
            clipId: 'demo-b',
            mediaId: assetB.assetId,
            trackId: 'v1',
            at: at30(300),
            sourceIn: at30(0),
            sourceOut: at30(300),
          },
          {
            kind: 'insertClip',
            clipId: 'demo-c',
            mediaId: assetC.assetId,
            trackId: 'v1',
            at: at30(600),
            sourceIn: at30(0),
            sourceOut: at30(300),
          },
        ]),
      ).toBe(200);

      await page.setViewportSize({ width: 1280, height: 800 });
      await openEditor(page, { expectProject: false });
      await expect(page.locator('.kator-timeline-clip[data-clip-id="clip-01"]')).toBeVisible();
      await waitForMediaSettled(page);

      const revBeforeReject = await project.revision();

      // 2. Offline mock agent session: inspect Before/After and reject -> zero accepted changes.
      await project.runSession(
        'Create a 30-second showcase with a simple title and calm pacing',
        'e2e-canonical-demo',
      );
      await page.reload();
      await waitForMediaSettled(page);
      await page.getByRole('button', { name: 'Version history', exact: true }).click();

      const reviewRegion = page.getByRole('region', { name: 'Staged proposal review' });
      const comparison = page.getByRole('group', { name: 'Preview comparison' });
      await expect(reviewRegion).toBeVisible();
      await expect(reviewRegion.getByText('Ready to review')).toBeVisible();

      await comparison.getByRole('button', { name: 'After' }).click();
      expect(await project.revision()).toBe(revBeforeReject);
      await comparison.getByRole('button', { name: 'Before' }).click();

      await reviewRegion.getByRole('button', { name: 'Reject' }).click();
      expect(await project.revision()).toBe(revBeforeReject);

      // 3. Stage a fresh proposal and approve it in UI, then manually refine with an editorial title & lock.
      await project.runSession('Trim clip-01 for calm pacing', 'e2e-canonical-demo');
      await page.reload();
      await waitForMediaSettled(page);
      await page.getByRole('button', { name: 'Version history', exact: true }).click();
      await expect(reviewRegion.getByText('Ready to review')).toBeVisible();
      await reviewRegion.getByRole('button', { name: 'Approve changes' }).click();
      await expect
        .poll(async () => revisionNumber(await project.revision()))
        .toBeGreaterThan(revisionNumber(revBeforeReject));

      const revAfterApprove = await project.revision();

      // Restore 30-second duration (extend clip-01 back to 10s + add title + lock v1).
      expect(
        await project.postEdit(revAfterApprove, [
          {
            kind: 'trim',
            clipId: 'clip-01',
            sourceIn: at30(0),
            sourceOut: at30(300),
          },
          {
            kind: 'applyTemplate',
            clipId: 'demo-title',
            trackId: 'v2',
            at: at30(0),
            duration: at30(120),
            templateId: 'editorial_title',
            version: 1,
            props: { text: 'Calm Showcase', subtitle: 'Phase 0 Demo' },
          },
          { kind: 'setTrack', trackId: 'v1', locked: true },
        ]),
      ).toBe(200);

      const lockedRev = await project.revision();

      // 4. Stale revision and locked-track edits must both be refused (409).
      const staleStatus = await project.postEdit(revBeforeReject, [
        { kind: 'setStage', width: 1280, height: 720 },
      ]);
      expect(staleStatus).toBe(409);

      const lockedStatus = await project.postEdit(lockedRev, [
        { kind: 'trim', clipId: 'demo-b', sourceIn: at30(0), sourceOut: at30(150) },
      ]);
      expect(lockedStatus).toBe(409);

      // 5. Checkpoint restore creates a new revision without losing prior history, then re-lock/export.
      const conn = readConnection();
      const baseApi = `${conn.serverUrl}/api/projects/${encodeURIComponent(conn.projectId)}`;
      const headers = {
        authorization: `Bearer ${conn.token}`,
        'content-type': 'application/json',
      };
      const snapLocked = (await project.snapshot()) as unknown as {
        checkpoints?: readonly { checkpointId: string; revisionId: string }[];
      };
      const targetCheckpoint = snapLocked.checkpoints?.find(
        (c) => c.revisionId === revAfterApprove,
      );
      expect(targetCheckpoint).toBeDefined();

      const restoreRes = await fetch(
        `${baseApi}/checkpoints/${encodeURIComponent(targetCheckpoint!.revisionId)}/restore`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ expectedRevision: lockedRev, requestId: 'demo-restore-1' }),
        },
      );
      expect(restoreRes.status).toBe(200);
      const revAfterRestore = await project.revision();
      expect(revisionNumber(revAfterRestore)).toBeGreaterThan(revisionNumber(lockedRev));

      // Re-apply the 30s 1080p composition on the restored revision and export MP4.
      expect(
        await project.postEdit(revAfterRestore, [
          { kind: 'setStage', width: 1920, height: 1080 },
          {
            kind: 'trim',
            clipId: 'clip-01',
            sourceIn: at30(0),
            sourceOut: at30(300),
          },
          {
            kind: 'applyTemplate',
            clipId: 'demo-title',
            trackId: 'v2',
            at: at30(0),
            duration: at30(120),
            templateId: 'editorial_title',
            version: 1,
            props: { text: 'Calm Showcase', subtitle: 'Phase 0 Demo' },
          },
        ]),
      ).toBe(200);

      // Wait for export MP4 and validate 1080p, 30s, H.264 + AAC streams.
      const outMp4 = await project.exportMp4('canonical-30s-demo.mp4');
      const probeJson = execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_type,codec_name,width,height,sample_rate,nb_read_frames:format=duration',
          '-count_frames',
          '-of',
          'json',
          outMp4,
        ],
        { encoding: 'utf8' },
      );
      const probed = JSON.parse(probeJson) as {
        streams?: Array<{
          codec_type?: string;
          codec_name?: string;
          width?: number;
          height?: number;
          sample_rate?: string;
          nb_read_frames?: string;
        }>;
        format?: { duration?: string };
      };
      const videoStream = probed.streams?.find((s) => s.codec_type === 'video');
      const audioStream = probed.streams?.find((s) => s.codec_type === 'audio');
      expect(videoStream).toBeDefined();
      expect(videoStream!.codec_name).toBe('h264');
      expect(videoStream!.width).toBe(1920);
      expect(videoStream!.height).toBe(1080);
      expect(Number(videoStream!.nb_read_frames ?? 0)).toBe(900);
      expect(audioStream).toBeDefined();
      expect(audioStream!.codec_name).toBe('aac');
      expect(Number(probed.format?.duration ?? 0)).toBeGreaterThanOrEqual(29.9);
      expect(Number(probed.format?.duration ?? 0)).toBeLessThanOrEqual(30.1);

      // 6. Verify all three original media files are byte-for-byte unchanged.
      expect(clipPaths.map(sha256File)).toEqual(initialHashes);
    } finally {
      await project.stop();
      fs.rmSync(mediaDir, { recursive: true, force: true });
    }
  });
});
