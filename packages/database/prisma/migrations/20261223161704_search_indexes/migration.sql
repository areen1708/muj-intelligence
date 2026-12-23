-- Hand-written: Prisma cannot express HNSW or expression indexes.
CREATE INDEX "DocumentPage_embedding_hnsw" ON "DocumentPage" USING hnsw ("embedding" vector_cosine_ops);
CREATE INDEX "Question_embedding_hnsw" ON "Question" USING hnsw ("embedding" vector_cosine_ops);
CREATE INDEX "DocumentPage_fts" ON "DocumentPage" USING gin (to_tsvector('english', coalesce("title",'') || ' ' || "text"));
CREATE INDEX "Question_fts" ON "Question" USING gin (to_tsvector('english', coalesce("context",'') || ' ' || "text"));
CREATE INDEX "Topic_name_trgm" ON "Topic" USING gin (lower("name") gin_trgm_ops);
CREATE INDEX "TopicAlias_trgm" ON "TopicAlias" USING gin ("normalised" gin_trgm_ops);
