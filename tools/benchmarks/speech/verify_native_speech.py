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

    if data.get("schema_version") != 2:
        errors.append(f"expected schema_version 2, got {data.get('schema_version')!r}")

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
    if not (CRATE_DIR / "src" / "sherpa_ffi.rs").exists():
        errors.append("missing typed src/sherpa_ffi.rs bindings")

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

    # 2. Complete matched 25x3 FLEURS ASR reconciliation
    for engine_key in ("sensevoice_25x3_fleurs", "whisper_cuda_25x3_fleurs"):
        block = data.get(engine_key, {})
        for lang in ("zh", "ko", "en"):
            entry = block.get(lang, {})
            if entry.get("clips") != 25:
                errors.append(f"{engine_key}.{lang}: expected 25 clips, got {entry.get('clips')}")
            recomp = round(100.0 * entry.get("edits", 0) / max(1, entry.get("denom", 0)), 2)
            if abs(recomp - entry.get("error_rate_pct", -1)) > 0.02:
                errors.append(f"{engine_key}.{lang}: error_rate_pct drift ({entry.get('error_rate_pct')} vs {recomp})")

    # 3. Whisper independent timestamp accuracy: enforce exact <=150 ms median / <=300 ms p95 honesty
    wh_ts = data.get("whisper_cuda_independent_timestamp_accuracy", [])
    if len(wh_ts) != 3:
        errors.append(f"expected 3 whisper timestamp fixtures, got {len(wh_ts)}")
    for row in wh_ts:
        med = float(row.get("median_boundary_err_ms", 9999.0))
        p95 = float(row.get("p95_boundary_err_ms", 9999.0))
        expected_pass = (med <= 150.0 and p95 <= 300.0 and row.get("matched_turns") == row.get("gt_turns"))
        if row.get("meets_150ms_median_300ms_p95_target") != expected_pass:
            errors.append(
                f"whisper_ts/{row['fixture']}: meets_150ms_median_300ms_p95_target={row.get('meets_150ms_median_300ms_p95_target')} inconsistent with med={med} p95={p95}"
            )

    # 4. Hardening negative tests & multi-engine cancellation
    neg = data.get("hardening_negative_tests", {})
    if neg.get("passed_count") != 6 or neg.get("total_count") != 6:
        errors.append("hardening_negative_tests must have 6/6 passed")
    canc = data.get("cancellation_verified", {})
    for eng in ("sensevoice", "diarize", "whisper_cuda"):
        if not canc.get(eng, {}).get("passed") or canc.get(eng, {}).get("exit_code") != 130:
            errors.append(f"cancellation_verified.{eng} must pass with exit_code=130")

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
