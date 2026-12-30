# Long-source export seeking verification and A/V priming fix (#113)

Date: 2026-12-31. Base commit: `main` at `7e3761c` (includes input-side `-ss` from #125 / `be05abe`).
Environment: Linux, Node `v22.23.2`, FFmpeg `8.0.1` (`libx264`, `libass`), 12 CPU cores (`10` export threads), `KATOR_EXPORT_ENCODER=software`.

## Findings

1. **Input-side seeking (#125) already eliminates full-source decoding on late cuts:** `apps/server/src/media-export.ts` emits `-ss <effectiveSourceIn>` and `-t <readDur>` before `-i` and trims before spatial masks (`drawbox`/`gblur`). Across a generated 30-minute (`1800 s`, `1920x1080`, `24000/1001` fps, GOP `250`, `bf=3`, `19.1 MB`) MKV outside Git, export wall time is flat across early (`5 s`), middle (`900 s`), and late (`1682 s`) 76-second (`1822`-frame) cuts.
2. **Real regression found and fixed — `+21 ms` A/V desync on Matroska exports with AAC priming:** On FFmpeg `< 8.1` (including `8.0.1` here), Matroska reports AAC priming as a negative `container.start` (e.g. `-0.021 s`). Without `-copyts`, FFmpeg shifts both streams forward by `+0.021 s`; `setpts=PTS-STARTPTS` strips `+0.021 s` on video while `atrim=start=0` keeps the audio shifted early by `21 ms` of priming, making every exported audio burst arrive `+20.8 to +21.0 ms` late.
   - **Before fix (`src/long-source-export.test.ts` on `7e3761c`):**
     - `MKV 23.976 early` (`startFrame=90`): `A-V = +20.8 ms`
     - `MKV 23.976 middle` (`startFrame=690`): `A-V = +20.8 ms`
     - `MKV 23.976 late` (`startFrame=1290`): `A-V = +20.8 ms`
     - `MKV 29.97 late` (`startFrame=1020`): `A-V = +21.0 ms`
     - (`MP4 23.976` early/middle/late passed.)
   - **Fix (`apps/server/src/media-export.ts`):** Add a per-plan `inventoryCache` (`getInventory`) and compute `startShiftSec = containerStartSec < 0 ? Math.max(0, videoStartSec - containerStartSec) : 0` once per asset via `needsExplicitAudio` + `resolvePlaybackAudioFromInventory` (avoiding double `inventories.get()` probes and leaving legacy non-Matroska assets unprobed). Apply `startShiftSec` to `readDur` and video/audio `localIn`/`localOut`, including `pictureOnly` and `data-kator-audio="off"` Matroska video clips (without running audio-stream selection). In `tryBuildStreamCopyArgs()`, keep re-encoded audio trimming from `0` because `-c:v copy` retains FFmpeg's negative-start shift on the video stream (empirically verified: shifting re-encoded audio to `0.021` caused `-20.7 ms` divergence; keeping `0` kept `+0.3 ms`). On FFmpeg `8.1+` (where `container.start` is `0`), `startShiftSec` is `0` with no behavior change.
   - **After fix:** All 8 tests in `long-source-export.test.ts` and all 8 in `media-export.test.ts` pass (`16/16`), along with `@kator/server` typecheck and Prettier (covering early/middle/late MP4 and MKV cuts with `|A-V| < 10 ms`, `+40 ms` audio delay, solid mask + ASS captions, `0.5x`/`2x` speed, fade overlap transition, parallel chunked late MKV export, single `inventories.get()` call per MKV asset / `0` for legacy MP4, `60 fps` `pictureOnly` and `data-kator-audio="off"` final-frame identity, and zero-start stream-copy video with re-encoded audio). Prior commit `648fa33` also passed `speed-link-export.test.ts`, `gate6-export-parity.test.ts`, and `matroska-import.test.ts` (`52/52`).

## Long-source benchmark (generated outside Git; fixture setup excluded)

Source: synthetic `1800 s`, `1920x1080`, `24000/1001` fps, H.264 (`-g 250 -bf 3 -crf 32 -preset ultrafast`) + AAC stereo (`64k`) MKV (`19.1 MB`), deleted after run. Output reel length: `75.993 s` (`1822` frames at `24000/1001` fps).

### Standalone FFmpeg comparison (no `-ss` vs input `-ss`; concurrent test load present)

| Case | Elapsed | vs reel | Output | Frames | `vDur` / `aDur` |
| --- | --- | --- | --- | --- | --- |
| No `-ss`, late `1682 s` (`1080x1920` + solid mask) | `88.76 s` | `1.17x` | `1080x1920` | `1822` | `75.993` / `75.992` |
| Input `-ss`, early `5 s` (`1080p` plain) | `29.64 s` | `0.39x` | `1920x1080` | `1822` | `75.993` / `75.992` |
| Input `-ss`, middle `900 s` (`1080p` plain) | `24.56 s` | `0.32x` | `1920x1080` | `1822` | `75.993` / `75.992` |
| Input `-ss`, late `1682 s` (`1080p` plain) | `21.57 s` | `0.28x` | `1920x1080` | `1822` | `75.993` / `75.992` |
| Input `-ss`, late `1682 s` (`1080x1920` + solid mask) | `33.87 s` | `0.45x` | `1080x1920` | `1822` | `75.993` / `75.992` |
| Input `-ss`, late `1682 s` (`1080x1920` + solid mask + captions) | `29.97 s` | `0.39x` | `1080x1920` | `1822` | `75.993` / `75.992` |
| Input `-ss`, late `1682 s` (`1080x1920` + blur mask + captions) | `32.29 s` | `0.42x` | `1080x1920` | `1822` | `75.993` / `75.992` |

### Actual `MediaExportManager` (unloaded, post-fix, original SHA-256 verified unchanged)

| Case | `-ss` arg | Elapsed | vs reel | Size | Frames | `vStart` / `aStart` |
| --- | --- | --- | --- | --- | --- | --- |
| Early `5 s`, `1080p` plain (`CHUNKS=1`) | `5.005000` | `12.41 s` | `0.16x` | `1920x1080` | `1822` | `0` / `0` |
| Middle `900 s`, `1080p` plain (`CHUNKS=1`) | `899.982417` | `11.31 s` | `0.15x` | `1920x1080` | `1822` | `0` / `0` |
| Late `1682 s`, `1080p` plain (`CHUNKS=1`) | `1682.013667` | `11.82 s` | `0.16x` | `1920x1080` | `1822` | `0` / `0` |
| Late `1682 s`, `1080x1920` + mask + captions (`CHUNKS=1`) | `1682.013667` | `30.46 s` | `0.40x` | `1080x1920` | `1822` | `0` / `0` |
| Late `1682 s`, `1080x1920` + mask + captions (`CHUNKS=auto`) | `1682.013667` | `23.62 s` | `0.31x` | `1080x1920` | `1822` | `0` / `0` |

## Limitations and notes

- The synthetic `19.1 MB` MKV is much simpler to decode and encode than the `2.8 GB` real episode from [Trial 1A phase C](phase-c.md), so absolute seconds are not directly comparable to Trial 1A's `266.9 s`. Within-fixture ratios demonstrate flat seek cost across `5 s`, `900 s`, and `1682 s` and a `2.62x` speedup vs omitting `-ss` on the `1080x1920` masked export (under concurrent load).
- Full real-episode re-measurement on Windows reference hardware and `media-proxy.ts` priming alignment remain outside this PR.
- No Gate 6 or Trial 1A acceptance is claimed by this record.
