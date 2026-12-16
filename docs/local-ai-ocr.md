# Local OCR integration (PR C)

**Status:** production OCR slice (2026-12-16), following the owner-approved Local AI direction
([ADR-LA-01](08-roadmap-decisions.md#adr-la-01--local-ai-editor-ux-design-decisions-owner-approved-2026-12-16)),
the [model management slice](local-ai-model-management.md) and the
[task supervisor](local-ai-task-supervision.md). It runs the existing native PP-OCRv6 worker against
one registered video and returns a normal reviewable source transcript. It does not add a new
model, runtime dependency, translation, speaker identification or automatic caption application.

## Flow

1. **Settings → Local AI** has an installed, verified, Kator-owned `pp-ocrv6-small` package
   (`v6_small_det/inference.onnx`, `v6_small_rec/inference.onnx`, `v6_small_rec/dict.txt`).
2. In the existing **Transcript** tab, choose a video and press **Read burned-in subtitles**. The
   panel first checks `GET /api/local-ai/ocr-readiness`: if the model is not installed it points to
   Settings → Local AI; if the native worker, FFmpeg or FFprobe is missing it says which dependency
   is unavailable and how to repair the installation, and OCR stays disabled. Readiness is checked
   again after local model install, verify or remove actions without reopening the project. An
   optional language tag can be entered; it is recorded with basis `user`, never detected.
3. The server reads the video's display dimensions from the stream inventory, floors them to even
   sizes for the worker's raw frames, and submits one `ocr` task to `LocalTaskSupervisor`. The
   worker shares the single background slot and appears in the header task popover while running.
   **Cancel** in the popover sends the worker's cancel file and stops the request with
   `OCR_CANCELLED`; nothing is stored.
4. `apps/server/src/ocr-acquisition.ts` runs the acquisition checks inside the task's
   `confirmOutput` hook before completion: an empty result fails the task with
   `LOCAL_TASK_EMPTY_OUTPUT` / `OCR_NO_CUES`, a changed source fails it with
   `LOCAL_TASK_SOURCE_CHANGED` / `OCR_SOURCE_CHANGED`, and a transcript construction or storage
   failure fails it with `LOCAL_TASK_WORKER_FAILED` / `LOCAL_TASK_STORAGE_UNAVAILABLE` (mapped to
   the closed refusal `TRANSCRIPT_STORAGE_UNAVAILABLE`). The hook builds the immutable
   `SourceTranscript` (`origin.kind: 'ocr'`, engine/parser versions and the three model SHA-256
   values) and calls the persistence commit into the transcript store before the task can become
   `completed`, so a failed build or write never appears as a completed task or saved transcript.
   Timing is stored at 1000/1 source milliseconds with a warning that it reflects when text
   appeared on screen. No transcript is stored for any failure.
5. The existing transcript list, review overlay, Reviewed/Skip actions and **Add to subtitles**
   path work unchanged. OCR transcripts coexist with file and embedded-track transcripts by source
   key (`ocr:kator-ppocrv6-worker`); they never silently overwrite them.

## Route and contracts

- Existing route `POST /api/projects/<id>/transcripts` accepts
  `{ assetId, source: { kind: 'ocr', language? } }`, behind the loopback capability token and not an
  agent tool.
- `GET /api/local-ai/ocr-readiness` returns `{ modelInstalled, workerAvailable, workerProblem }`
  where `workerProblem` is `worker-missing`, `ffmpeg-missing`, `ffprobe-missing` or `null`. It is
  authenticated, read-only and exposes no filesystem paths.
- `TranscriptOrigin` in `packages/contracts/src/source-transcript.ts` gains the OCR variant above.
  Transcript summaries report `{ kind: 'ocr', engine: 'kator-ppocrv6-worker' }`.
- Closed OCR refusal codes: `OCR_MODEL_NOT_INSTALLED` (409), `OCR_SOURCE_UNSUPPORTED` (422),
  `OCR_WORKER_UNAVAILABLE` (503), `OCR_QUEUE_FULL` (503), `OCR_FAILED` (422), `OCR_TIMEOUT` (504),
  `OCR_CANCELLED` (503), `OCR_INVALID_OUTPUT` (422), `OCR_SOURCE_CHANGED` (409),
  `OCR_NO_CUES` (422) and `TRANSCRIPT_STORAGE_UNAVAILABLE` (503). Worker messages, paths and raw
  text are never forwarded. A transcript store write failure throws this closed code instead of
  returning an unsaved transcript.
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
install/verify/remove), a short note that the worker reads the bottom subtitle area with
approximate timing, an optional language field, and **Read burned-in subtitles**. While the route
waits, the panel says reading is in progress and the shared header task popover shows the live task
with Cancel. Errors use plain wording mapped from the closed codes.

![Transcript burned-in subtitles with the OCR model not installed](evidence/local-ai-ocr-transcript.png)

Captured against the built production server with a synthetic clip and no model installed,
showing the missing-model guidance in the new section.

## Limits and open evidence

- **Fixed region:** the current native worker scans the bottom band (`y = 0.72..0.96`) at 10 FPS.
  Dragging a subtitle region on the preview and testing a sample frame from the prototype are not
  implemented yet; the panel discloses the fixed bottom-area behavior.
- **Approximate timing:** OCR timestamps follow on-screen subtitle appearance, not exact spoken
  word boundaries. Lines still need human review before adding and timing can be corrected in the
  existing subtitle workflow.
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
- **Worker progress:** the current worker does not emit progress lines; running OCR is shown as
  indeterminate while cancellation and completion states are real.
- **Model license:** PP-OCRv6 Small is Apache-2.0 per the frozen inventory; no redistribution
  claim is added here.

## Tests

- `apps/server/src/ocr-acquisition.test.ts`: validated worker output → deterministic OCR transcript
  (origin, model digests, cue times/text, language, warning), missing model / unsupported dimensions
  / no cues / worker failure / source mutation / persistence failure closed codes and failed task
  states (including task not completed when commit throws), authenticated readiness route (ready
  and missing-worker cases), and a route test that acquires OCR into the transcript store and list
  using a real FFmpeg-generated fixture and installed fixture model package, then blocks the
  transcript cache directory and asserts a second request returns `TRANSCRIPT_STORAGE_UNAVAILABLE`
  with a failed task and no new stored transcript.
- `apps/web/src/editor/transcript-panel.test.tsx`: missing-model hint, missing-worker dependency
  explanation, readiness refresh after model revision change, **Read burned-in subtitles** flow with
  optional language and loaded OCR cues, plus plain error text for missing model.
- Existing model-management, task-supervision, subtitle-acquisition and transcript tests remain
  green.
