"""Offline reconciliation check for the matched 25x3 multilingual ASR follow-up benchmark.

Verifies schema, all 7 runs, exact 25-clip denominators, row-level RTF / literal CER-WER /
no-gloss ZH CER recomputation, per-row markdown reconciliation (footprint, Host WS, VRAM,
CER/WER, and edit fractions inside each model's own table row), 64-hex SHA-256 format,
and basic local-path/token sanitization. Does NOT verify physical model files on disk.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
METRICS_PATH = ROOT / "docs" / "research" / "multilingual-asr" / "followup-metrics.json"
DOC_PATH = ROOT / "docs" / "research" / "multilingual-asr" / "followup-benchmark.md"

EXPECTED_RUNS = {
    "whisper_turbo_q5_0_cuda": ("**`whisper.cpp` `turbo-q5_0`**", {"zh", "ko", "en"}),
    "whisper_turbo_q8_0_cuda": ("**`whisper.cpp` `turbo-q8_0`**", {"zh", "ko", "en"}),
    "sensevoice_int8_cpu": ("**`SenseVoiceSmall` INT8**", {"zh", "ko", "en"}),
    "qwen3_asr_0_6b_cuda": ("**`Qwen/Qwen3-ASR-0.6B`**", {"zh", "ko", "en"}),
    "firered2_aed_int8_cpu": ("**`FireRedASR2-AED` INT8**", {"zh", "en"}),
    "firered2_ctc_int8_cpu": ("**`FireRedASR2-CTC` INT8**", {"zh", "en"}),
    "rumble2_flash_int8_cpu": ("**`Rumble-2-Flash` INT8**", {"zh", "ko", "en"}),
}
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
FORBIDDEN_RE = re.compile(r"(?:[A-Za-z]:\\|/Users/|/home/|hf_[A-Za-z0-9]{10,})")


def _find_results_row(doc_text: str, row_label: str) -> str:
    """Locate the specific benchmark results table row for a given engine."""
    matches = [
        line for line in doc_text.splitlines()
        if line.startswith(f"| {row_label} |") and "GB" in line
    ]
    assert len(matches) == 1, f"Expected 1 results table row for {row_label}, found {len(matches)}"
    return matches[0]


def check(metrics_path: Path = METRICS_PATH, doc_path: Path = DOC_PATH) -> None:
    metrics_text = metrics_path.read_text(encoding="utf-8")
    doc_text = doc_path.read_text(encoding="utf-8")

    for label, text in [("followup-metrics.json", metrics_text), ("followup-benchmark.md", doc_text)]:
        m = FORBIDDEN_RE.search(text)
        if m:
            raise AssertionError(f"Sanitization failed in {label}: matched {m.group(0)!r}")

    data = json.loads(metrics_text)
    assert data["schema"] == 1, f"Unexpected schema: {data['schema']}"

    ds = data["dataset"]["splits"]
    assert set(ds.keys()) == {"zh", "ko", "en"}

    runs = data["runs"]
    assert set(runs.keys()) == set(EXPECTED_RUNS.keys()), f"Run set mismatch: {set(runs.keys())}"

    for run_id, (row_label, expected_langs) in EXPECTED_RUNS.items():
        run = runs[run_id]
        langs = run["languages"]
        assert set(langs.keys()) == expected_langs, f"{run_id}: language coverage {set(langs.keys())} != {expected_langs}"

        row = _find_results_row(doc_text, row_label)
        assert f"{run['footprint_mb']:.2f} MiB" in row, f"{run_id}: footprint missing from its table row"
        assert f"{run['peak_ws_gb']:.3f} GB" in row, f"{run_id}: peak_ws missing from its table row"

        vram_mb = run["peak_vram_mb"]
        assert isinstance(vram_mb, int) and vram_mb >= 0, f"{run_id}: invalid peak_vram_mb {vram_mb}"
        expected_vram_token = "0 MB" if vram_mb == 0 else f"({vram_mb} MB)"
        assert expected_vram_token in row, f"{run_id}: VRAM token {expected_vram_token!r} missing from its table row"

        for lang in sorted(expected_langs):
            st = langs[lang]
            assert st["clips"] == ds[lang]["clips"] == 25, f"{run_id}.{lang}: expected 25 matched clips"
            assert st["denom"] == ds[lang]["literal_denom"], f"{run_id}.{lang}: denom mismatch"

            rtf = round(st["wall_s"] / st["audio_s"], 4)
            assert st["rtf"] == rtf, f"{run_id}.{lang}.rtf: stored {st['rtf']} != {rtf}"
            reported_rtf = st.get("isolated_rtf", rtf)
            assert f"{reported_rtf:.4f}×" in row, f"{run_id}.{lang}: RTF {reported_rtf:.4f}× missing from its table row"

            metric = "wer_pct" if lang == "en" else "cer_pct"
            err = round(100.0 * st["edits"] / st["denom"], 2)
            assert st[metric] == err, f"{run_id}.{lang}.{metric}: stored {st[metric]} != {err}"
            assert f"{err:.2f}%" in row, f"{run_id}.{lang}: {err:.2f}% missing from its table row"
            assert f"{st['edits']}/{st['denom']}" in row, f"{run_id}.{lang}: {st['edits']}/{st['denom']} missing from its table row"

            if lang == "zh":
                assert st["no_gloss_denom"] == ds["zh"]["no_gloss_denom"] == 986
                ng = round(100.0 * st["no_gloss_edits"] / st["no_gloss_denom"], 2)
                assert st["no_gloss_cer_pct"] == ng, f"{run_id}.zh.no_gloss_cer_pct: stored {st['no_gloss_cer_pct']} != {ng}"
                assert f"{ng:.2f}%" in row, f"{run_id}.zh: no-gloss {ng:.2f}% missing from its table row"
                assert f"{st['no_gloss_edits']}/{st['no_gloss_denom']}" in row, (
                    f"{run_id}.zh: no-gloss {st['no_gloss_edits']}/{st['no_gloss_denom']} missing from its table row"
                )

    artifacts = data["artifacts"]
    assert len(artifacts) == 10, f"Expected 10 pinned artifacts, got {len(artifacts)}"
    for key, meta in artifacts.items():
        digest = meta["sha256"]
        assert SHA256_RE.match(digest), f"Invalid SHA-256 for {key}: {digest!r}"
        assert meta["bytes"] > 0, f"Invalid byte size for {key}"
        assert digest in doc_text, f"Digest for {key} missing from doc"

    print(
        "Verified 7 matched 25-clip ASR runs, per-row markdown reconciliation (footprint/WS/VRAM/RTF/CER-WER/no-gloss), "
        "10 pinned 64-hex SHA-256 digests, and sanitization."
    )


if __name__ == "__main__":
    try:
        check()
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
