/** Types and constants shared by the API and the web app. */
export type Tier = "CRITICAL" | "VERY_HIGH" | "HIGH" | "MODERATE" | "LOWER" | "NOT_ASKED";

export const TIERS: Record<Tier, { label: string; min: number }> = {
  CRITICAL: { label: "Critical", min: 85 },
  VERY_HIGH: { label: "Very high", min: 70 },
  HIGH: { label: "High", min: 55 },
  MODERATE: { label: "Moderate", min: 40 },
  LOWER: { label: "Lower historical priority", min: 0 },
  NOT_ASKED: { label: "Not asked in available papers", min: -1 },
};

export function tierOf(score: number, papers: number): Tier {
  if (papers === 0) return "NOT_ASKED";
  return score >= 85 ? "CRITICAL" : score >= 70 ? "VERY_HIGH" : score >= 55 ? "HIGH" : score >= 40 ? "MODERATE" : "LOWER";
}

export interface ImportanceWeights { frequency: number; marks: number; recency: number; pattern: number; syllabus: number; coursework: number }
export const DEFAULT_WEIGHTS: ImportanceWeights = { frequency: 30, marks: 25, recency: 15, pattern: 10, syllabus: 10, coursework: 10 };

/** Topic states that count as "completed" for historical coverage. */
export const COMPLETED_STATES = ["UNDERSTOOD", "PRACTISED", "MASTERED"] as const;

export const CATEGORY_LABEL: Record<string, string> = {
  HANDOUT: "Course handout", LECTURE_PPT: "Lecture slides", LECTURE_PDF: "Lecture PDF", FACULTY_NOTES: "Faculty notes", HANDWRITTEN_NOTES: "Handwritten notes",
  PYQ: "Previous year paper", ASSIGNMENT: "Assignment", TUTORIAL: "Tutorial", LAB_MANUAL: "Lab manual", PRACTICAL: "Practical questions", SOLUTION: "Solution scheme",
  REFERENCE: "Reference book", FORMULA_SHEET: "Formula sheet", STUDENT_NOTES: "Student notes",
};
/** Categories that get phrase-level annotations. */
export const LECTURE_CATEGORIES = ["LECTURE_PPT", "LECTURE_PDF", "FACULTY_NOTES", "FORMULA_SHEET", "STUDENT_NOTES", "HANDWRITTEN_NOTES", "REFERENCE"];
export const EXAM_LABEL: Record<string, string> = { MTE: "MTE", ETE: "ETE", MAKEUP: "Make-up", SUMMER: "Summer", OTHER: "Other" };
export const examName = (e: { examType?: string | null; academicYear?: string | null; paper?: string | null }) =>
  `${e.examType ? EXAM_LABEL[e.examType] : "Exam type unknown"} ${e.academicYear ?? "(year unknown)"}${e.paper ? ` (${e.paper})` : ""}`;

export const SIMILARITY_LABEL: Record<string, string> = {
  EXACT: "Exact repeat", PARAPHRASE: "Reworded repeat", NUMERIC_VARIANT: "Same template, new values", SAME_METHOD: "Same solution method", SAME_CONCEPT: "Same concept",
};
export const TUTOR_MODES: Record<string, string> = {
  beginner: "Beginner explanation", detailed: "Detailed concept", exam: "Exam answer", revision: "Last-minute revision", numerical: "Solve numericals",
  code: "Explain code", definition: "Textbook definition", viva: "Viva preparation", socratic: "Guide me with questions", quiz: "Quiz me",
};
