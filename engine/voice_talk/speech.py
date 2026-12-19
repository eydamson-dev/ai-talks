"""Text preparation for speech: markdown cleanup, sentence splitting, streaming filter."""

from __future__ import annotations

import re

_FENCE_RE = re.compile(r"^\s*(```|~~~)")
_TABLE_SEP_RE = re.compile(
    r"^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*\|?\s*$"
)
_HR_RE = re.compile(r"^\s*([-*_])(\s*\1){2,}\s*$")
_ABBREVIATIONS = {
    "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "vs", "etc", "e.g", "i.e",
    "no", "st", "mt", "fig", "eq", "dept", "approx", "inc", "ltd", "co",
    "corp", "u.s", "u.k", "a.m", "p.m",
}
_MAX_SENTENCE_LEN = 220


def strip_inline(text: str) -> str:
    """Remove inline Markdown and URLs, keeping the readable prose."""
    s = text
    s = re.sub(r"!\[([^\]]*)\]\([^)]+\)", r"\1", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = re.sub(r"https?://\S+", "link", s)
    s = re.sub(r"`([^`]*)`", r"\1", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = re.sub(r"\*\*(.+?)\*\*", r"\1", s)
    s = re.sub(r"__(.+?)__", r"\1", s)
    s = re.sub(r"~~(.+?)~~", r"\1", s)
    s = re.sub(r"(?<!\w)\*([^*\n]+?)\*(?!\w)", r"\1", s)
    s = re.sub(r"(?<!\w)_([^_\n]+?)_(?!\w)", r"\1", s)
    s = s.replace("**", "").replace("__", "").replace("`", "")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def clean_prose_line(line: str) -> str:
    """Clean one line of prose (not a code fence or code block line)."""
    if _TABLE_SEP_RE.match(line) or _HR_RE.match(line):
        return ""
    s = re.sub(r"^\s*(?:>\s?)+", "", line)
    s = re.sub(r"^\s{0,3}#{1,6}\s+", "", s)
    s = re.sub(r"^\s*[-*+]\s+", "", s)
    s = re.sub(r"^\s*\d+[.)]\s+", "", s)
    if "|" in s:
        cells = [cell.strip() for cell in s.strip().strip("|").split("|")]
        s = ", ".join(cell for cell in cells if cell)
    return strip_inline(s)


def clean_markdown(text: str) -> str:
    """Turn a complete Markdown reply into plain prose (code blocks removed)."""
    out: list[str] = []
    in_fence = False
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    for raw in text.split("\n"):
        if _FENCE_RE.match(raw):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        line = clean_prose_line(raw)
        if line:
            out.append(line)
    return "\n".join(out)


def _is_abbrev(text: str, dot_index: int) -> bool:
    m = re.search(r"([A-Za-z][A-Za-z.]*)$", text[:dot_index])
    if not m:
        return False
    raw = m.group(1)
    word = raw.lower().rstrip(".")
    if word in _ABBREVIATIONS:
        return True
    if re.fullmatch(r"(?:[a-z]\.)+[a-z]", raw.lower()):
        return True
    return False


def _take_sentences(text: str, flush: bool) -> tuple[list[str], str]:
    """Extract complete sentences from ``text``.

    Returns (sentences, remainder). Newlines are boundaries. A punctuation mark
    followed by whitespace ends a sentence unless it belongs to an abbreviation.
    """
    sentences: list[str] = []
    start = 0
    i = 0
    n = len(text)
    while i < n:
        c = text[i]
        if c == "\n":
            chunk = text[start:i].strip()
            if chunk:
                sentences.append(chunk)
            i += 1
            start = i
            continue
        if c in ".!?…":
            j = i + 1
            while j < n and text[j] in "\"'”’)]":
                j += 1
            if j < n and text[j].isspace():
                whitespace = text[j]
                k = j + 1
                saw_newline = whitespace == "\n"
                while k < n and text[k].isspace():
                    if text[k] == "\n":
                        saw_newline = True
                    k += 1
                if not saw_newline and _is_abbrev(text, i):
                    i += 1
                    continue
                chunk = text[start:j].strip()
                if chunk:
                    sentences.append(chunk)
                start = k
                i = k
                continue
            if j >= n:
                break
        i += 1
    if flush:
        tail = text[start:].strip()
        if tail:
            sentences.append(tail)
        return sentences, ""
    return sentences, text[start:]


def split_sentences(text: str) -> list[str]:
    """Split plain prose into sentences."""
    sentences, _ = _take_sentences(text, flush=True)
    return sentences


def chunk_long_sentence(sentence: str, max_len: int = _MAX_SENTENCE_LEN) -> list[str]:
    """Break a very long sentence into speakable chunks at natural pauses."""
    sentence = sentence.strip()
    if not sentence:
        return []
    if len(sentence) <= max_len:
        return [sentence]
    chunks: list[str] = []
    rest = sentence
    while len(rest) > max_len:
        window = rest[:max_len]
        cut = max(window.rfind(", "), window.rfind("; "), window.rfind(": "))
        if cut < 40:
            cut = window.rfind(" ")
        if cut < 40:
            cut = max_len - 1
        piece = rest[: cut + 1].strip()
        if not piece:
            piece = rest[:max_len].strip()
            cut = max_len - 1
        chunks.append(piece)
        rest = rest[cut + 1 :].strip()
    if rest:
        chunks.append(rest)
    return chunks


def _emit_cleaned(cleaned_line: str) -> list[str]:
    out: list[str] = []
    if not cleaned_line or not re.search(r"[A-Za-z0-9]", cleaned_line):
        return out
    for sentence in split_sentences(cleaned_line):
        if not re.search(r"[A-Za-z0-9]", sentence):
            continue
        out.extend(chunk_long_sentence(sentence))
    return out


def _speakable(raw_sentence: str) -> list[str]:
    line = clean_prose_line(raw_sentence)
    return _emit_cleaned(line)


def prepare_text(text: str) -> list[str]:
    """Full pipeline for a complete reply: markdown cleanup, sentences, chunks."""
    out: list[str] = []
    for line in clean_markdown(text).split("\n"):
        out.extend(_emit_cleaned(line))
    return out


def _markdown_balanced(prefix: str) -> bool:
    return (
        prefix.count("[") == prefix.count("]")
        and prefix.count("(") == prefix.count(")")
        and prefix.count("`") % 2 == 0
        and prefix.count("**") % 2 == 0
    )


def _soft_break(text: str) -> tuple[str, str] | None:
    """Return an early speakable chunk before the first sentence ends.

    This lets playback start on a first clause instead of waiting for a full
    sentence, while keeping Markdown constructs intact.
    """
    if not text.strip():
        return None
    for sep in (", ", "; ", ": "):
        idx = text.rfind(sep)
        if idx < 18:
            continue
        prefix = text[: idx + 1]
        if len(prefix.split()) < 4 or not _markdown_balanced(prefix):
            continue
        rest = text[idx + 2 :].lstrip()
        return prefix.strip(), rest
    words = text.split()
    if len(words) >= 16:
        spaces = 0
        for i, ch in enumerate(text):
            if ch == " ":
                spaces += 1
                if spaces == 16 and i >= 18 and _markdown_balanced(text[:i]):
                    return text[:i].strip(), text[i:].lstrip()
    return None


_PHRASE_STARTS = {
    "and", "but", "or", "so", "then", "to", "that", "because", "which", "while", "before",
    "after", "with", "from", "in", "into", "on", "at", "for", "when", "where", "if",
}


def _first_phrase(text: str) -> tuple[str, str] | None:
    """Split off the first few words, before a connecting word when there is one.

    Synthesis time grows with the text, so a short first chunk is heard much sooner.
    """
    words = list(re.finditer(r"\S+", text))
    if len(words) < 11:  # the last word may be unfinished, and a short rest sounds chopped
        return None
    cut = next((i for i in range(8, 3, -1) if words[i].group().lower() in _PHRASE_STARTS), 8)
    at = words[cut].start()
    if not _markdown_balanced(text[:at]):
        return None
    return text[:at].strip(), text[at:]


class SpeechStream:
    """Incremental Markdown-aware speech filter for streaming assistant text.

    Feed text deltas with :meth:`feed`; complete sentences are returned as soon
    as they are available. Fenced code blocks are skipped. Call :meth:`finish`
    at the end of the text block to flush the remaining sentence.
    """

    def __init__(self, eager: bool = False) -> None:
        self._eager = eager  # nothing is playing: get the first phrase out fast
        self._pending = ""
        self._line = ""
        self._line_state = "start"  # start | prose | fence | skip
        self._line_consumed = 0
        self._in_fence = False

    def _process_partial(self) -> list[str]:
        if self._line_state == "start":
            stripped = self._line.lstrip()
            if not stripped:
                return []
            if "```".startswith(stripped) or "~~~".startswith(stripped):
                return []
            if stripped.startswith("```") or stripped.startswith("~~~"):
                self._line_state = "fence"
                return []
            if self._in_fence:
                self._line_state = "skip"
                return []
            self._line_state = "prose"
        if self._line_state == "prose":
            chunk = self._line[self._line_consumed :]
            self._line_consumed = len(self._line)
            if not chunk:
                return []
            self._pending += chunk
            if any(c in ".!?…\n" for c in self._pending):
                sentences, self._pending = _take_sentences(self._pending, flush=False)
            else:
                sentences = []
            out: list[str] = []
            for sentence in sentences:
                out.extend(_speakable(sentence))
            if out:
                self._eager = False
            soft = _soft_break(self._pending)
            if soft is None and self._eager:
                soft = _first_phrase(self._pending)
            if soft is not None:
                first, self._pending = soft
                out.extend(_speakable(first))
                self._eager = False
            return out
        return []

    def _finish_line(self) -> list[str]:
        raw = self._line[:-1]
        state = self._line_state
        self._line = ""
        self._line_state = "start"
        self._line_consumed = 0
        out: list[str] = []
        if state == "start":
            stripped = raw.lstrip()
            if not stripped:
                return []
            if stripped.startswith("```") or stripped.startswith("~~~"):
                self._in_fence = not self._in_fence
                return []
            if self._in_fence:
                return []
            self._pending += raw
        elif state == "fence":
            self._in_fence = not self._in_fence
            return []
        elif state == "skip":
            return []
        elif state == "prose":
            self._pending += "\n"
        sentences, self._pending = _take_sentences(self._pending, flush=True)
        for sentence in sentences:
            out.extend(_speakable(sentence))
        return out

    def feed(self, delta: str) -> list[str]:
        out: list[str] = []
        for ch in delta:
            self._line += ch
            if ch == "\n":
                out.extend(self._finish_line())
            else:
                out.extend(self._process_partial())
        return out

    def finish(self) -> list[str]:
        out: list[str] = []
        if self._line:
            self._line += "\n"
            out.extend(self._finish_line())
        sentences, self._pending = _take_sentences(self._pending, flush=True)
        for sentence in sentences:
            out.extend(_speakable(sentence))
        self._pending = ""
        self._in_fence = False
        return out
