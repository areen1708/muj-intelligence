"""Measure the pipeline against hand-labelled synthetic fixtures. Prints and writes docs/EVALUATION.md.

Fixtures were authored for this project, so these numbers show the pipeline works on known layouts;
they are NOT an estimate of accuracy on real scanned MUJ papers.
"""
import json, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services/ai"))
import pymupdf
from rapidfuzz import fuzz
from app import mapping, questions as qp, semantics as sem, syllabus
from app.extract import extract, to_pdf
from app.text import key

FX = ROOT / "tests/fixtures/generated"
truth = json.loads((FX / "truth.json").read_text())
_cache = {}


def pages(name):
    if name not in _cache:
        ext = name.rsplit(".", 1)[1]; d = (FX / name).read_bytes()
        _cache[name] = extract(d, ext, to_pdf(d, ext))["pages"]
        for p in _cache[name]:
            p["id"] = f"{name}#{p['number']}"
            for b in p["blocks"]: b["id"] = f"{p['id']}#{b['order']}"
    return _cache[name]


def topics():
    s, out = syllabus.parse_syllabus(pages("CSC2201_Course_Handout.pdf")), []
    for m in s["modules"]:
        for t in m["topics"]:
            for x, par in [(t, None)] + [(c, t["name"]) for c in t["children"]]:
                out.append(dict(id=x["name"], name=x["name"], aliases=[a["alias"] for a in x["aliases"]], module=m["title"], parentId=par,
                                prerequisites=[d["prerequisite"] for d in s["dependencies"] if d["topic"] == x["name"]]))
    return out


def catalogue_topics():
    """Official Semester 4 topics of the subjects used in pairs.json, exactly as the app seeds them."""
    out = []
    for sub in json.loads((ROOT / "apps/api/src/data/semester4.json").read_text())["subjects"]:
        if sub["kind"] != "THEORY": continue
        for title, body in sub["modules"]:
            for t in syllabus.parse_topics(body):
                for x, par in [(t, None)] + [(c, t["name"]) for c in t["children"]]:
                    out.append(dict(id=f"{sub['code']}:{x['name']}", name=x["name"], aliases=[a["alias"] for a in x["aliases"] + syllabus.curated_aliases(x["name"], [])], module=title, parentId=par and f"{sub['code']}:{par}", prerequisites=[]))
    return out


def prf(tp, fp, fn):
    p, r = tp / max(1, tp + fp), tp / max(1, tp + fn)
    return p, r, 2 * p * r / max(1e-9, p + r)


def main():
    t0, rows, detail = time.time(), [], []
    n = found = text_ok = num_ok = marks_ok = marks_n = type_ok = choice_ok = meta_ok = meta_n = 0
    bank = []
    for name, t in truth.items():
        f = f"{name}.docx" if "Assignment" in name else f"{name}.pdf"
        r = qp.parse_questions(pages(f), "EXAM" if "exam" in t else "ASSIGNMENT")
        got = {(q["number"], q["sub"]): q for q in r["questions"]}
        n += len(t["questions"])
        if "exam" in t:
            for a, b in (("examType", "exam"), ("academicYear", "year"), ("durationMinutes", "duration"), ("maxMarks", "max")):
                meta_n += 1; meta_ok += r["meta"][a] == t[b]
        for q in t["questions"]:
            g = got.get((q["number"], q["sub"]))
            if not g:
                detail.append(f"{name}: Q{q['number']}{q['sub'] or ''} not extracted"); continue
            found += 1; num_ok += 1
            text_ok += fuzz.ratio(g["text"], q["text"]) >= 97
            if "exam" in t: marks_n += 1; marks_ok += g["marks"] == q["marks"]
            type_ok += g["type"] == q["type"]; choice_ok += bool(g["choiceGroup"]) == bool(q["group"])
            if g["type"] != q["type"]: detail.append(f"type: \"{q['text']}\" labelled {q['type']}, got {g['type']}")
            bank.append({**g, "id": f"{name}/{g['label']}", "truth": set(q["topics"]), "exam": "exam" in t})
        extra = len(r["questions"]) - len([1 for q in t["questions"] if (q["number"], q["sub"]) in got])
        if extra: detail.append(f"{name}: {extra} spurious questions")
    pct = lambda a, b: f"{100 * a / b:.1f}% ({a}/{b})"
    rows += [("Question extraction (found)", pct(found, n)), ("Question text ≥97% match", pct(text_ok, n)), ("Question numbering", pct(num_ok, n)), ("Marks", pct(marks_ok, marks_n)),
             ("Internal choice detection", pct(choice_ok, n)), ("Question type", pct(type_ok, n)), ("Exam metadata fields", pct(meta_ok, meta_n))]

    ts = topics(); tp = fp = fn = 0
    for q, a in zip(bank, sem.assign_topics(bank, ts)):
        g = {x["topicId"] for x in a["topics"]}
        q["topicIds"] = [x["topicId"] for x in a["topics"]]; q["primaryTopicId"] = q["topicIds"][0] if q["topicIds"] else None
        tp += len(g & q["truth"]); fp += len(g - q["truth"]); fn += len(q["truth"] - g)
        if g != q["truth"]: detail.append(f"topics: \"{q['text'][:90]}\" labelled {sorted(q['truth'])}, got {sorted(g)}")
    p, r, f = prf(tp, fp, fn); rows.append(("Topic classification", f"precision {p:.3f}, recall {r:.3f} (n={len(bank)} questions)"))

    cat = catalogue_topics()
    pairs = json.loads((Path(__file__).parent / "pairs.json").read_text())["pairs"]
    for split in ("dev", "test"):
        tp = fp = fn = 0
        sel = [x for x in pairs if x["split"] == split]
        for x in sel:
            qs = [dict(id="a", text=x["a"]), dict(id="b", text=x["b"])]
            for q, a in zip(qs, sem.assign_topics(qs, cat)):
                q["topicIds"] = [y["topicId"] for y in a["topics"] if y["method"] == "PHRASE"]; q["primaryTopicId"] = (q["topicIds"] or [None])[0]
            res, _ = sem.similarities(qs, cat)
            got = bool(res and res[0]["category"] in sem.STRONG)
            tp += got and x["same"]; fp += got and not x["same"]; fn += (not got) and x["same"]
            if got != x["same"]: detail.append(f"pair[{split}] expected same={x['same']}: \"{x['a']}\" / \"{x['b']}\" → {res[0]['category'] if res else None} {res[0]['components'] if res else ''}")
        p, r, f = prf(tp, fp, fn); rows.append((f"Semantic matching ({split}, {len(sel)} pairs)", f"precision {p:.3f}, recall {r:.3f}, F1 {f:.3f}"))

    decks = ["CSC2201_Lecture_07_Memory_Management.pptx", "CSC2201_Lecture_05_Processes_and_Deadlock.pdf", "CSC2201_Lecture_09_File_and_Disk.pptx"]
    want = {"Paging": {"Paging", "Address Bits in Paging"}, "Segmentation": {"Segmentation"}, "Demand paging": {"Demand Paging"}, "Page replacement policies": {"Page Replacement Policies"}, "Thrashing": {"Thrashing"}, "Swapping": {"Swapping"},
            "Contiguous memory allocation": {"Contiguous Memory Allocation"}, "Allocation methods": {"File Allocation Methods"}, "Free space management": {"Free Space Management"}, "Disk scheduling algorithms": {"Disk Scheduling Algorithms"},
            "Scheduling algorithms": {"CPU Scheduling Algorithms"}, "Critical section problem": {"Critical Section Problem"}, "Peterson solution": {"Critical Section Problem"}, "Semaphores": {"Semaphores"}, "Classical problems of synchronization": {"Semaphores"},
            "Methods for handling deadlock": {"Methods for Handling Deadlock"}, "Deadlock": {"Methods for Handling Deadlock"}, "Process concept": {"Process Concept"}}
    best, ann_n, ann_ok = {}, 0, 0
    for d in decks:
        m = mapping.map_document(pages(d), ts, bank); byid = {p["id"]: p for p in pages(d)}
        raw = (FX / d).read_bytes(); doc = pymupdf.open(stream=to_pdf(raw, d.rsplit(".", 1)[1]), filetype="pdf")
        for x in m["questionPages"]:
            if x["score"] > best.get(x["questionId"], (0,))[0]: best[x["questionId"]] = (x["score"], byid[x["pageId"]]["title"])
        for a in m["annotations"]:
            if a["target"] != "PHRASE": continue
            # Placement check: independently read the PDF text under the stored rectangles.
            pg = doc[byid[a["pageId"]]["number"] - 1]; under = ""
            for x0, y0, x1, y1 in a["rects"]:
                rc = pymupdf.Rect(x0 * pg.rect.width, y0 * pg.rect.height, x1 * pg.rect.width, y1 * pg.rect.height) * pg.derotation_matrix
                rc.normalize(); under += " " + pg.get_textbox(rc + (-1, -1, 1, 1))
            ann_n += 1; ok = key(a["text"]) in key(under); ann_ok += ok
            if not ok: detail.append(f"annotation misplaced: {a['text']} / {under.strip()}")
    sl_n = sl_ok = 0
    for q in bank:
        exp = set().union(*(want.get(t, set()) for t in q["truth"]))
        if not exp: continue
        sl_n += 1; g = best.get(q["id"], (0, None))[1]; sl_ok += g in exp
        if g not in exp: detail.append(f"slide: \"{q['text'][:80]}\" expected {sorted(exp)}, got {g}")
    rows += [("Question → slide (top-1)", pct(sl_ok, sl_n)), ("Annotation rectangle covers its phrase", pct(ann_ok, ann_n))]
    ocr = pages("CSC2201_MAKEUP_2022-23_scanned.pdf"); got = key(ocr[0]["text"]); exp = [w for q in truth["CSC2201_MAKEUP_2022-23_scanned"]["questions"] for w in key(q["text"]).split()]
    ok = sum(w in got.split() for w in exp); rows.append(("OCR word recall (clean 200 dpi scan)", pct(ok, len(exp))))
    md = ["# Measured accuracy", "", "Generated by `npm run evaluate`. **All inputs are synthetic fixtures written for this project**, so these figures verify behaviour on known layouts and say nothing about real MUJ scans. Label a sample of real papers and extend `tests/evaluation` before quoting accuracy.", "",
          "Semantic-matching thresholds were tuned on the *dev* pairs only; *test* is the number to look at.", "", "| Metric | Result |", "|---|---|", *[f"| {a} | {b} |" for a, b in rows], "", "## Every miss", "", *([f"- {d}" for d in detail] or ["None"]), ""]
    (ROOT / "docs/EVALUATION.md").write_text("\n".join(md))
    print("\n".join(md)); print(f"{time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
