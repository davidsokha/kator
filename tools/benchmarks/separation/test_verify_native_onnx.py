"""Unit and negative tests for tools/benchmarks/separation/verify_native_onnx.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from verify_native_onnx import DEFAULT_DOC, DEFAULT_METRICS, verify


class VerifyNativeOnnxTests(unittest.TestCase):
    def setUp(self) -> None:
        self.metrics = json.loads(DEFAULT_METRICS.read_text(encoding="utf-8"))
        self.doc = DEFAULT_DOC.read_text(encoding="utf-8")

    def _run_with(self, metrics_obj: dict, doc_text: str) -> list[str]:
        with tempfile.TemporaryDirectory() as td:
            mp = Path(td) / "native-onnx-metrics.json"
            dp = Path(td) / "native-onnx-spike.md"
            mp.write_text(json.dumps(metrics_obj, allow_nan=True), encoding="utf-8")
            dp.write_text(doc_text, encoding="utf-8")
            return verify(mp, dp)

    def test_repo_artifacts_pass(self) -> None:
        self.assertEqual(verify(), [])

    def test_rejects_bad_onnx_sha256(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["models"][0]["exported_onnx"]["sha256"] = "bad"
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("invalid sha256" in e for e in errs))

    def test_rejects_mib_size_mismatch(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["models"][0]["exported_onnx"]["size_mib"] = 123.45
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("size_mib=" in e for e in errs))

    def test_rejects_premature_rust_worker_claim(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["selection"]["rust_worker_validated"] = True
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("rust_worker_validated" in e for e in errs))

    def test_rejects_doc_row_drift(self) -> None:
        bad_doc = self.doc.replace("| `drama_zh_stereo` | 19.16 |", "| `drama_zh_stereo` | 99.99 |")
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("fixture row mismatch" in e for e in errs))

    def test_rejects_local_path_leak(self) -> None:
        bad_doc = self.doc + "\nFile: E:\\Kator\\secret.onnx\n"
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("local filesystem path" in e for e in errs))


if __name__ == "__main__":
    unittest.main()
