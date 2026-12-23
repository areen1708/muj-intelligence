"""Decide subject, resource type, exam and year of a file from its path and its first pages.

Every decision carries its evidence. When the evidence is missing or contradicts itself the field stays None, and the
importer asks the person instead of filing the document under a guess.
"""
from __future__ import annotations

import io
import re

import docx
import pymupdf
from pptx import Presentation

from .extract import IMAGES, ExtractionError, ocr_words, to_pdf
from .questions import metadata
from .semantics import topic_hits
from .text import tokens

HEAD_LINES = 14
CODE = re.compile(r"(?<![A-Z0-9])([A-Z]{2,4})[\s-]?(\d{4})(?!\d)")
ABBR = {"OS": "operating systems", "DAA": "design and analysis of algorithms", "CN": "computer networks", "AI": "artificial intelligence", "TRW": "technical report writing"}
MONTH = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}


def read_head(data: bytes, ext: str) -> tuple[str, bool, bool]:
    """Text of the first three pages, whether it is a slide deck, and whether OCR was needed."""
    try:
        if ext == "pptx":
            out = []
            for s in list(Presentation(io.BytesIO(data)).slides)[:12]:
                out += [sh.text_frame.text for sh in s.shapes if sh.has_text_frame]
            return "\n".join(out), True, False
        if ext == "docx":
            d = docx.Document(io.BytesIO(data))
            return "\n".join([p.text for p in d.paragraphs[:150]] + [" ".join(c.text for c in r.cells) for t in d.tables[:3] for r in t.rows]), False, False
    except Exception as e:
        raise ExtractionError(f"The file could not be opened: {e}") from e
    pdf = to_pdf(data, ext)
    try:
        doc = pymupdf.open(stream=pdf, filetype="pdf")
    except Exception as e:
        raise ExtractionError(f"Unreadable PDF: {e}") from e
    if doc.needs_pass:
        raise ExtractionError("This PDF is password protected. Import an unprotected copy.")
    if not doc.page_count:
        return "", False, False
    deck = ext == "ppt" or doc[0].rect.width > doc[0].rect.height * 1.15 and ext not in IMAGES
    n = min(doc.page_count, 12 if deck else 3)
    text = "\n".join(doc[i].get_text() for i in range(n))
    if len(text.split()) >= 15:
        return text, deck, False
    lines: dict = {}
    for w in ocr_words(doc[0])[0]:
        lines.setdefault((w[5], w[6]), []).append(w[4])
    return "\n".join(" ".join(x) for x in lines.values()), deck, True


def _norm(s: str) -> str:
    return " " + re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", s.lower().replace("&", " and ").replace("laboratory", "lab"))).strip() + " "


def _names(subjects):
    for s in subjects:
        n = _norm(s["name"])
        yield n, s
        if n.endswith("systems "): yield n[:-2] + " ", s
        if n.endswith("systems lab "): yield n.replace("systems lab", "system lab"), s
        if n.endswith("algorithms "): yield n[:-2] + " ", s


def by_name(text: str, subjects: list[dict]) -> dict | None:
    """The one subject named in the text. 'Operating Systems Lab' is the lab, not also the theory course."""
    t, found = _norm(text), {}
    for n, s in sorted(_names(subjects), key=lambda x: -len(x[0])):
        if n in t:
            found[s["id"]] = s; t = t.replace(n, " | ")
    return next(iter(found.values())) if len(found) == 1 else None


def by_code(text: str, subjects: list[dict]) -> tuple[dict | None, str | None]:
    """(subject, printed code). A code that is not in the catalogue is returned without a subject."""
    codes = {c.upper(): s for s in subjects for c in [s["code"], *s["previousCodes"]]}
    seen = [a.upper() + b for a, b in CODE.findall(text)]
    hit = {codes[c]["id"]: (codes[c], c) for c in seen if c in codes}
    if len(hit) == 1:
        return next(iter(hit.values()))
    return None, None


def by_abbreviation(path: str, subjects: list[dict]) -> dict | None:
    words = re.split(r"[^A-Za-z]+", path)
    hit = {ABBR[w] for w in words if w in ABBR}
    if len(hit) != 1:
        return None
    name = hit.pop() + (" lab" if any(w.lower() in ("lab", "laboratory") for w in words) else "")
    return next((s for s in subjects if _norm(s["name"]) == _norm(name)), None)


def by_topics(text: str, subjects: list[dict]) -> tuple[dict | None, list[str]]:
    """The theory course whose syllabus topics clearly dominate: at least four, and twice as many as any other course."""
    toks, scored = tokens(text), []
    for s in subjects:
        if s.get("kind") != "THEORY" or not s["topics"]:
            continue
        hits = topic_hits(toks, s["topics"]); names = {t["id"]: t["name"] for t in s["topics"]}
        scored.append((len(hits), s, [names[i] for i in hits]))
    scored.sort(key=lambda x: -x[0])
    if scored and scored[0][0] >= 4 and (len(scored) == 1 or scored[0][0] >= 2 * scored[1][0]):
        return scored[0][1], scored[0][2]
    return None, []


def category(text: str, ext: str, deck: bool, meta: dict) -> tuple[str | None, str]:
    head = "\n".join([l for l in text.splitlines() if l.strip()][:HEAD_LINES]); h, low = head.lower(), text.lower()
    exam = bool(meta["examType"] or re.search(r"\b(question paper|examination)\b", h))
    if re.search(r"course\s*hand\s*-?out", h) or ("course outcomes" in low and re.search(r"lecture (plan|no)|assessment plan|course plan", low)):
        return "HANDOUT", "titled as a course handout or contains a course plan"
    if re.search(r"scheme of (evaluation|valuation)|marking scheme|solution (set|scheme)|model (answers?|solutions?)|answer key", h):
        return "SOLUTION", "titled as a solution or marking scheme"
    if re.search(r"\blab(oratory)? manual\b|list of experiments", h):
        return "LAB_MANUAL", "titled as a lab manual"
    if ext in ("ppt", "pptx") or deck:
        return ("LECTURE_PPT" if ext in ("ppt", "pptx") else "LECTURE_PDF"), "slide deck"
    if re.search(r"^\s*(home\s*)?assignment\b|\bassignment\s*(no\.?|number|[-:#]?\s*\d)", h, re.M):
        return "ASSIGNMENT", "titled as an assignment"
    if re.search(r"\btutorial\s*(sheet|no\.?|[-:#]?\s*\d)", h):
        return "TUTORIAL", "titled as a tutorial"
    if exam and (meta["maxMarks"] or meta["durationMinutes"] or re.search(r"answer (all|any)|instructions? to candidates", low)):
        return "PYQ", "exam heading with marks, time or instructions"
    return None, ""


def year_from_path(path: str) -> str | None:
    y = re.search(r"(20\d\d)\s*[-–_]\s*(?:20)?(\d\d)(?!\d)", path)
    if y and (int(y.group(1)) + 1) % 100 == int(y.group(2)):
        return f"{y.group(1)}-{y.group(2)}"
    m = re.search(r"(?<![a-z])(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s_\-,.]*(20\d\d)(?!\d)", path, re.I)
    if m:
        s = int(m.group(2)) - (MONTH[m.group(1).lower()] < 7)
        return f"{s}-{(s + 1) % 100:02d}"
    return None


def classify(data: bytes, ext: str, path: str, subjects: list[dict]) -> dict:
    text, deck, ocr = read_head(data, ext)
    head = "\n".join([l for l in text.splitlines() if l.strip()][:HEAD_LINES])
    meta, _ = metadata(text)
    from_path, pc = by_code(path.upper(), subjects)
    how = f"code {pc} in the file or folder name"
    if not from_path:
        from_path, how = by_name(path, subjects), "name in the file or folder"
    if not from_path:
        from_path, how = by_abbreviation(path, subjects), "abbreviation in the file or folder name"
    printed, code = by_code(head, subjects)
    phow = f"code {code} printed on the document"
    if not printed:
        printed, phow = by_name(meta["courseName"] or head, subjects), "course name printed on the document"
    foreign = next((a + b for a, b in CODE.findall(head)), None) if not code else None   # a printed code outside the catalogue
    out = dict(subjectId=None, subjectEvidence="", conflict=None, foreignCode=foreign, ocr=ocr)
    if from_path and printed and from_path["id"] != printed["id"]:
        out["conflict"] = f"the {how} says {from_path['name']}, but the {phow} says {printed['name']}"
    elif from_path or printed:
        s, e = (printed, phow) if printed else (from_path, how)
        out.update(subjectId=s["id"], subjectEvidence=e)
    elif not foreign:
        s, names = by_topics(text, subjects)
        if s: out.update(subjectId=s["id"], subjectEvidence="syllabus topics in the text: " + ", ".join(sorted(names)[:5]))
    cat, ev = category(text, ext, deck, meta)
    if cat is None and out["subjectId"]:
        own = next(x for x in subjects if x["id"] == out["subjectId"])
        questions = len(re.findall(r"[\[(]\s*\d{1,2}\s*(?:marks?|M)?\s*[\])]\s*$|\bmarks\b|\?\s*$|^\s*Q\s*\.?\s*\d", text, re.M | re.I))
        if len(topic_hits(tokens(text), own["topics"])) >= 3 and questions <= 1:
            cat, ev = "LECTURE_PDF", "explains several syllabus topics and asks no questions"
    exam = cat in ("PYQ", "SOLUTION")
    out.update(category=cat, categoryEvidence=ev, examType=meta["examType"] if exam else None, academicYear=year_from_path(path) or ((meta["academicYear"] or year_from_path(head)) if exam else None))
    return out
