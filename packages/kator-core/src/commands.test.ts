import type { ProjectMetadata } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  CoreValidationError,
  createRationalTime,
  parseFilmComposition,
  validateAndCompileEditBatch,
  validateEditCommand,
  validateEditRequest,
} from './index.js';

function createFixtureMetadata(overrides: Partial<ProjectMetadata> = {}): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-1',
    name: 'Gate 3 Fixture',
    defaultTimebase: { rateNumerator: 30000, rateDenominator: 1001 },
    activeRevision: 'rev-0001',
    locks: [{ clipId: 'clip-02', property: 'trim' }],
    assets: [
      {
        assetId: 'asset-1',
        aliasPath: 'assets/originals/clip-01.mp4',
        locator: '/readonly/clip-01.mp4',
        sha256: 'a'.repeat(64),
        duration: createRationalTime('150', 30000, 1001),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
      {
        assetId: 'asset-2',
        aliasPath: 'assets/originals/clip-02.mp4',
        locator: '/readonly/clip-02.mp4',
        sha256: 'b'.repeat(64),
        duration: createRationalTime('150', 30000, 1001),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
    ],
    ...overrides,
  };
}

const SAMPLE_FILM_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="track-overlay" locked data-kator-role="overlay">
  <iframe id="title-01" src="shots/title.html#t=0,3" at="0" data-kator-keep="1"></iframe>
</section>
<section id="track-video" data-kator-track="main">
  <video id="clip-01" src="assets/originals/clip-01.mp4#t=0,1.001" at="0" data-kator-slot="1"></video>
  <video id="clip-02" src="assets/originals/clip-02.mp4#t=0,1.001" at="1.001" data-kator-slot="2"></video>
</section>
<section id="track-disabled">
  <video id="clip-off" src="assets/originals/clip-01.mp4#t=0,0.5" at="0" disabled></video>
</section>
</body>
</html>
`;

describe('@kator/core composition & command compiler', () => {
  it('reconstructs exact rational frame ticks across repeated film.html save/reopen cycles', () => {
    const metadata = createFixtureMetadata();
    let html = SAMPLE_FILM_HTML;

    // Perform 12 consecutive 1-frame trims at 29.97 fps, reopening persisted film.html each cycle.
    for (let step = 1; step <= 12; step += 1) {
      const targetTicks = 30 + step;
      const compiled = validateAndCompileEditBatch({
        html,
        metadata,
        currentRevision: 'rev-0001',
        request: {
          projectId: 'proj-1',
          baseRevision: 'rev-0001',
          requestId: `req-${String(step)}`,
          actor: 'human',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 30000, 1001),
              sourceOut: createRationalTime(String(targetTicks), 30000, 1001),
            },
          ],
        },
      });
      html = compiled.nextHtml;

      const reopened = parseFilmComposition(html, metadata.defaultTimebase);
      const reopenedClip = reopened.tracks[1]?.clips[0];
      expect(reopenedClip?.sourceOut).toEqual(createRationalTime(String(targetTicks), 30000, 1001));
    }

    // Sibling clip-02, locked overlay track, and disabled clip remain preserved.
    const finalParsed = parseFilmComposition(html, metadata.defaultTimebase);
    expect(finalParsed.tracks[0]?.locked).toBe(true);
    expect(finalParsed.tracks[2]?.clips[0]?.disabled).toBe(true);
    expect(finalParsed.tracks[1]?.clips[1]?.at).toEqual(createRationalTime('30', 30000, 1001));
  });

  it('rejects stale revisions, locked tracks/properties, and out-of-bounds trims atomically', () => {
    const metadata = createFixtureMetadata();

    expect(() =>
      validateAndCompileEditBatch({
        html: SAMPLE_FILM_HTML,
        metadata,
        currentRevision: 'rev-0002',
        request: {
          projectId: 'proj-1',
          baseRevision: 'rev-0001',
          requestId: 'req-stale',
          actor: 'agent',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 30000, 1001),
              sourceOut: createRationalTime('20', 30000, 1001),
            },
          ],
        },
      }),
    ).toThrowError(CoreValidationError);

    expect(() =>
      validateAndCompileEditBatch({
        html: SAMPLE_FILM_HTML,
        metadata,
        currentRevision: 'rev-0001',
        request: {
          projectId: 'proj-1',
          baseRevision: 'rev-0001',
          requestId: 'req-lock',
          actor: 'agent',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-02',
              sourceIn: createRationalTime('0', 30000, 1001),
              sourceOut: createRationalTime('10', 30000, 1001),
            },
          ],
        },
      }),
    ).toThrow(/manually locked/);

    expect(() =>
      validateAndCompileEditBatch({
        html: SAMPLE_FILM_HTML,
        metadata,
        currentRevision: 'rev-0001',
        request: {
          projectId: 'proj-1',
          baseRevision: 'rev-0001',
          requestId: 'req-locked-track',
          actor: 'agent',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'title-02',
              trackId: 'track-overlay',
              at: createRationalTime('0', 30000, 1001),
              duration: createRationalTime('60', 30000, 1001),
              templateId: 'editorial_title',
              version: 1,
              props: { text: 'Blocked' },
            },
          ],
        },
      }),
    ).toThrow(/locked/);

    expect(() =>
      validateAndCompileEditBatch({
        html: SAMPLE_FILM_HTML,
        metadata,
        currentRevision: 'rev-0001',
        request: {
          projectId: 'proj-1',
          baseRevision: 'rev-0001',
          requestId: 'req-oob',
          actor: 'agent',
          commands: [
            {
              kind: 'trim',
              clipId: 'clip-01',
              sourceIn: createRationalTime('0', 30000, 1001),
              sourceOut: createRationalTime('200', 30000, 1001),
            },
          ],
        },
      }),
    ).toThrow(/runs past the end of \S+, which is \d+ ticks long/);
  });

  it('compiles split, override, and safe parameterized templates while rejecting XSS props', () => {
    const metadata = createFixtureMetadata();
    const res = validateAndCompileEditBatch({
      html: SAMPLE_FILM_HTML,
      metadata,
      currentRevision: 'rev-0001',
      request: {
        projectId: 'proj-1',
        baseRevision: 'rev-0001',
        requestId: 'req-combo',
        actor: 'agent',
        commands: [
          {
            kind: 'split',
            clipId: 'clip-01',
            at: createRationalTime('15', 30000, 1001),
            newClipId: 'clip-01-b',
          },
          {
            kind: 'applyTemplate',
            clipId: 'callout-01',
            trackId: 'track-video',
            at: createRationalTime('0', 30000, 1001),
            duration: createRationalTime('60', 30000, 1001),
            templateId: 'editorial_title',
            version: 1,
            props: { text: 'Kator <Architecture>', subtitle: 'Phase 0' },
          },
          {
            kind: 'setOverride',
            clipId: 'clip-01-b',
            elementId: 'main',
            property: 'opacity',
            value: '0.9',
          },
        ],
      },
    });

    expect(res.diff.affectedClipIds).toContain('clip-01-b');
    expect(res.shotFiles['shots/callout-01.html']).toContain('Kator &lt;Architecture&gt;');

    expect(() =>
      validateAndCompileEditBatch({
        html: SAMPLE_FILM_HTML,
        metadata,
        currentRevision: 'rev-0001',
        request: {
          projectId: 'proj-1',
          baseRevision: 'rev-0001',
          requestId: 'req-xss',
          actor: 'agent',
          commands: [
            {
              kind: 'applyTemplate',
              clipId: 'bad-tpl',
              trackId: 'track-video',
              at: createRationalTime('0', 30000, 1001),
              duration: createRationalTime('30', 30000, 1001),
              templateId: 'callout',
              version: 1,
              props: { text: '<script>alert(1)</script>' },
            },
          ],
        },
      }),
    ).toThrow(/unsafe markup/);
  });

  it('validates discriminated EditCommand schemas strictly and rejects malformed/traversal payloads', () => {
    // All 5 valid discriminated variants pass runtime validation cleanly.
    expect(
      validateEditRequest({
        projectId: 'proj-1',
        baseRevision: 'rev-0001',
        requestId: 'req-valid',
        actor: 'agent',
        commands: [
          {
            kind: 'trim',
            clipId: 'clip-01',
            sourceIn: createRationalTime('0', 30000, 1001),
            sourceOut: createRationalTime('30', 30000, 1001),
          },
          {
            kind: 'split',
            clipId: 'clip-01',
            at: createRationalTime('15', 30000, 1001),
            newClipId: 'clip-01-part2',
          },
          {
            kind: 'move',
            clipId: 'clip-01',
            trackId: 'track-video',
            at: createRationalTime('30', 30000, 1001),
          },
          {
            kind: 'applyTemplate',
            clipId: 'title-02',
            trackId: 'track-overlay',
            at: createRationalTime('0', 30000, 1001),
            duration: createRationalTime('60', 30000, 1001),
            templateId: 'lower_third',
            version: 1,
            props: { text: 'Host Title', subtitle: 'Producer' },
          },
          {
            kind: 'setOverride',
            clipId: 'title-02',
            elementId: 'headline',
            property: 'opacity',
            value: 0.85,
          },
        ],
      }).commands,
    ).toHaveLength(5);

    const invalidCases: Array<{ payload: unknown; expectedPattern: RegExp }> = [
      {
        // The first template version accepted and silently dropped unknown keys; now refused.
        payload: {
          kind: 'applyTemplate',
          clipId: 'title-03',
          trackId: 'track-overlay',
          at: createRationalTime('0', 30000, 1001),
          duration: createRationalTime('60', 30000, 1001),
          templateId: 'lower_third',
          version: 1,
          props: { text: 'Host Title', accent: true },
        },
        expectedPattern: /has no prop "accent"/,
      },
      {
        payload: { kind: 'shell', clipId: 'clip-01' },
        expectedPattern: /Unsupported EditCommand kind/,
      },
      {
        payload: {
          kind: 'trim',
          clipId: 'clip-01',
          sourceIn: { ticks: 0, rateNumerator: 30000, rateDenominator: 1001 },
          sourceOut: createRationalTime('30', 30000, 1001),
        },
        expectedPattern: /canonical integer string/,
      },
      {
        payload: {
          kind: 'trim',
          clipId: 'clip-01',
          sourceIn: { ticks: '9'.repeat(41), rateNumerator: 30000, rateDenominator: 1001 },
          sourceOut: createRationalTime('30', 30000, 1001),
        },
        expectedPattern: /canonical integer string/,
      },
      {
        payload: {
          kind: 'trim',
          clipId: 'clip-01',
          sourceIn: createRationalTime('0', 30000, 1001),
          sourceOut: createRationalTime('30', 30000, 1001),
          unexpected: 'boom',
        },
        expectedPattern: /Unexpected property/,
      },
      {
        payload: {
          kind: 'applyTemplate',
          clipId: '../../etc/passwd',
          trackId: 'track-video',
          at: createRationalTime('0', 30000, 1001),
          duration: createRationalTime('30', 30000, 1001),
          templateId: 'editorial_title',
          version: 1,
          props: { text: 'Traversal' },
        },
        expectedPattern: /Invalid identifier/,
      },
      {
        payload: {
          kind: 'applyTemplate',
          clipId: 'tpl-bad',
          trackId: 'track-video',
          at: createRationalTime('0', 30000, 1001),
          duration: createRationalTime('30', 30000, 1001),
          templateId: 'unknown_tpl',
          version: 1,
          props: { text: 'Title' },
        },
        expectedPattern: /Unsupported templateId/,
      },
      {
        payload: {
          kind: 'applyTemplate',
          clipId: 'tpl-bad-prop',
          trackId: 'track-video',
          at: createRationalTime('0', 30000, 1001),
          duration: createRationalTime('30', 30000, 1001),
          templateId: 'callout',
          version: 1,
          props: { text: 'Valid', nested: { bad: 1 } },
        },
        expectedPattern: /must be a string, finite number, or boolean/,
      },
      {
        payload: {
          kind: 'setOverride',
          clipId: 'clip-01',
          elementId: 'headline',
          property: 'onclick',
          value: 'javascript:alert(1)',
        },
        expectedPattern: /unsafe markup/,
      },
      {
        payload: {
          kind: 'split',
          clipId: 'clip-01',
          at: createRationalTime('10', 30000, 1001),
          newClipId: 'clip-01',
        },
        expectedPattern: /must differ/,
      },
    ];

    for (const c of invalidCases) {
      expect(() => validateEditCommand(c.payload)).toThrow(c.expectedPattern);
    }
  });
});

it('accepts 500 commands and refuses 501', () => {
  const commands = Array.from({ length: 501 }, (_, i) => ({
    kind: 'removeClip',
    clipId: 'clip-' + String(i),
  }));
  const request = {
    projectId: 'proj-1',
    baseRevision: 'rev-0001',
    requestId: 'req-valid',
    actor: 'agent',
    commands,
  };
  expect(() => validateEditRequest(request)).toThrow('500 commands');
  expect(validateEditRequest({ ...request, commands: commands.slice(1) }).commands).toHaveLength(
    500,
  );
});
