import { expect, openEditor, test, waitForMediaSettled } from './harness.js';

interface ScrubSamples {
  /** Drawn frames in which the preview had no picture at all. */
  blank: number;
  total: number;
  /** Files the preview's video had on the way. */
  sources: string[];
  stop: boolean;
}

for (const quality of ['original', 'proxy'] as const) {
  test(`dragging the playhead across clips never blanks the preview (${quality})`, async ({
    page,
    project,
  }) => {
    void project;
    await page.addInitScript((mode) => {
      window.localStorage.setItem('kator.previewProxyMode', mode);
    }, quality);
    await openEditor(page);
    await waitForMediaSettled(page);

    const ruler = (await page.locator('.kator-timeline-ruler__lane').boundingBox())!;
    const clips = await page.locator('.kator-timeline-clip').evaluateAll((items) =>
      items
        .filter((item) => /^(bars a|bars b|pattern c) on /i.test(item.ariaLabel ?? ''))
        .map((item) => item.getBoundingClientRect())
        .map(({ left, right }) => ({ left, right })),
    );
    const left = Math.min(...clips.map((clip) => clip.left)) + 8;
    const right = Math.min(
      Math.max(...clips.map((clip) => clip.right)) - 8,
      ruler.x + ruler.width - 8,
    );
    const y = ruler.y + ruler.height / 2;

    await page.mouse.move(left, y);
    await page.mouse.down();
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      const samples: ScrubSamples = { blank: 0, total: 0, sources: [], stop: false };
      (window as unknown as { samples: ScrubSamples }).samples = samples;
      // A video keeps its last presented frame on screen while it seeks, though it then reports
      // no data. So remember the file of the frame each video presented last.
      const presented = new WeakMap<HTMLVideoElement, string | null>();
      const watch = (video: HTMLVideoElement) => {
        presented.set(video, video.readyState >= 2 ? video.getAttribute('src') : null);
        const onFrame = () => {
          presented.set(video, video.getAttribute('src'));
          video.requestVideoFrameCallback(onFrame);
        };
        video.requestVideoFrameCallback(onFrame);
      };
      const look = () => {
        if (samples.stop) return;
        const video = document.querySelector<HTMLVideoElement>(
          '.kator-preview-group > video:not(.kator-preview-video--standby)',
        );
        const shows = (selector: string) => {
          const element = document.querySelector(selector);
          return Boolean(element && getComputedStyle(element).display !== 'none');
        };
        const heldHasPicture = () => {
          const held = document.querySelector<HTMLCanvasElement>('.kator-preview-held-frame');
          const pixel = new OffscreenCanvas(1, 1).getContext('2d')!;
          if (held) pixel.drawImage(held, 0, 0, 1, 1);
          return pixel.getImageData(0, 0, 1, 1).data[3] === 255;
        };
        const source = video?.getAttribute('src');
        if (source && !samples.sources.includes(source)) samples.sources.push(source);
        if (video && !presented.has(video)) watch(video);
        const visible =
          (video &&
            source &&
            presented.get(video) === source &&
            getComputedStyle(video).opacity !== '0') ||
          (shows('.kator-preview-held-frame') && heldHasPicture()) ||
          shows('[data-contact-sheet-overlay]') ||
          // A preview that is still being built says so; until then the panel is empty.
          shows('.kator-preview-proxy:not([data-proxy-state="pending"])');
        samples.total += 1;
        if (!visible) samples.blank += 1;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    for (const to of [right, left, right]) {
      await page.mouse.move(to, y, { steps: 40 });
      await page.waitForTimeout(100);
    }
    await page.mouse.up();
    await page.waitForTimeout(800);

    const samples = await page.evaluate(() => {
      const result = (window as unknown as { samples: ScrubSamples }).samples;
      result.stop = true;
      return result;
    });
    expect(samples.sources.length).toBeGreaterThan(1);
    expect(samples.total).toBeGreaterThan(20);
    expect(samples.blank).toBe(0);
    // Once the new file has its frame, that is what is seen.
    await expect(page.locator('.kator-preview-held-frame')).toBeHidden();
    await expect(page.locator('.kator-preview-group > video').first()).toHaveCSS('opacity', '1');
    // A photo has no first video frame to wait for, and must not stay under the picture before it.
    const photo = (await page
      .locator('.kator-timeline-clip[data-clip-id="clip-04"]')
      .boundingBox())!;
    await page.mouse.click(photo.x + 6, y);
    await expect(page.locator('.kator-preview-video--image')).toBeVisible();
    await expect(page.locator('.kator-preview-held-frame')).toBeHidden();
    await expect(page.locator('.kator-preview-proxy')).toHaveCount(0);
  });
}
