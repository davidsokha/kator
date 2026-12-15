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
REQUIRED_RUBRIC = {
    "speaker_match_1_to_5",
    "intelligibility_1_to_5",
    "semantic_accuracy_1_to_5",
    "artifacts_1_to_5",
}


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

    if data.get("schema_version") != 2:
        errors.append("schema_version must be 2")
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

    # 2. Verify recovery timing reconciliation with markdown
    rec = data.get("recovery_check", {})
    if f"`{rec.get('post_recovery_wall_s'):.3f} s`" not in raw_doc:
        errors.append(f"recovery post_recovery_wall_s={rec.get('post_recovery_wall_s')} not reconciled in markdown")

    # 3. Verify post-exit VRAM release
    vrel = data.get("post_exit_vram_release", {})
    if vrel.get("vram_after_exit_mib") != 0 or vrel.get("full_release_verified") is not True:
        errors.append("post_exit_vram_release must confirm 0 MiB after worker exit")

    # 4. Verify CPU dev-workstation spot-check RTF recomputation
    cpu = data.get("cpu_dev_workstation_spot_check", {})
    exp_cpu_rtf = cpu["total_wall_s"] / cpu["total_audio_s"]
    if abs(cpu["weighted_cpu_rtf"] - exp_cpu_rtf) > 0.001:
        errors.append(f"cpu weighted_cpu_rtf={cpu['weighted_cpu_rtf']} != {exp_cpu_rtf:.4f}")

    # 5. Verify BOTH blind listening packs & original rubric & honest pending human status
    for pack_key, exp_wavs in (("blind_listening_pack_profiles", 108), ("blind_listening_pack_bf16_vs_q8", 72)):
        bp = data.get(pack_key, {})
        if not SHA256_RE.match(str(bp.get("key_sha256", ""))):
            errors.append(f"invalid {pack_key}.key_sha256")
        if bp.get("listeners") != 3 or bp.get("total_blinded_wavs") != exp_wavs:
            errors.append(f"{pack_key} must have 3 listeners and {exp_wavs} blinded WAVs")
        if bp.get("human_ratings_status") != "pending-native-khmer-panel":
            errors.append(f"{pack_key}.human_ratings_status must remain 'pending-native-khmer-panel'")
        if not REQUIRED_RUBRIC.issubset(set(bp.get("rubric_fields", []))):
            errors.append(f"{pack_key} missing required original listening rubric fields")

    # 6. Verify normalization rows & reconcile with markdown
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
