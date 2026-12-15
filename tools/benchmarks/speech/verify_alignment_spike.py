"""Offline verifier for docs/research/subtitle-alignment/alignment-spike-metrics.json and README.md."""

from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_METRICS = ROOT / "docs" / "research" / "subtitle-alignment" / "alignment-spike-metrics.json"
DEFAULT_DOC = ROOT / "docs" / "research" / "subtitle-alignment" / "README.md"
SCORER_SCRIPT = ROOT / "tools" / "benchmarks" / "speech" / "score_alignment.py"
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

    for label, text in (("alignment-spike-metrics.json", raw_metrics), ("README.md", raw_doc)):
        if LOCAL_PATH_RE.search(text):
            errors.append(f"{label} contains a local filesystem path")

    if not SCORER_SCRIPT.exists():
        errors.append("missing reproducible scoring script tools/benchmarks/speech/score_alignment.py")

    data = json.loads(raw_metrics)
    _check_finite(data, "alignment_spike", errors)

    if data.get("alignment_stage_cer_wer_status") != "unavailable_not_established":
        errors.append("alignment_stage_cer_wer_status must explicitly be 'unavailable_not_established'")

    targets = data.get("targets", {})
    if targets.get("median_err_ms") != 150.0 or targets.get("p95_err_ms") != 300.0:
        errors.append("targets must preserve unrelaxed 150.0 ms median and 300.0 ms p95 thresholds")

    results = data.get("results", {})
    for cfg in ("config1_raw_whisper", "config2_vad_sensevoice", "config3_vad_diar_token"):
        rows = results.get(cfg, [])
        if len(rows) != 6:
            errors.append(f"{cfg}: expected 6 fixtures (3 original + 3 heldout), got {len(rows)}")
        corpora = {r.get("corpus") for r in rows}
        if corpora != {"original_drama", "heldout"}:
            errors.append(f"{cfg}: must cover both original_drama and heldout corpora, got {corpora}")
        for r in rows:
            gt_n = int(r.get("gt_turns", 0))
            matched_n = int(r.get("matched_1to1", 0))
            missed_n = int(r.get("missed_turns", -1))
            if missed_n != gt_n - matched_n:
                errors.append(f"{cfg}/{r['fixture']}: missed_turns={missed_n} != gt_turns - matched_1to1 ({gt_n - matched_n})")
            exp_cov = round(100.0 * matched_n / max(1, gt_n), 1)
            if abs(float(r.get("coverage_pct", -1.0)) - exp_cov) > 0.11:
                errors.append(f"{cfg}/{r['fixture']}: coverage_pct={r.get('coverage_pct')} != {exp_cov}")

            med = float(r.get("median_err_ms", 9999.0))
            p95 = float(r.get("p95_err_ms", 9999.0))
            exp_pass = (med <= 150.0 and p95 <= 300.0)
            if r.get("passes_150ms_med_300ms_p95") != exp_pass:
                errors.append(f"{cfg}/{r['fixture']}: passes_150ms_med_300ms_p95 inconsistent with med={med} p95={p95}")
            if cfg == "config3_vad_diar_token":
                expected_row = (
                    f"| `{r['fixture']}` | `{r['corpus']}` | {r['rtf']:.4f} | {r['coverage_pct']:.1f} | "
                    f"{r['missed_turns']} | {r['duplicate_cues']} | {r['merged_turns']} | "
                    f"{r['median_err_ms']:.1f} | {r['p95_err_ms']:.1f} | {r['same_speaker_overlaps']} | "
                    f"{'**PASS**' if exp_pass else '**FAIL**'} |"
                )
            else:
                expected_row = (
                    f"| `{r['fixture']}` | `{r['corpus']}` | {r['rtf']:.4f} | {r['coverage_pct']:.1f} | "
                    f"{r['missed_turns']} | {r['duplicate_cues']} | {r['merged_turns']} | "
                    f"{r['median_err_ms']:.1f} | {r['p95_err_ms']:.1f} | "
                    f"{'**PASS**' if exp_pass else '**FAIL**'} |"
                )
            if expected_row not in raw_doc:
                errors.append(f"doc row mismatch for {cfg}/{r['fixture']}: expected {expected_row}")

    return errors


def main() -> int:
    errs = verify()
    if errs:
        for e in errs:
            print("ERROR:", e, file=sys.stderr)
        return 1
    print("OK: subtitle-alignment metrics and README.md verified (0 errors)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
