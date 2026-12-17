# Trial 1 — Short-Drama → Khmer Reel (Offline Preparation)

This note tracks offline preparation for **Trial 1: Short-Drama → Khmer Reel** per [flagship workflows](flagship-workflows.md). It does not alter Phase 0 contracts or add P1 schema/runtime code ahead of the live canonical 30-second demonstration.

## What Phase 0 Already Supports (Verified)

- **Portrait stage (`9:16`):** `setStage` (`width: 1080, height: 1920`) in preview and authoritative FFmpeg MP4 export.
- **Multi-track video & audio composition:** `v1` base drama clip(s), `v2` image/badge/template overlay, independent audio track (`a1`), track mute/hide/lock, trims, splits, and rational timing.
- **Proposal review & integrity:** Non-destructive Before/After preview, whole-proposal approve/reject, stale-revision `409` refusal, property/track locks, checkpoint restore, and read-only original media preservation.
- **D12 templates:** `editorial_title`, `lower_third`, and `callout` with bundled `Inter` font.

## Owner Inputs Needed to Start Trial 1

1. **Permitted short-drama source clip(s)** (external directory outside Git, e.g. `~/kator-media/trial-1/`).
2. **Target Khmer script / timed caption lines** (with in/out timestamps in `km` text).
3. **Optional episode badge / logo PNG** (transparent PNG with cleared rights).
4. **Optional Khmer voiceover audio** (WAV/MP3/AAC, or synthesized offline via the VoxPocket Khmer pipeline documented in [docs/research/voxpocket-khmer](research/voxpocket-khmer/README.md)).

## Minimal v0.1 Scope Required Beyond Phase 0

1. **Khmer font audit & bundling:** Verify license/redistribution for `Kantumruy Pro` or `Noto Sans Khmer` and pin shaping/line-breaking tests.
2. **Source-space subtitle mask:** Bounded solid matte / fixed-region blur bound to source clip ID (`coordinateSpace: "source"`) to cover burned-in source subtitles before vertical crop/reframe.
3. **Timed Khmer `caption` primitive:** Shared cached transparent raster asset per resolved caption line for preview/export parity.
4. **Named export ranges:** Rational half-open cutdown ranges for exporting multi-part reels from one drama timeline.
