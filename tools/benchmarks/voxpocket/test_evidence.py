"""Offline failure tests using only the sanitized research evidence."""

import unittest

import evidence


class EvidenceTest(unittest.TestCase):
    def setUp(self):
        self.data = evidence.read(evidence.EVIDENCE / "metrics.json")
        self.cell = self.data["cells"]["Q8_0-5-cuda"]

    def test_weighted_rtf_and_fixed_denominator(self):
        baseline = evidence.compute(self.data)
        for cue in ("01", "10b"):
            row = self.cell["rows"][cue]
            row["wall"] *= 10
            row["rtf"] *= 10
        self.assertEqual(evidence.compute(self.data), baseline)
        candidate = next(row for row in baseline if row["label"] == "Q8_0-5-cuda")
        self.assertEqual(candidate["rtf"], "0.698")
        self.assertEqual(candidate["cer"], "22.1111")

    def test_missing_stress_cue(self):
        del self.cell["rows"]["12"]
        with self.assertRaises(ValueError):
            evidence.compute(self.data)

    def test_inconsistent_rtf(self):
        self.cell["rows"]["03"]["wall"] += 1
        with self.assertRaises(ValueError):
            evidence.compute(self.data)

    def test_unexpected_private_field(self):
        self.data["asr"]["f16"]["02"]["text"] = "excluded"
        with self.assertRaises(ValueError):
            evidence.compute(self.data)

    def test_wrong_denominator(self):
        self.data["asr"]["f16"]["12"]["chars"] -= 1
        with self.assertRaises(ValueError):
            evidence.compute(self.data)

    def test_missing_exit(self):
        self.cell["server_exited"] = False
        with self.assertRaises(ValueError):
            evidence.compute(self.data)
