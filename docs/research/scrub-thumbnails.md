# Scrub thumbnails for long sources: extraction spike

Status: research completed. The owner approved approach C (the [implementation and validation](#implementation-and-validation-approach-c) is below), and this optimization workstream is now frozen. Owner-approved on 2026-12-15 after [Trial 1A phase B](../evidence/trial-1a/phase-b.md), finding 7: the editor's scrub contact sheet for a full episode never completes, because sampling the whole file takes longer than the fixed 120 s FFmpeg limit.

Scope: the editor's scrub contact sheet (`ensureContactSheet`, 60 tiles of 160x90). The agent's frame-accurate `get_contact_sheet` tool and frame sheets are out of scope and unchanged.

## Method

- **Source.** The Trial 1A episode: 65 minutes, 1080p H.264 at 24000/1001 fps, in Matroska, used read-only and in place. Kator's rule gives a sheet interval of 65.5 s, 60 tiles, laid out 10x6.
- **Proxy.** Built with Kator's own `buildProxyFfmpegArgs`, using the same encoder (`h264_nvenc`) and audio choice as the editor. It has the same byte size as the editor's proxy (1,037,597,578 bytes) and a keyframe every 12 frames (0.5 s). It took 388 s to build.
- **Machine.** Intel i7-8750H (12 threads), GTX 1050, FFmpeg 8.0.1, ext4. Other sessions' work was running: load average 7.9 to 18.5 at the start of each run. Each approach ran 3 times, interleaved (C, B, D, A per round). Ranges are shown; they are not benchmarks for an idle machine.
- **What was recorded.**
  - Wall time.
  - CPU seconds (user plus system of all FFmpeg processes).
  - Peak resident memory of any one FFmpeg process.
  - For the seek approaches, each tile's decoded timestamp (`showinfo` with `-copyts`).
  - Per-tile PSNR against an exact reference.
- **Reference.** For each tile k, the frame at exactly k × 65.5 s, found by accurate seek in the original with its decoded time checked. This is the time the editor maps to tile k: `resolveContactSheetTile` uses `round(offset / interval)`.
- **Cancellation.** A running FFmpeg was stopped with SIGKILL, as Kator's `runFfmpeg` does.
- **Privacy.** Frames, tiles and the proxy stayed outside the repository and were deleted afterwards. Only numbers are recorded here.

| | Approach | Wall time | CPU time | Peak memory |
| --- | --- | --- | --- | --- |
| A | Original, full decode with `fps=1/65.5` (Kator today) | 235–398 s | 1677–1780 s | 213 MB |
| B | Proxy, full decode with `fps=1/65.5` | 70–113 s | 408–431 s | 124 MB |
| C | Proxy, one accurate seek per tile (`-ss t -i proxy`, one FFmpeg per tile), then one FFmpeg to tile | **10.5–11.8 s** | **18–19 s** | **112 MB** |
| D | Original, one accurate seek per tile, then tile | 20.5–23.8 s | 83–86 s | 194 MB |

## Timestamp correctness

- **C and D.** Every tile, in all three runs, is the first frame at or after its target time. The error is 0 to 41.4 ms, which is less than one frame (41.7 ms).
- **C against the exact reference.** C's tiles match the reference from the original at a minimum of 31.5 dB and a median of 42.7 dB, across 60 tiles and 3 runs. The remaining difference is the proxy's 540p encode and the sheet's JPEG compression. D, the same method on the original, matches exactly.
- **A and B: a defect that exists today.**
  - Their tiles match none of the reference tiles: every tile is below 30 dB, with a median of 13.5 dB.
  - Probing showed that the `fps` filter puts into tile k the last frame before (k + ½) × interval, matching at 32 to 36 dB (JPEG level), so each tile shows the picture about half an interval later than the editor's mapping assumes.
  - For this episode that is about 32.7 s.
  - For a source of 30 s or less, the interval is 0.5 s and the offset is at most a quarter second, which is why short-clip tests do not show it.
  - B's tiles match A's at 42.0 dB: the same frames.

## Cancellation

- **A.** Killed 20 s in, FFmpeg exited 31.8 ms after the signal and left no output.
- **C.** Killed mid-seek, one tile's FFmpeg exited 1.9 ms after the signal and left no output.
- **Between tiles.** C runs as 61 short processes, so a cancel between tiles needs no kill at all. At most one tile's work (well under a second here) runs after a cancel is asked.

## Findings

1. **Today's approach (A) cannot finish within its 120 s limit on this machine, and its tiles are at the wrong times for long sources.** It decodes all of about 94,000 frames to keep 60.
2. **Decoding the whole proxy (B) is 2 to 4 times faster than A.** It still decodes every frame, exceeded 60 s in every run, and keeps A's half-interval timing error.
3. **Seeking per tile in the verified proxy (C) is 20 to 37 times faster than A, with about 1 % of its CPU time.**
   - It took 10.5 to 11.8 s and 18 to 19 CPU seconds, against A's 1677 to 1780.
   - It has the lowest memory and is within one frame of every target time.
   - Its cost grows with the number of tiles (60), not with the length of the source. With a 0.5 s keyframe interval, each seek decodes at most 12 low-resolution frames.
4. **Seeking in the original (D) is also fast and exact**, at 20.5 to 23.8 s. Its cost depends on the original's keyframe spacing: in this file, keyframes are irregular and seconds apart. It also needs the original's integrity to be checked again.

## Recommendation (for owner decision; not implemented)

Build the editor's scrub contact sheet by seeking per tile in the verified preview proxy (approach C), and only once that proxy is ready. That is already the order since #100.
- **Timing.** Sample tile k at exactly k × interval, which also corrects today's half-interval offset.
- **Integrity.** Key the sheet to the proxy, not the original. The proxy is already verified against the original's timing and frames, so the sheet would not need a second SHA-256 of the 2.8 GB original inside the shared slot (about 18 s in the phase B follow-up).
- **Time limit.** Bound each tile seek and the whole sheet with fixed limits sized from this measurement, for example a few seconds per tile. Do not use the proxy's footage-length formula.
- **Cancellation.** Check for a cancel between tiles.
- **Unchanged.**
  - Sources without a proxy, and short sources, keep today's path.
  - The agent's frame-accurate contact-sheet tool, frame sheets and the exact-frame handoff when the playhead is released are untouched.

**Open questions:**
- Whether one FFmpeg process with 60 seeking inputs beats 61 processes. This was not measured.
- The behaviour on the Gate 6 reference Windows machine. This is not measured.
- The timing on an idle machine. This is not measured.

## Implementation and validation (approach C)

Owner-approved on 2026-12-15, with these constraints:
- Use the existing verified proxy, one accurate seek per tile, and at most 60 tiles at k × interval.
- Run the seeks one after another in the existing job slot.
- The cache identity is the proxy's identity, the sampling parameters and the algorithm version.
- Lease the proxy throughout the build, terminate the running FFmpeg on cancel, and also check for a cancel between tiles.
- Publish atomically, and don't hash the original again.
- Never fall back to decoding the original.
- Fixed limits: 5 s per tile and 60 s per sheet.
- The agent tool and short or non-proxy sources are unchanged.

The design is in [media preparation §12](../media-preparation.md#12-long-source-preview-readiness-adr-m1-03).

**Real-episode run.** Same episode and the same machine. The real launcher and editor ran with the extended profile, on a new project with an empty cache, at load average 4.4 to 13 from other sessions' work. Single observations. FFmpeg job kinds were read from the process table every 100 ms, and command lines were not kept.

| Check | Result |
| --- | --- |
| Sheet ordering | Requested when the preview was ready. Its FFmpeg ran after the preview's (preview encode ended 645.5 s; tile seeks 722.8 to 733.0 s) |
| Generation time, request to metadata | 10.9 s (cold run); 15.6 s (second cold run, after the proxy was rebuilt) |
| Shared-slot occupancy | About 10.2 s, from first tile seek to end of tiling, cold run |
| Tiles | 60, as a 1600x540 sheet; each tile's decoded time was checked in Kator to be within one frame after k × 65.5 s |
| Tiles against the original | All 60 served tiles match the exact frame at k × 65.5 s from the original: minimum 30.6 dB, median 35.9 dB, none below 30 dB. Against the frame half an interval later, where today's full-decode sheet looks, the median is 13.5 dB. Every tile is closer to its exact frame |
| Scrubbing in the editor | Sheet tiles shown in 20 of 20 samples during each ruler drag. With the timeline fitted, the drag crossed tiles 0 and 1 (2 distinct tiles) |
| Exact-frame handoff on release | Overlay removed. The video settled at 19.8125 s for a playhead at 19.8115 s, and at 79.2468 s for 79.2458 s: 1 ms, within one frame (41.7 ms) |
| Warm reopen | Metadata in 10 ms and the image in under 1 ms from cache; no sheet FFmpeg ran |
| Proxy and sheet evicted | 409 `PREVIEW_PROXY_NOT_READY` in 12 ms; no decode of the original started |

- **Unit and integration tests** (`proxy-scrub-sheet.test.ts`, with real FFmpeg on a synthetic short-GOP proxy):
  - layout;
  - the one-frame timing rule;
  - building, single publication and reuse;
  - a sheet kept after its proxy is evicted;
  - refusal without a proxy;
  - refusal of a wrongly timed tile (the test fails when the timing check is removed);
  - cancellation and the fixed sheet limit, leaving no sheet, temporary file or scratch folder.
- **Web tests.** The proxy-sourced sheet is requested for proxy-played clips, Matroska included.
- **Measurement gaps.** The first two drags in the run missed the ruler and are not counted. The ruler of a 65-minute episode is 187,752 px wide at default zoom, and 46,956 px after "Fit timeline to view". The driver aimed at a fraction of that width, which was off screen. The later drags stayed within the visible part.
- **Not done.** An idle-machine measurement, and the Windows reference machine.
- **Observation, not changed.** "Fit timeline to view" does not fit a 65-minute episode in the window.

