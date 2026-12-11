# Kator brand guidelines

Status: approved name and icon direction; v0.1 working production assets (2026-12-07).

Kator (កាត់ត) comes from the Khmer expression for cutting and joining/editing footage. Use Kator in prose, `kator` for the wordmark, CLI and repository; Kat Tor is the approximate pronunciation guide. Tagline: **Cut. Join. Create.** Description: The open-source video editor for humans and agents.

## Mark

The approved user-supplied concept has an off-white K and a separate lime chevron on a black rounded square. `assets/brand/logo.svg` is a manually reconstructed flat vector, based on the visible geometry, not an exact extraction from the rendered mockup. The bevel and shadow are promotional-only. `symbol.svg` is for dark backgrounds; `monochrome.svg` is light on transparent; `monochrome-dark.svg` is dark on transparent; `light.svg` is the light app tile. The outlined lowercase wordmark and lockup are working assets, not separately approved typography. Do not distort, rotate, add gradients, or close the diagonal gap. Keep clear space of at least 1/8 mark width. Raster PNG assets (`assets/brand/icons/icon-{16,24,32,48,64,128,256,512,1024}.png`) and Windows `assets/brand/icons/kator.ico` are exported deterministically from `assets/brand/logo.svg` and checked at 16–48 px for legibility; artwork/name clearance for the underlying reference concept remains pending before official distribution.

## Colors and typography

| Token | Value | Use |
| --- | --- | --- |
| Carbon | `#171916` | App tile and dark surface |
| Graphite | `#292D28` | Secondary surfaces |
| Lime | `#D3EF8D` | Brand emphasis; not the sole state cue |
| Chalk | `#F0F2E9` | Foreground on dark |

These are adopted working values from the earlier palette proposal, not sampled colors. Use Inter for Latin UI (system fallback), Noto Sans Khmer for Khmer text if appropriately licensed. The wordmark uses outlined Inter Display Bold where available. One font binary is bundled, for the Phase 0 video templates only: Inter 4.1 SemiBold, unmodified, with its SIL Open Font License 1.1 (`apps/server/assets/fonts/`, approved by the owner on 2026-12-11; see [third-party notices](THIRD_PARTY_NOTICES.md)). The UI still uses system fonts. Bundle no other font without review. Verify font licenses before distributing them. Verify actual text/background contrast and focus indicators in the application. Avoid decorative AI motifs, excessive borders and gradients.

## Brand usage and naming clearance

The [trademark and brand usage policy](TRADEMARK.md) governs identification of the official project and independent distributions. These visual guidelines do not restrict MIT copyright permissions or lawful descriptive use.

Repository intended `davidsokha/kator`; CLI `kator`; packages `@kator/*`; project folder `.kator`; preferred domain `kator.video`. None of these names imply reservation, registration or trademark clearance. Preliminary public search found existing KATOR marks; review relevant markets, goods/services and logo similarity, and verify rights to the supplied logo before publication. Do not publish packages or buy domains as part of feasibility.
