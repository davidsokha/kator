"""Offline verifier for docs/research/native-speech/phase3-metrics.json and README.md."""

from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_METRICS = ROOT / "docs" / "research" / "native-speech" / "phase3-metrics.json"
DEFAULT_DOC = ROOT / "docs" / "research" / "native-speech" / "README.md"
CRATE_DIR = ROOT / "tools" / "benchmarks" / "speech" / "kator-speech-rs"

SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
LOCAL_PATH_RE = re.compile(r"(?:[A-Za-z]:\\|/Users/|/home/)")


def _check_finite(obj: object, path: str, errors: list[str]) -> None:
    if isinstance(obj, bool):
        return
    if isinstance(obj, (int, float)):
        if not math.isfinite(obj):
            errors.append(f"non-finite numeric value at {path}: {obj!r}")
    elif isinstance(obj, dict):
        for k, v in obj.items():
            _check_finite(v, f"{path}.{k}", errors)
    elif isinstance(obj, list):
        for idx, v in enumerate(obj):
            _check_finite(v, f"{path}[{idx}]", errors)


def verify(metrics_path: Path = DEFAULT_METRICS, doc_path: Path = DEFAULT_DOC) -> list[str]:
    errors: list[str] = []
    raw_metrics = metrics_path.read_text(encoding="utf-8")
    raw_doc = doc_path.read_text(encoding="utf-8")

    for label, text in (("phase3-metrics.json", raw_metrics), ("README.md", raw_doc)):
        if LOCAL_PATH_RE.search(text):
            errors.append(f"{label} contains a local filesystem path")

    data = json.loads(raw_metrics)
    _check_finite(data, "phase3_metrics", errors)

    tc = data.get("pinned_toolchain_and_artifacts", {})
    for key in (
        "sensevoice_model_sha256",
        "sensevoice_tokens_sha256",
        "whisper_q5_0_sha256",
        "pyannote3_int8_sha256",
        "campplus_sha256",
    ):
        if not SHA256_RE.match(str(tc.get(key, ""))):
            errors.append(f"invalid pinned {key}")

    if not (CRATE_DIR / "Cargo.lock").exists():
        errors.append("missing Cargo.lock in tools/benchmarks/speech/kator-speech-rs/")
    if not (CRATE_DIR / "rust-toolchain.toml").exists():
        errors.append("missing rust-toolchain.toml in tools/benchmarks/speech/kator-speech-rs/")

    # 1. Diarization rows + exact 3/3 speaker count + 0 VRAM
    diar = data.get("diarization_native_cpu", [])
    if len(diar) != 3:
        errors.append(f"expected 3 diarization fixtures, got {len(diar)}")
    for d in diar:
        if d.get("device_vram_mib") != 0:
            errors.append(f"diar/{d['fixture']}: must use 0 MiB VRAM")
        if d.get("pred_speakers") != d.get("gt_speakers"):
            errors.append(f"diar/{d['fixture']}: speaker count mismatch")
        expected_row = (
            f"| `{d['fixture']}` | {d['duration_s']:.1f} | {d['load_s']:.3f} | {d['infer_s']:.3f} | "
            f"{d['rtf']:.4f} | {d['isolated_ws_mib']:.1f} | {d['pred_speakers']}/{d['gt_speakers']} | "
            f"{d['der_250ms_pct']:.2f} | {d['der_0ms_pct']:.2f} | {d['cross_scene_pct']:.1f} |"
        )
        if expected_row not in raw_doc:
            errors.append(f"doc diarization row mismatch for {d['fixture']}: expected {expected_row}")

    # 2. Whisper independent timestamp accuracy honesty check
    wh_ts = data.get("whisper_cuda_independent_timestamp_accuracy", [])
    if len(wh_ts) != 3:
        errors.append(f"expected 3 whisper timestamp fixtures, got {len(wh_ts)}")
    for row in wh_ts:
        if row.get("mean_start_err_ms", 0) > 500 and row.get("meets_tight_subtitle_boundary_target") is True:
            errors.append(f"whisper_ts/{row['fixture']}: cannot claim tight subtitle boundary pass when error > 500ms")

    # 3. Hardening negative tests & cancellation
    neg = data.get("hardening_negative_tests", {})
    if neg.get("passed_count") != 5 or neg.get("total_count") != 5:
        errors.append("hardening_negative_tests must have 5/5 passed")
    canc = data.get("cancellation_verified", {})
    if canc.get("exit_code") != 130 or canc.get("no_partial_output") is not True or canc.get("staging_cleaned") is not True:
        errors.append("cancellation_verified must confirm exit_code=130, no_partial_output, and staging_cleaned")
    if canc.get("threshold_s") != 1.0 or canc.get("meets_sub_1s_target") != (float(canc.get("cancel_response_s", 99.0)) < 1.0):
        errors.append("cancellation_verified threshold/status inconsistency")

    return errors


def main() -> int:
    errs = verify()
    if errs:
        for e in errs:
            print("ERROR:", e, file=sys.stderr)
        return 1
    print("OK: native-speech phase3-metrics.json and README.md verified (0 errors)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
