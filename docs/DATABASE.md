# Database

Source of truth: `packages/database/prisma/schema.prisma`. The diagrams below list every foreign key; a line reads "parent to children".

## Catalogue

```mermaid
erDiagram
  University ||--o{ Degree : university
  Degree ||--o{ Branch : degree
  Branch ||--o{ Specialisation : branch
  University ||--o{ Semester : university
  University ||--o{ CurriculumVersion : university
  University ||--o{ Subject : university
  Subject ||--o{ SubjectOffering : subject
  Semester ||--o{ SubjectOffering : semester
  Branch |o--o{ SubjectOffering : branch
  Specialisation |o--o{ SubjectOffering : specialisation
  CurriculumVersion ||--o{ SubjectOffering : curriculumVersion
  Subject ||--o{ Module : subject
  CurriculumVersion |o--o{ Module : curriculumVersion
  Subject ||--o{ Topic : subject
  Module |o--o{ Topic : module
  Topic |o--o{ Topic : parent
  Topic ||--o{ TopicAlias : topic
  Topic ||--o{ TopicDependency : topic
  Topic ||--o{ TopicDependency : prerequisite
```

## Documents and questions

```mermaid
erDiagram
  Subject ||--o{ Resource : subject
  ResourceVersion |o--o{ Resource : currentVersion
  Resource ||--o{ ResourceSource : resource
  Resource ||--o{ ResourceVersion : resource
  ResourceVersion ||--o{ DocumentPage : version
  DocumentPage ||--o{ DocumentTextBlock : page
  Subject ||--o{ Examination : subject
  Resource ||--o{ Examination : resource
  Examination |o--o{ Examination : duplicateOf
  Subject ||--o{ Question : subject
  Resource ||--o{ Question : resource
  ResourceVersion ||--o{ Question : version
  Examination |o--o{ Question : examination
  QuestionCluster |o--o{ Question : cluster
  Question ||--o{ QuestionTopic : question
  Topic ||--o{ QuestionTopic : topic
  Subject ||--o{ QuestionCluster : subject
  Question ||--o{ QuestionSimilarity : a
  Question ||--o{ QuestionSimilarity : b
  Question ||--o{ QuestionPageMapping : question
  DocumentPage ||--o{ QuestionPageMapping : page
  DocumentPage ||--o{ PageTopicMapping : page
  Topic ||--o{ PageTopicMapping : topic
  ResourceVersion ||--o{ Annotation : version
  DocumentPage ||--o{ Annotation : page
  DocumentTextBlock |o--o{ Annotation : block
  Topic ||--o{ Annotation : topic
  Question ||--o{ Solution : question
  Subject ||--o{ Topic : subject
  Topic |o--o{ Topic : parent
  ResourceVersion |o--o{ ProcessingJob : version
  Subject ||--o{ AnalyticsCache : subject
```

## Students

```mermaid
erDiagram
  User ||--o{ Session : user
  User ||--o{ Enrolment : user
  User ||--o{ StudentProgress : user
  User ||--o{ PageProgress : user
  User ||--o{ StudyDay : user
  User ||--o{ Bookmark : user
  User ||--o{ PersonalNote : user
  User ||--o{ RecentView : user
  User ||--o{ StudentExam : user
  User ||--o{ StudyPlan : user
  StudyPlan ||--o{ StudyTask : plan
  User ||--o{ MockExam : user
  MockExam ||--o{ MockQuestion : mockExam
  User ||--o{ StudentAttempt : user
  MockExam |o--o{ StudentAttempt : mockExam
  User ||--o{ Flashcard : user
  User ||--o{ GeneratedNote : user
  User ||--o{ AiConversation : user
  AiConversation ||--o{ AiMessage : conversation
  AiMessage ||--o{ Citation : message
```

Tables without foreign keys: `ImportRun` (parent of `ImportLog`), `AuditLog`, `AiUsage`, `Setting`, `RemovalRequest`.

## Worth knowing
- **Resource and ResourceVersion**: a resource is "Lecture 7"; each upload is a version. Pages, questions and annotations belong to a version, so replacing a file replaces them together.
- **AUTO and ADMIN rows**: re-analysis deletes only automatic results. Reviewer decisions stay.
- **Examination.duplicateOfId**: duplicates stay visible but are left out of statistics.
- **Rects** are `[x0, y0, x1, y1]` from 0 to 1, relative to the page.
- **Search indexes** (HNSW for vectors, trigram for typos) are in the second migration in SQL, because Prisma cannot describe them.

## Changing the schema
Edit `schema.prisma`, then create a migration and read it before committing:

```bash
npx -w @muj/database prisma migrate dev --name describe_change
```

Prisma will propose dropping the three search indexes. Delete those `DROP INDEX` lines. `apps/api/test/migrations.test.ts` fails if an index goes missing.
