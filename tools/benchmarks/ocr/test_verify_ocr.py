"""Positive and negative unit tests for verify_ocr.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

import verify_ocr as vo


class VerifyOcrTest(unittest.TestCase):
    def setUp(self) -> None:
        self.base_metrics = json.loads(vo.METRICS_PATH.read_text(encoding="utf-8"))
        self.base_doc = vo.DOC_PATH.read_text(encoding="utf-8")

    def _run_with(self, metrics: dict, doc: str) -> None:
        with tempfile.TemporaryDirectory() as td:
            mp = Path(td) / "metrics.json"
            dp = Path(td) / "README.md"
            mp.write_text(json.dumps(metrics, indent=2), encoding="utf-8")
            dp.write_text(doc, encoding="utf-8")
            vo.check(mp, dp)

    def test_repo_evidence_passes(self) -> None:
        vo.check()

    def test_rejects_bad_cer(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["ppocrv6_small"]["strategies"]["change_10fps_t2_0"]["cer_pct"] = 9.99
        with self.assertRaisesRegex(AssertionError, r"cer_pct"):
            self._run_with(m, self.base_doc)

    def test_rejects_missing_strategy(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        del m["runs"]["ppocrv6_tiny"]["strategies"]["change_10fps_t6_5"]
        with self.assertRaisesRegex(AssertionError, r"strategies"):
            self._run_with(m, self.base_doc)

    def test_rejects_bad_sha256(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["artifacts"]["v6_small_rec/inference.onnx"]["sha256"] = "deadbeef"
        with self.assertRaisesRegex(AssertionError, r"Invalid SHA-256"):
            self._run_with(m, self.base_doc)

    def test_rejects_speed_row_mismatch(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["ppocrv6_small"]["strategies"]["change_10fps_t2_0"]["sec_per_min_video"] = 99.99
        with self.assertRaisesRegex(AssertionError, r"speed missing"):
            self._run_with(m, self.base_doc)

    def test_rejects_local_path(self) -> None:
        with self.assertRaisesRegex(AssertionError, r"Sanitization failed"):
            self._run_with(self.base_metrics, self.base_doc + "\nE:\\Kator\\private.mp4\n")

    def test_rejects_precision_above_100(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["ppocrv6_small"]["strategies"]["change_10fps_t6_5"]["precision_pct"] = 114.3
        with self.assertRaisesRegex(AssertionError, r"precision_pct out of bounds"):
            self._run_with(m, self.base_doc)

    def test_rejects_recall_above_100(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["ppocrv6_small"]["strategies"]["change_10fps_t2_0"]["recall_pct"] = 105.0
        with self.assertRaisesRegex(AssertionError, r"recall_pct out of bounds"):
            self._run_with(m, self.base_doc)

    def test_rejects_inconsistent_cue_counts(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["ppocrv6_small"]["strategies"]["change_10fps_t6_5"]["missed_cues"] = 0
        with self.assertRaisesRegex(AssertionError, r"tp .* \+ missed_cues"):
            self._run_with(m, self.base_doc)


if __name__ == "__main__":
    unittest.main()
