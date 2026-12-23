"""Subject, type, exam and year from the document itself, including files with meaningless names."""
import io, json
from pathlib import Path

import docx, pymupdf, pytest

from app import syllabus
from app.classify import classify, year_from_path

ROOT = Path(__file__).resolve().parents[3]; FX = ROOT / "tests/fixtures/generated"


def catalogue():
    out = []
    for s in json.loads((ROOT / "apps/api/src/data/semester4.json").read_text())["subjects"]:
        ts = [x for title, body in s["modules"] for t in syllabus.parse_topics(body) for x in [t, *t["children"]]]
        out.append(dict(id=s["code"], code=s["code"], name=s["name"], kind=s["kind"], previousCodes=s["previousCodes"], topics=[dict(id=str(i), name=t["name"], aliases=[a["alias"] for a in t["aliases"]]) for i, t in enumerate(ts)]))
    return out


CAT = catalogue()


def pdf(*lines, landscape=False):
    d = pymupdf.open(); p = d.new_page(width=842, height=595) if landscape else d.new_page()
    for i, l in enumerate(lines): p.insert_text((50, 60 + 18 * i), l, fontsize=11)
    return d.tobytes()


@pytest.mark.parametrize("f,cat,exam,year", [("Course_Handout.pdf", "HANDOUT", None, None), ("ETE_2023-24.pdf", "PYQ", "ETE", "2023-24"), ("MTE_2024-25.pdf", "PYQ", "MTE", "2024-25"), ("MAKEUP_2022-23_scanned.pdf", "PYQ", "MAKEUP", "2022-23"),
                                                ("Lecture_07_Memory_Management.pptx", "LECTURE_PPT", None, None), ("Lecture_05_Processes_and_Deadlock.pdf", "LECTURE_PDF", None, None), ("Assignment_2.docx", "ASSIGNMENT", None, None), ("Tutorial_3.pdf", "TUTORIAL", None, None)])
def test_reads_everything_from_the_document_when_the_name_says_nothing(f, cat, exam, year):
    r = classify((FX / f"CSC2201_{f}").read_bytes(), f.rsplit(".", 1)[1], "scan0001." + f.rsplit(".", 1)[1], CAT)
    assert (r["subjectId"], r["category"], r["examType"], r["academicYear"]) == ("CSC2201", cat, exam, year)


HEAD = ("Manipal University Jaipur", "End Term Examination May 2023", "Duration: 3 Hours   Max. Marks: 100", "Answer all questions")


def test_course_name_beats_an_unknown_old_code():
    r = classify(pdf("Course Code: CS1504", "Course Name: Computer Networks", *HEAD), "pdf", "x.pdf", CAT)
    assert (r["subjectId"], r["category"], r["academicYear"]) == ("CSC2203", "PYQ", "2022-23")


def test_lab_is_not_theory():
    assert classify(pdf("Operating Systems Laboratory", "Lab Manual"), "pdf", "x.pdf", CAT)["subjectId"] == "CSC2232"
    assert classify(pdf("Some notes on many different things here for a test"), "pdf", "OS Lab/notes.pdf", CAT)["subjectId"] == "CSC2232"


def test_other_semesters_are_refused_and_conflicts_reported():
    r = classify(pdf("Course Code: CSC2101", "Course Name: Data Structures and Algorithms", *HEAD), "pdf", "x.pdf", CAT)
    assert r["subjectId"] is None and r["foreignCode"] == "CSC2101"
    r = classify(pdf("Course Code: CSC2203", "Course Name: Computer Networks", *HEAD), "pdf", "CSC2201_ETE.pdf", CAT)
    assert r["subjectId"] is None and "Computer Networks" in r["conflict"]


def test_topics_decide_only_when_clear():
    t = ("Lecture notes", "Paging and segmentation divide memory", "Demand paging and page replacement policies", "Thrashing happens under heavy load", "Semaphores solve the critical section problem", "Deadlock and swapping")
    assert classify(pdf(*t), "pdf", "a.pdf", CAT)["subjectId"] == "CSC2201"
    r = classify(pdf("Minutes of the cultural club meeting", "Attendance was good and tea was served to all of the members present"), "pdf", "a.pdf", CAT)
    assert r["subjectId"] is None and r["category"] is None


def test_a_question_list_without_a_title_is_not_filed_as_notes():
    r = classify(pdf("Operating Systems", "Q1. Explain paging and segmentation. [5]", "Q2. Define thrashing and demand paging. [5]", "Q3. What is a deadlock? Explain semaphores. [10]"), "pdf", "x.pdf", CAT)
    assert (r["subjectId"], r["category"]) == ("CSC2201", None)


def test_folders_and_abbreviations():
    p = pdf("A page with plain words that name nothing in particular, just enough text to skip OCR here")
    assert classify(p, "pdf", "Sem 4/DAA/unit 2.pdf", CAT)["subjectId"] == "CSC2202"
    assert classify(p, "pdf", "Artificial Intelligence/notes.pdf", CAT)["subjectId"] == "CSC2204"
    assert classify(p, "pdf", "chai/notes.pdf", CAT)["subjectId"] is None


def test_year():
    assert [year_from_path(x) for x in ("ETE 2023-24", "ETE_May_2023", "nov2024 mte", "ETE 2023", "2024-28 batch")] == ["2023-24", "2022-23", "2024-25", None, None]
