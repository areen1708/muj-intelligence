# Development progress

Last updated: 23 December 2026

## Status
All features of the specification are built and scoped to MUJ B.Tech CSE Semester 4, except the items under "Not done".

## Test results (last run)
| Suite | Result |
|---|---|
| Document service, pytest | 33 passed |
| API: units, integration, security, providers, migrations | 115 passed |
| Web components | 7 passed |
| Browser: 20-step acceptance, privacy, phone, folder import | 4 passed |
| Type check, production build | clean |
| GitHub Actions: all suites above and both Docker image builds | passed |
| Extraction and matching on synthetic documents | see docs/EVALUATION.md |

## Done
- Catalogue verified against the official 2025-26 scheme and syllabus PDFs
- Automatic import of a local folder (with Google Drive ZIPs), classified by document content
- One-command Mac installer
- Demo data that cannot mix with real papers and can be removed completely
- Uploads, versions, ZIP, manifest and Drive import, job queue with recovery
- Question extraction, OCR, topics, similarity, duplicate papers, statistics, priority score
- Smart Reader, paper viewer with links in both directions, revision mode, phone layout
- Tutor with sources in English, Hinglish and Hindi, exact numerical solvers
- Planner, coverage, mock tests, answer estimates, flashcards, notes and exports, progress, search
- Admin: review, corrections, imports, catalogue, users, scoring, usage, audit

## Not done, or not verified
- No real papers loaded, so no accuracy figure for real documents
- The whole application has not been started with `docker compose up` (CI builds both images)
- The installer has not run on the owner's MacBook
- Google Drive and the three AI providers tested against stubs only
- No MUJStella connector (its terms forbid it), no email, no password reset

## Problems found and fixed during browser testing
- Signing in did not update the page: clearing the cache detached the session query
- The tutor quoted outline slides as if they were explanations
- "Explain paging" and "Explain demand paging" merged when neither topic was known
- Parallel OCR jobs slowed each other to a halt: Tesseract is now limited to one thread per job
- Exact topic names now come first in search
- Setup failed on a clean machine because seeding needs the document service; it now starts one for that step

## Technical decisions
See docs/ARCHITECTURE.md and the last section of docs/LIMITATIONS.md.

## Next steps
1. Run the Mac installer on the MacBook
2. Put the real handouts, papers and lectures into `import/` and import them
3. Correct the results under Admin, then label them in `tests/evaluation` and publish real accuracy
4. Connect Ollama and compare its answers with the built-in ones
5. Confirm the Project Based Learning code with the department
