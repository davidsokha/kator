import { describe, expect, it } from 'vitest';
import {
  TITLE_PACK_DEFAULTS,
  TITLE_PACK_IDS,
  createRationalTime,
  parseFilmComposition,
  phraseUnits,
  planTitlePackLayout,
  validateAndCompileEditBatch,
  wrapTitlePackText,
} from './index.js';
import type { EditCommand, ProjectMetadata } from '@kator/contracts';

const STAGE_16X9 = { width: 1280, height: 720 };
const STAGE_9X16 = { width: 720, height: 1280 };

function baseHtml(width = 1280, height = 720) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${String(width)}, height=${String(height)}"></head><body><section id="v1"></section></body></html>`;
}

function baseMetadata(locks: ProjectMetadata['locks'] = []): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-packs',
    name: 'Title Pack Test',
    defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
    activeRevision: 'rev-0001',
    locks,
    assets: [],
  };
}

function compilePackCommands(
  packId: (typeof TITLE_PACK_IDS)[number],
  stage: { width: number; height: number },
  overrides: Partial<Parameters<typeof planTitlePackLayout>[0]> = {},
) {
  const layout = planTitlePackLayout(
    {
      packId,
      primaryText: TITLE_PACK_DEFAULTS[packId].primaryText,
      secondaryText: TITLE_PACK_DEFAULTS[packId].secondaryText,
      eyebrow: TITLE_PACK_DEFAULTS[packId].eyebrow,
      badge: TITLE_PACK_DEFAULTS[packId].badge,
      footer: TITLE_PACK_DEFAULTS[packId].footer,
      ...overrides,
    },
    stage,
  );
  const at = createRationalTime('0', 30, 1);
  const duration = createRationalTime('120', 30, 1);
  const clipIds: string[] = [];
  const commands: EditCommand[] = [];
  layout.pieces.forEach((piece, index) => {
    const trackId = `t${String(index + 1)}`;
    const clipId = `pack-c${String(index + 1)}`;
    clipIds.push(clipId);
    commands.push(
      { kind: 'addTrack', trackId, trackKind: 'overlay' },
      {
        kind: 'applyTemplate',
        clipId,
        trackId,
        at,
        duration,
        templateId: piece.templateId,
        version: 1,
        props: piece.props,
      },
    );
    if (piece.framing) {
      commands.push({ kind: 'setFraming', clipId, framing: piece.framing });
    }
    if (piece.opacity !== undefined) {
      commands.push({
        kind: 'setClipLook',
        clipId,
        look: {
          rotate: 0,
          flipX: false,
          flipY: false,
          opacity: piece.opacity,
          brightness: 0,
          contrast: 0,
          saturation: 0,
        },
      });
    }
  });
  commands.push({ kind: 'makeGroup', groupId: 'pack-g1', clipIds, name: layout.groupName });
  return { layout, commands };
}

describe('title packs (PR B)', () => {
  it('compiles all three packs atomically into a single editable group on 16:9 and 9:16', () => {
    for (const packId of TITLE_PACK_IDS) {
      for (const stage of [STAGE_16X9, STAGE_9X16]) {
        const { layout, commands } = compilePackCommands(packId, stage);
        const compiled = validateAndCompileEditBatch({
          html: baseHtml(stage.width, stage.height),
          metadata: baseMetadata(),
          currentRevision: 'rev-0001',
          request: {
            projectId: 'proj-packs',
            baseRevision: 'rev-0001',
            requestId: `req-${packId}-${String(stage.width)}`,
            actor: 'human',
            commands,
          },
        });
        const parsed = parseFilmComposition(compiled.nextHtml, {
          rateNumerator: 30,
          rateDenominator: 1,
        });
        // All temporary tracks are collapsed into ONE overlay track holding ONE group clip!
        const overlayTracks = parsed.tracks.filter((track) => track.id.startsWith('t'));
        expect(overlayTracks).toHaveLength(1);
        expect(overlayTracks[0]!.clips).toHaveLength(1);
        expect(overlayTracks[0]!.clips[0]!.id).toBe('pack-g1');
        expect(overlayTracks[0]!.clips[0]!.attrs['data-label']).toBe(layout.groupName);
        expect(Object.keys(compiled.shotFiles).length).toBe(layout.pieces.length);
      }
    }
  });

  it('reserves hairline rules strictly for Sela', () => {
    const sela = planTitlePackLayout(
      {
        packId: 'sela_opener',
        primaryText: TITLE_PACK_DEFAULTS.sela_opener.primaryText,
        secondaryText: TITLE_PACK_DEFAULTS.sela_opener.secondaryText,
        eyebrow: TITLE_PACK_DEFAULTS.sela_opener.eyebrow,
        footer: TITLE_PACK_DEFAULTS.sela_opener.footer,
      },
      STAGE_16X9,
    );
    expect(sela.pieces.some((p) => p.props['shape'] === 'line')).toBe(true);
    expect(sela.pieces.some((p) => p.role === 'divider-diamond' && p.framing?.angle === 45)).toBe(
      true,
    );

    for (const packId of ['broadsheet_news', 'still_water_opener'] as const) {
      const pack = planTitlePackLayout(
        {
          packId,
          primaryText: TITLE_PACK_DEFAULTS[packId].primaryText,
          secondaryText: TITLE_PACK_DEFAULTS[packId].secondaryText,
          eyebrow: TITLE_PACK_DEFAULTS[packId].eyebrow,
          badge: TITLE_PACK_DEFAULTS[packId].badge,
        },
        STAGE_16X9,
      );
      expect(pack.pieces.some((p) => p.props['shape'] === 'line')).toBe(false);
    }
  });

  it('preserves exact supplied text and collapses cleanly incl. Sela ornament when one language is missing', () => {
    // Sela missing English -> NO divider lines, NO diamond ornament!
    const kmOnly = planTitlePackLayout(
      {
        packId: 'sela_opener',
        primaryText: 'សិល្បៈចម្លាក់ថ្ម',
        secondaryText: '',
        eyebrow: 'ភាគ ១',
        footer: 'ANGKOR',
      },
      STAGE_9X16,
    );
    expect(kmOnly.pieces.some((p) => p.role.startsWith('divider-'))).toBe(false);
    expect(kmOnly.pieces.find((p) => p.role === 'primary')?.props['text']).toBe('សិល្បៈចម្លាក់ថ្ម');
    expect(kmOnly.pieces.find((p) => p.role === 'footer')?.props['text']).toBe('ANGKOR');

    // Sela missing Khmer AND act label -> NO act rules, NO divider ornament!
    const enOnly = planTitlePackLayout(
      {
        packId: 'sela_opener',
        primaryText: '',
        secondaryText: 'STONE & SILENCE',
        eyebrow: '',
        footer: '',
      },
      STAGE_16X9,
    );
    expect(enOnly.pieces).toHaveLength(1);
    expect(enOnly.pieces[0]!.props['text']).toBe('STONE & SILENCE');

    // Broadsheet missing Khmer -> collapses cleanly to header + headline.
    const broadEnOnly = planTitlePackLayout(
      {
        packId: 'broadsheet_news',
        primaryText: 'WHY PHNOM PENH BUILDS UPWARD',
        secondaryText: '   ',
        eyebrow: 'URBAN REPORT',
        badge: '01',
      },
      STAGE_16X9,
    );
    expect(broadEnOnly.pieces.some((p) => p.role === 'secondary')).toBe(false);

    // Still Water missing English -> collapses cleanly with no empty gap piece.
    const stillKmOnly = planTitlePackLayout(
      {
        packId: 'still_water_opener',
        primaryText: 'ទន្លេដែលចងចាំ',
        secondaryText: '',
        eyebrow: 'TONLE SAP · ២០២៦',
      },
      STAGE_9X16,
    );
    expect(stillKmOnly.pieces.some((p) => p.role === 'secondary')).toBe(false);
    expect(stillKmOnly.pieces.some((p) => p.role === 'meta')).toBe(true);
  });

  it('refuses when both primary and secondary text are empty, or when unsupported chars are used', () => {
    expect(() =>
      planTitlePackLayout(
        { packId: 'sela_opener', primaryText: '  ', secondaryText: '' },
        STAGE_16X9,
      ),
    ).toThrow(/at least one line/i);
    expect(() =>
      planTitlePackLayout(
        { packId: 'broadsheet_news', primaryText: 'Hello {bad}', secondaryText: '' },
        STAGE_16X9,
      ),
    ).toThrow(/cannot contain/i);
    expect(() =>
      planTitlePackLayout(
        { packId: 'still_water_opener', primaryText: 'River 🔥', secondaryText: '' },
        STAGE_16X9,
      ),
    ).toThrow(/cannot draw/i);
  });

  it('keeps PHNOM PENH together, keeps រាប់ សតវត្សរ៍ together, and never orphans សម្រាប់', () => {
    const enUnits = phraseUnits('WHY PHNOM PENH BUILDS UPWARD');
    expect(enUnits.some((u) => u.trim() === 'PHNOM PENH')).toBe(true);
    const wrappedEn = wrapTitlePackText('WHY PHNOM PENH BUILDS UPWARD', 12, (s) => s.length);
    for (const line of wrappedEn.split('\n')) {
      expect(line).not.toMatch(/\bPHNOM$/);
      expect(line).not.toMatch(/^PENH\b/);
    }

    const kmSentence = 'ការអភិរក្សស្ថាបត្យកម្មចម្លាក់ថ្មរាប់សតវត្សរ៍សម្រាប់អនាគតកូនចៅយើង';
    const kmUnits = phraseUnits(kmSentence);
    // `រាប់` and `សតវត្សរ៍` stay bound together; `សម្រាប់` binds to the following word.
    expect(kmUnits.some((u) => u.includes('រាប់សតវត្សរ៍'))).toBe(true);
    expect(kmUnits.some((u) => u.trim() === 'សម្រាប់')).toBe(false);

    const wrappedKm = wrapTitlePackText(kmSentence, 22, (s) => [...s].length);
    for (const line of wrappedKm.split('\n')) {
      expect(line.trim().endsWith('សម្រាប់')).toBe(false);
      expect(line.trim().endsWith('រាប់')).toBe(false);
    }
    // Every original character is preserved verbatim (no rewriting!).
    expect(wrappedKm.replaceAll('\n', '').replaceAll(' ', '')).toBe(kmSentence.replaceAll(' ', ''));
    // Preserves explicit interior blank lines and matches native free_text single-space normalization.
    const withBlank = wrapTitlePackText('First line\n\nSecond  line', 200, (s) => s.length);
    expect(withBlank).toBe('First line\n\nSecond line');

    // Non-finite / non-positive duration is explicitly refused.
    for (const bad of [NaN, Infinity, -Infinity, 0, -2]) {
      expect(() =>
        planTitlePackLayout(
          { packId: 'sela_opener', primaryText: 'សិល្បៈ', durationSeconds: bad },
          STAGE_16X9,
        ),
      ).toThrow(/finite positive/i);
    }
  });

  it('leaves zero partial changes when a later command in the batch is invalid', () => {
    const html = baseHtml();
    const { commands } = compilePackCommands('broadsheet_news', STAGE_16X9);
    const poisoned: EditCommand[] = [
      ...commands.slice(0, -1),
      {
        kind: 'applyTemplate',
        clipId: 'pack-bad',
        trackId: 't1',
        at: createRationalTime('0', 30, 1),
        duration: createRationalTime('60', 30, 1),
        templateId: 'free_text',
        version: 1,
        props: { text: 'Invalid {markup}' },
      },
      commands.at(-1)!,
    ];
    expect(() =>
      validateAndCompileEditBatch({
        html,
        metadata: baseMetadata(),
        currentRevision: 'rev-0001',
        request: {
          projectId: 'proj-packs',
          baseRevision: 'rev-0001',
          requestId: 'req-poison',
          actor: 'human',
          commands: poisoned,
        },
      }),
    ).toThrow(/cannot contain/i);
  });

  it('refuses stale revisions and locked-group edits cleanly with zero partial mutation', () => {
    const { commands } = compilePackCommands('broadsheet_news', STAGE_16X9);
    expect(() =>
      validateAndCompileEditBatch({
        html: baseHtml(),
        metadata: baseMetadata(),
        currentRevision: 'rev-0002',
        request: {
          projectId: 'proj-packs',
          baseRevision: 'rev-0001',
          requestId: 'req-stale',
          actor: 'human',
          commands,
        },
      }),
    ).toThrow(/stale/i);

    const inserted = validateAndCompileEditBatch({
      html: baseHtml(),
      metadata: baseMetadata(),
      currentRevision: 'rev-0001',
      request: {
        projectId: 'proj-packs',
        baseRevision: 'rev-0001',
        requestId: 'req-insert',
        actor: 'human',
        commands,
      },
    });
    const homeTrack = parseFilmComposition(inserted.nextHtml, {
      rateNumerator: 30,
      rateDenominator: 1,
    }).tracks.find((t) => t.clips.some((c) => c.id === 'pack-g1'))!;
    expect(() =>
      validateAndCompileEditBatch({
        html: inserted.nextHtml,
        metadata: baseMetadata([{ clipId: 'pack-g1', property: 'move' }]),
        currentRevision: 'rev-0002',
        request: {
          projectId: 'proj-packs',
          baseRevision: 'rev-0002',
          requestId: 'req-locked',
          actor: 'human',
          commands: [
            {
              kind: 'move',
              clipId: 'pack-g1',
              trackId: homeTrack.id,
              at: createRationalTime('15', 30, 1),
            },
          ],
        },
        readShot: (p) => inserted.shotFiles[p],
      }),
    ).toThrow(/locked/i);
  });
});
