"""Unit and negative tests for tools/benchmarks/separation/verify_separation.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from verify_separation import DEFAULT_METRICS, DEFAULT_README, verify


class VerifySeparationTests(unittest.TestCase):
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

    def test_rejects_invalid_or_missing_hdemucs_sha256(self) -> None:
        m = copy.deepcopy(self.metrics)
        for p in m["upstream_provenance"]:
            if p["id"] == "hdemucs":
                p["sha256"] = None
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("invalid or missing sha256 for hdemucs" in e for e in errs))

    def test_rejects_duplicate_fixture_id(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["runs"][0]["fixtures"][1]["id"] = m["runs"][0]["fixtures"][0]["id"]
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("duplicate fixture id" in e for e in errs))

    def test_rejects_rtf_mismatch(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["runs"][0]["fixtures"][0]["rtf_stereo"] = 0.9999
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("disagrees with elapsed_s/duration_s" in e for e in errs))

    def test_rejects_non_finite_metric(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["runs"][0]["fixtures"][0]["dialogue_si_sdr_db"] = float("nan")
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("non-finite numeric value" in e for e in errs))

    def test_rejects_local_path_in_readme(self) -> None:
        bad_readme = self.readme + "\nLocal file: E:\\Kator\\secret\\clip.wav\n"
        errs = self._run_with(self.metrics, bad_readme)
        self.assertTrue(any("local filesystem path" in e for e in errs))

    def test_rejects_out_of_range_stereo_corr(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["runs"][0]["fixtures"][0]["stereo_lr_corr"] = 1.15
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("stereo_lr_corr out of [-1, 1]" in e for e in errs))

    def test_rejects_readme_table_drift(self) -> None:
        bad_readme = self.readme.replace("| `dbs-tiger-dnr` | 3.92 |", "| `dbs-tiger-dnr` | 9.99 |")
        errs = self._run_with(self.metrics, bad_readme)
        self.assertTrue(any("README summary table row mismatch" in e for e in errs))

    def test_rejects_onnx_parity_drift_independent_of_order(self) -> None:
        m = copy.deepcopy(self.metrics)
        for r in m["runs"]:
            if r["model_key"] == "tiger-dnr-onnx":
                r["fixtures"].reverse()
                r["fixtures"][0]["dialogue_si_sdr_db"] = 1.00
        errs = self._run_with(m, self.readme)
        self.assertTrue(any("onnx parity" in e for e in errs))


if __name__ == "__main__":
    unittest.main()
