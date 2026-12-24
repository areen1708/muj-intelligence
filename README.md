# MUJ Intelligence

Exam preparation for **Manipal University Jaipur, B.Tech CSE, Semester 4**. Upload lectures and past papers. The app extracts the questions, counts what was really asked, and underlines those topics on your slides. Click an underline to see the exact questions, years, marks and question numbers, and open the original paper at that place.

An independent student project. It is not run or endorsed by the university, and it never predicts papers.

## Quick start

On a Mac with [Homebrew](https://brew.sh), one command installs what is missing, creates the database and opens the app. Use the same command every time you want to start it:

```bash
./start.sh
```

To start with the Semester 4 course material already in the app, use this instead. It collects the files, imports them and checks the counts:

```bash
./start.sh --materials
```

Put the files into a folder named `course-materials` first; Git ignores it. **Never add course material to this public repository or to a published release.** Only a draft release named `course-materials-v1` is private: people with write access can fetch it after `gh auth login`. What is expected is listed in `infrastructure/course-materials.json`. Running it again skips what is already there.

It also works on Debian/Ubuntu once the packages it names are installed. Then sign in and add your material:

- **Many files:** Admin, Import. Upload one ZIP (up to 80 MB and 500 files) with a folder per subject, such as `DAA/PYQ`, `DAA/Lectures`, `OS/PYQ`, `CN/Assignments`.
- **A few files:** Study Materials, Upload.

## Manual setup on a Mac (Apple Silicon or Intel)

Install the tools:

```bash
brew install node@22 python@3.12 postgresql@18 pgvector tesseract
```

```bash
brew install --cask libreoffice
```

`node@22` and `postgresql@18` are not put on your PATH automatically. Run the `echo ... >> ~/.zshrc` lines Homebrew prints for each, then open a new terminal.

Create the database:

```bash
brew services start postgresql@18
```

```bash
psql postgres -c "CREATE ROLE muj LOGIN SUPERUSER PASSWORD 'muj'" -c "CREATE DATABASE muj OWNER muj" -c "CREATE DATABASE muj_test OWNER muj"
```

Superuser is only for your own laptop: it lets the migrations install the `vector` extension and the tests create throw-away databases.

Set up and run:

```bash
npm run setup
```

```bash
npm run dev
```

Open http://localhost:5173. Sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD` from the new `.env` file.

**Try it with demo data** (synthetic Operating Systems papers and slides, always labelled "Demo data"):

```bash
npm run demo
```

Remove the demo data before adding real papers, so they never mix:

```bash
npm run demo -- --remove
```

If you prefer Docker for the database only, start Docker Desktop and run `docker compose up -d db` in place of the two database steps.

## What works without an AI key

Everything except freely written explanations. Extraction, statistics, the reader, search, planner, mocks, flashcards and notes run locally. Without a provider the tutor quotes your slides with sources and solves eight kinds of numerical exactly. See [AI usage and cost](docs/AI_USAGE.md) to connect Ollama (free, local), Gemini or OpenAI.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | API, document service and web app with reload |
| `npm test` | Document service, API and component tests |
| `npm run test:e2e` | Browser tests, including the 20-step acceptance scenario |
| `npm run evaluate` | Measures extraction and matching, writes `docs/EVALUATION.md` |
| `npm run typecheck` | TypeScript check of every package |
| `bash infrastructure/scripts/backup.sh` | Database and file backup |

`npm run test:e2e` needs a browser once: `npx playwright install chromium`.

## Documents

[Student guide](docs/STUDENT_GUIDE.md) · [Admin guide](docs/ADMIN_GUIDE.md) · [Developer learning guide](docs/LEARNING_GUIDE.md) · [Architecture](docs/ARCHITECTURE.md) · [Database](docs/DATABASE.md) · [API](docs/API.md) · [Deployment](docs/DEPLOYMENT.md) · [Security audit](SECURITY_AUDIT.md) · [AI usage and cost](docs/AI_USAGE.md) · [Measured accuracy](docs/EVALUATION.md) · [Known limitations](docs/LIMITATIONS.md) · [Progress log](DEVELOPMENT_PROGRESS.md)
