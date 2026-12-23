export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}
export const notFound = (what = "Item") => new HttpError(404, "NOT_FOUND", `${what} not found`);
export const forbidden = (m = "You do not have permission to do this") => new HttpError(403, "FORBIDDEN", m);
export const bad = (m: string, details?: unknown) => new HttpError(400, "BAD_REQUEST", m, details);
