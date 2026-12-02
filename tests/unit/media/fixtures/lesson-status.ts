// The lesson status route's tests (build 2.6b; pre-flight C41 to C43): its read of the lesson's
// media rows, the request and its path parameters. The pending upload is the reconcile fixtures'
// asset, render and job, so a test hands this read and the reconcile's statements to
// fixtures/reconcile.ts' setUp as one database, through its answers field.
import { createHash } from "node:crypto";
import { getRequest } from "./playback";
import { ASSET_ID, JOB_ID, RENDER_ID, SOURCE_KEY, steps, type Run } from "./reconcile";
import { CREATED, LESSON, OWNER, type Answer, type Answers, type Row } from "./repository";

export { LESSON };

/** A substring of getLessonMediaState's one statement, held by no other statement the route runs. */
export const STATE = "SELECT l.title, c.title AS course_title";
/** go-live's statement that clears a pending upload whose go-live checks failed (C43). */
export const REFUSE = "UPDATE lesson_media SET pending_asset_id = NULL";

/** The render's columns for an upload that has none yet: the LATERAL finds no row, so even the flags are null. */
export const NO_RENDER: Row = Object.freeze({
  render_id: null, render_status: null, render_error_code: null, render_job_id: null, render_claimable: null,
  render_queued_too_long: null,
});
/** The pending upload's columns for a lesson that has none. */
export const NO_PENDING: Row = Object.freeze({
  pending_id: null, pending_status: null, pending_source: null, pending_file_name: null, pending_size_bytes: null,
  pending_created_at: null, pending_owner_user_id: null, pending_source_key: null, pending_expired: null, uploaded_bytes: "0",
  ...NO_RENDER,
});

/**
 * The status read's row: the lesson's live video is a ready recording, and its pending upload's
 * newest render is submitted with its claim free, so a read reconciles it.
 */
export const stateRow = (changes: Row = {}): Row => Object.freeze({
  title: "Week 1", course_title: "Intro",
  live_status: "ready", live_source: "recording", live_file_name: "take 2.webm", live_duration_ms: 754_000,
  pending_id: ASSET_ID, pending_status: "processing", pending_source: "file", pending_file_name: "lecture.mp4",
  pending_size_bytes: "6442450944", pending_created_at: CREATED, pending_owner_user_id: OWNER, pending_source_key: SOURCE_KEY,
  pending_expired: false, uploaded_bytes: "6442450944",
  render_id: RENDER_ID, render_status: "submitted", render_error_code: null, render_job_id: JOB_ID, render_claimable: true,
  render_queued_too_long: false,
  ...changes,
});

/** The read once the pending upload went live: its asset is the lesson's video, and nothing is pending. */
export const wentLiveRow = (): Row => stateRow({
  live_status: "ready", live_source: "file", live_file_name: "lecture.mp4", live_duration_ms: 180_041, ...NO_PENDING,
});

/** The status read giving each row in turn, then the last again; null gives no row, as for a lesson gone. */
export const reads = (...rows: readonly (Row | null)[]): Answer => (_params, asked) => {
  const row = rows[Math.min(asked, rows.length - 1)];
  return row === null ? [] : [row];
};

/**
 * The status read as the database would answer it around one of go-live's writes: the first row
 * until the statement holding the key runs, the second after it.
 */
export function readsAround(key: string, before: Row, after: Row): Answers {
  let written = false;
  return [
    [key, () => {
      written = true;
      return [];
    }],
    [STATE, () => [written ? after : before]],
  ];
}

/** A GET of the status route for the lesson, addressed to this machine unless a host is given. */
export const statusRequest = (lessonId: string = LESSON, host?: string): Request => getRequest(`/api/media/lessons/${lessonId}/`, host);

/** The route's second argument: the path's parameters, as a promise. */
export const paramsFor = (lessonId: string = LESSON): { readonly params: Promise<{ lessonId: string }> } =>
  ({ params: Promise.resolve({ lessonId }) });

/** The run's steps, with the status read and go-live's refusal named as well as the reconcile's statements. */
export const routeSteps = (run: Run): readonly string[] => steps(run).map((step) => {
  if (step.startsWith(STATE)) return "STATE";
  return step.startsWith(REFUSE) ? "REFUSE" : step;
});

/** The shared limiter's key for a person: the sha256 of their id. */
export const accountKey = (userId: number): string => createHash("sha256").update(String(userId)).digest("hex");
