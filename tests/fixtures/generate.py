"""Generate SYNTHETIC fixture documents. Usage: python tests/fixtures/generate.py [outdir]"""
import io, json, sys
from pathlib import Path

import docx
import pymupdf
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.util import Emu, Inches, Pt
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import (BaseDocTemplate, Frame, NextPageTemplate, FrameBreak, PageTemplate, Paragraph,
                                SimpleDocTemplate, Spacer, Table, TableStyle)

sys.path.insert(0, str(Path(__file__).parent))
import content as C

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "generated"
S = getSampleStyleSheet()
BODY = ParagraphStyle("b", parent=S["Normal"], fontName="Times-Roman", fontSize=11, leading=15)
MID = ParagraphStyle("m", parent=BODY, alignment=TA_CENTER)
BOLD = ParagraphStyle("bb", parent=MID, fontName="Times-Bold", fontSize=13, leading=17)
H = ParagraphStyle("h", parent=BODY, fontName="Times-Bold", fontSize=12, spaceBefore=8)
NOTE = ParagraphStyle("n", parent=MID, fontSize=8, textColor=colors.grey)
EXAM_NAME = {"ETE": "End Term Examination", "MTE": "Mid Term Examination", "MAKEUP": "Make-up Examination"}


def header(p):
    dur = {180: "3 Hours", 90: "90 Minutes"}[p["duration"]]
    return [Paragraph(C.LABEL, NOTE), Paragraph("MANIPAL UNIVERSITY JAIPUR", BOLD),
            Paragraph(f"{EXAM_NAME[p['exam']]}, Academic Year {p['year']}", MID),
            Paragraph("Course Code: CSC2201 &nbsp;&nbsp; Course Name: Operating Systems", MID),
            Paragraph(f"Semester: IV &nbsp;&nbsp; Date: {p['date']}", MID),
            Paragraph(f"Duration: {dur} &nbsp;&nbsp; Max. Marks: {p['max']}", MID), Spacer(1, 10)]


def lines(p):
    """Yield (kind, prefix, text, marks) in reading order, with OR separators."""
    prev = None
    for q in p["questions"]:
        if q["group"] and prev and prev["group"] == q["group"] and prev["option"] != q["option"]:
            yield "or", "", "OR", None, q
        first = not prev or prev["number"] != q["number"]
        pre = (f"Q{q['number']}. " if first else "") + (f"({q['sub']}) " if q["sub"] else "")
        yield "q", pre, q["text"], q["marks"], q
        prev = q


def single(p, path, fmt="[{}]"):
    fl = header(p) + [Paragraph("Instructions: Answer all questions. Missing data may be suitably assumed.", BODY), Spacer(1, 6)]
    for kind, pre, text, marks, _ in lines(p):
        fl.append(Paragraph("OR", BOLD) if kind == "or" else Paragraph(f"{pre}{text} {fmt.format(marks) if marks else ''}", BODY))
        fl.append(Spacer(1, 6))
    SimpleDocTemplate(str(path), pagesize=A4, title="", invariant=1).build(fl)


def table(p, path):
    rows = [["Q. No.", "Question", "Marks", "CO", "BL"]]
    for _, pre, text, marks, q in lines(p):
        rows.append([pre.strip().rstrip("."), Paragraph(text, BODY), str(marks), q["co"], q["bl"]])
    t = Table(rows, colWidths=[50, 330, 40, 35, 30], repeatRows=1)
    t.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), .5, colors.black), ("VALIGN", (0, 0), (-1, -1), "TOP"), ("FONT", (0, 0), (-1, 0), "Times-Bold")]))
    SimpleDocTemplate(str(path), pagesize=A4, invariant=1).build(header(p) + [t])


def two_column(p, path):
    d = BaseDocTemplate(str(path), pagesize=A4, invariant=1)
    w, h = A4
    top = Frame(50, h - 190, w - 100, 150, id="top")
    L, R = Frame(50, 60, (w - 120) / 2, h - 260, id="l"), Frame(w / 2 + 10, 60, (w - 120) / 2, h - 260, id="r")
    d.addPageTemplates([PageTemplate("p", [top, L, R])])
    fl = header(p) + [FrameBreak()]
    qs = list(lines(p))
    for i, (_, pre, text, marks, _) in enumerate(qs):
        if i == (len(qs) + 1) // 2:
            fl.append(FrameBreak())
        fl += [Paragraph(f"{pre}{text} ({marks} Marks)", BODY), Spacer(1, 14)]
    d.build(fl)


def scanned(p, path):
    tmp = io.BytesIO()
    single(p, tmp_path := path.with_suffix(".tmp.pdf"))
    src, out = pymupdf.open(tmp_path), pymupdf.open()
    for page in src:
        pix = page.get_pixmap(dpi=200, colorspace="gray")
        img = Image.frombytes("L", (pix.width, pix.height), pix.samples).rotate(0.4, fillcolor=255)
        buf = io.BytesIO(); img.save(buf, "JPEG", quality=70)
        np = out.new_page(width=page.rect.width, height=page.rect.height)
        np.insert_image(np.rect, stream=buf.getvalue())
    out.save(path); src.close(); tmp_path.unlink()


def handout(path, drop=()):
    fl = [Paragraph(C.LABEL, NOTE), Paragraph("MANIPAL UNIVERSITY JAIPUR", BOLD), Paragraph("Course Handout", BOLD),
          Paragraph("Course Code: CSC2201 &nbsp; Course Name: Operating Systems", MID), Paragraph("Semester IV", MID),
          Paragraph("Course Outcomes", H)]
    fl += [Paragraph(f"[{c}] {t}", BODY) for c, t in C.OUTCOMES]
    fl += [Paragraph("Syllabus", H)]
    for n, title, topics in C.HANDOUT_MODULES:
        kept = "; ".join(t for t in topics.split("; ") if not any(t.startswith(d) for d in drop))
        fl += [Paragraph(f"Module {n}: {title}", H), Paragraph(kept + ".", BODY)]
    fl += [Paragraph("Lecture Plan", H)]
    t = Table([["Lec. No.", "Topics"]] + [[a, Paragraph(b, BODY)] for a, b in C.LECTURE_PLAN], colWidths=[60, 400])
    t.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), .5, colors.black), ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    fl += [t, Paragraph("Text Books", H), Paragraph("Placeholder reference list for the synthetic fixture.", BODY)]
    SimpleDocTemplate(str(path), pagesize=A4, invariant=1).build(fl)


def diagram_png(label):
    im = Image.new("RGB", (640, 260), "white"); d = ImageDraw.Draw(im)
    for i in range(4):
        d.rectangle([30, 20 + i * 55, 220, 65 + i * 55], outline="black", width=3)
        d.rectangle([420, 20 + i * 55, 610, 65 + i * 55], outline="black", width=3)
        d.line([220, 42 + i * 55, 420, 42 + ((i * 2) % 4) * 55], fill="black", width=3)
    b = io.BytesIO(); im.save(b, "PNG"); b.seek(0); return b


def pptx(lec, path, edit=None):
    prs = Presentation(); prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    for i, sl in enumerate(lec["slides"]):
        slide = prs.slides.add_slide(prs.slide_layouts[0 if i == 0 else 1])
        slide.shapes.title.text = sl["title"]
        ph = slide.placeholders[1]
        if i:
            for shp, box in ((slide.shapes.title, (.6, .4, 12, 1.1)), (ph, (.6, 1.7, 7.4 if sl["diagram"] else 12, 3.6))):
                shp.left, shp.top, shp.width, shp.height = (Inches(v) for v in box)
        tf = ph.text_frame
        for j, (lvl, text) in enumerate(sl["bullets"]):
            para = tf.paragraphs[0] if j == 0 else tf.add_paragraph()
            para.text, para.level = text, lvl
            for r in para.runs: r.font.size = Pt(24 - 3 * lvl)
        if sl["formula"]:
            tb = slide.shapes.add_textbox(Inches(.8), Inches(5.6), Inches(11.5), Inches(.9))
            tb.text_frame.text = sl["formula"]; tb.text_frame.paragraphs[0].runs[0].font.size = Pt(24)
        if sl["diagram"]:
            slide.shapes.add_picture(diagram_png(sl["title"]), Inches(8.3), Inches(1.9), Inches(4.5))
        if sl["notes"]: slide.notes_slide.notes_text_frame.text = sl["notes"]
        if sl["hidden"]: slide._element.set("show", "0")
    prs.save(path)


def lecture_pdf(lec, path):
    doc = pymupdf.open()
    for i, (title, paras, formula) in enumerate(lec["pages"]):
        rot = 90 if i == 1 else 0
        pg = doc.new_page(width=595, height=842)
        y = 90
        pg.insert_text((60, y), title, fontname="hebo", fontsize=22); y += 40
        for p in paras:
            rc = pymupdf.Rect(60, y, 535, y + 70); pg.insert_textbox(rc, p, fontname="helv", fontsize=13); y += 60
        if formula: pg.insert_text((60, y + 10), formula, fontname="helv", fontsize=14)
        pg.insert_text((60, 800), C.LABEL, fontname="helv", fontsize=7)
        if rot: pg.set_rotation(rot)
    doc.save(path)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.iterdir(): old.unlink()
    handout(OUT / "CSC2201_Course_Handout.pdf")
    handout(OUT / "CSC2201_Course_Handout_v2.pdf", drop=("Swapping", "Swap space management"))
    for p in C.PAPERS:
        {"single": single, "table": table, "two_column": two_column, "scanned": scanned}[p["layout"]](p, OUT / f"{p['file']}.pdf")
    single(C.ETE_2023, OUT / "CSC2201_ETE_2023-24_reupload.pdf", fmt="({} marks)")  # same paper, different bytes
    pptx(C.LECTURE_7, OUT / f"{C.LECTURE_7['file']}.pptx")
    revised = {**C.LECTURE_7, "slides": [s for s in C.LECTURE_7["slides"] if s["title"] != "Non-contiguous Techniques"]}
    pptx(revised, OUT / f"{C.LECTURE_7['file']}_v2.pptx")
    pptx(C.LECTURE_9, OUT / f"{C.LECTURE_9['file']}.pptx")
    lecture_pdf(C.LECTURE_5, OUT / f"{C.LECTURE_5['file']}.pdf")
    d = docx.Document(); d.add_paragraph(C.LABEL); d.add_heading("Assignment 2", 1)
    d.add_paragraph("CSC2201 Operating Systems")
    for x in C.ASSIGNMENT["questions"]: d.add_paragraph(f"{x['number']}. {x['text']}")
    d.save(OUT / f"{C.ASSIGNMENT['file']}.docx")
    fl = [Paragraph(C.LABEL, NOTE), Paragraph("Tutorial 3", BOLD), Paragraph("CSC2201 Operating Systems", MID), Spacer(1, 8)]
    for x in C.TUTORIAL["questions"]: fl += [Paragraph(f"Q{x['number']}. {x['text']}", BODY), Spacer(1, 6)]
    SimpleDocTemplate(str(OUT / f"{C.TUTORIAL['file']}.pdf"), pagesize=A4, invariant=1).build(fl)
    truth = {**{p["file"]: {k: p[k] for k in ("exam", "year", "date", "duration", "max", "questions")} for p in C.PAPERS},
             C.ASSIGNMENT["file"]: C.ASSIGNMENT, C.TUTORIAL["file"]: C.TUTORIAL}
    (OUT / "truth.json").write_text(json.dumps(truth, indent=1))
    print(f"{len(list(OUT.iterdir()))} files in {OUT}")


if __name__ == "__main__":
    main()
