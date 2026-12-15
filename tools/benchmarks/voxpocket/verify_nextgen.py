"""Offline reconciliation check for Stages C1 & C2 next-gen Khmer TTS evidence.

Distinct from evidence.py (which validates preserved Stage B VoxPocket v5 data).
Requires Python 3.11+ standard library only; performs no network or model access.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
METRICS_PATH = ROOT / "docs" / "research" / "voxpocket-khmer" / "nextgen-metrics.json"
DOC_PATH = ROOT / "docs" / "research" / "voxpocket-khmer" / "nextgen-khmer-benchmark.md"

EXPECTED_RUNS = {
    "v6.3_ref": "C1",
    "v6.3_Q8_10_cuda": "C1",
    "v6.3_Q8_5_cuda": "C1",
    "voxcpm2": "C1",
    "v6.3_Q8_5_cuda_ref": "C2",
    "v6.3_Q8_10_cuda_ref": "C2",
    "voxcpm2_Q8_10_cuda_ref": "C2",
}

FORBIDDEN_RE = re.compile(r"(?:[A-Za-z]:\\|/Users/|/home/|hf_[A-Za-z0-9]{10,})")


def check() -> None:
    metrics_text = METRICS_PATH.read_text(encoding="utf-8")
    doc_text = DOC_PATH.read_text(encoding="utf-8")

    for label, text in [("nextgen-metrics.json", metrics_text), ("nextgen-khmer-benchmark.md", doc_text)]:
        match = FORBIDDEN_RE.search(text)
        if match:
            raise AssertionError(f"Sanitization failed in {label}: matched {match.group(0)!r}")

    data = json.loads(metrics_text)
    assert data["schema"] == 1, f"Unexpected schema: {data['schema']}"

    runs = data["runs"]
    assert set(runs.keys()) == set(EXPECTED_RUNS.keys()), (
        f"Run set mismatch: {sorted(runs.keys())} != {sorted(EXPECTED_RUNS.keys())}"
    )

    for run_id, expected_stage in EXPECTED_RUNS.items():
        run = runs[run_id]
        assert run["stage"] == expected_stage, f"{run_id}: stage {run['stage']} != {expected_stage}"

        cues_01_12 = [c for c in run["cues"] if c["cue"] != "10b"]
        assert [c["cue"] for c in cues_01_12] == [f"{k:02d}" for k in range(1, 13)], (
            f"{run_id}: missing base cues 01-12"
        )
        cues_02_12 = [c for c in cues_01_12 if c["cue"] != "01"]
        cues_02_09 = [c for c in cues_02_12 if int(c["cue"]) <= 9]
        cues_01_09 = [c for c in cues_01_12 if int(c["cue"]) <= 9]
        cues_01_07 = [c for c in cues_01_12 if int(c["cue"]) <= 7]
        cue_12 = next(c for c in cues_01_12 if c["cue"] == "12")

        w_rtf = round(sum(c["wall_s"] for c in cues_02_12) / sum(c["audio_s"] for c in cues_02_12), 4)
        s_rtf = round(sum(c["wall_s"] for c in cues_02_09) / sum(c["audio_s"] for c in cues_02_09), 4)
        sec_per_min = round(w_rtf * 60.0, 1)
        peak_ws = max(c["peak_ws_gb"] for c in cues_01_12)
        normal_vram = max(c["nv_vram_mb"] for c in cues_01_12 if c["cue"] != "12")
        peak_vram = max(c["nv_vram_mb"] for c in cues_01_12)
        rails = sum(1 for c in cues_01_12 if c["rails"] > 0)

        edits_12 = sum(c["literal_edits"] for c in cues_01_12)
        chars_12 = sum(c["literal_chars"] for c in cues_01_12)
        assert chars_12 == 900, f"{run_id}: expected 900 base chars, got {chars_12}"

        cer_12 = round(100.0 * edits_12 / chars_12, 2)
        cer_09 = round(
            100.0 * sum(c["literal_edits"] for c in cues_01_09) / sum(c["literal_chars"] for c in cues_01_09),
            2,
        )
        cer_07 = round(
            100.0 * sum(c["literal_edits"] for c in cues_01_07) / sum(c["literal_chars"] for c in cues_01_07),
            2,
        )
        cer_c12 = round(100.0 * cue_12["literal_edits"] / cue_12["literal_chars"], 2)

        s = run["summary"]
        checks = [
            ("weighted_rtf_02_12", w_rtf),
            ("short_rtf_02_09", s_rtf),
            ("sec_per_min_speech", sec_per_min),
            ("peak_ws_gb", peak_ws),
            ("normal_max_vram_mb", normal_vram),
            ("peak_vram_mb", peak_vram),
            ("clips_with_rails", rails),
            ("literal_edits_01_12", edits_12),
            ("literal_chars_01_12", chars_12),
            ("literal_cer_01_12_pct", cer_12),
            ("literal_cer_01_09_pct", cer_09),
            ("literal_cer_01_07_pct", cer_07),
            ("cue12_literal_cer_pct", cer_c12),
        ]
        for field, expected in checks:
            assert s[field] == expected, f"{run_id}.{field}: stored {s[field]} != recomputed {expected}"

        assert rails == 0, f"{run_id}: expected zero rails, got {rails}"
        assert f"{cer_12:.2f}%" in doc_text, f"{run_id}: CER {cer_12:.2f}% missing from markdown"

    # Reconcile C1 vs C2 literal CER deltas on v6.3
    d5 = round(
        runs["v6.3_Q8_5_cuda_ref"]["summary"]["literal_cer_01_12_pct"]
        - runs["v6.3_Q8_5_cuda"]["summary"]["literal_cer_01_12_pct"],
        2,
    )
    d10 = round(
        runs["v6.3_Q8_10_cuda_ref"]["summary"]["literal_cer_01_12_pct"]
        - runs["v6.3_Q8_10_cuda"]["summary"]["literal_cer_01_12_pct"],
        2,
    )
    assert f"+{d5:.2f} pp" in doc_text, f"Delta +{d5:.2f} pp missing from markdown"
    assert f"+{d10:.2f} pp" in doc_text, f"Delta +{d10:.2f} pp missing from markdown"

    # Reconcile pinned artifact SHA-256 hashes in markdown
    for key in [
        "voxpocket-v6.3/model.safetensors",
        "voxpocket-v6.3/audiovae.pth",
        "voxcpm2/model.safetensors",
        "voxcpm2/audiovae.pth",
        "gguf/voxpocket-v6.3-Q8_0.gguf",
        "gguf/voxcpm2-Q8_0.gguf",
        "server-ref/voxcpm_server_ref.cpp",
    ]:
        digest = data["artifacts"][key]["sha256"]
        assert digest in doc_text, f"Artifact hash for {key} missing from markdown"

    print(
        "Verified 7 Stage C1/C2 runs (4 C1, 3 C2), per-cue RTF/WS/VRAM/literal-CER sums, "
        f"ref-only CER deltas (+{d5:.2f} pp 5-step, +{d10:.2f} pp 10-step), pinned hashes, and sanitization."
    )


if __name__ == "__main__":
    try:
        check()
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
