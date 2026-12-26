# Local model installation and management (PR A)

**Status:** production model-management slice (2026-12-16), following the owner's visual approval of
the Local AI editor UX prototype (PR #126 / `ADR-LA-01`). It installs, verifies and removes local
model packages. The model download amendment below adds one optional network path.

## Inventory

[`packages/contracts/src/local-models.ts`](../packages/contracts/src/local-models.ts) is the single
frozen inventory for the seven research packages and the optional CUDA voice worker. Each package records its capability, model,
runtime, exact artifact paths, exact byte sizes, pinned 64-hex SHA-256 digests, licence and
distribution/acceptance status.

- `LOCAL_MODEL_INVENTORY_BYTES` sums every required artifact. The research summary's rounded
  `2.087 GiB` / `4.544 GiB` figures omit PP-OCR's `v6_small_rec/dict.txt` (93,655 bytes); the
  contract counts it because it is a required, verified artifact.
- VoxPocket voice generation remains experimental. Both the verified local folder and direct download are supported.
- VoxCPM2 supports consented, resumable downloads of [the verified Kator conversion](https://huggingface.co/kator-app/VoxCPM2-GGUF/tree/c473db762d5bcc662433b371e5a39dcd3165081e) and local folder installation. Verify SHA-256 before activation. Quality and Dub prefer this model with 10 steps and reference-only conditioning when installed.
- SenseVoiceSmall's licence review and other research caveats remain recorded on the package
  entries; installation does not claim redistribution clearance.

## Krama package

Kator always lists `krama-km`. It can be installed only where its native worker and ONNX Runtime are present, which today means the packaged Windows app or a source checkout that built the worker. Elsewhere installation is refused, `/api/models` gives `unavailable: "windows-app"`, and the row shows that reason instead of the download. An existing installation can always be removed. With the Python research preview configured there is no package to manage, and the page shows its readiness only.

## NVIDIA acceleration package

`voxpocket-cuda` is a native worker, not a model, and uses the same install, verify and remove path. It holds the CUDA build of `voxcpm_tts`, its cuBLAS and Visual C++ DLLs, and their licences (635,569,636 bytes). It lives in the model store, so app updates keep it.

- Kator always lists it. It can be installed only on Windows x64, when the app's voice runtime has no CUDA worker of its own and the selected GPU is an NVIDIA RTX or GTX 16 card with at least 4 GiB. Elsewhere installation is refused, `/api/models` gives the reason as `unavailable` (`windows`, `runtime`, `gpu` or `included`), and the row shows it instead of the download. An existing installation can always be removed.
- The pinned digests match one worker build. After an update that changes the worker, the old package shows as needing attention and voice generation uses Vulkan until it is removed and installed again.
- Removal stops the idle worker first and is refused during generation.
- The download has two sources. The worker, Visual C++ DLLs and licences come from [Kator on Hugging Face](https://huggingface.co/kator-app/kator-cuda-voice-worker/tree/104af44b767150d64b6b723c7b918ad82e8fc42a). The two cuBLAS DLLs come from NVIDIA's own [CUDA 13.2.1 archive](https://developer.download.nvidia.com/compute/cuda/redist/libcublas/windows-x86_64/libcublas-windows-x86_64-13.4.0.1-archive.zip), fetched by pinned byte range, so Kator does not host them. Every file is checked by SHA-256.
- A new worker build needs a new upload, revision and digests. A new CUDA Toolkit also needs a new archive and byte ranges.

## Browser for generated clips

`clip-browser` is a pinned `chrome-headless-shell`, not a model, and uses the same install, verify and remove path. The server adds it to the inventory on Windows x64 and Linux x64. Each file is fetched by its byte range from Google's published archive at storage.googleapis.com. See [Generated clips](generated-clips.md).

## Package format and storage

A model package is a folder containing the package's required artifacts at their inventory
`relativePath` (for example `v6_small_det/inference.onnx`). All artifacts are required and every
file is read once while copying: the stream computes SHA-256 and byte count, and the staging copy
is discarded if any digest or size differs. Extra files are ignored.

- Storage: `<stateDir>/models/<modelId>/` (normally the machine state folder resolved by
  `resolveStateDir`: `%LOCALAPPDATA%/Kator/models` on Windows, `~/.local/state/kator/models` on Linux,
  `~/Library/Application Support/Kator/models` on macOS, or `$KATOR_STATE_DIR/models`).
- Staging: `<modelsDir>/.staging/<modelId>-<random>/` on the same filesystem, published by a
  directory rename only after all artifacts and `.kator-model.json` verify. Failures and
  cancellation remove staging; no partial installation is published.
- `.kator-owned.json` records Kator installation ownership (`schema: 1`, `modelId`) and is written
  only when a verified package is published. It is independent of verification: a failed `verify`
  removes only `.kator-model.json`, so a corrupted Kator installation stays owned and removable.
- `.kator-model.json` records schema 1, package id, verification time, total bytes and the expected
  artifact list. Listing marks files as `installed` only when ownership and verification markers
  match the package and every artifact exists as a regular file with the exact size; missing or
  changed files become `invalid` with a plain problem message. A folder without a matching
  ownership marker is reported as `unmanaged` and left untouched.
- Removal deletes only `<modelsDir>/<modelId>` after confirming the ownership marker matches and
  the folder contains only expected artifact paths and Kator markers. Unmanaged folders, links,
  and folders with unrelated or unexpected files are refused with `MODEL_UNOWNED` (409) without
  deleting anything; an owned installation with missing or corrupted artifacts remains removable.
- Import, verify, and remove acquire a per-model lock before their first asynchronous operation and
  release it in `finally` on success or failure. Concurrent operations on the same model are
  refused with `MODEL_BUSY` (409).
- Removal is explicit/confirmed in the UI. Source packages and project media are never changed.

## API and UI

Machine-level authenticated loopback routes in `apps/server/src/index.ts`, backed by
`LocalModelManager` in `apps/server/src/local-models.ts`:

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/models` | GET | Inventory with `not-installed` / `installed` / `invalid` / `unmanaged` state, ownership flag, model folder and free disk space |
| `/api/models/import` | POST | `{ modelId, sourceDir }` — validate a browsable folder, stream-verify and install |
| `/api/models/verify` | POST | `{ modelId }` — re-hash owned installed artifacts and refresh verification time; mismatch removes only the verification marker and reports `invalid` |
| `/api/models/remove` | POST | `{ modelId }` — remove only the owned installation folder whose contents are all expected artifacts/markers; refuses unmanaged folders or unrelated files |

The package folder must be inside the existing browsable roots (home folder and mounted drives,
or explicitly granted native paths). Importing and removing require confirmation attributes in
the UI and never create project revisions. All routes require the loopback capability bearer token
and allowed origin/Host checks; no model file contents or source paths are logged.

**Settings → Local AI** (`LocalModelsSettings.tsx`, state in `local-models-store.ts`) groups models by purpose, in a
fixed order. A row shows the model's short name, what it is for, its size and one action. The arrow opens
the details: exact model, acceptance, licence, source and space needed.

- **Download** starts at once. The page says that downloads come from Hugging Face, and a row names any other
  host. When there is less free space than needed (`requiredFreeBytes`, which includes what the downloads
  before it still need) the row says so and the button is disabled.
- **Install from folder…** is in the details, or in the row for a model without a download; its details then
  list the files needed. The desktop app opens the native folder picker and then shows the path for
  confirmation; a browser uses `FileBrowser`. Both say that every file is verified first.
- **Check files** re-hashes an installed model. **Remove…** asks in the row and says how much space it frees.
  Invalid owned installations offer only removal. Unmanaged folders show a warning and their path.
- Progress, errors and outcomes appear in the model's own row. Downloads can be queued: they run one at a time, in the order requested, and a waiting one can be cancelled.
- State is kept per connection outside the dialog, so a download and its outcome are still there after
  Settings closes. After a page reload the server's `activity` shows a running download again; if it
  then ends without an installation, the row says it stopped.
- The project header shows the current download's percentage and how many wait (`ModelDownloadButton.tsx`), then
  briefly that the model was installed, or that it failed until Local AI is opened. It opens Local AI.
- **Storage** shows the model folder, the space used and the free space.

## Model download amendment

Local AI names the download hosts and shows the package size before the download starts; the licence is in the details. POST `/api/models/download` requires a supported `modelId` and explicit `consent: true`. The older `/api/models/download-whisper` endpoint remains Whisper-only. Clients cannot select a source URL.

- VoxPocket v6.3 Q8_0 downloads the [Kator GGUF conversion](https://huggingface.co/kator-app/VoxPocket-Khmer-GGUF/tree/946842acf454d8b033f4b6a71e8f64a5c0252bc1) without a token. The original [VoxPocket, Ing Muyleang](https://huggingface.co/muyleanging/VoxPocket-v6) model is Apache-2.0. Voice recordings and transcripts are excluded.
- Whisper Q5_0 uses ggerganov/whisper.cpp.
- SenseVoiceSmall INT8 downloads the ONNX model and tokens directly from [csukuangfj](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07). This is an experimental local install. Redistribution review remains pending.
- Speaker identification downloads sherpa-onnx's conversions at pinned revisions: [pyannote segmentation 3.0 INT8](https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/tree/9403a6902bb58e3d5ae8c7e77c3422de279db2e0) (MIT) and [3D-Speaker CAM++](https://huggingface.co/csukuangfj/speaker-embedding-models/tree/7829dca2f727a909e19d85983779c16db91a8f98) (Apache-2.0). Their published SHA-256 digests equal the inventory's.
- PP-OCRv6 Small uses PaddlePaddle’s [detector](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/tree/28fe5895c24fd108c19eb3e8479f4ab385fbfc62) and [recognizer](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/tree/b8f84f0b80c529de40b4fbb3544b84fa7233a513). The downloader verifies the pinned inference.yml and reproduces the benchmark dictionary with CRLF endings. The 150,579-byte config replaces the 93,655-byte dictionary in transit.

While a download runs, GET `/api/models` adds `activity` to that model: `phase` (`queued`, `downloading` or `verifying`), `receivedBytes` and `totalBytes`. Received bytes are measured from the files on disk, including resumed bytes, never estimated. Local AI polls it to show a progress bar with the byte count, then an indeterminate "Checking downloaded files" state while digests are verified. POST `/api/models/cancel` with `modelId` stops a running download; the download request then fails with `MODEL_CANCELLED` (409) and the partial files are kept. Verification cannot be cancelled once it starts.

With `background: true` the download route answers as soon as the download is queued, which is what the editor uses: a request held open per waiting download would use up the browser's connections to Kator. A failure is then reported as `downloadError` on the model until its next action or a server restart. The queue itself is not kept across a restart; partial files are.

Retry resumes the interrupted file with HTTP Range and skips completed files. The folder installer checks every size and SHA-256 before publishing the complete package atomically. A hash mismatch discards the failed package cache. Budget space for two copies plus normal headroom. Other models remain excluded from downloads.

## Limitations / open gates

- No native worker, model loading, inference, subtitles/OCR, transcription, separation or TTS is
  started by this slice; PR B/C continue from this manager.
- Mac/Linux physical hardware, low-profile hardware, actual model-file download internet behavior
  and distribution-rights clearance are not verified here.
- Existing Gate 6 / Stage C3 statuses are unchanged.
