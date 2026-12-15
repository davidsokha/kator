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

    tc = data.get("pinned_toolchain_and_crates", {})
    if not SHA256_RE.match(str(tc.get("model_sha256", ""))):
        errors.append("invalid pinned model_sha256")
    if tc.get("model_size_mib") != round(tc.get("model_size_bytes", 0) / 1048576, 2):
        errors.append("model_size_mib mismatch with model_size_bytes")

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
        if fx["dial_max_abs_diff"] >= 0.001 or fx["me_max_abs_diff"] >= 0.001:
            errors.append(f"rust/{fx['id']}: waveform max_abs_diff >= 0.001 threshold")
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

    if data.get("sha256_tamper_rejected") is not True:
        errors.append("sha256_tamper_rejected must be true")
    if data.get("observable_fallback_verified", {}).get("fallback_triggered") is not True:
        errors.append("observable_fallback_verified.fallback_triggered must be true")
    if data.get("cancellation_verified", {}).get("staging_cleaned") is not True:
        errors.append("cancellation_verified.staging_cleaned must be true")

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
