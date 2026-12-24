# Beat markers: detector prototype

Status: measured 2026-12-25, then used for **Add markers on beats** (see
[the decision](../../08-roadmap-decisions.md#beat-markers-2026-12-25)).

## Method

[`beat-detect.ts`](../../../apps/server/src/beat-detect.ts) is dependency-free TypeScript
that takes mono 22.05 kHz samples from FFmpeg: onset strength, a tempo path that may drift, then
dynamic programming (Ellis 2007) with a little extra weight for the kick. It was written for Kator;
no librosa code was copied.

## Results

Audio: GTZAN 30-second clips. Reference: the hand-corrected beats in
[gtzan_tempo_beat](https://github.com/TempoBeatDownbeat/gtzan_tempo_beat). Settings were chosen on 50
clips and scored once on 100 different ones (10 per genre). F counts a beat as right within 70 ms.
Neither audio nor annotations are stored in this repository.

| Held-out, 100 clips                    | Kator | librosa 1.1.0 |
| -------------------------------------- | ----: | ------------: |
| F                                      | 0.781 |         0.728 |
| F, allowing half, double or off-beat   | 0.862 |         0.823 |
| Longest-run continuity, any level AMLt | 0.839 |         0.757 |
| Median timing error                    | +1 ms |        +25 ms |

- The F gain over librosa is 0.053 (95% bootstrap interval 0.006 to 0.101). librosa ran with its
  defaults and its timing was not corrected; Kator's was, by 10 ms, on the tuning clips.
- By genre, F runs from 1.000 (disco) and 0.928 (hip hop) to 0.675 (jazz) and 0.366 (classical).
  librosa is better on blues, classical and reggae.
- 54 clips score F 0.9 or more as they are. 17 more do with beats added half-way, and 2 more with
  every second beat. None needed a half-beat shift. 27 stay below 0.9.

### Confidence

| Confidence      | Held-out clips |     F | F, any level |
| --------------- | -------------: | ----: | -----------: |
| 0.40 and up     |             61 | 0.866 |        0.949 |
| 0.25 up to 0.40 |             27 | 0.689 |        0.758 |
| below 0.25      |             12 | 0.559 |        0.651 |

Below 0.25 should mean "no clear beat". All 20 held-out Khmer speech files (FLEURS) fell below it,
but the highest was 0.247, so the margin is thin.

### Speed

A 50-minute WAV took 26 seconds on one thread of the development machine, after decoding.

## Limits

- **Music under narration does not work.** With the same clips 12 dB below Khmer speech, F fell to
  0.507 and 82 of 100 were below 0.25. Run it on the music file, not a finished mix.
- A loud, very bright off-beat hat can still pull the beat off the kick; the unit test for it is
  marked as an expected failure.
- GTZAN is old, mostly Western music with known faults and repeated artists, so the two sets may
  share artists. No Khmer music was tested: there is no annotated set to hand.
- Bars and downbeats are not detected, and a beat at the very start of the file is not marked.

## Reproduce

```sh
python tools/benchmarks/beats/make_split.py > split.txt
# DIR/audio/<genre>.<number>.wav and DIR/beats/<genre>.<number>.beats
python tools/benchmarks/beats/score_beats.py --split split.txt --data DIR --set held --genres
python tools/benchmarks/beats/score_beats.py --split split.txt --data DIR --set held --librosa
pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts --root . beat-detect
```

Means are in [metrics.json](metrics.json).
