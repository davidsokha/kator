"""Unit and negative tests for tools/benchmarks/separation/verify_rust_worker.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from verify_rust_worker import DEFAULT_DOC, DEFAULT_METRICS, verify


class VerifyRustWorkerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.metrics = json.loads(DEFAULT_METRICS.read_text(encoding="utf-8"))
        self.doc = DEFAULT_DOC.read_text(encoding="utf-8")

    def _run_with(self, metrics_obj: dict, doc_text: str) -> list[str]:
        with tempfile.TemporaryDirectory() as td:
            mp = Path(td) / "rust-worker-metrics.json"
            dp = Path(td) / "rust-worker-feasibility.md"
            mp.write_text(json.dumps(metrics_obj, allow_nan=True), encoding="utf-8")
            dp.write_text(doc_text, encoding="utf-8")
            return verify(mp, dp)

    def test_repo_artifacts_pass(self) -> None:
        self.assertEqual(verify(), [])

    def test_rejects_waveform_threshold_violation(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["rust_worker_cuda_fixtures"][0]["me_max_abs_diff"] = 0.01
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("waveform max_abs_diff >= 0.005" in e for e in errs))

    def test_rejects_si_sdr_threshold_violation(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["rust_worker_cuda_fixtures"][0]["me_si_sdr_diff_db"] = 0.08
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("SI-SDR diff >= 0.05 dB" in e for e in errs))

    def test_rejects_cancel_threshold_relaxation(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["cancellation_verified"]["threshold_s"] = 2.0
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("threshold_s must remain 1.0" in e for e in errs))

    def test_rejects_local_path_leak(self) -> None:
        bad_doc = self.doc + "\nPath: E:\\Kator\\worker.exe\n"
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("local filesystem path" in e for e in errs))

    def test_rejects_doc_row_drift(self) -> None:
        bad_doc = self.doc.replace("| `drama_zh_stereo` | 19.16 |", "| `drama_zh_stereo` | 99.99 |")
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("doc rust worker row mismatch" in e for e in errs))


if __name__ == "__main__":
    unittest.main()
