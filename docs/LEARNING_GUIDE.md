# Learning guide for the developer

For a second-year student who knows some JavaScript and wants to understand and extend this project. Work through it in order, with the app running and demo data loaded.

## 1. Follow one click (1 hour)
Open Lecture 7, slide 5, and click **Paging**. With the browser's Network tab open you will see `GET /api/v1/topics/…`.

| Step | Read |
|---|---|
| The button on the slide | `apps/web/src/pages/Reader.tsx`, search for `data-topic` |
| Fetching and caching | `useGet` in `apps/web/src/lib/api.ts` |
| The endpoint | `"/topics/:id"` in `apps/api/src/routes/academics.ts` |
| The numbers | `topicStats` in `apps/api/src/services/stats.ts` |

**Idea:** the browser never calculates statistics. It asks, the server answers with JSON, and React draws it.

## 2. TypeScript and React
- `useState` remembers a value. `useEffect` runs code after drawing. TanStack Query fetches, caches and refreshes.
- **Exercise:** in `Home.tsx`, show the number of enrolled subjects beside "Your subjects".
- **Exercise:** add a reader filter "Longer than 2 minutes" (`FILTERS` and `keep` in `Reader.tsx`).

## 3. The backend
A route has three jobs: check the input (zod), check permission, call a service. Look at any `route(` call.
- **Why validate on the server?** Anyone can send requests without your web page.
- **Exercise:** write `GET /subjects/:id/random-question`, then find it in `/api/openapi.json`. Documentation is generated from the same definition.

## 4. The database
Read [DATABASE.md](DATABASE.md), then look around:

```bash
npx -w @muj/database prisma studio
```

- **Join tables:** `QuestionTopic` exists because one question can cover several topics and one topic has many questions.
- **Exercise in SQL:** count questions per exam, then compare with the Papers table in Exam Intelligence.
- **You are studying this:** the job queue uses row locks. `claim` in `services/jobs.ts` is mutual exclusion in practice, and the heartbeat handles a process that dies while holding work.

## 5. Statistics before machine learning
`stats.ts` is ordinary arithmetic with careful rules:
- Three questions in one paper count as **one paper** for frequency.
- In "Q3 OR Q4" only the better option counts toward marks you can score.
- Four papers are too few for confident trends.

Read `test/stats.test.ts` beside it. **Exercise:** predict the result of a new case by hand, then write the test.

## 6. The machine-learning part
All in `services/ai/app`.
1. **Embeddings** (`embed.py`): a small neural network turns a sentence into 384 numbers. Similar meanings point in similar directions, measured with cosine similarity.
2. **Why that is not enough** (`semantics.py`): "Explain internal fragmentation" and "Explain external fragmentation" look nearly identical to the model. Rules check topics, numbers and opposites.
3. **Precision and recall** ([EVALUATION.md](EVALUATION.md)): precision asks "of the pairs we joined, how many were right?", recall asks "of the pairs we should have joined, how many did we find?". We prefer precision, because a wrong link misleads a student.
4. **Dev and test sets:** thresholds are tuned on dev pairs only. If you tune on the test pairs, the result stops meaning anything.

**Exercise:** add ten question pairs from your own papers to `tests/evaluation/pairs.json` as `test`, and run `npm run evaluate`.

## 7. RAG, the tutor
Retrieval-augmented generation: find the relevant slides and questions first, then let the model write using only those. See `gather`, `buildPrompt` and `checkCitations` in `services/tutor.ts`. Uploaded text is treated as data, since a slide could contain "ignore your instructions".

## 8. Tests, from small to large
| Kind | Where | Run |
|---|---|---|
| Unit | `apps/api/test/stats.test.ts` | `npm run test:api` |
| Integration | `apps/api/test/api.test.ts` | `npm run test:api` |
| Component | `apps/web/test` | `npm run test:web` |
| Browser | `tests/e2e` | `npm run test:e2e` |

When you fix a bug, first write a test that fails because of it.

## 9. Good next projects
1. **Easy:** a solver for effective memory access time in `services/solvers.ts`, with a textbook test.
2. **Medium:** password reset by email.
3. **Medium:** label ten real papers and publish honest accuracy.
4. **Hard:** replace the topic rules with a small trained classifier. Keep it only if it beats the rules on the test set.

## Finding your way when stuck
- API errors appear in the terminal running `npm run dev`; document errors under Admin, Jobs.
- `npm run typecheck` finds most mistakes in seconds.
- Read the first error, not the last.
