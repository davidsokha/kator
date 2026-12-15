# Trial 1A, phase B: real-editor playback of a full episode (partial, not accepted)

Date: 2026-12-15. Code: application code at `3b3b065` (#88). The run used `main` at `3beeb1c`, which adds only research documents and a Python benchmark tool on top of it. This records phase B of [Trial 1A](../../launch-checklist.md), following [phase A](phase-a.md). **Trial 1A is not accepted.** The footage rights, the reviewed Khmer captions, the reframe and the finished reel are still outstanding.

## Footage, rights and privacy

- Same episode as phase A: a commercial streaming series in Matroska, H.264 1920x1080 at 24000/1001 fps, one AAC stereo track, 3906.653 s, 2.8 GB, on the owner's local drive.
- **No written rights statement has been provided.** This is owner-directed local use only and does not establish permission to use the footage.
- The original was linked in place and only read. Derived files (proxy, contact sheet, filmstrip, waveform, captured frames) were written to a scratch folder on the home disk, outside the repository, and deleted after the run. No file name, path, hash, frame, subtitle text or audio is recorded here.
- The editor page made no request to a host other than `127.0.0.1`, and never requested the original file (only the proxy). Server-side egress was not captured, so zero egress is not claimed.

## Environment and method

- Linux, Node 22.23, FFmpeg 8.0.1, 12 cores, 30 GB RAM, NVIDIA GeForce GTX 1050. The proxy encoder was FFmpeg's NVIDIA H.264 encoder (`h264_nvenc`), which Kator picks when it is available. Source on the mounted 1 TB drive; state and the extended cache on the home ext4 disk.
- **The machine was not quiet.** Other sessions' test runs (Node and PostgreSQL) were active throughout. The 1-minute load average was 13.5 during the queue wait, 20.8 during encoding (22.2 in run 1), and about 6 during playback and reopen. Every duration below is a single observation under that load, not a benchmark.
- **Launch:** the real launcher (`kator.js <project> --editor`) with `KATOR_MEDIA_CACHE_PROFILE=extended` and default cache location `<runtime>/derived/proxy`. `KATOR_MEDIA_ROOTS` was limited to the series folder.
- **Setup:** the project (1080x1920) was created through the server's library route, and the episode was imported in place through the media import route. The editor was then reopened. **The launcher's `--media` option could not be used**, because it skips a file that is a symbolic link (finding 4).
- **Editor:** headless Chromium (Playwright 1.63) drove the editor. The driver placed the clip with the media panel's Insert button, used the tabs, track toggles and undo, and seeked through the Scrub playhead control. It clicked Stop, Start again, Play and Pause. Proxy states were read from the editor's own panel (`data-proxy-state`, progress bar).
- **Resources:** a sampler read `/proc` once a second for the Kator server, its FFmpeg children (labelled by job type from their arguments, recording only the label), the Vite editor server, the browser, and the proxy cache size.
- **Runs:** two complete cold runs (fresh project and empty cache). Run 2 also carried through seeking, playback, warm reopen and the integrity check; run 1 stopped at its first seek check because of a driver fault. Run 2's results are the main record; run 1's matching phase timings are shown for comparison.

## Results

### Cold preparation through the editor

| Phase (shown by the editor) | Run 2 | Run 1 |
| --- | --- | --- |
| `queued`, from the clip being placed | 166.3 s | 174.6 s |
| `preparing`, first attempt (disk, capacity, original SHA-256) | 13.0 s | 13.1 s |
| Retry after Stop: `preparing` | 16.2 s | 13.1 s |
| Retry: `generating` (FFmpeg progress shown) | 362.0 s | 403.6 s |
| Retry: `verifying` (timing and frame checks) | 76.7 s | 75.6 s |
| Retry: Start again to playable picture | 455.2 s | 492.5 s |
| Proxy | 1,037,597,578 bytes, 960x540 H.264 + AAC | same size |

The proxy's video and audio both start at 0.000 s. The video lasts 3906.653 s, the same as the source, and the audio lasts 3906.624 s, 29 ms shorter at the end. The early capacity estimate did not refuse the build at the extended 2 GiB budget.

### Responsiveness while FFmpeg encoded (run 2, at 3 % progress)

Each time runs from the driver's action to the editor's visible result. It includes Playwright's own action and polling overhead, so it is an upper bound. No idle-machine comparison was taken.

| Action | Time |
| --- | --- |
| Open the Subtitles, Transcript, Review and Inspector tabs | 386, 564, 349 and 272 ms |
| Select the clip | 670 ms |
| Lock V1, unlock V1, undo (each a new project revision) | 579, 582 and 549 ms |
| Move the playhead with the scrub control | 362 ms |

All three edits created revisions while the proxy was encoding (the project went from `rev-0003` to `rev-0006`). The proxy panel stayed visible, and its progress kept advancing. The browser reported 28 long main-thread tasks over the session, the longest 702 ms; they were not attributed to individual actions.

### Cancel and retry (run 2)

| Check | Result |
| --- | --- |
| Stop at about 15 % progress | The editor showed "Preview preparation was stopped." 1.0 s after the click (run 1: 1.0 s) |
| FFmpeg after 2 s | 1 encoder before, 0 after |
| Cache after 2 s | No temporary file and no proxy left (0 bytes) |
| Start again | Full build to a playable picture (table above) |

### Seeking (run 2)

| Position | Media time reached | Frame check, PSNR in dB: previous / same / next frame vs proxy, and same frame vs original |
| --- | --- | --- |
| Start | 0.000 s | Black frame; every comparison is identical, so the frame position cannot be confirmed |
| 25 % | 976.643 s | 24.8 / **49.5** / 25.9 vs proxy, 42.2 vs original |
| 50 % | 1953.327 s | 30.6 / **48.1** / 31.2 vs proxy, 33.8 vs original |
| 75 % | 2930.011 s | 41.6 / **44.4** / 42.2 vs proxy, 40.7 vs original |
| Near the end | 3901.649 s | 35.8 / **48.2** / 37.9 vs proxy, 41.8 vs original |
| 50 % after warm reopen | 1953.327 s | Same values as 50 % above |

- Each frame was read from the editor's video element and compared with frames that FFmpeg decoded from the proxy and from the original (scaled to 960x540) at the frame shown, one earlier and one later. Away from the black opening, the frame shown matches the exact proxy frame best each time, and the timecode agrees with the media time.
- **Seek latency is available for 2 of 6 seeks: 112 ms and 111 ms to `seeked`, and 116 ms and 114 ms to a presented frame.** For the other four, the driver's measurement (a `seeked` listener followed by a video-frame callback) produced no event within 20 s. In each of those cases the element was already at the requested time with full data loaded, so the position was reached, but the latency is unavailable. In a separate debugging session on the same project, seeks completed in 27 to 141 ms, including a seek to 0:00 straight after the picture became ready at 10:00.
- When the picture first became ready, the video was at the playhead (10:00.017), not at 0:00.

### Playback (run 2, 15 s at each point, headless Chromium)

| Point | Frames presented | Dropped | Media advanced / wall time | Audio decoded |
| --- | --- | --- | --- | --- |
| 25 % | 370 | 0 | 15.098 s / 15.256 s | 254,719 bytes |
| 50 % | 367 | 0 | 15.057 s / 15.180 s | 246,245 bytes |
| 75 % | 369 | 0 | 15.057 s / 15.192 s | 255,044 bytes |

Wall time includes the Play and Pause clicks. The video element was not muted and decoded audio throughout.

- **Not measured: A/V synchronization as presented.** The headless browser has no audio output to capture. The only sync evidence is the proxy file's matching stream start times.
- **Dropped frames and CPU are for headless, software-decoded Chromium**, not a visible window with hardware decoding.

### Warm reopen (run 2)

| Check | Result |
| --- | --- |
| Launcher to listening | 9.6 s (the first launch on this project took 10.0 s; launching with no project took 0.2 s) |
| Page open to playable picture | 3.7 s, with no preparation state shown |
| Proxy file | Same inode, modification time and size; not rebuilt |
| FFmpeg during reopen | No proxy job. The timeline filmstrip was rebuilt (one FFmpeg, about 22 s, up to 972 % CPU) |

### Resources (run 2, sampled once a second)

| Process | Peak RSS | CPU |
| --- | --- | --- |
| Kator server (Node) | 142 MB | 0.4 % average while encoding; up to 114 % (one core) in short bursts |
| FFmpeg | 411 MB | 739 % average while encoding, peak 1018 % (of 1200 %) |
| Vite editor server (development) | 290 MB | not separately significant |
| Headless Chromium | 1,008 MB (during playback) | about 100 % during playback, 9 % while waiting |
| Proxy cache on disk | 1,037,597,578 bytes (0.97 GiB of the 2 GiB budget) | |

The lowest system available memory was 16.5 GB of 30 GB. GPU encoder utilization was not measured.

### Integrity

The original's full SHA-256 was identical before and after the run. Each check took 21.8 s and 23.0 s respectively.

## Findings

1. **The preview proxy waits behind the full-episode contact sheet and waveform on first open.** The editor showed `queued` ("Waiting for another preview to finish") for 166 s in run 2 and 175 s in run 1. The sampler shows the shared media job slot held by the scrub contact sheet, then the waveform: the sheet's FFmpeg ran about 120 s, and the audio decode about 5 s. The filmstrip ran at the same time in its own slot for about 60 s. A person waiting for the picture is shown wording that names the wrong cause, and the picture they need waits behind a scrub aid. This is a concrete usability defect; it was not changed under the trial's scope freeze. A narrow fix needs an owner decision: for example, let the preview proxy go ahead of the contact sheet, and/or name what is running.
2. **The filmstrip and the contact sheet each decode the entire episode.** Both sample frames with an FFmpeg `fps` filter, which decodes every frame of the source to keep a few dozen. The filmstrip is rebuilt on every reopen (about 22 s here), while the proxy is reused.
3. **Time to a first picture on a new long source is about 10 minutes on this machine:** about 3 minutes queued, about 6 to 7 minutes encoding, and about 1.3 minutes verifying. The editor stayed usable throughout. Verification alone is about 17 % of a cold build.
4. **The launcher's `--media` skips a symbolic link.** `scanMediaFolder` keeps only entries for which `isFile()` is true, so a folder holding a link to an original reports "No supported video or image files". It was not changed.
5. **Opening an existing project with this episode takes about 10 s before the server listens**, compared with 0.2 s with no project. This matches re-verifying the 2.8 GB original, which is by design. The cause was not measured separately.
6. **Seek-latency measurement gap.** The driver captured seek latency for only 2 of 6 seeks. Positions and frames were verified for all six. This is a gap in the measurement, not an observed editor fault.
7. **The full-episode contact sheet never completes on this machine.** Found in the follow-up below.
   - The about 120 s that the sheet held the slot in finding 1 was its fixed FFmpeg time limit. Sheets use the 120 s default, while the proxy's limit grows with the footage.
   - The same FFmpeg command, run on its own at load average 7 to 12, took 203 s and succeeded (60 tiles, interval 65.5 s).
   - In the editor the sheet is therefore killed every time, and the route answers 503 `CONTACT_SHEET_UNAVAILABLE` after about 2 to 3 minutes. The monitor asks once and does not ask again for that clip, so scrubbing this episode never shows sheet tiles. This was already so before the follow-up change and is not changed here. The owner chose not to extend the limit. The approved extraction spike is [scrub thumbnails for long sources](../../research/scrub-thumbnails.md): seeking per tile in the verified proxy took about 11 s. It also found that today's tiles show the picture about half an interval later than the editor's mapping assumes. Approach C (one seek per tile in the verified proxy) is now used for long proxy-played sources. It was validated on this episode: 60 correctly timed tiles, scrubbing in the editor, and a sheet in about 11 to 16 s.

## Follow-up: preview first (owner-approved 2026-12-15)

The owner approved two changes for finding 1. The monitor now asks for a clip's contact sheet only after that clip's preview is ready. The shared job slot reports which kind of job it is running, so the queued line names it. Design and limits are in [media preparation §12](../../media-preparation.md#12-long-source-preview-readiness-adr-m1-03).

**Method.** Same machine, same episode and extended profile. The project and cache were new, and the server and editor were built from the change's branch. The episode was placed once through the editor, and the run went to a playable picture with no Stop. Load average was 12 to 19 from other sessions' builds and CI runners, which were not stopped.
- **FFmpeg job kinds** were read from the process table each 250 ms and kept only as labels. Command lines were not recorded.
- **One run only.**

| | Phase B run 2 (before) | Follow-up (after) |
| --- | --- | --- |
| `queued`, from the clip being placed | 166.3 s, behind the contact sheet then the waveform | **21.2 s**, behind the waveform only |
| Queued wording | "Waiting for another preview to finish" | "Waiting for an audio waveform to finish" |
| `preparing` | 13.0 s | 41.8 s |
| `generating` | 362.0 s (after a retry) | 376.8 s |
| `verifying` to a playable picture | 76.7 s | 69.5 s |
| Placed to playable picture | about 621 s (sum of the phases above, not one observed run) | **509.5 s**, one observed run |
| Shared-slot order | contact sheet, waveform, preview | waveform (33.9 to 54.4 s), preview (96.6 to 472.7 s), contact sheet (561.4 to 681.4 s) |

- **Queue.** Queue time fell from 166 to 175 s to 21 s. The contact sheet's FFmpeg started after the preview's ended and after the picture was on screen.
- **Preparation.** Preparation took 42 s rather than 13 s. The filmstrip's own decode (33.9 to 93.7 s, in its separate slot) now overlaps the original's SHA-256 check, where in Phase B it overlapped the queue. Higher load is another possible cause. It was not separated.
- **Unchanged.** The filmstrip and the waveform are unchanged. The waveform still runs first because the timeline asks for it on mount; it held the slot for 21 s here, under load.
- **Scrubbing after the picture.** A 20-step drag on the timeline ruler, after the sheet job had ended, showed no sheet tiles, and the video stayed mounted and playable. Two warm reopens confirmed the cause is finding 7, not the reorder:
  - The sheet's metadata request never completed in the editor.
  - The same request made directly returned 503 `CONTACT_SHEET_UNAVAILABLE` after 168 s.
  - The required check "contact-sheet scrubbing still works after the proxy is ready" therefore **could not be shown for this episode**. Its precondition, a sheet that builds, fails on `main` too.
- **Tests.** The unit test `preview first, scrubbing thumbnails after` shows that the sheet request waits for a ready proxy and follows it. It fails when the deferral is removed. The browser tests' short sources keep their existing sheet coverage.

## Phase B checklist

| Item | Status |
| --- | --- |
| Prepare the full-length proxy through the editor | Done (twice, cold) |
| Progress and editor responsiveness | Done; queue-wait finding 1, addressed in the follow-up |
| Cancel, cleanup and retry | Done |
| Seeking at the start, 25 %, 50 %, 75 % and near the end | Positions and frames verified; latency available for 2 of 6 |
| Playback | No dropped frames in headless Chromium; presented A/V sync not measured |
| Warm reopen reuses the cached proxy | Done |
| Original unchanged | Done |

## Not done (Trial 1A stays open)

- **Owner inputs:** the written rights statement and human-reviewed Khmer captions.
- **Creative workflow:** the reframe, the masks and the finished reel.
- **Remaining acceptance checks:** stale-revision and lock refusal on this project, and a network-level egress check.
- **Measurements:** a visible-window playback check with presented A/V sync, unloaded-machine timings, and Windows.
- **Earlier evidence:** the browser drag-test hang and the transcript editor-open timeout recorded on #88 remain unresolved and were not rerun.
