# Trial 1A, phase A: real MKV drama episode (partial, not accepted)

Date: 2026-12-14 to 2026-12-15. Code: `main` at `41333a6` (includes the MKV import PR, #81). This records one partial run of [Trial 1A](../../launch-checklist.md). **Trial 1A is not accepted.** Only the machine-checkable first half was run; the human steps and the export were not.

## Footage and rights

- One episode of a commercial streaming series, as a Matroska file on the owner's local drive: H.264 1920x1080 at 24000/1001 fps, one AAC stereo audio stream, six SubRip text subtitle streams (Korean, Korean SDH, English, English SDH, Japanese, Chinese Traditional), 3906.653 s (about 65 minutes), 2.8 GB.
- The owner directed this file to be used. **The owner has not provided a written rights statement**, which the launch checklist asks for. This run is therefore recorded as owner-directed local use only; it does not establish permission to use the footage.
- **Temporary processing, not retention.** The pipeline processed the private media during the run: it read the file in place and read-only on its own drive, and it wrote derived files (a 989 MiB proxy, extracted WAVs, acquired transcripts, peaks) into scratch and runtime folders. Those were deleted after the run. Nothing was copied into the repository and nothing derived from the content is committed here. No subtitle text, frame or audio was printed into this record. File names, paths and hashes are not recorded.
- **Egress is not verified.** The harness code only made requests to its own loopback server, but no network capture was taken, so zero egress is not claimed.

## Environment

Linux, Node 22, FFmpeg 8.0.1, 12 cores, source on a mounted 1 TB drive, derived files on a RAM-backed `/tmp`. **The machine was loaded by other work during the whole run (load average 11 to 28 on 12 cores)**, so every duration below is a single-run observation under contention, not a benchmark and not a bound in either direction. Run once; no repeats.

## Results

| Step | Result |
| --- | --- |
| Import into an existing project (revision-checked) | Passed. Registered as `container: matroska`; the lone audio stream (index 1, AAC) selected automatically; 21.0 s (includes the SHA-256 of 2.8 GB) |
| Audio track state | `selected`, 1 track, no choice required |
| Stream inventory, subtitle sources | 6 text tracks listed, all `supported` |
| Acquire embedded transcripts | All 6 acquired as `current`: 808, 1140, 815, 1140, 664 and 806 cues; about 17.7 s each |
| Waveform peaks | Passed, 18.8 s |
| Audio extraction `analysis-v1` and `editing-v1` | Both `ready`; duration check `container-upper-bound`, deltas -464 and -1392 samples, inside tolerances 2402 and 7201 |
| Original-bytes media route | 401 without a grant (never served as media) |
| Original unchanged | Full SHA-256 identical before and after |
| Preview proxy, default 512 MiB derived-cache budget | **Failed** with `DERIVED_ARTIFACT_TOO_LARGE` after 570.9 s of encoding; nothing usable produced |
| Preview proxy, 4 GiB budget (harness setting only; default not changed) | Built in 411 s, 1,037,597,578 bytes, 960x540 H.264 plus AAC, duration 3906.653 s equal to the source, both streams start at 0 |
| Browser playback of that proxy, export of a reel | **Not run** |

## Findings

1. **An episode-length source cannot be previewed at the default budget.** The shared derived-cache budget is 512 MiB (`DEFAULT_CACHE_BUDGET_BYTES`). A full-length 540p proxy of this episode is about 990 MiB. The build is cut off only when the output passes the budget, so the whole wait is spent and nothing is produced. This is the open "combined cache budget" item with a concrete effect. The budget was not changed. A decision is needed: for example a separate cap for a single derived artifact, and/or building the proxy only for the range the timeline uses. Either is a narrow change and belongs in an ADR.
2. **Proxy build blocks the request.** The proxy route holds the request open until the file is built, 6.9 to 9.5 minutes here. My test client gave up at Node's default 300 s. The editor shows "preparing preview" without real progress, so a long source needs a status route or ranged build before it is usable. Not measured in a browser.
3. **Every media operation re-verifies the original.** Each acquisition, peaks and audio extraction took about 18 s on this 2.8 GB file, about 106 s for the six transcripts, which is the SHA-256 of the file each time. This is by design (originals are verified before use) but scales with file size. Not changed.
4. **Matroska timing on real data.** The video and audio both start at zero, the proxy keeps the source duration exactly, and the audio-start rules from the MKV PR accepted the file. This is one file; variable frame rate, other codecs and Windows are still unmeasured.
5. **Multi-audio choice was not exercised.** This file has a single audio stream. The explicit-choice path remains verified only on generated fixtures.

## Not done (Trial 1A stays open)

Review in the transcript panel, reviewed Khmer captions (a person writes them, or an agent drafts them only under explicit per-use provider consent), reframe, covering the existing subtitles, a finished reel export, stale-revision and lock refusal on this project, explicit overlap resolution, a network-level egress check, repeat runs on an unloaded machine, and Windows hardware.
