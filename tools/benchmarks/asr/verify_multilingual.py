"""Offline reconciliation check for multilingual ZH/KO/EN ASR research evidence.

Requires Python 3.11+ standard library only; performs no network or model access.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
METRICS_PATH = ROOT / "docs" / "research" / "multilingual-asr" / "metrics.json"
DOC_PATH = ROOT / "docs" / "research" / "multilingual-asr" / "README.md"

FORBIDDEN_RE = re.compile(r"(?:[A-Za-z]:\\|/Users/|/home/|hf_[A-Za-z0-9]{10,})")


def check() -> None:
    metrics_text = METRICS_PATH.read_text(encoding="utf-8")
    doc_text = DOC_PATH.read_text(encoding="utf-8")

    for label, text in [("metrics.json", metrics_text), ("README.md", doc_text)]:
        m = FORBIDDEN_RE.search(text)
        if m:
            raise AssertionError(f"Sanitization failed in {label}: matched {m.group(0)!r}")

    data = json.loads(metrics_text)
    assert data["schema"] == 1, f"Unexpected schema: {data['schema']}"

    runs = data["runs"]
    assert set(runs.keys()) == {"sensevoice_int8_cpu", "whisper_turbo_q5_0_cpu", "qwen3_asr_0_6b_cuda"}

    for run_id, run in runs.items():
        for lang, stats in run["languages"].items():
            if "wall_s" in stats and "audio_s" in stats:
                recomputed_rtf = round(stats["wall_s"] / stats["audio_s"], 4)
                assert stats["rtf"] == recomputed_rtf, (
                    f"{run_id}.{lang}.rtf: stored {stats['rtf']} != {recomputed_rtf}"
                )
            if "edits" in stats and "denom" in stats:
                metric = "wer_pct" if lang == "en" else "cer_pct"
                recomputed_err = round(100.0 * stats["edits"] / stats["denom"], 2)
                assert stats[metric] == recomputed_err, (
                    f"{run_id}.{lang}.{metric}: stored {stats[metric]} != {recomputed_err}"
                )
                assert f"{recomputed_err:.2f}%" in doc_text, (
                    f"{run_id}.{lang}: {recomputed_err:.2f}% missing from README.md"
                )

    for key in [
        "sensevoice-int8/model.int8.onnx",
        "whisper-ggml/ggml-large-v3-turbo-q5_0.bin",
        "whisper-ggml/ggml-large-v3-turbo-q8_0.bin",
        "qwen3-asr-0.6b/model.safetensors",
    ]:
        digest = data["artifacts"][key]["sha256"]
        assert digest in doc_text, f"Artifact hash for {key} missing from README.md"

    print(
        "Verified 3 multilingual ASR runs (SenseVoiceSmall INT8 CPU, whisper.cpp turbo Q5_0 CPU, "
        "Qwen3-ASR-0.6B CUDA), recomputed RTF/CER/WER values, pinned SHA-256 hashes, and sanitization."
    )


if __name__ == "__main__":
    try:
        check()
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
