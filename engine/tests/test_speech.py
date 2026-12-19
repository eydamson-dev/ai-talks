"""Unit tests for speech text preparation."""

from __future__ import annotations

import unittest

from voice_talk.speech import (
    SpeechStream,
    clean_markdown,
    prepare_text,
    split_sentences,
    strip_inline,
)


class TestCleanMarkdown(unittest.TestCase):
    def test_removes_code_blocks_and_keeps_prose(self):
        text = (
            "Here is the plan.\n\n"
            "```ts\nconst x = 1\nconsole.log(x)\n```\n\n"
            "Then run **the migration** and check `result`.\n"
        )
        self.assertEqual(
            clean_markdown(text),
            "Here is the plan.\nThen run the migration and check result.",
        )

    def test_handles_links_headings_bullets_and_quotes(self):
        text = (
            "## Overview\n"
            "- First item with [a link](https://example.com/page)\n"
            "1. Second item\n"
            "> quoted **text**\n"
            "See https://example.com/x for more.\n"
        )
        self.assertEqual(
            clean_markdown(text),
            "Overview\nFirst item with a link\nSecond item\nquoted text\n"
            "See link for more.",
        )

    def test_keeps_snake_case_and_strips_emphasis(self):
        self.assertEqual(
            strip_inline("Set billing_enabled to *true* and __off__ for _this_."),
            "Set billing_enabled to true and off for this.",
        )

    def test_tables(self):
        text = "| Name | Value |\n| --- | --- |\n| A | 1 |\n"
        self.assertEqual(clean_markdown(text), "Name, Value\nA, 1")


class TestSplitSentences(unittest.TestCase):
    def test_basic(self):
        self.assertEqual(
            split_sentences("Hello world. How are you? Fine!"),
            ["Hello world.", "How are you?", "Fine!"],
        )

    def test_abbreviations_and_decimals(self):
        self.assertEqual(
            split_sentences("Use e.g. this tool. Version 1.2 is out. Dr. Smith agrees."),
            ["Use e.g. this tool.", "Version 1.2 is out.", "Dr. Smith agrees."],
        )

    def test_quotes_and_newlines(self):
        self.assertEqual(
            split_sentences('She said "hello." Then she left.\nNext line'),
            ['She said "hello."', "Then she left.", "Next line"],
        )

    def test_lowercase_after_period_not_split(self):
        self.assertEqual(
            split_sentences("See fig. 2 for details and i.e. the result."),
            ["See fig. 2 for details and i.e. the result."],
        )


class TestPrepareText(unittest.TestCase):
    def test_skips_non_speakable_and_splits_long(self):
        text = "---\n```json\n{\"a\": 1}\n```\n" + ("word " * 80) + "."
        chunks = prepare_text(text)
        self.assertTrue(chunks)
        self.assertTrue(all(len(c) <= 240 for c in chunks))
        self.assertEqual(" ".join(chunks), ("word " * 80).strip() + " .")

    def test_chunks_long_sentence(self):
        text = "First part is here, " + "middle words " * 30 + "and end."
        chunks = prepare_text(text)
        self.assertGreater(len(chunks), 1)
        self.assertEqual(" ".join(chunks), text)


class TestSpeechStream(unittest.TestCase):
    def _run(self, deltas: list[str]) -> list[str]:
        stream = SpeechStream()
        out: list[str] = []
        for d in deltas:
            out.extend(stream.feed(d))
        out.extend(stream.finish())
        return out

    def test_streaming_sentences_delayed_until_boundary(self):
        out = self._run(["Hello ", "world", ". ", "How ", "are", " you?"])
        self.assertEqual(out, ["Hello world.", "How are you?"])

    def test_sentence_emitted_before_stream_end(self):
        stream = SpeechStream()
        self.assertEqual(stream.feed("One sentence. "), ["One sentence."])
        self.assertEqual(stream.feed("Second "), [])
        self.assertEqual(stream.finish(), ["Second"])

    def test_skips_fenced_code_split_across_chunks(self):
        out = self._run([
            "Before code.\n",
            "``", "`python\n",
            "print('hi')\n",
            "``", "`\n",
            "After code.\n",
        ])
        self.assertEqual(out, ["Before code.", "After code."])

    def test_prose_without_newline_streams(self):
        stream = SpeechStream()
        self.assertEqual(stream.feed("The first sentence is here. "), ["The first sentence is here."])
        self.assertEqual(stream.feed("The second is still being written"), [])
        self.assertEqual(
            stream.finish(), ["The second is still being written"]
        )

    def test_inline_markdown_stripped(self):
        out = self._run(["Use ", "**bold**", " and `code`. ", "Then stop."])
        self.assertEqual(out, ["Use bold and code.", "Then stop."])

    def test_list_items_flushed_per_line(self):
        out = self._run(["- First item\n", "- Second item\n"])
        self.assertEqual(out, ["First item", "Second item"])

    def test_early_clause_break_speeds_first_audio(self):
        stream = SpeechStream()
        self.assertEqual(
            stream.feed("Let me check the solutions page, "),
            ["Let me check the solutions page,"],
        )
        self.assertEqual(
            stream.feed("and then I will show you. Next sentence."),
            ["and then I will show you."],
        )
        self.assertEqual(stream.finish(), ["Next sentence."])

    def test_long_run_on_text_breaks_at_sixteen_words(self):
        stream = SpeechStream()
        text = " ".join(f"word{i}" for i in range(1, 18)) + " "
        first = stream.feed(text)
        self.assertEqual(len(first), 1)
        self.assertEqual(len(first[0].split()), 16)
        stream.finish()

    def test_eager_stream_gives_a_short_first_phrase_once(self):
        stream = SpeechStream(eager=True)
        text = "I am writing that decision into the milestone report then opening the packages tab right now please."
        out = []
        for word in text.split(" "):
            out.extend(stream.feed(word + " "))
        out.extend(stream.finish())
        self.assertEqual(out[0], "I am writing that decision")
        self.assertEqual(" ".join(out), text)
        self.assertEqual(len(out), 2)

    def test_eager_stream_keeps_a_short_sentence_whole(self):
        stream = SpeechStream(eager=True)
        self.assertEqual(stream.feed("I found the cause of it. ") + stream.finish(), ["I found the cause of it."])

    def test_no_soft_break_inside_markdown_link(self):
        stream = SpeechStream()
        out = stream.feed("Check [the solutions page](https://example.com, x) now. ")
        self.assertEqual(out, ["Check the solutions page now."])


if __name__ == "__main__":
    unittest.main()
