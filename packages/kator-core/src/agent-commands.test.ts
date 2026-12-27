import type { EditCommand, ProjectMetadata, ProposalRecord } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  COMMAND_ACCESS,
  buildProposalComparison,
  createRationalTime,
  hasVisibleChanges,
  validateAndCompileEditBatch,
  validateEditRequest,
  type AgentCommandKind,
} from './index.js';

const f = (frames: number) => createRationalTime(String(frames), 30, 1);
const META: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'proj-agent',
  name: 'Agent commands',
  defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
  activeRevision: 'rev-1',
  locks: [],
  assets: [
    {
      assetId: 'asset-a',
      aliasPath: 'assets/originals/a.mp4',
      locator: '/readonly/a.mp4',
      sha256: 'a'.repeat(64),
      duration: f(300),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    },
  ],
};
const HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head>
<body>
<section id="v1">
  <video id="clip-1" src="assets/originals/a.mp4#t=0,2" at="0"></video>
  <video id="clip-2" src="assets/originals/a.mp4#t=2,4" at="2"></video>
</section>
<section id="v2"></section>
</body>
</html>`;

const cue = { clipId: 'cap-1', startMs: 0, endMs: 1000, text: 'Hello' };
const style = { preset: 'outline', size: 6, bottom: 20, color: 'FFFFFF' } as const;
const setCaptions = { kind: 'setCaptions', trackId: 't-captions', cues: [cue], style } as const;

/** One real edit per command an agent may send. A new agent command does not compile without one. */
const EXAMPLES: { [K in AgentCommandKind]: Extract<EditCommand, { kind: K }> } = {
  insertClip: {
    kind: 'insertClip',
    clipId: 'clip-3',
    mediaId: 'asset-a',
    trackId: 'v1',
    at: f(120),
    sourceIn: f(0),
    sourceOut: f(30),
  },
  removeClip: { kind: 'removeClip', clipId: 'clip-2' },
  trim: { kind: 'trim', clipId: 'clip-1', sourceIn: f(0), sourceOut: f(30) },
  split: { kind: 'split', clipId: 'clip-1', at: f(30), newClipId: 'clip-1b' },
  join: { kind: 'join', clipId: 'clip-1', nextClipId: 'clip-2' },
  move: { kind: 'move', clipId: 'clip-2', trackId: 'v1', at: f(90) },
  shiftClips: { kind: 'shiftClips', clipIds: ['clip-2'], delta: f(30) },
  applyTemplate: {
    kind: 'applyTemplate',
    clipId: 'title-1',
    trackId: 'v2',
    at: f(0),
    duration: f(60),
    templateId: 'editorial_title',
    version: 1,
    props: { text: 'Hello' },
  },
  setStage: { kind: 'setStage', width: 1080, height: 1920 },
  setTrack: { kind: 'setTrack', trackId: 'v1', muted: true },
  addTrack: { kind: 'addTrack', trackId: 'a2', trackKind: 'audio' },
  removeTrack: { kind: 'removeTrack', trackId: 'v2' },
  setFraming: {
    kind: 'setFraming',
    clipId: 'clip-1',
    framing: { mode: 'fill', zoom: 1, x: 0, y: 0 },
  },
  setClipLook: {
    kind: 'setClipLook',
    clipId: 'clip-1',
    look: {
      rotate: 0,
      flipX: false,
      flipY: false,
      opacity: 100,
      brightness: 0,
      contrast: 0,
      saturation: -100,
    },
  },
  setClipBlend: { kind: 'setClipBlend', clipId: 'clip-1', blend: 'screen' },
  setClipFades: { kind: 'setClipFades', clipId: 'clip-1', fades: { inMs: 500, outMs: 0 } },
  setSpeed: { kind: 'setSpeed', clipId: 'clip-1', speed: 2 },
  setTransition: {
    kind: 'setTransition',
    clipId: 'clip-2',
    transition: { type: 'dissolve', durationMs: 500 },
  },
  makeGroup: { kind: 'makeGroup', groupId: 'card', clipIds: ['clip-1'], name: 'Card' },
  ungroup: { kind: 'ungroup', groupId: 'group-1' },
  nameGroup: { kind: 'nameGroup', groupId: 'group-1', name: 'New name' },
  setKeyframes: {
    kind: 'setKeyframes',
    clipId: 'clip-1',
    fromClipStart: true,
    keyframes: [
      { atMs: 0, zoom: 1 },
      { atMs: 2000, zoom: 1.1 },
    ],
  },
  setMasks: {
    kind: 'setMasks',
    clipId: 'clip-1',
    masks: [{ x: 0, y: 0.8, width: 1, height: 0.2, mode: 'blur' }],
  },
  setShape: {
    kind: 'setShape',
    clipId: 'clip-1',
    shape: { kind: 'ellipse', x: 0.5, y: 0.5, width: 0.4 },
  },
  setClipAudio: { kind: 'setClipAudio', clipId: 'clip-1', volume: 50, duckOthers: null },
  setCaptions: { ...setCaptions, cues: [{ ...cue, text: 'Bye' }] },
  setCaption: {
    kind: 'setCaption',
    trackId: 't-captions',
    cue: { ...cue, clipId: 'cap-2', startMs: 1000, endMs: 2000 },
  },
  setCaptionStyle: { kind: 'setCaptionStyle', trackId: 't-captions', style: { ...style, size: 9 } },
  setOverride: {
    kind: 'setOverride',
    clipId: 'clip-1',
    elementId: 'title',
    property: 'color',
    value: 'red',
  },
};

const request = (commands: readonly unknown[], actor = 'agent') => ({
  projectId: 'proj-agent',
  baseRevision: 'rev-1',
  requestId: 'req-1',
  actor,
  commands,
});

/** Has captions and a group already, so that each example is one command and nothing else can make it visible. */
const BASE = validateAndCompileEditBatch({
  html: HTML,
  metadata: META,
  currentRevision: 'rev-1',
  request: validateEditRequest(
    request([
      setCaptions,
      { ...EXAMPLES.insertClip, clipId: 'clip-9', at: f(300) },
      { kind: 'makeGroup', groupId: 'group-1', clipIds: ['clip-9'], name: 'Old name' },
    ]),
  ),
}).nextHtml;

function review(commands: readonly EditCommand[]) {
  const proposal = {
    proposalId: 'prop-1',
    requestId: 'req-1',
    baseRevision: 'rev-1',
    status: 'reviewable',
    commands,
    diff: { afterDuration: f(120), deltaSeconds: 0, diagnostics: [] },
  } as unknown as ProposalRecord;
  return buildProposalComparison({
    baseHtml: BASE,
    metadata: META,
    currentRevision: 'rev-1',
    proposal,
  }).comparison;
}

const kinds = Object.entries(COMMAND_ACCESS);
const agentKinds = kinds.filter(([, who]) => who === 'agent').map(([kind]) => kind);
const manualKinds = kinds.filter(([, who]) => who === 'manual_only').map(([kind]) => kind);

describe('what an agent may send', () => {
  it.each(agentKinds)('shows %s in proposal review', (kind) => {
    const comparison = review([EXAMPLES[kind as AgentCommandKind]]);
    expect(comparison.validationErrors).toEqual([]);
    expect(hasVisibleChanges(comparison)).toBe(true);
  });

  it.each([
    ['crop', { crop: { top: 0.1, right: 0, bottom: 0, left: 0 } }],
    ['angle', { angle: 5 }],
  ])('shows a new framing %s in proposal review', (_name, change) => {
    const framing = { mode: 'fit', zoom: 1, x: 0, y: 0, ...change } as const;
    const comparison = review([{ kind: 'setFraming', clipId: 'clip-1', framing }]);
    expect(hasVisibleChanges(comparison)).toBe(true);
  });

  it('names how a clip blends, and the fade its transition then needs', () => {
    const dissolve = EXAMPLES.setTransition;
    const changes = (...commands: EditCommand[]) =>
      review(commands).settingChanges.map(
        ({ clipId, setting, after }) => `${clipId} ${setting}: ${after}`,
      );
    const blend: EditCommand = { kind: 'setClipBlend', clipId: 'clip-2', blend: 'multiply' };
    expect(changes(blend)).toEqual(['clip-2 blend: Multiply']);
    const plain = changes(dissolve);
    expect(plain.some((line) => line.startsWith('clip-1 fades'))).toBe(false);
    // In either order.
    for (const commands of [
      [dissolve, blend],
      [blend, dissolve],
    ]) {
      const lines = changes(...commands);
      expect(lines).toContain('clip-2 blend: Multiply');
      expect(lines).toContain('clip-1 fades: In 0 s, out 0.5 s');
    }
  });

  it('has nothing to show for an edit that changes nothing', () => {
    expect(hasVisibleChanges(review([{ kind: 'setStage', width: 1920, height: 1080 }]))).toBe(
      false,
    );
  });

  it.each(manualKinds)('refuses %s from an agent', (kind) => {
    expect(() => validateEditRequest(request([{ kind }]))).toThrow(
      `${kind} is not available to agents`,
    );
    // The editor's own request gets as far as the command's own validation.
    expect(() => validateEditRequest(request([{ kind }], 'human'))).not.toThrow('to agents');
  });

  it.each([
    ['insertClip.linkId', { ...EXAMPLES.insertClip, linkId: 'link-1' }],
    ['insertClip.embeddedAudio', { ...EXAMPLES.insertClip, embeddedAudio: false }],
    ['addTrack.above', { ...EXAMPLES.addTrack, above: 'a1' }],
    ['makeGroup.middle', { ...EXAMPLES.makeGroup, middle: { x: 0.5, y: 0.5 } }],
    ['makeGroup.trackId', { ...EXAMPLES.makeGroup, trackId: 't1' }],
  ])('refuses the editor-only field %s', (field, command) => {
    expect(() => validateEditRequest(request([command]))).toThrow(
      `${field} is not available to agents`,
    );
    expect(() => validateEditRequest(request([command], 'human'))).not.toThrow();
  });
});
