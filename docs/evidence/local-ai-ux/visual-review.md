# Local AI prototype — visual review

**Date:** 2026-12-16  
**Prototype:** development-only `?local-ai=1` route in `apps/web/src/editor/local-ai/`  
**Status:** review evidence for the owner. Not an automated visual baseline and not visual approval.

## Coverage

All five candidate mockups were rendered at every condition below with Chromium (installed Chrome,
dark theme, reduced motion) and synthetic representative data.

| Condition | CSS viewport | DPR | Files |
| --- | --- | ---: | --- |
| Laptop standard | 1366 × 768 | 1.00 | `review/1366x768--{media,dialogue,audio,voices,settings}.png` |
| Desktop standard | 1920 × 1080 | 1.00 | `review/1920x1080--{...}.png` |
| Large desktop | 2560 × 1440 | 1.00 | `review/2560x1440--{...}.png` |
| Windows 125% (1920 × 1080 physical) | 1536 × 864 | 1.25 | `review/125pct-1920--{...}.png` |
| Windows 125% (1366 × 768 physical) | 1093 × 614 | 1.25 | `review/125pct-1366--{...}.png` |

Raw measurements are in [`review/metrics.json`](review/metrics.json). The primary mockups in the parent
folder were refreshed at 1600 × 1000 after the fixes below.

## Measured layout

| Condition | Scene | Center width | Right width | Preview stage | Timeline height | Dialogue table (client/scroll) | Character rail | Settings modal |
| --- | --- | ---: | ---: | --- | ---: | --- | --- | --- |
| 1366 × 768 | Media | 766 | 350 | 683 × 384 | 244 | — | — | — |
| 1366 × 768 | Dialogue / Dubbing | 456 | 660 | 424 × 239 | 244 | 659 / 659 | collapsed | — |
| 1366 × 768 | Separation | 776 | 340 | 683 × 384 | 244 | — | — | — |
| 1366 × 768 | Local AI | 766 | 350 | 683 × 384 | 244 | — | — | 840 × 720 |
| 1920 × 1080 | Media | 1272 | 368 | 1065 × 599 | 341 | — | — | — |
| 1920 × 1080 | Dialogue / Dubbing | 860 | 780 | 828 × 466 | 341 | 559 / 559 | 220 | — |
| 1920 × 1080 | Separation | 1280 | 360 | 1065 × 599 | 341 | — | — | — |
| 1920 × 1080 | Local AI | 1272 | 368 | 1065 × 599 | 341 | — | — | 840 × 980 |
| 2560 × 1440 | Media | 1912 | 368 | 1488 × 837 | 463 | — | — | — |
| 2560 × 1440 | Dialogue / Dubbing | 1500 | 780 | 1468 × 826 | 463 | 559 / 559 | 220 | — |
| 2560 × 1440 | Separation | 1920 | 360 | 1488 × 837 | 463 | — | — | — |
| 2560 × 1440 | Local AI | 1912 | 368 | 1488 × 837 | 463 | — | — | 840 × 980 |
| 125% · 1536 × 864 | Media | 888 | 368 | 812 × 457 | 267 | — | — | — |
| 125% · 1536 × 864 | Dialogue / Dubbing | 476 | 780 | 444 × 250 | 267 | 559 / 559 | 220 | — |
| 125% · 1536 × 864 | Separation | 896 | 360 | 812 × 457 | 267 | — | — | — |
| 125% · 1536 × 864 | Local AI | 888 | 368 | 812 × 457 | 267 | — | — | 840 × 816 |
| 125% · 1093 × 614 | Media | 761 | 332 | 416 × 234 | 240 | — | — | — |
| 125% · 1093 × 614 | Dialogue / Dubbing | 473 | 620 | 416 × 234 | 240 | 619 / 619 | collapsed (drawer) | — |
| 125% · 1093 × 614 | Separation | 773 | 320 | 416 × 234 | 240 | — | — | — |
| 125% · 1093 × 614 | Local AI | 761 | 332 | 416 × 234 | 240 | — | — | 840 × 566 |

All 25 captures reported zero document horizontal or vertical overflow and no page errors. No panel
or action overflowed the workspace.

## Review observations

### Khmer readability

- Dialogue Khmer cells use the caption Khmer font at 14 px with 1.65 line height; the preview
  subtitle uses the same family and scales with the stage via container units. Khmer stacks and
  subscripts stayed intact at every condition; the 1093 × 614 capture is the tightest but remains
  legible at 125% scaling.
- Two longer Khmer lines wrap naturally inside the 124 px column at 1920/2560; they remain
  readable and are not clipped. At 1366 and below the untreated rail is collapsed, giving the
  table 619–659 px and fewer wrapped lines.
- Accessibility note: the visual review does not claim assistive-technology or native Khmer
  listener validation.

### Bilingual table density

- At 1920 and 2560 the table holds its six columns in 559 px beside the 220 px character rail with
  no horizontal scroll. Rows are compact but preserve a 26 px control target and visible focus.
- At 1366 and below, the character rail collapses to an on-demand inspector so the table receives
  the full 620–660 px right panel. All eight rows, the status banner and the generation bar are
  visible at 1366 × 768.
- At 1093 × 614 (125% on a 1366 display) the table fills 619 px; six rows are visible and the
  remainder scrolls inside the table region. The status banner occupies two lines; no action is
  hidden or clipped.
- Column widths were reduced by 4 px total to eliminate a 1 px horizontal scrollbar at 1920/2560.

### Preview size

- Preview stage is 16:9 and scales with available center space: 683 × 384 at 1366 media/audio,
  424 × 239 at 1366 dialogue, 828 × 466 at 1920 dialogue, 444 × 250 at 125% on 1920, 416 × 234 at
  125% on 1366. The monitor never collapses or overflows.
- The dialogue layout now collapses the character rail at ≤ 1400 px and uses a 660 px right panel
  (620 px below 1200 px), improving the 1366 dialogue preview from 324 × 182 to 424 × 239.
- Transport controls keep play/pause, line/frame stepping, timecode and Original/Dubbed compare
  visible at the narrowest condition; skip-to-start/end collapse below 1360 px.

### Timeline visibility

- Timeline stays visible with every track row at all conditions: 244 px at 1366, 341 px at 1920,
  463 px at 2560, 267 px at 125% on 1920, 240 px at 125% on 1366. The five-track separation state
  (S1, V1, A1, A2, A3) fits at every condition, including A3 at 1093 × 614.
- At ≤ 1200 px the track rows tighten to 32 px and the long hint hides so V1, S1, A1, A2 and A3 all
  stay on screen without vertical clipping.
- Generated speech clips remain ordinary trimmed/labelled audio clips; waveform/filmstrip
  decoration stays subordinate to labels.

### Simplicity and settings

- Local AI settings fit 840 px wide at every condition. At 1920 × 1080 and 2560 × 1440 the
  980 px modal shows all seven packages, the inventory note, the licence notice and the Hardware
  preference together; smaller viewports scroll the content while keeping the sidebar fixed.
- No permanent AI sidebar, second timeline, new global navigation or duplicate editor surface is
  introduced. The prototype strip is the only review-only chrome and is not part of the proposed
  product UI.

## Adjustments made from the review

1. Character rail is collapsible and defaults collapsed at ≤ 1400 px; it opens on demand as an
   overlaid contextual inspector and clicking a character reopens it. Below 1200 px the media
   sidebar also collapses by default and the timeline tightens so all tracks remain visible.
2. Voice generation prerequisites are enforced in the prototype: model installed, Stage C3
   acceptance accepted, and character reference authorized. Because VoxPocket acceptance is
   pending, generation actions are disabled with an explicit notice while voice assignment and
   preview remain available.
3. Translation review is tracked separately from audio generation (`review` vs `generation`).
   Editing original text flags review without discarding accepted audio; **Mark reviewed** clears
   it; completed tasks never overwrite review or newer manually translated text.
4. Separation now shows **Restore original soundtrack** beside the added status, above the
   component controls. Restoring removes A2, unmutes A1 and unlocks its mute/solo toggles.
5. **Identify speakers** now changes simulated transcription: off clears speaker assignments and
   reports that speakers were not identified; on restores the captured groupings with a grouping
   notice.
6. Settings modal height was increased so the full inventory and hardware preferences are visible
   together at desktop heights.

## Second visual review corrections

The owner inspected all 25 captures at `bf21555` and returned three visual findings plus one copy
recommendation. All were corrected and every primary mockup and review capture was refreshed:

| Finding | Correction | Verification |
| --- | --- | --- |
| P1 — default OCR rectangle sat above the Chinese subtitle text | Default OCR region is `{ x: 29, y: 75, w: 42, h: 19 }`, enclosing the subtitle with padding at every condition. | The subtitle bounding box is fully inside the region in all five media captures; measured padding is 23 px top / 15 px bottom at 1366, 41 px top / 24 px bottom at 1920, 75 px / 33 px at 2560, 29 px / 18 px at 125% on 1920 and 6 px / 9 px at 125% on 1366. |
| P1 — A3 Khmer dialogue track clipped at 1093 × 614 | Base timeline minimum raised to 244 px; compact timeline minimum raised to 240 px with 32 px rows. Responsive media rules were moved after base rules so compact overrides actually apply. | All track rows are inside the timeline in every capture; in the 1093 × 614 separation capture the last row bottom is 219 px inside the 240 px timeline (previously 241 px against 218 px). |
| P2 — `Unassigned` voice label touched the `Missing voice` badge at 125% | Empty Voice cells now show `None` (with title `No voice assigned`) instead of `Unassigned`. | Measured gap from the voice text to the status badge is 43 px at 1093 × 614 (48 px at 1366, 36 px at 1920/2560 and 125% on 1920). |
| Copy — internal acceptance terminology in user-facing text | Generation notice now reads: “Khmer voice generation isn't available yet. You can still assign voices and review dialogue.” Settings model notes, notice and Advanced voice hint use plain availability wording. | Technical Stage C3 acceptance details remain in documentation and decision records only; the prototype tests assert the new notice. |

The 1366 × 768 and Windows 125% captures were inspected again after the corrections; the design
decisions are unchanged.

## Open items

- Visual approval remains with the owner; these captures are candidates, not approved baselines.
- At 2560 × 1440 the interface keeps Kator's guideline type scale (12–14 px UI text, 14 px Khmer)
  and fixed 280/780 px side columns, so OS display scaling (125–150%) is still expected on large
  monitors, matching the existing editor rather than introducing a separate scale.
- Production implementation must not promote `LocalAiPrototype.tsx`; it should reuse
  `TranscriptPanel`, the subtitle table, audio inspector, timeline clips, revision history and one
  shared local-processing task interface, following the PR A–I sequence.
