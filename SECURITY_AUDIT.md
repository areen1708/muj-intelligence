# Security audit

Defensive review before a private beta for a small group of invited students. The code was read first without changing it, at commit `6a81f4f` on 24 December 2026. Statements marked "tested" were tried against that version running in Docker.

**Verified**: confirmed in the code, and tested where stated. **Partial**: some protection, with a gap. **Missing**: no protection. **Unverified**: could not be checked. **Not applicable**: does not concern this beta.

## High

| # | Finding before the fixes | Class | Evidence | Now |
|---|---|---|---|---|
| H1 | **Anybody with the address could create an account and download all shared course material.** Tested: a stranger registered and downloaded a paper. | Missing | `apps/api/src/routes/auth.ts` (`/auth/register`), `apps/api/src/lib/auth.ts` (`canSee`) | Fixed. `SIGNUP_CODE` is needed to register and is compared in constant time. The app does not start on a public address without one. |
| H2 | **The PDF viewer had a known hole**: a crafted PDF could run JavaScript in a reader's session ([GHSA-hq66-cqwq-w95j](https://github.com/advisories/GHSA-hq66-cqwq-w95j), `pdfjs-dist` 5.7.284). The content security policy blocks `eval`, which may limit it; no exploit was tried. | Verified (version) | `package-lock.json`, `apps/web/src/components/PdfPage.tsx`, policy in `apps/api/src/app.ts` | Fixed by updating to 6.5. |

## Medium

| # | Finding before the fixes | Class | Evidence | Now |
|---|---|---|---|---|
| M1 | An uploaded Office file could make the server send requests into its own network. Tested: LibreOffice fetched a linked picture from another container. | Missing | `services/ai/app/extract.py` (`to_pdf`) | Fixed twice: LibreOffice may not follow links, and in Docker the document service has no way out. |
| M2 | A public installation could start with the example administrator password, the default database password or cookies without `Secure`. Only `AI_SERVICE_TOKEN` was checked. Tested. | Partial | `apps/api/src/config.ts`, `docker-compose.yml` | Fixed. The app refuses to start and names what is missing. |
| M3 | HTTPS was described but not included. | Partial | `docs/DEPLOYMENT.md` | Fixed. `docker-compose.prod.yml` adds Caddy with automatic certificates. |
| M4 | One student could fill the disk that the database shares, or exhaust memory with 20 files of 80 MB in one request. | Missing | `apps/api/src/routes/documents.ts` (`files`), `apps/api/src/services/uploads.ts` | Fixed for students: 500 MB each (`STUDENT_STORAGE_MB`), checked before the body is read. Contributors and above are trusted. |
| M5 | No way to recover or lock an account, for instance after a password leaked. | Missing | `docs/LIMITATIONS.md`, `apps/api/src/routes/admin.ts` | Fixed. `npm run account -- reset <email>` on the server sets a new password and signs out every device. |
| M6 | Docker had no automatic backup, and no restore had been tried. Containers did not restart after a crash or reboot. | Partial | `docker-compose.yml`, `infrastructure/scripts/backup.sh` | Fixed. Daily backups, restart policy, and CI restores a backup each time. **They are on the same server: copy them elsewhere.** |
| M7 | `csv-parse` 6 had a moderate advisory. Only administrators can reach it. | Verified (version) | `apps/api/src/services/importer.ts` | Fixed by updating to 7. |
| M8 | Successful sign-ins used up the sign-in limit, so friends on one Wi-Fi could lock each other out. | Partial | `apps/api/src/routes/auth.ts` (`limit`) | Fixed. Only failed attempts count; guessing still stops within 20 tries in 15 minutes. |

## Checked and found in order

| Area | Class | Evidence |
|---|---|---|
| Every endpoint except health, API description and sign-in needs an account. Tested: 121 endpoints answered 401. | Verified | `apps/api/src/lib/router.ts`, `tests/deploy/check.mjs` |
| Files are never served as static files, only after an access check. Tested. | Verified | `apps/api/src/routes/documents.ts` (`/documents/:id/file`), `apps/api/src/lib/storage.ts` |
| Private uploads are visible to their owner only, not even to administrators. | Verified | `apps/api/src/lib/auth.ts` (`canSee`), `tests/e2e/acceptance.spec.ts` |
| Notes, chats, plans, mocks and cards are always looked up together with their owner. | Verified | `apps/api/src/routes/study.ts`, `apps/api/src/routes/ai.ts` |
| Students cannot open administration or give themselves a role. | Verified | `apps/api/test/api.test.ts` |
| bcrypt passwords, hashed session tokens, HttpOnly and SameSite cookies, equal timing for unknown accounts. | Verified | `apps/api/src/lib/auth.ts` |
| Writes from other websites are refused. | Verified | `apps/api/src/app.ts` |
| Database queries are parameterised. | Verified | `apps/api/src/services/retrieval.ts`, `apps/api/src/lib/db.ts` |
| Text from documents or a model is never rendered as HTML. | Verified | `apps/web/src/components/Markdown.tsx` |
| ZIP bombs, path traversal, symbolic links and downloads from private addresses are refused. | Verified | `apps/api/src/services/importer.ts`, `apps/api/test/safety.test.ts` |
| No course material, `.env` or known key format in the Git history. The PDFs and slides there are synthetic test files. | Verified | `tests/fixtures/generated`, `.gitignore` |
| Database and document service are not reachable from outside. | Verified | `docker-compose.yml`, `tests/deploy/run.sh` |

## Open, accepted for this beta

| Finding | Class | What to do |
|---|---|---|
| An invited student can pass the code on, or share a downloaded file. No software prevents that. | Partial | Change `SIGNUP_CODE` once everybody has joined. |
| Whether you may share this course material, some of whose file names carry the names of other people or sites. | Unverified | Only you can answer this. Keep the group small and remove a file when asked (Admin, Removals). |
| Three CI artifacts named `mac-results` from 23 December are downloadable from this public repository. Storage was not reachable from here, so their content was not read. CI only has synthetic files. | Unverified | Delete them under Actions if you do not need them. |
| Sign-ups are not confirmed by email, and there is no second factor. | Missing | The invite code is enough for a known group. |
| Virus scanning is off unless `CLAMSCAN_PATH` is set. | Partial | Files are private to the uploader until a reviewer shares them. |
| Request limit of 600 a minute counts per network address, so a large group on one Wi-Fi shares it. | Partial | Raise it in `apps/api/src/app.ts` if it is ever reached. |
| Four low-severity advisories around KaTeX; the fix is a breaking change. A Pillow advisory concerns a function that is not used here. | Verified | Update with the next maintenance. |
| `main` has no branch protection. | Missing | Optional with one maintainer. |
| PyMuPDF is AGPL-3.0. | Partial | Keep this repository public, or buy a licence. |

## Not applicable

Payment data, several universities in one installation, single sign-on, a web application firewall and round-the-clock monitoring: none exists or is needed for a small private beta.

## How the fixes are tested

`apps/api/test` (invite code, access without an account, storage limit, account reset, unsafe settings), `services/ai/tests` (linked picture) and `tests/deploy/run.sh`. The last one starts the production stack with HTTPS, checks it from outside, restores a backup into an empty database and replaces every container. CI runs all of them.
