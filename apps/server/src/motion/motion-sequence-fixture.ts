import fs from 'node:fs';
import path from 'node:path';
import type { MediaAssetRecord, ProjectMetadata, SoundEffectId } from '@kator/contracts';
import { isSoundEffectId } from '@kator/contracts';
import {
  createRationalTime,
  formatMediaFragmentSeconds,
  layoutTemplate,
  normalizeTemplateProps,
  parseTemplateShot,
  planMotionSequence,
  rationalTimeToSeconds,
  renderTemplateShot,
  validateMotionSequence,
  type MotionPlan,
  type MotionTimebase,
  type TemplateProps,
  type TemplateShot,
} from '@kator/core';
import { buildCompositionRenderPlan, renderComposition } from '../media-export.js';
import { probeFileForImport } from '../media-import.js';
import { MediaProxyManager } from '../media-proxy.js';
import { keepSoundEffect } from '../sound-effects.js';
import { MotionSequenceBaker, type MotionRendererInfo } from './motion-sequence-bake.js';

/** HUD styling used by the isolated reel fixture. Kept here so the visual clearance box is known. */
const HUD_RAW_PROPS = {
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
const HUD_BASE_COLOR = '7F8A99';
export const HUD_ACTIVE_COLOR = '00E5A0';
const HUD_SOLID_KEYFRAMES = JSON.stringify([{ atMs: 0, opacity: 100 }]);

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function attribute(name: string, value: string): string {
  return `data-kator-${name}="${escapeAttr(value)}"`;
}

function secondsText(time: ReturnType<typeof createRationalTime>): string {
  return formatMediaFragmentSeconds(time);
}

function hudProps(text: string, color: string, y: number): TemplateProps {
  return normalizeTemplateProps('free_text', 1, {
    ...HUD_RAW_PROPS,
    text,
    color,
    y,
  });
}

function activeYForBaseline(
  label: string,
  targetBaseline: number,
  fontSize: number,
  stage: { readonly width: number; readonly height: number },
): number {
  const guess = ((targetBaseline - fontSize * 0.36) / stage.height) * 100;
  for (let step = -400; step <= 400; step += 1) {
    const y = guess + step * 0.01;
    const props = hudProps(label, HUD_ACTIVE_COLOR, y);
    const layout = layoutTemplate('free_text', props, stage);
    if (layout.free?.lines[0]?.baseline === targetBaseline) return y;
  }
  return guess;
}

export interface MotionReelFixtureInput {
  readonly sequence: unknown;
  readonly timebase: MotionTimebase;
  readonly stage: { readonly width: number; readonly height: number };
  readonly mediaDir: string;
  readonly outputPath: string;
  readonly signal?: AbortSignal | undefined;
}

export interface MotionReelFixtureResult {
  readonly outputPath: string;
  readonly motionFile: string;
  readonly cacheKey: string;
  readonly plan: MotionPlan;
  readonly renderer?: MotionRendererInfo | undefined;
  readonly hudBox: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
  readonly hudBaselines: readonly number[];
}

/**
 * Builds and exports one isolated 9:16 reel fixture: the baked motion picture, an editable
 * left-side progression HUD made from free-text clips, and bundled SFX clips placed from the
 * same timing plan. It deliberately does not mutate a real project or wire editor commands.
 */
export async function exportMotionReelFixture(
  input: MotionReelFixtureInput,
  browser: () => Promise<string | null>,
): Promise<MotionReelFixtureResult> {
  const { mediaDir, stage, timebase } = input;
  // Plan and lay out the HUD before the browser starts, so a refused sequence or stage fails
  // immediately instead of after a full bake.
  const plan = planMotionSequence(validateMotionSequence(input.sequence), input.timebase);
  const duration = createRationalTime(
    plan.frameCount,
    timebase.rateNumerator,
    timebase.rateDenominator,
  );
  const durationSec = rationalTimeToSeconds(duration);
  const hudTexts = plan.steps.map(
    (step, index) => `${String(index + 1)} ${step.label.toUpperCase()}`,
  );
  const baseProps = hudProps(hudTexts.join('\n'), HUD_BASE_COLOR, HUD_RAW_PROPS.y);
  const baseLayout = layoutTemplate('free_text', baseProps, stage).free;
  if (!baseLayout || baseLayout.lines.length !== plan.steps.length) {
    throw new Error('The HUD fixture text did not lay out one line per move');
  }
  const hudBaselines = baseLayout.lines.map((line) => line.baseline);
  const hudBox = baseLayout.box;

  fs.mkdirSync(mediaDir, { recursive: true });
  const baker = new MotionSequenceBaker(browser);
  const baked = await baker.bake({
    sequence: input.sequence,
    timebase,
    stage,
    mediaDir,
    ...(input.signal ? { signal: input.signal } : {}),
  });

  const motionProbe = await probeFileForImport(baked.file);
  if (!motionProbe || motionProbe.kind !== 'video') {
    throw new Error('The baked motion fixture is not a readable video');
  }
  const motionAsset: MediaAssetRecord = {
    ...motionProbe.record,
    assetId: 'motion-fixture',
    aliasPath: 'assets/originals/motion-fixture.mp4',
  };

  const assets: MediaAssetRecord[] = [motionAsset];
  const sounds = new Map<SoundEffectId, { readonly aliasPath: string; readonly seconds: number }>();
  const soundDuration = new Map<SoundEffectId, number>();
  const soundAlias = (id: SoundEffectId) => `assets/originals/sfx-${id}.wav`;
  for (const cue of plan.cues) {
    if (!isSoundEffectId(cue.soundId)) continue;
    if (soundDuration.has(cue.soundId)) continue;
    const file = await keepSoundEffect(cue.soundId, mediaDir);
    const probed = await probeFileForImport(file);
    if (!probed || probed.kind !== 'audio') {
      throw new Error(`The bundled sound ${cue.soundId} could not be prepared`);
    }
    const seconds = rationalTimeToSeconds(probed.record.duration);
    const aliasPath = soundAlias(cue.soundId);
    soundDuration.set(cue.soundId, seconds);
    sounds.set(cue.soundId, { aliasPath, seconds });
    assets.push({
      ...probed.record,
      assetId: `sfx-${cue.soundId}`,
      aliasPath,
    });
  }

  const shots = new Map<string, TemplateShot>();
  const addShot = (sourcePath: string, props: TemplateProps) => {
    shots.set(sourcePath, parseTemplateShot(renderTemplateShot('free_text', 1, props)));
  };
  addShot('shots/hud-base.html', baseProps);

  const activeClips: string[] = [];
  for (const span of plan.hud) {
    const label = hudTexts[span.stepIndex]!;
    const y = activeYForBaseline(label, hudBaselines[span.stepIndex]!, baseLayout.size, stage);
    const props = hudProps(label, HUD_ACTIVE_COLOR, y);
    const shotPath = `shots/hud-active-${String(span.stepIndex)}.html`;
    addShot(shotPath, props);
    const at = createRationalTime(
      span.startFrame,
      timebase.rateNumerator,
      timebase.rateDenominator,
    );
    const length = span.endFrame - span.startFrame;
    const spanTime = createRationalTime(length, timebase.rateNumerator, timebase.rateDenominator);
    const clipId = `hud-active-${String(span.stepIndex)}`;
    activeClips.push(
      `<iframe id="${clipId}" src="${shotPath}#t=0,${secondsText(spanTime)}" at="${secondsText(at)}" ` +
        `${attribute('template', 'free_text')} ${attribute('template-version', '1')} ` +
        `${attribute('template-duration', secondsText(spanTime))} ` +
        `${attribute('keyframes', HUD_SOLID_KEYFRAMES)}></iframe>`,
    );
  }

  const audioClips: string[] = [];
  for (let index = 0; index < plan.cues.length; index += 1) {
    const cue = plan.cues[index]!;
    if (!isSoundEffectId(cue.soundId) || !sounds.has(cue.soundId)) continue;
    const source = sounds.get(cue.soundId)!;
    const cueAt = rationalTimeToSeconds(cue.time);
    const remaining = durationSec - cueAt;
    const sourceOut = Math.min(source.seconds, remaining);
    const sourceOutMs = Math.round(sourceOut * 1000);
    if (sourceOutMs <= 0) continue;
    const sourceOutTime = createRationalTime(sourceOutMs, 1000, 1);
    audioClips.push(
      `<audio id="sfx-${String(index)}" src="${source.aliasPath}#t=0,${secondsText(sourceOutTime)}" at="${secondsText(cue.time)}"></audio>`,
    );
  }

  const filmHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${String(stage.width)}, height=${String(stage.height)}">
</head>
<body>
<section id="v1"><video id="motion-fixture" src="${motionAsset.aliasPath}#t=0,${secondsText(duration)}" at="0" data-kator-audio="off"></video></section>
<section id="t-hud-base"><iframe id="hud-base" src="shots/hud-base.html#t=0,${secondsText(duration)}" at="0" ${attribute('template', 'free_text')} ${attribute('template-version', '1')} ${attribute('template-duration', secondsText(duration))} ${attribute('keyframes', HUD_SOLID_KEYFRAMES)}></iframe></section>
<section id="t-hud-active">
${activeClips.join('\n')}
</section>
<section id="a1">
${audioClips.join('\n')}
</section>
</body>
</html>`;

  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'motion-fixture',
    name: 'Motion sequence fixture',
    defaultTimebase: {
      rateNumerator: timebase.rateNumerator,
      rateDenominator: timebase.rateDenominator,
    },
    activeRevision: 'rev-fixture',
    locks: [],
    assets,
  };
  const media = new MediaProxyManager({ cacheDir: path.join(mediaDir, 'fixture-cache') });
  const renderPlan = await buildCompositionRenderPlan(filmHtml, metadata, {
    templates: {
      shots,
      ensureRaster: (args) => media.ensureTemplateRaster(args),
      ensureEntrance: (args) => media.ensureTitleEntrance(args),
    },
  });
  fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
  await renderComposition(
    renderPlan,
    input.outputPath,
    { videoEncoder: 'libx264' },
    { signal: input.signal ?? new AbortController().signal, onProgress: () => {} },
  );
  return {
    outputPath: input.outputPath,
    motionFile: baked.file,
    cacheKey: baked.cacheKey,
    plan: baked.plan,
    ...(baked.renderer ? { renderer: baked.renderer } : {}),
    hudBox: { x: hudBox.x, y: hudBox.y, w: hudBox.w, h: hudBox.h },
    hudBaselines,
  };
}
