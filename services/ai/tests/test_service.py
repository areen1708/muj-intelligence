"""Parser, OCR, mapping, similarity, answer check and export, on the synthetic fixtures. No database needed."""
import io, json
from pathlib import Path

import docx, pymupdf, pytest
from fastapi.testclient import TestClient

from app import answers, export, mapping, questions as qp, semantics as sem, syllabus
from app.extract import ExtractionError, extract, to_pdf

FX = Path(__file__).resolve().parents[3] / "tests/fixtures/generated"
TRUTH = json.loads((FX / "truth.json").read_text())
_c = {}


def pages(name):
    if name not in _c:
        ext, d = name.rsplit(".", 1)[1], (FX / f"CSC2201_{name}").read_bytes()
        _c[name] = extract(d, ext, to_pdf(d, ext))["pages"]
        for p in _c[name]:
            p["id"] = f"{name}#{p['number']}"
            for b in p["blocks"]: b["id"] = f"{p['id']}#{b['order']}"
    return _c[name]


T = [dict(id="p", name="Paging", aliases=["page table"], module="Memory", parentId=None, prerequisites=[]),
     dict(id="s", name="Segmentation", aliases=[], module="Memory", parentId=None, prerequisites=[]),
     dict(id="d", name="Demand paging", aliases=[], module="Memory", parentId=None, prerequisites=["Paging"])]
Q = lambda i, t: dict(id=i, text=t, context=None)


def tagged(*qs, topics=T):
    """Questions with topics assigned first, the order the API uses."""
    for q, a in zip(qs, sem.assign_topics(list(qs), topics)):
        q["topicIds"] = [x["topicId"] for x in a["topics"]]; q["primaryTopicId"] = (q["topicIds"] or [None])[0]
    return list(qs)


@pytest.mark.parametrize("name", ["ETE_2023-24", "ETE_2024-25", "MTE_2024-25", "MAKEUP_2022-23_scanned"])
def test_paper_questions_and_marks(name):
    want, got = TRUTH[f"CSC2201_{name}"]["questions"], qp.parse_questions(pages(f"{name}.pdf"))["questions"]
    assert [(q["marks"]) for q in got] == [q["marks"] for q in want]
    assert len({(q["choiceGroup"], q["choiceOption"]) for q in got if q["choiceGroup"]}) == len({(q["group"], q["option"]) for q in want if q["group"]})


def test_scanned_page_uses_ocr_and_reports_confidence():
    p = pages("MAKEUP_2022-23_scanned.pdf")[0]
    assert p["ocr"] and 0 < p["confidence"] <= 1 and "paging" in p["text"].lower()


def test_metadata_is_read_not_guessed():
    assert qp.metadata("Hello world")[0].get("examType") is None
    m, _ = qp.metadata(pages("MTE_2024-25.pdf")[0]["text"]); assert m["examType"] == "MTE"


def test_month_and_year_give_the_academic_year():
    m, w = qp.metadata("End Term Examination - May 2024"); assert m["academicYear"] == "2023-24" and m["examDate"] is None and any("derived" in x for x in w)
    assert qp.metadata("Mid Term, Oct 2024")[0]["academicYear"] == "2024-25"
    assert qp.metadata("You may attempt 2024 items")[0]["academicYear"] is None


def test_repeated_number_in_a_table_is_a_new_sub_part():
    d = docx.Document(); d.add_paragraph("Mid Term Examination 2024-25"); t = d.add_table(rows=0, cols=3)
    for r in [("Q.No", "Question", "Marks"), ("1(a)", "Explain Huffman coding.", "5"), ("1(b)", "Apply Kruskal's algorithm to the graph.", "5"), ("2", "Explain backtracking.", "10")]:
        for c, x in zip(t.add_row().cells, r): c.text = x
    b = io.BytesIO(); d.save(b); q = qp.parse_questions(extract(b.getvalue(), "docx", to_pdf(b.getvalue(), "docx"))["pages"])["questions"]
    assert [(x["label"], x["marks"]) for x in q] == [("Q1(a)", 5), ("Q1(b)", 5), ("Q2", 10)]


def test_marks_table_row_is_not_a_question():
    d = pymupdf.open(); d.new_page().insert_text((50, 80), "Lecture notes about paging. Nothing is asked here.")
    raw = d.tobytes(); assert qp.parse_questions(extract(raw, "pdf", raw)["pages"])["questions"] == []


def test_blocks_stay_inside_the_page():
    for n in ["Lecture_07_Memory_Management.pptx", "Lecture_05_Processes_and_Deadlock.pdf"]:
        for p in pages(n):
            for b in p["blocks"]:
                x0, y0, x1, y1 = b["bbox"]; assert -.01 <= x0 < x1 <= 1.01 and -.01 <= y0 < y1 <= 1.01


def test_annotations_cover_the_phrase_and_respect_longer_topics():
    ps = pages("Lecture_07_Memory_Management.pptx"); r = mapping.map_document(ps, T, tagged(Q("q", "Explain paging with a neat diagram.")))
    five = [a for a in r["annotations"] if a["pageId"].endswith("#5")]
    assert any(a["topicId"] == "p" and a["kind"] == "DIRECT" for a in five)
    for a in r["annotations"]:
        for x0, y0, x1, y1 in a["rects"]: assert 0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1
    assert not [a for a in r["annotations"] if a["topicId"] == "p" and a["text"].lower() == "demand paging"]


@pytest.mark.parametrize("a,b,same", [("Explain paging with a neat diagram.", "Explain the paging technique of memory management.", True), ("Explain paging.", "Explain demand paging.", False), ("Explain deadlock prevention.", "Explain deadlock detection.", False)])
def test_similarity_is_careful(a, b, same):
    pairs, _ = sem.similarities(tagged(Q("a", a), Q("b", b)), T)
    assert bool([p for p in pairs if p["category"] in ("EXACT", "PARAPHRASE", "NUMERIC_VARIANT")]) is same


def test_unknown_topics_do_not_merge_a_narrower_question():
    pairs, _ = sem.similarities([Q("a", "Explain paging."), Q("b", "Explain demand paging.")], [])
    assert not [p for p in pairs if p["category"] in sem.STRONG]


def test_handout_modules():
    s = syllabus.parse_syllabus(pages("Course_Handout.pdf")); assert len(s["modules"]) >= 4 and any(t["name"] == "Paging" for m in s["modules"] for t in m["topics"])


def test_answer_check():
    pts = [dict(text="Paging divides logical memory into fixed size pages"), dict(text="The page table maps page numbers to frame numbers")]
    good = answers.evaluate("Explain paging", "Paging divides logical memory into fixed size pages. The page table maps each page number to its frame number.", 5, pts, None, "Theory")
    bad = answers.evaluate("Explain paging", "I like cricket. The match was good yesterday evening.", 5, pts, None, "Theory")
    assert good["score"] > bad["score"] and good["score"] <= 5


def test_corrupt_file_is_a_clean_error():
    with pytest.raises(ExtractionError): extract(b"%PDF-1.4 broken", "pdf", b"%PDF-1.4 broken")


def test_export_escapes_markup():
    md = "# Notes\n\n- **Paging** <script>alert(1)</script>\n\n| a | b |\n|---|---|\n| 1 | 2 |"
    assert "<script>" not in export.to_html(md)
    assert "Paging" in "".join(p.get_text() for p in pymupdf.open(stream=export.pdf(md), filetype="pdf"))
    assert any("Paging" in p.text for p in docx.Document(io.BytesIO(export.word(md))).paragraphs)


def test_service_needs_its_token(monkeypatch):
    from app import main
    c = TestClient(main.app); assert c.get("/health").status_code == 200
    monkeypatch.setattr(main, "TOKEN", "x" * 20); assert c.post("/embed", json={"texts": ["a"]}, headers={"x-service-token": "wrong"}).status_code in (401, 403)
