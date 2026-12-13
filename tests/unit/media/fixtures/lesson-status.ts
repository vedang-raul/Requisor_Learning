// The lesson status route's tests (build 2.6b; pre-flight C41 to C43; E1's E3; task 5.2s): its read
// of the lesson's media rows and of the live video's captions, the request and its path
// parameters. The pending upload is the reconcile fixtures' asset, render and job, so a test hands
// this read and the reconcile's statements to fixtures/reconcile.ts' setUp as one database,
// through its answers field. The live video is another asset, unless newVersionRow makes the
// reconcile fixtures' asset live with a new version. Task 5.1f and E2a add the permission read that
// every read with a live video makes, once: canManageAsset's statement, and the live asset's row for it.
// The TK design's T10 adds a take the recorder trimmed: live on an edit with no full-length copy, which
// the read queues (copy-render.ts) and follows; every other live video here has its copy. FB-LANGS (task
// C2) adds the translations' marks of a listed video's files, read with captions auto.
import { createHash } from "node:crypto";
import type { KeptSpan } from "@/lib/media/clips";
import { CAPTION_LINEAGE_SQL } from "./caption-translation";
import { CAPTION_SQL } from "./captions";
import { OTHER_RENDER_ID } from "./hls-playlists";
import { getRequest } from "./playback";
import { ASSET_ID, JOB_ID, RENDER_ID, SOURCE_KEY, SQL, steps, type Run } from "./reconcile";
import { CREATED, LESSON, LIVE_ASSET, OTHER_RENDER, OWNER, UNI, type Answer, type Answers, type Row } from "./repository";
import type { CannedResponse } from "./s3";

export { LESSON };

/** A substring of getLessonMediaState's one statement, held by no other statement the route runs. */
export const STATE = "SELECT l.title, c.title AS course_title";
/** go-live's statement that clears a pending upload whose go-live checks failed (C43). */
export const REFUSE = "UPDATE lesson_media SET pending_asset_id = NULL";
/** listCaptions' statement, which the status read runs for a ready live video's captions (task 5.2s). */
export const CAPTIONS = CAPTION_SQL.list;
/**
 * translationMarks' statement (caption-lineage.ts), which the status read runs once the list holds a file, with
 * captions auto or upload, whatever translation's switch says (FB-LANGS design 3.2: one query per status read).
 */
export const MARKS = CAPTION_LINEAGE_SQL.marks;
/**
 * canManageAsset's read of an asset's owner (authorization.ts's ASSET_SQL), as the fake folds it.
 * The status read asks it about the live video it answers, once any reconcile is done and before
 * any caption list (E2a): canEdit, and canChangeCaptions with the list (task 5.1f).
 */
export const MANAGE_ASSET = "SELECT owner_user_id, university_id, deleted_at FROM media_assets WHERE id = $1";
/** The live asset's row for that read: uploaded by the fixtures' owner, at their university. */
export const OWNED: Row = Object.freeze({ owner_user_id: OWNER, university_id: UNI, deleted_at: null });

/** The default live video's original, apart from the pending upload's. */
export const LIVE_SOURCE_KEY = `dev-test/assets/${LIVE_ASSET}/source.webm`;
/** An edit render of the default live video and its job, apart from the pending upload's render and job. */
export const LIVE_RENDER_ID = "6e7f8a9b-0c1d-4e2f-8a3b-4c5d6e7f8a9b";
export const LIVE_JOB_ID = "1671476818694-live01";
/** When the edit render was made. */
export const EDITED = new Date("2026-11-20T09:30:00.000Z");
/** An edit's kept spans, off whole frames: 120,700 ms in 2 spans and 3,622 frames, so a count of either differs. */
export const KEPT: readonly KeptSpan[] = Object.freeze([{ startMs: 1_050, endMs: 61_500 }, { startMs: 120_000, endMs: 180_250 }]);
export const KEPT_MS = 120_700;

/** The live asset's newest render for a read that finds none: the second LATERAL finds no row, so even its flags are null. */
export const NO_NEW_VERSION: Row = Object.freeze({
  live_render_id: null, live_render_kind: null, live_render_status: null, live_render_job_id: null, live_render_created_at: null,
  live_render_edit: null, live_render_claimable: null, live_render_queued_too_long: null,
});
/** An edit render of the default live video, submitted with its claim free and keeping KEPT, so a read checks it. */
export const LIVE_EDIT: Row = Object.freeze({
  live_render_id: LIVE_RENDER_ID, live_render_kind: "edit", live_render_status: "submitted", live_render_job_id: LIVE_JOB_ID,
  live_render_created_at: EDITED, live_render_edit: { kept: KEPT }, live_render_claimable: true, live_render_queued_too_long: false,
});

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
 * The status read's row: the lesson's live video is a ready recording of its own on its first
 * version, a transcode, which is its full-length copy, with no new version, and its pending upload's
 * newest render is submitted with its claim free, so a read reconciles it.
 */
export const stateRow = (changes: Row = {}): Row => Object.freeze({
  title: "Week 1", course_title: "Intro",
  live_status: "ready", live_source: "recording", live_file_name: "take 2.webm", live_duration_ms: 754_000,
  live_id: LIVE_ASSET, live_source_key: LIVE_SOURCE_KEY, live_current_render_id: OTHER_RENDER, live_current_kind: "transcode",
  live_has_copy: true,
  ...NO_NEW_VERSION,
  pending_id: ASSET_ID, pending_status: "processing", pending_source: "file", pending_file_name: "lecture.mp4",
  pending_size_bytes: "6442450944", pending_created_at: CREATED, pending_owner_user_id: OWNER, pending_source_key: SOURCE_KEY,
  pending_expired: false, uploaded_bytes: "6442450944",
  render_id: RENDER_ID, render_status: "submitted", render_error_code: null, render_job_id: JOB_ID, render_claimable: true,
  render_queued_too_long: false,
  ...changes,
});

/** The read once the pending upload went live: its asset is the lesson's video, and nothing is pending. */
export const wentLiveRow = (): Row => stateRow({
  live_status: "ready", live_source: "file", live_file_name: "lecture.mp4", live_duration_ms: 180_041,
  live_id: ASSET_ID, live_source_key: SOURCE_KEY, live_current_render_id: RENDER_ID, ...NO_PENDING,
});

/**
 * The read of a lesson whose live video is the reconcile fixtures' asset, with nothing pending,
 * while OTHER_RENDER_ID plays: its newest render is an edit, the fixtures' render and job,
 * submitted with its claim free. setUp's GetJob and ingest answers serve it unchanged.
 */
export const newVersionRow = (changes: Row = {}): Row => stateRow({
  live_source: "file", live_file_name: "lecture.mp4", live_duration_ms: 600_000,
  live_id: ASSET_ID, live_source_key: SOURCE_KEY, live_current_render_id: OTHER_RENDER_ID,
  ...LIVE_EDIT, live_render_id: RENDER_ID, live_render_job_id: JOB_ID, ...NO_PENDING, ...changes,
});

/** A take the recorder trimmed to 0:04-12:31, as its first version, an edit, stores it (the TK design's T6). */
export const TAKE_EDIT = Object.freeze({ kept: Object.freeze([Object.freeze({ startMs: 4_000, endMs: 751_000 })]), origin: "take" });

/**
 * The read once a take the recorder trimmed went live (the TK design's T10): the pending upload's
 * asset is the lesson's video, on its first version, an edit, with no full-length copy, and nothing
 * newer, so the read queues the copy.
 */
export const trimmedLiveRow = (changes: Row = {}): Row => stateRow({
  live_status: "ready", live_source: "recording", live_file_name: "take 2.webm", live_duration_ms: 747_000,
  live_id: ASSET_ID, live_source_key: SOURCE_KEY, live_current_render_id: RENDER_ID, live_current_kind: "edit", live_has_copy: false,
  live_render_id: RENDER_ID, live_render_kind: "edit", live_render_status: "complete", live_render_job_id: JOB_ID,
  live_render_created_at: CREATED, live_render_edit: TAKE_EDIT, live_render_claimable: false, live_render_queued_too_long: false,
  ...NO_PENDING, ...changes,
});

/**
 * The read of a trimmed take live on OTHER_RENDER_ID whose newest render is its full-length copy:
 * the reconcile fixtures' render and job, a transcode, submitted with its claim free, so a read
 * checks it as setUp's GetJob and ingest answers serve it.
 */
export const copyRow = (changes: Row = {}): Row => trimmedLiveRow({
  live_current_render_id: OTHER_RENDER_ID, live_render_kind: "transcode", live_render_status: "submitted", live_render_edit: null,
  live_render_claimable: true, ...changes,
});

/** The copy's statements (copy-render.ts), each by a part no other statement the route runs holds, as allSteps names them. */
export const COPY_SQL = Object.freeze({
  lockLesson: "SELECT lm.lesson_id, (lm.asset_id = $1) IS TRUE AS live FROM lesson_media lm",
  lockAsset: "SELECT status, source_key, current_render_id, owner_user_id FROM media_assets",
  counts: "COUNT(*) FILTER (WHERE kind = 'transcode' AND status = 'complete') AS copies",
  insert: "INSERT INTO media_renders",
});
const COPY_STEPS: readonly (readonly [string, string])[] = [
  [COPY_SQL.lockLesson, "COPY_LESSON"], [COPY_SQL.lockAsset, "COPY_ASSET"], [COPY_SQL.counts, "COPY_COUNTS"], [COPY_SQL.insert, "COPY_INSERT"],
];
/** MediaConvert's CreateJob, as the reconcile fixtures' timeline labels it. */
export const CREATE_JOB = "mc:POST /2017-08-29/jobs";
/** The copy's job, apart from the reconcile fixtures' render's. */
export const COPY_JOB_ID = "1671476818694-copy01";
/** CreateJob's answer for the copy's job. */
export const COPY_JOB_CREATED: CannedResponse = {
  status: 201, headers: { "content-type": "application/json" }, body: JSON.stringify({ job: { id: COPY_JOB_ID } }),
};
/** The copy queued in one transaction, then its job started after the COMMIT, as allSteps names each step. */
export const QUEUE_COPY: readonly string[] = Object.freeze([
  "BEGIN", "COPY_LESSON", "COPY_ASSET", "COPY_COUNTS", "COPY_INSERT", SQL.audit, "COMMIT", SQL.markChecked, CREATE_JOB, SQL.markSubmitted,
]);
/** The asset's renders as the copy's counts read them, by default the trimmed version alone: each COUNT is a bigint, so text. */
export const copyCounts = (changes: Row = {}): Row => Object.freeze({
  copies: "0", rendering: "0", over_cap: "0", copies_today: "0", copies_lately: "0", ...changes,
});
/** The database answering the copy's queue for the trimmed take, live and ready: the lesson's row, the asset, the counts given, and the job id adopted. */
export const copyAnswers = (counts: Row = copyCounts()): Answers => [
  [COPY_SQL.lockLesson, [{ lesson_id: LESSON, live: true }]],
  [COPY_SQL.lockAsset, [{ status: "ready", source_key: SOURCE_KEY, current_render_id: RENDER_ID, owner_user_id: OWNER }]],
  [COPY_SQL.counts, [counts]],
  [SQL.markSubmitted, (params) => [{ id: params[0] }]],
];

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

/**
 * The run's steps, with the status read, the caption list, the permission read, go-live's refusal
 * and the copy's statements named as well as the reconcile's statements.
 */
export const allSteps = (run: Run): readonly string[] => steps(run).map((step) => {
  if (step.startsWith(STATE)) return "STATE";
  if (step.startsWith(CAPTIONS)) return "CAPTIONS";
  if (step === MANAGE_ASSET) return "MANAGE_ASSET";
  if (step === MARKS) return "MARKS";
  const copy = COPY_STEPS.find(([key]) => step.includes(key));
  if (copy !== undefined) return copy[1];
  return step.startsWith(REFUSE) ? "REFUSE" : step;
});

/**
 * allSteps without the permission read. Every read of a lesson with a live video makes that read
 * once, after its last status read, so the step lists stay about the read's and the reconcile's own
 * statements. The tests that pin it: "asks who may edit once..." in lesson-status-route.test.ts,
 * "asks who may edit about the video a read made live..." in lesson-status-reconcile.test.ts, and
 * the permission read's cases in lesson-status-captions.test.ts.
 */
export const routeSteps = (run: Run): readonly string[] => allSteps(run).filter((step) => step !== "MANAGE_ASSET");

/** The shared limiter's key for a person: the sha256 of their id. */
export const accountKey = (userId: number): string => createHash("sha256").update(String(userId)).digest("hex");
