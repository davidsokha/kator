"""Offline verifier for docs/research/speaker-diarization/metrics.json and README.md."""

from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_METRICS = ROOT / "docs" / "research" / "speaker-diarization" / "metrics.json"
DEFAULT_README = ROOT / "docs" / "research" / "speaker-diarization" / "README.md"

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


def verify(metrics_path: Path = DEFAULT_METRICS, readme_path: Path = DEFAULT_README) -> list[str]:
    errors: list[str] = []
    raw_metrics = metrics_path.read_text(encoding="utf-8")
    raw_readme = readme_path.read_text(encoding="utf-8")

    for label, text in (("metrics.json", raw_metrics), ("README.md", raw_readme)):
        if LOCAL_PATH_RE.search(text):
            errors.append(f"{label} contains a local filesystem path")

    data = json.loads(raw_metrics)
    _check_finite(data, "diarization_metrics", errors)

    if data.get("schema_version") != 2:
        errors.append("schema_version must be 2")

    priv = data.get("privacy_and_scope", {})
    if priv.get("anonymous_project_local_labels") is not True:
        errors.append("anonymous_project_local_labels must be true")
    if priv.get("face_recognition_used") is not False:
        errors.append("face_recognition_used must be false")

    # 1. Verify all 5 upstream ONNX provenance SHA-256 hashes, MiB sizes, and licenses
    prov = data.get("upstream_provenance", [])
    if len(prov) < 5:
        errors.append(f"expected at least 5 upstream_provenance entries, got {len(prov)}")
    for item in prov:
        sha = item.get("sha256")
        if not isinstance(sha, str) or not SHA256_RE.match(sha):
            errors.append(f"invalid sha256 for {item.get('id')}: {sha!r}")
        sb = item.get("size_bytes")
        sm = item.get("size_mib")
        if not isinstance(sb, int) or sb <= 0:
            errors.append(f"invalid size_bytes for {item.get('id')}: {sb!r}")
        elif sm != round(sb / 1048576, 2):
            errors.append(f"{item.get('id')}: size_mib={sm} != {round(sb / 1048576, 2)}")
        if not item.get("weight_license") or not item.get("conversion_license"):
            errors.append(f"{item.get('id')}: missing weight_license or conversion_license")

    # 2. Verify pipelines, per-run invariants, ALL recomputed summary aggregates, and README reconciliation
    pipes = {p["id"]: p for p in data.get("pipelines", [])}
    if len(pipes) < 5:
        errors.append(f"expected 5 pipelines, got {len(pipes)}")

    for pid, p in pipes.items():
        exp_mib = round((p["seg_size_bytes"] + p["emb_size_bytes"]) / 1048576, 2)
        if p.get("total_footprint_mib") != exp_mib:
            errors.append(f"{pid}: total_footprint_mib={p.get('total_footprint_mib')} != {exp_mib}")

        runs = p.get("runs", [])
        if len(runs) != 8:
            errors.append(f"{pid}: expected 8 runs (4 fixtures x 2 conditions), got {len(runs)}")
            continue
        seen_keys: set[tuple[str, str]] = set()
        for r in runs:
            k = (r["fixture_id"], r["condition"])
            if k in seen_keys:
                errors.append(f"{pid}: duplicate run key {k}")
            seen_keys.add(k)

            exp_rtf = r["elapsed_s"] / r["duration_s"]
            if abs(r["rtf_cpu"] - exp_rtf) > 0.0015:
                errors.append(f"{pid}/{k}: rtf_cpu={r['rtf_cpu']} disagrees with {exp_rtf:.4f}")

            c = r["collar_025"]
            if any(c[m] < 0 for m in ("der_pct", "missed_pct", "false_alarm_pct", "confusion_pct")):
                errors.append(f"{pid}/{k}: negative DER component")
            if r.get("collar_000_der_pct", -1) < 0:
                errors.append(f"{pid}/{k}: negative or missing collar_000_der_pct")
            sum_der = round(c["missed_pct"] + c["false_alarm_pct"] + c["confusion_pct"], 2)
            if abs(c["der_pct"] - sum_der) > 0.02:
                errors.append(f"{pid}/{k}: der_pct={c['der_pct']} != M+FA+C={sum_der}")

        # Recompute EVERY aggregate summary metric from individual runs
        zke_mix = [r for r in runs if r["lang"] in ("zh", "ko", "en") and r["condition"] == "mixed"]
        zke_hd = [r for r in runs if r["lang"] in ("zh", "ko", "en") and r["condition"] == "hdemucs"]
        zke_all = zke_mix + zke_hd
        agg_checks = [
            ("mean_zke_mixed_der_pct", round(sum(r["collar_025"]["der_pct"] for r in zke_mix) / len(zke_mix), 2)),
            ("mean_zke_hdemucs_der_pct", round(sum(r["collar_025"]["der_pct"] for r in zke_hd) / len(zke_hd), 2)),
            ("zke_exact_speaker_count", sum(1 for r in zke_all if r["collar_025"]["exact_speaker_count"])),
            ("zke_total_runs", len(zke_all)),
            ("all_exact_speaker_count", sum(1 for r in runs if r["collar_025"]["exact_speaker_count"])),
            ("all_total_runs", len(runs)),
            (
                "mean_zke_cross_scene_pct",
                round(sum(r["collar_025"]["cross_scene_consistency_pct"] for r in zke_all) / len(zke_all), 1),
            ),
            (
                "mean_zke_reassignments",
                round(sum(r["collar_025"]["reassignments_needed"] for r in zke_all) / len(zke_all), 2),
            ),
            ("mean_all_rtf_cpu", round(sum(r["rtf_cpu"] for r in runs) / len(runs), 4)),
        ]
        for field, expected_val in agg_checks:
            if p.get(field) != expected_val:
                errors.append(f"{pid}: aggregate {field}={p.get(field)} != recomputed {expected_val}")

        # Reconcile summary table row in README.md
        expected_row = (
            f"| `{pid}` | {p['total_footprint_mib']:.2f} | {p['mean_zke_mixed_der_pct']:.2f} | "
            f"{p['mean_zke_hdemucs_der_pct']:.2f} | {p['zke_exact_speaker_count']}/{p['zke_total_runs']} | "
            f"{p['all_exact_speaker_count']}/{p['all_total_runs']} | {p['mean_zke_cross_scene_pct']:.1f} | "
            f"{p['mean_zke_reassignments']:.2f} | {p['mean_all_rtf_cpu']:.4f} | {p['peak_host_ws_gib']:.3f} |"
        )
        if expected_row not in raw_readme:
            errors.append(f"README summary row mismatch for {pid}: expected {expected_row}")

    # 3. Reconcile selected pipeline per-fixture breakdown (including 0ms collar DER) in README.md
    if "pyannote3_int8+campplus" in pipes:
        for r in pipes["pyannote3_int8+campplus"]["runs"]:
            c = r["collar_025"]
            expected_fx = (
                f"| `{r['fixture_id']}` | `{r['condition']}` | {c['der_pct']:.2f} | "
                f"{r['collar_000_der_pct']:.2f} | {c['missed_pct']:.2f} | {c['false_alarm_pct']:.2f} | "
                f"{c['confusion_pct']:.2f} | {c['pred_speakers']}/{c['gt_speakers']} | "
                f"{c['cross_scene_consistency_pct']:.1f} | {c['reassignments_needed']} | {r['rtf_cpu']:.4f} |"
            )
            if expected_fx not in raw_readme:
                errors.append(
                    f"README selected breakdown row mismatch for {r['fixture_id']}/{r['condition']}: expected {expected_fx}"
                )

    return errors


def main() -> int:
    errs = verify()
    if errs:
        for e in errs:
            print("ERROR:", e, file=sys.stderr)
        return 1
    print("OK: docs/research/speaker-diarization metrics.json and README.md verified (0 errors)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
