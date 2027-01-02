"""Count how Khmer is spelled, for the Krama worker's spelling model.

Reads a Khmer Wikipedia article dump and writes krama-rs/data/khmer-clusters.klm: how likely each
syllable cluster is after the three before it. Only these statistics are kept, no text. Needs
numpy; nothing is downloaded. Takes about a minute and 1 GB of memory.

    python3 build_spelling.py kmwiki-latest-pages-articles.xml.bz2 vocab.json khmer-clusters.klm

vocab.json is the one in the pinned Krama release. The dump used, its digest and the measurements
are in docs/research/khmer-asr/krama-preview.md.
"""

import bz2
import html
import json
import re
import sys

import numpy as np

ORDER = 4
# Longer groups seen fewer times than this are left out (pairs, threes, fours).
KEEP_FROM = [2, 3, 4]
UNKNOWN, START = 1, 2
BITS = np.uint64(12)
# Log chances are stored as whole steps of 1/12.
QUANTUM = 12

CLUSTER = re.compile("[\u1780-\u17b3](?:\u17d2[\u1780-\u17a2])*[\u17b6-\u17d1\u17d3\u17dd]*|\u17d7")
KHMER = re.compile("[\u1780-\u17d3\u17d7\u17dd\u200b-\u200d 0-9]+")
ENDS = re.compile("[\n។៕៖!?()«»“”\"|*#=;:,.A-Za-z]+")
FIGURES = str.maketrans("០១២៣៤៥៦៧៨៩", "0123456789")
DIGITS = "សូន្យ មួយ ពីរ បី បួន ប្រាំ ប្រាំមួយ ប្រាំពីរ ប្រាំបី ប្រាំបួន".split()
TENS = "ដប់ ម្ភៃ សាមសិប សែសិប ហាសិប ហុកសិប ចិតសិប ប៉ែតសិប កៅសិប".split()
UNITS = [(10**5, "សែន"), (10**4, "ម៉ឺន"), (1000, "ពាន់"), (100, "រយ")]
MEDIA = re.compile(
    r"\[\[(?:File|Image|Category|ឯកសារ|រូបភាព|ចំណាត់ថ្នាក់ក្រុម)[^\]]*\]\]", re.IGNORECASE
)


def plain(text):
    """Article text without wiki markup."""
    text = re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)
    text = re.sub(r"<ref[^>]*/>", "", text)
    text = re.sub(r"<ref.*?</ref>", "", text, flags=re.DOTALL)
    for _ in range(4):  # templates and tables stand inside each other
        text = re.sub(r"\{\{[^{}]*\}\}|\{\|[^{}]*\|\}", "\n", text, flags=re.DOTALL)
    text = MEDIA.sub("", text)
    text = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", text)
    text = re.sub(r"\[https?:\S+ ?([^\]]*)\]", r"\1", text)
    return re.sub(r"<[^>]+>|'{2,}", "", text)


def articles(path):
    namespace, inside, lines = None, False, []
    with bz2.open(path, "rt", encoding="utf8") as dump:
        for line in dump:
            if "<ns>" in line:
                namespace = line.strip()[4:-5]
            if "<text" in line:
                inside, lines = True, []
                line = line[line.index(">") + 1 :]
            if inside:
                lines.append(line)
            if "</text>" in line:
                inside = False
                if namespace == "0":
                    yield plain(html.unescape("".join(lines).replace("</text>", "")))


def number(value):
    """A number as it is said: 2027 is two thousand, twenty, seven."""
    if value >= 10**6:
        rest = value % 10**6
        return number(value // 10**6) + "លាន" + (number(rest) if rest else "")
    words = ""
    for unit, name in UNITS:
        if value >= unit:
            words += DIGITS[value // unit] + name
            value %= unit
    if value >= 10:
        words += TENS[value // 10 - 1]
        value %= 10
    return words + DIGITS[value] if value or not words else words


def said(figures):
    figures = figures.group()
    if figures[0] == "0" or len(figures) > 9:
        return spell(figures)
    return number(int(figures))


def spell(figures):
    """Figure by figure, the way telephone numbers are said."""
    return "".join(DIGITS[int(figure)] for figure in figures)


def phrases(path):
    """Runs of Khmer letters, spelled the way Krama's vocabulary spells them.

    Encyclopedias write numbers in figures, and people say them, so they become words. Longer ones
    are also spelled out once: nothing else in the text shows that any figure can follow another.
    """
    for article in articles(path):
        article = re.sub(r"(?<=\d)[.,](?=\d{3}(?!\d))", "", article.translate(FIGURES))
        for part in ENDS.split(article):
            for run in KHMER.findall(part):
                run = re.sub("[\u200b-\u200d ]", "", run)
                if len(re.sub("[0-9]", "", run)) < 8:
                    continue
                yield from (spell(figures) for figures in re.findall("[0-9]{4,}", run))
                run = re.sub("[0-9]+", said, run)
                run = run.replace("ឲ្យ", "ឱ្យ").replace("\u17d2\u178a", "\u17d2\u178f")
                yield re.sub("(\u17d2\u179a)(\u17d2[\u1780-\u17a2])", r"\2\1", run)


def encode(path, ids):
    known = {}

    def tokens(cluster):
        found, i = [], 0
        while i < len(cluster):
            for j in range(len(cluster), i, -1):
                if cluster[i:j] in ids:
                    found.append(ids[cluster[i:j]])
                    i = j
                    break
            else:
                found.append(UNKNOWN)
                i += 1
        return found

    out = []
    for phrase in phrases(path):
        out.append(START)
        for cluster in CLUSTER.findall(phrase):
            if cluster not in known:
                known[cluster] = tokens(cluster)
            out.extend(known[cluster])
    return np.array(out, dtype=np.uint64)


def count_groups(text, size):
    """Every group of `size` syllables as one number, newest syllable in the low bits."""
    length = len(text) - size + 1
    keys, whole = np.zeros(length, dtype=np.uint64), np.ones(length, bool)
    for j in range(size):
        token = text[j : length + j]
        keys = (keys << BITS) | token
        if j > 0:
            whole &= token != START
        whole &= token != UNKNOWN
    return np.unique(keys[whole], return_counts=True)


def tail(size):
    return np.uint64((1 << (12 * size)) - 1)


def estimate(groups, vocab_size):
    """Interpolated Kneser-Ney: (keys, chance, back-off weight) for each group length."""
    result = []
    for size in range(1, ORDER + 1):
        keys, seen = groups[size - 1]
        seen = seen.astype(np.float64)
        count = seen
        if size < ORDER:
            # In how many different places the group occurs, not how often.
            inner, places = np.unique(groups[size][0] & tail(size), return_counts=True)
            variety = np.zeros(len(keys))
            variety[np.searchsorted(keys, inner)] = places
            count = np.where((keys >> np.uint64(12 * (size - 1))) == START, seen, variety)
        if size == 1:
            syllable = keys != START
            chance = np.where(syllable, count / count[syllable].sum(), 0)
            chance = 0.999 * chance + 0.001 / vocab_size
        else:
            once, twice = (count == 1).sum(), (count == 2).sum()
            discount = once / (once + 2 * twice)
            contexts, first = np.unique(keys >> BITS, return_index=True)
            total = np.maximum(np.add.reduceat(count, first), 1e-9)
            kinds = np.add.reduceat((count > 0).astype(float), first)
            weight = np.where(total > 1e-9, discount * kinds / total, 1.0)
            at = np.repeat(np.arange(len(contexts)), np.diff(np.append(first, len(keys))))
            shorter = result[-1]
            inner = np.searchsorted(shorter["keys"], keys & tail(size - 1))
            chance = np.maximum(count - discount, 0) / total[at]
            chance = chance + weight[at] * shorter["chance"][inner]
            place = np.searchsorted(shorter["keys"], contexts)
            shorter["back_off"][place] = np.maximum(weight, 1e-6)
        result.append(
            {"keys": keys, "chance": chance, "back_off": np.ones(len(keys)), "seen": seen}
        )
    return result


def prune(model):
    for size in range(ORDER, 1, -1):
        group = model[size - 1]
        kept = group["seen"] >= KEEP_FROM[size - 2]
        if size < ORDER:  # the start of every longer group stays
            kept |= np.isin(group["keys"], model[size]["keys"] >> BITS)
        model[size - 1] = {name: values[kept] for name, values in group.items()}
    return model


def varints(numbers):
    length = np.ones(len(numbers), int)
    for i in range(1, 9):
        length += (numbers >> np.uint64(7 * i)) > 0
    start = np.cumsum(length) - length
    out = np.zeros(int(length.sum()), np.uint8)
    for i in range(int(length.max())):
        here = length > i
        low = ((numbers[here] >> np.uint64(7 * i)) & np.uint64(127)).astype(np.uint8)
        out[start[here] + i] = low | np.where(length[here] > i + 1, 128, 0).astype(np.uint8)
    return out.tobytes()


def steps(chance):
    log = np.log(chance).astype(np.float32)
    return np.clip(np.round(-log * QUANTUM), 0, 255).astype(np.uint8).tobytes()


def pack(model):
    out = bytearray(b"KLM1" + bytes([ORDER]))
    for size, group in enumerate(model, 1):
        out += len(group["keys"]).to_bytes(4, "little")
        out += varints(np.diff(group["keys"], prepend=np.uint64(0)))
        out += steps(group["chance"])
        if size < ORDER:
            out += steps(group["back_off"])
    return bytes(out)


def main():
    dump, vocab, output = sys.argv[1:]
    with open(vocab, encoding="utf8") as file:
        names = json.load(file)["tokens"]
    text = encode(dump, {name: i for i, name in enumerate(names)})
    groups = [count_groups(text, size) for size in range(1, ORDER + 1)]
    model = prune(estimate(groups, len(names)))
    with open(output, "wb") as file:
        file.write(pack(model))
    print("syllables", len(text), "groups", [len(group["keys"]) for group in model])


if __name__ == "__main__":
    main()
