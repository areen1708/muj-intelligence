"""Transparent heuristic answer check, used when no LLM is configured and as evidence when one is.

It measures concept coverage and depth against retrieved course material. It cannot judge deep
correctness, so callers must label the result as an estimate.
"""
from __future__ import annotations

import re

import numpy as np

from .embed import embed
from .semantics import NUM
from .text import content


def _sentences(t: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", t) if len(s.split()) >= 3]


def _parts(answer: str, max_marks: float, expected: str) -> dict:
    """An answer with several results: "FCFS: 640 cylinders; SSTF: 236 cylinders". Each result earns its share."""
    plain = lambda t: re.sub(r"(?<=\d),(?=\d{3}\b)", "", t)
    got = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", plain(answer))]
    order = "".join(re.findall(r"\bP\s?(\d)", answer))
    good, bad = [], []
    for part in expected.split("; "):
        value = re.sub(r"\([^)]*\)", "", part.split(": ", 1)[-1])
        if "sequence" in value:
            ok = "".join(re.findall(r"P(\d)", value)) in order
        elif "unsafe" in value or "deadlock," in value:
            ok = bool(re.search(r"unsafe|not (?:in a )?safe|deadlock", answer, re.I))
        elif re.search(r"\bgranted|not valid", value):
            ok = bool(re.search(r"\bcannot|can't|not\b", answer, re.I)) == bool(re.search(r"cannot|not valid", value))
        else:
            want = plain(value).split(" = ")[-1]
            ok = all(any(abs(g - float(w)) <= (max(.01, float(w) * .01) if "." in w else .01) for g in got) for w in re.findall(r"\d+(?:\.\d+)?", want))
        (good if ok else bad).append(part)
    steps = min(1, len(re.findall(r"=|→|->", answer)) / 2)
    score = max_marks * (.7 * len(good) / (len(good) + len(bad)) + .3 * steps)
    fb = [] if steps >= 1 else ["Show the working: the order, chart or table usually carries marks."]
    if any("sequence" in b for b in bad):
        fb.append("Another safe sequence can also be correct. Check yours against the need and available values.")
    return dict(score=round(score * 2) / 2, maxScore=max_marks, covered=[f"Correct: {g}" for g in good], missing=[f"Expected {b}" for b in bad], feedback=fb, method="numeric check")


def evaluate(question: str, answer: str, max_marks: float, points: list[dict], expected: str | None, qtype: str) -> dict:
    """points: [{text, source}] reference statements taken from the course material."""
    words = len(answer.split())
    if words < 2:
        return dict(score=0, maxScore=max_marks, covered=[], missing=[p["text"] for p in points], feedback=["No answer was submitted."], method="heuristic")
    if expected is not None:
        if ";" in expected or "→" in expected or ": " in expected:
            return _parts(answer, max_marks, expected)
        want = [float(re.sub(r"[()+−]", lambda m: "-" if m.group() == "−" else "", x)) for x in NUM.findall(expected)]
        got = [float(re.sub(r"[()+−]", lambda m: "-" if m.group() == "−" else "", x)) for x in NUM.findall(answer)]
        target = want[-1] if want else None
        ok = target is not None and any(abs(g - target) <= max(.01, abs(target) * .01) for g in got)
        steps = min(1, len(re.findall(r"=", answer)) / 2)
        score = max_marks * ((.6 if ok else 0) + .4 * steps)
        return dict(score=round(score * 2) / 2, maxScore=max_marks, covered=["Correct final value"] if ok else [], missing=[] if ok else [f"Expected final value {expected}"],
                    feedback=[] if steps >= 1 else ["Show the formula and substitution steps; they usually carry marks."], method="numeric check")
    if not points:
        return dict(score=None, maxScore=max_marks, covered=[], missing=[], feedback=["No course material matched this question, so it cannot be evaluated."], method="none")
    av, pv = embed(_sentences(answer) or [answer]), embed([p["text"] for p in points])
    sim = (pv @ av.T).max(1)
    at = set(content(answer))
    cov, miss = [], []
    for p, s in zip(points, sim):
        pt = set(content(p["text"]))
        ov = len(pt & at) / max(1, len(pt))
        (cov if s >= .62 or ov >= .6 or (s >= .5 and ov >= .4) else miss).append(p["text"])
    need = max(1, min(len(points), round(max_marks)))
    coverage = min(1, len(cov) / need)
    rel = float((embed([question]) @ embed([answer[:1200]]).T)[0, 0])
    depth = min(1, words / max(20, 14 * max_marks))
    score = max_marks * (.7 * coverage + .3 * depth) * (1 if rel >= .35 else .4)
    fb = []
    if depth < .7: fb.append(f"Your answer has {words} words. Around {int(14 * max_marks)} words is a sensible length for {max_marks:g} marks.")
    if rel < .35: fb.append("The answer does not look closely related to the question.")
    if re.search(r"\bdiagram|draw|sketch\b", question, re.I): fb.append("The question asks for a diagram. Text evaluation cannot see one, so check that you drew it.")
    return dict(score=round(score * 2) / 2, maxScore=max_marks, covered=cov, missing=miss, feedback=fb, method="concept coverage heuristic", relevance=round(rel, 3))
