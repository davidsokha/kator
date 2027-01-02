import { describe, expect, it } from 'vitest';
import { parseClipRequest } from '../clips/generated-clips.js';
import {
  COMPACT_CREATION_PLAYBOOK,
  PRODUCTION_GUIDE_TOPICS,
  BOARD_EXAMPLE,
  INK_EXAMPLE,
  SCENE_EXAMPLE,
  SCULPT_EXAMPLE,
  VIDEO_PRESET_IDS,
  buildCreationPlaybook,
  detectPresetFromPrompt,
  getProductionGuide,
} from './video-production-guide.js';

describe('make_clip previewAt validation', () => {
  it('sorts and deduplicates valid previewAt timestamps', () => {
    const req = parseClipRequest({
      html: '<html><body><svg></svg></body></html>',
      name: 'Hero scene',
      seconds: 6,
      previewAt: [4.5, 0.2, 2.5, 0.2],
    });
    expect(req.previewAt).toEqual([0.2, 2.5, 4.5]);
  });

  it('rejects out-of-range or oversized previewAt arrays', () => {
    expect(() =>
      parseClipRequest({
        html: '<html><body></body></html>',
        name: 'Bad time',
        seconds: 5,
        previewAt: [0.5, 5.5],
      }),
    ).toThrow(/previewAt/);

    expect(() =>
      parseClipRequest({
        html: '<html><body></body></html>',
        name: 'Too many',
        seconds: 10,
        previewAt: [0, 1, 2, 3, 4, 5, 6],
      }),
    ).toThrow(/previewAt/);
  });
});

describe('video production guide & preset workflows', () => {
  it('serves every production guide and preset topic and defaults to workflow', () => {
    expect(getProductionGuide().topic).toBe('workflow');
    expect(getProductionGuide('unknown').topic).toBe('workflow');
    for (const topic of PRODUCTION_GUIDE_TOPICS) {
      const res = getProductionGuide(topic);
      expect(res.topic).toBe(topic);
      expect(res.guide.length).toBeGreaterThan(180);
    }
    for (const preset of VIDEO_PRESET_IDS) {
      expect(PRODUCTION_GUIDE_TOPICS).toContain(preset);
    }
  });

  it('keeps the base creation playbook compact and actionable', () => {
    expect(COMPACT_CREATION_PLAYBOOK.length).toBeLessThan(3600);
    expect(COMPACT_CREATION_PLAYBOOK).toContain('previewAt');
    expect(COMPACT_CREATION_PLAYBOOK).toContain('get_production_guide');
    for (const topic of ['story', 'storyboard', 'look', 'ink', 'sculpt', 'svg_scene']) {
      expect(COMPACT_CREATION_PLAYBOOK).toContain(`"${topic}"`);
    }
    expect(getProductionGuide('svg_scene').guide).toContain(SCENE_EXAMPLE);
    expect(getProductionGuide('sculpt').guide).toContain(SCULPT_EXAMPLE);
    expect(getProductionGuide('ink').guide).toContain(INK_EXAMPLE);
    expect(getProductionGuide('storyboard').guide).toContain(BOARD_EXAMPLE);
    expect(COMPACT_CREATION_PLAYBOOK).toContain('beat + T');
    expect(getProductionGuide('story').guide).toContain('Never use this story');
    // setClipAudio takes a level, and refuses true.
    for (const topic of PRODUCTION_GUIDE_TOPICS) {
      expect(getProductionGuide(topic).guide).not.toContain('duckOthers: true');
    }
    expect(COMPACT_CREATION_PLAYBOOK).not.toContain('duckOthers: true');
    expect(COMPACT_CREATION_PLAYBOOK).toContain(
      '2D illustration drawn with kit.ink (topic "ink") unless the user asks for 3D',
    );
    expect(getProductionGuide('sculpt').guide).toContain('Only when the user asked for 3D');
  });

  it('detects each Home preset prompt and appends its tailored workflow', () => {
    const samples: readonly [string, (typeof VIDEO_PRESET_IDS)[number]][] = [
      [
        'Make a fast-paced 30-second vlog with punchy jump cuts, bold animated location captions, and energetic transitions.',
        'chaotic_vlog',
      ],
      [
        'Create a clean 6-second minimal logo reveal with smooth kinetic typography, subtle light sweep, and a crisp hold on the tagline.',
        'logo_reveal',
      ],
      [
        'Build a calm 45-second walkthrough with smooth cross-dissolves, lower-third chapter labels, and gentle pacing.',
        'walkthrough',
      ],
      [
        'Explain a science concept in 45 seconds using clean animated diagrams, clear headline callouts, and structured scene transitions.',
        'science_concept',
      ],
      [
        'Create a crisp 20-second product showcase highlighting three key features with bold typography cards and tight cuts.',
        'product_showcase',
      ],
      [
        'Cut a 30-second travel montage with beat-synced cuts, warm framing, and a clean opening title card.',
        'montage',
      ],
    ];

    for (const [prompt, expected] of samples) {
      expect(detectPresetFromPrompt(prompt)).toBe(expected);
      const playbook = buildCreationPlaybook(prompt);
      expect(playbook).toContain('[Preset Workflow:');
      expect(playbook.length).toBeLessThan(4500);
    }

    expect(detectPresetFromPrompt('Make a 30-second reel about cats')).toBeNull();
    expect(buildCreationPlaybook('Make a 30-second reel about cats')).toBe(
      COMPACT_CREATION_PLAYBOOK,
    );
  });
});
