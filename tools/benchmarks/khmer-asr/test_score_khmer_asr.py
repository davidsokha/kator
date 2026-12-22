import unittest

from score_khmer_asr import (
    compute_cer,
    count_broken_khmer_graphemes,
    evaluate_sample,
)


class TestScoreKhmerAsr(unittest.TestCase):
    def test_space_normalized_cer_ignores_khmer_word_spaces_and_zwsp(self) -> None:
        res = compute_cer("ថ្ងៃនេះយើងនឹងមកនិយាយអំពី", "ថ្ងៃនេះ យើង\u200bនឹងមក និយាយអំពី")
        self.assertEqual(res["edits"], 0)
        self.assertEqual(res["cer_pct"], 0.0)

        raw = compute_cer("ថ្ងៃនេះយើងនឹងមកនិយាយអំពី", "ថ្ងៃនេះ យើង នឹងមក និយាយអំពី", strip_spaces=False)
        self.assertGreater(raw["edits"], 0)

    def test_broken_khmer_grapheme_detection(self) -> None:
        self.assertEqual(count_broken_khmer_graphemes("ស្រី ខ្ញុំ ព្រះនាង"), 0)
        self.assertGreater(count_broken_khmer_graphemes("\u17d2ក"), 0)
        self.assertGreater(count_broken_khmer_graphemes("ក\u17d2"), 0)
        self.assertGreater(count_broken_khmer_graphemes("ក\n\u17d2រ"), 0)
        self.assertGreater(count_broken_khmer_graphemes("ក \u17b6"), 0)

    def test_evaluate_sample_checks_targets_and_marks_unavailable_honestly(self) -> None:
        report = evaluate_sample(
            {
                "id": "clean-01",
                "category": "clean_narration",
                "audio_duration_seconds": 10.0,
                "processing_seconds": 2.0,
                "device": "gpu",
                "silence_intervals": [{"start_ms": 6000, "end_ms": 8000}],
                "reference_cues": [
                    {"start_ms": 0, "end_ms": 3000, "text": "សួស្តីព្រះនាងទាំងបីអង្គ"},
                ],
                "hypothesis_cues": [
                    {"start_ms": 100, "end_ms": 3050, "text": "សួស្តី ព្រះនាងទាំងបីអង្គ"},
                    {"start_ms": 6500, "end_ms": 7500, "text": "អរគុណ"},
                ],
            }
        )
        # The 5 hallucinated chars ("អរគុណ") during silence inflate overall CER (5 / 23 = 21.74%)
        self.assertEqual(report["cer_space_normalized"]["edits"], 5)
        self.assertEqual(report["cer_space_normalized"]["cer_pct"], 21.74)
        self.assertEqual(report["boundaries"]["median_boundary_error_ms"], 75.0)
        self.assertEqual(report["silence_hallucinations"], 1)
        self.assertEqual(report["rtf"], 0.2)
        self.assertIsNone(report["manual_correction_min_per_min"])
        self.assertEqual(report["target_checks"]["cer"], "failed")
        self.assertEqual(report["target_checks"]["median_boundary_error"], "passed")
        self.assertEqual(report["target_checks"]["rtf"], "passed")
        self.assertEqual(report["target_checks"]["correction_effort"], "unavailable")
        self.assertEqual(report["target_checks"]["broken_graphemes"], "passed")
        self.assertEqual(report["target_checks"]["silence_hallucinations"], "failed")

    def test_clean_sample_passes_when_no_hallucinations_present(self) -> None:
        report = evaluate_sample(
            {
                "id": "clean-02",
                "category": "clean_narration",
                "audio_duration_seconds": 10.0,
                "processing_seconds": 2.0,
                "device": "gpu",
                "silence_intervals": [{"start_ms": 6000, "end_ms": 8000}],
                "reference_cues": [
                    {"start_ms": 0, "end_ms": 3000, "text": "សួស្តីព្រះនាងទាំងបីអង្គ"},
                ],
                "hypothesis_cues": [
                    {"start_ms": 100, "end_ms": 3050, "text": "សួស្តី ព្រះនាងទាំងបីអង្គ"},
                ],
            }
        )
        self.assertEqual(report["cer_space_normalized"]["cer_pct"], 0.0)
        self.assertEqual(report["target_checks"]["cer"], "passed")
        self.assertEqual(report["target_checks"]["silence_hallucinations"], "passed")


if __name__ == "__main__":
    unittest.main()
