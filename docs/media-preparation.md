# Media preparation and source transcripts

Status: proposed contract under [ADR-M1-01](08-roadmap-decisions.md#adr-m1-01--media-preparation-and-source-transcripts-owner-approved-2026-12-14), owner-approved as direction on 2026-12-14. Nothing here is implemented. Schemas are proposed and are finalized in the implementing PRs (M1-B to M1-E) with fixtures and tests. No runtime, dependency, composition-format or gate-threshold change is made by this document.

Purpose: turn imported source media into trustworthy, timestamped, editable reference material before agents or people build a finished video from it. This extends the existing import, derived-cache, job-slot, caption-command and script-table paths. It is not a second media registry, timeline or scheduler.

## 1. Principles

1. **Extend, do not duplicate.** Reuse incremental import (ADR-P1-01), `probeMedia`/fingerprints (`media-import.ts`), `buildDerivedCacheKey` and cache leases (`media-proxy.ts`), `withSharedMediaJobSlot` (`media-job-slot.ts`), the `setCaptions`/`setCaption` commands and the Captions script table.
2. **Source data is derived analysis, never canonical.** `film.html` stays the only composition. A transcript has no timeline position. Only text that a person applies through the revision-checked caption commands becomes composition content.
3. **Acquired text is immutable; human work is a separate overlay.** Corrections and review state never overwrite what was acquired, and they are not disposable cache.
4. **Rational time at the boundary.** Interchange formats use milliseconds or centiseconds; the canonical value is the existing `RationalTime` DTO. Frame quantization happens once, explicitly, when cues are applied.
5. **Nothing silent.** Unsupported formats, ignored constructs, dropped cues, overlaps, stale sources and quantization are reported or refused. Unavailable values are `null`, not zero.
6. **Untrusted content.** Subtitle text, stream titles and tags are data. They are never instructions, never evaluated, never logged in diagnostics and never sent to a provider without separate per-use consent.

## 2. Stream inventory (M1-B)

A derived record of every relevant stream, produced from one bounded `ffprobe -show_format -show_streams` call.

- **Key:** asset `sha256` (verified fingerprint) + `probeSchemaVersion`. A changed file or a new schema version recomputes it. It is not a second asset registry: `MediaAssetRecord` stays the registry, and nothing here is authoritative for identity or timing of the composition.
- **Stream identity:** `(assetSha256, streamIndex, codecType, codecName)`. The index is stable for a given fingerprint because the bytes are pinned.
- **Fields (proposed):**

| Scope | Fields |
| --- | --- |
| Container | format name, container start time and duration as `RationalTime` or `null` |
| Every stream | index, `codecType` (`video`/`audio`/`subtitle`/`data`/`attachment`/`other`), codec name, language tag as reported (untrusted string, bounded), disposition flags (default, forced, hearing-impaired, attached picture, comment), stream time base (rational), start time (`start_pts` x time base, rational, `null` when absent), duration (`null` when unknown) |
| Video | coded and displayed width/height, rotation, average and real frame rate as rationals, field order when reported |
| Audio | sample rate, channel count, channel layout, sample format, bits per sample when reported |
| Subtitle | codec, `textual` or `bitmap` classification, `supported` flag for acquisition |

- **Bounds:** cap ffprobe output size, stream count and string lengths. Exceeding a bound is reported as `truncated`, not hidden. Run via `execFile` with an argument array and the existing timeout pattern; never use a shell.
- **Selection is explicit.** The existing import keeps using the first video/audio stream for the asset record. The inventory does not change that. When a file has more than one audio or subtitle stream, the stream used for extraction is recorded in the resulting record, defaults to the stream flagged `default` only when exactly one is, and otherwise requires a user choice. No language guessing.
- **Known constraint:** the existing frame-timing probe (`media-proxy.ts`) refuses video streams whose start time differs from zero by more than 0.05 s (`UNSUPPORTED_NONZERO_START_TIME`). M1 does not relax that. The inventory must record nonzero starts so the refusal, and any audio-versus-video offset, are visible rather than inferred.

**Implementation (M1-B):** `apps/server/src/stream-inventory.ts`, DTOs in `packages/contracts/src/stream-inventory.ts` (`STREAM_INVENTORY_SCHEMA_VERSION = 1`).

- **Request and route.** Inventories are computed on demand, not during import, so the import path is unchanged. `GET /api/projects/<projectId>/media/<assetId>/streams` sits behind the same per-asset media grant as peaks and frames; it is read-only and not an agent tool. Errors return only a closed code (`FILE_UNAVAILABLE`, `PROBE_FAILED`, `PROBE_UNREADABLE`, `PROBE_OUTPUT_TOO_LARGE`, `PROBE_TIMEOUT`); ffprobe's own text, which can contain paths, is never kept.
- **Fields actually requested.** ffprobe is asked for named fields only (`-show_entries`), so stream titles and other free-text tags are never read. Only `language` (restricted to a plain token) and the legacy `rotate` tag are taken from tags. Disposition flags are filtered to a fixed list.
- **Exact timing.** Stream start and duration are stream ticks at the stream's own time base, converted to `RationalTime` without rounding (a `1001/30000` time base becomes a `30000/1001` rate). Container start and duration arrive as decimal seconds and are converted from the digits, not through a float.
- **Bounds.** At most 128 streams are recorded (`truncated` and `totalStreams` report the rest); ffprobe output over 2 MiB is refused as `PROBE_OUTPUT_TOO_LARGE`; the probe has a 20 s timeout and may open only the `file` protocol.
- **Cache.** One small JSON file per fingerprint under `<runtimeDir>/derived/streams` (no disk cache when that directory would sit inside the project folder), keyed with `buildDerivedCacheKey`. An entry is reused only when the fingerprint, schema version, file size and modification time all match; otherwise the file is probed again. Concurrent requests share one probe, writes are atomic and best-effort, and a failed probe is never cached. The record is a few kilobytes, so no lease or eviction is used. The size and modification time are hints; the SHA-256 recorded for the asset is trusted, not recomputed, by this call.
- **Not through the shared job slot.** ffprobe reads container metadata in well under a second, and queuing it behind a long proxy or contact-sheet job would stall the inspector. Heavy work (extraction, M1-C/M1-D) still uses the slot.
- **Selection helper.** `selectStream` picks an audio or subtitle stream per the rule above and never uses language.
- **Not done in M1-B:** no UI, no diagnostics events (no consumer yet), and no change to the first-video/first-audio choice stored in the asset record at import.

## 3. Audio extraction (M1-D)

Two profiles with different purposes. Neither replaces original media in final export (ADR-G6-01 keeps verified originals authoritative).

| Profile | Purpose | Format (candidate, finalized in M1-D with evidence) |
| --- | --- | --- |
| `analysis-v1` | Input for speech recognition and listening | Mono, 16 kHz, signed 16-bit PCM WAV. Size is `32,000` bytes per second, about `115 MB` per hour (arithmetic, not a measurement). |
| `editing-v1` | Reusable audio asset for editing | Source sample rate and channel layout preserved, lossless (PCM, or stream copy where the container permits). Never a lossy re-encode or a downmix by default. Size for 48 kHz stereo 16-bit is about `691 MB` per hour (arithmetic). |

Requirements:

- **Source-time mapping is recorded, not assumed.** Each artifact records the selected stream index, the stream start time and the exact mapping `sourceTime = streamStart + sampleIndex / sampleRate` as rationals. If the audio stream starts later or earlier than the video's zero, the offset is stored; extraction must not stretch, drop or pad samples to hide it (no silent `aresample=async` correction). Verify extracted duration against the stream duration to within one sample at the stated rate, with fixtures having a nonzero audio start.
- **Cache identity:** asset `sha256`, stream index, profile, extractor version (including the FFmpeg version string), and mapping fields. Reuse `buildDerivedCacheKey` conventions and cache leases; invalidate only affected artifacts.
- **Execution:** only through `withSharedMediaJobSlot` (one background FFmpeg job, bounded queue), with the existing disk-headroom check, timeout, cancellation, temp-file-then-atomic-publish and post-write size/duration verification. No new scheduler.
- **Originals:** opened read-only; outputs only under Kator-owned derived paths.
- **No audio:** an asset without an audio stream returns a structured "no audio" result, not an empty file.

**Implementation (M1-D):** `apps/server/src/audio-extraction.ts`, DTOs in `packages/contracts/src/audio-artifact.ts` (`AUDIO_ARTIFACT_SCHEMA_VERSION = 1`, extractor `kator-audio-v1`).

- **On demand only.** Nothing extracts at import and the two profiles are never made together. `GET /api/projects/<projectId>/media/<assetId>/audio?profile=<analysis-v1|editing-v1>[&stream=<index>]` (per-asset grant, read-only, not an agent tool) prepares or reuses an artifact and returns `ready` with the artifact record, `no-audio`, or `choice-required` with the candidate stream indexes (the M1-B rule; language is never used). `.../audio/file?...` serves an already prepared WAV with byte ranges and a cache lease, and never starts an extraction (404 `AUDIO_NOT_PREPARED`). Errors return only closed codes (`AUDIO_PROFILE_INVALID`, `AUDIO_STREAM_NOT_FOUND`, `AUDIO_FORMAT_UNSUPPORTED`, `AUDIO_TOO_LARGE`, `AUDIO_INSUFFICIENT_DISK`, `AUDIO_QUEUE_FULL`, `AUDIO_SOURCE_CHANGED`, `AUDIO_EXTRACTION_FAILED`, `AUDIO_EXTRACTION_TIMEOUT`, `AUDIO_VERIFICATION_FAILED`, `AUDIO_CANCELLED`); FFmpeg's own text is discarded.
- **Profiles as built.** `analysis-v1` is `-ac 1 -ar 16000`, `pcm_s16le`. `editing-v1` keeps the source rate and channel layout (1 to 8 channels) and takes its PCM codec from the decoder's sample format: `u8` to `pcm_u8`, `s16` to `pcm_s16le`, `s32` to `pcm_s32le`, float to `pcm_f32le`, double to `pcm_f64le`; anything else is refused. **Size consequence:** AAC, MP3 and Opus decode to float, so their editing artifact is 32-bit float, not 16-bit. For 48 kHz stereo that is about 1.38 GB per hour (arithmetic), twice the 16-bit figure above; shorter sources scale down. Quantizing to 16 bit would be a lossy conversion, so it is not done; the owner may choose otherwise. WAV is written with `-rf64 auto` and `bitexact` flags, so the same source, profile and FFmpeg build give identical bytes.
- **Mapping, not repair.** FFmpeg maps one stream by absolute index (`-map 0:<index> -vn -sn -dn`, no chapters or metadata) with the `file` protocol only. There is no `aresample=async`, `apad`, `atempo` or time shift. Sample `n` is source time `streamStart + n / sampleRate`; `streamStart` comes from the M1-B inventory and is stored as a rational (it is `null`, not zero, when the container reports none). Measured on FFmpeg 8.0.1: a PCM stream starting at 0.5 s yields exactly its own samples with no leading silence; a primed AAC stream has a negative start and the priming frame stays in the artifact, so the offset carries it.
- **Duration verification.** The written WAV is re-read with ffprobe and must be one audio stream with the requested codec, rate and channel count. Its length is compared with the declared length and the artifact stores the evidence in `durationCheck`: `basis: stream` (lossless sources within one sample, two when resampled; lossy sources may run up to 0.15 s over, one codec frame, never under); `basis: container-upper-bound` when the stream reports no duration of its own (common for Matroska audio), which catches padding but **cannot** detect lost audio; `basis: unavailable` when nothing is declared, which is not a pass. Mismatches are `AUDIO_VERIFICATION_FAILED` and nothing is kept. The 0.15 s padding allowance is a working value.
- **Cache.** `<runtimeDir>/derived/audio` (the OS temp directory if that would be inside the project folder), files `kator-audio-<key>.wav` and a small `.json` sidecar. The key is `buildDerivedCacheKey` over asset SHA-256, stream index, profile, extractor version and the FFmpeg version string. A hit needs the sidecar, the WAV and an exact byte size; a changed original size or time triggers a streaming SHA-256 check against the registered fingerprint and `AUDIO_SOURCE_CHANGED` if it differs. Total size is bounded by a 2 GiB working budget with least-recently-used eviction through the existing `enforceCacheBudget`; leased files (served, or being written) are never evicted. An artifact whose estimate exceeds the budget is refused before FFmpeg runs, and `-fs` caps the output if the estimate was unavailable.
- **Execution.** One job through `withSharedMediaJobSlot` (full queue is `AUDIO_QUEUE_FULL`), disk headroom check, a duration-scaled timeout, kill on cancel, temporary file then atomic rename, temporary-file cleanup on every failure, and stale `kator-audio-tmp-*` files older than an hour removed. Concurrent identical requests share one job; a caller that stops waiting does not cancel it for others. Project shutdown cancels running extractions.
- **Not done in M1-D:** no UI, no diagnostics events, no stream selection stored on the asset (the caller passes `stream`), no change to peaks, proxy or export audio selection (delivered by the MKV PR; see [section 11](#11-matroska-mkv-import-adr-m1-02-implementation), [ADR-M1-02](08-roadmap-decisions.md#adr-m1-02--matroska-mkv-import-owner-approved-2026-12-14)), and no Windows FFmpeg run.

## 4. Subtitle acquisition (M1-C)

Two source classes feed the same transcript record.

### 4.1 External subtitle files

- Registered like linked media: chosen through the existing authorized browser (roots, containment, capability token), linked in place, read-only, with their **own SHA-256**.
- Explicitly **associated** with one asset. A name-based suggestion is allowed but needs confirmation; ambiguity requires a choice. An optional signed rational **offset** (user-entered, recorded, never guessed) aligns the file with the asset's playback clock.
- Replacing or editing the file changes its hash: only the transcript derived from that file becomes `stale`. Media analysis, proxies and other transcripts are unaffected. A stale transcript keeps its review overlay; corrections are not silently re-applied to a re-acquired transcript. Re-acquisition creates a new transcript (see section 5) and the user decides what to carry over.
- External files are parsed in TypeScript only. They are never passed to FFmpeg.

### 4.2 Embedded text subtitles

- FFmpeg extracts one selected text stream to SRT or WebVTT in a bounded temporary file (`-map 0:<index>`, `-vn -an -dn`, no attachment streams, `-nostdin`, file protocol only, argument array, path never beginning with `-`). Millisecond output precision is a limit of the interchange format and is recorded as the transcript's time precision.
- Bitmap formats (`hdmv_pgs_subtitle`, `dvd_subtitle`, `dvb_subtitle`, `xsub`) return an explicit unsupported-format result naming the codec. They are not converted and not sent to OCR in M1. The refusal code is chosen in M1-C against the existing `KatorErrorCode` set.
- Runs through the shared job slot with the same headroom, timeout and cancellation rules.

### 4.3 Format support

| Format | Initial support | Notes |
| --- | --- | --- |
| SRT | Parse via the existing timestamp grammar | Reuse the grammar and tag stripping. Do **not** reuse `parseSrt`'s post-processing: it shortens overlapping cues and drops colliding ones, which is a caption-track rule, not a transcript rule. The Captions panel's current import behavior stays unchanged and regression-tested. |
| WebVTT | Supported text subset | Header, cue identifiers, `start --> end` with optional hours, cue text. Cue settings, `STYLE`, `REGION`, `NOTE` blocks and inline tags are skipped and counted. Timestamp tags inside cue text are stripped. |
| ASS/SSA | `[Events]` `Dialogue` lines: timing and text | Columns follow the `Format:` line. Override blocks `{...}` are removed; `\N`, `\n`, `\h` become line break or space. Text inside drawing mode (`\p`) is vector data and is never emitted as dialogue. `Comment:` lines are not cues. Styles, layers, margins, effects, `[Fonts]` and `[Graphics]` sections are not interpreted, decoded or written to disk. Nothing referenced is fetched or evaluated. The report lists counts of each ignored construct and states that ASS fidelity is not claimed. |
| Embedded text | FFmpeg extraction as above | SRT/WebVTT output only. |
| PGS / VobSub / other bitmap | Explicit unsupported-format response | |
| Burned-in | OCR with installed `PP-OCRv6 Small` (PR C, region selection/sample test in PR E) | The native worker scans a chosen normalized subtitle region (default lower-centre) at 10 FPS, with a preview drag/resize overlay and one-frame sample test; approximate display timing, review before adding. Accuracy and low-profile hardware qualification remain open. |

Bounds (initial, adjustable with evidence): file size, cue count, cue text length and line count are capped; exceeding a cap refuses or reports truncation explicitly. Encoding: UTF-8 (with or without BOM) and UTF-16 with BOM only, as the existing `decodeSubtitleFile` does (it currently lives in the web package; M1-C moves the shared decoder to where the server can use it without changing its behavior). Other encodings are refused with a message, never guessed.

Text handling: normalize only line endings; remove NUL and other C0 control characters except newline. **Do not Unicode-normalize, reorder or insert zero-width characters**; Khmer and Chinese text are preserved as acquired.

**Implementation (M1-C):** parsers in `packages/kator-core/src/subtitle-sources.ts` (shared with `parseSrt` only for the SRT timestamp grammar), DTOs in `packages/contracts/src/source-transcript.ts`, acquisition, store and staleness in `apps/server/src/subtitle-acquisition.ts`.

- **Routes** (capability token, not agent tools): `POST /api/projects/<id>/transcripts` with `{assetId, source}` where `source` is `{kind:'external-file', path, offset?, language?}` (path resolved through the same authorized-folder rules as import) or `{kind:'embedded', streamIndex}`; `GET .../transcripts` lists summaries with a status; `GET .../transcripts/<transcriptId>` returns one. Refusals return `{error}` with a closed code (`SUBTITLE_ACQUISITION_ERROR_CODES`) and, for unsupported streams, the validated codec name. They are separate from `KATOR_ERROR_CODES`.
- **Text.** Only line endings are normalized and control characters removed (counted). Markup syntax is removed (counted). Each line is trimmed and empty lines are dropped, so block structure does not leak into the text; words, spacing inside a line, zero-width characters and Unicode form are untouched.
- **Malformed cues.** A cue whose time line is unreadable is counted as dropped and its text is never absorbed into the cue before it. Cues with `end <= start`, no text, or text over 2000 characters are dropped with a count; reading stops at 20,000 cues and says so. Files over 8 MiB are refused; encodings other than UTF-8 and BOM-marked UTF-16 are refused.
- **ASS.** Only `[Events]` dialogue is read. Style, font and graphics lines are counted and never decoded; override blocks and `Comment:` lines are skipped and counted; text in drawing mode is dropped. Only two-digit (centisecond) times are accepted. A `Name` column becomes the speaker when it is at most 80 characters.
- **Embedded.** FFmpeg writes the one selected stream as SRT in a private temporary directory (`-nostdin`, `file` protocol only, output size capped, 60 s timeout) inside the shared media job slot; the directory is always removed. Output resolution is therefore milliseconds, recorded as the transcript's `timePrecision`. Bitmap and unknown codecs are refused before FFmpeg runs.
- **Identity.** `transcriptId` is derived from the asset fingerprint, parser version and the origin identity (file SHA-256, format and offset, or stream index and codec), so acquiring the same source again is idempotent. A replaced file has a new SHA-256, so it is a new transcript whose `supersedes` points at the previous one for the same file path or stream; the old transcript becomes `source-file-changed` and nothing else is affected.
- **Storage.** Acquired transcripts are rebuildable derived data under `<runtimeDir>/derived/transcripts` (memory only when that would sit inside the project folder). The review overlay and its storage decision remain M1-E.
- **Offsets.** An optional signed `RationalTime` offset (at most a day either way) is added exactly. A cue that would start before zero is dropped and counted, not clamped.
- **Not in M1-C:** no UI and no file picker for subtitle files (the existing browser lists media only; the route accepts a path inside the authorized folders), no review overlay, no caption application, no language detection, no diagnostics events.
- **Finding for the owner:** `.mkv`, `.avi` and `.ts` are not importable media types today (`SUPPORTED_MEDIA`: mp4, webm, mov, mp3, wav, m4a, jpg, jpeg, png, webp). Many raw drama sources are MKV with several subtitle tracks. Embedded acquisition works on any asset that is registered; whether to add MKV import (and its preview, proxy and export implications) is a separate decision, not made here.
- **Burned-in subtitle OCR (PR C, region selection/sample test in PR E, under ADR-LA-01):** `POST /api/projects/<id>/transcripts` also accepts `{assetId, source:{kind:'ocr', language?, region?}}` for a registered video whose verified `pp-ocrv6-small` model is installed and whose native `kator-ppocrv6-worker` binary is available. `apps/server/src/ocr-acquisition.ts` resolves the installed, owned model artifacts, reads the video's display dimensions from the stream inventory (floored to even sizes), converts the normalized `region` (default `{x:29,y:75,w:42,h:19}`) to even pixel bounds, and submits one OCR job to the supervised shared task slot with `--roi`. The worker scans that region at 10 FPS; `POST /api/projects/<id>/transcripts/ocr-sample` runs one frame at `atMs` (`--sample-ms`) and returns `{atMs, region, text, confidence}` without storing anything. Validated worker cues become an immutable `SourceTranscript` with `origin.kind:'ocr'`, engine/parser versions, normalized region, model digests, `timePrecision` 1000/1 and a note that timing reflects on-screen appearance. The UI adds a draggable/resizable subtitle area overlay on the preview, **Test at playhead**, **Reset area** and **Read burned-in subtitles** in the existing Transcript panel, shows whether the model is installed, and stores no partial transcript on failure/cancellation. New closed codes are `OCR_MODEL_NOT_INSTALLED`, `OCR_SOURCE_UNSUPPORTED`, `OCR_WORKER_UNAVAILABLE`, `OCR_QUEUE_FULL`, `OCR_FAILED`, `OCR_TIMEOUT`, `OCR_CANCELLED`, `OCR_INVALID_OUTPUT`, `OCR_SOURCE_CHANGED`, `OCR_NO_CUES`, `OCR_REGION_INVALID` and `OCR_SAMPLE_TIME_INVALID`. The worker binary is bundled by the experimental runtime packager as `workers/kator-ppocrv6-worker.exe` with its pinned ONNX Runtime library; missing binaries in a checkout or custom setup fail closed. See [local OCR integration](local-ai-ocr.md).

## 5. Source transcript contract (M1-C/M1-E, proposed)

Two records: an immutable **acquired transcript** and a mutable **review overlay**. Illustrative shape; not a final schema.

```ts
interface SourceTranscript {
  schemaVersion: 'kator.source-transcript.v1';
  transcriptId: string; // server-allocated, stable
  supersedes: string | null; // earlier transcript this re-acquisition replaces
  asset: { assetId: string; sha256: string };
  stream: { index: number; codecName: string } | null; // embedded source stream
  origin:
    | { kind: 'external-file'; fileSha256: string; format: 'srt' | 'vtt' | 'ass'; offset: RationalTime | null }
    | { kind: 'embedded'; extractor: string; extractorVersion: string }
    | { kind: 'asr'; /* reserved, research A */ }
    | {
        kind: 'ocr';
        engine: 'kator-ppocrv6-worker';
        engineVersion: string;
        parserVersion: string;
        region?: { x: number; y: number; w: number; h: number }; // normalized source-picture %
        model: { id: 'pp-ocrv6-small'; detSha256: string; recSha256: string; dictSha256: string };
      };
  language: { tag: string | null; basis: 'container-tag' | 'file-declared' | 'user' }; // never inferred
  timePrecision: { rateNumerator: number; rateDenominator: number }; // e.g. 1000/1 for SRT
  cues: Array<{
    cueId: string; // stable within this transcript
    ordinal: number;
    start: RationalTime; // source-relative, half-open [start, end)
    end: RationalTime;
    text: string; // as acquired
    speaker: string | null; // only if the source carries one
  }>;
  report: { dropped: number; ignoredConstructs: Record<string, number>; warnings: string[] };
  contentHash: string; // over the acquired fields
}

interface TranscriptReview {
  transcriptId: string;
  baseContentHash: string;
  version: number; // optimistic concurrency for overlay writes
  cues: Record<string, { text?: string; start?: RationalTime; end?: RationalTime; speaker?: string | null; status: 'unreviewed' | 'reviewed' | 'rejected'; note?: string }>;
  translations: []; // reserved; see below
}
```

- **Original acquired text** (`cues[].text`) is never modified. The effective text is overlay if present, else acquired. "Reset to acquired" is always possible.
- **Identity:** transcripts name the asset, its fingerprint at acquisition and the stream or file hash. A fingerprint or file-hash mismatch makes the transcript `stale` and read-only until resolved.
- **Timing:** `start`/`end` are `RationalTime` on the same source clock as clip `sourceIn`/`sourceOut`, with a declared precision (for example `ticks` at `1000/1` for SRT, `100/1` for ASS). Conversion from interchange units is exact (`createRationalTime`); no floating-point seconds. Cues must satisfy `end > start`; others are dropped with a count in `report`. A cue shorter than the caption minimum is kept; the caption rule applies at apply time.
- **Overlaps are preserved.** Cues may overlap, repeat or arrive out of order. They are ordered by `(start, end, ordinal)` for display and never shortened.
- **Language:** a tag is recorded only from the container, the file or the user, with its basis. No detection in M1.
- **Speaker:** carried only when the source has one (some ASS `Name` fields). No diarization.
- **Translations:** reserved. M1 ships no provider translation. A translation record, when specified later, must carry the target language, its author (`human`, or a provider plus model and the per-use consent reference), review state, and must never replace the acquired text.
- **Storage:** the acquired transcript is rebuildable from a present, hash-matching source. The review overlay is user work and is **not** rebuildable. Both therefore live in a durable project-scoped store chosen in M1-E, never in a disposable derived cache (today the proxy cache defaults to a directory under the OS temp directory, and the frame cache sits under the runtime directory). Constraints on that choice: survives cache cleanup; atomic writes consistent with the lifecycle rules; versioned with refusal of unknown newer versions; included in portable project export only by explicit user choice and treated as private content; no new database engine; not part of `film.html`; separate from diagnostics. Decided in M1-E (see the implementation notes below): files under the runtime directory's `review` folder, with a lifecycle test showing cleanup does not touch them.
- **Authority:** overlay writes use their own optimistic version and server validation. Agents do not write transcripts in M1. Any agent-facing `get_transcript` (see [04](04-agent-intelligence.md)) needs its own bounded specification, labels the content untrusted, and is subject to per-use provider consent.

## 6. Applying a transcript to captions (M1-E)

Integration is with the existing script table and `setCaptions`/`setCaption` commands. There is no second caption path.

- **Source time to composition time.** A cue maps through the clips that place its asset: for each clip whose source range intersects the cue, composition time is clip start plus (cue time minus clip `sourceIn`). A cue crossing a clip boundary is clipped to that clip with a visible note. An asset used by several clips yields one candidate per clip; the person chooses. Unused ranges produce nothing.
- **Quantization.** Cues are converted to the project timebase once, with a declared rounding rule (proposed: start rounds down, end rounds up to a frame boundary, never producing a zero-length cue) shown in the preview of the apply and covered by frame-boundary tests. M1-E confirms or changes the rule with evidence.
- **Overlaps.** The caption track cannot hold overlapping cues. New transcript lines are fitted automatically when applying (owner decision 2026-12-16): trim the earlier new line to the next start; if that would fall under 100 ms, trim the later start to the earlier end instead; if neither keeps both usable, keep the longer line and skip the other. Existing captions are never changed; a new line that cannot fit around them is skipped. The apply summary reports how many overlaps were fitted or skipped. Manual per-pair choices remain supported in the planner API but are not shown in the main transcript flow. The transcript itself is unchanged.
- **What text is applied.** The text in the language the person chooses to apply: acquired text as read, or corrections saved in the optional review overlay. Source-language text that the pinned caption fonts cannot draw (for example Chinese) is refused by the existing undrawable-character check; M1 adds no font and no renderer. In Trial 1 the source text is working reference beside the Khmer text the person writes or reviews.
- **Limits and safety.** Existing caption limits apply (`MAX_CAPTION_CUES`, `MAX_CAPTION_CHARS`, line count); over-limit input is refused or applied by selected range, not truncated. The command carries the expected revision; locks and stale revisions are refused by the existing path with no partial mutation.
- **Human work first.** Review state and corrections live in the overlay; applying creates an ordinary revision with undo.

**Implementation (M1-E part 1: overlay and apply planner):** `apps/server/src/transcript-review.ts`, `packages/kator-core/src/transcript-apply.ts`, DTOs in `packages/contracts/src/source-transcript.ts` (`kator.transcript-review.v1`). The web panel and subtitle picker are part 2.

**Implementation (M1-E part 2: transcript panel and subtitle picker):**

- **Picker.** The existing authorized file browser gained `mode="subtitle"` (single selection) and the library listing gained `?files=subtitle`, which lists folders plus `.srt`, `.vtt`, `.ssa` and `.ass` files. There is no separate browser, upload route or media registry; the chosen path goes to the existing acquisition route and is read-only there.
- **Source choice.** `GET /transcripts/sources?assetId=` returns the asset's subtitle streams from the stored inventory (index, codec, language, class, default, forced, supported). Bitmap tracks are listed but not selectable ("Pictures of text"). A lone readable track is preselected, never read without a button press.
- **Panel.** A "Transcript" tab in the right panel: read (file or track, optional language, optional millisecond shift), list (stale states shown as badges), review (per-line text, Reviewed, Skip, Reset; saved against the loaded review version; a conflict reloads and asks the person to repeat the change), and add. A transcript whose video or file changed is read-only with an explanation; its review is kept.
- **Adding.** Planning is client-side and pure (`transcript-plan.ts` over `transcript-apply.ts`). The panel never edits directly: it builds one `setCaptions` plan and submits it through the existing revision-checked edit path, so locks, stale revisions, atomic refusal and undo are the ones every other edit has. New-line overlaps are fitted automatically without per-pair prompts; lines the subtitle font cannot draw are listed as left out rather than silently changed. An unusually dense OCR result shows a warning with the transcript summary, and a successful add offers **Open Subtitles** and **Undo**.
- **Tests.** Web: planner (11), panel with a fake API (12), file browser subtitle mode (3). Server: sources route and subtitle-file browsing.
- **Browser evidence (added after owner review).** `apps/web/e2e/transcript.e2e.ts` runs the real server and Chromium: it reads an SRT file through the picker, corrects and reviews lines, resolves an overlap, adds three subtitles as one accepted revision, undoes it, and checks the acquired transcript (`contentHash` and cues) is byte-for-byte unchanged and the review is kept. It also covers refusal of a stale review version (409, reloaded in the page), refusal of a stale project revision, and a changed subtitle file making the transcript read-only with its review kept. Running it first found a real defect that the fake-API tests could not: the server's CORS allow-list lacked `PUT`, so the browser blocked every review save. `PUT` is now allowed (same origin checks) and `index.test.ts` asserts it. `apps/web/e2e/transcript-visual.e2e.ts` captures the eight owner-listed states plus the narrowest tab strip; the nine PNGs are approved in `baselines.json`. Review also showed the new fourth tab cut the right panel's tab strip off at the panel's narrower widths; the strip now keeps icons and words, then words, then icons only (words stay in the accessible name and a `title`), and the existing "panels resized" guard passes again with its approved baselines unchanged. Not covered: a video with a picture-based (bitmap) subtitle track in a browser (MP4 cannot hold one; the unit tests cover it), and Windows.

## Follow-up after owner visual review of #75 (2026-12-14)

- **Review is optional (owner decision 2026-12-16).** The apply planner uses `transcriptEligibility` (`packages/kator-core/src/transcript-apply.ts`): acquired lines are eligible as they are, and only lines explicitly marked `rejected` (Skip) are left out. The review overlay remains available to correct text, mark lines reviewed for bookkeeping or skip bad lines, and it is collapsed by default; nothing requires reviewing every line before adding. A transcript that is not `current` adds nothing. New-line overlaps are fitted automatically when applying.
- **Explicit transcript delete (owner decision 2026-12-16).** Each transcript list row offers a Delete action with confirmation. `DELETE /api/projects/<id>/transcripts/<transcriptId>` removes the cached transcript, its pinned copy and its review overlay from this machine, returns the updated list, and leaves source media, subtitles on the timeline and project revisions untouched. Unknown ids return 404 and deleting requires the loopback capability token. The Transcript panel offers direct progress with ETA and dynamic text while a local OCR task runs.
- **Saved review corrections are durable.** The first saved correction `pin`s the acquired transcript into `<runtimeDir>/review/acquired/<transcriptId>.json`, beside the review overlay, before the review is written (if pinning fails the save is refused as `REVIEW_STORAGE_UNAVAILABLE`, so a review never exists without its cues). `TranscriptStore` reads the cache first and the pinned copy second, and lists both. Cache cleanup removes only unreviewed, rebuildable transcripts. Tests: unit (pin, cleanup, new store instance, missing subtitle file reports `source-file-missing`, an unpinned entry is lost as expected) and a browser test (review, stop the server, delete `derived/`, delete the subtitle file, restart: the transcript and corrections are readable and read-only). The pinned copy is private content like the review and stays on this machine; it is included in future full-project backup together with the review. No new database is used.
- **Baselines.** The new tab strip is an intended visual change, so 19 of the existing screenshots were regenerated as candidates (their earlier approvals no longer described them); see `apps/web/e2e/README.md` for provenance. Unaffected screenshots were not touched. The owner reviewed and approved all 28 candidates (these 19 and the 9 Transcript screenshots) at commit `3a828b0` on 2026-12-14. After the design-system PRs reached `main`, 23 of them rendered differently; the owner reviewed and approved those 23 at commit `7474e633926f94ca6f66c4f3ff163bf0d0bb912b` on 2026-12-14 (all 40 baselines are approved); see `apps/web/e2e/README.md`. Open evidence, not accepted: the full Playwright run on the integrated code was 66 of 68, and the Gate 6 `reliability-drift` check failed 2 of 8 runs on this branch (0.0686 against a limit of 0.06) while passing 4 of 4 in isolation and 3 of 3 on a clean `main`. Load sensitivity is plausible but not an established cause; Gate 6 reliability is not marked accepted, the threshold is unchanged, and a matched-workload investigation on `main` and the integrated build (CPU contention, FFmpeg concurrency, browser timing) remains open, as do the two local `media-proxy.test.ts` timeouts.

## Owner decisions after review of #67 to #75 (2026-12-14)

| Decision | Direction |
| --- | --- |
| Review overlay storage | Stays in the runtime directory (`<runtimeDir>/review`). |
| Overlay timing edits | Deferred until Trial 1A. |
| `editing-v1` precision | Float-decoded sources keep `pcm_f32le`. |
| MKV audio-stream selection | Persisted on the canonical asset record, bound to the asset fingerprint (see [ADR-M1-02](08-roadmap-decisions.md#adr-m1-02--matroska-mkv-import-owner-approved-2026-12-14)). |

**Three kinds of data, three lifetimes.**

| Data | Storage | Lifecycle |
| --- | --- | --- |
| Acquired source transcript | `<runtimeDir>/derived/transcripts` | Rebuildable analysis |
| Human transcript corrections (review overlay) | `<runtimeDir>/review` | Durable. Not a cache: cache cleanup never touches it |
| Approved timeline captions | The canonical composition (`film.html`) | Revision-controlled |

Copying or moving the project folder does **not** transfer unapplied transcript corrections: they stay on the machine that made them, because they live in the runtime directory, not in the project folder. Lines already added to the subtitles are in the composition and travel with it. The same holds for the pinned copy of an acquired transcript that a review refers to. Full-project backup and portable export must include review data when they are built; until then this is a documented limit, and no extra database or portability UI is part of M1.

**Review fields and timing.** Editable review fields are text, speaker, status and note. Cue timing is not editable in the Transcript tab, and it must not grow into another timeline. Timing can be corrected in the existing subtitle workflow after the lines are added. During Trial 1A, record whether subtitle timing correction is a repeated source of friction; if it is, add explicit reviewed start and end overrides that leave the acquired cue untouched.

**Audio precision and size.** `editing-v1` keeps the decoder's precision rather than quantizing it. Calculated size per hour of audio, excluding container overhead:

| Profile | Format | Size per hour |
| --- | --- | --- |
| Analysis | 16 kHz mono PCM16 | 115.2 MB |
| Editing | 48 kHz stereo PCM16 | 691.2 MB |
| Editing | 48 kHz stereo float32 | 1,382.4 MB |

The saving is in not extracting unnecessarily (on demand, one profile at a time, cached), not in lowering precision early. The 2 GiB audio cache budget is an initial working value. **Known limit:** the proxy and audio caches each enforce their own budget and check free-space headroom before a large write (the shared helpers in `media-proxy.ts`); other derived data (thumbnails, frames, peaks, transcripts) is small or checked separately and was not audited for this note. There is no combined budget across caches, so together they can use more than any one of them is allowed. A shared accounting is not part of M1; it is recorded here so it is not assumed. The three duration bases (`stream`, `container-upper-bound`, `unavailable`) stay distinct everywhere they are shown or stored, and must never be presented as equivalent.

- **Storage decision (closes the open item in section 5).** Review overlays are JSON files in `<runtimeDir>/review/<transcriptId>.json`, beside the runtime database and outside every `derived` cache directory, so cache cleanup cannot remove them (tested by deleting `derived/` and reading the review back). They are not in the project folder: that folder is a Git repository meant to travel, and review text is private content that must not move or commit without an explicit choice. The trade-off is that a review stays on the machine whose runtime directory holds it; carrying it with a project is a later, explicit export feature. No new database engine, and nothing in `film.html`.
- **Versioning and writes.** `GET` and `PUT /api/projects/<id>/transcripts/<transcriptId>/review` sit behind the capability token and are not agent tools. A `PUT` carries `expectedVersion` and a list of edits (`text`, `speaker`, `status`, `note`; `null` resets a field); the whole list is applied or none, the version rises by one only when something changed, and a stale version returns `REVIEW_VERSION_CONFLICT` with the current version. Read, check and write run without yielding, then a temporary file is fsynced and renamed. A review for different transcript content (`REVIEW_BASE_MISMATCH`), a newer schema (`REVIEW_UNSUPPORTED_VERSION`) or a corrupt file (`REVIEW_STORAGE_UNAVAILABLE`) is refused and the file is left exactly as it was. A failed write is an error, never an in-memory pretend save. A transcript whose asset or subtitle file changed is read-only (`REVIEW_TRANSCRIPT_STALE`) but its review can still be read. Re-acquiring the same file gives the same transcript id, so the review reattaches.
- **Scope kept small.** Overlays hold text, speaker, status (`unreviewed`, `reviewed`, `rejected`) and a note. Timing edits are not supported yet; the acquired timing is used as is.
- **Mapping.** A cue maps through every clip that places its asset: composition time is the clip's `at` plus the cue time minus `sourceIn`, in exact rationals (BigInt, no floats). A cue crossing a clip edge is clipped with a note; a cue outside every clip is reported as skipped; an asset used by several clips gives one candidate per clip; a caption already applied from the same cue and clip is recognized by its stable id and skipped, so applying twice adds nothing.
- **Quantization rule (confirmed with evidence).** The start rounds down and the end rounds up to whole frames of the project timebase, never leaving a zero-length caption; a result under the 100 ms caption minimum is extended frame by frame and flagged. A caption holds whole milliseconds and the renderer shows it from frame `ceil(ms * fps / 1000)` (`caption-render.ts`), so each frame boundary is stored as `floor(frame * 1000 / fps)` milliseconds. The tests assert, for 24, 25, 29.97, 23.976, 30, 59.94 and 60 fps and 20,000 frames each, that this lands every boundary on its own frame under both the exact and the renderer's own float formula; rounding a boundary up instead puts a caption one frame late.
- **Overlaps.** New lines are fitted automatically (trim earlier end to next start, else trim later start to earlier end, else keep the longer usable line and skip the other). Existing captions are never trimmed, moved or removed; new lines that cannot fit around them are skipped. Manual resolutions still override the automatic fit when supplied by a caller. The apply summary reports fitted and skipped counts. The 100 ms minimum remains enforced and undrawable text stays reported as left out.
- **Other blocks.** An included cue with undrawable characters (such as Chinese), empty text, an over-long speaker or text over the caption limits blocks until it is excluded; more than 1000 resulting captions is refused rather than truncated. The planner returns a complete caption list and the web client sends it through the existing revision-checked `setCaptions` path, so locks, stale revisions, atomic refusal and undo are the existing ones.
- **Not in part 1:** no web UI, no subtitle-file picker, no embedded-stream listing route, no diagnostics events.

## 7. Privacy, security and diagnostics

- Transcripts, subtitle files, stream titles/tags and extracted audio are private content (see [10](10-telemetry-diagnostics.md), [11](11-project-lifecycle.md)). Rebuildable does not mean public.
- No outbound requests. Provider calls that include transcript text need the existing explicit per-use provider consent; translation is never automatic.
- Diagnostics may record only closed enums and bounded numbers (method, outcome, refusal code, counts, durations). No cue text, file names, paths, stream titles, language strings or hashes. New event names extend the existing closed allowlist in the implementing PR.
- All new routes sit behind the existing loopback capability token and path-containment rules, and are not agent tools. Subprocesses use argument arrays only. Cleanup removes only verified Kator-owned derived paths and never subtitle originals, media or overlays.

## 8. Delivery sequence and required tests

Regression tests ship inside each implementation PR. M1-A changes documentation only.

| PR | Scope | New dependencies | Required evidence (minimum) |
| --- | --- | --- | --- |
| M1-A | ADR and this contract | None | Review of consistency with existing specs and code references. |
| M1-B | Stream inventory | None | Fixtures: audio-only, multi-audio, multi-subtitle, attachment stream, rotation, no audio, truncated/corrupt file, ffprobe failure, oversize output bound, nonzero stream start; cache invalidation on fingerprint and schema version. |
| M1-C | External and embedded subtitle acquisition | None | SRT, VTT and ASS parsers: BOM, UTF-16, CRLF, empty and invalid cues, overlaps preserved, ASS drawing/override/Comment/font sections, VTT NOTE/STYLE/REGION, cue and size caps; bitmap refusal; embedded extraction; replaced-file invalidation of only its transcript; existing Captions import unchanged; exact rational conversion. |
| M1-D | Cached audio extraction | None | Both profiles; nonzero audio start offset; sample-exact duration; no audio stream; cache hit, lease and eviction; disk-headroom refusal; cancellation and timeout cleanup; shared-slot queue limit; originals unchanged. |
| M1-E | Source transcript integration with the script table | None | Review overlay persistence and cleanup-survival; optimistic version conflicts; stale source; mapping through split/trimmed/multiple clips; frame-boundary quantization; blocked apply on overlap and on undrawable text; stale revision and lock refusal; no partial mutation; undo. |
| Research A | Local ASR feasibility | Conditional | See section 9. |
| Research B | Local OCR feasibility | Conditional | See section 9. |

Each implementation PR also records exact commit, commands, outcomes and skipped tests, and updates the relevant specification. Visual baselines change only with explicit owner review.

## 9. Research A and B gates (ASR and OCR)

Separate, timeboxed and isolated (outside product code, like [ADR-D02](adr-d02-playback-feasibility.md)). Neither integrates a runtime into the product, and neither is a dependency until a follow-on ADR accepts it. Required evidence before any recommendation:

- **License:** code, model weights and training-data terms, redistribution rights and notices (`THIRD_PARTY_NOTICES.md`), pinned versions and checksums.
- **Form:** a native binary or ONNX-style runtime callable as a supervised subprocess. A Python runtime is out of scope for M1.
- **Egress:** no network use at run time and no model download without explicit disclosure and consent; verified, not assumed.
- **Accuracy:** measured on permitted footage with rights documented (character error rate for Chinese subtitle OCR, word or character error rate for speech where applicable), with the reviewer and method stated. Unmeasured is reported as unavailable.
- **Resources:** peak memory, time as a multiple of media duration and disk use on the Gate 6 reference profile (`Windows 11 / i5-8250U / UHD 620 / 8 GB RAM`) and on the development machine, clearly labeled. Compatibility with the single shared media job slot and cancellation.
- **Timing quality:** whether timestamps meet the transcript contract's precision. OCR research must also state how subtitle-region selection, change detection and cue reconstruction are validated, and how OCR and ASR results coexist as separate transcripts without overwriting each other or a subtitle-file transcript.

VoxPocket research remains independent: it addresses Khmer voice generation, not subtitle acquisition or speech recognition.

## 10. Out of scope for M1

Matroska (`.mkv`) import is governed by [ADR-M1-02](08-roadmap-decisions.md#adr-m1-02--matroska-mkv-import-owner-approved-2026-12-14) and is implemented in its own PR (section 11), before Trial 1A. It is the only container added; AVI and MPEG-TS stay deferred.

Python runtime integration; new database engines or vector databases; speaker diarization and source separation; automatic external-provider translation; new caption renderers or fonts (the libass path from ADR-P1-01 stays); another job scheduler; Tauri or Rust migration; any change to Gate 6 thresholds or acceptance; dubbing; batch production.

## 11. Matroska (MKV) import (ADR-M1-02 implementation)

Implemented in one PR on top of M1-A to M1-E. It adds `.mkv` to the supported media registry and nothing else: no new demuxer, decoder, dependency, media registry, job scheduler or remux step. `.avi`, `.ts`, `.mka` and bitmap-subtitle recognition stay deferred.

- **Registration.** `.mkv` is a `video` entry in `SUPPORTED_MEDIA`. Import reads ffprobe's `format_name`; a `.mkv` whose container is not Matroska (for example an MP4 renamed) is refused, as are junk and truncated files. Both the file browser and the folder scan list `.mkv`. A failed stream inventory at import makes the file skipped, never a partial asset.
- **Asset record.** `MediaAssetRecord` (in `project.json`, not `film.html`) gains two optional fields: `container: 'matroska'` and `selectedAudioStream: { streamIndex, codecName }`. `schemaVersion` stays `1`: the fields are additive and optional, existing assets and projects are unchanged and keep exactly today's behavior, and Phase 0 has no released builds that could read a project without them. A project that carries the new fields opens in this and later builds; an older build ignores them but would also be unable to import `.mkv`. The selection is valid only for the asset's SHA-256 (inventory SHA must match) and for a stream index and codec that still exist; otherwise it is `AUDIO_SELECTION_INVALID`, never silently re-pointed.
- **Selection rule (M1-B).** A lone audio stream, or a single `default`-flagged one, is selected at import. Several audio streams without one unambiguous default leave no selection and the asset is "choice required". Language is never used to guess. A file with no audio stream has no selection and plays silent.
- **Interpretation recorded for the owner.** "Choice required" applies only to assets whose `container` is `matroska`. A non-Matroska asset with no recorded selection (every existing project) is `legacy`: FFmpeg's default audio pick is kept everywhere, cache keys are unchanged, and no existing project switches track.
- **One resolver everywhere.** `resolvePlaybackAudio` (`apps/server/src/audio-selection.ts`) returns `stream`, `none` or `legacy` for an asset and a fresh inventory, or throws `AudioSelectionError` (`AUDIO_CHOICE_REQUIRED`, `AUDIO_SELECTION_INVALID`). The same result drives:
  - **Proxy.** For `stream` or `none`: `-map 0:v:0`, `-map 0:<index>` or `-an`, `-sn -dn -map_chapters -1`, `-protocol_whitelist file`. Bitmap subtitle, data and attachment streams can therefore not fail a proxy build. The proxy cache key carries `-a<index>` or `-a-none`.
  - **Waveform peaks.** `-map 0:<index>`; the peaks cache key carries the same suffix.
  - **Audio extraction (M1-D).** `stream` defaults to the asset's selection. An explicit `stream` parameter still wins and never changes the asset.
  - **Export.** The render plan resolves per asset; the clip's audio input is `[i:<index>]` instead of `[i:a]`, and a silent asset adds no audio. The original is re-verified by SHA-256 and read with `-protocol_whitelist file`.
  - Proxy and peaks routes answer **409** `{ error: 'AUDIO_CHOICE_REQUIRED' | 'AUDIO_SELECTION_INVALID', candidates }` before any work starts.
- **Routes (loopback token, not agent tools).** `GET /api/projects/<id>/audio-tracks?assetId=` returns the track list and state (`selected`, `choice-required`, `no-audio`, `invalid`, `default`); `POST /api/projects/<id>/audio-stream` takes `{ requestId, assetId, baseRevision, streamIndex | null }`. The POST is serialized, revision-checked (409 `STALE_REVISION`), video assets only, validated against a fresh inventory, and committed through `ProjectManager.commitRevision` with journal operation `media_audio_stream`. It creates one revision, and checkpoint restore carries the selection, so the editor's existing undo restores the previous choice. Nothing is derived from a change except new cache keys.
- **Preview.** A Matroska clip's preview URL is the proxy URL with `audio=<index|unset>`; the original is never requested, never falls back, and `mediaTypeForPath` still has no `video/x-matroska` entry (a separate `derivableMediaType` lets only FFmpeg-reading routes accept it). While a choice is required the monitor shows a plain failure message and the inspector's Sound section shows the track picker with a warning notice.
- **Timing finding.** MKV AAC priming gives the container a start time of about -21 to -23 ms. FFmpeg shifts the video forward by that amount and the proxy encoder's 1/fps clock rounds it to a whole frame (+33 ms at 30 fps), which tripped `PROXY_PTS_DRIFT` against the unchanged 25 ms tolerance. The fix in explicit-mapping mode is `setpts=PTS-STARTPTS` before the scale filter; no threshold changed. A flash/beep fixture verifies the flash at 1.000 s in both source and proxy, and a trimmed export (`sourceIn` 0.5 s) was measured aligned without any change. Removing the filter fails three tests.
- **Start offsets are refused, not shifted (owner reviews of #81).** The export filter restarts the trimmed picture and the trimmed audio each at zero (`trim`/`atrim` then `setpts`/`asetpts=PTS-STARTPTS`), so the export moves one against the other by the difference of their effective starts. Measured with Kator's own exporter on a fixture whose audio starts about 1 s after the picture, the beep is at 2.000 s in the source and 1.021 s in the export. Rather than add a timestamp-normalization step, the shared resolver refuses, for a Matroska source only:
  - a first video stream that starts more than 50 ms from zero (`UNSUPPORTED_NONZERO_START_TIME`; this is the proxy's existing tolerance, unchanged);
  - a selected audio stream that effectively starts more than **50 ms after** the picture, or more than **20 ms before** it (`UNSUPPORTED_AUDIO_START_OFFSET`). The effective start is `max(0, start)` because a trim removes anything before zero, so the roughly -21 ms start AAC priming leaves counts as zero;
  - a picture or selected audio start the file does not state (`SOURCE_TIMING_UNAVAILABLE`). Unknown timing is never read as zero. A silent file only needs the picture's start.

  **Late sound is kept, not closed up (updated 2026-12-23).** A sound that starts up to 50 ms after the picture keeps its delay in the proxy, the waveform and the export, so it is no longer an export error. `PlaybackAudio` carries `delayMs` and the proxy and peaks keys carry `-d<ms>`. The export and the waveform fill the gap from the decoded timestamps, not from the stated start, because FFmpeg versions differ by the AAC priming (about 21 ms). Measured on Windows with FFmpeg 9.1 (bundled) and 8.1.1: sound 0, 19 and 40 ms late stays within 5 ms of the source in the proxy (single pass and joined parts), the export, trims at 1 and 15 frames, and both stream-copy exports.

  **Why 20 ms for a late picture.** This direction is not corrected. The Gate 6 marker-based export synchronization limit is 33.4 ms (about one frame at 30 fps). The exported error equals the effective start difference: across ten measured fixtures (real proxy and real export, FFmpeg 8.0.1) it matched to within 1 ms, for example a 0.033 s late picture gave 0.033 s. A 20 ms limit therefore keeps the worst accepted export error at 20 ms, inside 33.4 ms, and refuses a picture that is a whole frame late. In the proxy the source offset is preserved, so a source with a late picture can still differ between preview and export by up to that 20 ms; the AAC-priming-only case differs by 0. The 50 ms picture limit alone was not enough (a 43 ms late picture exported 43 ms off), which is why the audio-versus-picture limit is separate.

  The proxy, waveform and export all call the resolver, so they refuse together (409 on the proxy and peaks routes, a failed export job with the same code). A trim cannot get around it because the whole source is refused. Non-Matroska assets keep today's behavior. Audio extraction (M1-D) is not refused, because it records the stream start rather than correcting it. Choosing a track does not pre-check timing, so a refused track is reported when the preview or export is built. Tests: refusal for audio 1 s, 100 ms late and for a 1-frame-late picture (proxy, peaks, export plan, trims before and after the audio start); acceptance at AAC priming only and at 19 and 40 ms audio delay with the proxy and export error measured under 5 ms; unknown start refused for audio, picture and silent files.
- **Evidence and gaps.** `apps/server/src/matroska-import.test.ts` (FFmpeg-generated fixtures only) covers the full consistency flow: create, 409 before choice, track list, choose (stale and subtitle-stream refusals), proxy, peaks, extraction, export, change and undo, reopen, original SHA-256 unchanged. `apps/web/e2e/matroska.e2e.ts` runs the same in a real browser. Screenshots are in `docs/evidence/m1-mkv/` as evidence only, not baselines. **Not covered and unavailable, not zero:** a real PGS/VobSub MKV (the available FFmpeg cannot generate one; safety is shown by the mapping arguments and a proxy built from a file with SRT and ASS streams); an undecodable video codec; Windows FFmpeg; large real-world or variable-frame-rate MKV; HEVC, AV1 or VP9 video; a picture up to 20 ms later than the sound (kept in the proxy, restarted at zero in the export); Matroska timestamp gaps; proxy build time on long sources. Windows hardware acceptance is still required before release.

## 12. Long-source preview readiness (ADR-M1-03)

Direction and decision: [ADR-M1-03](08-roadmap-decisions.md#adr-m1-03--long-source-preview-readiness-owner-approved-2026-12-15). It follows [Trial 1A phase A](evidence/trial-1a/phase-a.md), where a 65-minute episode could not be previewed at the default 512 MiB cache budget and the proxy request blocked for minutes.

- **Cache profile.** `standard` (default) is unchanged: the OS temporary directory, 512 MiB. `KATOR_MEDIA_CACHE_PROFILE=extended` selects 2 GiB in `<runtimeDir>/derived/proxy` (`KATOR_MEDIA_CACHE_DIR` names a root instead; each project then uses its own `<root>/kator-proxy/<projectId>` folder, so projects sharing a root never evict each other's files). The extended profile is refused, and the standard one used, when its folder is RAM-backed (`tmpfs` or `ramfs`, detected on Linux only), inside the project folder (checked on the path as given and again with symbolic links resolved, before and after the folder is created), or cannot be created. The status route reports `cacheProfile` and a closed `cacheFallbackReason` (`RAM_BACKED_LOCATION`, `INSIDE_PROJECT_FOLDER`, `LOCATION_UNAVAILABLE`); never a path. The 2 GiB figure is an initial candidate, not a measured optimum. One total budget covers every derived file: a single artifact never bypasses it, eviction is the existing lease-aware LRU, and the disk-headroom check is mandatory. Only proxies use the extended folder; frames, audio and sheets are unchanged.
- **Early estimate.** `PROXY_ESTIMATED_BYTES_PER_SECOND` is 332,000, the one measured episode's 265,602 bytes per second of source plus 25 percent. It is a heuristic from a single source, not a model. It is checked from the asset's recorded duration before anything is queued, and again from the probed duration (a Matroska video stream states none, so the recorded duration stands in) before FFmpeg starts. It refuses with `PROXY_ESTIMATE_EXCEEDS_CAPACITY` when the estimate exceeds the remaining budget, and with `INSUFFICIENT_DISK_SPACE` when free space cannot hold the estimate plus the headroom. It can refuse a source that would have fitted; it cannot let an oversized output through, because the output limit is still enforced while FFmpeg writes (`DERIVED_ARTIFACT_TOO_LARGE`).
- **Lifecycle.** `ProxyPreparations` (`apps/server/src/proxy-preparation.ts`) wraps `MediaProxyManager.ensureProxy`: `idle`, `queued` (waiting for the existing job slot), `preparing` (disk and capacity checks, original SHA-256), `generating` (FFmpeg `-progress`, fraction of the source; null otherwise), `verifying` (output timing and frame PTS checks), `ready`, `failed` (closed code only) or `cancelled`. Duplicate requests join one build. Cancel aborts the same `AbortSignal` the manager already honors, which kills FFmpeg and removes the temporary file. A failed or cancelled build is started again on request. Ready is a property of the file on disk, not of a past job: a proxy the cache has since evicted reports `idle` and is rebuilt asynchronously on the next request, and the serving route only leases a proxy that exists (it never builds inline). Each status carries the audio choice it belongs to, and the editor ignores a status for another choice. It adds no scheduler.
- **Preview first; the queue names what it waits for** (owner-approved after [Trial 1A phase B](evidence/trial-1a/phase-b.md), 2026-12-15). On first open, Phase B's preview waited about 3 minutes behind the full-episode scrub contact sheet, which the monitor had requested first, while the editor said "Waiting for another preview to finish".
  - **Contact sheet after the preview.** The monitor now asks for a clip's contact sheet only after that clip's preview proxy is ready. A sheet it already holds is used at once.
  - **Waveform not deferred.** The timeline's waveform request is unchanged. It is one short audio decode, and moving it would mean passing preview state from the monitor to the timeline.
  - **Labelled jobs.** Each job in the shared media job slot carries a label from a closed set: `preview`, `contact-sheet`, `frame-sheet`, `title-card`, `caption`, `waveform`, `audio-extraction` or `subtitles`.
  - **What a queued preview reports.** While queued, the status reports the running job's kind as `waitingFor`, and the editor names it ("Waiting for scrubbing thumbnails to finish"). If there is no label, the editor shows general wording ("Waiting for other media work to finish"). It never shows an unknown kind.
  - **Unchanged.** The queue is still first in, first out with one concurrent job, nothing already running is interrupted, and cancellation is untouched. No scheduler was added.
- **Scrub sheet from the proxy for long sources** (owner-approved approach C of the [scrub-thumbnail spike](research/scrub-thumbnails.md), 2026-12-15). A clip the editor plays from a preview proxy asks for its scrub sheet with `source=proxy`. This covers Matroska clips and the low-spec proxy of other clips.
  - **When it applies.** For a source longer than 30 s (`PROXY_SCRUB_SHEET_MIN_DURATION_SECONDS`), `MediaProxyManager.ensureProxyScrubSheet` builds the sheet from the ready proxy instead of decoding the original. Shorter sources and clips played from the original keep the full-decode sheet. Their sampling offset of half an interval, which is at most 0.25 s at the 0.5 s minimum interval, is unchanged and out of scope.
  - **Sampling.**
    - The layout is unchanged: at most 60 tiles, 10 per row, 160x90.
    - Tile k is the first proxy frame at or after exactly k × interval, found by one accurate input seek (`-ss` before `-i`) per tile, one after another, in the shared job slot (`contact-sheet`).
    - Each tile's decoded time, from `showinfo` with `-copyts`, must lie within one frame period after its target. Otherwise the sheet fails with `SCRUB_TILE_TIME_MISMATCH`.
  - **Limits and cancellation.**
    - Fixed limits: 5 s per FFmpeg run and 60 s per sheet (`SCRUB_SHEET_TIMED_OUT`). They do not grow with the footage.
    - Cancellation kills the running FFmpeg and is also checked between tiles.
    - Tiles go to a private scratch folder that is always removed, and the sheet is published atomically.
  - **Identity, integrity and eviction.**
    - The cache key is the proxy's file name (source fingerprint, proxy profile and audio choice), the layout and `PROXY_SCRUB_SHEET_VERSION`.
    - The proxy is leased for the whole build. It was checked against the original's timing and frames when published, so the original is not hashed again (`integrity: 'leased-proxy'`).
    - A sheet already built is served even after its proxy is evicted.
    - With no ready proxy, the route answers 409 `PREVIEW_PROXY_NOT_READY` and never falls back to decoding the original.
  - **Unchanged.** The agent's frame-accurate `get_contact_sheet` tool and frame sheets, the exact-frame handoff on release, and the editor's tile mapping (`round(offset / interval)`).
- **Routes.** `GET /api/projects/<id>/proxy-status?assetId=`, `POST .../proxy-prepare` and `POST .../proxy-cancel` (loopback capability token, not agent tools). The grant-authorized `GET .../media/<assetId>/proxy` now never holds a request for a whole build: a built proxy is served; otherwise it starts or joins the build, waits at most 1.5 s for a quick one, then answers 202 with the state and `Retry-After`, 503 with the failure code, or 409 for a cancelled build. The audio rules are unchanged (409 `AUDIO_CHOICE_REQUIRED` and the timing refusals). Existing proxy tests that expected the first request to build now wait until the proxy is ready.
- **Editor.** A proxy-backed clip (every Matroska clip, and the low-spec fallback) asks the server to prepare its proxy and mounts the `<video>` only when it is ready. Meanwhile the monitor shows the real phase, FFmpeg's progress bar, and Stop, Try again or Start again. Editing, the transcript and every other panel stay usable. A proxy the server cannot build for a non-Matroska clip (for example variable frame rate) still falls back to the original file, as a failed proxy request always did; a Matroska clip has no such fallback and shows the failure. A person's own Stop does not fall back. The editor forgets a ready proxy when its clip leaves the screen and asks again when it returns, and when the video cannot load a proxy it had as ready it asks the server once before treating the error as a failure. Proxies are never requested for a clip that is not on screen (no warm-up of the next clip), and the reframe drag layer is hidden while the picture is pending because it covered the buttons (found by the browser test). Fixtures and tests without the API behave as before.
- **Evidence.** Server: `proxy-preparation.test.ts` (stage order, joined requests, cancel and retry, closed failure codes, cache profile and RAM-backed refusal, estimate, real FFmpeg progress and cancel with no leftover file, the 202 route). Web: `proxy-preparation.test.tsx`. Browser: `apps/web/e2e/long-source.e2e.ts` generates a 15-minute MKV and checks progress, a usable editor, Stop, Start again and playback of the proxy.
- **Not changed or not measured.** Original hash verification is unchanged and not yet measured on an unloaded machine. The extended profile is not a UI setting. Range-based proxies are not built. The Windows behavior of the RAM-backed check is unknown (it reports false). The matching Matroska source-duration check against the proxy is skipped when the source states no duration, as before.

**Real-episode observation (one source, one run each).** A 65-minute, 2.8 GB H.264 1080p Matroska episode used read-only and in place, on a heavily loaded 12-core machine (load average about 6 at the end of the run; other work was running). These are single-run observations under contention, not benchmarks, and say nothing about an unloaded machine. The footage is used by owner direction; no written rights statement exists yet.

| Profile | Budget | Outcome | Time | Output |
| --- | --- | --- | --- | --- |
| standard (default, OS temp) | 512 MiB | refused before any encoding with `PROXY_ESTIMATE_EXCEEDS_CAPACITY` | 0.25 s | none |
| extended (`KATOR_MEDIA_CACHE_PROFILE=extended`, physical ext4 directory outside the project) | 2 GiB | `ready` | 430 s | 1,037,597,578 bytes |

Extended phases observed: `preparing` about 20 s (disk checks and the original's SHA-256), `generating` about 330 s with FFmpeg progress rising from 0 to 100 %, `verifying` about 80 s, then `ready`. The earlier unguarded run spent 571 s encoding before failing at the 512 MiB limit; the estimate now refuses the same source in a quarter of a second. The verifying time is dominated by timing and frame checks under load and has not been analysed further. The original's hash was not changed by this work and has not been measured on an unloaded machine.

