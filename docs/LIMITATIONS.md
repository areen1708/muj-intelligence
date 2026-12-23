# Known limitations

## Data
- **No real MUJ papers or lectures are included.** Only the syllabus is real. Statistics stay empty until you upload papers.
- **Accuracy on real papers is unknown.** The figures in [EVALUATION.md](EVALUATION.md) come from synthetic documents written for this project. Label some real papers and extend `tests/evaluation` before quoting any percentage.
- The catalogue follows the scheme for **session 2025-26 onwards**. Older batches have other codes (Operating Systems was CSE2202, for example). Earlier codes we could verify are accepted when reading papers.
- **Project Based Learning - 1** is marked unconfirmed: the official scheme prints a placeholder code and no topics.
- Subjects that exist only in the older 2023 scheme are not included. An administrator can add them as unconfirmed.
- MUJ exam dates are not imported.

## Sources
- **There is no MUJStella connector**, because its terms forbid scraping. See [SOURCES.md](SOURCES.md) for what is allowed.
- The Google Drive import uses the official API and is tested against a stub. It has not been run against real Drive, because no key was available.

- Classification by content is tested on synthetic documents and hand-written page headers only. Check the import log for your first real batch, or use `--dry-run`.

## Matching
- Matching prefers missing a link over inventing one: on the held-out synthetic pairs, precision was 1.00 and recall 0.70. Some reworded questions will not be grouped. Reviewers can join them under Admin, Patterns.
- OCR is for printed English. Handwriting is read poorly, so typed answers are assessed better than photos.
- Formula and diagram detection uses layout rules and can miss unusual ones.

## AI
- Gemini, OpenAI and Ollama adapters are tested against stubs, not live services.
- Without a provider, Hinglish and Hindi apply to headings and tips. The points stay in the language of your slides.
- Marks for answers are estimates. Submitted code is never executed.

## Operation
- CI builds both Docker images, but the whole application has not yet been started with `docker compose up`. The compose file passes `docker compose config`.
- The Mac installer runs in CI on an Apple Silicon machine (macOS 15). It has not been tried on your own MacBook.
- No email service: no address verification and no "forgot password".
- Virus scanning runs only if `CLAMSCAN_PATH` is set.
- PyMuPDF is licensed under **AGPL-3.0**. Offering this to others over a network means publishing your source or buying a commercial licence.

## Differences from the original specification
- The job queue is PostgreSQL (`SKIP LOCKED`) instead of Redis and BullMQ: one service fewer, and jobs commit together with data.
- Small own components replace shadcn/ui, Framer Motion and Recharts.
- The acceptance test uses **Paging** where the specification used cache mapping, because Computer Organisation is a Semester 3 subject.
