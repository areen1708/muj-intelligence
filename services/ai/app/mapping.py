"""Question -> slide mapping and phrase-level annotation of lecture pages.

An annotation is only produced where the topic phrase is really present in the extracted words, so a
position can never be invented. Passing mentions are downgraded: see `_phrase_kind`.
"""
from __future__ import annotations

import re
from collections import defaultdict

import numpy as np

from .embed import embed
from .semantics import BM25, _full, topic_hits
from .text import content, key, tokens

W = dict(cos=.45, bm25=.2, title=.35)


def _page_text(p):
    return f"{p['title'] or ''}. {p['text']} {p.get('notes') or ''}"


def is_outline(p) -> bool:
    """A chapter's opening list names topics without explaining any, so it is never the page to study."""
    body = [len(b["text"].split()) for b in p["blocks"] if b["kind"] not in ("title", "heading", "image") and b["text"].strip()]
    return bool(re.match(r"\s*((chapter|unit|module|lecture)\s*\d+\s*[:.\-–]|outline\b|contents\b|agenda\b|(chapter )?objectives\b)", p["title"] or "", re.I)) and (not body or sorted(body)[len(body) // 2] <= 6)


def map_document(pages: list[dict], topics: list[dict], questions: list[dict]) -> dict:
    """pages: [{id, number, title, text, notes, blocks:[{id, kind, text, words, bbox}]}]"""
    usable = [p for p in pages if p["blocks"]]
    if not usable or not topics:
        return dict(annotations=[], pageTopics=[], questionPages=[])
    pv = embed([_page_text(p)[:1500] for p in usable])
    tv = embed([f"{t['name']}. {t.get('module') or ''}" for t in topics])
    pt = pv @ tv.T
    tindex = {t["id"]: i for i, t in enumerate(topics)}
    title_hits = [set(topic_hits(tokens(p["title"] or ""), topics)) for p in usable]
    # Direct containment only: a title like "Tag bits in a direct mapped cache" is about direct mapping.
    anns, page_topics = [], []
    strong_on: dict[int, set] = defaultdict(set)
    for pi, p in enumerate(usable):
        hits_by_topic = defaultdict(list)
        for b in p["blocks"]:
            if not b["words"]:
                continue
            toks, owner = [], []
            for wi, w in enumerate(b["words"]):
                for t in tokens(w[0]):
                    toks.append(t); owner.append(wi)
            for tid, hs in topic_hits(toks, topics).items():
                hits_by_topic[tid].append((b, [(owner[s], owner[e - 1], pat) for s, e, pat in hs], len(content(b["text"])) or 1))
        for tid, occ in hits_by_topic.items():
            sim = float(pt[pi, tindex[tid]])
            in_title = tid in title_hits[pi]
            nblocks = len(occ)
            best = None
            for b, spans, ln in occ:
                # one underline per block: the first, longest occurrence
                a, z, pat = max(spans, key=lambda s: (s[1] - s[0], -s[0]))
                k = _phrase_kind(b, a, len(pat.split()), ln, in_title, nblocks, sim)
                if k is None:
                    continue
                best = k if best is None or RANK[k] < RANK[best] else best
                if k in ("STRONG", "SUPPORTING"):
                    ws = b["words"][a:z + 1]
                    anns.append(dict(pageId=p["id"], blockId=b["id"], topicId=tid, kind=k, target="PHRASE", text=" ".join(w[0] for w in ws),
                                     rects=line_rects(ws), score=round(min(1, .5 * sim + (.5 if k == "STRONG" else .25)), 4)))
            if best is None:
                continue
            if is_outline(p):
                best = "RELATED"
            page_topics.append(dict(pageId=p["id"], topicId=tid, kind=best, score=round(sim, 4)))
            if best == "STRONG" and in_title:
                strong_on[pi].add(tid)
        # Formula and diagram regions belong to the topic the page is about.
        owners = sorted(title_hits[pi], key=lambda t: -pt[pi, tindex[t]])[:1]
        for tid in owners:
            for b in p["blocks"]:
                if b["kind"] in ("formula", "image"):
                    anns.append(dict(pageId=p["id"], blockId=b["id"], topicId=tid, kind="SUPPORTING", target="FORMULA" if b["kind"] == "formula" else "DIAGRAM",
                                     text=b["text"] or "Diagram", rects=line_rects(b["words"]) if b["words"] else [b["bbox"]], score=round(float(pt[pi, tindex[tid]]), 4)))

    qp = []
    if questions:
        qv = embed([_full(q) for q in questions])
        cos = qv @ pv.T
        bm = BM25([content(_page_text(p)) for p in usable])
        for qi, q in enumerate(questions):
            raw = bm.scores(content(_full(q)))
            rel = raw / (raw.max() or 1)
            qt = set(q.get("topicIds") or [])
            for pi, p in enumerate(usable):
                if is_outline(p):
                    continue
                title = 1.0 if qt & title_hits[pi] else 0.0
                body = any(x["pageId"] == p["id"] and x["topicId"] in qt and x["kind"] == "STRONG" for x in page_topics) if not title else True
                s = float(W["cos"] * max(0, cos[qi, pi]) + W["bm25"] * rel[pi] + W["title"] * (title or (.5 if body else 0)))
                kind = "DIRECT" if title and s >= .72 else "STRONG" if title and s >= .55 else "SUPPORTING" if body and s >= .45 else "RELATED" if s >= .45 else \
                    "UNCERTAIN" if s >= .38 and cos[qi, pi] >= .5 else None
                if kind:
                    qp.append(dict(questionId=q["id"], pageId=p["id"], kind=kind, score=round(s, 4)))
        keep = defaultdict(list)
        for m in qp:
            keep[m["questionId"]].append(m)
        qp = [m for ms in keep.values() for m in sorted(ms, key=lambda m: -m["score"])[:6]]
    # A phrase on a page that directly answers one of the topic's questions is a direct match.
    qtopics = {q["id"]: set(q.get("topicIds") or []) for q in questions}
    direct = {(m["pageId"], t) for m in qp if m["kind"] == "DIRECT" for t in qtopics[m["questionId"]]}
    for a in anns:
        if a["target"] == "PHRASE" and a["kind"] == "STRONG" and (a["pageId"], a["topicId"]) in direct:
            a["kind"] = "DIRECT"
    return dict(annotations=anns, pageTopics=page_topics, questionPages=qp)


RANK = dict(STRONG=0, SUPPORTING=1, RELATED=2, UNCERTAIN=3)


def _phrase_kind(block, start, plen, block_len, in_title, nblocks, sim):
    """How much is this block *about* the phrase? RELATED/None never get an underline."""
    if block["kind"] in ("title", "heading"):
        return "STRONG"
    share = plen / block_len
    if share >= .6:                      # the bullet is essentially just the term
        return "STRONG"
    if in_title:
        return "SUPPORTING"
    if start <= 2 and sim >= .45:        # "Data hazards: an instruction needs ..."
        return "SUPPORTING"
    if nblocks >= 2 and sim >= .5:
        return "SUPPORTING"
    return "RELATED" if sim >= .35 else None


def line_rects(words) -> list[list[float]]:
    """One rectangle per visual line; also works for text rotated by 90/270 degrees."""
    vertical = len(words) > 1 and abs(words[-1][1] - words[0][1]) < abs(words[-1][2] - words[0][2]) and (words[0][4] - words[0][2]) > (words[0][3] - words[0][1])
    lines: list[list] = []
    for w in words:
        if lines:
            p = lines[-1][-1]
            same = abs((p[1] + p[3]) - (w[1] + w[3])) / 2 < (p[3] - p[1]) * .6 if vertical else abs((p[2] + p[4]) - (w[2] + w[4])) / 2 < (p[4] - p[2]) * .6
            if same:
                lines[-1].append(w); continue
        lines.append([w])
    return [[min(w[1] for w in l), min(w[2] for w in l), max(w[3] for w in l), max(w[4] for w in l)] for l in lines]
