# Transcript, Voice and timeline multi-select — screenshot evidence

Manual screenshots of the actual production editor (not prototype mocks) for the Transcript/Voice UI and timeline multi-select changes. These are review evidence, **not visual baselines**; they are not wired into any comparison and approve nothing.

| File | State |
| --- | --- |
| `01-transcript-speech-model-missing.png` | Transcript tab, Speech mode, no speech model installed: action disabled with the Settings → Local AI hint. |
| `02-transcript-file-imported.png` | Transcript tab, File mode after reading a synthetic `.srt` (English and Khmer lines); transcript list and "Add 3 subtitles". |
| `03-voice-model-missing.png` | Voice tab with no voice model installed: "Khmer Voice · Experimental" badge and install hint; Subtitles/Dialogue modes disabled ("Coming soon"). |
| `04-voice-text-ready.png` | Voice tab with VoxPocket v6.3 installed (acceptance pending): Khmer text, reference WAV, reference transcript and explicit voice-authorization checkbox; Generate stays disabled until all are provided. |
| `05-timeline-select-all.png` | Ctrl+A in the timeline selects every clip (subtitle and video tracks), shown by the selection outline. |

## Provenance

- Source: `node apps/server/dist/kator.js` after `pnpm build`, branch `t3/voxpocket-cpu-runtime` at `c3f0c65` (the web UI is identical to `t3/asr-khmer-voice-priority` at `4a2ca59`; PR B changes only runtime packaging and worker discovery).
- Platform: Windows 11 x64, T3 Code preview browser (Chromium), viewport 1536 × 960, device scale 1, dark theme.
- Fixtures: three synthetic `testsrc2` clips generated with FFmpeg and a hand-written three-line `.srt`. No private footage, sessions or reference audio.
- State: isolated `KATOR_STATE_DIR` in a temporary folder; the voice model was installed there from a local folder for capture 04 only. No voice was generated.
- Captured 2026-12-18.

## Gaps

- No compact-size captures; these are standard-size only.
- The deterministic Playwright visual suites (`transcript-visual.e2e.ts` and others) run on Linux with pinned fonts and are reported in the PR, not here.
