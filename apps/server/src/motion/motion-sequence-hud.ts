import {
  layoutTemplate,
  normalizeTemplateProps,
  type MotionPlan,
  type TemplateProps,
} from '@kator/core';

/** HUD styling used by the motion reel: one editable progress row per move. */
export const HUD_RAW_PROPS = {
  size: 4.8,
  x: 5.5,
  y: 31,
  align: 'left',
  font: 'sans',
  weight: 'bold',
  letterSpacing: 0,
  lineHeight: 185,
  shadow: false,
} as const;
export const HUD_BASE_COLOR = '7F8A99';
export const HUD_ACTIVE_COLOR = '00E5A0';

export function motionHudProps(text: string, color: string, y: number): TemplateProps {
  return normalizeTemplateProps('free_text', 1, {
    ...HUD_RAW_PROPS,
    text,
    color,
    y,
  });
}

export function activeYForBaseline(
  label: string,
  targetBaseline: number,
  fontSize: number,
  stage: { readonly width: number; readonly height: number },
): number {
  const guess = ((targetBaseline - fontSize * 0.36) / stage.height) * 100;
  let best = guess;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let step = -400; step <= 400; step += 1) {
    const y = guess + step * 0.01;
    if (y < 0 || y > 100) continue;
    const props = motionHudProps(label, HUD_ACTIVE_COLOR, y);
    const layout = layoutTemplate('free_text', props, stage);
    const baseline = layout.free?.lines[0]?.baseline;
    if (baseline === undefined) continue;
    if (baseline === targetBaseline) return y;
    const distance = Math.abs(baseline - targetBaseline);
    if (distance < bestDistance) {
      best = y;
      bestDistance = distance;
    }
  }
  return best;
}

export interface MotionHudLayout {
  readonly texts: readonly string[];
  readonly baseProps: TemplateProps;
  readonly activeProps: readonly TemplateProps[];
  readonly hudBaselines: readonly number[];
  readonly hudBox: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
}

/** Lays out the base progress list and each step's active row, aligned to the base line. */
export function layoutMotionHud(
  plan: MotionPlan,
  stage: { readonly width: number; readonly height: number },
): MotionHudLayout {
  const texts = plan.steps.map((step, index) => `${String(index + 1)} ${step.label.toUpperCase()}`);
  const baseProps = motionHudProps(texts.join('\n'), HUD_BASE_COLOR, HUD_RAW_PROPS.y);
  const baseLayout = layoutTemplate('free_text', baseProps, stage).free;
  if (!baseLayout || baseLayout.lines.length !== plan.steps.length) {
    throw new Error('The HUD fixture text did not lay out one line per move');
  }
  const hudBaselines = baseLayout.lines.map((line) => line.baseline);
  const activeProps = plan.hud.map((span) =>
    motionHudProps(
      texts[span.stepIndex]!,
      HUD_ACTIVE_COLOR,
      activeYForBaseline(
        texts[span.stepIndex]!,
        hudBaselines[span.stepIndex]!,
        baseLayout.size,
        stage,
      ),
    ),
  );
  return {
    texts,
    baseProps,
    activeProps,
    hudBaselines,
    hudBox: baseLayout.box,
  };
}
