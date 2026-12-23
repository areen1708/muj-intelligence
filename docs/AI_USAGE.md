# AI usage and cost

| Task | Runs on | Cost |
|---|---|---|
| Reading documents, OCR | PyMuPDF, LibreOffice, Tesseract, local | Free |
| Meaning vectors | all-MiniLM-L6-v2 (83 MB), local CPU | Free |
| Extraction, topics, matching, statistics, planning | Rules and arithmetic, local | Free |
| Numerical solutions | Eight exact solvers, local | Free |
| Tutor explanations, notes in prose, answer feedback | Optional language model | Depends on provider |

No percentage, count or score ever comes from a language model.

## Connecting a provider
Edit `.env` and restart the API.

**Ollama** (free, private):

```bash
ollama pull llama3.2:3b
```

```
LLM_PROVIDER=ollama
LLM_MODEL=llama3.2:3b
```

A 3B model fits an 8 GB M2. With 16 GB, try an 8B model for better answers.

**Gemini or OpenAI**: set `LLM_PROVIDER`, `LLM_MODEL` and the key, plus the current price per million tokens in `LLM_INPUT_USD_PER_MTOK` and `LLM_OUTPUT_USD_PER_MTOK`. Paid providers stay off until prices are set, because the spending limit cannot work without them.

## Cost control
- `LLM_MONTHLY_BUDGET_USD` (default 5) stops calls for the month. The tutor then answers from your slides directly.
- One tutor answer is capped at 1,500 output tokens. Cost = input tokens x input price + output tokens x output price.
- Admin, AI usage shows calls, tokens, cost and failures by feature.

## Privacy and safety
- Keys stay on the server.
- Private documents are withheld from external providers unless their owner allows it in Settings. Local models may read them.
- Document text is passed as quoted data that the model is told not to obey. Raw HTML and images in answers are never shown.
- Citations pointing to a source that was not supplied are removed. An answer without sources is marked as general knowledge.
