"""Unit and negative tests for tools/benchmarks/speech/verify_native_speech.py."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from verify_native_speech import DEFAULT_DOC, DEFAULT_METRICS, verify


class VerifyNativeSpeechTests(unittest.TestCase):
    def setUp(self) -> None:
        self.metrics = json.loads(DEFAULT_METRICS.read_text(encoding="utf-8"))
        self.doc = DEFAULT_DOC.read_text(encoding="utf-8")

    def _run_with(self, metrics_obj: dict, doc_text: str) -> list[str]:
        with tempfile.TemporaryDirectory() as td:
            mp = Path(td) / "phase3-metrics.json"
            dp = Path(td) / "README.md"
            mp.write_text(json.dumps(metrics_obj, allow_nan=True), encoding="utf-8")
            dp.write_text(doc_text, encoding="utf-8")
            return verify(mp, dp)

    def test_repo_artifacts_pass(self) -> None:
        self.assertEqual(verify(), [])

    def test_rejects_bad_sha256(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["pinned_toolchain_and_artifacts"]["sensevoice_model_sha256"] = "bad"
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("invalid pinned sensevoice_model_sha256" in e for e in errs))

    def test_rejects_dishonest_median_p95_pass_claim(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["whisper_cuda_independent_timestamp_accuracy"][0]["meets_150ms_median_300ms_p95_target"] = True
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("meets_150ms_median_300ms_p95_target" in e for e in errs))

    def test_rejects_incomplete_asr_subset(self) -> None:
        m = copy.deepcopy(self.metrics)
        m["sensevoice_25x3_fleurs"]["zh"]["clips"] = 5
        errs = self._run_with(m, self.doc)
        self.assertTrue(any("expected 25 clips" in e for e in errs))

    def test_rejects_local_path_leak(self) -> None:
        bad_doc = self.doc + "\nPath: E:\\Kator\\speech.exe\n"
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("local filesystem path" in e for e in errs))

    def test_rejects_diar_doc_row_drift(self) -> None:
        bad_doc = self.doc.replace("| `zh_drama_3spk` | 43.2 |", "| `zh_drama_3spk` | 99.9 |")
        errs = self._run_with(self.metrics, bad_doc)
        self.assertTrue(any("doc diarization row mismatch" in e for e in errs))


if __name__ == "__main__":
    unittest.main()
