"""Shared text normalisation. `key()` is the canonical form used for topic names and aliases."""
from __future__ import annotations

import re

STOPWORDS = set("a an the of in on for to and or with by is are be as at its it this that from into using use used how what which any each show explain describe "
                "discuss define state write give find calculate compute determine derive compare differentiate between suitable example examples neat diagram help "
                "following various different types type all steps step".split())
SPELL = {"organization": "organisation", "organized": "organised", "lookahead": "look ahead", "centre": "center", "analyze": "analyse", "makeup": "make up", "coloring": "colouring", "color": "colour", "i/o": "io"}
STAR = re.compile(r"(?<![\w*])(ao?)[*®](?![\w(])")  # A* and AO* search; without this "A*" would be the article "a" and match every sentence (OCR reads "A®")
WORD = re.compile(r"[a-z0-9]+")
KEEP_S = {"bus", "address", "access", "process", "virus", "basis", "analysis", "class", "less", "loss", "miss", "classless", "stress", "status", "axis", "synopsis", "hypothesis", "bias", "gas", "booth"}


def stem(w: str) -> str:
    """Tiny, predictable stemmer: plurals and mapped/mapping style endings only."""
    if w in KEEP_S or len(w) < 4 or w.isdigit():
        return w
    if w.endswith("ies") and len(w) > 4: w = w[:-3] + "y"
    elif w.endswith(("sses", "shes", "ches", "xes")): w = w[:-2]
    elif w.endswith("s") and not w.endswith(("ss", "us", "is")): w = w[:-1]
    for suf in ("ing", "ed"):
        if w.endswith(suf) and len(w) - len(suf) >= 3:
            b = w[:-len(suf)]
            if len(b) > 3 and b[-1] == b[-2] and b[-1] not in "ls":
                b = b[:-1]
            return b.rstrip("e") if len(b) > 3 else b
    return w.rstrip("e") if len(w) > 5 else w


def tokens(s: str) -> list[str]:
    s = s.lower().replace("’", "'").replace("i/o", "io")
    s = STAR.sub(r"\1star", s)
    s = re.sub(r"'s\b", "", s).replace("'", "")
    for a, b in SPELL.items():
        s = s.replace(a, b)
    return [stem(w) for w in WORD.findall(s)]


def key(s: str) -> str:
    return " ".join(tokens(s))


def content(s: str) -> list[str]:
    stop = {stem(w) for w in STOPWORDS}
    return [t for t in tokens(s) if t not in stop]


def find_phrase(hay: list[str], needle: list[str], slop: int = 0) -> list[tuple[int, int]]:
    """All (start, end) token ranges where `needle` occurs in order, allowing `slop` extra words in total."""
    out, n = [], len(needle)
    if not n:
        return out
    for i, t in enumerate(hay):
        if t != needle[0]:
            continue
        j, k, extra = i + 1, 1, 0
        while k < n and j < len(hay) and extra <= slop:
            if hay[j] == needle[k]: k += 1
            else: extra += 1
            j += 1
        if k == n and extra <= slop:
            out.append((i, j))
    return out
