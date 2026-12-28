import type { EditCommand } from '@kator/contracts';
import { expect, openEditor, test, waitForMediaSettled } from './harness.js';

/** Degrees the mask turns in a second. */
const SPEED = 27.5;

/** A mask that turns evenly is drawn where it belongs at each moment, over a video and a photo. */
for (const { kind, clipId } of [
  { kind: 'video', clipId: 'clip-01' },
  { kind: 'photo', clipId: 'clip-04' },
]) {
  test(`keyframes over a ${kind} move evenly while playing`, async ({ page, project }) => {
    const commands: EditCommand[] = [
      {
        kind: 'setShape',
        clipId,
        shape: {
          kind: 'text',
          text: 'TEXT',
          font: 'serif',
          weight: 'bold',
          x: 0.5,
          y: 0.5,
          width: 0.8,
        },
      },
      {
        kind: 'setKeyframes',
        clipId,
        keyframes: [
          { atMs: 0, shapeAngle: -40, ease: 'linear' },
          { atMs: 2900, shapeAngle: -40 + SPEED * 2.9 },
        ],
      },
    ];
    expect(await project.postEdit(await project.revision(), commands)).toBe(200);
    await openEditor(page);
    await waitForMediaSettled(page);
    const ruler = (await page.locator('.kator-timeline-ruler__lane').boundingBox())!;
    const clip = (await page
      .locator(`.kator-timeline-clip[data-clip-id="${clipId}"]`)
      .boundingBox())!;
    await page.mouse.click(clip.x + 4, ruler.y + 5);
    await expect(page.locator('mask[data-shape-kind] image').first()).toBeAttached();
    await page.waitForTimeout(500);

    await page.keyboard.press('Space');
    // Playback has settled by then, and the turn is not over.
    await page.waitForTimeout(700);
    const samples = await page.evaluate(
      () =>
        new Promise<[number, number][]>((resolve) => {
          const seen: [number, number][] = [];
          const look = (now: number) => {
            const transform =
              document.querySelector('mask[data-shape-kind] image')?.getAttribute('transform') ??
              '';
            seen.push([now / 1000, Number(/rotate\((.*)\)/.exec(transform)?.[1])]);
            if (now / 1000 - seen[0]![0] < 1.2) requestAnimationFrame(look);
            else resolve(seen);
          };
          requestAnimationFrame(look);
        }),
    );
    expect(samples.length).toBeGreaterThan(15);
    // Off by how much, from where an even turn would be at that moment.
    const offsets = samples.map(([time, angle]) => angle - SPEED * time);
    const middle = offsets.reduce((sum, value) => sum + value, 0) / offsets.length;
    const spread = Math.sqrt(
      offsets.reduce((sum, value) => sum + (value - middle) ** 2, 0) / offsets.length,
    );
    const changes = samples.filter(([, angle], i) => i > 0 && angle !== samples[i - 1]![1]).length;
    // Whole project frames alone are 0.27 degrees off, and uneven ones more.
    expect(spread).toBeLessThan(0.2);
    // Drawn anew on nearly each screen frame, not only on each project frame.
    expect(changes / (samples.length - 1)).toBeGreaterThan(0.85);
  });
}
