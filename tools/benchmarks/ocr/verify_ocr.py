"""Offline reconciliation check for Chinese subtitle video OCR benchmark evidence.

Verifies schema, 4 models x 3 strategies, CER recomputation from edits/chars,
per-row markdown reconciliation (footprint, calls/frames, speed, CER, exact lines,
and Peak WS for tuned runs), 64-hex SHA-256 format for all 8 ONNX artifacts,
and basic path/token sanitization. Does NOT verify physical model files on disk.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
METRICS_PATH = ROOT / "docs" / "research" / "subtitle-ocr" / "metrics.json"
DOC_PATH = ROOT / "docs" / "research" / "subtitle-ocr" / "README.md"

EXPECTED_MODELS = {
    "ppocrv6_tiny": "**`PP-OCRv6 Tiny`**",
    "ppocrv6_small": "**`PP-OCRv6 Small`**",
    "ppocrv6_medium": "**`PP-OCRv6 Medium`**",
    "ppocrv5_mobile": "**`PP-OCRv5 Mobile`**",
}
EXPECTED_STRATS = {"fixed_5fps", "change_10fps_t6_5", "change_10fps_t2_0"}
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
FORBIDDEN_RE = re.compile(r"(?:[A-Za-z]:\\|/Users/|/home/|hf_[A-Za-z0-9]{10,})")


def _find_row(doc_text: str, model_label: str, strategy: str) -> str:
    matches = [
        line for line in doc_text.splitlines()
        if line.startswith(f"| {model_label}") and strategy in line
    ]
    assert len(matches) == 1, f"Expected 1 table row for {model_label} / {strategy}, found {len(matches)}"
    return matches[0]


def check(metrics_path: Path = METRICS_PATH, doc_path: Path = DOC_PATH) -> None:
    metrics_text = metrics_path.read_text(encoding="utf-8")
    doc_text = doc_path.read_text(encoding="utf-8")

    for label, text in [("metrics.json", metrics_text), ("README.md", doc_text)]:
        m = FORBIDDEN_RE.search(text)
        if m:
            raise AssertionError(f"Sanitization failed in {label}: matched {m.group(0)!r}")

    data = json.loads(metrics_text)
    assert data["schema"] == 1, f"Unexpected schema: {data['schema']}"
    assert data["corpus"]["total_cues"] == 16
    assert data["corpus"]["total_normalized_chars"] == 222

    runs = data["runs"]
    assert set(runs.keys()) == set(EXPECTED_MODELS.keys()), f"Model set mismatch: {set(runs.keys())}"

    for mkey, label in EXPECTED_MODELS.items():
        run = runs[mkey]
        assert run["peak_vram_mb"] == 0, f"{mkey}: expected CPU-only peak_vram_mb == 0"
        strats = run["strategies"]
        assert set(strats.keys()) == EXPECTED_STRATS, f"{mkey}: strategies {set(strats.keys())} != {EXPECTED_STRATS}"

        for sname, st in strats.items():
            assert st["gt_cues"] == 16, f"{mkey}.{sname}: gt_cues must be 16"
            assert st["chars"] == 222, f"{mkey}.{sname}: chars must be 222"
            assert 0.0 <= st["precision_pct"] <= 100.0, (
                f"{mkey}.{sname}.precision_pct out of bounds: {st['precision_pct']}"
            )
            assert 0.0 <= st["recall_pct"] <= 100.0, (
                f"{mkey}.{sname}.recall_pct out of bounds: {st['recall_pct']}"
            )
            assert st["tp"] + st["missed_cues"] == st["gt_cues"], (
                f"{mkey}.{sname}: tp ({st['tp']}) + missed_cues ({st['missed_cues']}) != gt_cues ({st['gt_cues']})"
            )
            assert st["tp"] <= st["emitted_cues"], (
                f"{mkey}.{sname}: tp ({st['tp']}) > emitted_cues ({st['emitted_cues']})"
            )
            recomputed_prec = round(100.0 * st["tp"] / max(1, st["emitted_cues"]), 1)
            recomputed_rec = round(100.0 * st["tp"] / max(1, st["gt_cues"]), 1)
            assert st["precision_pct"] == recomputed_prec, (
                f"{mkey}.{sname}.precision_pct: stored {st['precision_pct']} != {recomputed_prec}"
            )
            assert st["recall_pct"] == recomputed_rec, (
                f"{mkey}.{sname}.recall_pct: stored {st['recall_pct']} != {recomputed_rec}"
            )
            recomputed_cer = round(100.0 * st["edits"] / st["chars"], 2)
            assert st["cer_pct"] == recomputed_cer, (
                f"{mkey}.{sname}.cer_pct: stored {st['cer_pct']} != {recomputed_cer}"
            )
            if sname in ("fixed_5fps", "change_10fps_t2_0"):
                row = _find_row(doc_text, label, sname)
                assert f"{run['footprint_mb']:.2f} MiB" in row, f"{mkey}.{sname}: footprint missing from row"
                assert f"{st['ocr_calls']} / {st['frames_decoded']}" in row, f"{mkey}.{sname}: calls/frames missing"
                assert f"{st['sec_per_min_video']:.2f} s/min" in row, f"{mkey}.{sname}: speed missing"
                assert f"{recomputed_cer:.2f}%" in row, f"{mkey}.{sname}: CER missing"
                assert f"{st['edits']}/{st['chars']}" in row, f"{mkey}.{sname}: edits/chars missing"
                assert f"{st['exact_lines']}/{st['gt_cues']}" in row, f"{mkey}.{sname}: exact_lines missing"
                if sname == "change_10fps_t2_0":
                    assert f"{run['peak_ws_gb_tuned']:.3f} GB" in row, f"{mkey}.{sname}: peak_ws missing"

    artifacts = data["artifacts"]
    assert len(artifacts) == 8, f"Expected 8 ONNX artifacts, got {len(artifacts)}"
    for key, meta in artifacts.items():
        digest = meta["sha256"]
        assert SHA256_RE.match(digest), f"Invalid SHA-256 for {key}: {digest!r}"
        assert meta["bytes"] > 0, f"Invalid byte size for {key}"
        assert digest in doc_text, f"Digest for {key} missing from README"

    print(
        "Verified 4 OCR models x 3 strategies, CER recomputation, per-row README reconciliation, "
        "8 pinned 64-hex SHA-256 ONNX digests, and sanitization."
    )


if __name__ == "__main__":
    try:
        check()
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
