"""Offline verifier for docs/research/audio-separation/rust-worker-metrics.json and rust-worker-feasibility.md."""

from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_METRICS = ROOT / "docs" / "research" / "audio-separation" / "rust-worker-metrics.json"
DEFAULT_DOC = ROOT / "docs" / "research" / "audio-separation" / "rust-worker-feasibility.md"
CRATE_DIR = ROOT / "tools" / "benchmarks" / "separation" / "htdemucs-rs"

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

    for label, text in (("rust-worker-metrics.json", raw_metrics), ("rust-worker-feasibility.md", raw_doc)):
        if LOCAL_PATH_RE.search(text):
            errors.append(f"{label} contains a local filesystem path")

    data = json.loads(raw_metrics)
    _check_finite(data, "rust_worker_metrics", errors)

    if data.get("schema_version") != 2:
        errors.append(f"expected schema_version 2, got {data.get('schema_version')!r}")

    tc = data.get("pinned_toolchain_and_crates", {})
    if not SHA256_RE.match(str(tc.get("model_sha256", ""))):
        errors.append("invalid pinned model_sha256")
    if tc.get("model_size_mib") != round(tc.get("model_size_bytes", 0) / 1048576, 2):
        errors.append("model_size_mib mismatch with model_size_bytes")
    if not (CRATE_DIR / "Cargo.lock").exists():
        errors.append("missing Cargo.lock in tools/benchmarks/separation/htdemucs-rs/")
    if not (CRATE_DIR / "rust-toolchain.toml").exists():
        errors.append("missing rust-toolchain.toml in tools/benchmarks/separation/htdemucs-rs/")

    # 1. Verify all 7 PyTorch CPU FP32 reference reconciliation rows
    rec_fxs = data.get("reference_reconciliation_pt_cpu_fp32", {}).get("fixtures", [])
    if len(rec_fxs) != 7:
        errors.append(f"expected 7 reference reconciliation fixtures, got {len(rec_fxs)}")
    for fx in rec_fxs:
        if fx["pt_cpu_vs_onnx_cuda_max_abs"] >= 0.001:
            errors.append(f"reconcile/{fx['id']}: max_abs >= 0.001")
        if fx["pt_cpu_vs_onnx_cuda_me_diff_db"] >= 0.05:
            errors.append(f"reconcile/{fx['id']}: me_diff_db >= 0.05")
        expected_row = (
            f"| `{fx['id']}` | {fx['pt_cpu_me_si_sdr_db']:.4f} | {fx['pt_gpu_me_si_sdr_db']:.4f} | "
            f"{fx['onnx_cuda_me_si_sdr_db']:.4f} | {fx['pt_cpu_vs_pt_gpu_max_abs']:.6f} | "
            f"{fx['pt_cpu_vs_onnx_cuda_max_abs']:.6f} | {fx['pt_cpu_vs_onnx_cuda_me_diff_db']:.5f} | "
            f"{fx['pt_cpu_vs_pt_gpu_me_diff_db']:.5f} |"
        )
        if expected_row not in raw_doc:
            errors.append(f"doc reconciliation row mismatch for {fx['id']}: expected {expected_row}")

    # 2. Verify all 7 Rust worker CUDA rows + Phase 1 parity thresholds
    rw_fxs = data.get("rust_worker_cuda_fixtures", [])
    if len(rw_fxs) != 7:
        errors.append(f"expected 7 rust worker CUDA fixtures, got {len(rw_fxs)}")
    for fx in rw_fxs:
        if not fx.get("sample_aligned"):
            errors.append(f"rust/{fx['id']}: sample_aligned must be true")
        if fx["dial_max_abs_diff"] >= 0.005 or fx["me_max_abs_diff"] >= 0.005:
            errors.append(f"rust/{fx['id']}: waveform max_abs_diff >= 0.005 threshold")
        if fx["dial_si_sdr_diff_db"] >= 0.05 or fx["me_si_sdr_diff_db"] >= 0.05:
            errors.append(f"rust/{fx['id']}: SI-SDR diff >= 0.05 dB threshold")
        exp_rtf = fx["infer_s"] / fx["duration_s"]
        if abs(fx["rtf_stereo"] - exp_rtf) > 0.0015:
            errors.append(f"rust/{fx['id']}: rtf_stereo={fx['rtf_stereo']} != {exp_rtf:.4f}")
        expected_row = (
            f"| `{fx['id']}` | {fx['duration_s']:.2f} | {fx['load_s']:.3f} | {fx['infer_s']:.3f} | "
            f"{fx['rtf_stereo']:.4f} | {fx['isolated_ws_gib']:.3f} | {fx['device_vram_mib']} | "
            f"{fx['dial_max_abs_diff']:.6f} | {fx['me_max_abs_diff']:.6f} | "
            f"{fx['dial_si_sdr_diff_db']:.5f} | {fx['me_si_sdr_diff_db']:.5f} | {fx['stereo_side_corr']:.4f} |"
        )
        if expected_row not in raw_doc:
            errors.append(f"doc rust worker row mismatch for {fx['id']}: expected {expected_row}")

    # 3. Verify 1m / 10m / 30m O(1) streaming memory scaling rows
    long_rows = data.get("long_duration_scaling_cuda", [])
    if [r.get("duration_min") for r in long_rows] != [1, 10, 30]:
        errors.append("long_duration_scaling_cuda must cover 1, 10, and 30 minutes")
    for row in long_rows:
        if not row.get("sample_aligned") or not row.get("pair_complete"):
            errors.append(f"long_dur/{row.get('duration_min')}m: must be sample_aligned and pair_complete")
        expected_row = (
            f"| {row['duration_min']} | {row['duration_s']} | {row['samples']:,} | {row['chunks']} | "
            f"{row['load_s']:.3f} | {row['infer_s']:.3f} | {row['rtf_stereo']:.4f} | {row['s_per_min']:.2f} | "
            f"{row['isolated_ws_gib']:.3f} | {row['device_vram_mib']} | `true` | `true` |"
        )
        if expected_row not in raw_doc:
            errors.append(f"doc long-duration row mismatch for {row['duration_min']}m: expected {expected_row}")

    # 4. Hardening, fallback, cancellation, and crash recovery checks
    neg = data.get("hardening_negative_tests", {})
    if neg.get("passed_count") != 6 or neg.get("total_count") != 6:
        errors.append("hardening_negative_tests must have 6/6 passed")
    if data.get("sha256_tamper_rejected") is not True:
        errors.append("sha256_tamper_rejected must be true")
    fb = data.get("observable_fallback_verified", {})
    if fb.get("fallback_triggered") is not True or fb.get("trigger") != "CUDA_VISIBLE_DEVICES=-1":
        errors.append("observable_fallback_verified must verify real CUDA_VISIBLE_DEVICES=-1 fallback")
    canc = data.get("cancellation_verified", {})
    if canc.get("staging_cleaned") is not True:
        errors.append("cancellation_verified.staging_cleaned must be true")
    if canc.get("threshold_s") != 1.0:
        errors.append("cancellation_verified.threshold_s must remain 1.0 (no threshold relaxation)")
    if canc.get("meets_sub_1s_target") != (float(canc.get("cancel_response_s", 99.0)) < 1.0):
        errors.append("cancellation_verified.meets_sub_1s_target inconsistent with cancel_response_s")
    cr = data.get("crash_recovery_verified", {})
    if cr.get("leftover_staging_dirs_cleaned", 0) < 1 or cr.get("restart_pair_complete") is not True:
        errors.append("crash_recovery_verified must prove stale staging cleanup and clean restart")

    return errors


def main() -> int:
    errs = verify()
    if errs:
        for e in errs:
            print("ERROR:", e, file=sys.stderr)
        return 1
    print("OK: rust-worker-metrics.json and rust-worker-feasibility.md verified (0 errors)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
