"""Unit and negative tests for tools/benchmarks/ocr/verify_rust_ocr.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from verify_rust_ocr import DEFAULT_DOC, DEFAULT_METRICS, verify


class VerifyRustOcrTests(unittest.TestCase):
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

    def test_rejects_bad_det_sha256(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["pinned_toolchain_and_crates"]["det_model_sha256"] = "not-a-sha"
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("invalid pinned det_model_sha256" in e for e in errs))

    def test_rejects_vram_usage(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["corpus_summary"]["device_vram_mib"] = 256
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("0 MiB GPU VRAM" in e for e in errs))

    def test_rejects_local_path_leak(self) -> None:
        bad_doc = self.doc + "\nPath: E:\\Kator\\ocr.exe\n"
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("local filesystem path" in e for e in errs))

    def test_rejects_doc_row_drift(self) -> None:
        bad_doc = self.doc.replace("| `vid01_portrait_drama` | 18.0 |", "| `vid01_portrait_drama` | 99.9 |")
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("doc video row mismatch" in e for e in errs))


if __name__ == "__main__":
    unittest.main()
