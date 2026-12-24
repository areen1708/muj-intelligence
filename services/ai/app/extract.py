"""Document -> pages, blocks and word boxes.

Everything is converted to PDF first (that PDF is what the browser renders), so word boxes come from
exactly the file the student sees. Coordinates are normalised to 0..1 of the *displayed* page, i.e.
after applying the page's own rotation, so zooming in the browser is a plain multiplication.
"""
from __future__ import annotations

import ctypes
import gc
import os
import re
import shutil
import statistics
import subprocess
import tempfile
import textwrap
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pymupdf
from PIL import Image
from pptx import Presentation

from . import grid

OFFICE = {"ppt", "pptx", "doc", "docx"}
IMAGES = {"png", "jpg", "jpeg"}
MATH_FONT = re.compile(r"math|symbol|cmmi|cmsy|cmex", re.I)
GLYPH = re.compile(r"^[\ue000-\uf8ff]+")  # bullet signs of symbol fonts
SIGNS = {0xf0ae: "→", 0xf0ac: "←", 0xf0ab: "↔", 0xf0de: "⇒", 0xf0db: "⇔", 0xf0b3: "≥", 0xf0a3: "≤", 0xf0b9: "≠", 0xf0b4: "×", 0xf0ce: "∈", 0xf0cd: "⊆", 0xf0cc: "⊂", 0xf0c8: "∪", 0xf0c7: "∩", 0xf0a5: "∞", 0xf0b1: "±"}
running_key = lambda t: re.sub(r"\d+", "#", re.sub(r"\s+", " ", t)).strip()
BULLET = re.compile(r"^\s*([•●○▪■◦‣–—\-*·§]|\uf0b7|\uf0a7|o(?=\s))\s*")
CODE = re.compile(r"(#include\s*<|\bint main\b|\bvoid\s+\w+\(|\bpublic\s+(class|static)\b|;\s*$|^\s*(MOV|ADD|LOAD|STORE|JMP|LDA|STA)\s+\w+)", re.M)
NUMERIC_HINT = re.compile(r"\b(example|numerical|calculate|find|compute|solve)\b.*\d", re.I | re.S)


PROMO = re.compile(r"mujstella\.?\s?in\b|mujstella app", re.I)  # stamped on every page of papers shared by that site
TRACKING = re.compile(r"[A-Z0-9]{16,}")


class ExtractionError(Exception):
    """A problem with the document itself; the message is safe to show to users."""


# Documents may link to pictures or files elsewhere. Without this LibreOffice would fetch them from inside our network.
# The picture cache is limited to 100 MB (default 300) so that long slide decks fit on a server with 1 GB; the PDF stays the same.
NO_REMOTE = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Cache/GraphicManager"><prop oor:name="GraphicMemoryLimit" oor:op="fuse"><value>100000000</value></prop></item>
</oor:items>"""


def release() -> None:
    """Give memory back after a document: MuPDF's cache and the C library otherwise keep hundreds of MB,
    and LibreOffice for the next document then no longer fits on a small server."""
    pymupdf.TOOLS.store_shrink(100)
    gc.collect()
    try:
        ctypes.CDLL(None).malloc_trim(0)  # glibc only; macOS has no such function
    except (AttributeError, OSError):
        pass


def soffice() -> str:
    for c in ("soffice", "libreoffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice"):
        if p := shutil.which(c):
            return p
    raise ExtractionError("LibreOffice is not installed, so Office files cannot be converted")


def text_pdf(text: str) -> bytes:
    """Plain text and code, set in a fixed-width font so that indentation survives."""
    lines = [part for line in text.expandtabs(4).splitlines() for part in (textwrap.wrap(line, 95, drop_whitespace=False, subsequent_indent="    ") or [""])]
    with pymupdf.open() as doc:
        for i in range(0, max(len(lines), 1), 58):
            doc.new_page(width=595, height=842).insert_text((40, 50), lines[i:i + 58], fontname="cour", fontsize=9, lineheight=1.4)
        return doc.tobytes()


def to_pdf(data: bytes, ext: str) -> bytes:
    """Return a PDF rendition. The input bytes are never modified."""
    if ext == "pdf":
        return data
    if ext == "txt":
        return text_pdf(data.decode("utf-8-sig", errors="replace"))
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
        user = Path(td) / "profile" / "user"
        user.mkdir(parents=True)
        (user / "registrymodifications.xcu").write_text(NO_REMOTE)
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


def _tesseract(img, dpi: int, psm: int, *extra: str) -> str:
    tess = shutil.which("tesseract")
    if not tess:
        raise ExtractionError("This page is a scan and Tesseract OCR is not installed")
    import io
    b = io.BytesIO(); img.save(b, "PNG")
    r = subprocess.run([tess, "-", "-", "-l", "eng", "--psm", str(psm), "--dpi", str(dpi), *extra], input=b.getvalue(), capture_output=True, timeout=180,
                       env={**os.environ, "OMP_THREAD_LIMIT": "1"})  # parallel OCR jobs otherwise fight over every core
    if r.returncode:
        raise ExtractionError("OCR failed: " + r.stderr.decode(errors="ignore")[-200:])
    return r.stdout.decode(errors="ignore")


def gray(page, dpi: int) -> Image.Image:
    p = page.get_pixmap(dpi=dpi, colorspace="gray", alpha=False)
    return Image.frombytes("L", (p.width, p.height), p.samples)


def ocr_words(img, dpi: int, psm: int = 3, *extra: str) -> tuple[list, float]:
    """Tesseract words as (x0,y0,x1,y1,text,block,line,conf) in points, plus mean confidence."""
    k, words, conf = 72 / dpi, [], []
    for row in _tesseract(img, dpi, psm, "-c", "tessedit_create_tsv=1", *extra).splitlines()[1:]:
        c = row.split("\t")
        if len(c) < 12 or float(c[10]) < 20 or not c[11].strip(" |_~\u2014"):
            continue
        x, y, w, h = (int(v) * k for v in c[6:10])
        text = re.sub(r"^Q([SIlO])(?=[.):]?$)", lambda m: "Q" + dict(S="5", I="1", l="1", O="0")[m.group(1)], c[11])  # "QS." is Q5
        words.append((x, y, x + w, y + h, text, int(c[2]) * 100 + int(c[3]), int(c[4]), float(c[10]) / 100))
        conf.append(float(c[10]) / 100)
    return words, (statistics.mean(conf) if conf else 0.0)


def _read_cells(img, dpi: int, g: dict, words: list) -> list:
    """Read a ruled table cell by cell. Whole-page OCR loses short cells and runs neighbouring columns together."""
    W, H = img.width * 72 / dpi, img.height * 72 / dpi
    edges = [g["left"], g["sno"], *g["late"], g["right"]]
    last = len(edges) - 2

    def read(job):
        n, (y0, y1), c = job
        x0, x1 = edges[c], edges[c + 1]
        a, b = round(x0 * img.width) + 7, round(y0 * img.height) + 6
        cut = img.crop((a, b, max(a + 1, round(x1 * img.width) - 7), max(b + 1, round(y1 * img.height) - 5)))
        old = [w for w in words if x0 <= (w[0] + w[2]) / 2 / W < x1 and y0 <= (w[1] + w[3]) / 2 / H < y1]
        if cut.width < 14 or cut.height < 14 or cut.getextrema()[0] > 150:
            return old
        pad = Image.new("L", (cut.width + 40, cut.height + 40), 255); pad.paste(cut, (20, 20))
        only = {0: "QABCDE0123456789", 1: ""}.get(c, "COABDEGIS0123456789.+*x=-,[]()")
        ws, conf = ocr_words(pad, dpi, 6, *(["-c", "tessedit_char_whitelist=" + only] if only else []))
        if c == 1 and old and conf < statistics.mean(w[7] for w in old) - .05:
            return old
        ink = cut.point(lambda v: 255 * (v < 150)).getbbox() if c != 1 else None

        def close_up():
            """The cell once more, trimmed to its ink and enlarged, as one string."""
            one = Image.new("L", (ink[2] - ink[0] + 60, ink[3] - ink[1] + 60), 255); one.paste(cut.crop(ink), (30, 30))
            got, _ = ocr_words(one.resize((one.width * 3 // 2, one.height * 3 // 2), Image.BICUBIC), dpi, 6 if one.height > one.width else 7, "-c", "tessedit_char_whitelist=" + only)
            return " ".join(w[4] for w in got)

        def single(text):
            y = (b + (ink[1] + ink[3]) / 2) * 72 / dpi
            return [((a + ink[0]) * 72 / dpi, y - 4, (a + ink[2]) * 72 / dpi, y + 4, text, 10 ** 6 + n * 1000, 1, .6)]
        if ink and not ws and not old and ink[2] - ink[0] > 5 and ink[3] - ink[1] > 12:
            text = close_up()
            return single(text) if text else []
        if ink and c == 2 and len(g["late"]) == 2 and len("".join(w[4] for w in ws)) <= 2:
            # A lone digit is easily misread: let three readings vote.
            clean = lambda t: re.sub(r"[^\d+*x=]", "", t)
            mine = clean("".join(w[4] for w in ws))
            votes = Counter(filter(None, (mine, clean(close_up()), clean("".join(w[4] for w in old)))))
            if votes and mine != (win := max(votes, key=lambda k: (votes[k], k == mine))):
                return single(win)
        dx, dy = (a - 20) * 72 / dpi, (b - 20) * 72 / dpi
        return [(w[0] + dx, w[1] + dy, w[2] + dx, w[3] + dy, w[4], 10 ** 6 + n * 1000 + w[5], w[6], w[7]) for w in ws] or old
    # The heading of a paper is laid out in other columns than the questions, so its rows keep the whole-page reading.
    head = [(w[1] + w[3]) / 2 / H for w in words if re.fullmatch(r"\W*SECTION\W*A?.*", w[4])]
    top = min(head) if head and min(head) < .6 and any(re.search(r"UNIVERSITY|Examination|Instructions", w[4]) for w in words) else 0
    spans = [s for s in zip(g["ys"], g["ys"][1:]) if s[1] > top]
    if not spans:
        return words
    jobs = [(i * 8 + c, s, c) for i, s in enumerate(spans) for c in range(last + 1)]
    inside = lambda w: g["left"] <= (w[0] + w[2]) / 2 / W < g["right"] and spans[0][0] <= (w[1] + w[3]) / 2 / H < spans[-1][1]
    with ThreadPoolExecutor(3) as ex:
        got = list(ex.map(read, jobs))
    return [w for w in words if not inside(w)] + [w for ws in got for w in ws]


MARGIN = re.compile(r"^[\[{(|]?(\d{1,2})[\]})/|]$")


def _margin_marks(img, dpi: int, words: list, conf: float) -> tuple[list, float]:
    """Older papers print marks in the right margin without a ruled table. Read those line by line so marks stay beside their question."""
    right = .74 * img.width * 72 / dpi
    lines = Counter((w[5], w[6]) for w in words)
    alone = sum(bool(re.match(r"^(\d[.)]?)?[a-d]\)$", w[4])) and lines[w[5], w[6]] <= 2 and w[0] < .2 * img.width * 72 / dpi for w in words)
    if alone < 2 and sum(bool(MARGIN.match(w[4])) and w[0] > right for w in words) < 2:
        return words, conf
    words, conf = ocr_words(img, dpi, 4)
    out = []
    for w in words:
        m = MARGIN.match(w[4]) if w[0] > right and not (out and out[-1][4].endswith(",")) else None
        if m:  # the brackets are often read as 1 or a slash
            n = m.group(1)
            w = (*w[:4], f"[{n[1:] if len(n) == 2 and n[0] == '1' and w[4][0] == '1' else n}]", *w[5:])
        out.append(w)
    return out, conf


def read_scan(page) -> tuple[list, float, list | None]:
    """OCR one scanned page. Tilted pages are straightened first; the word boxes are mapped back to the page as displayed."""
    dpi, W, H = 220, page.rect.width, page.rect.height
    img, angle, shear = grid.straighten(gray(page, dpi))
    words, conf = ocr_words(img, dpi)
    g = grid.find(img, True) if H > W else None
    rows, back = None, grid.restorer(W, H, angle, shear)
    if g and sum(bool(re.match(r"^\W{0,2}(Q|SECTION)", w[4])) for w in words if w[0] / W < g["sno"] or "SECTION" in w[4]) == 0 \
            and _margin_marks(img, dpi, words, conf)[0] is not words:
        g = None  # an older layout with a box around it, not a table of questions
    if g:
        words = _read_cells(img, dpi, g, words)
        conf = statistics.mean(w[7] for w in words) if words else 0.0
        rows = grid.rows(g, [(w[4], w[0] / W, w[1] / H, w[2] / W, w[3] / H) for w in words],
                         lambda x, y: (lambda p: (p[0] / W, p[1] / H))(back(x * W, y * H)))
    else:
        read = _margin_marks(img, dpi, words, conf)
        if read[0] is not words:
            rows = grid.margin_rows([(w[4], w[0] / W, w[1] / H, w[2] / W, w[3] / H) for w in read[0]])
            if rows:
                words, conf = read
    if angle or shear:
        out = []
        for w in words:
            p = [back(x, y) for x in (w[0], w[2]) for y in (w[1], w[3])]
            out.append((min(q[0] for q in p), min(q[1] for q in p), max(q[0] for q in p), max(q[1] for q in p), *w[4:]))
        words = out
    return words, conf, rows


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
    running = _running(doc) if is_deck else frozenset()
    pages = [_page(p, slides[i] if slides and i < len(slides) else None, is_deck, doc.page_count <= 12, running) for i, p in enumerate(doc)]
    conf = statistics.mean(p["confidence"] for p in pages) if pages else 0
    return dict(pageCount=doc.page_count, pages=pages, ocrUsed=any(p["ocr"] for p in pages), confidence=round(conf, 4))


def _running(doc) -> frozenset:
    """Footers of a slide deck: the same small line (page numbers aside) at the edge of at least 40% of the slides."""
    n = Counter()
    for page in doc:
        H = page.rect.height
        n.update({running_key("".join(s["text"] for s in l["spans"])) for b in page.get_text("dict")["blocks"] if b["type"] == 0 for l in b["lines"]
                  if l["bbox"][1] > .88 * H or l["bbox"][3] < .05 * H})
    return frozenset(k for k, c in n.items() if k and doc.page_count >= 6 and c >= .4 * doc.page_count)


def _page(page, slide, is_deck, short=False, running=frozenset()) -> dict:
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
    ocr, conf, rows = False, 1.0, None
    flat = lambda d: min(abs(d[0]), abs(d[1])) < .05
    slanted = [l for b in raw["blocks"] if b["type"] == 0 for l in b["lines"] if not flat(l["dir"])]
    stamps = Counter("".join(s["text"] for s in l["spans"]).strip() for l in slanted)

    def stamped(l):
        """Watermarks: slanted text repeated on the page, invisible tracking codes and the sharing site's own footer."""
        t = "".join(s["text"] for s in l["spans"]).strip()
        return (not flat(l["dir"]) and stamps[t] > 1) or bool(PROMO.search(t)) or bool(TRACKING.fullmatch(t))
    lines = []  # dict(text, words, bbox, size, bold, math, key)
    seen = sum(len(s["text"].strip()) for b in raw["blocks"] if b["type"] == 0 for l in b["lines"] if not stamped(l) for s in l["spans"])
    scan = seen < 25 and img_area > .3
    if not scan and short and not is_deck and img_area > .6 and shutil.which("tesseract"):
        # A photographed paper with a hidden text layer from a phone app: those layers are often garbled, so read the image itself.
        shown = sum(len(t["chars"]) for t in page.get_texttrace() if t["type"] != 3 and t["opacity"] > .95)
        scan = shown < 25
    if scan:
        ocr = True
        ow, conf, rows = read_scan(page)
        groups: dict = {}
        for w in ow:
            groups.setdefault((w[5], w[6]), []).append(w)
        for k, ws in groups.items():
            nw = [[w[4], *(round(v, 5) for v in (w[0] / W, w[1] / H, w[2] / W, w[3] / H))] for w in ws]
            lines.append(dict(text=" ".join(w[4] for w in ws), words=nw, bbox=_union([w[1:] for w in nw]), size=(ws[0][3] - ws[0][1]),
                              bold=False, math=False, block=k[0], conf=statistics.mean(w[7] for w in ws)))
    else:
        # Words are matched to lines by position: the two listings number blocks differently on pages with pictures.
        printed = [(b, l) for b in raw["blocks"] if b["type"] == 0 for l in b["lines"]]
        by_line: dict = {}
        for w in words:
            cx, cy = (w[0] + w[2]) / 2, (w[1] + w[3]) / 2
            hit = [(abs((l["bbox"][1] + l["bbox"][3]) / 2 - cy), i) for i, (_, l) in enumerate(printed) if l["bbox"][0] - 1 <= cx <= l["bbox"][2] + 1 and l["bbox"][1] - 1 <= cy <= l["bbox"][3] + 1]
            if hit:
                by_line.setdefault(min(hit)[1], []).append([w[4], *norm(w[:4])])
        marker = None  # a bullet sign set on its own, waiting for the text beside it
        for i, (b, l) in enumerate(printed):
                ws = by_line.get(i)
                spans = [s for s in l["spans"] if s["text"].strip()]
                if not ws or not spans or stamped(l) or running_key("".join(s["text"] for s in l["spans"])) in running:
                    continue
                sign = GLYPH.match(ws[0][0])
                if sign:
                    ws = [[ws[0][0][sign.end():], *ws[0][1:]], *ws[1:]] if sign.end() < len(ws[0][0]) else ws[1:]
                    spans = [s for s in spans if GLYPH.sub("", s["text"]).strip()]
                    if not ws or not spans:
                        marker = norm(l["bbox"]); continue
                ws = [[w[0].translate(SIGNS), *w[1:]] for w in ws]
                y0, y1 = min(w[2] for w in ws), max(w[4] for w in ws)
                point = bool(sign) or bool(marker and marker[1] < y1 and marker[3] > y0 and marker[0] < ws[0][1])
                marker = None if point else marker
                big = max(spans, key=lambda s: len(s["text"]))
                lines.append(dict(text=" ".join(w[0] for w in ws), words=ws, bbox=_union([w[1:] for w in ws]), size=big["size"],
                                  bold=bool(big["flags"] & 16) or "bold" in big["font"].lower(), math=any(MATH_FONT.search(s["font"]) for s in spans),
                                  block=b["number"], conf=1.0, point=point))
        if not is_deck and H > W and lines and (g := grid.find(gray(page, grid.DPI), False)):
            rows = grid.rows(g, [w for l in lines for w in l["words"]])
    body = statistics.median([l["size"] for l in lines]) if lines else 10
    lv = {t: v for t, v in slide["paras"]} if slide else {}
    title_idx = _title_index(lines, slide, body, is_deck)

    blocks = []
    right_edge = lambda x0: max((l["bbox"][2] for l in lines if abs(l["bbox"][0] - x0) < .04), default=1)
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
        if is_deck and not ocr:
            # A slide line continues the one above when its first word would not have fitted there.
            p, q = blocks[-1] if blocks else None, lines[i - 1]["bbox"] if i else None
            cont = bool(p) and not bm and not l["point"] and i != title_idx and p["_i"] == i - 1 and abs(p["_s"] - l["size"]) < .6 \
                and (p["kind"] != "title" or abs(p["_s"] - l["size"]) < .1) and 0 < l["bbox"][1] - q[1] < 2 * (q[3] - q[1]) and abs(l["bbox"][0] - p["_x"]) < (.3 if p["kind"] == "title" else .05) \
                and (p["kind"] == "title" or q[2] + ws[0][3] - ws[0][1] + .005 > right_edge(l["bbox"][0]) - .01
                     or t[:1].islower() and q[2] > .75 and len(p["text"].split()) > 4 and not re.search(r"[.:;!?]\s*$", p["text"])) and not re.search(r"[;{}]\s*$", p["text"])
        if cont:
            p = blocks[-1]
            p["text"] += " " + t; p["words"] += ws; p["bbox"] = _union([p["bbox"], l["bbox"]]); p["_y"] = l["bbox"][1]; p["_i"] = i; p["_x"] = l["bbox"][0]
            continue
        kind = "title" if i == title_idx else "heading" if (l["size"] > body * 1.15 or (l["bold"] and len(t) < 90)) and not is_deck \
            else "bullet" if bm or l.get("point") or (is_deck and slide) else "paragraph"
        blocks.append(dict(kind=kind, level=lv.get(t.strip(), 0), text=t, words=list(ws), bbox=_union([w[1:] for w in ws]),
                           confidence=round(l["conf"], 3), _b=l["block"], _s=l["size"], _y=l["bbox"][1], _math=l["math"], _i=i, _x=l["bbox"][0]))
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
        for k in ("_b", "_s", "_y", "_math", "_i", "_x"):
            b.pop(k, None)
    text = "\n".join(b["text"] for b in blocks if b["text"])
    title = (slide or {}).get("title") or next((b["text"] for b in blocks if b["kind"] in ("title", "heading")), None)
    return dict(number=page.number + 1, width=round(W, 2), height=round(H, 2), rotation=page.rotation, title=title and title[:200], text=text,
                notes=(slide or {}).get("notes"), hidden=(slide or {}).get("hidden", False), wordCount=len(text.split()),
                hasFormula=any(b["kind"] == "formula" for b in blocks), hasNumerical=bool(NUMERIC_HINT.search(text)),
                hasDiagram=any(b["kind"] == "image" for b in blocks) or has_drawing, hasTable=bool(tables),
                hasCode=any(b["kind"] == "code" for b in blocks), ocr=ocr, confidence=round(conf, 4),
                blocks=blocks, grid=rows)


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
