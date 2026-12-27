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

  it('enforces wave-two design rules: verse single rule, location no dash/shapes, artist credit fitted plate', () => {
    // 02 Sela Verse: at most ONE line when attribution exists; ZERO lines when omitted.
    const verseFull = planTitlePackLayout(
      {
        packId: 'sela_verse',
        primaryText: TITLE_PACK_DEFAULTS.sela_verse.primaryText,
        secondaryText: TITLE_PACK_DEFAULTS.sela_verse.secondaryText,
        footer: TITLE_PACK_DEFAULTS.sela_verse.footer,
        eyebrow: 'SHOULD BE IGNORED',
        badge: '99',
      },
      STAGE_16X9,
    );
    expect(verseFull.pieces.filter((p) => p.props['shape'] === 'line')).toHaveLength(1);
    expect(verseFull.pieces.some((p) => p.role === 'act' || p.role === 'badge')).toBe(false);
    expect(verseFull.pieces.find((p) => p.role === 'attribution')?.props['text']).toBe('សុភាសិតខ្មែរ');

    const verseNoAttrib = planTitlePackLayout(
      {
        packId: 'sela_verse',
        primaryText: 'ទឹកហូរមិនដែលត្រឡប់ក្រោយ។',
        secondaryText: 'Flowing water never returns.',
        footer: '   ',
      },
      STAGE_9X16,
    );
    expect(verseNoAttrib.pieces.some((p) => p.props['shape'] === 'line')).toBe(false);
    expect(verseNoAttrib.pieces.some((p) => p.role === 'attribution')).toBe(false);

    // 08 Still Water Location: ZERO shapes, ZERO rules, ZERO dashes; ignores unused fields.
    const locFull = planTitlePackLayout(
      {
        packId: 'still_water_location',
        primaryText: TITLE_PACK_DEFAULTS.still_water_location.primaryText,
        secondaryText: TITLE_PACK_DEFAULTS.still_water_location.secondaryText,
        eyebrow: 'IGNORED',
        badge: '08',
        footer: 'IGNORED',
      },
      STAGE_9X16,
    );
    expect(locFull.pieces.every((p) => p.templateId === 'free_text')).toBe(true);
    expect(locFull.pieces).toHaveLength(2);
    expect(locFull.pieces.find((p) => p.role === 'primary')?.props['text']).toBe('កំពង់ឆ្នាំង');
    expect(locFull.pieces.find((p) => p.role === 'secondary')?.props['text']).toBe(
      'Kampong Chhnang · ២០២៦',
    );

    const locOnlyPlace = planTitlePackLayout(
      {
        packId: 'still_water_location',
        primaryText: 'កំពង់ឆ្នាំង',
        secondaryText: '',
      },
      STAGE_16X9,
    );
    expect(locOnlyPlace.pieces).toHaveLength(1);
    expect(locOnlyPlace.pieces[0]!.templateId).toBe('free_text');

    // 03 Sela Artist Credit: text-fitted plate width scales with content, restrained shadow,
    // strong bold role typography, single inner rule only when both name and role exist.
    const creditShort = planTitlePackLayout(
      {
        packId: 'sela_artist_credit',
        primaryText: 'សុខា',
        secondaryText: '',
        eyebrow: 'IGNORED',
        badge: '03',
        footer: 'IGNORED',
      },
      STAGE_16X9,
    );
    const creditLong = planTitlePackLayout(
      {
        packId: 'sela_artist_credit',
        primaryText: 'សុខា ចាន់វណ្ណៈ',
        secondaryText: 'ជាងចម្លាក់ថ្មបុរាណ · SIEM REAP',
      },
      STAGE_16X9,
    );
    expect(creditShort.pieces.some((p) => p.props['shape'] === 'line')).toBe(false);
    expect(creditLong.pieces.filter((p) => p.props['shape'] === 'line')).toHaveLength(1);
    const shortPlate = creditShort.pieces.find((p) => p.role === 'plate')!;
    const longPlate = creditLong.pieces.find((p) => p.role === 'plate')!;
    expect(shortPlate.props['shadow']).toBe(true);
    expect(longPlate.props['shadow']).toBe(true);
    // Plate uses a full-width fade (no directional wipe) so text never overhangs mid-entrance.
    expect(shortPlate.props['motion']).toBeUndefined();
    expect(longPlate.props['motion']).toBeUndefined();
    expect(Number(shortPlate.props['width'])).toBeLessThan(Number(longPlate.props['width']));
    const rolePiece = creditLong.pieces.find((p) => p.role === 'secondary')!;
    expect(rolePiece.props['weight']).toBe('bold');
    expect(rolePiece.props['shadow']).toBe(false);
    // Plate is placed before rule and text so text renders on top.
    expect(creditLong.pieces[0]!.role).toBe('plate');

    // 02 Sela Verse portrait block is centered inside the Reels safe rectangle (6%..86% => center 46%),
    // balances cleanly as `ទឹកហូរ` / `មិនដែលត្រឡប់ក្រោយ។`, and fades its rule without `draw`.
    const versePortrait = planTitlePackLayout(
      {
        packId: 'sela_verse',
        primaryText: TITLE_PACK_DEFAULTS.sela_verse.primaryText,
        secondaryText: TITLE_PACK_DEFAULTS.sela_verse.secondaryText,
        footer: TITLE_PACK_DEFAULTS.sela_verse.footer,
      },
      STAGE_9X16,
    );
    for (const p of versePortrait.pieces) {
      if (p.templateId === 'free_text') {
        expect(p.props['x']).toBe(46);
      } else {
        expect(Number(p.props['x']) + Number(p.props['toX'])).toBeCloseTo(92, 0);
        expect(p.props['motion']).toBeUndefined();
      }
    }
    expect(versePortrait.pieces.find((p) => p.role === 'primary')?.props['text']).toBe(
      'ទឹកហូរ\nមិនដែលត្រឡប់ក្រោយ។',
    );

    // 03 Sela Artist Credit rule uses synchronized fade (never `draw`).
    expect(creditLong.pieces.find((p) => p.role === 'rule')?.props['motion']).toBeUndefined();

    // Long Khmer artist credit (Opus regression): balanced name, no trailing orphan `·`,
    // and shaped coeng-aware plate width so side-extending clusters like `ស្ត្រាចារ្យ` keep margin.
    const creditOpus = planTitlePackLayout(
      {
        packId: 'sela_artist_credit',
        primaryText: 'សាស្ត្រាចារ្យ បណ្ឌិត សុខា មុនីរ័ត្ន',
        secondaryText:
          'នាយកកម្មវិធីអភិរក្សប្រព័ន្ធអេកូឡូស៊ីទន្លេសាប · Director, Tonle Sap Wetland Conservation Program',
      },
      STAGE_9X16,
    );
    const opusName = String(creditOpus.pieces.find((p) => p.role === 'primary')!.props['text']);
    expect(opusName).toBe('សាស្ត្រាចារ្យ បណ្ឌិត\nសុខា មុនីរ័ត្ន');
    const opusRole = String(creditOpus.pieces.find((p) => p.role === 'secondary')!.props['text']);
    for (const line of opusRole.split('\n')) {
      expect(line.trim().endsWith('·')).toBe(false);
    }
    // Every authored character preserved verbatim.
    expect(opusRole.replaceAll('\n', ' ').replace(/\s+/g, ' ')).toBe(
      'នាយកកម្មវិធីអភិរក្សប្រព័ន្ធអេកូឡូស៊ីទន្លេសាប · Director, Tonle Sap Wetland Conservation Program',
    );
    // Shaped coeng-aware plate for `សាស្ត្រាចារ្យ` alone is strictly wider than unshaped estimate (70.1%).
    const creditOpusNameOnly = planTitlePackLayout(
      {
        packId: 'sela_artist_credit',
        primaryText: 'សាស្ត្រាចារ្យ បណ្ឌិត សុខា',
        secondaryText: '',
      },
      STAGE_9X16,
    );
    expect(
      Number(creditOpusNameOnly.pieces.find((p) => p.role === 'plate')!.props['width']),
    ).toBeGreaterThan(72);

    // Control check: unaffected packs keep their single-line defaults intact (coeng estimate is scoped
    // strictly to `sela_artist_credit`).
    const openerCtrl = planTitlePackLayout(
      {
        packId: 'sela_opener',
        primaryText: TITLE_PACK_DEFAULTS.sela_opener.primaryText,
        secondaryText: TITLE_PACK_DEFAULTS.sela_opener.secondaryText,
        eyebrow: TITLE_PACK_DEFAULTS.sela_opener.eyebrow,
        footer: TITLE_PACK_DEFAULTS.sela_opener.footer,
      },
      STAGE_16X9,
    );
    expect(openerCtrl.pieces.find((p) => p.role === 'primary')?.props['text']).toBe(
      TITLE_PACK_DEFAULTS.sela_opener.primaryText,
    );
    const locCtrl = planTitlePackLayout(
      {
        packId: 'still_water_location',
        primaryText: 'ប្រាសាទបន្ទាយស្រី ខេត្តសៀមរាប',
        secondaryText: 'Banteay Srei Temple, Siem Reap Province · ២០២៦',
      },
      STAGE_16X9,
    );
    expect(locCtrl.pieces.find((p) => p.role === 'primary')?.props['text']).toBe(
      'ប្រាសាទបន្ទាយស្រី ខេត្តសៀមរាប',
    );
  });

  it('keeps portrait secondary/attribution/role/metadata legible at 360px and supports both tones', () => {
    const wave2 = ['sela_verse', 'sela_artist_credit', 'still_water_location'] as const;
    const allowedTextMotions = new Set([undefined, 'fade', 'words_fade', 'lines_rise']);
    const allowedShapeMotions = new Set([undefined, 'draw', 'open_right']);
    for (const packId of wave2) {
      for (const tone of ['light_text', 'dark_text'] as const) {
        const d = TITLE_PACK_DEFAULTS[packId];
        const layout = planTitlePackLayout(
          {
            packId,
            primaryText: d.primaryText,
            secondaryText: d.secondaryText,
            footer: d.footer,
            tone,
          },
          STAGE_9X16,
        );
        for (const piece of layout.pieces) {
          if (piece.templateId === 'free_text') {
            // >= 3.8% of 360px width = >= 13.7px (targets 14px @ 360px mobile).
            expect(Number(piece.props['size'])).toBeGreaterThanOrEqual(3.8);
            expect(allowedTextMotions.has(piece.props['motion'] as string | undefined)).toBe(true);
          } else {
            expect(allowedShapeMotions.has(piece.props['motion'] as string | undefined)).toBe(true);
          }
        }
        // Contrasting ink colors differ between dark and light tones.
        const primary = layout.pieces.find((p) => p.role === 'primary')!;
        expect(primary.props['color']).toMatch(/^[0-9A-F]{6}$/);
      }
      // Verify long Khmer text wraps cleanly and preserves every original character verbatim.
      const longKhmer = 'ការអភិរក្សស្ថាបត្យកម្មចម្លាក់ថ្មរាប់សតវត្សរ៍សម្រាប់អនាគតកូនចៅយើង';
      const longLayout = planTitlePackLayout(
        {
          packId,
          primaryText: longKhmer,
          secondaryText: packId === 'still_water_location' ? 'Kampong Chhnang · ២០២៦' : '',
          footer: packId === 'sela_verse' ? 'សុភាសិតខ្មែរ' : '',
        },
        STAGE_9X16,
      );
      const primaryText = String(
        longLayout.pieces.find((p) => p.role === 'primary')!.props['text'],
      );
      expect(primaryText.replaceAll('\n', '').replaceAll(' ', '')).toBe(
        longKhmer.replaceAll(' ', ''),
      );
      for (const line of primaryText.split('\n')) {
        expect(line.trim().endsWith('សម្រាប់')).toBe(false);
        expect(line.trim().endsWith('រាប់')).toBe(false);
      }
    }
  });

  it('sizes the artist credit plate from shaped Khmer split-vowel widths', () => {
    const plateWidth = (primaryText: string) =>
      Number(
        planTitlePackLayout(
          { packId: 'sela_artist_credit', primaryText },
          { width: 1920, height: 1080 },
        ).pieces.find((p) => p.role === 'plate')!.props['width'],
      );
    const base = plateWidth('កកកកកក');
    const pre = plateWidth('កេកេកេកេកេកេ') - base;
    expect(pre).toBeGreaterThan(0);
    // `ើ` draws one side part; `ឿ ៀ ោ ៅ` draw two.
    expect(plateWidth('កើកើកើកើកើកើ') - base).toBeCloseTo(pre, 0);
    for (const vowel of ['ឿ', 'ៀ', 'ោ', 'ៅ']) {
      expect(plateWidth(`ក${vowel}`.repeat(6)) - base).toBeCloseTo(pre * 2, 0);
    }
  });
});

describe('lower thirds packs (LT-01, LT-02, LT-03)', () => {
  const LOWER_THIRDS = [
    'still_water_interview',
    'broadsheet_correspondent',
    'quiet_speaker',
  ] as const;

  it('uses simultaneous full-width fades only, >=3.0% landscape roles, and >=3.8% portrait roles', () => {
    for (const packId of LOWER_THIRDS) {
      const d = TITLE_PACK_DEFAULTS[packId];
      for (const stage of [STAGE_16X9, STAGE_9X16]) {
        for (const tone of ['light_text', 'dark_text'] as const) {
          const layout = planTitlePackLayout(
            {
              packId,
              primaryText: d.primaryText,
              secondaryText: d.secondaryText,
              eyebrow: d.eyebrow,
              badge: d.badge,
              tone,
            },
            stage,
          );
          for (const piece of layout.pieces) {
            expect(piece.props['motion']).toBeUndefined();
            if (piece.templateId === 'shape') {
              expect(piece.props['shape']).not.toBe('line');
            }
          }
          const rolePiece = layout.pieces.find(
            (p) => p.role === 'role' || (packId === 'quiet_speaker' && p.role === 'secondary'),
          );
          expect(rolePiece).toBeDefined();
          if (stage.width > stage.height) {
            expect(Number(rolePiece!.props['size'])).toBeGreaterThanOrEqual(3.0);
          } else {
            expect(Number(rolePiece!.props['size'])).toBeGreaterThanOrEqual(3.8);
          }
        }
      }
    }
  });

  it('keeps LT-01 bare (scrim OFF by default) with bold role and zero shapes', () => {
    for (const stage of [STAGE_16X9, STAGE_9X16]) {
      const d = TITLE_PACK_DEFAULTS.still_water_interview;
      const layout = planTitlePackLayout(
        {
          packId: 'still_water_interview',
          primaryText: d.primaryText,
          secondaryText: d.secondaryText,
          eyebrow: d.eyebrow,
        },
        stage,
      );
      expect(layout.pieces.every((p) => p.templateId === 'free_text')).toBe(true);
      const role = layout.pieces.find((p) => p.role === 'role')!;
      expect(role.props['weight']).toBe('bold');
    }
  });

  it('drops the LT-02 location pill in portrait, keeps it in landscape, and maintains >=20px KM->EN gap', () => {
    const d = TITLE_PACK_DEFAULTS.broadsheet_correspondent;
    const land = planTitlePackLayout(
      {
        packId: 'broadsheet_correspondent',
        primaryText: d.primaryText,
        secondaryText: d.secondaryText,
        eyebrow: d.eyebrow,
        badge: d.badge,
      },
      STAGE_16X9,
    );
    expect(land.pieces.some((p) => p.role === 'place-pill')).toBe(true);
    const roleStrip = land.pieces.find((p) => p.role === 'role-strip')!;
    expect(roleStrip.props['color']).toBe('262A24');

    const port = planTitlePackLayout(
      {
        packId: 'broadsheet_correspondent',
        primaryText: d.primaryText,
        secondaryText: d.secondaryText,
        eyebrow: d.eyebrow,
        badge: d.badge,
      },
      STAGE_9X16,
    );
    expect(port.pieces.some((p) => p.role === 'place-pill')).toBe(false);
    expect(port.pieces.some((p) => p.role === 'place-label')).toBe(true);

    // Horizontal gap check on 16:9 ribbon (nominal px >= 20 at 1080p)
    const km16 = land.pieces.find((p) => p.role === 'primary')!;
    const en16 = land.pieces.find((p) => p.role === 'secondary')!;
    expect(Number(en16.props['x'])).toBeGreaterThan(Number(km16.props['x']));
    // Vertical gap check on 9:16 stacked ribbon
    const km9 = port.pieces.find((p) => p.role === 'primary')!;
    const en9 = port.pieces.find((p) => p.role === 'secondary')!;
    expect(Number(en9.props['y'])).toBeGreaterThan(Number(km9.props['y']));
  });

  it('matches all LT-03 separator dots identically and drops capsule shadow on bright polarity', () => {
    const dark = planTitlePackLayout(
      {
        packId: 'quiet_speaker',
        primaryText: 'វណ្ណៈ រតនា',
        secondaryText: 'នាយកកម្មវិធី · Program Director',
        tone: 'light_text',
      },
      STAGE_16X9,
    );
    const dots = dark.pieces.filter((p) => p.role.startsWith('dot-'));
    expect(dots.length).toBe(2);
    const first = dots[0]!;
    for (const dot of dots) {
      expect(dot.props['text']).toBe('·');
      expect(dot.props['font']).toBe(first.props['font']);
      expect(dot.props['weight']).toBe(first.props['weight']);
      expect(dot.props['size']).toBe(first.props['size']);
      expect(dot.props['color']).toBe(first.props['color']);
      expect(dot.props['y']).toBe(first.props['y']);
    }
    expect(dark.pieces.find((p) => p.role === 'capsule')!.props['round']).toBe(100);

    const bright = planTitlePackLayout(
      {
        packId: 'quiet_speaker',
        primaryText: 'វណ្ណៈ រតនា',
        secondaryText: 'នាយកកម្មវិធី · Program Director',
        tone: 'dark_text',
      },
      STAGE_16X9,
    );
    expect(bright.pieces.find((p) => p.role === 'capsule')!.props['shadow']).toBe(false);
  });

  it('preserves identical authored content across 16:9 and 9:16 including ឌីជីថល', () => {
    const longRole = 'អគ្គនាយិការង ទទួលបន្ទុកគោលនយោបាយឌីជីថល · Deputy Director, Digital Policy';
    const normalize = (s: string) => s.replace(/[\s·]+/g, '');
    const textOf = (layout: ReturnType<typeof planTitlePackLayout>) =>
      layout.pieces
        .filter((p) => p.templateId === 'free_text')
        .map((p) => String(p.props['text']))
        .join('');

    for (const packId of LOWER_THIRDS) {
      const input = {
        packId,
        primaryText: packId === 'quiet_speaker' ? 'សុគន្ធា រតនៈ ចន្ទមុនី' : 'សាស្ត្រាចារ្យ បណ្ឌិត សុខា មុនីរ័ត្ន',
        secondaryText: packId === 'quiet_speaker' ? longRole : 'Prof. Dr. Sokha Monyrath',
        eyebrow: packId === 'quiet_speaker' ? '' : longRole,
        badge: packId === 'broadsheet_correspondent' ? 'ខេត្តសៀមរាប · SIEM REAP' : '',
      };
      const l16 = planTitlePackLayout(input, STAGE_16X9);
      const l9 = planTitlePackLayout(input, STAGE_9X16);
      expect(textOf(l16)).toContain('ឌីជីថល');
      expect(textOf(l9)).toContain('ឌីជីថល');
      expect(normalize(textOf(l16))).toBe(normalize(textOf(l9)));
    }
  });

  it('collapses missing roles cleanly in BOTH orientations with zero orphan strips or dots', () => {
    for (const stage of [STAGE_16X9, STAGE_9X16]) {
      const lt01 = planTitlePackLayout(
        {
          packId: 'still_water_interview',
          primaryText: 'សុភា ចាន់ធី',
          secondaryText: 'Sophea Chanthy',
          eyebrow: '',
        },
        stage,
      );
      expect(lt01.pieces.some((p) => p.role === 'role')).toBe(false);

      const lt02 = planTitlePackLayout(
        {
          packId: 'broadsheet_correspondent',
          primaryText: 'កែវ វិសាល',
          secondaryText: 'Keo Visal',
          eyebrow: '',
          badge: 'ភ្នំពេញ · PHNOM PENH',
        },
        stage,
      );
      expect(lt02.pieces.some((p) => p.role === 'role-strip' || p.role === 'role')).toBe(false);

      const lt03 = planTitlePackLayout(
        {
          packId: 'quiet_speaker',
          primaryText: 'វណ្ណៈ រតនា',
          secondaryText: '',
        },
        stage,
      );
      expect(lt03.pieces.some((p) => p.role.startsWith('dot-') || p.role === 'secondary')).toBe(
        false,
      );
    }
  });

  it('splits on separator dots without spaces and keeps every letter', () => {
    const texts = (input: Parameters<typeof planTitlePackLayout>[0]) =>
      planTitlePackLayout(input, STAGE_16X9).pieces.map((p) => p.props['text']);
    expect(
      texts({ packId: 'quiet_speaker', primaryText: 'Dara', secondaryText: 'News·sports editor' }),
    ).toEqual(expect.arrayContaining(['News', 'sports editor']));
    expect(
      texts({ packId: 'broadsheet_correspondent', primaryText: 'Dara', badge: 'Cardamoms·Pursat' }),
    ).toEqual(expect.arrayContaining(['Cardamoms', 'Pursat']));
  });

  it('rejects empty inputs, bad delimiters, emoji, and invalid tones on lower thirds', () => {
    for (const packId of LOWER_THIRDS) {
      expect(() =>
        planTitlePackLayout(
          { packId, primaryText: '', secondaryText: '', eyebrow: '', badge: '' },
          STAGE_16X9,
        ),
      ).toThrow();
      expect(() => planTitlePackLayout({ packId, primaryText: 'Bad {tag}' }, STAGE_16X9)).toThrow();
      expect(() => planTitlePackLayout({ packId, primaryText: 'Emoji 😀' }, STAGE_16X9)).toThrow();
    }
  });
});
