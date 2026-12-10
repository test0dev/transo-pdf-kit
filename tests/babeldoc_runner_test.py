"""Run with the BabelDOC virtualenv: python tests/babeldoc_runner_test.py."""
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from babeldoc_runner import OpenAITranslator, TransoTranslator


class EmptyResponseTest(unittest.TestCase):
    def test_recovers_only_empty_entries_and_never_stores_an_empty_reply(self):
        records = {"old": "", "good": "已有译文"}
        cache = MagicMock()
        cache.get.side_effect = records.get
        cache.set.side_effect = records.__setitem__
        with patch("babeldoc.translator.translator.TranslationCache", return_value=cache), \
             patch.object(OpenAITranslator, "do_llm_translate", side_effect=["", "恢复的译文", "", ""]) as provider:
            translator = TransoTranslator("en", "zh", "deepseek-flash", api_key="test")
            self.assertEqual(translator.llm_translate("good"), "已有译文")
            self.assertIsNone(translator.do_llm_translate(None))
            provider.assert_not_called()
            self.assertEqual(translator.llm_translate("old"), "恢复的译文")
            self.assertEqual(translator.llm_translate("old"), "恢复的译文")
            self.assertEqual(provider.call_count, 2)
            with self.assertRaisesRegex(ValueError, "empty content"):
                translator.llm_translate("new")
            self.assertNotIn("new", records)


if __name__ == "__main__":
    unittest.main()
