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


# ───────────── ruled question tables, as MUJ prints its papers ─────────────
def table_paper(rows, scan=False):
    """A one-page paper drawn with rules: (number, text lines, marks, CO); a section heading is (None, title). Returns PDF bytes."""
    import pymupdf
    doc = pymupdf.open(); page = doc.new_page(width=595, height=842)
    xs = [40, 78, 470, 512, 555]
    put = lambda x, y, t, size=10: page.insert_text((x, y), t, fontsize=size)
    put(180, 40, "MANIPAL UNIVERSITY JAIPUR", 12); put(150, 58, "End Term Examination, April 2026"); put(60, 74, "Course Code: CSE2202   Course: Operating Systems   Time: 03 hrs.   Max. Marks: 30")
    y = 90
    for r in rows:
        lines = [r[1]] if r[0] is None else r[1]
        h = 14 * len(lines) + 8
        page.draw_rect(pymupdf.Rect(xs[0], y, xs[-1], y + h), width=.7)
        if r[0] is None:
            put(240, y + 14, r[1])
        else:
            for x in xs[1:-1]:
                page.draw_line((x, y), (x, y + h), width=.7)
            for i, l in enumerate(lines):
                put(xs[1] + 5, y + 14 + 14 * i, l)
            mid = y + h / 2 + 3
            put(xs[0] + 5, mid, r[0]); put(xs[2] + 5, mid, r[2], 9); put(xs[3] + 5, mid, r[3], 9)
        y += h
    if scan:
        pix = page.get_pixmap(dpi=200); out = pymupdf.open(); p = out.new_page(width=595, height=842); p.insert_image(p.rect, stream=pix.tobytes("png")); doc = out
    return doc.tobytes()


TABLE = [("S.No.", [""], "Marks", "CO"), (None, "SECTION A"), ("Q A1", ["What is a zombie process?"], "2", "CO1"), ("Q A2", ["Define thrashing and say why it", "happens in a paging system."], "2", "CO3"),
         (None, "SECTION B"), ("Q B1", ["Consider a system with 3 frames.", "1. Count the page faults under FIFO.", "2. Count the page faults under LRU."], "4+4=8", "CO3"),
         ("Q B2", ["(a) Explain semaphores.", "(b) Solve the readers and writers problem."], "3+5", "CO2"), (None, "SECTION C"), ("Q C1", ["Explain the banker's algorithm with an example."], "10", "CO4")]


@pytest.mark.parametrize("scan", [False, True])
def test_ruled_table_paper(scan):
    b = table_paper(TABLE, scan)
    r = qp.parse_questions(extract(b, "pdf", b)["pages"])
    if scan:  # a course outcome of three characters can stay unread in a scan
        r["questions"][0]["courseOutcome"] = r["questions"][0]["courseOutcome"] or "CO1"
    assert [(q["label"], q["marks"], q["courseOutcome"], q["section"]) for q in r["questions"]] == [
        ("QA1", 2, "CO1", "A"), ("QA2", 2, "CO3", "A"), ("QB1", 8, "CO3", "B"), ("QB2(a)", 3, "CO2", "B"), ("QB2(b)", 5, "CO2", "B"), ("QC1", 10, "CO4", "C")]
    assert "LRU" in r["questions"][2]["text"] and r["meta"]["maxMarks"] == 30 and r["meta"]["courseCode"] == "CSE2202"


def test_question_bank_with_answers():
    page = dict(number=1, ocr=False, confidence=1, grid=None, text="", blocks=[])
    for i, t in enumerate(["2 MARKS", "1. What is a race condition?", "Ans: Two threads update shared data at once.", "2. Define aging.", "Ans: Raising priority over time.", "16 MARKS", "3. Explain paging with a diagram."]):
        w = [[x, .1 + .02 * k, .1 + .05 * i, .11 + .02 * k, .12 + .05 * i] for k, x in enumerate(t.split())]
        page["blocks"].append(dict(order=i, kind="paragraph", level=0, text=t, words=w, bbox=[.1, .1 + .05 * i, .5, .12 + .05 * i], confidence=1))
    got = qp.parse_questions([page], "TUTORIAL")["questions"]
    assert [(q["text"], q["marks"]) for q in got] == [("What is a race condition?", 2), ("Define aging.", 2), ("Explain paging with a diagram.", 16)]


def test_marks_that_a_scan_hides_are_not_invented():
    rows = [r if r[0] != "Q B1" else (r[0], r[1], "", r[3]) for r in TABLE]
    b = table_paper(rows, True)
    r = qp.parse_questions(extract(b, "pdf", b)["pages"])
    q = next(q for q in r["questions"] if q["label"] == "QB1")
    assert q["marks"] == 8 and any("worked out from the printed total" in w for w in r["warnings"])


def test_slide_with_picture_keeps_every_line():
    import pymupdf
    doc = pymupdf.open()
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 40, 40)); pix.clear_with(180)
    for n in range(6):
        p = doc.new_page(width=720, height=540)
        p.insert_image(pymupdf.Rect(500, 300, 640, 440), pixmap=pix)
        p.insert_text((200, 60), "Deadlock Characterization", fontsize=32)
        p.insert_text((90, 130), "Hold and wait: a process holding at least one resource is waiting", fontsize=18)
        p.insert_text((90, 152), "to acquire resources held by others.", fontsize=18)
        p.insert_text((90, 190), "Circular wait", fontsize=18)
        p.insert_text((60, 525), f"Operating System Concepts   7.{n + 1}", fontsize=10)
    b = doc.tobytes()
    got = [x["text"] for x in extract(b, "ppt", b)["pages"][2]["blocks"] if x["text"]]
    assert got == ["Deadlock Characterization", "Hold and wait: a process holding at least one resource is waiting to acquire resources held by others.", "Circular wait"]


def test_paragraph_syllabus():
    from app.syllabus import parse_syllabus
    text = ("F. Syllabus: Introduction: Definition of operating systems, System boot, Types of OS, Embedded, Real-time; Synchronization: Semaphores, "
            "Methods for handling deadlock- prevention, avoidance, and recovery; Case Studies: Linux, iOS. Text Books: 1. A. Silberschatz, Operating System Concepts, Wiley, 2018.")
    r = parse_syllabus([dict(number=1, blocks=[dict(text=text)])])
    assert [(m["title"], [(t["name"], [c["name"] for c in t["children"]]) for t in m["topics"]]) for m in r["modules"]] == [
        ("Introduction", [("Definition of operating systems", []), ("System boot", []), ("Types of operating systems", ["Embedded", "Real-time"])]),
        ("Synchronization", [("Semaphores", []), ("Methods for handling deadlock", ["Prevention", "Avoidance", "Recovery"])]), ("Case Studies", [("Linux", []), ("iOS", [])])]


def test_marks_each_result_of_a_multi_part_numerical():
    from app.answers import evaluate
    want = "FCFS: 640 cylinders; SSTF: 236 cylinders; C-SCAN: 382 cylinders (183 if the return jump is not counted)"
    e = lambda a, w=want: evaluate("q", a, 10, [], w, "numerical")["score"]
    assert e("FCFS = 640, SSTF = 236, C-SCAN = 382") == 10 and 0 < e("FCFS = 640, SSTF = 230, C-SCAN = 380") < 6
    assert e("Pages = 2^20 = 1048576 and frames = 262144", "Pages: 2^20 = 1,048,576; Frames: 2^18 = 262,144") == 10
    assert e("Unsafe = x, no = y", "System: safe state, sequence P1 → P3 → P0") < 5


def test_chapter_outline_is_not_a_page_to_study():
    from app.mapping import is_outline
    page = lambda title, *t: dict(title=title, blocks=[dict(kind="bullet", text=x) for x in t])
    assert is_outline(page("Chapter 7: Deadlocks", "System Model", "Deadlock Prevention", "Deadlock Avoidance"))
    assert not is_outline(page("Chapter 7: Deadlocks", "A deadlock is a state in which every process of a set waits for another one"))
    assert not is_outline(page("Deadlock Prevention", "Mutual exclusion", "Hold and wait"))


def bare_paper(rows, label, marks, middle):
    """The same kind of table without rules; numbers beside the first line or the middle of their question."""
    import pymupdf
    doc = pymupdf.open(); page = doc.new_page(width=595, height=842)
    put = lambda x, y, t: page.insert_text((x, y), t, fontsize=10)
    put(150, 58, "End Term Examination, November 2025"); put(40, 74, "Course Code: CSE3101   Course: Computer Networks   Time: 03 hrs.   Max. Marks: 20")
    put(40, 100, "S.No."); put(470, 100, "Marks"); put(520, 100, "CO")
    y = 118
    for sec, n, lines, m, co in rows:
        if n == 1:
            put(270, y, f"SECTION {sec}"); y += 16
        at = y + 14 * (len(lines) - 1) / 2 if middle else y
        put(40, at, label(sec, n)); put(478, at, marks(m)); put(520, at, co)
        for i, l in enumerate(lines):
            put(80, y + 14 * i, l)
        y += 14 * len(lines) + 5
    return doc.tobytes()


BARE = [("A", 1, ["Briefly describe the layers of the TCP/IP protocol suite and state the", "main function of each layer."], 2, "CO1"), ("A", 2, ["List two applications of UDP."], 2, "CO2"),
        ("B", 1, ["A link has a delay of 20 ms and a bandwidth of 1 Mbps. If each frame", "contains 1,000 bytes of data, calculate the minimum sender window size", "required to achieve 100% utilization."], 6, "CO2"),
        ("B", 2, ["Draw the IPv4 header format."], 6, "CO3"), ("C", 1, ["Explain congestion control in TCP with", "an example."], 4, "CO4")]


@pytest.mark.parametrize("label,marks,middle", [(lambda s, n: f"Q {s}{n}", str, True), (lambda s, n: f"{s}-{n}", lambda m: f"{m // 2}+{m // 2}", False)])
def test_paper_in_columns_without_rules(label, marks, middle):
    b = bare_paper(BARE, label, marks, middle)
    r = qp.parse_questions(extract(b, "pdf", b)["pages"])
    assert [(q["label"], q["marks"], q["courseOutcome"], q["text"]) for q in r["questions"]] == [(f"Q{s}{n}", m, co, " ".join(l)) for s, n, l, m, co in BARE]
    assert r["obtained"] == 20 and not [w for w in r["warnings"] if "Marks" in w or "marks" in w]


def test_marks_with_a_unit_and_marks_printed_once_per_section():
    rows = [(None, "SECTION A"), *[(f"Q {i}", ["Define term number %d." % i], "10" if i == 3 else "", "CO1") for i in range(1, 6)], (None, "SECTION B"), ("Q 6", ["Explain paging in detail."], "20 Marks", "CO2")]
    b = table_paper([("S.No.", [""], "Marks", "CO"), *rows])
    assert [q["marks"] for q in qp.parse_questions(extract(b, "pdf", b)["pages"])["questions"]] == [2, 2, 2, 2, 2, 20]


def test_solved_paper_keeps_question_and_answer_apart():
    rows = [(None, "SECTION A"), *[(f"Q A{i}", [f"What is the purpose of layer {i}?", "Solution: It does its own work."], "10", "CO1") for i in (1, 2, 3)]]
    b = table_paper([("S.No.", [""], "Marks", "CO"), *rows])
    qs = qp.parse_questions(extract(b, "pdf", b)["pages"])["questions"]
    assert [(q["text"], q["solution"]) for q in qs] == [(f"What is the purpose of layer {i}?", "It does its own work.") for i in (1, 2, 3)]


def test_second_paper_in_a_file_is_not_mixed_in():
    import pymupdf
    a, b = (table_paper(TABLE) for _ in range(2))
    doc = pymupdf.open(stream=a); doc.insert_pdf(pymupdf.open(stream=b)); b = doc.tobytes()
    r = qp.parse_questions(extract(b, "pdf", b)["pages"])
    assert len(r["questions"]) == 6 and any("second paper starts on page 2" in w for w in r["warnings"])


def test_syllabus_with_headings_before_colons():
    from app.syllabus import parse_syllabus
    text = ("Course: Computer Networks\nCourse Code: CSE3101\nE. Syllabus: Introduction, History of Networks, Application Layer: Basic Protocols, Transport Layer: Services, Reliable Design Concepts. "
            "PerformanceAnalysis: Time Complexity, predicate logic Greedy Strategy: Introduction, Knapsack Problem. F. REFERENCES 1. Kurose")
    r = parse_syllabus([dict(number=1, blocks=[dict(text=t) for t in text.split("\n")])])
    assert [(m["title"], [t["name"] for t in m["topics"]]) for m in r["modules"]] == [("Introduction", ["History of Networks"]), ("Application Layer", ["Basic Protocols"]), ("Transport Layer", ["Transport Layer services", "Reliable Design Concepts"]),
        ("Performance Analysis", ["Time Complexity", "Predicate logic"]), ("Greedy Strategy", ["Introduction to greedy Strategy", "Knapsack Problem"])]


def test_plain_text_file():
    b = "int main() {\n    return 0;\n}\n".encode()
    r = extract(b, "txt", to_pdf(b, "txt"))
    assert r["pageCount"] == 1 and "return 0;" in r["pages"][0]["text"]


def test_a_star_is_not_the_article():
    from app.text import key
    assert [key(t) for t in ("A* algorithm", "AO*", "A® search", "find a path", "a*b")] == ["astar algorithm", "aostar", "astar search", "find a path", "a b"]
    topics = [dict(id="a", name="A* algorithm", aliases=["A*", "A"]), dict(id="b", name="Semantic networks", aliases=[])]
    hits = lambda t: set(sem.topic_hits(sem.tokens(t), topics))
    assert hits("A bag contains a red ball") == set() and hits("Contrast between A* and AO*.") == {"a"} and hits("How is a heuristic related to A*?") == {"a"}


def test_a_linked_picture_is_not_fetched_while_converting(tmp_path):
    """Opening an uploaded document must not make requests from inside the network."""
    import http.server, io, threading
    import docx
    from docx.opc.constants import RELATIONSHIP_TYPE as RT
    from PIL import Image
    from app.extract import to_pdf
    hits = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path); self.send_error(404)
        do_HEAD = do_OPTIONS = do_PROPFIND = do_GET

        def log_message(self, *a): pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    png = io.BytesIO(); Image.new("RGB", (40, 40), "red").save(png, "PNG"); png.seek(0)
    d = docx.Document(); d.add_paragraph("Deadlock notes"); d.add_picture(png)
    rid = d.part.relate_to(f"http://127.0.0.1:{srv.server_port}/leak.png", RT.IMAGE, is_external=True)
    ns, blip = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}", d.element.body.xpath(".//a:blip")[0]
    del blip.attrib[ns + "embed"]; blip.set(ns + "link", rid)
    out = io.BytesIO(); d.save(out)
    assert to_pdf(out.getvalue(), "docx").startswith(b"%PDF")
    srv.shutdown()
    assert hits == []


def test_a_document_leaves_no_cache_behind(monkeypatch):
    """The cache is kept between documents otherwise, and the next conversion no longer fits on a small server."""
    from PIL import Image
    from app import main
    monkeypatch.setattr(main, "TOKEN", "")
    doc = pymupdf.open()
    for i in range(3):
        b = io.BytesIO(); Image.effect_noise((900, 900), 60 + i).save(b, "PNG")
        doc.new_page().insert_image(pymupdf.Rect(50, 50, 500, 500), stream=b.getvalue())
        doc[-1].insert_text((60, 560), "Paging divides memory into frames of a fixed size. " * 2)
    data = doc.tobytes(); extract(data, "pdf", data)
    assert pymupdf.TOOLS.store_size() > 0
    assert TestClient(main.app).post("/extract", files={"file": ("a.pdf", data)}, data={"ext": "pdf"}).status_code == 200
    assert pymupdf.TOOLS.store_size() == 0
