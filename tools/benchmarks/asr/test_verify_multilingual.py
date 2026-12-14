"""Positive and negative unit tests for verify_multilingual.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

import verify_multilingual as vm


class VerifyMultilingualTest(unittest.TestCase):
    def setUp(self) -> None:
        self.base_metrics = json.loads(vm.METRICS_PATH.read_text(encoding="utf-8"))
        self.base_doc = vm.DOC_PATH.read_text(encoding="utf-8")

    def _run_with(self, metrics: dict, doc: str) -> None:
        with tempfile.TemporaryDirectory() as td:
            mp = Path(td) / "metrics.json"
            dp = Path(td) / "README.md"
            mp.write_text(json.dumps(metrics, indent=2), encoding="utf-8")
            dp.write_text(doc, encoding="utf-8")
            vm.check(mp, dp)

    def test_repo_evidence_passes(self) -> None:
        vm.check()

    def test_rejects_bad_rtf(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["sensevoice_int8_cpu"]["languages"]["zh"]["rtf"] = 0.9999
        with self.assertRaisesRegex(AssertionError, r"\.rtf"):
            self._run_with(m, self.base_doc)

    def test_rejects_bad_cer(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["qwen3_asr_0_6b_cuda"]["languages"]["ko"]["cer_pct"] = 9.99
        with self.assertRaisesRegex(AssertionError, r"cer_pct"):
            self._run_with(m, self.base_doc)

    def test_rejects_malformed_sha256(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["artifacts"]["sensevoice-int8/model.int8.onnx"]["sha256"] = "not-a-valid-digest"
        with self.assertRaisesRegex(AssertionError, r"Invalid SHA-256"):
            self._run_with(m, self.base_doc)

    def test_rejects_missing_language(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        del m["runs"]["sensevoice_int8_cpu"]["languages"]["en"]
        with self.assertRaisesRegex(AssertionError, r"language coverage"):
            self._run_with(m, self.base_doc)

    def test_rejects_wrong_subset_matched_flag(self) -> None:
        m = copy.deepcopy(self.base_metrics)
        m["runs"]["whisper_turbo_q5_0_cpu"]["subset_matched"] = True
        with self.assertRaisesRegex(AssertionError, r"subset_matched"):
            self._run_with(m, self.base_doc)

    def test_rejects_local_windows_path(self) -> None:
        with self.assertRaisesRegex(AssertionError, r"Sanitization failed"):
            self._run_with(self.base_metrics, self.base_doc + "\nE:\\Kator\\secret\\path\n")


if __name__ == "__main__":
    unittest.main()
