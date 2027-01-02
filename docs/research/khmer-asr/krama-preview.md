# Krama Khmer speech

Krama runs locally on CPU in the native `kator-krama-worker` (Rust, [tools/benchmarks/khmer-asr/krama-rs](../../../tools/benchmarks/khmer-asr/krama-rs)). It loads the same pinned ONNX Runtime 1.32.0 library as the OCR and separation workers and needs no Python. No model downloads occur on launch or transcription.

## Native worker (default)

Krama appears in Settings → Local AI → Khmer transcription whenever the worker binary and the pinned ONNX Runtime library are present: `workers/` in a packaged runtime, or `tools/benchmarks/khmer-asr/krama-rs/target/release` plus `ORT_DYLIB_PATH` (or `build/runtime/workers`) in a source checkout. Download from Hugging Face and GitHub verifies 353,206,260 bytes across five pinned files: the Krama encoder, log-mel parameters, config and vocabulary, and Silero VAD. The decoder and the Python helper are no longer downloaded. The worker re-verifies every digest before loading. Runtime packaging builds the crate from `scripts/runtime-pins.mjs` (`kramaWorker`) and stages it in `workers/`.

The pipeline is unchanged except for decoding: the supervisor extracts mono 16 kHz PCM, Silero picks speech spans, and Krama transcribes them at [normal speed](#normal-speed-2026-12-24), weighing [how Khmer is spelled](#spelling-2027-01-02). Exit codes: 0 ok, 1 failure (fixed category on stderr, no paths or text), 2 usage, 130 cancelled. The output file is created exclusively and never overwritten. Transcripts record `engine: krama-worker`, `engineVersion: krama-babc41ec-spelling-v5` (v2 added text times; v3 reads normal-speed audio; v4 keeps [quiet words](#quiet-words-at-the-edges-of-speech-2027-01-02); v5 weighs [spelling](#spelling-2027-01-02)).

### Normal speed (2026-12-24)

Krama used to read a copy slowed to 65%, a setting scored on one very fast narration. Both the native worker and the Python preview (`krama-babc41ec-beam12-v2`) now read the audio at normal speed.

FLEURS `km_kh` test, 20 clips (sentences without digits or Latin text) joined into one recording and sped up with FFmpeg `atempo`, native worker:

| Khmer characters per second of speech | CER, normal speed | CER, 65% |
|---:|---:|---:|
| 12.4 (as recorded) | 4.0% | 8.3% |
| 15.1 | 5.7% | 6.2% |
| 17.7 | 7.2% | 6.9% |
| 19.9 | 11.9% | 9.7% |
| 20.7 | 21.0% | 15.5% |

Three local recordings without a verified transcript were compared with the output of another recognizer (Kiri ASR Medium), which ranks the speeds but does not measure accuracy: a drama excerpt at 12.7 characters per second (normal 8.9%, 65% 11.4%), a phone recording at 13.3 (18.0%, 22.8%) and the original narration at 21.5 (12.1%, 9.2%).

Known cost: very fast speech, from about 20 characters per second, is transcribed less accurately than before. Choosing the speed per recording from a measured speaking rate worked in testing, but the owner judged such recordings rare and chose normal speed for all.

Text comes out later at normal speed: the same text in both runs was a median 58–73 ms apart on eight recordings, so 285 ms is subtracted instead of 220 ms.

### Quiet words at the edges of speech (2027-01-02)

Transcripts lost whole words where speech starts or ends softly: Silero scores them under 0.5 and the kept margin was 160 ms. The native worker and the Python preview (`krama-babc41ec-beam12-v3`) now

- continue speech while the score stays above 0.35 (it still has to start above 0.5);
- keep up to 600 ms before and 500 ms after it, at most halfway to the next speech;
- cut speech in two only above 12.5 s (11 s before), so the margins cause no extra cuts;
- raise quiet speech to a peak of 0.7, by at most 20 times, before recognition.

Native worker, FLEURS `km_kh`, sentences without digits or Latin text joined into recordings. "Lost" counts characters missing in runs of four or more. The settings were chosen on the dev sentences; the test sentences were used once, afterwards.

| Set | CER before | CER now | Lost before | Lost now |
|---|---:|---:|---:|---:|
| dev, 96 sentences, 11,650 characters | 5.75% | 5.17% | 83 | 25 |
| test, 72 sentences, 8,397 characters | 4.62% | 4.26% | 22 | 11 |

Ninety seconds of chords, beats and noise without speech still gave no text. Speech in pink noise, tried with similar settings but without the raised level, did not improve (26.1% before, 26.6%). Real recordings, such as films with music under the voices, were not tested. The Python preview was changed to match and not run.

Regions can now touch across a pause, so `refineKhmerSubtitleCues` rejoins them only when less than 600 ms lies between their sounds.

### Spelling (2027-01-02)

Krama picks the closest-sounding syllable on its own, which often spells a word that does not exist. The native worker now also knows how likely a syllable is after the three before it, and a beam search ([spelling.rs](../../../tools/benchmarks/khmer-asr/krama-rs/src/spelling.rs)) uses that to choose between syllables that sound alike. It happens during transcription, on the computer, without a second step. The Python preview does not have it.

- **Counts.** `krama-rs/data/khmer-clusters.klm` (4.2 MB, SHA-256 `5241462f5a1f68a0301a680c0e189e3e702805d84aa18e30d62b12e8d92eddc5`) is built into the worker. It holds statistics of 22.3 million syllables of Khmer Wikipedia and no text. [build_spelling.py](../../../tools/benchmarks/khmer-asr/build_spelling.py) makes the same bytes again from `kmwiki-latest-pages-articles.xml.bz2` of 2027-01-01 (35,195,561 bytes, SHA-256 `75c99ba00024f263ec01191d3c4cdbb37021502f8054514ddc871bda3e4ba4a9`).
- **Clear sounds stay.** Only a syllable that sounds at least a twentieth as likely as the best one can replace it, and the penalty for a rare spelling is limited. Without this, slang and names were "corrected" into encyclopedia words.
- **Numbers.** Figures are read as words while counting, longer ones also figure by figure. Before that the worker swallowed figures of telephone numbers, which nobody spells out in an encyclopedia: errors in sentences with numbers rose from 2.17% to 4.95%.

Character errors with the same speech regions, before and after; spelling variants such as ឲ្យ and ឱ្យ count as equal. The settings were chosen on the first three rows. Rows four to seven had also been scored with an earlier setting, before figures and clear sounds were handled; the last two were scored once, at the end. Transcribing a minute of speech takes as long as before.

| Recordings | Characters | Before | Now |
|---|---:|---:|---:|
| FLEURS dev sentences (chosen on) | 11,650 | 4.93% | 3.79% |
| numbers, dates, prices, telephone numbers (chosen on) | 2,446 | 2.17% | 1.55% |
| conversation (chosen on) | 1,578 | 4.56% | 4.50% |
| FLEURS test sentences | 8,397 | 3.99% | 2.99% |
| formal sentences | 2,691 | 3.79% | 3.38% |
| everyday topics | 4,497 | 1.16% | 0.67% |
| long talks | 15,936 | 10.08% | 9.96% |
| people reading sentences with numbers (FLEURS) | 5,433 | 5.58% | 4.25% |
| more everyday topics | 5,593 | 1.75% | 1.63% |

Speech in pink noise went from 26.4% to 25.2%; ninety seconds of music and noise without speech still gave no text. Formal sentences, numbers, conversation and talks come from a public test set whose voices are probably synthetic, and some of its long talks leave out sentences of their transcripts, which count as errors here. Krama may have been trained on the recordings of everyday topics. Names, slang, English words in Khmer speech and noisy recordings remain the weak points.

An AI proofreading pass over the finished transcript was built, tried with one provider on public sentences and dropped: it took one to four minutes for 12 to 40 lines, sometimes replaced right words with synonyms, changed the number of errors little (102 to 94 or 102, 62 to 65), and would have sent the transcript out.

### Greedy versus decoder rescoring (2026-12-22)

Same 16 kHz and 0.65× PCM, same VAD spans (identical across all runs), first recording scored against the draft narration reference (draft-reference + draft-second, 0.16–107.04 s, 2,394 characters after Khmer letter/mark normalization). The reference is approximate and unverified; differences below about 0.3 points are within rounding noise.

| Run | CER | Edits | Wall time, 267.8 s / 118.8 s |
|---|---:|---:|---:|
| Python, beam 12 + decoder (previous preview) | 10.44% | 250 | 15.3 s / 14.0 s |
| Python, greedy | 10.36% | 248 | 11.6 s / 11.3 s |
| Rust worker, greedy | 10.15% | 243 | 12.4 s / 12.3 s |

The decoder changed 11 of 15 segments on the first recording and 17 of 18 on the second, but did not lower the error rate. Rust versus Python greedy: identical spans, 5 of 2,373 characters differ on the first recording and 9 of 1,508 on the second, from floating-point order in the log-mel projection (accumulated in f64). Wall times include SHA-256 verification of about 353 MB and model load on the laptop CPU with other work running; they are single runs, not benchmarks. Accuracy on the second recording is unscored (no reference).

Checks: worker cancel (exit 130, no output), tampered encoder (exit 1, digest mismatch, no output), bad arguments (exit 2), existing output (exit 1, not overwritten). With a fresh five-file managed install and no Python, `KATOR_KRAMA_SMOKE_MODELS=<models> KATOR_KRAMA_SMOKE_MEDIA=<video> ORT_DYLIB_PATH=<onnxruntime.dll>` ran apps/server/src/krama-smoke.test.ts through the task supervisor and transcript store — one passed.

## Python research preview

The original source-build experiment remains available for research only with KATOR_KRAMA_HOME. Packaged builds ignore it.

### Run

1. Set up an isolated Python 3.13 environment. Tested dependency versions are numpy 2.5.5, onnxruntime 1.32.0, soundfile 0.14.0, soxr 1.2.0 and huggingface-hub 2.8.0. The pinned Krama helper imports the last three even when using local PCM. Set KATOR_KRAMA_PYTHON to the absolute interpreter path.
2. Set KATOR_KRAMA_HOME to an absolute directory containing vad.onnx at its root and a krama subdirectory. Place the original encoder.int8.onnx, decoder.int8.onnx, krama_onnx.py, logmel_params.npz, vocab.json and config.json from the [pinned Krama release](https://huggingface.co/Nukthean/krama-asr-khmer-onnx/tree/babc41ecce6157039fe5e74bb24fac81bbca19d2) in krama. Use the [Silero VAD ONNX artifact](https://github.com/snakers4/silero-vad/blob/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad.onnx) matching the digest in [worker.py](../../../tools/benchmarks/khmer-asr/worker.py). A changed upstream file will fail verification. Do not edit the pins to bypass a mismatch.
3. Run pnpm start in that environment. Import a video, open Transcript → Speech, choose Accurate and Khmer, then Transcribe speech. Review the draft before applying it. Unset both variables and restart to restore Whisper for explicit Khmer. Auto language selection does not use Krama.

The task supervisor extracts mono 16 kHz PCM. Silero detects speech on the original mix. Krama decodes those regions with beam 12. The server maps draft timings to source time and refines Khmer line breaks. Processing is limited to 30 minutes per request with temporary disk and memory proportional to duration. Speech detection can omit short phrases. Timings within regions are estimates. The preview excludes neural correction, bundled model installation and external inference.

### Evidence and limits

Base 7bd04509bb1fd2938936b836863fd646d9578901 with local changes on Windows. Two full source recordings (267.76 and 118.85 seconds) produced 35 and 38 draft cues through the server callback. A 2–11 second request produced three cues. The opt-in store smoke test verified Khmer output, range bounds, ordering and reload. A headless Chromium run on a nine-second derivative reached the saved transcript via the editor. No screenshot baseline was created. The earlier per-segment research scores do not qualify this whole-track tempo implementation.

- pnpm build and server and web package typechecks passed.
- pnpm exec vitest run --config vitest.config.ts apps/web/src/editor/transcript-panel.test.tsx apps/server/src/asr-acquisition.test.ts apps/server/src/local-tasks.test.ts packages/kator-core/src/khmer-subtitles.test.ts apps/server/src/whisper-backends.test.ts apps/server/src/agent/agent-media-tools.test.ts apps/web/src/ui/ui-sdk-integration.test.tsx — 71 passed.
- With the two preview variables and KATOR_KRAMA_SMOKE_MEDIA set to a local video with Khmer speech between seconds 2 and 11, pnpm exec vitest run --config vitest.config.ts apps/server/src/krama-smoke.test.ts — one passed.

The [Krama ONNX](https://huggingface.co/Nukthean/krama-asr-khmer-onnx), [base checkpoint](https://huggingface.co/Nukthean/krama-asr-khmer) and [EmbeddingGemma 2](https://huggingface.co/google/embeddinggemma-2) listings specify Apache-2.0. Before distribution verify the exact upstream files, [training corpus provenance](https://huggingface.co/datasets/Nukthean/krama-asr-khmer-corpus), helper and runtime dependencies, Silero licensing, attribution and any NOTICE obligations. Include required licenses and modification notices. Keep Kator MIT. No upstream weights or helper code are vendored. Qualification, independent accuracy and alignment evaluation, packaged offline testing, visual review and release approval remain open.

### Local AI visibility check

On Windows at 7bd0450 with the working tree changes, pnpm exec vitest run apps/web/src/editor/settings-dialog.test.tsx apps/web/src/editor/transcript-panel.test.tsx passed 46 tests. Both pnpm --filter @kator/web typecheck and pnpm --filter @kator/web build passed. An isolated Chromium run against the built editor showed Ready in Settings → Local AI and completed speech acquisition for a nine-second clip through Transcript → Accurate → Khmer. No visual baseline changed. No accuracy scoring or packaged release qualification was performed.

The row appears only when the server reports a configured preview. Refresh checks availability. File integrity is checked at transcription time. This original external-folder configuration remains independent of the model installer.

### Progress and subtitle breaks (2026-12-22)

The worker prints `KATOR_TASK_PROGRESS` on stderr from measured samples: 0.35–0.40 while scanning for speech, then up to 0.90 by the share of speech transcribed. Remaining time is estimated from transcription speed only, once 8% of the range has been measured.

Krama text has no spaces. `refineKhmerSubtitleCues` now breaks lines and cues only between words found by the runtime's Khmer dictionary (`Intl.Segmenter`), balances their length and prefers pauses. Misheard words can leave stray consonants, which stay attached to their neighbours. See the next section for cue times.

### Measured text times (2026-12-22)

The worker now reports when each piece of text is spoken: `marks`, a list of `[UTF-16 offset, milliseconds]` per segment, taken from the CTC frame that emitted it (about 26 ms resolution). Emissions trail the sound, so 220 ms was subtracted (285 ms since the change to [normal speed](#normal-speed-2026-12-24)); the median distance from detected speech onset to the first emission was 229 ms on the second recording and 203 ms on 20 concatenated FLEURS clips. The server rejects marks that do not ascend or leave their segment.

`refineKhmerSubtitleCues` uses the marks to choose breaks at pauses, start and end each cue with its own words, and rejoin speech regions that were cut without a pause. A region over 12.5 seconds (11 until 2027-01-02) is still recognized in two parts, so sounds at that cut can be misheard, but the text is no longer forced to break there. Without marks (the Python preview) times stay proportional to text length.

Check: the audio was cut at each cue's times, each cut was transcribed alone, and the result compared with the cue's text. Mismatch includes recognition differences caused by the cutting itself, so only the comparison is meaningful. The correction was chosen on the first 110 seconds of the FLEURS audio and onset distances; the second recording was not used to tune the break rules, but its onset distance informed the 220 ms value.

| Timing | FLEURS, first 110 s: mismatch / matching edges | Second recording: mismatch / matching edges |
|---|---:|---:|
| Proportional (before) | 13.0% / 67% | 23.3% / 50% |
| Measured, no delay correction | 20.5% / 40% | 25.9% / 24% |
| Measured, 200 ms (FLEURS) or 220 ms (second) | 10.9% / 77% | 13.9% / 74% |

These are single runs without human-labelled times, not a boundary-error qualification.
