import type { TemplateId } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import type { EditCommand } from '@kator/contracts';
import { validateAndCompileEditBatch } from './commands.js';
import { createRationalTime } from './timing.js';
import {
  TEMPLATE_DURATION_ATTR,
  layoutTemplate,
  measureTemplateText,
  normalizeTemplateProps,
  parseTemplateShot,
  renderTemplateShot,
  resolveTemplateDurationSeconds,
  templateDurationSeconds,
  templateOffset,
  templateOpacity,
  templateSlide,
  type TemplateLayout,
} from './templates.js';

const STAGES = [
  { width: 1920, height: 1080 },
  { width: 1080, height: 1920 },
  { width: 640, height: 360 },
] as const;

/** The three fixed designs; free text and shapes have tests of their own. */
type FixedTemplateId = Exclude<TemplateId, 'free_text' | 'shape'>;
const SAMPLES: Record<FixedTemplateId, Record<string, string>> = {
  editorial_title: { text: 'The River Remembers', subtitle: 'A short film about Tonle Sap' },
  lower_third: { text: 'Sokha Chan', subtitle: 'Fisher, Kampong Chhnang' },
  callout: { text: 'Water level: 9.2 m', subtitle: 'Peak season', anchor: 'top_left' },
};

function inside(layout: TemplateLayout): boolean {
  return layout.boxes.every(
    (b) => b.x >= 0 && b.y >= 0 && b.x + b.w <= layout.width && b.y + b.h <= layout.height,
  );
}

describe('template props', () => {
  it('keeps the v1 text and subtitle props and adds the callout anchor', () => {
    expect(normalizeTemplateProps('lower_third', 1, { text: '  Sokha   Chan ' })).toEqual({
      text: 'Sokha Chan',
    });
    expect(normalizeTemplateProps('callout', 1, { text: 'Note' })).toEqual({
      text: 'Note',
      anchor: 'top_right',
    });
    expect(
      normalizeTemplateProps('editorial_title', 1, { text: 'Title', subtitle: '   ' }),
    ).toEqual({ text: 'Title' });
  });

  it('refuses unknown keys, wrong types, unsafe markup, overlong text and undrawable characters', () => {
    const refusals: [TemplateId, Record<string, string | number | boolean>, RegExp][] = [
      ['lower_third', { text: 'A', color: 'red' }, /has no prop "color"/],
      ['editorial_title', { text: 'A', anchor: 'center' }, /has no prop "anchor"/],
      ['callout', { text: 'A', anchor: 'middle' }, /must be one of/],
      ['callout', { text: 42 }, /must be a string/],
      ['callout', { subtitle: 'only' }, /requires non-empty string prop "text"/],
      ['lower_third', { text: '<script>x</script>' }, /unsafe markup/],
      ['lower_third', { text: 'x'.repeat(61) }, /longer than 60 characters/],
      ['lower_third', { text: 'ឈ្មោះ' }, /U\+1788.*cannot draw/],
      ['callout', { text: 'Fire 🔥' }, /U\+1F525/],
      ['callout', { text: 'Tab\u0007bell' }, /U\+0007/],
    ];
    for (const [id, props, pattern] of refusals) {
      expect(() => normalizeTemplateProps(id, 1, props)).toThrow(pattern);
    }
    expect(() => normalizeTemplateProps('callout', 2, { text: 'A' })).toThrow(
      /Unsupported version 2/,
    );
  });
});

describe('template layout', () => {
  it('lays out all three templates inside landscape, portrait and small stages', () => {
    for (const stage of STAGES) {
      for (const id of Object.keys(SAMPLES) as FixedTemplateId[]) {
        const layout = layoutTemplate(id, normalizeTemplateProps(id, 1, SAMPLES[id]), stage);
        expect(inside(layout), `${id} ${String(stage.width)}x${String(stage.height)}`).toBe(true);
        expect(layout.lines.length).toBeGreaterThanOrEqual(2);
        for (const line of layout.lines) {
          const width = measureTemplateText(line.text, line.size);
          const left = line.align === 'center' ? line.x - width / 2 : line.x;
          expect(left).toBeGreaterThanOrEqual(0);
          expect(left + width).toBeLessThanOrEqual(stage.width);
          expect(line.baseline).toBeLessThanOrEqual(stage.height);
        }
      }
    }
  });

  it('gives each template a distinct placement and hierarchy', () => {
    const stage = { width: 1920, height: 1080 };
    const title = layoutTemplate(
      'editorial_title',
      normalizeTemplateProps('editorial_title', 1, SAMPLES.editorial_title),
      stage,
    );
    const lower = layoutTemplate(
      'lower_third',
      normalizeTemplateProps('lower_third', 1, SAMPLES.lower_third),
      stage,
    );
    const callout = layoutTemplate(
      'callout',
      normalizeTemplateProps('callout', 1, SAMPLES.callout),
      stage,
    );
    // Title: centred lines, full-width band through the middle of the frame.
    expect(title.lines.every((l) => l.align === 'center' && l.x === 960)).toBe(true);
    expect(title.boxes[0]).toMatchObject({ x: 0, w: 1920 });
    expect(title.lines[0]!.size).toBeGreaterThan(title.lines.at(-1)!.size);
    // Lower third: left-aligned plates in the lower part of the frame.
    expect(lower.lines.every((l) => l.align === 'left')).toBe(true);
    expect(lower.boxes[0]!.y).toBeGreaterThan(1080 / 2);
    expect(lower.boxes.at(-1)!.y + lower.boxes.at(-1)!.h).toBe(1080 - Math.round(1080 * 0.06));
    // Callout: one compact plate at its anchor with a marker square.
    expect(callout.boxes[0]).toMatchObject({
      x: Math.round(1920 * 0.06),
      y: Math.round(1080 * 0.06),
    });
    expect(callout.boxes[0]!.w).toBeLessThan(1920 / 2);
    expect(callout.boxes[1]!.w).toBe(callout.boxes[1]!.h);
  });

  it('places the callout at each anchor', () => {
    const stage = { width: 1280, height: 720 };
    const at = (anchor: string) =>
      layoutTemplate(
        'callout',
        normalizeTemplateProps('callout', 1, { text: 'Look', anchor }),
        stage,
      ).boxes[0]!;
    const tl = at('top_left');
    const br = at('bottom_right');
    const c = at('center');
    expect(tl.x).toBe(Math.round(1280 * 0.06));
    expect(br.x + br.w).toBe(1280 - Math.round(1280 * 0.06));
    expect(br.y + br.h).toBe(720 - Math.round(720 * 0.06));
    expect(Math.abs(c.x + c.w / 2 - 640)).toBeLessThanOrEqual(1);
    expect(at('top_right').y).toBe(tl.y);
    expect(at('bottom_left').x).toBe(tl.x);
  });

  it('wraps long text and refuses text that cannot fit', () => {
    const stage = { width: 1080, height: 1920 };
    const long = normalizeTemplateProps('editorial_title', 1, {
      text: 'Three generations of fishers on the great lake',
    });
    const layout = layoutTemplate('editorial_title', long, stage);
    expect(layout.lines.length).toBeGreaterThan(1);
    expect(layout.lines.map((l) => l.text).join(' ')).toBe(long.text);

    const unbroken = normalizeTemplateProps('lower_third', 1, { text: 'W'.repeat(60) });
    expect(() => layoutTemplate('lower_third', unbroken, stage)).toThrow(/does not fit/);
    expect(() =>
      layoutTemplate('callout', normalizeTemplateProps('callout', 1, { text: 'A' }), {
        width: 256,
        height: 128,
      }),
    ).toThrow(/at least 144 px/);
  });

  it('is deterministic', () => {
    const props = normalizeTemplateProps('lower_third', 1, SAMPLES.lower_third);
    expect(layoutTemplate('lower_third', props, STAGES[1])).toEqual(
      layoutTemplate('lower_third', props, STAGES[1]),
    );
  });
});

describe('template timing', () => {
  it('fades in and out linearly over the half-open interval', () => {
    expect(templateOpacity(-0.01, 2)).toBe(0);
    expect(templateOpacity(0, 2)).toBe(0);
    expect(templateOpacity(0.125, 2)).toBeCloseTo(0.5, 9);
    expect(templateOpacity(0.25, 2)).toBe(1);
    expect(templateOpacity(1, 2)).toBe(1);
    expect(templateOpacity(1.875, 2)).toBeCloseTo(0.5, 9);
    expect(templateOpacity(2, 2)).toBe(0);
    // Short templates fade over half their duration each way.
    expect(templateOpacity(0.1, 0.4)).toBeCloseTo(0.5, 9);
    expect(templateOpacity(0.2, 0.4)).toBe(1);
  });

  it('reads the recorded duration, else the first-version shot, else refuses', () => {
    const shot = { templateId: 'callout' as const, version: 1, props: { text: 'A' } };
    expect(templateDurationSeconds({ [TEMPLATE_DURATION_ATTR]: '2.5' })).toBe(2.5);
    expect(templateDurationSeconds({})).toBeNull();
    expect(templateDurationSeconds({ [TEMPLATE_DURATION_ATTR]: 'x' })).toBeNull();
    expect(resolveTemplateDurationSeconds({ [TEMPLATE_DURATION_ATTR]: '2.5' }, shot)).toBe(2.5);
    // A legacy clip split at 2 s: its own source range says 2 s, its shot file says 4 s.
    expect(resolveTemplateDurationSeconds({}, { ...shot, legacyDurationSeconds: 4 })).toBe(4);
    expect(() => resolveTemplateDurationSeconds({}, shot)).toThrow(/no recorded duration/);
  });
});

describe('template shot files', () => {
  it('round-trips the declarative shot file', () => {
    const props = normalizeTemplateProps('callout', 1, {
      text: `Tom & Jerry's "<b>"`,
      subtitle: 'Note',
      anchor: 'bottom_left',
    });
    const html = renderTemplateShot('callout', 1, props);
    expect(html).not.toMatch(/<script|<style/);
    expect(parseTemplateShot(html)).toEqual({ templateId: 'callout', version: 1, props });
  });

  it('reads shot files written by the first template version', () => {
    // Exactly as the first renderer wrote it, including its unused style and script.
    const first = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  .kator-card { position: absolute; }
</style>
</head>
<body data-template-id="lower_third" data-template-version="1">
  <div id="primary" data-frame-id="primary" class="kator-card">
    <div id="headline" data-frame-id="headline" style="font-size:48px;font-weight:600">Kator &lt;Architecture&gt;</div>
    <div id="subtitle" data-frame-id="subtitle" class="kator-sub">Phase 0</div>
  </div>
  <script>
    window.film = { width: 1920, height: 1080, duration: 2, frame(t) {} };
  </script>
</body>
</html>
`;
    expect(parseTemplateShot(first)).toEqual({
      templateId: 'lower_third',
      version: 1,
      props: { text: 'Kator <Architecture>', subtitle: 'Phase 0' },
      legacyDurationSeconds: 2,
    });
    expect(() => parseTemplateShot('<html><body></body></html>')).toThrow(/Not a Kator template/);
  });
});

describe('editing template clips', () => {
  const timebase = { rateNumerator: 25, rateDenominator: 1 };
  const metadata = {
    schemaVersion: 1 as const,
    projectId: 'proj',
    name: 'Templates',
    defaultTimebase: timebase,
    activeRevision: 'rev-0001',
    locks: [],
    assets: [],
  };
  const t = (frames: number) => createRationalTime(String(frames), 25, 1);
  const page = (clips: string) => `<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
${clips}
</section>
</body></html>
`;
  const run = (html: string, commands: readonly EditCommand[]) =>
    validateAndCompileEditBatch({
      html,
      metadata,
      currentRevision: 'rev-0001',
      request: {
        projectId: 'proj',
        baseRevision: 'rev-0001',
        requestId: 'tpl',
        actor: 'human',
        commands,
      },
    });
  const apply = (clipId: string, frames = 100): EditCommand => ({
    kind: 'applyTemplate',
    clipId,
    trackId: 'v1',
    at: t(0),
    duration: t(frames),
    templateId: 'lower_third',
    version: 1,
    props: { text: 'Sokha Chan' },
  });

  it('keeps trims inside the recorded template duration', () => {
    const made = run(page(''), [apply('lt')]).nextHtml;
    expect(() =>
      run(made, [{ kind: 'trim', clipId: 'lt', sourceIn: t(0), sourceOut: t(150) }]),
    ).toThrow(/cannot extend past its 4 s template/);
    expect(
      run(made, [{ kind: 'trim', clipId: 'lt', sourceIn: t(10), sourceOut: t(100) }]).nextHtml,
    ).toContain('#t=0.4,4');
  });

  it('lets first-version template clips only shrink', () => {
    // A first-version clip already split: no recorded duration on the clip.
    const legacy = page(
      '<iframe id="lt" src="shots/lt.html#t=0,2" at="0" data-kator-template="lower_third" data-kator-template-version="1"></iframe>',
    );
    expect(() =>
      run(legacy, [{ kind: 'trim', clipId: 'lt', sourceIn: t(0), sourceOut: t(100) }]),
    ).toThrow(/can only be shortened/);
    expect(
      run(legacy, [{ kind: 'trim', clipId: 'lt', sourceIn: t(0), sourceOut: t(25) }]).nextHtml,
    ).toContain('#t=0,1');
  });

  it('refuses to rewrite a template shared by split parts', () => {
    const split = run(page(''), [
      apply('lt'),
      { kind: 'split', clipId: 'lt', at: t(50), newClipId: 'lt-b' },
    ]).nextHtml;
    expect(() => run(split, [apply('lt')])).toThrow(/"lt-b" shares the template of "lt"/);
    // A new clip id gets its own shot file and leaves the parts alone.
    const separate = run(split, [apply('lt-c')]);
    expect(Object.keys(separate.shotFiles)).toEqual(['shots/lt-c.html']);
  });
});

describe('template motion', () => {
  const stage = { width: 1920, height: 1080 };

  it('rises into place on even pixels, slowing down, and then stays', () => {
    const slide = templateSlide('slide_up', 2, stage)!;
    expect(slide).toEqual({ x: 0, y: 54, seconds: 0.4 });
    const offsets = Array.from({ length: 14 }, (_, n) => templateOffset(slide, n / 30).y);
    expect(offsets[0]).toBe(54);
    expect(offsets.every((y) => y % 2 === 0)).toBe(true);
    const steps = offsets.slice(1).map((y, i) => offsets[i]! - y);
    expect(steps.every((step, i) => step >= 0 && (i === 0 || step <= steps[i - 1]! + 2))).toBe(
      true,
    );
    expect(offsets.slice(12)).toEqual([0, 0]);
    // A short template is in place by its middle.
    expect(templateOffset(templateSlide('slide_up', 0.4, stage), 0.2)).toEqual({ x: 0, y: 0 });
  });

  it('mirrors opposite directions, and keeps the full-width band from moving sideways', () => {
    const at = (motion: 'slide_up' | 'slide_down' | 'slide_left' | 'slide_right') =>
      templateOffset(templateSlide(motion, 2, stage), 0.1);
    const { y } = at('slide_up');
    expect(y).toBeGreaterThan(0);
    expect(at('slide_down')).toEqual({ x: 0, y: -y });
    expect(at('slide_left')).toEqual({ x: y, y: 0 });
    expect(at('slide_right')).toEqual({ x: -y, y: 0 });
    const title = (motion: string) =>
      normalizeTemplateProps('editorial_title', 1, { text: 'A', motion });
    expect(title('slide_down').motion).toBe('slide_down');
    expect(() => title('slide_left')).toThrow(/slide_up, slide_down/);
  });

  it('is kept in the shot file, and leaves titles without it as they were', () => {
    const still = normalizeTemplateProps('lower_third', 1, { text: 'A' });
    expect(still).toEqual({ text: 'A' });
    expect(templateSlide(still.motion, 2, stage)).toBeNull();
    expect(templateOffset(null, 0)).toEqual({ x: 0, y: 0 });
    expect(renderTemplateShot('lower_third', 1, still)).not.toContain('data-motion');
    const moving = normalizeTemplateProps('lower_third', 1, { text: 'A', motion: 'slide_up' });
    expect(parseTemplateShot(renderTemplateShot('lower_third', 1, moving)).props).toEqual(moving);
    expect(() => normalizeTemplateProps('lower_third', 1, { text: 'A', motion: 'spin' })).toThrow(
      /motion/,
    );
  });
});
