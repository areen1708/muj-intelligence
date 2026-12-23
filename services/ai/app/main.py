"""Stateless document-intelligence service. It never touches the database; the Node API owns all state."""
from __future__ import annotations

import base64
import hmac
import json
import os
from typing import Annotated, Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Response, UploadFile
from pydantic import BaseModel

from . import answers, classify as cl, export, extract as ex, mapping, questions as qs, semantics, syllabus
from .embed import ModelMissing, embed

TOKEN = os.environ.get("AI_SERVICE_TOKEN", "")


def auth(x_service_token: Annotated[str, Header()] = ""):
    if TOKEN and not hmac.compare_digest(TOKEN, x_service_token):
        raise HTTPException(401, "Bad service token")


app = FastAPI(title="MUJ Intelligence document service", version="0.1.0")
Auth = [Depends(auth)]


@app.exception_handler(ex.ExtractionError)
async def _bad_doc(_, e):
    return Response(content=__import__("json").dumps({"detail": str(e)}), status_code=422, media_type="application/json")


@app.exception_handler(ModelMissing)
async def _no_model(_, e):
    return Response(content=__import__("json").dumps({"detail": str(e)}), status_code=503, media_type="application/json")


@app.get("/health")
def health():
    import shutil
    try:
        embed(["ok"]); model = True
    except ModelMissing:
        model = False
    return dict(ok=True, embeddings=model, ocr=bool(shutil.which("tesseract")), office=bool(shutil.which("soffice") or shutil.which("libreoffice") or os.path.exists("/Applications/LibreOffice.app")))


@app.post("/extract", dependencies=Auth)
def extract(file: Annotated[UploadFile, File()], ext: Annotated[str, Form()]):
    data = file.file.read()
    pdf = ex.to_pdf(data, ext)
    out = ex.extract(data, ext, pdf)
    out["pdfBase64"] = None if ext == "pdf" else base64.b64encode(pdf).decode()
    return out


@app.post("/classify", dependencies=Auth)
def classify(file: Annotated[UploadFile, File()], ext: Annotated[str, Form()], path: Annotated[str, Form()], subjects: Annotated[str, Form()]):
    return cl.classify(file.file.read(), ext, path, json.loads(subjects))


class Pages(BaseModel):
    pages: list[dict[str, Any]]
    source: str = "EXAM"


@app.post("/parse-questions", dependencies=Auth)
def parse_questions(b: Pages):
    return qs.parse_questions(b.pages, b.source)


@app.post("/parse-syllabus", dependencies=Auth)
def parse_syllabus(b: Pages):
    return syllabus.parse_syllabus(b.pages)


class Texts(BaseModel):
    texts: list[str]


@app.post("/embed", dependencies=Auth)
def do_embed(b: Texts):
    return dict(vectors=[[round(float(x), 6) for x in v] for v in embed(b.texts)])


@app.post("/normalise", dependencies=Auth)
def normalise(b: Texts):
    from .text import key
    return dict(keys=[key(t) for t in b.texts])


class Bank(BaseModel):
    questions: list[dict[str, Any]]
    topics: list[dict[str, Any]] = []


@app.post("/assign-topics", dependencies=Auth)
def assign(b: Bank):
    return dict(assignments=semantics.assign_topics(b.questions, b.topics))


@app.post("/similarities", dependencies=Auth)
def sims(b: Bank):
    pairs, clusters = semantics.similarities(b.questions, b.topics)
    return dict(pairs=pairs, clusters=clusters)


class MapReq(Bank):
    pages: list[dict[str, Any]]


@app.post("/map-document", dependencies=Auth)
def map_doc(b: MapReq):
    return mapping.map_document(b.pages, b.topics, b.questions)


class Eval(BaseModel):
    question: str
    answer: str
    maxMarks: float
    points: list[dict[str, Any]] = []
    expected: str | None = None
    type: str = "Theory"


@app.post("/evaluate-answer", dependencies=Auth)
def evaluate(b: Eval):
    return answers.evaluate(b.question, b.answer, b.maxMarks, b.points, b.expected, b.type)


class Export(BaseModel):
    markdown: str
    format: str


@app.post("/export", dependencies=Auth)
def do_export(b: Export):
    if b.format == "pdf":
        return Response(export.pdf(b.markdown), media_type="application/pdf")
    if b.format == "docx":
        return Response(export.word(b.markdown), media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    raise HTTPException(400, "format must be pdf or docx")
