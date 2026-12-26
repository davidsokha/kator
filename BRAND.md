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
| Lime | `#D3EF8D` | Brand mark, the editor's Export action, the header's Restart to update button and the preview's bounding box; not a general interface accent, and not the sole state cue |
| Chalk | `#F0F2E9` | Foreground on dark |

These are adopted working values from the earlier palette proposal, not sampled colors. Use Inter for Latin UI (system fallback), Noto Sans Khmer for Khmer text if appropriately licensed. The wordmark uses outlined Inter Display Bold where available. The Phase 0 video templates use unmodified Inter 4.1 SemiBold (owner-approved on 2026-12-11). Free-text titles also use Inter Regular and ExtraBold, Noto Serif, and Noto Serif Khmer, all unmodified. The experimental caption renderer, caption editor, and Khmer UI typography use unmodified Noto Sans Khmer (`NotoSansKhmer-Regular.ttf` and `NotoSansKhmer-Bold.ttf`) under ADR-P1-01 and ADR-L10N-01. All bundled font files and their SIL Open Font License 1.1 notices are in `apps/server/assets/fonts/` (see [third-party notices](THIRD_PARTY_NOTICES.md)). Latin UI still uses Inter/system fallback. Bundle no other font without review. Verify font licenses before distributing them. Verify actual text/background contrast and focus indicators in the application. Avoid decorative AI motifs, excessive borders and gradients.

## Brand usage and naming clearance

The [trademark and brand usage policy](TRADEMARK.md) governs identification of the official project and independent distributions. These visual guidelines do not restrict MIT copyright permissions or lawful descriptive use.

The owner confirmed the following public identity on 2026-12-12:

| Identifier | Official value |
| --- | --- |
| Domain | `kator.app` |
| GitHub organization | [kator-app](https://github.com/kator-app) |
| npm scope | `@kator-app/*` |
| CLI and repository name | `kator` |
| Project folder extension | `.kator` |

The domain, organization and npm scope are secured per the owner. The current source repository is still [davidsokha/kator](https://github.com/davidsokha/kator), and private workspace packages still use `@kator/*`. The namespace migration, repository transfer and minimal site deployment are tracked in [issue #53](https://github.com/davidsokha/kator/issues/53); do not treat those steps as complete or rewrite historical acceptance evidence. No npm publishing, hosted product service or release is authorized by this naming decision.

Reservation or registration of these identifiers does not establish trademark clearance. Preliminary public search found existing KATOR marks; review relevant markets, goods/services and logo similarity, and verify rights to the supplied logo before official distribution.
