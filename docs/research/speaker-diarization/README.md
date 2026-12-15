# Offline Speaker Diarization Benchmark (`sherpa-onnx`, Standalone Research)

Bounded standalone feasibility benchmark of lightweight offline speaker diarization using **`sherpa-onnx`** (`2.0.4`, Apache-2.0 C++/Rust native runtime — shared with Kator's selected `SenseVoiceSmall` CPU ASR engine). All speaker labels are anonymous and project-local (`SPEAKER_00`, `SPEAKER_01`, ...); no face recognition, external biometric identity, or production Python dependency is used.

**Discovery status:** **Closed.** This completes Kator's bounded model discovery inventory; further model searches require a specific demonstrated deficiency.

## Scope and Fixtures

- **Hardware & Runtime:** Windows 11, 4 CPU threads (`0.0 GiB` VRAM — pure CPU), `sherpa-onnx 2.0.4` `OfflineSpeakerDiarization` with deterministic `FastClustering(num_clusters=-1, threshold=0.50)` (automatic speaker count, no oracle speaker count provided).
- **Controlled Multi-Speaker Drama Corpus (4 fixtures × 2 audio conditions = 8 test files, 16 kHz mono):**
  - `zh_drama_3spk`, `ko_drama_3spk`, `en_drama_3spk` (`43.20 s` each, `11` turns, `3` distinct FLEURS `cc-by-4.0` speakers): Scene 1 alternating turns + `0.8 s` overlapping dialogue interruption + `1.3 s` short utterance -> `3.0 s` music/SFX-only scene cut -> Scene 2 returning speakers in reordered turns + `1.2 s` short utterance.
  - `km_emotion_1spk_shifts` (`24.94 s`, `4` turns, `1` controlled Khmer speaker across `angry`, `sad`, `whisper`, `happy` shifts + `2.5 s` scene cut) to test emotional-shift over-splitting.
  - **Two audio conditions per fixture:** raw `mixed` audio (stereo dialogue + stereo cinematic music & broadband SFX) vs. `hdemucs` (the same mix processed through Kator's selected `HTDemucs FP32 ONNX` separator).
- **Scoring:** Exact 10 ms frame-level Diarization Error Rate (`DER = Missed + False Alarm + Speaker Confusion`, 0.25 s collar, exact optimal 1-to-1 speaker mapping), speaker-count accuracy, cross-scene speaker consistency (Scene 1 dominant cluster vs. Scene 2 turns), and character assignment correction effort (minimum predicted segments requiring editor reassignment).
- **Evidence boundary:** Controlled synthetic multi-speaker scenes; real-drama timeline validation remains pending.

## Pipeline Summary (CPU, 4 Threads, 0.0 GiB VRAM)

| Pipeline ID | Footprint (MiB) | ZH/KO/EN Mixed DER (%) | ZH/KO/EN HTDemucs DER (%) | ZH/KO/EN Exact Spk Count | Mean Cross-Scene (%) | Mean Reassignments | Mean CPU RTF | Peak Host WS (GiB) |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| `pyannote3_int8+campplus` | 28.44 | 30.36 | 31.95 | 6/6 | 90.0 | 2.17 | 0.1029 | 0.169 |
| `pyannote3_int8+wespeaker_resnet34` | 26.77 | 40.10 | 40.46 | 2/6 | 63.3 | 3.50 | 0.1604 | 0.186 |
| `pyannote3_int8+nemo_titanet_small` | 39.86 | 44.87 | 44.52 | 2/6 | 76.7 | 4.00 | 0.0938 | 0.251 |
| `reverb_v1_int8+campplus` | 29.28 | 45.20 | 30.70 | 4/6 | 50.0 | 1.33 | 0.0939 | 0.203 |
| `reverb_v1_int8+wespeaker_resnet34` | 27.61 | 48.75 | 43.39 | 2/6 | 40.0 | 1.67 | 0.1587 | 0.209 |

## Selected Pipeline Breakdown (`pyannote3_int8+campplus`, 28.44 MiB)

| Fixture | Condition | DER (%) | Missed (%) | False Alarm (%) | Confusion (%) | Pred/GT Spks | Cross-Scene (%) | Reassignments | CPU RTF |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| `zh_drama_3spk` | `mixed` | 31.27 | 19.09 | 0.00 | 12.18 | 3/3 | 80.0 | 1 | 0.1495 |
| `zh_drama_3spk` | `hdemucs` | 32.43 | 18.62 | 1.45 | 12.36 | 3/3 | 80.0 | 2 | 0.1129 |
| `ko_drama_3spk` | `mixed` | 32.54 | 8.69 | 0.00 | 23.85 | 3/3 | 100.0 | 3 | 0.1021 |
| `ko_drama_3spk` | `hdemucs` | 32.07 | 4.62 | 0.00 | 27.45 | 3/3 | 100.0 | 2 | 0.1044 |
| `en_drama_3spk` | `mixed` | 27.26 | 11.61 | 2.22 | 13.43 | 3/3 | 100.0 | 3 | 0.1037 |
| `en_drama_3spk` | `hdemucs` | 31.36 | 9.93 | 1.42 | 20.01 | 3/3 | 80.0 | 2 | 0.1035 |
| `km_emotion_1spk_shifts` | `mixed` | 44.63 | 7.46 | 0.00 | 37.17 | 2/1 | 50.0 | 3 | 0.0727 |
| `km_emotion_1spk_shifts` | `hdemucs` | 44.77 | 3.77 | 0.00 | 41.00 | 2/1 | 50.0 | 2 | 0.0746 |

## Key Findings

1. **`pyannote3_int8 + 3dspeaker_campplus` (`28.44 MiB`) is the clear winner:** It is the **only** pipeline that achieved `6/6` (100%) exact speaker-count accuracy across all ZH, KO, and EN 3-speaker drama fixtures (both mixed and HTDemucs-isolated), with `90.0%` mean cross-scene consistency, `0.1029x` mean CPU RTF (`~6.2 s/min` on 4 CPU threads), `0.169 GiB` peak Host RAM, and `0.0 GiB` VRAM.
2. **Original mixed audio vs. HTDemucs-isolated dialogue:**
   - On `pyannote3_int8 + campplus`, HTDemucs consistently reduced **Missed Speech** on every fixture (`19.09% -> 18.62%` ZH, `8.69% -> 4.62%` KO, `11.61% -> 9.93%` EN, `7.46% -> 3.77%` KM) and lowered reassignment effort on KO, EN, and KM (`3 -> 2`).
   - On `reverb_v1_int8`, raw mixed music/SFX caused severe false alarms (`9.6%–21.9%` FA), whereas `pyannote3_int8` stayed robust (`0.0%–2.22%` FA) even on raw mixed audio.
3. **Emotional shift & overlap limitations (UI design implication):**
   - On `km_emotion_1spk_shifts`, **all 5 pipelines** split the single speaker into `2/1` clusters when voice quality shifted to breathy whisper (`km-06-whisper`).
   - `sherpa-onnx` pyannote segmentation emits a single active speaker per frame, so overlapping dialogue incurs missed-speech frames for the secondary speaker.
   - **Product implication:** Diarization output should be treated as an editable draft track with 1-click character merge/reassignment in the timeline, not an immutable biometric assignment.

## Provisional Selection (Smallest Justified Pipeline)

- **Selected provisional pipeline:** **`sherpa-onnx-pyannote-segmentation-3-0` (`model.int8.onnx`, `1.47 MiB`, MIT)** + **`3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx` (`26.97 MiB`, Apache-2.0)** with deterministic `FastClustering(num_clusters=-1, threshold=0.50)`.
- **Total download footprint:** **`28.44 MiB`** (MIT + Apache-2.0, compatible with Kator's MIT license; preserve upstream notices).
- **Zero new inference runtime:** Runs inside the same native **`sherpa-onnx`** C++/Rust runtime already selected for `SenseVoiceSmall` CPU ASR.

## Verification

```bash
python tools/benchmarks/diarization/verify_diarization.py
python -m unittest discover -s tools/benchmarks/diarization -v
```
