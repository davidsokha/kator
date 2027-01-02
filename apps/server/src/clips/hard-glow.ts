/** Told to an agent whose light has an outline. */
export const HARD_GLOW_NOTE =
  'A glow has a visible edge: a large see-through circle or ellipse in one colour with a small blur reads as a disc, not as light. Fill it with a radialGradient that fades to 0 in steps (opacity .5, .28 at .25, .11 at .5, .03 at .75, 0 at 1) and drop the blur.';

/**
 * Counts, in a page, the see-through discs of one colour whose blur is too small for their size.
 * The edge of a blurred shape is about four times `stdDeviation` wide, so below a quarter of the
 * radius the middle stays flat and the eye finds the outline. A solid disc is a thing, not a light.
 */
const HARD_GLOWS = `(() => {
  let found = 0;
  for (const el of document.querySelectorAll('circle,ellipse')) {
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || !el.getClientRects().length) continue;
    if (!/^(rgb|color)/.test(style.fill)) continue;
    const seen = Number(style.opacity) * Number(style.fillOpacity);
    if (!(seen > 0.08 && seen < 0.75)) continue;
    const box = el.getBBox();
    const radius = Math.min(box.width, box.height) / 2;
    if (radius < 120) continue;
    let blur = Number((/^blur\\(([\\d.]+)px\\)$/.exec(style.filter) || [])[1] || 0);
    const id = (/^url\\("?#([^")]+)"?\\)$/.exec(style.filter) || [])[1];
    const filter = id && document.getElementById(id);
    for (const step of filter ? filter.querySelectorAll('feGaussianBlur') : []) {
      blur = Math.max(blur, step.stdDeviationX.baseVal);
    }
    if (blur > 0 && blur < radius / 4) found += 1;
  }
  return found;
})()`;

/** A hint for whoever wrote the page, so it never fails a clip. */
export async function hardGlowNotes(page: {
  evaluate<T>(expression: string): Promise<T>;
}): Promise<string[]> {
  try {
    return Number(await page.evaluate<unknown>(HARD_GLOWS)) > 0 ? [HARD_GLOW_NOTE] : [];
  } catch {
    return [];
  }
}
