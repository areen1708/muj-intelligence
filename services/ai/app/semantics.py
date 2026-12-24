"""Topic assignment, question similarity and clustering.

Similarity is deliberately hybrid: embeddings alone call "Define cache memory" and "Calculate cache
lines" near-identical. The category rules therefore also require matching intent and, for numericals,
the same asked-for quantity. Thresholds were tuned on the `dev` half of tests/evaluation/pairs.json.
"""
from __future__ import annotations

import json
import math
import re
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from rapidfuzz import fuzz
from rapidfuzz.distance import Levenshtein

from .embed import embed
from .questions import classify
from .text import STOPWORDS, content, find_phrase, key, tokens

QUANTITIES = [[key(q) for q in g] for g in json.loads((Path(__file__).parent / "data" / "concepts.json").read_text())["quantities"]]
T = dict(paraphrase=.80, paraphrase_topic=.70, numeric=.60, method=.45, concept=.55, topic_semantic=.52, topic_low=.42)


# ───────────── topics ─────────────
def topic_hits(toks: list[str], topics: list[dict]) -> dict[str, list[tuple[int, int, str]]]:
    """Phrase hits per topic; a hit inside a longer hit of another topic is dropped
    ('associative mapping' inside 'set associative mapping')."""
    raw = []
    for t in topics:
        for p in {key(t["name"]), *(key(a) for a in t["aliases"])}:
            if len(p) < 2 or p in STOPWORDS:  # a name that is only "a" or "by" once normalised says nothing
                continue
            n = p.split()
            for s, e in find_phrase(toks, n, slop=0 if len(n) < 3 else 1):
                raw.append((s, e, t["id"], p))
    raw.sort(key=lambda h: h[0] - h[1])
    kept: list = []
    for h in raw:
        if not any(k[0] <= h[0] and h[1] <= k[1] and k[2] != h[2] and (k[1] - k[0]) > (h[1] - h[0]) for k in kept):
            kept.append(h)
    out = defaultdict(list)
    for s, e, tid, p in kept:
        out[tid].append((s, e, p))
    return out


def shared_modifier_hits(text: str, topics: list[dict]) -> set[str]:
    """'data and control hazards' / 'restoring and non-restoring division' mention both topics."""
    toks = tokens(text)
    found = set()
    for t in topics:
        n = key(t["name"]).split()
        if len(n) != 2:
            continue
        for i, w in enumerate(toks):
            if w == n[0] and i + 1 < len(toks) and toks[i + 1] in ("and", "or") and n[1] in toks[i + 2:i + 5]:
                found.add(t["id"])
    return found


def assign_topics(questions: list[dict], topics: list[dict]) -> list[dict]:
    """question -> [{topicId, confidence, method, isPrimary, weight}]"""
    if not topics:
        return [dict(id=q["id"], topics=[]) for q in questions]
    tv = embed([f"{t['name']}. {t.get('module') or ''}" for t in topics])
    qv = embed([_full(q) for q in questions])
    sims = qv @ tv.T
    parent = {t["id"]: t.get("parentId") for t in topics}
    direct = {t["id"]: set(t.get("prerequisites") or []) for t in topics}

    def ancestors(tid, seen=()):
        return set().union(*({p} | ancestors(p, (*seen, tid)) for p in direct.get(tid, ()) if p not in seen), set())

    out = []
    for qi, q in enumerate(questions):
        found: dict[str, dict] = {}
        main, ctx = topic_hits(tokens(q["text"]), topics), topic_hits(tokens(q.get("context") or ""), topics)
        for tid, hs in main.items():
            canonical = any(p == key(next(t["name"] for t in topics if t["id"] == tid)) for *_, p in hs)
            found[tid] = dict(topicId=tid, confidence=.97 if canonical else .92, method="PHRASE")
        for tid in shared_modifier_hits(q["text"], topics):
            found.setdefault(tid, dict(topicId=tid, confidence=.88, method="PHRASE"))
        if not found:
            for tid in ctx:
                found[tid] = dict(topicId=tid, confidence=.75, method="PHRASE")
        if not found:
            j = int(np.argmax(sims[qi])); s = float(sims[qi, j])
            if s >= T["topic_low"]:
                found[topics[j]["id"]] = dict(topicId=topics[j]["id"], confidence=round(min(.85, s), 3), method="SEMANTIC")
        # Most specific wins: a parent or prerequisite is usually just the setting ("... in an instruction
        # pipeline"). It stays only if the question asks about it directly ("What is virtual memory? Explain paging").
        broader = {parent[t] for t in found if parent.get(t)} | {p for t in found for p in ancestors(t)}
        if not re.search(r"\b(compare|differentiate|distinguish|difference)\b", q["text"], re.I):
            for p in broader & set(found):
                if len(found) > 1 and not _asked_directly(q["text"], next(t for t in topics if t["id"] == p)):
                    found.pop(p)
        res = sorted(found.values(), key=lambda f: -float(sims[qi, next(i for i, t in enumerate(topics) if t["id"] == f["topicId"])]) - f["confidence"])[:4]
        for i, f in enumerate(res):
            f["isPrimary"], f["weight"] = i == 0, round(1 / len(res), 4)
        out.append(dict(id=q["id"], topics=res))
    return out


ASK = {"using", "what is", "what are", "define", "explain", "describe", "discuss"}


def _asked_directly(text: str, topic: dict) -> bool:
    k = " " + key(text) + " "
    return any(f" {key(a)} {key(n)} " in k for a in ASK for n in [topic["name"], *topic["aliases"]])


def _full(q):
    return ((q.get("context") or "") + " " + q["text"]).strip()


# ───────────── similarity ─────────────
NUM = re.compile(r"[(]?[+\-−]?\d+(?:\.\d+)?[)]?")
UNIT = re.compile(r"\b(kb|mb|gb|kib|mib|gib|bytes?|bits?|ns|us|ms|sec|seconds?|hz|mhz|ghz|words?|stages?|lines?|instructions?)\b")


def template(text: str) -> str:
    """'32 KB cache' -> '# size cache': same problem with other values gives the same template."""
    t = NUM.sub(" # ", text.lower())
    t = re.sub(r"#\s*[- ]?\s*(kb|mb|gb|kib|mib|gib|bytes?)\b", "# size", t)
    return re.sub(r"\s+", " ", t).strip()


def quantity(text: str) -> str | None:
    """What a numerical asks for, canonicalised (cache lines == cache blocks)."""
    t = text.lower()
    m = None
    for m in re.finditer(r"\b(?:calculate|compute|find|determine|estimate|how many|what (?:is|will be))\b\s*(?:out\s*)?(?:the\s+)?(.{3,70}?)(?=\s+(?:for|of a|if|when|in a|in the|with|required)\b|[.?,]|$)", t):
        pass
    if not m:
        return None
    k = key(m.group(1))
    best = max(((len(q), g[0]) for g in QUANTITIES for q in g if f" {q} " in f" {k} "), default=None)
    return best[1] if best else k


INTENT = {"Theory": "explain", "Definition": "define", "Comparison": "compare", "Numerical": "solve", "Derivation": "derive", "Proof": "derive", "Programming": "program",
          "Diagram-based": "explain", "Algorithm": "algorithm", "Multiple Choice": "mcq", "Case Study": "explain"}
METHODS = re.compile(r"\b(fifo|lru|optimal page|fcfs|sjf|srtf|round robin|priority scheduling|sstf|c-?scan|(?<!c-)scan|look|first fit|best fit|worst fit|banker'?s|peterson'?s|dijkstra|kruskal|prim|bellman|floyd|huffman|kmp|knuth|rabin|0/1 knapsack|fractional knapsack|lcs|longest common|edit distance|matrix chain|stop[- ]and[- ]wait|go[- ]back[- ]n|selective repeat|minimax|alpha[- ]beta)\b")


GENERIC = {key(w) for w in "computer system concept working work technique method algorithm command term operation perform implement implementation design draw figure block two three four five any one various create construct give proof prove mean meaning programming program code language structure data scheme technique management given detail purpose need role importance answer solution solve apply follow scenario".split()}


def _ocr_equal(ka: str, kb: str) -> bool:
    """Same words, tolerating one-character OCR slips in long words only (so BFS never equals DFS)."""
    a, b = ka.split(), kb.split()
    return len(a) == len(b) and all(x == y or (min(len(x), len(y)) >= 6 and not (x + y).isdigit() and Levenshtein.distance(x, y) <= 1) for x, y in zip(a, b))


# Words that turn one topic into different questions. Two questions using different members never match.
CONTRAST = [{key(w) for w in g.split()} for g in ("prevention avoidance detection recovery", "internal external", "logical physical", "preemptive nonpreemptive", "forward backward", "distance link", "best worst average",
                                                  "binary counting", "contiguous linked indexed", "interior exterior", "connectionless connectionoriented", "hard soft", "short long medium", "waiting turnaround response")]


def _contrasts(ka: str, kb: str) -> bool:
    a, b = set(ka.split()), set(kb.split())
    return any((x := a & g) and (y := b & g) and not x & y for g in CONTRAST)


def _only_negated(k: str) -> set[str]:
    """Words that appear only as 'non X' in a normalised text."""
    w = k.split()
    neg = {b for a, b in zip(w, w[1:]) if a == "non"}
    return {n for n in neg if not any(x.startswith(n[:7]) and (i == 0 or w[i - 1] != "non") for i, x in enumerate(w))}


def compare(a: dict, b: dict, cos: float) -> dict | None:
    ta, tb = _full(a), _full(b)
    ka, kb = key(ta), key(tb)
    na, nb = NUM.findall(ta), NUM.findall(tb)
    typa, numa = classify(a["text"]); typb, numb = classify(b["text"])
    ia, ib = INTENT.get(typa, "explain"), INTENT.get(typb, "explain")
    ca, cb = set(content(ta)), set(content(tb))
    jac = len(ca & cb) / max(1, len(ca | cb))
    shared = set(a.get("topicIds") or []) & set(b.get("topicIds") or [])
    pa, pb = a.get("primaryTopicId"), b.get("primaryTopicId")
    same_primary = bool(pa and pa == pb)
    tmpl = fuzz.token_set_ratio(template(ta), template(tb)) / 100
    qa, qb = (quantity(a["text"]), quantity(b["text"])) if numa and numb else (None, None)
    same_q = bool(qa and qa == qb)
    meth = set(METHODS.findall(ta.lower())) & set(METHODS.findall(tb.lower()))
    comp = dict(cosine=round(cos, 3), tokenOverlap=round(jac, 3), template=round(tmpl, 3), intent=[ia, ib], quantity=[qa, qb], sharedTopics=len(shared))

    cat = None
    # One noun swapped inside an otherwise identical sentence ("overloading" -> "overriding") is a different
    # question, however close the embeddings are, unless both nouns are known names of the same topic.
    ea, eb = ca - cb - GENERIC, cb - ca - GENERIC
    swapped = 1 <= len(ea) <= 2 and 1 <= len(eb) <= 2 and jac >= .3 and not same_primary
    negated = _only_negated(ka) != _only_negated(kb) or _contrasts(ka, kb)   # preemptive vs non-preemptive, internal vs external
    # Nothing left once topic names and filler are removed: both sides simply ask about the topic itself.
    bare = same_primary and not ((ca ^ cb) - GENERIC - set(a.get("topicWords") or []) - set(b.get("topicWords") or []))
    asks_other = bool(qa and qb and qa != qb and not (set(qa.split()) <= set(qb.split()) or set(qb.split()) <= set(qa.split())))
    nmeth = set(METHODS.findall(ta.lower())) ^ set(METHODS.findall(tb.lower()))
    if ka == kb or (na == nb and _ocr_equal(ka, kb)):
        cat, score = "EXACT", 1.0
    elif numa and numb:
        if negated or asks_other or (nmeth and not meth):
            if (shared or cos >= .7) and cos >= T["concept"]:
                cat, score = "SAME_CONCEPT", .8 * cos
        elif (same_q and cos >= T["numeric"]) or (meth and (same_primary or not (pa or pb)) and cos >= T["numeric"]) or (not (qa and qb and qa != qb) and tmpl >= .92 and cos >= .85):
            cat, score = "NUMERIC_VARIANT", .5 * cos + .3 * tmpl + .2
            if na == nb and jac > .9: cat = "PARAPHRASE"
        elif same_primary and cos >= T["method"] and not (qa and qb and qa != qb):
            cat, score = "SAME_METHOD", .6 * cos + .2 * tmpl
        elif (shared or cos >= .7) and cos >= T["concept"]:
            cat, score = "SAME_CONCEPT", .8 * cos
    elif numa != numb:
        if shared and cos >= T["concept"]:
            cat, score = "SAME_CONCEPT", .8 * cos
    else:
        compatible = ia == ib or {ia, ib} == {"explain", "define"} or {ia, ib} == {"explain", "derive"} and cos > .88
        sa, sb = set(a.get("topicIds") or []), set(b.get("topicIds") or [])
        nested = bool(shared) and (sa <= sb or sb <= sa)
        known = bool(pa or pb)
        # On one topic there is usually only one thing to derive, compare or program.
        focused = ia == ib and ia in ("derive", "compare", "program")
        need = (.55 if focused else T["paraphrase_topic"]) if sa == sb and sa else T["paraphrase"] if nested or not known else 9
        if bare: need = .5
        if not known: need = .70 if focused or (not ea and not eb) else .75
        if not known and bool(ea) != bool(eb): need = 9   # "Explain paging" / "Explain demand paging": one side names something narrower
        if compatible and cos >= need and not swapped and not negated:
            cat, score = "PARAPHRASE", .75 * cos + .15 * jac + .1 * same_primary
        elif (shared or cos >= .7) and cos >= T["concept"]:
            cat, score = "SAME_CONCEPT", .8 * cos
    return dict(aId=a["id"], bId=b["id"], category=cat, score=round(float(min(1, score)), 4), components=comp) if cat else None


STRONG = {"EXACT", "PARAPHRASE", "NUMERIC_VARIANT"}


def similarities(questions: list[dict], topics: list[dict] = ()) -> tuple[list[dict], list[dict]]:
    if len(questions) < 2:
        return [], []
    names = {t["id"]: {w for n in [t["name"], t.get("module") or "", *t["aliases"]] for w in content(n)} for t in topics}
    questions = [{**q, "topicWords": set().union(*(names.get(t, set()) for t in q.get("topicIds") or []))} for q in questions]
    v = embed([_full(q) for q in questions])
    cos = v @ v.T
    pairs = []
    for i in range(len(questions)):
        # Embedding pre-filter keeps this near-linear in practice for large banks.
        for j in np.nonzero(cos[i, i + 1:] >= min(T["method"], T["concept"]))[0] + i + 1:
            if p := compare(questions[i], questions[int(j)], float(cos[i, j])):
                pairs.append(p)
    return pairs, _cluster(questions, pairs)


def _cluster(questions, pairs):
    """Average-link merging on strong pairs, so A~B~C chains cannot glue unlike questions together."""
    strong = {frozenset((p["aId"], p["bId"])): p for p in pairs if p["category"] in STRONG}
    cl = {q["id"]: [q["id"]] for q in questions}
    where = {q["id"]: q["id"] for q in questions}
    for p in sorted(strong.values(), key=lambda p: -p["score"]):
        a, b = where[p["aId"]], where[p["bId"]]
        if a == b:
            continue
        links = sum(frozenset((x, y)) in strong for x in cl[a] for y in cl[b])
        if links / (len(cl[a]) * len(cl[b])) >= .5:
            for x in cl[b]: where[x] = a
            cl[a] += cl.pop(b)
    by = {q["id"]: q for q in questions}
    out = []
    for ids in cl.values():
        if len(ids) < 2:
            continue
        sc = [strong[f]["score"] for i, x in enumerate(ids) for y in ids[i + 1:] if (f := frozenset((x, y))) in strong]
        cats = Counter(strong[f]["category"] for i, x in enumerate(ids) for y in ids[i + 1:] if (f := frozenset((x, y))) in strong)
        canon = max(ids, key=lambda i: (sum(strong[f]["score"] for y in ids if y != i and (f := frozenset((i, y))) in strong), -len(by[i]["text"])))
        top = cats.most_common(1)[0][0]
        out.append(dict(questionIds=ids, canonicalId=canon, label=by[canon]["text"][:160], confidence=round(sum(sc) / len(sc), 3),
                        pattern="Numerical template" if top == "NUMERIC_VARIANT" else "Exact repeat" if top == "EXACT" else "Reworded question"))
    return out


# ───────────── BM25 ─────────────
class BM25:
    def __init__(self, docs: list[list[str]], k1=1.4, b=.7):
        self.tf = [Counter(d) for d in docs]; self.len = [len(d) for d in docs]; self.avg = sum(self.len) / max(1, len(docs)) or 1
        df = Counter(w for d in self.tf for w in d); n = len(docs)
        self.idf = {w: math.log(1 + (n - c + .5) / (c + .5)) for w, c in df.items()}; self.k1, self.b = k1, b

    def scores(self, q: list[str]) -> np.ndarray:
        return np.array([sum(self.idf.get(w, 0) * tf[w] * (self.k1 + 1) / (tf[w] + self.k1 * (1 - self.b + self.b * l / self.avg)) for w in set(q) if w in tf)
                         for tf, l in zip(self.tf, self.len)])
