# Local AI task supervision (PR B)

**Status:** production task-supervision slice (2026-12-16), following
[ADR-LA-01](08-roadmap-decisions.md#adr-la-01--local-ai-editor-ux-design-decisions-owner-approved-2026-12-16).
It supervises the native PP-OCRv6 worker process only. It does not load models, inspect project
assets, publish transcripts or add a general orchestration framework; those stay in PR C onward.

## Scope

- **One OCR job shape.** `LocalTaskSupervisor` in `apps/server/src/local-tasks.ts` accepts an
  already-validated input file, image dimensions and the three installed model artifact paths with
  their pinned SHA-256 digests. No task payload, file path, worker stdout or stderr is returned to
  clients.
- **Shared resource slot.** Every worker runs through `withSharedMediaJobSlot` with the
  `local-ocr` kind, so OCR shares the existing single background slot and bounded queue with
  previews, audio extraction and other heavy media work. A full queue fails the task with
  `LOCAL_TASK_QUEUE_FULL`.
- **Worker process.** The native Rust `kator-ppocrv6-worker` binary is resolved from
  `KATOR_PPOCR_WORKER_BINARY`, the packaged runtime's `workers/` or `bin/` folder, or a built
  checkout target. The experimental runtime packager builds the pinned Rust worker and stages it
  beside its pinned ONNX Runtime `1.32.0` `onnxruntime.dll`; the `workers/` directory is the
  packaged fallback. It is spawned directly (no shell) with the worker's existing CLI contract:
  `--det`, `--rec`, `--dict` and their SHA-256 values, `--input`, `--output`, `--ffmpeg-bin`,
  `--ffprobe-bin`, `--width`, `--height`, `--threads` and `--cancel-file`. Both FFmpeg and FFprobe
  resolve through Kator's runtime-tool resolver (no bare `ffprobe` lookup in packaged runs). The
  child receives a minimal environment, not provider credentials or unrelated secrets. A missing
  worker or media tool fails closed with `LOCAL_TASK_WORKER_UNAVAILABLE`; `workerAvailability()`
  reports `worker-missing`, `ffmpeg-missing` or `ffprobe-missing` without exposing paths.
- **Progress.** Worker tasks start indeterminate (`progress: null`). During a full OCR read the worker reports its scanned source-time fraction on stdout as `KATOR_TASK_PROGRESS <fraction 0..1>` (bounded to 100 updates), and the supervisor exposes it as real progress; one-frame samples stay indeterminate. No elapsed-time or fabricated progress is inferred.
- **Cancellation.** A queued task is removed from the shared slot immediately. A running task is
  marked `cancelling`, the `--cancel-file` is written for the worker's cooperative cancellation,
  and the process tree is force-killed after a bounded grace period if it does not exit. The
  worker's exit code 130 is reported as `LOCAL_TASK_CANCELLED`.
- **Recovery and publication.** Each task writes only into its own temporary directory under
  `<stateDir>/local-tasks/task-<random>/` with a `.kator-task.json` ownership marker
  (`schema: 1`, matching task id). The directory is always removed on success, failure, timeout or
  cancellation; no partial output is published. Stale recovery sweeps directories older than one
  hour only when they match the task naming pattern, are real directories, carry a matching
  ownership marker and are not active tasks; unowned directories with task-like names are left
  untouched. The sweep runs at startup and before a new task is queued (skipping active ids).
  In-memory task history is bounded to the 32 most recent tasks and is not durable across a restart.
- **Validation and source-relative timing.** The worker preserves exact source PTS values with
  FFmpeg `-copyts` + `showinfo` (so VFR timing is not derived from frame indexes) and clamps a
  final partial cue to the probed stream end. The supervisor also probes the source's presentation
  start through the resolved `ffprobe` binary and normalizes every worker cue to source-relative
  milliseconds (`0` = first presentation on the asset's playback timeline) before validation and
  return. Cue ends are bounded by the known source duration on that relative clock while cue
  starts remain non-negative and ordered. The worker output JSON is read with a size cap (8 MiB),
  regular-file check and a cue cap (20,000 cues, 2,000 characters per cue), positive cue
  intervals, confidence in 0..1. A failed timing probe, malformed, out-of-order or out-of-bounds
  output becomes a closed failure (`LOCAL_TASK_WORKER_FAILED` for a failed probe,
  `LOCAL_TASK_INVALID_OUTPUT` for bad cues). Non-zero exits and timeouts become closed failure
  codes without forwarding worker messages.
- **Task completion confirmation.** A caller may pass `confirmOutput` in the OCR request; it runs
  after worker output validation and before the task is marked `completed`. Returning a failure
  code marks the task `failed` instead, so downstream acquisition failures (empty result, changed
  source, transcript construction or storage failure) never appear as completed tasks.
  `LOCAL_TASK_STORAGE_UNAVAILABLE` is the closed code for failed transcript persistence before
  completion.
- **Timeouts.** The default task timeout scales with source duration using the existing
  `mediaJobTimeoutMs` helper (30 s base plus duration); a timed-out worker is killed and reported as
  `LOCAL_TASK_TIMEOUT`.

## Contracts, API and UI

- `packages/contracts/src/local-tasks.ts`: `LocalTaskStatus`, `LocalTasksResponse`,
  `LocalTaskResponse`, closed `LocalTaskState` (`queued`, `running`, `cancelling`, `cancelled`,
  `completed`, `failed`) and closed `LOCAL_TASK_ERROR_CODES`.
- Authenticated loopback routes in `apps/server/src/index.ts`, wired from `kator.ts` with
  `<stateDir>/local-tasks`:
  - `GET /api/local-tasks` — recent tasks, newest first, without payload or paths.
  - `POST /api/local-tasks/<taskId>/cancel` — cancel a queued/running task; terminal tasks are
    returned unchanged; unknown ids return 404 `LOCAL_TASK_NOT_FOUND`.
- **Header task popover.** `apps/web/src/editor/LocalTasksIndicator.tsx` is the one shared header
  task surface (`Background tasks`). It polls the local task feed, shows real determinate or
  honest indeterminate progress, derives an ETA from real progress and elapsed time with dynamic
  status text, offers **Cancel** while active, and shows failed tasks with plain error text. It
  renders nothing when no task is active or failed. Editing remains available.

## Deliberate non-goals

- No task submission route, OCR source discovery, model verification, transcript store change or
  Transcript panel UI in this slice; PR C wires the installed OCR model and asset into
  `submitOcr` and publishes the source transcript.
- No generalized queue, database, persistent job schema, model runtime loader or additional model
  kinds. The contract currently defines only `kind: 'ocr'`.
- No new dependency, native workspace crate or network access. The existing isolated feasibility
  worker remains outside the four-package Phase 0 workspace.

## Tests

- `apps/server/src/local-tasks.test.ts`: real child-process fixture worker verifying normal worker
  output validation and staging cleanup; nonzero source PTS normalization to source-relative cues
  and retained duration bounds (both a deterministic probe fixture and a real FFmpeg-generated
  MPEG-TS fixture with a 11.4 s start offset); progress lines; invalid requests, unavailable worker
  and missing FFmpeg/FFprobe readiness; failure/malformed output (including unordered and
  out-of-bounds cues) without leaking stderr; post-worker confirmation failure; cooperative cancel
  and forced kill; timeout; shared-slot queueing, queued cancellation and full queue; stale staging
  sweep with ownership validation and active-task protection; authenticated list/cancel routes.
- `apps/web/src/editor/LocalTasksIndicator.test.tsx`: real progress, indeterminate progress,
  popover cancel flow, failed-task message without cancel, and hidden state without API/tasks.

## Known limits

- The packaged runtime now bundles the native worker and its pinned ONNX Runtime library (PR D);
  the check script verifies digests and runs `--check-runtime` against the sibling library without
  a host `PATH`. A checkout without a built worker or a custom `KATOR_PPOCR_WORKER_BINARY` still
  fails closed with `LOCAL_TASK_WORKER_UNAVAILABLE` until one is built or configured.
- Task history is in memory and does not survive a server restart.
- The one-frame sample path does not emit progress lines, so its running state is indeterminate.
- No real model files, GPU/hardware cost or real-drama accuracy are claimed or measured here.
