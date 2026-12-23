# API

Base path `/api/v1`. The complete, generated description is at **`/api/openapi.json`** on a running server; import it into Postman, Insomnia or Swagger Editor.

- **Success**: `{ "data": …, "meta": { "total", "page", "pageSize" } }`. `meta` only on lists.
- **Error**: `{ "error": { "code": "NOT_FOUND", "message": "…", "details": … } }`
- **Session**: `POST /auth/login` sets the HttpOnly cookie `muj_session`. Browsers must call from the app's own origin.
- Lists take `page` and `pageSize`. Unknown and forbidden documents both answer 404, so nobody can probe for private files.

| Area | Main endpoints |
|---|---|
| Account | `/auth/register` `/auth/login` `/auth/logout` `/auth/me` `/auth/password` `/auth/export` |
| Subjects | `/subjects` `/subjects/{id}` and `/resources` `/questions` `/topics` `/analytics` `/importance` `/heatmap` `/clusters` below it, `/topics/{id}` `/home` |
| Documents | `POST /uploads`, `/documents/{id}` with `/file` `/pages` `/annotations` `/important-slides` `/questions` `/search` |
| Questions | `/questions/{id}` with `/similar` `/slides` `/solutions` |
| Study | `/progress` `/coverage/calculate` `/planner/generate` `/plans` `/mock-exams` `/attempts` `/answers/evaluate` `/flashcards` `/notes` `/personal-notes` `/bookmarks` `/exams` `/solve` |
| AI | `/ai/chat` `/ai/explain` `/ai/conversations` `/ai/generate-notes` |
| Search | `/search` `/search/suggest` |
| Admin | `/admin/*` `/imports` `/imports/drive` `/analysis` |

```bash
curl -c jar -H 'content-type: application/json' -d '{"email":"admin@example.com","password":"YOUR_PASSWORD"}' http://localhost:4000/api/v1/auth/login
```

```bash
curl -b jar http://localhost:4000/api/v1/subjects
```
