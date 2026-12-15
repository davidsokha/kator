"""Offline reconciliation check for multilingual ZH/KO/EN ASR research evidence.

Verifies schema, language coverage, subset-matching flags, row-level RTF and
CER/WER recomputation, 64-hex SHA-256 format, presence of key summary figures
and hashes in README.md, and basic local-path/token sanitization.
Does NOT verify physical model files on disk or raw transcription quality.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
METRICS_PATH = ROOT / "docs" / "research" / "multilingual-asr" / "metrics.json"
DOC_PATH = ROOT / "docs" / "research" / "multilingual-asr" / "README.md"

EXPECTED_RUNS = {"sensevoice_int8_cpu", "whisper_turbo_q5_0_cpu", "qwen3_asr_0_6b_cuda"}
EXPECTED_LANGS = {"zh", "ko", "en"}
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
FORBIDDEN_RE = re.compile(r"(?:[A-Za-z]:\\|/Users/|/home/|hf_[A-Za-z0-9]{10,})")


def check(metrics_path: Path = METRICS_PATH, doc_path: Path = DOC_PATH) -> None:
    metrics_text = metrics_path.read_text(encoding="utf-8")
    doc_text = doc_path.read_text(encoding="utf-8")

    for label, text in [("metrics.json", metrics_text), ("README.md", doc_text)]:
        m = FORBIDDEN_RE.search(text)
        if m:
            raise AssertionError(f"Sanitization failed in {label}: matched {m.group(0)!r}")

    data = json.loads(metrics_text)
    assert data["schema"] == 1, f"Unexpected schema: {data['schema']}"

    ds_splits = data["dataset"]["splits"]
    assert set(ds_splits.keys()) == EXPECTED_LANGS, f"Dataset splits mismatch: {set(ds_splits.keys())}"
    for lang, sp in ds_splits.items():
        assert sp["clips"] == 25, f"dataset.splits.{lang}.clips must be 25"
        assert f"{sp['audio_s']:.2f} s" in doc_text, f"dataset {lang} duration {sp['audio_s']:.2f} s missing from README"

    runs = data["runs"]
    assert set(runs.keys()) == EXPECTED_RUNS, f"Run set mismatch: {set(runs.keys())}"

    for run_id, run in runs.items():
        langs = run["languages"]
        assert set(langs.keys()) == EXPECTED_LANGS, f"{run_id}: language coverage {set(langs.keys())} != {EXPECTED_LANGS}"
        assert isinstance(run.get("subset_matched"), bool), f"{run_id}: subset_matched must be bool"

        all_full = all(langs[l]["clips"] == ds_splits[l]["clips"] for l in EXPECTED_LANGS)
        assert run["subset_matched"] == all_full, (
            f"{run_id}: subset_matched={run['subset_matched']} contradicts clip counts "
            f"({ {l: langs[l]['clips'] for l in sorted(EXPECTED_LANGS)} })"
        )

        assert f"{run['footprint_mb']:.2f} MiB" in doc_text, f"{run_id}: footprint {run['footprint_mb']:.2f} MiB missing"
        assert f"{run['peak_ws_gb']:.3f} GB" in doc_text, f"{run_id}: peak_ws {run['peak_ws_gb']:.3f} GB missing"

        for lang in sorted(EXPECTED_LANGS):
            stats = langs[lang]
            assert stats["clips"] > 0, f"{run_id}.{lang}: clips must be positive"
            if "wall_s" in stats and "audio_s" in stats:
                recomputed_rtf = round(stats["wall_s"] / stats["audio_s"], 4)
                assert stats["rtf"] == recomputed_rtf, (
                    f"{run_id}.{lang}.rtf: stored {stats['rtf']} != {recomputed_rtf}"
                )
                assert f"{recomputed_rtf:.4f}×" in doc_text, (
                    f"{run_id}.{lang}: RTF {recomputed_rtf:.4f}× missing from README"
                )
            if "edits" in stats and "denom" in stats:
                metric = "wer_pct" if lang == "en" else "cer_pct"
                recomputed_err = round(100.0 * stats["edits"] / stats["denom"], 2)
                assert stats[metric] == recomputed_err, (
                    f"{run_id}.{lang}.{metric}: stored {stats[metric]} != {recomputed_err}"
                )
                assert f"{recomputed_err:.2f}%" in doc_text, (
                    f"{run_id}.{lang}: {recomputed_err:.2f}% missing from README"
                )
                assert f"{stats['edits']}/{stats['denom']}" in doc_text, (
                    f"{run_id}.{lang}: {stats['edits']}/{stats['denom']} missing from README"
                )

    artifacts = data["artifacts"]
    assert len(artifacts) >= 4, "Expected at least 4 pinned artifacts"
    for key, meta in artifacts.items():
        digest = meta["sha256"]
        assert SHA256_RE.match(digest), f"Invalid SHA-256 format for {key}: {digest!r}"
        assert meta["bytes"] > 0, f"Invalid byte size for {key}"

    for key in [
        "sensevoice-int8/model.int8.onnx",
        "whisper-ggml/ggml-large-v3-turbo-q5_0.bin",
        "whisper-ggml/ggml-large-v3-turbo-q8_0.bin",
        "qwen3-asr-0.6b/model.safetensors",
    ]:
        assert artifacts[key]["sha256"] in doc_text, f"Artifact hash for {key} missing from README"

    print(
        "Verified 3 multilingual ASR runs, language coverage (zh/ko/en), subset_matched flags, "
        "row-level RTF/CER/WER recomputation, 64-hex SHA-256 digests, README reconciliation, and sanitization."
    )


if __name__ == "__main__":
    try:
        check()
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
