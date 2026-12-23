# Architecture

```mermaid
flowchart LR
  B[React web app] -->|/api/v1, cookie session| A[Node API and workers]
  A --> P[(PostgreSQL + pgvector)]
  A --> F[(Files: local folder or S3)]
  A -->|service token| D[Python document service]
  A -.optional.-> L[Ollama / Gemini / OpenAI]
  G[Google Drive API] -.optional.-> A
```

| Folder | Holds |
|---|---|
| `apps/web` | React, Vite, Tailwind. `pages/Reader.tsx` is the Smart Reader, `components/PdfPage.tsx` draws pages |
| `apps/api` | Express 5. `routes/` validates and checks access, `services/` does the work |
| `services/ai` | FastAPI, stateless, no database access: extraction, questions, topics, similarity, mapping, export |
| `packages/database` | Prisma schema and migrations |
| `packages/shared` | Types and labels used by API and web |
| `tests` | Fixtures, evaluation, browser tests |

## Importing
Connectors (`folder`, `zip`, `manifest`, `google-drive`) only list items and return bytes. One runner in `services/importer.ts` retries, detects unchanged files by hash, asks the Python service to classify each document (`services/ai/app/classify.py`), and combines that with the file name in `decide`. A contradiction or a gap stops that file with a reason. Handouts are imported first because they define the topics.

## From upload to underline
1. **Upload.** Type is checked by content, not name. The original is stored unchanged under its SHA-256, and a job row is written in the same transaction.
2. **Process** (`services/pipeline.ts`). The Python service returns pages, text blocks and word positions as fractions of the page. Papers also yield questions, marks, choices and the region of each question.
3. **Analyse the subject.** Topics are assigned to questions, questions compared, duplicate papers marked, slides mapped to topics and questions.
4. **Read.** The reader draws the PDF and places marks by those fractions, so they fit at any zoom.

An annotation stores only *where* and *which topic*. Its colour and score are computed from current statistics when read, so a new paper never leaves stale colours.

## Main decisions
- **Statistics are plain functions** (`services/stats.ts`) with no database or AI, so they can be tested exactly. Every number on screen links to the questions behind it.
- **Jobs live in PostgreSQL.** Workers claim rows with `FOR UPDATE SKIP LOCKED` and update a heartbeat. If a worker dies, another picks the job up.
- **Precision before recall.** An uncertain link appears as a suggestion in the panel, never as an underline.
- **Access in one place.** Every query for documents and questions uses the same visibility filter: public, or owned by you.
- **Search** combines full text, trigrams for typos and vectors, merged by reciprocal rank.

## Security
bcrypt passwords; session tokens stored only as hashes in an HttpOnly, SameSite cookie; origin check on writes; roles checked per route; rate limits; content security policy; upload limits; archive limits against bombs, traversal and links; downloads only from allowed hosts with private addresses blocked; audit log; optional ClamAV.

## Lightweight mode
The defaults are the lightweight mode: one worker, a CPU embedding model and no language model. The document service used about 300 MB of memory here.
