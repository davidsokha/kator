"""Offline verifier for docs/research/audio-separation/metrics.json and README.md."""

from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_METRICS = ROOT / "docs" / "research" / "audio-separation" / "metrics.json"
DEFAULT_README = ROOT / "docs" / "research" / "audio-separation" / "README.md"

SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
LOCAL_PATH_RE = re.compile(r"(?:[A-Za-z]:\\|/Users/|/home/)")
EXECUTED_MODEL_KEYS = ("dbs-tiger-dnr", "tiger-dnr-pt", "tiger-dnr-onnx", "hdemucs")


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


def verify(metrics_path: Path = DEFAULT_METRICS, readme_path: Path = DEFAULT_README) -> list[str]:
    errors: list[str] = []
    raw_metrics = metrics_path.read_text(encoding="utf-8")
    raw_readme = readme_path.read_text(encoding="utf-8")

    for label, text in (("metrics.json", raw_metrics), ("README.md", raw_readme)):
        if LOCAL_PATH_RE.search(text):
            errors.append(f"{label} contains a local filesystem path")

    data = json.loads(raw_metrics)
    _check_finite(data, "metrics", errors)

    if data.get("schema_version") != 2:
        errors.append("schema_version must be 2")

    # 1. Verify hardware GPU VRAM matches actual 8192 MiB hardware
    hw = data.get("hardware", {})
    if hw.get("gpu_vram_mib") != 8192:
        errors.append(f"hardware.gpu_vram_mib must be 8192, got {hw.get('gpu_vram_mib')!r}")

    # 2. Verify upstream provenance SHA-256 hashes (required 64-hex for all 4 executed models)
    prov = data.get("upstream_provenance", [])
    if len(prov) < 6:
        errors.append(f"expected at least 6 upstream_provenance entries, got {len(prov)}")
    prov_by_id = {item.get("id"): item for item in prov}
    for key in EXECUTED_MODEL_KEYS:
        item = prov_by_id.get(key)
        if not item:
            errors.append(f"missing upstream_provenance entry for executed model: {key}")
            continue
        sha = item.get("sha256")
        if not isinstance(sha, str) or not SHA256_RE.match(sha):
            errors.append(f"invalid or missing sha256 for {key}: {sha!r}")
        size_bytes = item.get("size_bytes")
        if not isinstance(size_bytes, int) or size_bytes <= 0:
            errors.append(f"invalid size_bytes for {key}: {size_bytes!r}")

    # 3. Verify runs, unique fixture IDs, RTF recomputation, bounds, and computed means
    runs = {r["model_key"]: r for r in data.get("runs", [])}
    for required_key in EXECUTED_MODEL_KEYS:
        if required_key not in runs:
            errors.append(f"missing run: {required_key}")

    run_fixtures_by_id: dict[str, dict[str, dict]] = {}
    for key, run in runs.items():
        if key in prov_by_id and isinstance(prov_by_id[key].get("size_bytes"), int):
            expected_mib = round(prov_by_id[key]["size_bytes"] / 1048576, 2)
            if run.get("footprint_mib") != expected_mib:
                errors.append(f"{key}: footprint_mib={run.get('footprint_mib')} != {expected_mib} from exact bytes")
            if run.get("artifact_size_bytes") != prov_by_id[key]["size_bytes"]:
                errors.append(f"{key}: artifact_size_bytes mismatch with upstream_provenance")

        fxs = run.get("fixtures", [])
        if len(fxs) != 7:
            errors.append(f"{key}: expected 7 fixtures, got {len(fxs)}")
            continue

        seen_ids: set[str] = set()
        by_id: dict[str, dict] = {}
        for fx in fxs:
            fid = fx.get("id")
            if not isinstance(fid, str) or not fid:
                errors.append(f"{key}: fixture missing valid id")
                continue
            if fid in seen_ids:
                errors.append(f"{key}: duplicate fixture id: {fid}")
            seen_ids.add(fid)
            by_id[fid] = fx

            if not fx.get("sample_aligned"):
                errors.append(f"{key}/{fid}: sample_aligned must be true")
            corr = fx.get("stereo_lr_corr")
            if corr is None or not (-1.0 <= corr <= 1.0):
                errors.append(f"{key}/{fid}: stereo_lr_corr out of [-1, 1]: {corr}")
            dur = fx.get("duration_s")
            elap = fx.get("elapsed_s")
            rtf = fx.get("rtf_stereo")
            if dur is None or dur <= 0 or elap is None or elap <= 0 or rtf is None or rtf <= 0:
                errors.append(f"{key}/{fid}: duration_s, elapsed_s, and rtf_stereo must be > 0")
            else:
                expected_rtf = elap / dur
                if abs(rtf - expected_rtf) > 0.0015:
                    errors.append(f"{key}/{fid}: rtf_stereo={rtf} disagrees with elapsed_s/duration_s={expected_rtf:.4f}")

        run_fixtures_by_id[key] = by_id

        zke = [f for f in fxs if f["lang"] in ("zh", "ko", "en")]
        km = [f for f in fxs if f["lang"] == "km"]
        checks = [
            ("mean_zke_dialogue_si_sdr_db", round(sum(f["dialogue_si_sdr_db"] for f in zke) / len(zke), 2)),
            ("mean_km_dialogue_si_sdr_db", round(sum(f["dialogue_si_sdr_db"] for f in km) / len(km), 2)),
            ("mean_all_me_bed_si_sdr_db", round(sum(f["me_bed_si_sdr_db"] for f in fxs) / len(fxs), 2)),
            ("mean_all_dialogue_leak_db", round(sum(f["dialogue_leak_in_me_db"] for f in fxs) / len(fxs), 2)),
            ("mean_all_stereo_side_corr", round(sum(f["stereo_lr_corr"] for f in fxs) / len(fxs), 4)),
            ("mean_all_rtf_stereo", round(sum(f["rtf_stereo"] for f in fxs) / len(fxs), 4)),
        ]
        for field, expected in checks:
            if run.get(field) != expected:
                errors.append(f"{key}: {field}={run.get(field)} != computed {expected}")

    # 4. Verify ONNX INT8 SI-SDR metric parity matched by fixture ID (not array order)
    if "tiger-dnr-pt" in run_fixtures_by_id and "tiger-dnr-onnx" in run_fixtures_by_id:
        pt_map = run_fixtures_by_id["tiger-dnr-pt"]
        ox_map = run_fixtures_by_id["tiger-dnr-onnx"]
        if set(pt_map.keys()) != set(ox_map.keys()):
            errors.append("tiger-dnr-pt and tiger-dnr-onnx fixture ID sets do not match")
        else:
            ids = sorted(pt_map.keys())
            max_d = round(max(abs(pt_map[i]["dialogue_si_sdr_db"] - ox_map[i]["dialogue_si_sdr_db"]) for i in ids), 2)
            max_me = round(max(abs(pt_map[i]["me_bed_si_sdr_db"] - ox_map[i]["me_bed_si_sdr_db"]) for i in ids), 2)
            parity = data.get("onnx_si_sdr_metric_parity_tiger_dnr", {})
            if parity.get("parity_type") != "aggregate-si-sdr-metric-parity":
                errors.append("onnx parity must declare parity_type='aggregate-si-sdr-metric-parity'")
            if parity.get("max_abs_dialogue_si_sdr_diff_db") != max_d:
                errors.append(f"onnx parity dialogue diff mismatch: {parity.get('max_abs_dialogue_si_sdr_diff_db')} != {max_d}")
            if parity.get("max_abs_me_bed_si_sdr_diff_db") != max_me:
                errors.append(f"onnx parity me_bed diff mismatch: {parity.get('max_abs_me_bed_si_sdr_diff_db')} != {max_me}")
            if max_d > 0.1 or max_me > 0.1:
                errors.append(f"onnx parity exceeded 0.10 dB bound: dial={max_d}, me={max_me}")

    # 5. Reconcile summary table rows in README.md against metrics.json
    for key, run in runs.items():
        alloc_str = f"{run['peak_torch_allocated_gib']:.3f}" if run.get("peak_torch_allocated_gib") is not None else "unavailable"
        stems_str = "4 (V/D/B/O)" if key == "hdemucs" else "3 (D/M/E)"
        expected_row = (
            f"| `{key}` | {run['footprint_mib']:.2f} | {stems_str} | "
            f"{run['mean_zke_dialogue_si_sdr_db']:.2f} | {run['mean_km_dialogue_si_sdr_db']:.2f} | "
            f"{run['mean_all_me_bed_si_sdr_db']:.2f} | {run['mean_all_dialogue_leak_db']:.2f} | "
            f"{run['mean_all_stereo_side_corr']:.4f} | {run['mean_all_rtf_stereo']:.4f} | {alloc_str} |"
        )
        if expected_row not in raw_readme:
            errors.append(f"README summary table row mismatch for {key}: expected {expected_row}")

    # 6. Reconcile ZH/KO/EN per-fixture rows in README.md
    for key, run in runs.items():
        for fx in run.get("fixtures", []):
            if fx["lang"] not in ("zh", "ko", "en"):
                continue
            expected_fx = (
                f"| `{key}` | `{fx['id']}` | {fx['dialogue_si_sdr_db']:.2f} | "
                f"{fx['me_bed_si_sdr_db']:.2f} | {fx['dialogue_leak_in_me_db']:.2f} | "
                f"{fx['stereo_lr_corr']:.4f} | {fx['rtf_stereo']:.4f} | "
                f"{fx['asr_before_pct']:.2f} | {fx['asr_after_pct']:.2f} |"
            )
            if expected_fx not in raw_readme:
                errors.append(f"README per-fixture row mismatch for {key}/{fx['id']}: expected {expected_fx}")

    return errors


def main() -> int:
    errs = verify()
    if errs:
        for e in errs:
            print("ERROR:", e, file=sys.stderr)
        return 1
    print("OK: docs/research/audio-separation metrics.json and README.md verified (0 errors)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
