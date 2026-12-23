# Document service: PDF, slides, OCR, embeddings. Runs on amd64 and arm64 (Apple Silicon).
FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr libreoffice-impress libreoffice-writer fonts-dejavu fonts-liberation curl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY services/ai/requirements.txt services/ai/
RUN pip install --no-cache-dir -r services/ai/requirements.txt
COPY infrastructure/scripts/fetch-models.sh infrastructure/scripts/
RUN apt-get update && apt-get install -y --no-install-recommends perl && rm -rf /var/lib/apt/lists/* && bash infrastructure/scripts/fetch-models.sh
COPY services/ai/app services/ai/app
RUN useradd -m app && chown -R app /app
USER app
WORKDIR /app/services/ai
ENV EMBEDDING_MODEL_DIR=/app/models/all-MiniLM-L6-v2 HOME=/tmp
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=4s --start-period=40s CMD curl -fsS http://localhost:8000/health || exit 1
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
