"""Unit and negative tests for tools/benchmarks/voxpocket/verify_stage_c3.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from verify_stage_c3 import DEFAULT_DOC, DEFAULT_METRICS, verify


class VerifyStageC3Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.metrics = json.loads(DEFAULT_METRICS.read_text(encoding="utf-8"))
        self.doc = DEFAULT_DOC.read_text(encoding="utf-8")

    def _run_with(self, metrics_obj: dict, doc_text: str) -> list[str]:
        with tempfile.TemporaryDirectory() as td:
            mp = Path(td) / "stage-c3-metrics.json"
            dp = Path(td) / "stage-c3-evidence.md"
            mp.write_text(json.dumps(metrics_obj, allow_nan=True), encoding="utf-8")
            dp.write_text(doc_text, encoding="utf-8")
            return verify(mp, dp)

    def test_repo_artifacts_pass(self) -> None:
        self.assertEqual(verify(), [])

    def test_rejects_fabricated_human_panel_status(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["blind_listening_pack_profiles"]["human_ratings_status"] = "passed"
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("human_ratings_status" in e for e in errs))

    def test_rejects_missing_rubric_fields(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["blind_listening_pack_bf16_vs_q8"]["rubric_fields"] = ["naturalness_1_to_5"]
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("missing required original listening rubric" in e for e in errs))

    def test_rejects_recovery_time_drift(self) -> None:
        bad_doc = self.doc.replace("`1.548 s`", "`1.630 s`")
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("post_recovery_wall_s" in e for e in errs))

    def test_rejects_endurance_rtf_drift(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["endurance_100_wavs"]["weighted_cached_cuda_rtf"] = 0.1234
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("weighted_cached_cuda_rtf" in e for e in errs))

    def test_rejects_local_path_leak(self) -> None:
        bad_doc = self.doc + "\nFile: E:\\Kator\\tts.wav\n"
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("local filesystem path" in e for e in errs))

    def test_rejects_norm_row_drift(self) -> None:
        bad_doc = self.doc.replace("| `usd` | `$12.50` |", "| `usd` | `$99.99` |")
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("normalization row mismatch" in e for e in errs))


if __name__ == "__main__":
    unittest.main()
