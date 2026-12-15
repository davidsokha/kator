"""Unit and negative tests for tools/benchmarks/diarization/verify_diarization.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from verify_diarization import DEFAULT_METRICS, DEFAULT_README, verify


class VerifyDiarizationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.metrics = json.loads(DEFAULT_METRICS.read_text(encoding="utf-8"))
        self.readme = DEFAULT_README.read_text(encoding="utf-8")

    def _run_with(self, metrics_obj: dict, readme_text: str) -> list[str]:
        with tempfile.TemporaryDirectory() as td:
            mp = Path(td) / "metrics.json"
            rp = Path(td) / "README.md"
            mp.write_text(json.dumps(metrics_obj, allow_nan=True), encoding="utf-8")
            rp.write_text(readme_text, encoding="utf-8")
            return verify(mp, rp)

    def test_repo_artifacts_pass(self) -> None:
        self.assertEqual(verify(), [])

    def test_rejects_bad_sha256(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["upstream_provenance"][0]["sha256"] = "short"
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("invalid sha256" in e for e in errs))

    def test_rejects_der_sum_violation(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["pipelines"][0]["runs"][0]["collar_025"]["der_pct"] = 99.99
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("!= M+FA+C=" in e for e in errs))

    def test_rejects_aggregate_summary_drift(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["pipelines"][0]["mean_zke_mixed_der_pct"] = 12.34
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("aggregate mean_zke_mixed_der_pct=" in e for e in errs))

    def test_rejects_all_speaker_count_drift(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["pipelines"][0]["all_exact_speaker_count"] = 8
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("aggregate all_exact_speaker_count=" in e for e in errs))

    def test_rejects_rtf_mismatch(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["pipelines"][0]["runs"][0]["rtf_cpu"] = 0.9999
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("disagrees with" in e for e in errs))

    def test_rejects_local_path_leak(self) -> None:
        bad_readme = self.readme + "\nPath: E:\\Kator\\diar.wav\n"
        errs = self._run_with(self.metrics, bad_readme)
        self.assertTrue(any("local filesystem path" in e for e in errs))

    def test_rejects_readme_row_drift(self) -> None:
        bad_readme = self.readme.replace("| `pyannote3_int8+campplus` | 28.44 |", "| `pyannote3_int8+campplus` | 99.99 |")
        errs = self._run_with(self.metrics, bad_readme)
        self.assertTrue(any("README summary row mismatch" in e for e in errs))


if __name__ == "__main__":
    unittest.main()
