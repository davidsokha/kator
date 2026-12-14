"""Positive and negative unit tests for verify_followup.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

import verify_followup as vf


class VerifyFollowupTest(unittest.TestCase):
    def setUp(self) -> None:
        self.base_metrics = json.loads(vf.METRICS_PATH.read_text(encoding="utf-8"))
        self.base_doc = vf.DOC_PATH.read_text(encoding="utf-8")

    def _run_with(self, metrics: dict, doc: str) -> None:
        with tempfile.TemporaryDirectory() as td:
            mp = Path(td) / "followup-metrics.json"
            dp = Path(td) / "followup-benchmark.md"
            mp.write_text(json.dumps(metrics, indent=2), encoding="utf-8")
            dp.write_text(doc, encoding="utf-8")
            vf.check(mp, dp)

    def test_repo_evidence_passes(self) -> None:
        vf.check()

    def test_rejects_bad_rtf(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["whisper_turbo_q5_0_cuda"]["languages"]["ko"]["rtf"] = 0.9999
        with self.assertRaisesRegex(AssertionError, r"\.rtf"):
            self._run_with(m, self.base_doc)

    def test_rejects_bad_nogloss_cer(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["whisper_turbo_q5_0_cuda"]["languages"]["zh"]["no_gloss_cer_pct"] = 1.00
        with self.assertRaisesRegex(AssertionError, r"no_gloss_cer_pct"):
            self._run_with(m, self.base_doc)

    def test_rejects_unmatched_clip_count(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["firered2_aed_int8_cpu"]["languages"]["zh"]["clips"] = 24
        with self.assertRaisesRegex(AssertionError, r"25 matched clips"):
            self._run_with(m, self.base_doc)

    def test_rejects_bad_sha256(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["artifacts"]["firered2-ctc-int8/model.int8.onnx"]["sha256"] = "abc123"
        with self.assertRaisesRegex(AssertionError, r"Invalid SHA-256"):
            self._run_with(m, self.base_doc)

    def test_rejects_local_path(self) -> None:
        with self.assertRaisesRegex(AssertionError, r"Sanitization failed"):
            self._run_with(self.base_metrics, self.base_doc + "\nE:\\Kator\\models\\secret\n")

    def test_rejects_vram_mismatch_in_row(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["whisper_turbo_q5_0_cuda"]["peak_vram_mb"] = 9999
        with self.assertRaisesRegex(AssertionError, r"VRAM token"):
            self._run_with(m, self.base_doc)


if __name__ == "__main__":
    unittest.main()
