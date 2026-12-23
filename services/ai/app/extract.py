"""Document -> pages, blocks and word boxes.

Everything is converted to PDF first (that PDF is what the browser renders), so word boxes come from
exactly the file the student sees. Coordinates are normalised to 0..1 of the *displayed* page, i.e.
after applying the page's own rotation, so zooming in the browser is a plain multiplication.
"""
from __future__ import annotations

import os
import re
import shutil
import statistics
import subprocess
import tempfile
from pathlib import Path

import pymupdf
from pptx import Presentation

OFFICE = {"ppt", "pptx", "doc", "docx"}
IMAGES = {"png", "jpg", "jpeg"}
MATH_FONT = re.compile(r"math|symbol|cmmi|cmsy|cmex", re.I)
BULLET = re.compile(r"^\s*([•●○▪■◦‣–—\-*·§]|\uf0b7|\uf0a7|o(?=\s))\s*")
CODE = re.compile(r"(#include\s*<|\bint main\b|\bvoid\s+\w+\(|\bpublic\s+(class|static)\b|;\s*$|^\s*(MOV|ADD|LOAD|STORE|JMP|LDA|STA)\s+\w+)", re.M)
NUMERIC_HINT = re.compile(r"\b(example|numerical|calculate|find|compute|solve)\b.*\d", re.I | re.S)


class ExtractionError(Exception):
    """A problem with the document itself; the message is safe to show to users."""


def soffice() -> str:
    for c in ("soffice", "libreoffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice"):
        if p := shutil.which(c):
            return p
    raise ExtractionError("LibreOffice is not installed, so Office files cannot be converted")


def to_pdf(data: bytes, ext: str) -> bytes:
    """Return a PDF rendition. The input bytes are never modified."""
    if ext == "pdf":
        return data
    if ext in IMAGES:
        try:
            with pymupdf.open(stream=data, filetype=ext) as img:
                return img.convert_to_pdf()
        except Exception as e:
            raise ExtractionError(f"Unreadable image: {e}") from e
    if ext not in OFFICE:
        raise ExtractionError(f"Unsupported file type: {ext}")
    with tempfile.TemporaryDirectory() as td:
        src = Path(td) / f"in.{ext}"
        src.write_bytes(data)
        # Hidden slides are exported too, so slide N is always PDF page N.
        flt = 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}' if ext.startswith("ppt") else "pdf"
        try:
            # A private profile keeps conversions isolated from each other; macros never run headless.
            r = subprocess.run([soffice(), f"-env:UserInstallation=file://{td}/profile", "--headless", "--norestore",
                                "--convert-to", flt, "--outdir", td, str(src)], capture_output=True, timeout=180)
        except subprocess.TimeoutExpired as e:
            raise ExtractionError("Document conversion timed out after 3 minutes") from e
        out = Path(td) / "in.pdf"
        if not out.exists():
            raise ExtractionError("LibreOffice could not convert this file; it may be corrupted. " + r.stderr.decode(errors="ignore")[-200:])
        return out.read_bytes()


def ocr_words(page) -> tuple[list, float]:
    """Tesseract words as (x0,y0,x1,y1,text,block,line) in displayed-page points, plus mean confidence."""
    tess = shutil.which("tesseract")
    if not tess:
        raise ExtractionError("This page is a scan and Tesseract OCR is not installed")
    dpi = 220
    png = page.get_pixmap(dpi=dpi, colorspace="gray").tobytes("png")
    r = subprocess.run([tess, "-", "-", "-l", "eng", "--psm", "3", "--dpi", str(dpi), "tsv"], input=png, capture_output=True, timeout=180,
                       env={**os.environ, "OMP_THREAD_LIMIT": "1"})  # parallel OCR jobs otherwise fight over every core
    if r.returncode:
        raise ExtractionError("OCR failed: " + r.stderr.decode(errors="ignore")[-200:])
    k, words, conf = 72 / dpi, [], []
    for row in r.stdout.decode("utf8", "ignore").splitlines()[1:]:
        c = row.split("\t")
        if len(c) < 12 or c[0] != "5" or not c[11].strip() or float(c[10]) < 0:
            continue
        x, y, w, h = (int(v) * k for v in c[6:10])
        words.append((x, y, x + w, y + h, c[11], int(c[2]) * 100 + int(c[3]), int(c[4]), float(c[10]) / 100))
        conf.append(float(c[10]) / 100)
    return words, (statistics.mean(conf) if conf else 0.0)


def _union(rects):
    return [min(r[0] for r in rects), min(r[1] for r in rects), max(r[2] for r in rects), max(r[3] for r in rects)]


FORMULA_RE = re.compile(r"[=≈≤≥∑∫√]")
WORDY = re.compile(r"[A-Za-z]{3,}")


def looks_like_formula(text: str, math_font: bool) -> bool:
    if len(text) > 160 or not FORMULA_RE.search(text):
        return math_font and len(text) < 60
    ops = len(re.findall(r"[=+\-×x*/÷^()∑∫√≤≥]", text))
    return ops >= 2 or bool(re.search(r"\blog", text)) or bool(re.match(r"^[^=]{1,45}=[^=]+$", text))


def pptx_info(data: bytes) -> list[dict]:
    """Title, notes, hidden flag and paragraph levels straight from the original presentation."""
    import io
    out = []
    for s in Presentation(io.BytesIO(data)).slides:
        paras = []
        for sh in s.shapes:
            if sh.has_text_frame and sh != s.shapes.title:
                paras += [(p.text.strip(), p.level) for p in sh.text_frame.paragraphs if p.text.strip()]
        out.append(dict(title=s.shapes.title.text.strip() if s.shapes.title is not None else None, paras=paras,
                        notes=s.notes_slide.notes_text_frame.text.strip() if s.has_notes_slide and s.notes_slide.notes_text_frame else None,
                        hidden=s._element.get("show") == "0"))
    return out


def extract(data: bytes, ext: str, pdf: bytes) -> dict:
    try:
        doc = pymupdf.open(stream=pdf, filetype="pdf")
    except Exception as e:
        raise ExtractionError(f"Unreadable PDF: {e}") from e
    if doc.needs_pass:
        raise ExtractionError("This PDF is password protected. Upload an unprotected copy.")
    slides = pptx_info(data) if ext == "pptx" else None
    is_deck = ext in ("ppt", "pptx") or (doc.page_count and doc[0].rect.width > doc[0].rect.height)
    pages = [_page(p, slides[i] if slides and i < len(slides) else None, is_deck) for i, p in enumerate(doc)]
    conf = statistics.mean(p["confidence"] for p in pages) if pages else 0
    return dict(pageCount=doc.page_count, pages=pages, ocrUsed=any(p["ocr"] for p in pages), confidence=round(conf, 4))


def _page(page, slide, is_deck) -> dict:
    W, H = page.rect.width, page.rect.height
    m = page.rotation_matrix  # PyMuPDF reports text in unrotated space; the viewer shows rotated space

    def norm(r):
        r = pymupdf.Rect(r) * m
        r.normalize()
        return [round(max(0, min(1, v)), 5) for v in (r.x0 / W, r.y0 / H, r.x1 / W, r.y1 / H)]

    raw = page.get_text("dict", flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_LIGATURES)
    words = page.get_text("words", flags=pymupdf.TEXTFLAGS_WORDS & ~pymupdf.TEXT_PRESERVE_LIGATURES, sort=False)
    img_rects = [b["bbox"] for b in raw["blocks"] if b["type"] == 1]
    img_area = sum(pymupdf.Rect(r).get_area() for r in img_rects) / max(1, W * H)
    ocr, conf = False, 1.0
    lines = []  # dict(text, words, bbox, size, bold, math, key)
    if len("".join(w[4] for w in words)) < 25 and img_area > .3:
        ocr = True
        ow, conf = ocr_words(page)
        groups: dict = {}
        for w in ow:
            groups.setdefault((w[5], w[6]), []).append(w)
        for k, ws in groups.items():
            nw = [[w[4], *(round(v, 5) for v in (w[0] / W, w[1] / H, w[2] / W, w[3] / H))] for w in ws]
            lines.append(dict(text=" ".join(w[4] for w in ws), words=nw, bbox=_union([w[1:] for w in nw]), size=(ws[0][3] - ws[0][1]),
                              bold=False, math=False, block=k[0], conf=statistics.mean(w[7] for w in ws)))
    else:
        by_line: dict = {}
        for w in words:
            by_line.setdefault((w[5], w[6]), []).append([w[4], *norm(w[:4])])
        for bi, b in enumerate(raw["blocks"]):
            if b["type"] != 0:
                continue
            for li, l in enumerate(b["lines"]):
                ws = by_line.get((b["number"], li))
                spans = [s for s in l["spans"] if s["text"].strip()]
                if not ws or not spans:
                    continue
                big = max(spans, key=lambda s: len(s["text"]))
                lines.append(dict(text=" ".join(w[0] for w in ws), words=ws, bbox=_union([w[1:] for w in ws]), size=big["size"],
                                  bold=bool(big["flags"] & 16) or "bold" in big["font"].lower(), math=any(MATH_FONT.search(s["font"]) for s in spans),
                                  block=b["number"], conf=1.0))
    body = statistics.median([l["size"] for l in lines]) if lines else 10
    lv = {t: v for t, v in slide["paras"]} if slide else {}
    title_idx = _title_index(lines, slide, body, is_deck)

    blocks = []
    for i, l in enumerate(lines):
        t = l["text"]
        bm = BULLET.match(t)
        ws = l["words"]
        if bm:
            t = t[bm.end():]
            ws = ws[1:] if ws and BULLET.fullmatch(ws[0][0] + " ") else ws
        if not t.strip() or not ws:
            continue
        cont = blocks and not bm and i != title_idx and blocks[-1]["_b"] == l["block"] and blocks[-1]["kind"] in ("bullet", "paragraph", "title") \
            and abs(blocks[-1]["_s"] - l["size"]) < .6 and l["bbox"][1] - blocks[-1]["bbox"][3] < .03 and not (is_deck and t in lv) \
            and (l["bbox"][1] > blocks[-1]["_y"] + .004)
        if is_deck and cont and blocks[-1]["kind"] == "title" and title_idx != i - 1:
            cont = False
        if cont:
            p = blocks[-1]
            p["text"] += " " + t; p["words"] += ws; p["bbox"] = _union([p["bbox"], l["bbox"]]); p["_y"] = l["bbox"][1]
            continue
        kind = "title" if i == title_idx else "heading" if (l["size"] > body * 1.15 or (l["bold"] and len(t) < 90)) and not is_deck \
            else "bullet" if bm or (is_deck and slide) else "paragraph"
        blocks.append(dict(kind=kind, level=lv.get(t.strip(), 0), text=t, words=list(ws), bbox=_union([w[1:] for w in ws]),
                           confidence=round(l["conf"], 3), _b=l["block"], _s=l["size"], _y=l["bbox"][1], _math=l["math"]))
    for b in blocks:
        if b["kind"] in ("bullet", "paragraph") and looks_like_formula(b["text"], b["_math"]):
            b["kind"] = "formula"
        elif b["kind"] in ("bullet", "paragraph") and CODE.search(b["text"]):
            b["kind"] = "code"
    tables = []
    if not ocr:
        try:
            tables = [t.bbox for t in page.find_tables().tables if t.row_count > 1 and t.col_count > 1]
        except Exception:  # table detection is best effort and must not fail the document
            tables = []
    if not ocr:
        for r in img_rects:
            a = pymupdf.Rect(r).get_area() / (W * H)
            if .02 < a < .85:
                blocks.append(dict(kind="image", level=0, text="", words=[], bbox=norm(r), confidence=1.0))
    has_drawing = not tables and _diagram_drawings(page)
    for i, b in enumerate(blocks):
        b["order"] = i
        for k in ("_b", "_s", "_y", "_math"):
            b.pop(k, None)
    text = "\n".join(b["text"] for b in blocks if b["text"])
    title = (slide or {}).get("title") or next((b["text"] for b in blocks if b["kind"] in ("title", "heading")), None)
    return dict(number=page.number + 1, width=round(W, 2), height=round(H, 2), rotation=page.rotation, title=title and title[:200], text=text,
                notes=(slide or {}).get("notes"), hidden=(slide or {}).get("hidden", False), wordCount=len(text.split()),
                hasFormula=any(b["kind"] == "formula" for b in blocks), hasNumerical=bool(NUMERIC_HINT.search(text)),
                hasDiagram=any(b["kind"] == "image" for b in blocks) or has_drawing, hasTable=bool(tables),
                hasCode=any(b["kind"] == "code" for b in blocks), ocr=ocr, confidence=round(conf, 4),
                blocks=blocks)


def _title_index(lines, slide, body, is_deck):
    if not lines:
        return None
    if slide and slide["title"]:
        want = re.sub(r"\W", "", slide["title"]).lower()
        for i, l in enumerate(lines):
            got = re.sub(r"\W", "", l["text"]).lower()
            if got and want.startswith(got):
                return i
    top = [i for i, l in enumerate(lines) if l["bbox"][1] < .35]
    if not top:
        return None
    i = max(top, key=lambda j: (round(lines[j]["size"], 1), -lines[j]["bbox"][1]))
    return i if lines[i]["size"] > body * 1.15 and len(lines[i]["text"]) < 120 else None


def _diagram_drawings(page) -> bool:
    try:
        return len(page.get_drawings()) > 25
    except Exception:
        return False
