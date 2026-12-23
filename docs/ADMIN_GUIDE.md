# Admin guide

Roles: **Student**, **Contributor** (may add solutions for review), **Reviewer** (approves and corrects), **Administrator** (also imports, catalogue, users, scoring).

## Loading a subject
1. Upload the **course handout** first. It sets modules and topics.
2. Upload **past papers** with visibility "Everyone". Good file names help: `CSC2201_ETE_2024-25.pdf`.
3. Upload lectures, assignments and tutorials.
4. Open Admin, Overview and clear what is listed there.

Share only material you are allowed to share. Files that students can find online are not automatically free to redistribute.

## Importing many files
- **Folder on this computer** (easiest): put files, folders and Google Drive ZIP downloads into the import folder shown under Admin, Import. With "Keep watching", new and changed files are imported within about a minute. Deleting a file there does not delete it from the app.
- **ZIP**: course code, type and year are read from names, for example `CSC2201/PYQ/ETE_2024-25.pdf`.
- **CSV or JSON manifest**: columns `filename,url,authorised` and optionally `courseCode,category,examType,academicYear,title,faculty`. A row downloads only if `authorised` is `yes` **and** its host is allowed under Scoring. Rows without `yes` are recorded in the import log as links and nothing is downloaded.
- **Google Drive**: set `GOOGLE_DRIVE_API_KEY`, then paste a link-shared folder. It can check daily or weekly.

Subject, type, exam and year come from file and folder names first and then from the document: printed course code, course name, exam heading, title, and syllabus topics. If the name and the document disagree, or nothing is clear, the file is **not** imported and the log says why. Renaming it or moving it into a folder such as `Operating Systems/PYQ` settles it.

Demo data has to be removed before real documents are shared. The button is on the same page.

Every file gets an entry in the import log: imported, updated, unchanged, link only or failed, with the reason. Running an import again skips files that have not changed.

## Reviewing
| Section | Use it to |
|---|---|
| Documents | Approve student uploads, fix paper details, correct OCR text |
| Questions | Correct text, marks and topics, split a wrongly joined question, reject |
| Topics | Rename, add aliases, merge. Aliases decide what is matched and underlined |
| Patterns | Join or separate questions treated as the same |
| Solutions | Approve contributed solutions |
| Jobs | See progress and retry failures |

In the reader, "Review marks on this page" confirms or removes an underline. Your decisions survive re-analysis.

Duplicate papers are detected and not counted twice. If the app is wrong, open Paper details; the decision is stored.

## New versions
Use the replace button on a document. The old version stays readable until the new one is processed, then all its marks are rebuilt.

## Removal requests
Students can ask for a shared document to be removed. "Delete document" also removes its questions from the statistics.
