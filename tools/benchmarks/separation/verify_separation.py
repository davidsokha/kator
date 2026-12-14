"""Offline verifier for docs/research/audio-separation/metrics.json and README.md."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_METRICS = ROOT / "docs" / "research" / "audio-separation" / "metrics.json"
DEFAULT_README = ROOT / "docs" / "research" / "audio-separation" / "README.md"

SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
LOCAL_PATH_RE = re.compile(r"(?:[A-Za-z]:\\|/Users/|/home/)")


def verify(metrics_path: Path = DEFAULT_METRICS, readme_path: Path = DEFAULT_README) -> list[str]:
    errors: list[str] = []
    raw_metrics = metrics_path.read_text(encoding="utf-8")
    raw_readme = readme_path.read_text(encoding="utf-8")

    for label, text in (("metrics.json", raw_metrics), ("README.md", raw_readme)):
        if LOCAL_PATH_RE.search(text):
            errors.append(f"{label} contains a local filesystem path")

    data = json.loads(raw_metrics)
    if data.get("schema_version") != 1:
        errors.append("schema_version must be 1")

    # 1. Verify upstream provenance SHA-256 hashes (64-hex whenever present)
    prov = data.get("upstream_provenance", [])
    if len(prov) < 6:
        errors.append(f"expected at least 6 upstream_provenance entries, got {len(prov)}")
    sha_count = 0
    for item in prov:
        sha = item.get("sha256")
        if sha is not None:
            sha_count += 1
            if not isinstance(sha, str) or not SHA256_RE.match(sha):
                errors.append(f"invalid sha256 for {item.get('id')}: {sha!r}")
    if sha_count < 3:
        errors.append(f"expected at least 3 verified 64-hex sha256 entries, got {sha_count}")

    # 2. Verify runs, fixture bounds, and computed means
    runs = {r["model_key"]: r for r in data.get("runs", [])}
    for required_key in ("dbs-tiger-dnr", "tiger-dnr-pt", "tiger-dnr-onnx", "hdemucs"):
        if required_key not in runs:
            errors.append(f"missing run: {required_key}")

    for key, run in runs.items():
        fxs = run.get("fixtures", [])
        if len(fxs) != 7:
            errors.append(f"{key}: expected 7 fixtures, got {len(fxs)}")
            continue
        for fx in fxs:
            if not fx.get("sample_aligned"):
                errors.append(f"{key}/{fx['id']}: sample_aligned must be true")
            corr = fx.get("stereo_lr_corr")
            if corr is None or not (0.0 <= corr <= 1.0):
                errors.append(f"{key}/{fx['id']}: stereo_lr_corr out of [0, 1]: {corr}")
            rtf = fx.get("rtf_stereo")
            if rtf is None or rtf <= 0:
                errors.append(f"{key}/{fx['id']}: rtf_stereo must be > 0: {rtf}")

        zke = [f for f in fxs if f["lang"] in ("zh", "ko", "en")]
        km = [f for f in fxs if f["lang"] == "km"]
        checks = [
            ("mean_zke_dialogue_si_sdr_db", round(sum(f["dialogue_si_sdr_db"] for f in zke) / len(zke), 2)),
            ("mean_km_dialogue_si_sdr_db", round(sum(f["dialogue_si_sdr_db"] for f in km) / len(km), 2)),
            ("mean_all_me_bed_si_sdr_db", round(sum(f["me_bed_si_sdr_db"] for f in fxs) / len(fxs), 2)),
            ("mean_all_dialogue_leak_db", round(sum(f["dialogue_leak_in_me_db"] for f in fxs) / len(fxs), 2)),
            ("mean_all_stereo_lr_corr", round(sum(f["stereo_lr_corr"] for f in fxs) / len(fxs), 4)),
            ("mean_all_rtf_stereo", round(sum(f["rtf_stereo"] for f in fxs) / len(fxs), 4)),
        ]
        for field, expected in checks:
            if run.get(field) != expected:
                errors.append(f"{key}: {field}={run.get(field)} != computed {expected}")

    # 3. Verify ONNX INT8 parity against PyTorch FP32
    if "tiger-dnr-pt" in runs and "tiger-dnr-onnx" in runs:
        pt_fxs = runs["tiger-dnr-pt"]["fixtures"]
        ox_fxs = runs["tiger-dnr-onnx"]["fixtures"]
        max_d = round(max(abs(a["dialogue_si_sdr_db"] - b["dialogue_si_sdr_db"]) for a, b in zip(pt_fxs, ox_fxs)), 2)
        max_me = round(max(abs(a["me_bed_si_sdr_db"] - b["me_bed_si_sdr_db"]) for a, b in zip(pt_fxs, ox_fxs)), 2)
        parity = data.get("onnx_parity_tiger_dnr", {})
        if parity.get("max_abs_dialogue_si_sdr_diff_db") != max_d:
            errors.append(f"onnx parity dialogue diff mismatch: {parity.get('max_abs_dialogue_si_sdr_diff_db')} != {max_d}")
        if parity.get("max_abs_me_bed_si_sdr_diff_db") != max_me:
            errors.append(f"onnx parity me_bed diff mismatch: {parity.get('max_abs_me_bed_si_sdr_diff_db')} != {max_me}")
        if max_d > 0.1 or max_me > 0.1:
            errors.append(f"onnx parity exceeded 0.10 dB bound: dial={max_d}, me={max_me}")

    # 4. Reconcile summary table rows in README.md against metrics.json
    for key, run in runs.items():
        vram_str = f"{run['peak_vram_gb']:.3f}" if run.get("peak_vram_gb") is not None else "unavailable"
        stems_str = "4 (V/D/B/O)" if key == "hdemucs" else "3 (D/M/E)"
        expected_row = (
            f"| `{key}` | {run['footprint_mb']:.2f} | {stems_str} | "
            f"{run['mean_zke_dialogue_si_sdr_db']:.2f} | {run['mean_km_dialogue_si_sdr_db']:.2f} | "
            f"{run['mean_all_me_bed_si_sdr_db']:.2f} | {run['mean_all_dialogue_leak_db']:.2f} | "
            f"{run['mean_all_stereo_lr_corr']:.4f} | {run['mean_all_rtf_stereo']:.4f} | {vram_str} |"
        )
        if expected_row not in raw_readme:
            errors.append(f"README summary table row mismatch for {key}: expected {expected_row}")

    # 5. Reconcile ZH/KO/EN per-fixture rows in README.md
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
