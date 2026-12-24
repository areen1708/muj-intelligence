"""Question paper parser: pages from extract.py -> exam metadata + structured questions.

Design rule: only report what is printed. Missing marks/years become null plus a warning for a
reviewer; nothing is guessed.
"""
from __future__ import annotations

import re
from collections import Counter

from . import grid

COURSE = re.compile(r"\b([A-Z]{2,4})\s?-?\s?(\d{4})\b")
OR = re.compile(r"^\W*(OR|or)\W*$")
SECTION = re.compile(r"^\W*(SECTION|PART|GROUP)\s*[-–:]?\s*([A-E]|I{1,3}|IV|\d)\b", re.I)
ANY = re.compile(r"\b(?:attempt|answer|solve|do)\s+any\s+(one|two|three|four|five|six|\d)\b", re.I)
NUMS = dict(one=1, two=2, three=3, four=4, five=5, six=6)
QNUM = re.compile(r"^(?:(?P<q>Q(?:uestion)?|Ques)\s*\.?\s*(?:No\.?)?\s*)?(?P<n>\d{1,2})\s*(?P<p>[.):\-])?\s*(?=\D|$)", re.I)
SUB = re.compile(r"^(?:\(\s*([a-h])\s*\)|([a-h])\s*[).])\s*", re.I)
ROMAN = re.compile(r"^(?:\(\s*(i{1,3}|iv|v|vi{0,3})\s*\)|(i{1,3}|iv|v|vi{0,3})\s*[).])\s+", re.I)
MARKS = re.compile(r"[\[(]\s*(\d{1,2}(?:\.5)?(?:\s*[+x×*]\s*\d{1,2})*)(?:\s*=\s*(\d{1,3}))?\s*(marks?|m)?\s*[\])]\s*\.?\s*$", re.I)
MARKS2 = re.compile(r"\b(\d{1,2}(?:\.5)?)\s*marks?\s*\.?\s*$", re.I)
TAIL = re.compile(r"(?:^|\s)(?:(?P<m>\d{1,2}(?:\.5)?)\s+)?(?P<co>CO\s?-?\d(?:\s*,\s*(?:CO)?\d)*)(?:\s+(?:PO\S*\s+)?(?P<bl>(?:BL|BT|L|K)?\s?-?\s?[1-6]))?\s*$", re.I)
NOISE = re.compile(r"^(page\s*\d+(\s*of\s*\d+)?|p\.?t\.?o\.?|\*+|-+|all the best.*|end of (the )?paper.*)$", re.I)
BLOOM = {"1": "Remember", "2": "Understand", "3": "Apply", "4": "Analyse", "5": "Evaluate", "6": "Create"}
MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split()


# ───────────── layout → reading-order lines ─────────────
def _fragments(page):
    """Split blocks into physical line fragments using word geometry."""
    out = []
    for b in page["blocks"]:
        cur = []
        for w in b["words"]:
            if cur and (w[1] < cur[-1][1] - .01 or (w[2] + w[4]) / 2 > cur[-1][4] + .004):
                out.append(cur); cur = []
            cur.append(w)
        if cur:
            out.append(cur)
    return [dict(words=c, x0=min(w[1] for w in c), y0=min(w[2] for w in c), x1=max(w[3] for w in c), y1=max(w[4] for w in c)) for c in out]


def _gutter(frs):
    """x position of a two-column gutter, or None. Needs question numbers on both sides."""
    starts = [f for f in frs if QNUM.match(_txt(f)) and QNUM.match(_txt(f)).group("p")]
    left = [f for f in starts if f["x0"] < .35]
    right = [f for f in starts if f["x0"] > .42]
    if not left or not right:
        return None
    g = min(f["x0"] for f in right) - .005
    body = [f for f in frs if f["y0"] >= min(f["y0"] for f in starts) - .005]
    crossing = [f for f in body if f["x0"] < g - .02 and f["x1"] > g + .02]
    return g if len(crossing) <= .1 * len(body) else None


def _txt(f):
    return " ".join(w[0] for w in f["words"])


def _rows(frs):
    """Join fragments that share a baseline (table cells, right-aligned marks)."""
    rows = []
    for f in sorted(frs, key=lambda f: (f["y0"], f["x0"])):
        h = f["y1"] - f["y0"]
        for r in reversed(rows[-6:]):
            ov = min(r["y1"], f["y1"]) - max(r["y0"], f["y0"])
            if ov > .5 * min(h, r["h"]) and (f["x0"] >= r["x1"] - .003 or f["x1"] <= r["x0"] + .003):
                r["fr"].append(f)
                r["fr"].sort(key=lambda z: z["x0"])
                r["x0"], r["x1"] = min(r["x0"], f["x0"]), max(r["x1"], f["x1"])
                r["y1"] = max(r["y1"], f["y1"])
                break
        else:
            rows.append(dict(fr=[f], h=h, x0=f["x0"], x1=f["x1"], y0=f["y0"], y1=f["y1"]))
    return rows


def reading_lines(pages):
    out, table = [], False
    for p in pages:
        frs = _fragments(p)
        g = _gutter(frs)
        if g:
            qy = min(f["y0"] for f in frs if QNUM.match(_txt(f)) and QNUM.match(_txt(f)).group("p")) - .005
            groups = [[f for f in frs if f["y0"] < qy], [f for f in frs if f["y0"] >= qy and f["x0"] < g], [f for f in frs if f["y0"] >= qy and f["x0"] >= g]]
        else:
            groups = [frs]
        for grp in groups:
            for r in _rows(grp):
                cells = [_txt(f) for f in r["fr"]]
                text = " ".join(cells)
                low = text.lower()
                if re.search(r"\bquestion", low) and re.search(r"\bmarks?\b", low) and len(text) < 60 and len(cells) > 1:
                    table = True
                    marks_x = next((f["x0"] for f in r["fr"] if re.search(r"\bmarks?\b", _txt(f), re.I)), None)
                    out.append(dict(kind="header", text=text, page=p["number"], marks_x=marks_x)); continue
                out.append(dict(kind="line", text=text, cells=r["fr"], page=p["number"], rect=[r["x0"], r["y0"], r["x1"], r["y1"]]))
    return out, table


# ───────────── classification ─────────────
def classify(text: str) -> tuple[str, bool]:
    """(question type, is_numerical) from explicit wording."""
    t = text.lower()
    digits = len(re.findall(r"\d", re.sub(r"\b\d+[- ]?(bit|stage|marks?)\b|ieee\s*754|8085|8086", " ", t)))
    if len(re.findall(r"(?:^|\s)\(?[a-d][).]\s", t)) >= 4:
        return "Multiple Choice", False
    if re.search(r"\b(write|develop|implement)\b.*\b(program|code|function|class|query|procedure|script)\b|assembly language program|\bimplement\b.*\bin (c|c\+\+|java|python)\b", t):
        return "Programming", False
    num_verb = re.search(r"\b(calculate|compute|find|determine|evaluate|multiply|divide|convert|represent|perform|add|subtract|how many|solve|estimate)\b", t) or (
        digits >= 5 and re.search(r"\b(insert(ing)?|construct|build|sort|search|traverse|delete)\b", t))
    if num_verb and digits >= 1 and not re.match(r"^(explain|discuss|describe)\b", t):
        return "Numerical", True
    if re.search(r"\bderive|derivation\b", t):
        return "Derivation", False
    if re.search(r"\b(prove|proof|show that)\b", t):
        return "Proof", False
    if re.search(r"\b(compare|differentiate|distinguish|difference between|contrast)\b", t):
        return "Comparison", False
    if re.search(r"\bcase study|consider the (following )?scenario\b", t):
        return "Case Study", False
    if re.search(r"\b(write|give|state)\b.{0,30}\balgorithm\b|\bflow ?chart\b", t):
        return "Algorithm", False
    if re.search(r"\b(draw|sketch)\b", t) and not re.search(r"\b(explain|describe|discuss)\b", t):
        return "Diagram-based", False
    if re.search(r"\b(explain|describe|discuss|elaborate|illustrate|list|justify|why)\b", t):
        return "Theory", False
    if re.search(r"\b(define|what (is|are)|state)\b", t):
        return "Definition", False
    return "Theory", False


def bloom_from_verb(text: str) -> str | None:
    t = text.lower()
    for level, rx in (("Create", r"\b(design|develop|construct|write an? .*program)\b"), ("Evaluate", r"\b(justify|assess|critique)\b"),
                      ("Analyse", r"\b(compare|differentiate|distinguish|analy[sz]e|derive)\b"),
                      ("Apply", r"\b(calculate|compute|find|determine|multiply|convert|solve|perform|represent|using)\b"),
                      ("Understand", r"\b(explain|describe|discuss|illustrate|summari[sz]e)\b"), ("Remember", r"\b(define|list|state|what|name)\b")):
        if re.search(rx, t):
            return level
    return None


# ───────────── metadata ─────────────
def metadata(text: str) -> tuple[dict, list[str]]:
    warn, m = [], {}
    c = re.search(r"(?:course|subject|paper)\s*code\s*[:\-]?\s*([A-Z]{2,4})\s?-?(\d{4})", text, re.I) or COURSE.search(text)
    m["courseCode"] = (c.group(1) + c.group(2)).upper() if c else None
    c = re.search(r"(?:course|subject|paper)\s*(?:name|title)\s*[:\-]?\s*(.+?)(?=\s+(?:semester|date|duration|time|max|course|branch)\b|\n|$)", text, re.I)
    m["courseName"] = c.group(1).strip() if c else None
    u = re.search(r"^[ \t]*([A-Z][A-Za-z]+(?:[ ]+[A-Z][A-Za-z]+)*[ ]+(?:UNIVERSITY|University)(?:[ ]+[A-Z][A-Za-z]+)?)\b", text, re.M)
    m["university"] = u.group(1).strip().title() if u else None
    low = text.lower()
    m["examType"] = next((k for k, rx in (("MAKEUP", r"make[\s-]*up|re-?sit|supplementary"), ("SUMMER", r"summer\s*(term|semester|exam)"),
                                          ("MTE", r"mid[\s-]*(term|sem\w*)|\bmte\b|sessional"), ("ETE", r"end[\s-]*(term|sem\w*)|\bete\b")) if re.search(rx, low)), None)
    if re.search(r"end[\s-]*term\s*/\s*(special\s*)?make", low):  # one paper for both sittings
        m["examType"] = "ETE"
    d = re.search(r"\b(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]*([A-Za-z]{3,9})[\s,\-/.]*(20\d\d)\b", text)
    if d and d.group(2)[:3].lower() in MONTHS:
        m["examDate"] = f"{d.group(3)}-{MONTHS.index(d.group(2)[:3].lower()) + 1:02d}-{int(d.group(1)):02d}"
    elif d := re.search(r"\b(\d{1,2})[/\-.](\d{1,2})[/\-.](20\d\d)\b", text):
        m["examDate"] = f"{d.group(3)}-{int(d.group(2)):02d}-{int(d.group(1)):02d}" if int(d.group(2)) <= 12 else None
    else:
        m["examDate"] = None
    # Many papers print only a month and year, e.g. "May 2024": no exact date, but enough for the academic year.
    my = re.search(r"\b(" + "|".join(MONTHS) + r")[a-z]*[\s,\-/.']*(20\d\d)\b", low)
    when = (int(m["examDate"][:4]), int(m["examDate"][5:7])) if m["examDate"] else (int(my.group(2)), MONTHS.index(my.group(1)) + 1) if my else None
    y = re.search(r"\b(20\d\d)\s*[-–/]\s*(?:20)?(\d\d)\b(?!\s*[-/]\s*\d)", text)
    if y and (int(y.group(1)[2:]) + 1) % 100 == int(y.group(2)):
        m["academicYear"] = f"{y.group(1)}-{y.group(2)}"
    elif when:
        yr, mo = when
        s = yr if mo >= 7 else yr - 1
        m["academicYear"] = f"{s}-{(s + 1) % 100:02d}"
        warn.append("Academic year is not printed; it was derived from the exam date")
    else:
        m["academicYear"] = None
    s = re.search(r"\b(?i:sem(?:ester)?)\s*[:\-]?\s*(VIII|VII|VI|IV|V|III|II|I|[1-8])\b", text)
    m["semester"] = ({"I": 1, "II": 2, "III": 3, "IV": 4, "V": 5, "VI": 6, "VII": 7, "VIII": 8}.get(s.group(1)) or int(s.group(1))) if s else None
    t = re.search(r"(?:duration|time)\s*(?:allowed)?\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?)\b", text, re.I)
    m["durationMinutes"] = round(float(t.group(1)) * (60 if t.group(2)[0].lower() == "h" else 1)) if t else None
    k = re.search(r"(?:max(?:imum)?|total|full)\.?\s*marks?\s*[:\-]?\s*(\d{1,3})", text, re.I) or re.search(r"\bM\.?M\.?\s*[:\-]\s*(\d{1,3})", text)
    m["maxMarks"] = int(k.group(1)) if k else None
    for key, label in (("courseCode", "Course code"), ("examType", "Examination type"), ("academicYear", "Academic year"), ("maxMarks", "Maximum marks"), ("durationMinutes", "Duration")):
        if m[key] is None:
            warn.append(f"{label} was not found on the paper")
    return m, warn


def _sum(expr: str) -> float:
    total = 0.0
    for part in re.split(r"\s*\+\s*", expr):
        v = 1.0
        for f in re.split(r"\s*[x×*]\s*", part):
            v *= float(f)
        total += v
    return total


# ───────────── ruled table papers (see grid.py) ─────────────
LABEL = re.compile(r"Q\s*[.\-]?\s*([A-E])?\s*[.\-]?\s*(\d{1,2})\b", re.I)
LETTERED = re.compile(r"^\W{0,2}([a-h])\s*[).]\s*", re.I)


def _expr(t: str) -> float | None:
    """Marks as printed: 2, [3], 2+4=6, 4+4+2= 10, 20 (8+12), 2*3=6."""
    t = re.sub(r"(?<=\d)\s*[xX×]\s*(?=\d)", "*", re.sub(r"\s+", "", re.sub(r"\bmarks?\b", "", t, flags=re.I))).strip("[](){}|.,;:_'‘’\"“”")
    if m := re.search(r"=(\d{1,2}(?:\.5)?)$", t):
        v = float(m.group(1))
    elif m := re.match(r"^(\d{1,2})[\[(][\d+*]+$", t):
        v = float(m.group(1))
    elif re.fullmatch(r"\d{1,2}(?:\.5)?(?:[+*]\d{1,2}(?:\.5)?)*", t):
        v = _sum(t)
    else:
        return None
    return v if 0 < v <= 25 else None


def _scan_expr(t: str) -> str:
    """Undo the usual OCR slips in a marks cell: a plus sign is read as 4, 7 or 1 ("4+2" -> "442")."""
    t = re.sub(r"[^\d+*x=.()\[\]]", "", re.sub(r"(?<=\d)[@OoQ]", "0", t))
    if m := re.search(r"=(\d)(\d)", t):
        return "=" + m.group(1) + m.group(2)
    d = t.strip(".[]()")
    if re.fullmatch(r"\d{3}|\d{5}|\d{7}", d) and all(c in "471" for c in d[1::2]):
        return "+".join(d[::2])
    return re.sub(r"(?<=\d)[47](?=\d(?:\+|$))", "+", d) if "+" in d and re.search(r"\d{3}", d) else d


def _cell_marks(lines, ocr=False) -> list[tuple[float, float, int]]:
    """(marks, height on page, number of terms) for each separate entry in a marks cell; wrapped sums are glued together."""
    parts = []
    if ocr:  # stray marks between the printed lines make line breaks unreliable: read the cell as one entry
        t = _scan_expr("".join(l["text"] for l in lines))
        lines = [dict(text=t, y=lines[0]["y"])] if t else []
    for l in lines:
        t = l["text"].strip()
        if parts and (re.search(r"[+=*x]\s*$", parts[-1][0]) or re.match(r"^[+=*]", t) or re.match(r"^[\[(]", t) and re.fullmatch(r"\d{1,2}", parts[-1][0]) or parts[-1][0].count("[") > parts[-1][0].count("]")):
            parts[-1][0] += t
        else:
            parts.append([t, l["y"]])
    out = [(_expr(t), y, len(re.findall(r"\d+(?:\.5)?", t.split("=")[0]))) for t, y in parts]
    return [p for p in out if p[0]]


def _section_marks(t: str) -> tuple[int, float] | None:
    m = re.search(r"\b(\d{1,2})\s*[*x×]\s*(\d{1,2})\s*=\s*(\d{1,3})", t)
    if not m and (m := re.search(r"Max\.? Marks\s*(\d{1,2})\s*[*x×]\s*(\d{1,2})\s*[=\-–]", t)):
        return int(m.group(1)), float(m.group(2))  # the total is misread on a scan
    return (int(m.group(1)), float(m.group(2))) if m and int(m.group(1)) * int(m.group(2)) == int(m.group(3)) else None


def _split_rows(r) -> list[dict]:
    """On a scan the rule between two questions may be too faint to see; two numbers in one row give it away."""
    labs = [l for l in r["labels"] if LABEL.search(l["text"]) and "Q" in l["text"].upper()]
    if len(labs) < 2 or not r["body"]:
        return [r]
    out, body = [], sorted(r["body"], key=lambda l: l["y"])
    cuts = [(a["y"] + b["y"]) / 2 for a, b in zip(labs, labs[1:])]
    for k, l in enumerate(labs):
        lo, hi = cuts[k - 1] if k else -1, cuts[k] if k < len(cuts) else 9
        pick = lambda ls: [x for x in ls if lo <= x["y"] < hi]
        out.append(dict(r, num=l["text"], labels=[l], body=pick(body), marks=pick(r["marks"]), full=l["text"] + " " + " ".join(x["text"] for x in pick(body)),
                        rect=[r["rect"][0], max(r["rect"][1], lo), r["rect"][2], min(r["rect"][3], hi)]))
    return out


def _margin_paper(pages) -> dict | None:
    """Scans of the older layout: numbered questions with lettered parts and marks in the right margin (see grid.margin_rows)."""
    units, head, n, letter = [], [], 0, ""
    for p in pages:
        for r in p.get("grid") or []:
            body = [l["text"] for l in r["body"] if not NOISE.match(l["text"].strip())]
            if r["sub"] == "":  # text above the first part on the page
                if units:
                    keep = [t for t in body if not re.search(r"UNIVERSITY|Registration|Page \d", t, re.I)]
                    if keep:
                        units[-1]["text"] += " " + " ".join(keep); units[-1]["regions"].append(dict(page=p["number"], rect=r["rect"]))
                else:
                    head += body
                continue
            marks = _cell_marks(r["marks"], True)
            if r["sub"] is None or (r["sub"] == letter and n):  # unreadable letter: these papers use parts a and b
                r = dict(r, sub="b" if letter == "a" else "a")
            if r["sub"] == "a" or not n:
                n = int(r["num"]) if r["num"] and n < int(r["num"]) <= n + 2 else n + 1
            letter = r["sub"]
            units.append(dict(number=str(n), sub=letter, section=None, text=" ".join(body), co=None, bl=None, group=None, option=None, context=None, stemMarks=None, page=p["number"],
                              regions=[dict(page=p["number"], rect=r["rect"])], gap=False, marks=marks[0][0] if marks else None))
    if len(units) < 3:
        return None
    meta, warnings = metadata("\n".join(head))
    rules = {}
    if m := ANY.search(" ".join(head)):
        k = NUMS.get(m.group(1).lower()) or int(m.group(1))
        if k < n:
            rules["paper"] = dict(pick=k, evidence=m.group(0))
            for u in units:
                u["group"], u["option"] = "paper", u["number"]
    return dict(meta=meta, units=units, rules=rules, sections=[], warnings=warnings)


def _table_paper(pages) -> dict | None:
    """Questions from the table rows of a paper, or None when the paper is not printed as such a table."""
    if not any(p.get("grid") for p in pages) or any(r.get("margin") for p in pages for r in p.get("grid") or []):
        if bare := grid.columns(pages):
            pages = [dict(p, grid=g) for p, g in zip(pages, bare)]
        elif any(p.get("grid") for p in pages):
            return _margin_paper(pages)
    if sum(bool(p.get("grid")) for p in pages) * 2 < len(pages):
        return None
    qs, sections, last, prefix, section, started = [], [], 0, "", None, False
    head, each, pending_or = [], {}, False
    for p in pages:
        fresh = True  # the first row on a page may continue the last one of the page before
        for r in [x for g in p.get("grid") or [] for x in (_split_rows(g) if p["ocr"] else [g])]:
            body = [l for l in r["body"] if not NOISE.match(l["text"].strip())]
            text = re.sub(r"\s+", " ", " ".join(l["text"] for l in body)).strip(" |")
            full = re.sub(r"\s+", " ", r["full"]).strip(" |")
            lab = LABEL.search(re.sub(r"[|_‘’'\"]", " ", r["num"]))
            sm = re.search(r"\bSECTION\s*[-–:]?\s*([A-E8])\b", full, re.I)
            if not lab and sm and len(full) < 130 or (sm and not started):
                section = sm.group(1).upper().replace("8", "B")
                if not started or section != (sections[-1]["name"] if sections else None):
                    sections.append(dict(name=section, text=full[sm.start():]))
                if em := _section_marks(full):
                    each[section] = em
                started, prefix, fresh = True, prefix, False
                if len(body) < 2 or not lab:
                    continue
            if not started:
                head.append(full); continue
            if not text or re.match(r"^S\.?\s*No", full, re.I) or re.fullmatch(r"\W*(Marks|CO|\s|\W)*", text, re.I):
                continue
            if OR.match(text):
                pending_or = True; continue
            marks = _cell_marks(r["marks"], p["ocr"])
            reg = dict(page=p["number"], rect=r["rect"])
            prev = qs[-1] if qs else None
            new_section = prev is None or prev["section"] != section
            if not lab and prev and not new_section and (not marks or (fresh and not prev["marks"])):
                # the rest of a row that was cut by the page break
                prev["lines"] += [dict(l, y=l["y"] + p["number"]) for l in body]
                prev["regions"].append(reg); prev["marks"] = prev["marks"] or marks; prev["co"] = prev["co"] or r["co"]; fresh = False
                continue
            if fresh and lab and prev and prev["unlabelled"] and not prev["marks"] and not new_section:
                prev["lines"] += [dict(l, y=l["y"] + p["number"]) for l in body]; prev["regions"].append(reg); prev["marks"], prev["co"] = marks, r["co"]
                prev["n"] = int(lab.group(2)); prev["unlabelled"] = False; last = prev["n"]; fresh = False
                continue
            if lab and lab.group(1):
                prefix = lab.group(1).upper()
            if prefix and new_section:
                prefix, last = section or prefix, 0
            n = int(lab.group(2)) if lab else last + 1
            if p["ocr"] and not (last < n <= last + 3) and not pending_or:
                n = last + 1  # a misread number on a scan
            qs.append(dict(n=n, prefix=prefix, section=section, lines=[dict(l, y=l["y"] + p["number"]) for l in body], marks=[(m, y + p["number"], k) for m, y, k in marks],
                           raw=(_scan_expr if p["ocr"] else str)("".join(l["text"] for l in r["marks"])).split("=")[0], co=r["co"], ocr=p["ocr"], regions=[reg], page=p["number"], unlabelled=not lab, alt=pending_or))
            last, pending_or, fresh = n, False, False
    if len(qs) < 3:
        return None
    if any(p["ocr"] for p in pages) and sum(bool(q["prefix"]) for q in qs) * 2 > len(qs):
        for q in qs:  # papers that print "Q A1" do so throughout
            q["prefix"] = q["prefix"] or q["section"] or ""
    for name in {q["section"] for q in qs}:
        grp = [q for q in qs if q["section"] == name]
        blank = [q for q in grp if not q["marks"]]
        if each.get(name) and each[name][0] >= len(grp):
            fill, blank = each[name][1], grp  # printed in the section heading, which settles it
        else:  # one merged cell such as 5*2=10 beside five questions
            shared = [_section_marks("".join(l["text"] for l in r["marks"])) for p in pages for r in p.get("grid") or [] if r["marks"]]
            fill = next((v for k, v in filter(None, shared) if k == len(grp)), None) if len(blank) >= len(grp) - 1 > 0 else None
            if fill:
                blank = grp
        for q in blank if fill else []:
            q["marks"] = [(fill, 0, 1)]
    inline = {id(q): sum(float(x) for x in re.findall(r"[\[({]\s*(\d{1,2})\s*marks?\s*[\])}]", " ".join(l["text"] for l in q["lines"]), re.I)) for q in qs}
    if sum(v > 0 for v in inline.values()) * 2 > len(qs):  # "(2 marks)" at the end of each question; the column then only holds section totals
        for q in qs:
            if inline[id(q)]:
                q["marks"] = [(inline[id(q)], 0, 1)]
    front = re.split(r"\bSECTION\b", pages[0]["text"])[0] if pages else ""
    meta, warnings = metadata("\n".join(head) + "\n" + front)
    if meta["maxMarks"] and sum(m[0] for q in qs for m in q["marks"]) == meta["maxMarks"]:
        for name in {q["section"] for q in qs}:  # "10" printed once beside five short questions is the mark of the whole section
            grp = [q for q in qs if q["section"] == name]
            has = [q for q in grp if q["marks"]]
            each_one = sum(m[0] for m in has[0]["marks"]) / len(grp) if len(has) == 1 and len(grp) > 2 else 0
            if each_one and each_one % 1 == 0:
                for q in grp:
                    q["marks"] = [(each_one, 0, 1)]
    if any(p["ocr"] for p in pages) and meta["maxMarks"]:
        warnings += _repair_marks(qs, meta["maxMarks"])
    units, rules, gid = [], {}, 0
    for q in qs:
        text = re.sub(r"\s+", " ", " ".join(l["text"] for l in q["lines"])).strip(" |")
        if q["ocr"]:
            q["co"] = re.sub(r"(?<=C[O0])\s*-?\s*[Ss]\b", "5", re.sub(r"\bC+[Oo0Qc]+(?=\s*-?\s*[\dSs]\b)", "CO", q["co"], flags=re.I))
        co = ", ".join(dict.fromkeys(m.upper().replace(" ", "").replace("-", "").replace("COO", "CO") for m in re.findall(r"C[O0]\s*-?\s*\d|[A-Z]{2,4}\s?\d{4}\.\d", q["co"], re.I))) or None
        base = dict(number=f"{q['prefix']}{q['n']}", sub=None, section=q["section"], text=text, co=co, bl=None, group=None, option=None, context=None, stemMarks=None,
                    page=q["page"], regions=q["regions"], gap=False, marks=sum(m[0] for m in q["marks"]) or None)
        if q["alt"] and units:
            gid += 1; g = f"or{gid}"; rules[g] = dict(pick=1, evidence="OR")
            units[-1]["group"], units[-1]["option"], base["group"], base["option"] = g, "A", g, "B"
        units += _lettered(base, q) if not base["group"] else [base]
    return dict(meta=meta, units=units, rules=rules, sections=sections, warnings=warnings)


def _repair_marks(qs, total) -> list[str]:
    """Use the printed total to settle marks a scan left unreadable. Applied only when the sum then matches exactly."""
    got = lambda: sum(m[0] for q in qs for m in q["marks"])
    name = lambda q: f"Q{q['prefix']}{q['n']}"
    for sec in {q["section"] for q in qs}:  # short-answer sections give every question the same marks
        grp = [q for q in qs if q["section"] == sec and q["marks"]]
        (top, k), = Counter(sum(m[0] for m in q["marks"]) for q in grp).most_common(1) or [(0, 0)]
        if top <= 3 and k >= 3 and k == len(grp) - 1:
            for q in grp:
                q["marks"] = [(top, 0, 1)]
    if got() == total:
        return []
    blank = [q for q in qs if not q["marks"]]
    if len(blank) == 1 and 0 < total - got() <= 10:
        blank[0]["marks"] = [(total - got(), 0, 1)]
        return [f"Marks for {name(blank[0])} were unreadable on the scan; worked out from the printed total"]
    left = total - got()
    if len(blank) > 1 and len({q["section"] for q in blank}) == 1 and left > 0 and left % len(blank) == 0 and left / len(blank) <= 5 \
            and all(b["n"] - a["n"] <= 1 for a, b in zip(qs, qs[1:])):
        for q in blank:
            q["marks"] = [(left / len(blank), 0, 1)]
        return [f"Marks for {', '.join(map(name, blank))} were not readable one by one; the rest of the printed total was shared equally"]
    if not blank:
        for q in qs:  # one misread digit in a section where every other question carries the same marks
            rest = {sum(m[0] for m in o["marks"]) for o in qs if o["section"] == q["section"] and o is not q}
            if len(rest) == 1 and got() - sum(m[0] for m in q["marks"]) + min(rest) == total:
                q["marks"] = [(min(rest), 0, 1)]
                return [f"Marks for {name(q)} were unclear on the scan; read as {min(rest):g} to match the printed total"]
    return []


def _lettered(base, q) -> list[dict]:
    """Split a cell into (a), (b)... when it starts with (a) and the marks are printed per part; otherwise keep it whole."""
    starts = []
    for i, l in enumerate(q["lines"]):
        m = LETTERED.match(l["text"])
        if m and ord(m.group(1).lower()) == ord("a") + len(starts) and (not starts or m.group(1).isupper() == starts[0][2].isupper()):
            starts.append((i, m.end(), m.group(1)))
    if len(starts) < 2 or starts[0][0] != 0:
        return [base]
    if len(q["marks"]) == len(starts):
        ms = [m[0] for m in q["marks"]]
    else:
        raw = q.get("raw") or ""
        ms = [float(x) for x in re.findall(r"\d+(?:\.5)?", raw)]
        if len(ms) != len(starts) or sum(ms) != base["marks"]:
            return [base]
    out = []
    for k, (i, cut, letter) in enumerate(starts):
        end = starts[k + 1][0] if k + 1 < len(starts) else len(q["lines"])
        ls = q["lines"][i:end]
        out.append(dict(base, sub=letter.lower(), text=" ".join([ls[0]["text"][cut:]] + [l["text"] for l in ls[1:]]), marks=ms[k]))
    return out


# ───────────── state machine ─────────────
def _one_paper(pages) -> list[dict]:
    """Some files hold two papers one after the other: stop where a page prints a second examination heading."""
    head = lambda p: bool(re.search(r"max\w*\W{0,3}marks", t := p["text"][:900], re.I) and re.search(r"\b(term|make\W?up|semester)\b.{0,30}\bexam", t, re.I | re.S))
    if pages and head(pages[0]):
        for i, p in enumerate(pages[1:], 1):
            if head(p):
                return pages[:i]
    return pages


def parse_questions(pages: list[dict], source: str = "EXAM") -> dict:
    r = _parse(pages, source)
    return dict(r, obtained=obtainable(r["questions"], r["choiceRules"]))


def _parse(pages: list[dict], source: str) -> dict:
    if source == "EXAM" and len(first := _one_paper(pages)) < len(pages):
        r = _parse(first, source)
        r["warnings"].append(f"A second paper starts on page {pages[len(first)]['number']} of this file; only the first one was read. Upload the second as its own file")
        return r
    if source == "EXAM" and (t := _table_paper(pages)):
        conf = {p["number"]: p["confidence"] for p in pages}
        _solved(t["units"])
        qs = [_finish(u, i, conf, source) for i, u in enumerate(t["units"])]
        return dict(meta=t["meta"], questions=qs, choiceRules=t["rules"], sections=t["sections"], warnings=t["warnings"] + _check_totals(qs, t["rules"], t["meta"]["maxMarks"]))
    lines, table = reading_lines(pages)
    marks_x = next((l["marks_x"] for l in lines if l["kind"] == "header" and l.get("marks_x")), None)
    page_conf = {p["number"]: p["confidence"] for p in pages}
    units, rules, sections, head = [], {}, [], []
    section = None
    cur = stem = None
    last = 0
    pending_or = False
    gid = 0
    margin = group_marks = None
    answer = False

    def close():
        nonlocal cur
        cur = None

    # Marks can wrap onto the next line, e.g. "... by 3. (4" / "Marks)": glue such tails back together.
    for a, b in zip(lines, lines[1:]):
        if a["kind"] == b["kind"] == "line" and re.search(r"[\[(]\s*\d{1,2}\s*$", a["text"]) and re.match(r"^marks?\s*[\])]\s*$", b["text"], re.I):
            a["text"] += " " + b["text"]; b["text"] = ""

    for ln in lines:
        if ln["kind"] == "header":
            continue
        text = ln["text"].strip()
        if not text or NOISE.match(text):
            continue
        if OR.match(text):
            if units:
                pending_or = True; close()
            continue
        if sm := SECTION.match(text):
            section = sm.group(2).upper()
            sections.append(dict(name=section, text=text)); close(); stem = None
            if am := ANY.search(text):
                rules[f"s{section}"] = dict(pick=NUMS.get(am.group(1).lower()) or int(am.group(1)), evidence=text)
            continue
        # Question banks: "2 MARKS" heads a group of questions, "Ans:" starts a printed answer, which is not part of the question.
        if source != "EXAM" and (gm := re.fullmatch(r"\W*(\d{1,2})\s*marks?\W*", text, re.I)):
            group_marks = float(gm.group(1)); close(); stem = None; answer = True
            continue
        if source != "EXAM" and units and re.match(r"^\W*(ans(wer)?|sol(ution)?)\s*[:.\-]", text, re.I):
            answer = True
            continue
        marks = co = bl = None
        # Right-hand table columns: marks / CO / BL
        if table and marks_x is not None:
            keep = []
            for f in ln["cells"]:
                ft = _txt(f).strip()
                if f["x0"] >= marks_x - .03:
                    if re.fullmatch(r"\d{1,2}(\.5)?", ft) and marks is None:
                        marks = float(ft)
                    elif re.fullmatch(r"CO\s?-?\d.*", ft, re.I):
                        co = ft.upper().replace(" ", "")
                    elif bm := re.fullmatch(r"(?:BL|BT|L|K)?\s?-?([1-6])", ft, re.I):
                        bl = bm.group(1)
                    else:
                        keep.append(ft)
                else:
                    keep.append(ft)
            text = " ".join(keep).strip()
        elif tm := TAIL.search(text):
            co = tm.group("co").upper().replace(" ", ""); bl = (re.search(r"[1-6]", tm.group("bl")) or [None])[0] if tm.group("bl") else None
            marks = float(tm.group("m")) if tm.group("m") else None
            text = text[:tm.start()].strip()
        m = QNUM.match(text)
        num = None
        # "1(b)" after "1(a)" repeats the number: drop it and read the row as the next sub-part.
        if m and not m.group("q") and units and int(m.group("n")) == last and units[-1]["sub"] and not pending_or:
            nx = SUB.match(text[m.end():])
            if nx and ord((nx.group(1) or nx.group(2)).lower()) == ord(units[-1]["sub"][0]) + 1:
                text, m = text[m.end():], None
        if m:
            n = int(m.group("n"))
            expected = n == last + 1 or (last == 0 and n == 1) or (n == last and pending_or)
            at_margin = margin is None or abs(ln["rect"][0] - margin) < .03 or ln["rect"][0] > .42
            if m.group("q") and 0 < n < 60:
                num = n
            elif expected and at_margin and (m.group("p") or (table and text != m.group(0))):
                num = n
        if num is None and last == 0:
            head.append(ln["text"])
            if am := ANY.search(text):
                rules["paper"] = dict(pick=NUMS.get(am.group(1).lower()) or int(am.group(1)), evidence=text)
            continue
        rest = text
        if num is not None:
            margin = ln["rect"][0] if margin is None else margin
            rest = text[m.end():].strip()
            stem = None; close()
        if answer and num is None and not re.match(r"^\(?([a-h]|i{1,3}|iv|v)\s*[.)]+\s", rest, re.I):
            continue
        answer = False
        s = SUB.match(rest) or (ROMAN.match(rest) if not (cur and cur["sub"] and cur["sub"] in "abcdefgh") else None)
        if s and num is None and not units and not stem:
            s = None
        if mm := MARKS.search(rest):
            if marks is None:
                marks = float(mm.group(2)) if mm.group(2) else _sum(mm.group(1))
            rest = rest[:mm.start()].strip()
        elif mm := MARKS2.search(rest):
            marks = float(mm.group(1)) if marks is None else marks
            rest = rest[:mm.start()].strip(" -–[(")
        reg = dict(page=ln["page"], rect=ln["rect"])
        if num is not None or s:
            sub = next(g for g in s.groups() if g).lower() if s else None
            body = rest[s.end():].strip() if s else rest
            n = num if num is not None else last
            if s and cur is not None and cur["sub"] is None and cur["number"] == str(n):
                # what we thought was a question is really the stem above (a)
                stem = dict(text=cur["text"], marks=cur["marks"], rule=ANY.search(cur["text"]))
                units.remove(cur)
                stem["regions"] = cur["regions"]
            u = dict(number=str(n), sub=sub, section=section, text=body, marks=marks if marks is not None or sub else group_marks, co=co, bl=bl, group=None, option=None,
                     context=stem["text"] if stem and stem["text"] else None, stemMarks=stem["marks"] if stem else None, page=ln["page"],
                     regions=[reg], gap=num is not None and last and num not in (last, last + 1))
            if stem and stem.get("rule") and sub:
                g = f"q{n}any"
                r = stem["rule"].group(1).lower()
                rules[g] = dict(pick=NUMS.get(r) or int(r), evidence=stem["rule"].group(0))
                u["group"], u["option"] = g, sub
            if pending_or:
                whole = num is not None
                prevs = [x for x in units if x["number"] == units[-1]["number"] and x.get("alt") == units[-1].get("alt")] if whole else [units[-1]]
                if prevs[0]["group"]:
                    g = prevs[0]["group"]; opt = chr(ord(max(x["option"] for x in units if x["group"] == g)) + 1)
                else:
                    gid += 1; g = f"or{gid}"; opt = "B"; rules[g] = dict(pick=1, evidence="OR")
                    for x in prevs: x["group"], x["option"] = g, "A"
                u["group"], u["option"], u["_carry"] = g, opt, whole
                if whole and num == last:
                    u["alt"] = opt
                pending_or = False
            elif units and units[-1].get("_carry") and units[-1]["number"] == str(n) and num is None:
                u["group"], u["option"], u["_carry"], u["alt"] = units[-1]["group"], units[-1]["option"], True, units[-1].get("alt")
            units.append(u); cur = u; last = n
            continue
        if cur is None:
            if num is None and units and not pending_or and marks is not None and units[-1]["marks"] is None and not rest:
                units[-1]["marks"] = marks
            continue
        if am := ANY.search(rest):
            if len(rest) < 80 and cur["marks"] is not None:
                close(); continue
        cur["text"] = (cur["text"] + " " + rest).strip()
        cur["regions"].append(reg)
        cur["marks"] = marks if marks is not None else cur["marks"]
        cur["co"], cur["bl"] = co or cur["co"], bl or cur["bl"]

    head_text = "\n".join(head)
    meta, warnings = metadata(head_text) if source == "EXAM" else (metadata(head_text)[0], [])
    units = _merge_unmarked_subparts(units, source)
    for r in [r for r in rules if r.startswith("s") and r[1:].isalnum()]:
        for u in units:
            if u["section"] == r[1:] and not u["group"]:
                u["group"], u["option"] = r, u["number"]
    if "paper" in rules:
        if any(u["group"] for u in units):
            warnings.append(f"Paper-level choice \"{rules['paper']['evidence']}\" combined with other choices; please review")
            rules.pop("paper")
        else:
            for u in units: u["group"], u["option"] = "paper", u["number"]
    if source == "EXAM":
        _solved(units)
    qs = [_finish(u, i, page_conf, source) for i, u in enumerate(units)]
    if source == "EXAM":
        warnings += _check_totals(qs, rules, meta["maxMarks"])
    if not qs:
        warnings.append("No questions were recognised in this document")
    return dict(meta=meta, questions=qs, choiceRules=rules, sections=sections, warnings=warnings)


def _merge_unmarked_subparts(units, source):
    """'Q3 stem [10] (a).. (b)..' where only the stem has marks: keep it as one 10-mark question."""
    out, i = [], 0
    while i < len(units):
        j = i
        while j < len(units) and units[j]["number"] == units[i]["number"] and units[j].get("alt") == units[i].get("alt"):
            j += 1
        grp = units[i:j]
        if len(grp) > 1 and all(u["marks"] is None for u in grp) and grp[0]["stemMarks"]:
            u = grp[0]
            u["text"] = " ".join([u["context"] or ""] + [f"({x['sub']}) {x['text']}" for x in grp]).strip()
            u["marks"], u["sub"], u["context"] = u["stemMarks"], None, None
            u["regions"] = [r for x in grp for r in x["regions"]]
            grp = [u]
        out += grp
        i = j
    return out


ANSWER = re.compile(r"\s(?:Solution|Soln?|Answer|Ans)\s*[:.]\s*(?:Question / Solution\s*)?")
COLUMN_HEAD = re.compile(r"\s*(?:Question\s*/\s*Solution|SECTION\W{0,4}[A-E]\b[^.]{0,40}$)")


def _solved(units) -> None:
    """A paper with worked answers prints each answer under its question. Keep them apart: `text` stays the question."""
    if sum(bool(ANSWER.search(u["text"])) for u in units) < max(3, .4 * len(units)):
        return
    for u in units:
        if (m := ANSWER.search(u["text"])) and m.start() > 8:
            u["solution"] = COLUMN_HEAD.sub("", u["text"][m.end():]).strip() or None
            u["text"] = COLUMN_HEAD.sub("", u["text"][:m.start()]).strip()


def _finish(u, i, page_conf, source):
    text = re.sub(r"\s+", " ", u["text"]).strip()
    typ, isnum = classify(text)
    regions: dict = {}
    for r in u["regions"]:
        k = (r["page"], round(r["rect"][0] > .42 and r["rect"][0], 1))
        a = regions.get(k)
        regions[k] = r["rect"] if a is None else [min(a[0], r["rect"][0]), min(a[1], r["rect"][1]), max(a[2], r["rect"][2]), max(a[3], r["rect"][3])]
    conf = page_conf.get(u["page"], 1.0)
    if source == "EXAM" and u["marks"] is None: conf -= .25
    if u["gap"]: conf -= .2
    if len(text) < 12: conf -= .3
    printed = BLOOM.get(u["bl"]) if u["bl"] else None
    label = f"Q{u['number']}" + (f"({u['sub']})" if u["sub"] else "") + (" (alternative)" if u.get("alt") and u["alt"] != "A" else "")
    return dict(order=i, section=u["section"], number=u["number"], sub=u["sub"], label=label, context=u["context"], text=text, marks=u["marks"], type=typ,
                isNumerical=isnum, bloom=printed or bloom_from_verb(text), bloomPrinted=bool(printed), courseOutcome=u["co"], choiceGroup=u["group"],
                choiceOption=u["option"], page=u["page"], regions=[dict(page=k[0], rect=[round(v, 5) for v in r]) for k, r in regions.items()],
                confidence=round(max(.05, conf), 3), **({"solution": u["solution"]} if u.get("solution") else {}))


def obtainable(qs, rules) -> float:
    """Marks a student can actually obtain once internal choices are respected."""
    total, groups = 0.0, {}
    for q in qs:
        if q["choiceGroup"]:
            o = groups.setdefault(q["choiceGroup"], {})
            o[q["choiceOption"]] = o.get(q["choiceOption"], 0) + (q["marks"] or 0)
        else:
            total += q["marks"] or 0
    return total + sum(sum(sorted(o.values(), reverse=True)[:rules.get(g, {}).get("pick", 1)]) for g, o in groups.items())


def _check_totals(qs, rules, max_marks):
    w = []
    missing = [q["label"] for q in qs if q["marks"] is None]
    if missing:
        w.append("Marks not found for " + ", ".join(missing))
    if max_marks and qs and not missing:
        got = obtainable(qs, rules)
        if abs(got - max_marks) > .01:
            w.append(f"Extracted marks add up to {got:g} but the paper prints {max_marks}")
    return w
