"""Offline verifier for docs/research/audio-separation/native-onnx-metrics.json and native-onnx-spike.md."""

from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_METRICS = ROOT / "docs" / "research" / "audio-separation" / "native-onnx-metrics.json"
DEFAULT_DOC = ROOT / "docs" / "research" / "audio-separation" / "native-onnx-spike.md"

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

    for label, text in (("native-onnx-metrics.json", raw_metrics), ("native-onnx-spike.md", raw_doc)):
        if LOCAL_PATH_RE.search(text):
            errors.append(f"{label} contains a local filesystem path")

    data = json.loads(raw_metrics)
    _check_finite(data, "native_onnx_metrics", errors)

    if data.get("schema_version") != 1:
        errors.append("schema_version must be 1")
    if data.get("hardware", {}).get("gpu_vram_mib") != 8192:
        errors.append("hardware.gpu_vram_mib must be 8192")
    if data.get("discovery_status") != "closed":
        errors.append("discovery_status must be 'closed'")

    sel = data.get("selection", {})
    if sel.get("selected_provisional_engine") != "hdemucs-fp32-onnx":
        errors.append("selected_provisional_engine must be 'hdemucs-fp32-onnx'")
    if sel.get("rust_worker_validated") is not False:
        errors.append("rust_worker_validated must remain false until Rust worker is built and validated")

    models = {m["id"]: m for m in data.get("models", [])}
    for req_id in ("hdemucs-fp32-onnx", "dbs-tiger-dnr-fp32-onnx"):
        if req_id not in models:
            errors.append(f"missing model entry: {req_id}")
            continue
        m = models[req_id]
        for section in ("source_checkpoint", "exported_onnx"):
            sec = m.get(section, {})
            sha = sec.get("sha256")
            if not isinstance(sha, str) or not SHA256_RE.match(sha):
                errors.append(f"{req_id}.{section}: invalid sha256 {sha!r}")
            sb = sec.get("size_bytes")
            sm = sec.get("size_mib")
            if not isinstance(sb, int) or sb <= 0:
                errors.append(f"{req_id}.{section}: invalid size_bytes {sb!r}")
            elif sm != round(sb / 1048576, 2):
                errors.append(f"{req_id}.{section}: size_mib={sm} != {round(sb / 1048576, 2)}")

    # Verify HTDemucs 7-fixture bounds, RTF recomputation, and markdown table reconciliation
    if "hdemucs-fp32-onnx" in models:
        hd = models["hdemucs-fp32-onnx"]
        fxs = hd.get("fixtures", [])
        if len(fxs) != 7:
            errors.append(f"hdemucs-fp32-onnx: expected 7 fixtures, got {len(fxs)}")
        seen: set[str] = set()
        for fx in fxs:
            fid = fx.get("id")
            if fid in seen:
                errors.append(f"hdemucs-fp32-onnx: duplicate fixture id {fid}")
            seen.add(fid)
            if not fx.get("sample_aligned"):
                errors.append(f"hdemucs-fp32-onnx/{fid}: sample_aligned must be true")
            expected_rtf = fx["cuda_elapsed_s"] / fx["duration_s"]
            if abs(fx["cuda_rtf_stereo"] - expected_rtf) > 0.0015:
                errors.append(f"hdemucs-fp32-onnx/{fid}: cuda_rtf_stereo mismatch")
            expected_row = (
                f"| `{fid}` | {fx['duration_s']:.2f} | {fx['chunks']} | {fx['cuda_elapsed_s']:.3f} | "
                f"{fx['cuda_rtf_stereo']:.4f} | {fx['waveform_max_abs_diff']:.7f} | "
                f"{fx['waveform_rmse']:.7f} | {fx['dial_si_sdr_diff_db']:.4f} | {fx['me_si_sdr_diff_db']:.4f} |"
            )
            if expected_row not in raw_doc:
                errors.append(f"native-onnx-spike.md fixture row mismatch for {fid}: expected {expected_row}")

        perf = hd.get("performance", {})
        computed_mean_rtf = round(sum(f["cuda_rtf_stereo"] for f in fxs) / len(fxs), 4)
        if perf.get("cuda_mean_rtf_stereo") != computed_mean_rtf:
            errors.append(f"hdemucs cuda_mean_rtf_stereo={perf.get('cuda_mean_rtf_stereo')} != {computed_mean_rtf}")

    # Verify DBS-TIGER CUDA RTF recomputation
    if "dbs-tiger-dnr-fp32-onnx" in models:
        p = models["dbs-tiger-dnr-fp32-onnx"].get("performance", {})
        exp_rtf = p["cuda_zh_elapsed_s"] / p["cuda_zh_duration_s"]
        if abs(p["cuda_zh_rtf_stereo"] - exp_rtf) > 0.0015:
            errors.append("dbs-tiger-dnr-fp32-onnx: cuda_zh_rtf_stereo disagrees with elapsed/duration")

    return errors


def main() -> int:
    errs = verify()
    if errs:
        for e in errs:
            print("ERROR:", e, file=sys.stderr)
        return 1
    print("OK: native-onnx-metrics.json and native-onnx-spike.md verified (0 errors)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
