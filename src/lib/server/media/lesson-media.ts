// What a lesson's media rows say (plan task 2.3, amendment 9): the status route's view of a lesson
// (2.6), with any new version an edit is making of its live video (E1's E3), whether that video has
// its full-length copy and how a copy being made stands (the TK design's T10), and the live video's
// current render, which its caption list is built for (task 5.2s), the live video for playback
// (2.9), and the rows a course save removes (2.7). Each reads a lesson_media row only for the
// lesson's current course, since a lesson id can be re-used. None opens a transaction:
// cleanLessonMedia runs inside the course save's, on the client it is given.
import { keptMsOf, readKeptSpans, type KeptSpan } from "@/lib/media/clips";
import { isAssetStatus, isRenderStatus } from "@/lib/media/state";
import type { AssetStatus, RenderStatus, UploadSource } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import { writeAudit, type AuditEntry } from "./audit";
import type { QueryClient } from "./authorization";
import {
  checkClient, checked, countOf, countOrNull, courseSlugOf, idOrNull, isLessonId, isoOf, isUploadSource, jobIdOf, lessonIdOf,
  positiveOf, textOf, textOrNull, uuidOf, uuidOrNull,
} from "./fields";

/** The new version an edit is making of the live video, while it renders or once it failed (E3). */
export type NewVersionState = {
  readonly renderStatus: RenderStatus;
  /** The milliseconds the edit keeps, from its stored cut list. */
  readonly keptMs: number;
  readonly createdAt: string;
};

/** The lesson's live video, as its managers see it. */
export type LiveVideoState = {
  readonly assetId: string;
  readonly status: AssetStatus;
  readonly source: UploadSource;
  readonly fileName: string | null;
  readonly durationMs: number | null;
  /** The asset's newest render while it is an edit that is neither the current render nor complete; otherwise null. */
  readonly newVersion: NewVersionState | null;
  // What the status read hands the reconcile for the new version (E3). Server-only, as the pending
  // upload's are (C42): the status route never answers them.
  /** The newest render's id and the job it follows; null with no render, and the job until CreateJob's id is adopted. */
  readonly renderId: string | null;
  readonly jobId: string | null;
  /** Submitted, and never checked or last checked 15 seconds ago or more: markRenderChecked's own rule. */
  readonly claimable: boolean;
  /** Queued with no job id, made 10 minutes ago or more. */
  readonly queuedTooLong: boolean;
  /** The asset's original, as the reconcile's target names it; with a current render, no output over the cap deletes it (E1g). */
  readonly sourceKey: string;
  // What the status read builds the caption list from (task 5.2s). Server-only too: the route
  // answers the revisions built from the render's id, never the id.
  /** The asset's current render, the one learners play; null with none. Never the newest render, which is an edit's while one renders. */
  readonly currentRenderId: string | null;
  /** Whether the current render is an edit's, by that render's own kind: caption files are in the original's time. */
  readonly edited: boolean;
  // The full-length copy (the TK design's T10). Server-only too: a take the recorder trimmed goes live on an edit with
  // no complete transcode, so the status read queues the copy and follows it, and answers editWaits until it is made.
  /** Whether the asset has a complete transcode, by the copy rule (full-length-copy.ts): its full-length copy. */
  readonly hasCopy: boolean;
  /** The newest render's status while it is a transcode that isn't the current render, the copy being made; otherwise null. */
  readonly copyStatus: RenderStatus | null;
};

/** The lesson's pending upload, with its newest render. */
export type PendingUploadState = {
  readonly assetId: string;
  readonly status: AssetStatus;
  readonly renderStatus: RenderStatus | null;
  readonly errorCode: string | null;
  readonly source: UploadSource;
  readonly fileName: string | null;
  readonly sizeBytes: number | null;
  /** The sizes of the parts recorded so far. */
  readonly uploadedBytes: number;
  readonly createdAt: string;
  /** An open upload started 3 days ago or more, which S3 has discarded. Reported, never changed here. */
  readonly expired: boolean;
  readonly ownerUserId: number | null;
  // What the status read hands the reconcile (C41). Server-only, like ownerUserId and errorCode:
  // the status route never answers them.
  /** The newest render's id and the job it follows; null with no render, and the job until CreateJob's id is adopted. */
  readonly renderId: string | null;
  readonly jobId: string | null;
  /** Submitted, and never checked or last checked 15 seconds ago or more: markRenderChecked's own rule. */
  readonly claimable: boolean;
  /** Queued with no job id, made 10 minutes ago or more. */
  readonly queuedTooLong: boolean;
  /** The asset's original, which a render over the length cap deletes (K4b). */
  readonly sourceKey: string;
};

export type LessonMediaState = {
  readonly lesson: { readonly title: string; readonly courseTitle: string };
  readonly live: LiveVideoState | null;
  readonly pending: PendingUploadState | null;
};

/** The live asset and its current render, for playback. */
export type LiveMedia = {
  readonly assetId: string;
  readonly renderId: string;
  readonly masterPlaylist: string;
  readonly mediaPlaylists: Readonly<Record<string, string>>;
  readonly renditions: readonly string[];
  /** The render's content key, wrapped for its own id (decision 18). A copy, so pg's buffer is never shared. */
  readonly contentKeyWrapped: Uint8Array;
  readonly posterKey: string | null;
  /**
   * Whether the current render is an edit's (E1). Caption files stay in the original's time, so the
   * caption GET re-times them to kept, and PUT takes none for an edit (tasks 5.1c, 5.3c).
   */
  readonly edited: boolean;
  /**
   * The edit's stored kept spans, the list its job clipped (lecture-v1.ts), for re-timing captions;
   * null for a transcode, and for an edit whose list can't be read, which then serves no captions.
   */
  readonly kept: readonly KeptSpan[] | null;
};

/** A lesson_media row a course save removed, with the live video it held. */
export type RemovedLessonMedia = { readonly lessonId: string; readonly assetId: string | null };

type Row = Readonly<Record<string, unknown>>;

// Two LATERALs, each the newest render of one asset, as media_renders_asset_idx serves them: the
// pending upload's (r) and the live video's (lr), with the claim's own rules for each. The live
// video's current render (cr) is joined by its id for its kind, which lr can't give: a second edit
// rendering on top of a live edit is newer than it. The kind is under an alias, as in LIVE_SQL.
// live_has_copy asks for the live asset's full-length copy by the copy rule (full-length-copy.ts).
const STATE_SQL = `SELECT l.title, c.title AS course_title,
    la.status AS live_status, la.source AS live_source, la.file_name AS live_file_name, la.duration_ms AS live_duration_ms,
    la.id AS live_id, la.source_key AS live_source_key, la.current_render_id AS live_current_render_id, cr.kind AS live_current_kind,
    lr.id AS live_render_id, lr.kind AS live_render_kind, lr.status AS live_render_status, lr.job_id AS live_render_job_id,
    lr.created_at AS live_render_created_at, lr.edit AS live_render_edit,
    (lr.status = 'submitted' AND (lr.checked_at IS NULL OR lr.checked_at <= NOW() - INTERVAL '15 seconds')) AS live_render_claimable,
    (lr.status = 'queued' AND lr.job_id IS NULL AND lr.created_at <= NOW() - INTERVAL '10 minutes') AS live_render_queued_too_long,
    EXISTS (SELECT 1 FROM media_renders WHERE asset_id = la.id AND kind = 'transcode' AND status = 'complete') AS live_has_copy,
    pa.id AS pending_id, pa.status AS pending_status, pa.source AS pending_source, pa.file_name AS pending_file_name,
    pa.source_bytes AS pending_size_bytes, pa.created_at AS pending_created_at, pa.owner_user_id AS pending_owner_user_id,
    pa.source_key AS pending_source_key,
    (pa.status IN ('awaiting_upload', 'uploading') AND pa.created_at <= NOW() - INTERVAL '3 days') AS pending_expired,
    (SELECT COALESCE(SUM(up.size_bytes), 0) FROM media_upload_parts up WHERE up.asset_id = pa.id) AS uploaded_bytes,
    r.id AS render_id, r.status AS render_status, r.error_code AS render_error_code, r.job_id AS render_job_id,
    (r.status = 'submitted' AND (r.checked_at IS NULL OR r.checked_at <= NOW() - INTERVAL '15 seconds')) AS render_claimable,
    (r.status = 'queued' AND r.job_id IS NULL AND r.created_at <= NOW() - INTERVAL '10 minutes') AS render_queued_too_long
  FROM course_lessons l JOIN courses c ON c.slug = l.course_slug
  LEFT JOIN lesson_media lm ON lm.lesson_id = l.id AND lm.course_slug = l.course_slug
  LEFT JOIN media_assets la ON la.id = lm.asset_id
  LEFT JOIN media_renders cr ON cr.id = la.current_render_id AND cr.asset_id = la.id
  LEFT JOIN media_assets pa ON pa.id = lm.pending_asset_id
  LEFT JOIN LATERAL (SELECT id, status, error_code, job_id, checked_at, created_at FROM media_renders WHERE asset_id = pa.id
    ORDER BY created_at DESC, id DESC LIMIT 1) r ON TRUE
  LEFT JOIN LATERAL (SELECT id, kind, status, job_id, checked_at, created_at, edit FROM media_renders WHERE asset_id = la.id
    ORDER BY created_at DESC, id DESC LIMIT 1) lr ON TRUE
  WHERE l.id = $1`;
// Only a ready, undeleted asset that belongs where the course does, on its current complete render.
// The pending asset is never joined: a video still rendering plays for no one.
// The render's kind under an alias, since media_assets has a kind column of its own (video or audio).
// Its edit column is read for an edit's render only: a transcode's is NULL when inserted.
const LIVE_SQL = `SELECT a.id AS asset_id, r.id AS render_id, r.master_playlist, r.media_playlists, r.renditions,
    r.content_key_wrapped, r.poster_key, r.kind AS render_kind, r.edit AS render_edit
  FROM course_lessons l JOIN courses c ON c.slug = l.course_slug
  JOIN lesson_media lm ON lm.lesson_id = l.id AND lm.course_slug = l.course_slug
  JOIN media_assets a ON a.id = lm.asset_id
  JOIN media_renders r ON r.id = a.current_render_id AND r.asset_id = a.id
  WHERE l.id = $1 AND a.status = 'ready' AND a.deleted_at IS NULL AND r.status = 'complete'
    AND a.university_id IS NOT DISTINCT FROM c.university_id`;
const CLEAN_SQL = `DELETE FROM lesson_media WHERE course_slug = $1 AND lesson_id = ANY($2::text[])
  RETURNING lesson_id, asset_id`;

const WRAPPED_KEY_BYTES = 45; // content-keys.ts: version, nonce, ciphertext and tag
const ASSET_STATUS_RULE = "must be an asset status";
const RENDER_STATUS_RULE = "must be a render status";
const RENDER_KIND_RULE = "must be transcode or edit";
const SOURCE_RULE = "must be file or recording";

const isRenderKind = (value: unknown): value is "transcode" | "edit" => value === "transcode" || value === "edit";

// The edit's stored cut list, { kept: [...] }, as the core reads a request's spans. A list the
// core refuses is a damaged row, refused with a TypeError naming the field it came from: the edit
// route stores only lists that pass. The status read and the live read both use it.
function storedKept(field: string, edit: unknown): readonly KeptSpan[] {
  const kept = typeof edit === "object" && edit !== null && !Array.isArray(edit) ? readKeptSpans((edit as Row).kept) : null;
  if (kept === null) throw new TypeError(`${field} must be a cut list of kept spans that readKeptSpans takes`);
  return kept;
}

// A live edit's kept spans, for re-timing its captions (task 5.3c). A damaged list costs the
// captions, never the video, as the session drops a caption list it can't read: kept is null, so
// the caption routes serve none, and the refusal is logged by the error's name alone, never the
// list, its message or an id.
function liveKept(edit: unknown): readonly KeptSpan[] | null {
  try {
    return storedKept("render_edit", edit);
  } catch (error) {
    console.error(JSON.stringify({ event: "media_cut_list_refused", error: error instanceof Error ? error.name : "unknown" }));
    return null;
  }
}

// An edit render that isn't the current one is the new version until it is complete (E3).
function readNewVersion(row: Row): NewVersionState | null {
  const renderStatus = checked("live_render_status", row.live_render_status, isRenderStatus, RENDER_STATUS_RULE);
  if (renderStatus === "complete") return null;
  return Object.freeze({
    renderStatus,
    keptMs: keptMsOf(storedKept("live_render_edit", row.live_render_edit)),
    createdAt: isoOf("live_render_created_at", row.live_render_created_at),
  });
}

// A transcode that isn't the current render is the full-length copy while it renders or once it failed (the TK
// design's T10), as an edit that isn't is the new version: one newest render, so never both.
function readCopyStatus(row: Row): RenderStatus {
  return checked("live_render_status", row.live_render_status, isRenderStatus, RENDER_STATUS_RULE);
}

function readLive(row: Row): LiveVideoState | null {
  if (row.live_status === null) return null;
  const renderId = uuidOrNull("live_render_id", row.live_render_id);
  const currentRenderId = uuidOrNull("live_current_render_id", row.live_current_render_id);
  const newest = renderId !== currentRenderId;
  return Object.freeze({
    assetId: uuidOf("live_id", row.live_id),
    status: checked("live_status", row.live_status, isAssetStatus, ASSET_STATUS_RULE),
    source: checked("live_source", row.live_source, isUploadSource, SOURCE_RULE),
    fileName: textOrNull("live_file_name", row.live_file_name),
    durationMs: countOrNull("live_duration_ms", row.live_duration_ms),
    newVersion: newest && row.live_render_kind === "edit" ? readNewVersion(row) : null,
    renderId,
    jobId: row.live_render_job_id === null ? null : jobIdOf("live_render_job_id", row.live_render_job_id),
    // Only a true flag starts a check, as for the pending upload's render.
    claimable: row.live_render_claimable === true,
    queuedTooLong: row.live_render_queued_too_long === true,
    sourceKey: textOf("live_source_key", row.live_source_key),
    currentRenderId,
    // No current render reads as no edit. A damaged kind is refused rather than read as a
    // transcode, which would offer an upload cut at an edit's length.
    edited: row.live_current_kind !== null && checked("live_current_kind", row.live_current_kind, isRenderKind, RENDER_KIND_RULE) === "edit",
    // Only a true flag says the copy is there, so a damaged one makes Edit video wait, and copy-render.ts, which asks
    // again under the asset's lock, refuses a copy that is.
    hasCopy: row.live_has_copy === true,
    copyStatus: newest && row.live_render_kind === "transcode" ? readCopyStatus(row) : null,
  });
}

function readPending(row: Row): PendingUploadState | null {
  if (row.pending_id === null) return null;
  return Object.freeze({
    assetId: uuidOf("pending_id", row.pending_id),
    status: checked("pending_status", row.pending_status, isAssetStatus, ASSET_STATUS_RULE),
    renderStatus: row.render_status === null
      ? null
      : checked("render_status", row.render_status, isRenderStatus, RENDER_STATUS_RULE),
    errorCode: textOrNull("render_error_code", row.render_error_code),
    source: checked("pending_source", row.pending_source, isUploadSource, SOURCE_RULE),
    fileName: textOrNull("pending_file_name", row.pending_file_name),
    sizeBytes: countOrNull("pending_size_bytes", row.pending_size_bytes),
    uploadedBytes: countOf("uploaded_bytes", row.uploaded_bytes),
    createdAt: isoOf("pending_created_at", row.pending_created_at),
    expired: row.pending_expired === true,
    ownerUserId: idOrNull("pending_owner_user_id", row.pending_owner_user_id),
    renderId: uuidOrNull("render_id", row.render_id),
    jobId: row.render_job_id === null ? null : jobIdOf("render_job_id", row.render_job_id),
    // Only a true flag starts a check, so a flag that is null (no render) or damaged leaves the render alone.
    claimable: row.render_claimable === true,
    queuedTooLong: row.render_queued_too_long === true,
    sourceKey: textOf("pending_source_key", row.pending_source_key),
  });
}

/** The lesson's title, its live video and its pending upload; null for a lesson in no course. */
export async function getLessonMediaState(lessonId: string, client: QueryClient = db): Promise<LessonMediaState | null> {
  checkClient(client);
  const { rows } = await client.query(STATE_SQL, [lessonIdOf("lessonId", lessonId)]);
  if (rows.length === 0) return null;
  const row: Row = rows[0];
  return Object.freeze({
    lesson: Object.freeze({ title: textOf("title", row.title), courseTitle: textOf("course_title", row.course_title) }),
    live: readLive(row),
    pending: readPending(row),
  });
}

function readPlaylists(value: unknown): Readonly<Record<string, string>> {
  const fits = typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.values(value).every((text) => typeof text === "string");
  if (!fits) throw new TypeError("media_playlists must be an object of playlist texts");
  return Object.freeze({ ...(value as Record<string, string>) });
}

function readRenditions(value: unknown): readonly string[] {
  if (!Array.isArray(value) || !value.every((name) => typeof name === "string")) {
    throw new TypeError("renditions must be a list of names");
  }
  return Object.freeze([...(value as string[])]);
}

function readWrappedKey(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== WRAPPED_KEY_BYTES) {
    throw new TypeError(`content_key_wrapped must be the ${WRAPPED_KEY_BYTES}-byte wrapped key`);
  }
  return Uint8Array.from(value);
}

/** The lesson's playable live video and its current render, or null when it has none. */
export async function getLiveMedia(lessonId: string, client: QueryClient = db): Promise<LiveMedia | null> {
  checkClient(client);
  const { rows } = await client.query(LIVE_SQL, [lessonIdOf("lessonId", lessonId)]);
  if (rows.length === 0) return null;
  const row: Row = rows[0];
  // A damaged kind is refused rather than read as a transcode, which would serve original-time cues.
  const edited = checked("render_kind", row.render_kind, isRenderKind, RENDER_KIND_RULE) === "edit";
  return Object.freeze({
    assetId: uuidOf("asset_id", row.asset_id),
    renderId: uuidOf("render_id", row.render_id),
    masterPlaylist: textOf("master_playlist", row.master_playlist),
    mediaPlaylists: readPlaylists(row.media_playlists),
    renditions: readRenditions(row.renditions),
    contentKeyWrapped: readWrappedKey(row.content_key_wrapped),
    posterKey: textOrNull("poster_key", row.poster_key),
    edited,
    // Last, so a row damaged elsewhere is refused before its cut list is read or logged.
    kept: edited ? liveKept(row.render_edit) : null,
  });
}

/** A lesson's id and format, as course_lessons holds it or a course save sends it. */
export type LessonFormat = { readonly id: string; readonly format?: string | null };

// A lesson with no format is a video lesson, as the course save writes it.
const isVideo = (format: unknown): boolean => (format ?? "video") === "video";

// Whether each lesson is video, by id. An id that isn't a lesson id can have no lesson_media row
// (createLessonUpload checks it), so leaving it out loses nothing.
function videoByLesson(field: string, lessons: unknown): ReadonlyMap<string, boolean> {
  if (!Array.isArray(lessons)) throw new TypeError(`${field} must be a list of lessons`);
  return new Map(lessons.flatMap((lesson: unknown, index: number): [string, boolean][] => {
    if (typeof lesson !== "object" || lesson === null) throw new TypeError(`${field}[${index}] must be a lesson`);
    const { id, format } = lesson as Row;
    return isLessonId(id) ? [[id, isVideo(format)]] : [];
  }));
}

/**
 * The lessons whose media rows a course save removes (plan task 2.7, decision 23): those it drops,
 * those that were video and no longer are, and those sent with removeVideo. Only lessons of the
 * course being saved, before or after the save, count, so naming another course's lesson removes
 * nothing. Each id comes once, in the order of the stored lessons and then the saved ones.
 */
export function lessonsToClean(
  before: readonly LessonFormat[],
  after: readonly LessonFormat[],
  removeVideoIds: readonly string[],
): readonly string[] {
  const was = videoByLesson("before", before);
  const now = videoByLesson("after", after);
  const list: unknown = removeVideoIds;
  if (!Array.isArray(list)) throw new TypeError("removeVideoIds must be a list of lesson ids");
  const named = new Set(list.map((id: unknown, index: number) => textOf(`removeVideoIds[${index}]`, id)));
  const goes = (id: string): boolean => !now.has(id) || (was.get(id) === true && now.get(id) === false) || named.has(id);
  return Object.freeze([...new Set([...was.keys(), ...now.keys()])].filter(goes));
}

/**
 * For a course save, inside its transaction: deletes the course's lesson_media rows for the lessons
 * and audits detach, by the person saving, for each row that held a live video. It never inserts or
 * moves a pointer and calls no AWS; an upload whose row went away is refused on its next call.
 */
export async function cleanLessonMedia(
  client: QueryClient,
  courseSlug: string,
  lessonIds: readonly string[],
  userId: number,
): Promise<readonly RemovedLessonMedia[]> {
  checkClient(client);
  const slug = courseSlugOf("courseSlug", courseSlug);
  const list: unknown = lessonIds;
  if (!Array.isArray(list)) throw new TypeError("lessonIds must be a list of lesson ids");
  const ids = list.map((id: unknown, index: number) => lessonIdOf(`lessonIds[${index}]`, id));
  const savedBy = positiveOf("userId", userId);
  if (ids.length === 0) return Object.freeze([]);
  const { rows } = await client.query(CLEAN_SQL, [slug, ids]);
  const removed: readonly RemovedLessonMedia[] = rows.map((row: Row) =>
    Object.freeze({ lessonId: lessonIdOf("lesson_id", row.lesson_id), assetId: uuidOrNull("asset_id", row.asset_id) }));
  const detached = removed.flatMap(({ lessonId, assetId }): AuditEntry[] =>
    (assetId === null ? [] : [{ userId: savedBy, action: "detach", assetId, lessonId }]));
  await writeAudit(detached, client);
  return Object.freeze(removed);
}
