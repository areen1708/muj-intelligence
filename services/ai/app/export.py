"""Markdown -> PDF / DOCX for notes and mock papers. Supports headings, lists, tables, bold and rules."""
from __future__ import annotations

import html
import io
import re

import docx
import pymupdf

CSS = """body{font-family:sans-serif;font-size:10.5pt;line-height:1.4} h1{font-size:17pt} h2{font-size:13pt;margin-top:12pt} h3{font-size:11pt}
table{border-collapse:collapse} td,th{border:1px solid #999;padding:3px 6px} .c{text-align:center} code{font-family:monospace}"""


def _inline(s: str) -> str:
    s = html.escape(s)
    s = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", s)
    s = re.sub(r"(?<!\w)_(.+?)_(?!\w)", r"<i>\1</i>", s)
    return re.sub(r"`(.+?)`", r"<code>\1</code>", s)


def to_html(md: str) -> str:
    out, lst, tbl = [], None, []

    def flush():
        nonlocal lst, tbl
        if lst: out.append(f"</{lst}>"); lst = None
        if tbl:
            rows = [r for r in tbl if not re.fullmatch(r"[\s|:\-]+", r)]
            out.append("<table>" + "".join("<tr>" + "".join(f"<{'th' if i == 0 else 'td'}>{_inline(c.strip())}</{'th' if i == 0 else 'td'}>" for c in r.strip().strip("|").split("|")) + "</tr>" for i, r in enumerate(rows)) + "</table>")
            tbl = []
    for ln in md.splitlines():
        if ln.startswith("|"):
            if lst: flush()
            tbl.append(ln); continue
        if tbl: flush()
        if m := re.match(r"^(#{1,3})\s+(.*)", ln):
            flush(); n = len(m.group(1)); out.append(f"<h{n}>{_inline(m.group(2))}</h{n}>")
        elif m := re.match(r"^\s*(?:([-*])|\d+\.)\s+(.*)", ln):
            want = "ul" if m.group(1) else "ol"
            if lst != want: flush(); out.append(f"<{want}>"); lst = want
            out.append(f"<li>{_inline(m.group(2))}</li>")
        elif re.match(r"^---+$", ln): flush(); out.append("<hr>")
        elif ln.strip(): flush(); out.append(f"<p>{_inline(ln)}</p>")
    flush()
    return "".join(out)


def pdf(md: str) -> bytes:
    story = pymupdf.Story(to_html(md), user_css=CSS)
    buf = io.BytesIO(); w = pymupdf.DocumentWriter(buf)
    page = pymupdf.paper_rect("a4"); where = page + (50, 50, -50, -50)
    more = 1
    while more:
        dev = w.begin_page(page); more, _ = story.place(where); story.draw(dev); w.end_page()
    w.close()
    return buf.getvalue()


def word(md: str) -> bytes:
    d = docx.Document()
    plain = lambda s: re.sub(r"\*\*(.+?)\*\*|`(.+?)`", lambda m: m.group(1) or m.group(2), s)
    for ln in md.splitlines():
        if m := re.match(r"^(#{1,3})\s+(.*)", ln): d.add_heading(plain(m.group(2)), len(m.group(1)))
        elif m := re.match(r"^\s*[-*]\s+(.*)", ln): d.add_paragraph(plain(m.group(1)), style="List Bullet")
        elif m := re.match(r"^\s*\d+\.\s+(.*)", ln): d.add_paragraph(plain(m.group(1)), style="List Number")
        elif ln.strip() and not re.fullmatch(r"[\s|:\-]+", ln): d.add_paragraph(plain(ln))
    b = io.BytesIO(); d.save(b)
    return b.getvalue()
