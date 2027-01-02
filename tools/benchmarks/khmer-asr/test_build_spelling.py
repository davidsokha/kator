import re
import unittest

from build_spelling import FIGURES, number, plain, said


class TestBuildSpelling(unittest.TestCase):
    def test_numbers_are_said_in_khmer(self) -> None:
        self.assertEqual(number(0), "សូន្យ")
        self.assertEqual(number(18), "ដប់ប្រាំបី")
        self.assertEqual(number(2027), "ពីរពាន់ម្ភៃប្រាំពីរ")
        self.assertEqual(number(132_216), "មួយសែនបីម៉ឺនពីរពាន់ពីររយដប់ប្រាំមួយ")
        self.assertEqual(number(1_200_000), "មួយលានពីរសែន")

    def test_telephone_numbers_are_said_figure_by_figure(self) -> None:
        text = "លេខ ០១២ ថ្ងៃទី ១៨".translate(FIGURES)
        self.assertEqual(re.sub("[0-9]+", said, text), "លេខ សូន្យមួយពីរ ថ្ងៃទី ដប់ប្រាំបី")

    def test_wiki_markup_is_removed(self) -> None:
        text = "'''ភ្នំពេញ''' ជា[[រាជធានី|រដ្ឋធានី]]{{ref|{{a}}}}<ref>x</ref>[[File:a.jpg|thumb]]"
        self.assertEqual(plain(text).strip(), "ភ្នំពេញ ជារដ្ឋធានី")


if __name__ == "__main__":
    unittest.main()
