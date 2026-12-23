# MUJ Intelligence

Exam preparation for **Manipal University Jaipur, B.Tech CSE, Semester 4**. Upload lectures and past papers. The app extracts the questions, counts what was really asked, and underlines those topics on your slides. Click an underline to see the exact questions, years, marks and question numbers, and open the original paper at that place.

An independent student project. It is not run or endorsed by the university, and it never predicts papers.

## Start on a Mac (Apple Silicon or Intel)

One command installs the tools, database, language model and app, starts everything and opens your browser. It is safe to run again.

```bash
curl -fsSL https://raw.githubusercontent.com/areen1708/muj-intelligence/main/infrastructure/scripts/mac.sh -o /tmp/muj-mac.sh && bash /tmp/muj-mac.sh
```

It uses Homebrew (and installs it if missing, asking for your Mac password), downloads the project to `~/muj-intelligence`, and creates a local PostgreSQL role `muj` with superuser rights, which the migrations need for `pgvector`. The first run downloads about 1 to 2 GB. Read [`mac.sh`](infrastructure/scripts/mac.sh) first if you want to know every step.

Later, start it with:

```bash
cd ~/muj-intelligence && npm run app
```

Sign in at http://localhost:5173 with `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `~/muj-intelligence/.env`.

## Add your papers and lectures

1. Put PDFs, PPTs, Word files or whole Google Drive ZIP downloads into `~/muj-intelligence/import`. Any folder structure works.
2. Open **Admin, Import**, press **Import folder now**, and leave "Keep watching" ticked to pick up new files automatically.

Or from the terminal, where `--dry-run` first shows how each file would be filed:

```bash
npm run import -- ~/Downloads/Sem4 --dry-run
```

The app reads subject, academic year, exam and document type from the names **and from the documents**. It refuses other semesters, and lists anything unclear instead of guessing. Import only material you may use and share; see [Sources](docs/SOURCES.md).

To look around first, load synthetic demo papers (always labelled "Demo data"). They cannot be mixed with real ones, so remove them before importing:

```bash
npm run demo
```

```bash
npm run demo -- --remove
```

On Linux, install Node 22, Python 3.11+, PostgreSQL with pgvector, Tesseract and LibreOffice, create the `muj` role and databases as in [`mac-db.sh`](infrastructure/scripts/mac-db.sh), then run `npm run setup` and `npm run app`. `docker compose up -d db` provides just the database.

## What works without an AI key

Everything except freely written explanations. Extraction, statistics, the reader, search, planner, mocks, flashcards and notes run locally. Without a provider the tutor quotes your slides with sources and solves eight kinds of numerical exactly. See [AI usage and cost](docs/AI_USAGE.md) to connect Ollama (free, local), Gemini or OpenAI.

## Commands

| Command | Does |
|---|---|
| `npm run app` | Starts everything and opens the browser |
| `npm run import -- <folder>` | Imports a folder; `--dry-run` only shows the filing |
| `npm run dev` | API, document service and web app with reload |
| `npm test` | Document service, API and component tests |
| `npm run test:e2e` | Browser tests, including the 20-step acceptance scenario |
| `npm run evaluate` | Measures extraction and matching, writes `docs/EVALUATION.md` |
| `npm run typecheck` | TypeScript check of every package |
| `bash infrastructure/scripts/backup.sh` | Database and file backup |

`npm run test:e2e` needs a browser once: `npx playwright install chromium`.

## Documents

[Student guide](docs/STUDENT_GUIDE.md) · [Admin guide](docs/ADMIN_GUIDE.md) · [Developer learning guide](docs/LEARNING_GUIDE.md) · [Sources](docs/SOURCES.md) · [Architecture](docs/ARCHITECTURE.md) · [Database](docs/DATABASE.md) · [API](docs/API.md) · [Deployment](docs/DEPLOYMENT.md) · [AI usage and cost](docs/AI_USAGE.md) · [Measured accuracy](docs/EVALUATION.md) · [Known limitations](docs/LIMITATIONS.md) · [Progress log](DEVELOPMENT_PROGRESS.md)
