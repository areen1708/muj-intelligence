"""Course handout -> modules, topics, subtopics, aliases, outcomes, lecture plan."""
from __future__ import annotations

import json
import re
from pathlib import Path

from .text import key

MOD = re.compile(r"^\s*(?:module|unit|chapter)\s*[-–:]?\s*(\d{1,2}|VIII|VII|VI|IV|V|III|II|I)\b\s*[-–:.]?\s*(.*)$", re.I)
STOP = re.compile(r"^\s*(lecture plan|text\s*books?|reference(s| books?)?|assessment|evaluation|course outcomes?|lab|session plan|teaching|recommended|suggested)\b", re.I)
ROM = dict(I=1, II=2, III=3, IV=4, V=5, VI=6, VII=7, VIII=8)
CO = re.compile(r"\[?\b(CO\s?-?\d)\]?\s*[:.\-]?\s*(.{10,})")
CURATED = json.loads((Path(__file__).parent / "data" / "concepts.json").read_text())


def split_topic(name: str) -> tuple[str, list[str]]:
    """'Direct memory access (DMA)' -> ('Direct memory access', ['DMA'])"""
    m = re.match(r"^(.*?)\s*\(([^()]+)\)\s*$", name)
    if m and (m.group(2).isupper() or len(m.group(2).split()) <= 2):
        return m.group(1).strip(), [m.group(2).strip()]
    return name.strip(), []


def _list(s: str, seps: str):
    out, depth, cur = [], 0, ""
    for ch in s:
        depth += ch == "("; depth -= ch == ")"
        if ch in seps and depth <= 0:
            out.append(cur); cur = ""
        else:
            cur += ch
    return [x.strip(" .\t-–") for x in out + [cur] if len(x.strip(" .\t-–")) > 1]


def parse_topics(text: str) -> list[dict]:
    text = re.sub(r"\s+", " ", text).strip()
    semi = ";" in text
    res = []
    for part in _list(text, ";" if semi else "."):
        if ":" in part:
            head, subs = part.split(":", 1)
            res.append(_topic(head, [_topic(x) for x in _list(subs, ",")]))
        else:
            res += [_topic(x) for x in (_list(part, ",") if not semi or part.count(",") > 1 else [part])]
    return [t for t in res if 2 < len(t["name"]) < 90]


GENERIC = {"introduction", "services", "applications", "architecture", "concepts", "basics", "operations"}


def _topic(name, children=()):
    n, al = split_topic(name.rstrip(" :"))
    return dict(name=n if n[1:2].isupper() else n[:1].upper() + n[1:], aliases=[dict(alias=a, origin="HANDOUT") for a in al], children=list(children))


HEAD = re.compile(r"(?:^|\s)(?:[A-Z]\s*[.)]\s*)?(?:Detailed\s+)?(?:SYLLABUS|Syllabus)\s*(?:[:\-–]\s*|\n)")
END = re.compile(r"\b(?:Text\s*Books?|References?|Reference\s+Books?|Suggested\s+Readings?|Lecture\s+Plan|Session\s+Plan)\s*[:(]|\b[A-Z]\.\s+(?:Lecture\s+Plan|Text\s*Books?|References?(?:\s+Books?)?)\b", re.I)


def _unglue(text: str) -> str:
    """Hand-outs often lose spaces: "PerformanceAnalysis", "Maximumand Minimum", "Graphrepresentation"."""
    text = re.sub(r"\b([A-Z]?[a-z]{4,})([A-Z][a-z]{3,})\b", r"\1 \2", text)
    known = set(re.findall(r"[a-z]+", text.lower()))

    def split(m):
        w = m.group(0)
        for i in range(5, len(w) - 2):
            if w[:i].lower() in known and (w[i:] == "and" or len(w) - i >= 8 and w[i:].lower() in known):
                return w[:i] + " " + w[i:]
        return w
    return re.sub(r"\b[A-Za-z]{8,}\b", split, text)


def _paragraph(pages) -> list[dict]:
    """Modules from the one-paragraph syllabus of MUJ hand-outs: "Introduction: a, b; Process and Thread: c, d; ..."."""
    text = _unglue("\n".join(b["text"].strip() for p in pages for b in p["blocks"] if b["text"].strip() and not re.match(r"^\s*Page \d+ of \d+\s*$", b["text"])))
    for h in HEAD.finditer(text):
        body = text[h.end():h.end() + 12000]
        end = END.search(body)
        raw = body[:end.start()] if end else body
        body = re.sub(r"\s+", " ", re.sub(r"-\n(?=[a-z])", "-", body[:end.start()] if end else body)).strip(" .")
        parts = [x.split(":", 1) for x in _list(body, ";")]
        if end and len(parts) > 1 and sum(len(x) == 2 and len(x[0]) < 80 for x in parts) >= .6 * len(parts):
            out = []
            for x in parts:
                if len(x) == 2:
                    out.append(dict(number=len(out) + 1, title=x[0].strip(" .-–"), items=_items(x[1])))
                elif out:
                    out[-1]["items"] += _items(x[0])
            headed = _headed(raw)
            return headed if len(headed) > 1.5 * len(out) else out
        if end and (out := _headed(raw)):
            return out
    return []


def _headed(body: str) -> list[dict]:
    """"Divide and Conquer: Binary Search, Merge Sort. Greedy Strategy: Knapsack ..., Link Layer: Services": a heading is the capitalised phrase in front of a colon."""
    cuts = []
    for c in re.finditer(r":\s+(?=[A-Za-z0-9])", body):
        start = max((m.end() for m in re.finditer(r"[,;:]\s|\.\s|\n(?=[A-Z][^\n]*$)", body[:c.start()])), default=0)
        # "predicate logic Uncertain Knowledge:" is the end of the last topic and a new heading
        lead = re.match(r"(?:[a-z][\w-]*\s+)*", body[start:c.start()]).end()
        title = re.sub(r"\s+", " ", body[start + lead:c.start()]).strip(" .-–")
        if title[:1].isupper() and len(title) < 60 and body[max(0, start - 2):start].strip() != ":":
            cuts.append((start + lead, c.end(), title))
    out = []
    first = body[:cuts[0][0]].strip(" .,;\n") if cuts else ""
    if len(first) > 20 and not re.match(r"pre-?requisite", first, re.I):  # topics listed before the first heading
        cuts.insert(0, (0, 0, "Introduction"))
    for (a, b, title), nxt in zip(cuts, [*cuts[1:], (len(body), 0, "")]):
        items = _items(re.sub(r"(?<!e\.g)[.;]\s+", ", ", re.sub(r"\s+", " ", re.sub(r"-\n(?=[a-z])", "-", body[b:nxt[0]]))).strip(" .,"))
        if items and not re.match(r"pre-?requisite", title, re.I):
            out.append(dict(number=len(out) + 1, title=title, items=items))
    return out if len(out) >= 3 else []


def _items(text: str) -> list[dict]:
    """Comma-separated topics. "Methods for handling deadlock- prevention, avoidance" and "Types of OS, Embedded, Real-time" open a list of subtopics."""
    out, open_ = [], False
    for x in _list(text, ","):
        x = re.sub(r"\bOS$", "operating systems", re.sub(r"^(?:and|or)\s+", "", x))
        head = re.match(r"^(.{4,}?)\s*[-–]\s+(.+)$", x)
        if head:
            out.append(_topic(head.group(1), [_topic(head.group(2))])); open_ = "lower"
        elif out and (open_ == "lower" and x[:1].islower() or open_ == "types" and len(x.split()) == 1):
            out[-1]["children"].append(_topic(x))
        else:
            out.append(_topic(x)); open_ = "types" if re.match(r"^(types|kinds) of\b", x, re.I) else False
    return [t for t in out if 1 < len(t["name"]) < 90]


def parse_syllabus(pages: list[dict]) -> dict:
    lines = [b["text"].strip() for p in pages for b in p["blocks"] if b["text"].strip()]
    modules, cur, outcomes = [], None, []
    for ln in lines:
        if CO.match(ln):
            for c in re.finditer(r"\[?\b(CO\s?-?\d)\]?\s*[:.\-]?\s*(.+?)(?=\s*\[?\bCO\s?-?\d\b|$)", ln):
                outcomes.append(dict(code=c.group(1).replace(" ", "").upper(), text=c.group(2).strip()))
        if m := MOD.match(ln):
            n = ROM.get(m.group(1).upper()) or int(m.group(1))
            rest = m.group(2).strip()
            title, body = (rest.split(":", 1) + [""])[:2] if ":" in rest else (rest, "")
            cur = dict(number=n, title=title.strip(" .-–") or f"Module {n}", raw=body)
            modules.append(cur)
        elif STOP.match(ln):
            cur = None
        elif cur is not None:
            cur["raw"] += " " + ln
    if not modules:
        modules = _paragraph(pages)
    seen, out = set(), []
    for m in modules:
        ts = []
        for t in m.pop("items", None) or parse_topics(m.pop("raw", "")):
            t["children"] = [c for c in t["children"] if not (key(c["name"]) in seen or seen.add(key(c["name"])))]
            if t["name"].startswith("(") and t["name"].endswith(")"):
                t["name"] = t["name"][1:-1]
            if t["name"].lower() in GENERIC:  # "Services" alone says nothing: "Link Layer: services"; "Introduction to greedy strategy"
                t["name"] = f"Introduction to {m['title'][:1].lower() + m['title'][1:]}" if t["name"].lower() == "introduction" else f"{m['title']} {t['name'].lower()}"
                if m["title"].lower() == "introduction":
                    continue
            if key(t["name"]) not in seen:
                seen.add(key(t["name"])); ts.append(t)
        if ts:
            out.append({**m, "topics": ts})
    plan = _lecture_plan(pages)
    for m in out:
        for t in m["topics"]:
            for x in [t, *t["children"]]:
                x["key"] = key(x["name"])
                x["aliases"] += curated_aliases(x["name"], [a["alias"] for a in x["aliases"]])
                x["lectures"] = sorted({n for nums, txt in plan if f" {x['key']} " in f" {key(txt)} " for n in nums})
    names = {x["key"]: x["name"] for m in out for t in m["topics"] for x in [t, *t["children"]]}
    deps = [dict(topic=names[key(a)], prerequisite=names[key(b)]) for a, bs in CURATED["prerequisites"].items() for b in bs if key(a) in names and key(b) in names]
    codes = sorted({a + b for a, b in re.findall(r"\b([A-Z]{2,3})\s?-?\s?(\d{4})\b", " ".join(lines[:60]))})
    return dict(modules=out, courseCodes=codes, outcomes=outcomes, dependencies=deps, warnings=[] if out else ["No syllabus was recognised in this handout, so the topic list was left as it is"])


def curated_aliases(name: str, have: list[str]) -> list[dict]:
    keys = {key(name), *(key(h) for h in have)}
    for group in CURATED["aliases"]:
        ks = {key(a) for a in group}
        if ks & keys:
            return [dict(alias=a, origin="CURATED") for a in group if key(a) not in keys]
    return []


def _lecture_plan(pages):
    """[(lecture numbers, topic text)] from a 'Lec. No. | Topics' table."""
    rows, active = [], False
    for p in pages:
        for b in p["blocks"]:
            t = b["text"].strip()
            if re.match(r"^lecture plan|^session plan|^lec\.?\s*no", t, re.I):
                active = True; continue
            if not active:
                continue
            if re.match(r"^text\s*books?|^reference", t, re.I):
                return rows
            m = re.match(r"^(\d{1,2})\s*(?:[-–]\s*(\d{1,2}))?\s*(.*)$", t)
            if m:
                a, z = int(m.group(1)), int(m.group(2) or m.group(1))
                rows.append((list(range(a, min(z, a + 20) + 1)), m.group(3)))
            elif rows:
                rows[-1] = (rows[-1][0], rows[-1][1] + " " + t)
    return rows
