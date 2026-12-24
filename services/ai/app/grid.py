"""Ruled exam-paper tables: number | question | marks | CO.

University papers are printed as one table whose number and marks are centred vertically in their cell, so reading
line by line mixes neighbouring questions. The ruled lines say exactly which words belong together. They are found in
the rendered page, which works the same for digital PDFs and for scans (including slightly rotated ones).
"""
from __future__ import annotations

import math
import re

import numpy as np
from PIL import Image, ImageFilter

DPI = 110
CO = re.compile(r"\bC[O0Q]\s*-?\s*\d|\b[A-Z]{2,4}\s?\d{4}\.\d", re.I)


def _sharpest(score, span, step):
    best = max(np.arange(-span, span + step / 2, step), key=score)
    return float(max(np.arange(best - step * .8, best + step * .81, step / 5), key=score))


def straighten(gray: Image.Image) -> tuple[Image.Image, float, float]:
    """Undo the tilt of a scan and the slant of a photo: (image, rotation in degrees, horizontal shear)."""
    h0 = max(1, gray.height * 500 // gray.width)
    ink = Image.fromarray(((np.asarray(gray.resize((500, h0))) < 140) * 255).astype("uint8"))

    def rough(axis, make):
        def f(v):
            r = np.asarray(make(v)).sum(axis=axis, dtype="float64")
            return float((np.diff(r) ** 2).sum())
        return f
    rot = lambda a: ink.rotate(a, fillcolor=0)
    f = rough(1, rot); a = _sharpest(f, 8, .5)
    if abs(a) < .15 or f(a) < 1.05 * f(0):
        a = 0.0
    ink = rot(a)
    shear = lambda k: ink.transform(ink.size, Image.AFFINE, (1, k, -k * h0 / 2, 0, 1, 0), fillcolor=0)
    f = rough(0, shear); k = _sharpest(f, .04, .005)
    if abs(k) < .002 or f(k) < 1.05 * f(0):
        k = 0.0
    if a:
        gray = gray.rotate(a, Image.BICUBIC, fillcolor=255)
    if k:
        gray = gray.transform(gray.size, Image.AFFINE, (1, k, -k * gray.height / 2, 0, 1, 0), Image.BICUBIC, fillcolor=255)
    return gray, a, k


def restorer(w: float, h: float, angle: float, k: float):
    """Point mapping from the straightened image back to the page as displayed."""
    t = math.radians(angle); c, s = math.cos(t), math.sin(t); cx, cy = w / 2, h / 2

    def back(x, y):
        x = x + k * (y - cy)
        return cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c
    return back


def _close(a, gap, axis):
    """Bridge short breaks along an axis, as found in faded scans."""
    a = np.moveaxis(a, axis, -1).copy()
    n = a.shape[-1]
    idx = np.arange(n)
    prev = np.maximum.accumulate(np.where(a, idx, -10 ** 6), axis=-1)
    nxt = np.minimum.accumulate(np.where(a, idx, 10 ** 6)[..., ::-1], axis=-1)[..., ::-1]
    a |= (nxt - prev) <= gap
    return np.moveaxis(a, -1, axis)


def _long(a, length, axis):
    """Keep only runs at least `length` long."""
    a = np.moveaxis(a, axis, -1)
    n = a.shape[-1]
    idx = np.arange(n)
    start = np.maximum.accumulate(np.where(~a, idx, -1), axis=-1)
    end = np.minimum.accumulate(np.where(~a, idx, n)[..., ::-1], axis=-1)[..., ::-1]
    return np.moveaxis(a & (end - start - 1 >= length), -1, axis)


def _peaks(cover, need, merge):
    out = []
    for i in np.flatnonzero(cover >= need):
        if out and i - out[-1][-1] <= merge:
            out[-1].append(int(i))
        else:
            out.append([int(i)])
    return [max(g, key=lambda k: cover[k]) for g in out]


def find(gray: Image.Image, scan: bool):
    """Columns and row boundaries of the outer table in a straight page image, normalised to 0..1, or None."""
    k = DPI / 72 * 595 / max(1, gray.width)
    if abs(k - 1) > .02:
        gray = gray.resize((round(gray.width * k), round(gray.height * k)), Image.BILINEAR)
    ink = np.asarray(gray, dtype="int16")
    # faint rules in photos are only a little darker than the paper around them
    ink = ink < np.asarray(gray.filter(ImageFilter.BoxBlur(12)), dtype="int16") - 22 if scan else ink < 200
    H, W = ink.shape
    t, gap = (2, 8) if scan else (1, 3)
    # a rule may drift by a pixel or two in a scan: thicken across it before looking for runs
    fat = lambda a, ax: np.any([np.roll(a, s, axis=ax) for s in range(-t, t + 1)], axis=0)
    ver = _long(_close(fat(ink, 1), gap, 0), 30, 0).sum(axis=0) / H
    xs = [x for x in _peaks(ver, .12, 5) if .008 * W < x < .992 * W]
    # The five outer rules (left | number | question | marks | CO) run the full length of the table side by side; rules of tables
    # inside a question are shorter. The marks rule may be absent. Take the best-supported set with plausible widths.
    best = None
    for l in (x for x in xs if x < .22 * W):
        for r in (x for x in xs if x - l > .68 * W):
            w = r - l
            for s in (x for x in xs if .045 * w < x - l < .15 * w):
                for c in (x for x in xs if .045 * w < r - x < .16 * w):
                    for m in (None, *(x for x in xs if .045 * w < c - x < .16 * w)):
                        used = [l, s, c, r] + ([m] if m else [])
                        low = min(ver[x] for x in (s, c))
                        score = sum(min(ver[x], 1.3 * low) for x in used) - (0 if m else .5 * low)
                        if best is None or score > best[0]:
                            best = (score, l, s, m, c, r)
    if not best:
        return None
    _, left, sno, m, co, right = best
    # A question boundary crosses the number column and at least one more; rules printed inside a question do not. The narrow
    # columns are mostly blank, so text is not mistaken for a rule there.
    thick = fat(ink, 0)
    band = lambda a, b: _close(thick[:, a + 2:b - 1], gap, 1).mean(axis=1)
    num, others = band(left, sno), [band(co, right)] + ([band(m, co)] if m else [])
    wide = _long(_close(thick[:, sno + 2:(m or co) - 1], 3 if not scan else 5, 1), 60, 1).mean(axis=1)
    drift = 10 if scan else 4
    near = lambda v: np.max([np.roll(v, s) for s in range(-drift, drift + 1)], axis=0)
    ok = (num >= .75) & (np.any([near(o) >= .7 for o in others], axis=0) | (near(wide) >= .85))
    if scan:  # a broken rule in the number column still counts when the rest of it is clear
        side = np.max([near(o) for o in others], axis=0)
        weak = _peaks(np.where((num >= .5) & (side >= .9) & (num + side + near(wide) >= 1.85), num, 0), .5, 6)
    else:
        weak = []
    ys = _peaks(np.where(ok, num, 0), .75, 6)
    strip = ink[:, left + 3:sno - 2]

    def thin(y):
        """A rule is a few pixels thick; letters centred on the same height are taller strokes."""
        a = strip[max(0, y - 7):y + 8]; c = min(y, 7)
        hit = a[max(0, c - t - 1):c + t + 2].any(axis=0)
        if not hit.any():
            return False
        start = np.maximum(c - t - 1, 0) + np.argmax(a[max(0, c - t - 1):c + t + 2], axis=0)
        up = np.array([np.argmin(np.append(a[:q + 1, x][::-1], False)) for x, q in enumerate(start)])
        down = np.array([np.argmin(np.append(a[q:, x], False)) for x, q in enumerate(start)])
        return ((up + down - 1)[hit] <= 5).mean() >= .6
    ys = [y for y in ys if thin(y)]
    ys = sorted(ys + [y for y in weak if all(abs(y - o) > 10 for o in ys) and thin(y)])
    if len(ys) < 2:
        return None
    return dict(left=left / W, sno=sno / W, late=[x / W for x in (m, co) if x], right=right / W, ys=[y / H for y in ys])


def _lines(words):
    """Words (text, x0, y0, x1, y1, ...) grouped into printed lines."""
    out = []
    for w in sorted(words, key=lambda w: (w[2] + w[4]) / 2):
        c, h = (w[2] + w[4]) / 2, w[4] - w[2]
        if out and c - out[-1]["c"] < .5 * max(h, out[-1]["h"], .006):
            g = out[-1]; g["w"].append(w); n = len(g["w"]); g["c"] += (c - g["c"]) / n; g["h"] = max(g["h"], h)
        else:
            out.append(dict(c=c, h=h, w=[w]))
    return [dict(y=g["c"], x=min(w[1] for w in g["w"]), text=" ".join(w[0] for w in sorted(g["w"], key=lambda w: w[1]))) for g in out]


def rows(g, words, back=None):
    """Fill the grid with words."""
    ys, out = g["ys"], []
    edges = [g["left"], g["sno"], *g["late"], g["right"]]
    late = len(g["late"])
    for y0, y1 in zip(ys, ys[1:]):
        inside = [w for w in words if y0 <= (w[2] + w[4]) / 2 < y1 and g["left"] - .02 <= (w[1] + w[3]) / 2 <= g["right"] + .02]
        cell = [[] for _ in range(2 + late)]
        for w in inside:
            c = (w[1] + w[3]) / 2
            cell[sum(c >= e for e in edges[1:-1])].append(w)
        num, body, *tail = [_lines(c) for c in cell]
        rect = [g["sno"], y0, g["right"], y1]
        ws = [w for w in cell[1]]
        if ws:
            rect = [min(w[1] for w in ws), max(y0, min(w[2] for w in ws)), max(w[3] for w in ws), min(y1, max(w[4] for w in ws))]
        if back:
            p = [back(x, y) for x in (rect[0], rect[2]) for y in (rect[1], rect[3])]
            rect = [min(q[0] for q in p), min(q[1] for q in p), max(q[0] for q in p), max(q[1] for q in p)]
        out.append(dict(num=" ".join(l["text"] for l in num), labels=[dict(y=l["y"], text=l["text"]) for l in num], body=body, tail=tail, full=" ".join(l["text"] for l in _lines(inside)),
                        rect=[round(max(0, min(1, v)), 5) for v in rect]))
    # with a single narrow column its content tells whether it holds marks or outcomes
    if late == 1:
        text = " ".join(l["text"] for r in out for l in r["tail"][0])
        co = len(CO.findall(text)) * 2 >= sum(bool(r["tail"][0]) for r in out)
        for r in out:
            r["tail"] = [[], r["tail"][0]] if co else [r["tail"][0], []]
    return [dict(num=r["num"], labels=r["labels"], body=r["body"], marks=r["tail"][0], co=" ".join(l["text"] for l in r["tail"][1]), full=r["full"], rect=r["rect"]) for r in out]


PART = re.compile(r"^[\W_]{0,3}(?:([1-9S])\W{0,3})?([a-d])\s*[)}]\s*")
BARE = re.compile(r"^[\W_]{0,3}([1-9])\s*[.,]\s*[)}]\s*")
TAIL = re.compile(r"\s*\[(\d[\d+*x=\s]{0,13})\](?=\s|\W*$)")
FOOT = re.compile(r"mujstella|^\W*Page\s*\|?\s*\d*", re.I)


def margin_rows(words):
    """The older layout without rules: "1 a) text [4]". A part starts at its letter, or at the line carrying its marks when the
    letter is unreadable. Same shape as `rows`, plus the part letter."""
    out = []
    for l in _lines(words):
        t = re.sub(r"\s*\|\s*", " ", l["text"]).strip()
        if not t or FOOT.search(t):
            continue
        m, bare = PART.match(t), BARE.match(t)
        tail = TAIL.search(t)
        if tail:
            t = (t[:tail.start()] + " " + t[tail.end():]).strip()
        marks = [dict(y=l["y"], x=.9, text=tail.group(1))] if tail else []
        if m or bare or (tail and len(t) > 25 and not (out and out[-1]["sub"] != "" and not out[-1]["marks"] and len(out[-1]["body"]) < 3)):
            text = t[(m or bare).end():] if m or bare else t
            out.append(dict(num=(m or bare).group(1) or "" if m or bare else "", sub=m.group(2) if m else "a" if bare else None, labels=[], body=[dict(y=l["y"], x=l["x"], text=text)],
                            marks=marks, co="", full=t, rect=[l["x"], max(0, l["y"] - .01), .97, l["y"] + .01], margin=True))
            out[-1]["num"] = out[-1]["num"].replace("S", "5")
        elif not out:
            out.append(dict(num="", sub="", labels=[], body=[dict(y=l["y"], x=l["x"], text=t)], marks=[], co="", full=t, rect=[l["x"], max(0, l["y"] - .01), .97, l["y"] + .01], margin=True))
        else:
            r = out[-1]
            r["marks"] = r["marks"] or marks
            r["body"].append(dict(y=l["y"], x=l["x"], text=t)); r["full"] += " " + t; r["rect"][3] = round(min(1, l["y"] + .01), 5)
    return out if sum(bool(PART.match(r["full"]) or BARE.match(r["full"])) for r in out) >= 1 else None


# ───────────── the same table printed without rules ─────────────
MARK = re.compile(r"^[\[(]?\s*(?:Q\s*[.\-]?\s*([A-E])?|([A-E])\s*[.\-–])\s*[.\-–]?\s*(\d{1,2})\s*[.):]?$", re.I)
HEADING = re.compile(r"^\W*SECTION\W{0,4}[A-E8]\b", re.I)
SNO = re.compile(r"^\W*S\.?\s*No\b", re.I)


def _label(ws, scan=False):
    """The question label a line starts with: ("Q A1" | "QA1" | "A-1" | "Q 1", number of words used), or None."""
    for k in (3, 2, 1):
        t = " ".join(w[0] for w in ws[:k])
        if scan:  # QAi = QA1, OA3 = QA3, QDI = QD1, QAS5 = QA5, "Q7__" = Q7
            t = re.sub(r"(?<=[A-EQ\d])[Iil|!]$", "1", re.sub(r"(?<=[A-E])S(?=5?$)|(?<=^Q)S$", "5", re.sub(r"^[O0©]\W{0,2}(?=[A-E]?\d)", "Q", re.sub(r"[\W_]+$", "", t)))).replace("55", "5")
        if len(ws) >= k and (m := MARK.match(t)) and ws[k - 1][3] - ws[0][1] < .09:
            return f"Q{(m.group(1) or m.group(2) or '').upper()}{int(m.group(3))}", k
        if len(ws) >= k and (m := re.match(r"^([1-4Il!])\s*-\s*([A-E])$", t)):  # "2-A": the first question of the second section
            return f"Q{'ABCD'['1234'.find(m.group(1)) if m.group(1).isdigit() else 0]}{ord(m.group(2)) - 64}", k
    return None


def _joins(a, b):
    """A line that plainly runs on from the one above it, so no question starts there."""
    return .006 if not re.search(r"[.?:;)\]]\W*$", a["text"]) or re.match(r"^\W*[a-z]", b["text"]) else 0.0


def _share(lines, labels, lead):
    """Split a run of printed lines between the labels beside them. Labels are (height, whether it is
    beside the first line of its question rather than the middle); the split whose blocks fit the label heights best wins. With `lead`, lines before the first label may belong
    to the previous page's question. Returns (cost, [number of lines before each label's block ends])."""
    n, k = len(lines), len(labels)
    ys = [l["y"] for l in lines]

    def cost(i, j, at):
        y, top = at
        if i == j:
            return .05
        return abs((ys[i] if top else (ys[i] + ys[j - 1]) / 2) - y)
    run_on = [0.0] + [_joins(a, b) for a, b in zip(lines, lines[1:])] + [0.0]
    best = {(0, 0): (0.0, [])}
    if lead:
        best |= {(0, j): (.002, [j]) for j in range(1, n + 1)}
    for q in range(1, k + 1):
        for j in range(n + 1):
            opts = [(best[(q - 1, i)][0] + cost(i, j, labels[q - 1]) + (run_on[i] if q > 1 or best[(q - 1, i)][1] else 0), best[(q - 1, i)][1] if q > 1 or best[(q - 1, i)][1] else [0], i) for i in range(j + 1) if (q - 1, i) in best]
            if opts:
                c, cuts, _ = min(opts, key=lambda o: o[0])
                best[(q, j)] = (c, cuts + [j])
    return best[(k, n)]


def _level(p):
    """Words of a page with the tilt of a scan taken out, so that a question's number, text and marks share a height; and the tilt."""
    words = [w for b in p["blocks"] for w in b["words"]]
    if not p["ocr"]:
        return words, 0.0
    tilt = []
    for b in p["blocks"]:
        ws = sorted(b["words"], key=lambda w: w[1])
        for i, a in enumerate(ws):
            for z in ws[i + 1:]:
                if z[1] - a[1] > .3 and abs((z[2] + z[4] - a[2] - a[4]) / 2) < .011 + .02 * (z[1] - a[1]):
                    tilt.append(((z[2] + z[4] - a[2] - a[4]) / 2) / ((z[1] + z[3] - a[1] - a[3]) / 2))
    k = float(np.median(tilt)) if len(tilt) > 20 else 0.0
    return [[w[0], w[1], w[2] - k * (w[1] - .5), w[3], w[4] - k * (w[1] - .5), *w[5:]] for w in words], k


def columns(pages):
    """Rows, one list per page and shaped like those of `rows`, for a paper whose question table has no visible rules; None when there is no such table."""
    pg, labels = [], []
    for p in pages:
        ls = []
        for l in _word_lines(_level(p)[0]):
            ls.append(l)
            if l["w"][0][1] < .2 and (m := _label(l["w"], p["ocr"])):
                labels.append((l["w"][0][1], l["w"][m[1] - 1][3], l["w"][m[1]][1] if len(l["w"]) > m[1] else None))
        pg.append(ls)
    if len(labels) < 4:
        return None
    left = float(np.median([a for a, *_ in labels]))
    labels = [x for x in labels if abs(x[0] - left) < .03]
    end = max(b for _, b, _ in labels)
    starts = sorted(c for *_, c in labels if c and c > end)
    if len(labels) < 4 or not starts:
        return None
    sno = (end + starts[0]) / 2
    words = [w for ls in pg for l in ls for w in l["w"]]
    co = [w[1] for w in words if w[1] > .8 and re.match(r"^[cC]{1,2}[Oo0]", w[0])]
    head = [(w[1] + w[3]) / 2 for w in words if w[1] > .7 and re.match(r"^marks?$", w[0], re.I)]
    if len(co) < 3 or not head:
        return None
    co, mid = float(np.median(co)) - .015, float(np.median(head))
    nums = [w[1] for w in words if abs((w[1] + w[3]) / 2 - mid) < .05 and re.match(r"^[\[(]?\d[\d.+*x=]*[\])]?$", w[0])]
    if not nums or co <= mid:
        return None
    late = min(nums) - .004
    band = lambda ws, a, b: [w for w in ws if a <= (w[1] + w[3]) / 2 < b]
    tidy = lambda ws: dict(y=float(np.mean([(w[2] + w[4]) / 2 for w in ws])), x=min(w[1] for w in ws), text=" ".join(w[0] for w in ws), w=ws)

    def build(top):
        total, out = 0.0, []
        for p, ls in zip(pages, pg):
            rows_, seg, lead, scan = [], [], True, p["ocr"]

            def flush():
                nonlocal total, seg
                lab, body, marks, cos = [], [], [], []
                for l in seg:
                    num = band(l["w"], 0, sno)
                    if num and (m := _label(num, scan)):
                        lab.append(dict(y=float((num[0][2] + num[0][4]) / 2), text=m[0]))
                    for ws, to in ((band(l["w"], sno, late), body), (band(l["w"], late, co), marks), (band(l["w"], co, 1.1), cos)):
                        if ws:
                            to.append(tidy(ws))
                if scan and (lab or len(cos) > 1):  # an unreadable number: every question has its outcome (or marks) printed beside it
                    for x in cos + [m for m in marks if re.fullmatch(r"\W*\d[\d+*=]*\W*", m["text"])]:
                        kin = cos if x in cos else marks
                        above = max((o["y"] for o in lab if o["y"] <= x["y"] + .012), default=None)
                        taken = above is None or any(above - .012 <= k["y"] < x["y"] - .012 for k in kin)
                        listed = any(0 < x["y"] - k["y"] < .035 and k["text"].endswith(",") for k in kin)  # "CO1," over "CO3"
                        if taken and not listed and all(abs(x["y"] - o["y"]) > .012 for o in lab):
                            lab.append(dict(y=x["y"], text=""))
                    lab.sort(key=lambda x: x["y"])
                if lab:
                    c, cuts = _share(body, [(x["y"], top and bool(x["text"])) for x in lab], lead and bool(rows_ or out))
                    total += c
                    # an entry of the narrow columns belongs to the question printed beside it
                    own = lambda y: min(range(len(lab)), key=lambda i: abs(lab[i]["y"] - y)) if not top else max([i for i in range(len(lab)) if lab[i]["y"] <= y + .008], default=0)
                    rest = body[:cuts[0]]
                    if rest:
                        rows_.append(_row("", [], rest, [], []))
                    for i, x in enumerate(lab):
                        rows_.append(_row(x["text"], [x], body[cuts[i]:cuts[i + 1]], [m for m in marks if own(m["y"]) == i], [m for m in cos if own(m["y"]) == i]))
                elif body and out:
                    rows_.append(_row("", [], body, marks, cos))
                elif seg:
                    rows_.append(_row("", [], [tidy(l["w"]) for l in seg], [], []))
                seg = []
            for l in ls:
                t = " ".join(w[0] for w in l["w"])
                if HEADING.match(t) or SNO.match(t) or re.match(r"^\W*OR\W*$", t):
                    flush(); lead = False
                    rows_.append(_row("", [], [tidy(l["w"])], [], []))
                else:
                    seg.append(l)
            flush()
            out.append(rows_)
        return total, out
    return min(build(True), build(False), key=lambda r: r[0])[1]


def _word_lines(words):
    """Printed lines, words left to right. Narrow table cells keep their own line when they sit between two lines of text."""
    out = []
    for w in sorted(words, key=lambda w: (w[2] + w[4]) / 2):
        c, h = (w[2] + w[4]) / 2, max(w[4] - w[2], .006)
        if out and c - out[-1]["c"] < .35 * h:
            g = out[-1]; g["w"].append(w); g["c"] += (c - g["c"]) / len(g["w"])
        else:
            out.append(dict(c=c, w=[w]))
    for g in out:
        g["w"].sort(key=lambda w: w[1])
    return out


def _row(num, labels, body, marks, co):
    ws = [w for l in body for w in l["w"]]
    lines = [dict(y=l["y"], x=l["x"], text=l["text"]) for l in body]
    rect = [min(w[1] for w in ws), min(w[2] for w in ws), max(w[3] for w in ws), max(w[4] for w in ws)] if ws else [0, labels[0]["y"] if labels else 0, 1, labels[0]["y"] + .01 if labels else 0]
    return dict(num=num, labels=labels, body=lines, marks=[dict(y=l["y"], x=l["x"], text=l["text"]) for l in marks], co=" ".join(l["text"] for l in co),
                full=" ".join([num] * bool(num) + [l["text"] for l in lines] + [l["text"] for l in marks + co]), rect=[round(max(0, min(1, v)), 5) for v in rect])
