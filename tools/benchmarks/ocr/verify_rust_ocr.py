"""Offline verifier for docs/research/subtitle-ocr/rust-worker-metrics.json and rust-worker-feasibility.md."""

from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_METRICS = ROOT / "docs" / "research" / "subtitle-ocr" / "rust-worker-metrics.json"
DEFAULT_DOC = ROOT / "docs" / "research" / "subtitle-ocr" / "rust-worker-feasibility.md"
CRATE_DIR = ROOT / "tools" / "benchmarks" / "ocr" / "ppocrv6-rs"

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
    _check_finite(data, "rust_ocr_metrics", errors)

    if data.get("schema_version") != 2:
        errors.append(f"expected schema_version 2, got {data.get('schema_version')!r}")

    tc = data.get("pinned_toolchain_and_crates", {})
    for key in ("det_model_sha256", "rec_model_sha256", "dict_sha256"):
        if not SHA256_RE.match(str(tc.get(key, ""))):
            errors.append(f"invalid pinned {key}")
    if not (CRATE_DIR / "Cargo.lock").exists():
        errors.append("missing Cargo.lock in tools/benchmarks/ocr/ppocrv6-rs/")
    if not (CRATE_DIR / "rust-toolchain.toml").exists():
        errors.append("missing rust-toolchain.toml in tools/benchmarks/ocr/ppocrv6-rs/")

    cs = data.get("corpus_summary", {})
    if cs.get("gt_cues") != 16 or cs.get("emitted_cues") != 16 or cs.get("tp") != 16:
        errors.append("corpus_summary must report 16/16 matched cues")
    if cs.get("cer_pct", 99.0) > 0.0:
        errors.append(f"corpus_summary cer_pct={cs.get('cer_pct')} exceeds 0.0% parity")
    if cs.get("wall_s_per_min", 999.0) > 20.0:
        errors.append(f"wall_s_per_min={cs.get('wall_s_per_min')} exceeds 20.0 s/min CPU target")
    if cs.get("device_vram_mib") != 0:
        errors.append("OCR worker must use 0 MiB GPU VRAM (CPU-only)")

    vids = data.get("videos", [])
    if len(vids) != 3:
        errors.append(f"expected 3 corpus videos, got {len(vids)}")
    for v in vids:
        expected_row = (
            f"| `{v['video_id']}` | {v['duration_s']:.1f} | {v['load_s']:.3f} | {v['infer_s']:.3f} | "
            f"{v['wall_s']:.3f} | {v['frames_decoded']} | {v['ocr_calls']} | {v['isolated_ws_mib']:.1f} | "
            f"{v['gt_cues']} | {v['emitted_cues']} | {v['tp']} | {v['cer_pct']:.2f} | {v['exact_lines']}/{v['gt_cues']} |"
        )
        if expected_row not in raw_doc:
            errors.append(f"doc video row mismatch for {v['video_id']}: expected {expected_row}")

    neg = data.get("hardening_negative_tests", {})
    if neg.get("passed_count") != 8 or neg.get("total_count") != 8:
        errors.append("hardening_negative_tests must have 8/8 passed")

    canc = data.get("cancellation_verified", {})
    if canc.get("exit_code") != 130 or canc.get("no_partial_output") is not True or canc.get("staging_cleaned") is not True:
        errors.append("cancellation_verified must confirm exit_code=130, no_partial_output, and staging_cleaned")
    if canc.get("threshold_s") != 1.0 or canc.get("meets_sub_1s_target") != (float(canc.get("cancel_response_s", 99.0)) < 1.0):
        errors.append("cancellation_verified threshold/status inconsistency")

    pts = data.get("pts_and_media_edge_cases", {})
    for key in ("nonzero_start_offset", "final_partial_cue_2550ms", "display_rotation_90", "vfr_non_uniform_pts"):
        if not pts.get(key, {}).get("passed"):
            errors.append(f"pts_and_media_edge_cases.{key} must pass")

    return errors


def main() -> int:
    errs = verify()
    if errs:
        for e in errs:
            print("ERROR:", e, file=sys.stderr)
        return 1
    print("OK: subtitle-ocr rust-worker-metrics.json and rust-worker-feasibility.md verified (0 errors)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
