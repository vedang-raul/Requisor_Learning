// A course save's failure, with the HTTP status it came with (plan task 3.2b1, decision 8). The course
// PUT answers 409 only when the course changed since it was opened, so the wizard's automatic save can
// tell a stale course, which a reload fixes, from any other failure. page.tsx and the store import it,
// so nothing here may need the server.

/** A failed course save: the server's message, as the store has always shown it, and the response's status. */
export class CourseSaveError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "CourseSaveError";
    this.status = status;
  }
}

/** How a lesson save ended. */
export type LessonSaveOutcome = "saved" | "stale" | "failed";

/**
 * What a thrown lesson save error means: stale only for the course PUT's 409, and failed for anything
 * else. For lesson saves only (upsertLesson and deleteLesson, which always PUT): a create's POST also
 * answers 409, for a slug that is taken, and that isn't a stale course.
 */
export function failedSaveOutcome(error: unknown): "stale" | "failed" {
  return error instanceof CourseSaveError && error.status === 409 ? "stale" : "failed";
}
