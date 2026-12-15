"""Offline verifier for docs/research/voxpocket-khmer/stage-c3-metrics.json and stage-c3-evidence.md."""

from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_METRICS = ROOT / "docs" / "research" / "voxpocket-khmer" / "stage-c3-metrics.json"
DEFAULT_DOC = ROOT / "docs" / "research" / "voxpocket-khmer" / "stage-c3-evidence.md"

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

    for label, text in (("stage-c3-metrics.json", raw_metrics), ("stage-c3-evidence.md", raw_doc)):
        if LOCAL_PATH_RE.search(text):
            errors.append(f"{label} contains a local filesystem path")

    data = json.loads(raw_metrics)
    _check_finite(data, "stage_c3_metrics", errors)

    if not SHA256_RE.match(str(data.get("model_sha256", ""))):
        errors.append("invalid model_sha256")

    # 1. Verify endurance metrics & RTF recomputation
    end = data.get("endurance_100_wavs", {})
    if end.get("valid_wavs") != 100:
        errors.append(f"endurance valid_wavs={end.get('valid_wavs')} != 100")
    exp_rtf = end["total_wall_s"] / end["total_audio_s"]
    if abs(end["weighted_cached_cuda_rtf"] - exp_rtf) > 0.001:
        errors.append(f"endurance weighted_cached_cuda_rtf={end['weighted_cached_cuda_rtf']} != {exp_rtf:.4f}")
    if end.get("crashes") != 0 or end.get("ooms") != 0:
        errors.append("endurance crashes/ooms must be 0")

    # 2. Verify CPU spot-check RTF recomputation
    cpu = data.get("cpu_q8_spot_check", {})
    exp_cpu_rtf = cpu["total_wall_s"] / cpu["total_audio_s"]
    if abs(cpu["weighted_cpu_rtf"] - exp_cpu_rtf) > 0.001:
        errors.append(f"cpu weighted_cpu_rtf={cpu['weighted_cpu_rtf']} != {exp_cpu_rtf:.4f}")

    # 3. Verify blind listening pack integrity & honest pending human status
    bp = data.get("blind_listening_pack", {})
    if not SHA256_RE.match(str(bp.get("key_sha256", ""))):
        errors.append("invalid blind_listening_pack.key_sha256")
    if bp.get("listeners") != 3 or bp.get("total_blinded_wavs") != 108:
        errors.append("blind_listening_pack must have 3 listeners and 108 blinded WAVs")
    if bp.get("human_ratings_status") != "pending-native-khmer-panel":
        errors.append("human_ratings_status must remain 'pending-native-khmer-panel' until real human ratings exist")

    # 4. Verify normalization rows & reconcile with markdown
    norms = data.get("normalization_checks", [])
    if len(norms) != 6:
        errors.append(f"expected 6 normalization_checks, got {len(norms)}")
    for n in norms:
        exp_n_rtf = n["wall_s"] / n["audio_s"]
        if abs(n["rtf"] - exp_n_rtf) > 0.002:
            errors.append(f"norm/{n['id']}: rtf={n['rtf']} != {exp_n_rtf:.4f}")
        expected_row = (
            f"| `{n['id']}` | `{n['raw']}` | {n['normalized_khmer']} | "
            f"{n['audio_s']:.3f} | {n['wall_s']:.3f} | {n['rtf']:.4f} | true |"
        )
        if expected_row not in raw_doc:
            errors.append(f"stage-c3-evidence.md normalization row mismatch for {n['id']}: expected {expected_row}")

    return errors


def main() -> int:
    errs = verify()
    if errs:
        for e in errs:
            print("ERROR:", e, file=sys.stderr)
        return 1
    print("OK: stage-c3-metrics.json and stage-c3-evidence.md verified (0 errors)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
