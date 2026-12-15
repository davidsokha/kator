# Offline Speaker Diarization Benchmark (`sherpa-onnx`, Standalone Research)

Bounded standalone feasibility benchmark of lightweight offline speaker diarization using **`sherpa-onnx`** (`2.0.4`, Apache-2.0 C++/Rust native runtime — shared with Kator's selected `SenseVoiceSmall` CPU ASR engine). All speaker labels are anonymous and project-local (`SPEAKER_00`, `SPEAKER_01`, ...); no face recognition, external biometric identity, or production Python dependency is used.

**Discovery status:** **Closed.** This completes Kator's initial model discovery inventory for the flagship localization workflow; further model searches require a specific demonstrated deficiency.

## Scope and Fixtures

- **Hardware & Runtime:** Windows 11, 4 CPU threads (`0.0 GiB` VRAM — pure CPU), `sherpa-onnx 2.0.4` `OfflineSpeakerDiarization` with deterministic `FastClustering(num_clusters=-1, threshold=0.50)` (automatic speaker count, no oracle speaker count provided).
- **Effective corpus size (4 distinct controlled synthetic fixtures × 2 audio conditions = 8 test files, 16 kHz mono):**
  - `zh_drama_3spk`, `ko_drama_3spk`, `en_drama_3spk` (`43.20 s` each, `11` turns, `3` distinct FLEURS `cc-by-4.0` speakers): Scene 1 alternating turns + `0.8 s` overlapping dialogue interruption + `1.3 s` short utterance -> `3.0 s` music/SFX-only scene cut -> Scene 2 returning speakers in reordered turns + `1.2 s` short utterance.
  - `km_emotion_1spk_shifts` (`24.94 s`, `4` turns, `1` controlled Khmer speaker across `angry`, `sad`, `whisper`, `happy` shifts + `2.5 s` scene cut) to test emotional-shift over-splitting.
  - **Two audio conditions per fixture:** original `mixed` audio (stereo dialogue + stereo cinematic music & broadband SFX) vs. `hdemucs` (the same mix processed through Kator's selected `HTDemucs FP32 ONNX` separator). The `8` test files represent `4` underlying synthetic scenes evaluated under `2` audio conditions — **not** `8` independent real-world scenes.
- **Scoring (reproducible via [score_diarization.py](../../../tools/benchmarks/diarization/score_diarization.py)):** Exact 10 ms frame-level Diarization Error Rate (`DER = Missed + False Alarm + Speaker Confusion`) reported at both standard `250 ms` collar and strict `0 ms` collar with exact optimal 1-to-1 speaker mapping, speaker-count accuracy (`ZH/KO/EN` and `All Conditions`), cross-scene speaker consistency (Scene 1 dominant cluster vs. Scene 2 turns), and character reassignment count.
  - **Metric caution:** Reassignment count alone can favor under-segmentation (fewer emitted segments); it must always be interpreted alongside Missed Speech, Speaker Confusion, and incorrect merges.
- **Evidence boundary:** Controlled synthetic multi-speaker fixtures only; real-drama timeline validation on authorized footage remains pending.

## Pipeline Summary (CPU, 4 Threads, 0.0 GiB VRAM)

| Pipeline ID | Footprint (MiB) | ZH/KO/EN Mixed DER (%) | ZH/KO/EN HTDemucs DER (%) | ZH/KO/EN Spk Count | All Cond Spk Count | Mean Cross-Scene (%) | Mean Reassign | Mean CPU RTF | Peak Host WS (GiB) |
| --- | ---: | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: |
| `pyannote3_int8+campplus` | 28.44 | 30.36 | 31.95 | 6/6 | 6/8 | 90.0 | 2.17 | 0.1029 | 0.169 |
| `pyannote3_int8+wespeaker_resnet34` | 26.77 | 40.10 | 40.46 | 2/6 | 2/8 | 63.3 | 3.50 | 0.1604 | 0.186 |
| `pyannote3_int8+nemo_titanet_small` | 39.86 | 44.87 | 44.52 | 2/6 | 2/8 | 76.7 | 4.00 | 0.0938 | 0.251 |
| `reverb_v1_int8+campplus` | 29.28 | 45.20 | 30.70 | 4/6 | 4/8 | 50.0 | 1.33 | 0.0939 | 0.203 |
| `reverb_v1_int8+wespeaker_resnet34` | 27.61 | 48.75 | 43.39 | 2/6 | 2/8 | 40.0 | 1.67 | 0.1587 | 0.209 |

## Selected Pipeline Breakdown (`pyannote3_int8+campplus`, 28.44 MiB)

| Fixture | Condition | 250ms DER (%) | 0ms DER (%) | Missed (%) | False Alarm (%) | Confusion (%) | Pred/GT Spks | Cross-Scene (%) | Reassign | CPU RTF |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| `zh_drama_3spk` | `mixed` | 31.27 | 39.77 | 19.09 | 0.00 | 12.18 | 3/3 | 80.0 | 1 | 0.1495 |
| `zh_drama_3spk` | `hdemucs` | 32.43 | 40.45 | 18.62 | 1.45 | 12.36 | 3/3 | 80.0 | 2 | 0.1129 |
| `ko_drama_3spk` | `mixed` | 32.54 | 41.18 | 8.69 | 0.00 | 23.85 | 3/3 | 100.0 | 3 | 0.1021 |
| `ko_drama_3spk` | `hdemucs` | 32.07 | 40.65 | 4.62 | 0.00 | 27.45 | 3/3 | 100.0 | 2 | 0.1044 |
| `en_drama_3spk` | `mixed` | 27.26 | 37.17 | 11.61 | 2.22 | 13.43 | 3/3 | 100.0 | 3 | 0.1037 |
| `en_drama_3spk` | `hdemucs` | 31.36 | 39.87 | 9.93 | 1.42 | 20.01 | 3/3 | 80.0 | 2 | 0.1035 |
| `km_emotion_1spk_shifts` | `mixed` | 44.63 | 46.02 | 7.46 | 0.00 | 37.17 | 2/1 | 50.0 | 3 | 0.0727 |
| `km_emotion_1spk_shifts` | `hdemucs` | 44.77 | 46.14 | 3.77 | 0.00 | 41.00 | 2/1 | 50.0 | 2 | 0.0746 |

## Key Findings

1. **`pyannote3_int8 + 3dspeaker_campplus` (`28.44 MiB`) is the strongest lightweight candidate:** It achieved `6/6` speaker-count accuracy across the 3 multilingual drama scenes (`6/8` across all conditions including `km_emotion_1spk_shifts`), `90.0%` mean cross-scene consistency on ZH/KO/EN, `0.1029x` mean CPU RTF (`~6.17 s/min` on 4 CPU threads), `0.169 GiB` peak Host RAM, and `0.0 GiB` VRAM. However, **`30.36%` mixed DER (`37.17–41.18%` at 0 ms collar) is still substantial** — suitable for generating an editable speaker draft, not unattended character assignment.
2. **Provisional default audio input: original mixed audio (do not auto-run diarization twice):**
   - Although HTDemucs consistently reduced **Missed Speech** on every fixture (`19.09% -> 18.62%` ZH, `8.69% -> 4.62%` KO, `11.61% -> 9.93%` EN, `7.46% -> 3.77%` KM), it increased Speaker Confusion on KO (`23.85% -> 27.45%`), EN (`13.43% -> 20.01%`), and KM (`37.17% -> 41.00%`), resulting in slightly higher mean ZH/KO/EN DER (`31.95%` vs. `30.36%` on original mixed audio).
   - Therefore, **original mixed audio is the provisional default for diarization**, with HTDemucs-isolated dialogue offered as a manual alternative only when background interference is severe.
3. **Emotional shift & overlap limitations (UI design implication):**
   - On `km_emotion_1spk_shifts`, **all 5 pipelines** split the single speaker into `2/1` clusters when voice quality shifted to breathy whisper (`km-06-whisper`).
   - `sherpa-onnx` pyannote segmentation emits a single active speaker per frame, so overlapping dialogue incurs missed-speech frames for the secondary speaker.
   - **Product implication:** Diarization output must remain an editable timeline draft supporting 1-click character merge, per-cue reassignment, and manual overlap handling.

## Licensing & Provenance

- **Segmentation (`pyannote3_int8`):** Upstream weights `pyannote/segmentation-3.0` (**MIT**); ONNX conversion and packaging by `k2-fsa/sherpa-onnx` (**Apache-2.0**); `1.47 MiB` (`1,540,506` bytes, SHA-256 `d582f4b4...`).
- **Speaker Embedding (`3dspeaker_campplus`):** Upstream weights `damo/speech_campplus_sv_zh-cn_16k-common` (**Apache-2.0**); ONNX conversion by `k2-fsa/sherpa-onnx` (**Apache-2.0**); `26.97 MiB` (`28,281,139` bytes, SHA-256 `e6af4d4c...`).
- **Runtime:** Shared native `sherpa-onnx` (**Apache-2.0**) C++/Rust runtime already selected for `SenseVoiceSmall` CPU ASR. Preserve all upstream copyright and license notices.

## Verification

```bash
python tools/benchmarks/diarization/verify_diarization.py
python -m unittest discover -s tools/benchmarks/diarization -v
```
