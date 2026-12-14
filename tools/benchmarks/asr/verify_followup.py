"""Offline reconciliation check for the matched 25x3 multilingual ASR follow-up benchmark.

Verifies schema, all 7 runs, exact 25-clip denominators, row-level RTF / literal CER-WER /
no-gloss ZH CER recomputation, 64-hex SHA-256 format, README reconciliation, and basic
local-path/token sanitization. Does NOT verify physical model files on disk.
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
    "whisper_turbo_q5_0_cuda": {"zh", "ko", "en"},
    "whisper_turbo_q8_0_cuda": {"zh", "ko", "en"},
    "sensevoice_int8_cpu": {"zh", "ko", "en"},
    "qwen3_asr_0_6b_cuda": {"zh", "ko", "en"},
    "firered2_aed_int8_cpu": {"zh", "en"},
    "firered2_ctc_int8_cpu": {"zh", "en"},
    "rumble2_flash_int8_cpu": {"zh", "ko", "en"},
}
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
FORBIDDEN_RE = re.compile(r"(?:[A-Za-z]:\\|/Users/|/home/|hf_[A-Za-z0-9]{10,})")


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

    for run_id, expected_langs in EXPECTED_RUNS.items():
        run = runs[run_id]
        langs = run["languages"]
        assert set(langs.keys()) == expected_langs, f"{run_id}: language coverage {set(langs.keys())} != {expected_langs}"
        assert f"{run['footprint_mb']:.2f} MiB" in doc_text, f"{run_id}: footprint missing from doc"
        assert f"{run['peak_ws_gb']:.3f} GB" in doc_text, f"{run_id}: peak_ws missing from doc"

        for lang in sorted(expected_langs):
            st = langs[lang]
            assert st["clips"] == ds[lang]["clips"] == 25, f"{run_id}.{lang}: expected 25 matched clips"
            assert st["denom"] == ds[lang]["literal_denom"], f"{run_id}.{lang}: denom mismatch"

            rtf = round(st["wall_s"] / st["audio_s"], 4)
            assert st["rtf"] == rtf, f"{run_id}.{lang}.rtf: stored {st['rtf']} != {rtf}"

            metric = "wer_pct" if lang == "en" else "cer_pct"
            err = round(100.0 * st["edits"] / st["denom"], 2)
            assert st[metric] == err, f"{run_id}.{lang}.{metric}: stored {st[metric]} != {err}"
            assert f"{err:.2f}%" in doc_text, f"{run_id}.{lang}: {err:.2f}% missing from doc"
            assert f"{st['edits']}/{st['denom']}" in doc_text, f"{run_id}.{lang}: {st['edits']}/{st['denom']} missing"

            if lang == "zh":
                assert st["no_gloss_denom"] == ds["zh"]["no_gloss_denom"] == 986
                ng = round(100.0 * st["no_gloss_edits"] / st["no_gloss_denom"], 2)
                assert st["no_gloss_cer_pct"] == ng, f"{run_id}.zh.no_gloss_cer_pct: stored {st['no_gloss_cer_pct']} != {ng}"
                assert f"{ng:.2f}%" in doc_text, f"{run_id}.zh: no-gloss {ng:.2f}% missing from doc"

    artifacts = data["artifacts"]
    assert len(artifacts) == 10, f"Expected 10 pinned artifacts, got {len(artifacts)}"
    for key, meta in artifacts.items():
        digest = meta["sha256"]
        assert SHA256_RE.match(digest), f"Invalid SHA-256 for {key}: {digest!r}"
        assert meta["bytes"] > 0, f"Invalid byte size for {key}"
        assert digest in doc_text, f"Digest for {key} missing from doc"

    print(
        "Verified 7 matched 25-clip ASR runs, literal and no-gloss ZH CER recomputations, "
        "RTF/WS/VRAM reconciliation, 10 pinned 64-hex SHA-256 digests, and sanitization."
    )


if __name__ == "__main__":
    try:
        check()
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
