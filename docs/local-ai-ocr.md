# Local OCR integration

**Status:** production OCR slice with region selection and sample testing (2026-12-16),
following the owner-approved Local AI direction
([ADR-LA-01](08-roadmap-decisions.md#adr-la-01--local-ai-editor-ux-design-decisions-owner-approved-2026-12-16)),
the [model management slice](local-ai-model-management.md) and the
[task supervisor](local-ai-task-supervision.md). It runs the existing native PP-OCRv6 worker
against one registered video and returns a normal reviewable source transcript. It does not add a
new model, runtime dependency, translation, speaker identification or automatic caption
application.

## Flow

1. **Settings → Local AI** has an installed, verified, Kator-owned `pp-ocrv6-small` package
   (`v6_small_det/inference.onnx`, `v6_small_rec/inference.onnx`, `v6_small_rec/dict.txt`).
2. In the existing **Transcript** tab, choose a video and choose the subtitle area. While the
   Transcript tab is open, the preview shows the normalized subtitle region over the active
   picture (default `{ x: 29, y: 75, w: 42, h: 19 }`). Drag the box to move it, drag its corner
   handle or use Shift+arrow keys to resize it, and use arrow keys to nudge it by 0.5% (Shift+arrow
   resizes by 2%). **Reset area** restores the default lower-centre band. The region is transient
   workspace state: changing it never edits the project, and each read records the normalized
   region in the transcript origin. The panel checks `GET /api/local-ai/ocr-readiness`: if the
   model is not installed it points to Settings → Local AI; if the native worker, FFmpeg or FFprobe
   is missing it says which dependency is unavailable and how to repair the installation, and OCR
   stays disabled. Readiness is checked again after local model install, verify or remove actions
   without reopening the project. An optional language tag can be entered; it is recorded with
   basis `user`, never detected.
3. **Test at playhead** maps the preview playhead through the chosen asset's clip to
   source-relative milliseconds and submits one `ocr` task for a single frame in the selected
   region. The result is shown transiently as `Sample at <time>`, the recognized text and an
   optional confidence percentage; empty text says no text was found. Testing stores no
   transcript, no review and no project revision. An invalid region or out-of-range time is
   refused with a closed code before a task starts.
4. **Read burned-in subtitles** reads the video's display dimensions from the stream inventory,
   floors them to even sizes for the worker's raw frames, converts the normalized region to even
   pixel bounds, and submits one `ocr` task to `LocalTaskSupervisor` (`--roi` plus the worker's
   region scan). The worker shares the single background slot and appears in the header task
   popover while running. **Cancel** in the popover sends the worker's cancel file and stops the
   request with `OCR_CANCELLED`; nothing is stored.
5. `apps/server/src/ocr-acquisition.ts` runs the acquisition checks inside the task's
   `confirmOutput` hook before completion: an empty result fails the task with
   `LOCAL_TASK_EMPTY_OUTPUT` / `OCR_NO_CUES`, a changed source fails it with
   `LOCAL_TASK_SOURCE_CHANGED` / `OCR_SOURCE_CHANGED`, and a transcript construction or storage
   failure fails it with `LOCAL_TASK_WORKER_FAILED` / `LOCAL_TASK_STORAGE_UNAVAILABLE` (mapped to
   the closed refusal `TRANSCRIPT_STORAGE_UNAVAILABLE`). The hook builds the immutable
   `SourceTranscript` (`origin.kind: 'ocr'`, engine/parser versions, normalized region and the
   three model SHA-256 values) and calls the persistence commit into the transcript store before
   the task can become `completed`, so a failed build or write never appears as a completed task or
   saved transcript. Timing is stored at 1000/1 source milliseconds with a warning that it reflects
   when text appeared on screen. No transcript is stored for any failure.
6. The existing transcript list, optional review overlay, Reviewed/Skip actions and **Add to subtitles**
   path work without requiring per-line review; acquired lines are added as read unless skipped.
   OCR transcripts coexist with file and embedded-track transcripts by source key
   (`ocr:kator-ppocrv6-worker`); they never silently overwrite them. While a read is waiting, the
   panel shows the real task state and worker progress (indeterminate when the worker reports none)
   with a Cancel action; the header background-task popover stays available.

## Route and contracts

- Existing route `POST /api/projects/<id>/transcripts` accepts
  `{ assetId, source: { kind: 'ocr', language?, region? } }`, behind the loopback capability token
  and not an agent tool. `region` is `{ x, y, w, h }` in percentages of the source picture;
  omitting it uses the default lower-centre region. The normalized region is included in
  `origin.region` and in the deterministic transcript id.
- `POST /api/projects/<id>/transcripts/ocr-sample` accepts
  `{ assetId, atMs, region?, language? }` and returns
  `{ atMs, region, text, confidence }`. It uses the same authenticated route family, submits a
  one-frame supervised task and stores nothing.
- `GET /api/local-ai/ocr-readiness` returns `{ modelInstalled, workerAvailable, workerProblem }`
  where `workerProblem` is `worker-missing`, `ffmpeg-missing`, `ffprobe-missing` or `null`. It is
  authenticated, read-only and exposes no filesystem paths.
- `TranscriptOrigin` in `packages/contracts/src/source-transcript.ts` gains the OCR variant with
  optional `region` for earlier records. Transcript summaries report
  `{ kind: 'ocr', engine: 'kator-ppocrv6-worker' }`.
- Closed OCR refusal codes: `OCR_MODEL_NOT_INSTALLED` (409), `OCR_SOURCE_UNSUPPORTED` (422),
  `OCR_WORKER_UNAVAILABLE` (503), `OCR_QUEUE_FULL` (503), `OCR_FAILED` (422), `OCR_TIMEOUT` (504),
  `OCR_CANCELLED` (503), `OCR_INVALID_OUTPUT` (422), `OCR_SOURCE_CHANGED` (409),
  `OCR_NO_CUES` (422), `OCR_REGION_INVALID` (400), `OCR_SAMPLE_TIME_INVALID` (400) and
  `TRANSCRIPT_STORAGE_UNAVAILABLE` (503). Worker messages, paths and raw text are never forwarded.
  A transcript store write failure throws this closed code instead of returning an unsaved
  transcript.
- The worker binary is resolved by the supervisor (`KATOR_PPOCR_WORKER_BINARY`, packaged runtime
- The worker binary is resolved by the supervisor (`KATOR_PPOCR_WORKER_BINARY`, packaged runtime
  `workers/` or `bin/`, or a built checkout target). The experimental runtime packager builds the
  pinned Rust worker and stages `workers/kator-ppocrv6-worker.exe` beside `workers/onnxruntime.dll`
  from the pinned ONNX Runtime `1.32.0` archive, recording both SHA-256 digests in
  `runtime-manifest.json`; `verify-runtime.mjs` checks them and runs the worker's
  `--check-runtime` probe with an empty `PATH`. A missing worker or library still fails closed with
  `OCR_WORKER_UNAVAILABLE`. Model files are installed separately in Settings → Local AI.

## UI

`TranscriptPanel` adds a **Burned-in subtitles** section inside **Read subtitles**: model and
worker readiness (with actionable missing-dependency wording and live refresh after model
install/verify/remove), a short note that the worker reads the chosen subtitle area with
approximate timing, the current area size, an optional language field, **Test at playhead**,
**Reset area** and **Read burned-in subtitles**. Sample results and closed error wording appear
inline. While the full route waits, the panel says reading is in progress and the shared header
task popover shows the live task with Cancel.

`PreviewMonitor` renders `OcrRegionOverlay` over the active picture's stage rectangle (including
letterboxed/reframed pictures) while the Transcript tab is open. It is a keyboard-focusable group
with named controls and pointer dragging/resizing; it never writes project state. The existing
screenshot below still records the missing-model guidance state; a fresh screenshot showing the
ready-state region overlay and sample result is not included yet and remains a UI evidence gap.

![Transcript burned-in subtitles with the OCR model not installed](evidence/local-ai-ocr-transcript.png)

Captured against the built production server with a synthetic clip and no model installed,
showing the missing-model guidance in the section.

## Limits and open evidence

- **Region selection:** the worker scans the chosen region at 10 FPS; the default remains the
  lower-centre subtitle band. Region bounds, results and sample testing are covered by synthetic
  fixture tests, not by real-footage accuracy or framing measurements. Region selection is
  transient, not saved per project or per clip, and subtitle position is not detected
  automatically.
- **Approximate timing:** OCR timestamps follow on-screen subtitle appearance, not exact spoken
  word boundaries. Review is optional; lines are added as read unless skipped, and timing can be
  corrected in the existing subtitle workflow.
- **Packaged worker (PR D):** `scripts/package-runtime.mjs` builds the pinned worker crate with
  Rust `1.100.0` and `--locked`, stages `workers/kator-ppocrv6-worker.exe` and the pinned ONNX
  Runtime `1.32.0` `onnxruntime.dll` with its `LICENSE` and `ThirdPartyNotices` notices, and
  records the worker, crate lockfile and runtime-library digests in `runtime-manifest.json`.
  `verify-runtime.mjs` verifies those files beside the executable and runs the worker's
  `--check-runtime` probe with the bundled library and an empty `PATH`. This is experimental
  packaging evidence, not release approval; SBOM, codec and installer review remain open.
- **Real media and hardware qualification:** accuracy on real drama footage, stylized fonts,
  watermarks, CPU contention and low-profile hardware remain unmeasured/open per
  [media preparation](media-preparation.md#9-research-a-and-b-gates-asr-and-ocr). This PR does not
  mark Trial 1B, Research B or Gate 6 accepted.
- **Worker progress:** a full OCR read reports its scanned source-time fraction from the worker
  and shows real progress in the Transcript panel and header task popover; one-frame samples and
  preprocessing states remain indeterminate. Cancellation and completion states are real.
- **Model license:** PP-OCRv6 Small is Apache-2.0 per the frozen inventory; no redistribution
  claim is added here.

## Tests

- `apps/server/src/ocr-acquisition.test.ts`: validated worker output → deterministic OCR
  transcript (origin including region, model digests, cue times/text, language, warning), custom
  region identity and validation, one-frame sample acceptance/empty output, missing model /
  unsupported dimensions / no cues / worker failure / source mutation / persistence failure
  closed codes and failed task states (including task not completed when commit throws),
  authenticated readiness route (ready and missing-worker cases), and a route test that acquires
  OCR into the transcript store and list using a real FFmpeg-generated fixture and installed
  fixture model package, tests `POST .../transcripts/ocr-sample` without storing a transcript,
  rejects invalid sample region/time, then blocks the transcript cache directory and asserts a
  second request returns `TRANSCRIPT_STORAGE_UNAVAILABLE` with a failed task and no new stored
  transcript.
- `apps/server/src/local-tasks.test.ts`: worker argument forwarding for `--roi` (normalized to
  even pixel bounds) and `--sample-ms`, sample output parsing (text/confidence, empty text and
  invalid combinations), request validation for regions and sample times, plus existing
  nonzero-PTS and supervision regressions.
- `apps/web/src/editor/transcript-panel.test.tsx`: missing-model hint, missing-worker dependency
  explanation, readiness refresh after model revision change, **Read burned-in subtitles** flow
  with optional language/region and loaded OCR cues, **Test at playhead** result and error flow,
  area reset through the shared callback, sample-time mapping through clip source-in, plus plain
  error text for missing model.
- `apps/web/src/editor/ocr-region-overlay.test.tsx`: region clamping, keyboard move/resize,
  disabled behavior and pointer dragging.
- `apps/web/src/i18n/i18n.test.ts`: message-catalog parity includes the new English/Khmer keys.
- Existing model-management, task-supervision, subtitle-acquisition and transcript tests remain
  green. Browser visual baselines were not modified; new/changed baselines require owner review.
