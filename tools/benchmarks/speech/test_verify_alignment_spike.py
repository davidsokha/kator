"""Unit and negative tests for tools/benchmarks/speech/verify_alignment_spike.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from verify_alignment_spike import DEFAULT_DOC, DEFAULT_METRICS, verify


class VerifyAlignmentSpikeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.metrics = json.loads(DEFAULT_METRICS.read_text(encoding="utf-8"))
        self.doc = DEFAULT_DOC.read_text(encoding="utf-8")

    def _run_with(self, metrics_obj: dict, doc_text: str) -> list[str]:
        with tempfile.TemporaryDirectory() as td:
            mp = Path(td) / "alignment-spike-metrics.json"
            dp = Path(td) / "README.md"
            mp.write_text(json.dumps(metrics_obj, allow_nan=True), encoding="utf-8")
            dp.write_text(doc_text, encoding="utf-8")
            return verify(mp, dp)

    def test_repo_artifacts_pass(self) -> None:
        self.assertEqual(verify(), [])

    def test_rejects_relaxed_thresholds(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["targets"]["p95_err_ms"] = 500.0
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("unrelaxed 150.0 ms median and 300.0 ms p95" in e for e in errs))

    def test_rejects_dishonest_pass_flag(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["results"]["config3_vad_diar_token"][0]["passes_150ms_med_300ms_p95"] = True
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("passes_150ms_med_300ms_p95 inconsistent" in e for e in errs))

    def test_rejects_local_path_leak(self) -> None:
        bad_doc = self.doc + "\nPath: E:\\Kator\\align.wav\n"
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("local filesystem path" in e for e in errs))


if __name__ == "__main__":
    unittest.main()
