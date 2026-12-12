// The end of a render (plan task 2.3, decision 23, ARCHITECTURE.md 8.3). completeRender runs in one
// transaction after the route's AWS reads, and is the only place a lesson's live pointer is set.
// The pending asset goes live only when every go-live check passes for its owner, asked again inside
// this transaction, and a live video it replaces is audited detach in the owner's name, before the
// attach; the live asset's edit render flips with no pointer change; an asset no row names
// is made ready and left unlinked. A transcode completing on a ready asset is the full-length copy
// of a take the recorder trimmed (copy-render.ts, the TK design's T9): it is only stored, for the
// editor and automatic captions, and never moves the asset, so learners keep the trimmed version.
// Locks follow courses, lesson_media, media_assets, media_renders, and a second call finds the
// render complete and changes nothing.
import type { PoolClient } from "pg";
import { accessFor } from "@/lib/auth/roles";
import { MIB } from "@/lib/media/rules";
import { ASSET_TRANSITIONS, type AssetTrigger } from "@/lib/media/state";
import { db } from "@/lib/server/db";
import { writeAudit, type AuditEntry, type GoLiveCheck } from "./audit";
import { canUploadForLesson, type QueryClient, type Who } from "./authorization";
import { checked, courseSlugOf, idOrNull, lessonIdOf, textOf, textOrNull, uuidOf, uuidOrNull } from "./fields";
import { commit, rollBack, withTransaction, type Settled, type TransactionPool } from "./transaction";

/** A render whose job completed, with the playlists the route read from S3 and checked. */
export type FinishedRender = {
  readonly assetId: string;
  readonly renderId: string;
  readonly masterPlaylist: string;
  /** Each rendition's media playlist text, by the name the master playlist gives it. */
  readonly mediaPlaylists: Readonly<Record<string, string>>;
  /** The names of mediaPlaylists, in ladder order. */
  readonly renditions: readonly string[];
  /** The output's length; it replaces the asset's, since an edit render changes it. */
  readonly durationMs: number | null;
  /** The frame chosen as the poster, in this render's posters/ folder. */
  readonly posterKey: string | null;
};

/** copy_stored: a trimmed take's full-length copy completed and was stored, with the asset left on its current render. */
export type GoLiveResult =
  | { readonly ok: true; readonly outcome: "attached" | "render_flipped" | "unlinked" | "copy_stored" }
  | { readonly ok: true; readonly outcome: "attach_refused"; readonly check: GoLiveCheck }
  | { readonly ok: false; readonly reason: "lost_the_race" };

type Row = Readonly<Record<string, unknown>>;
type Link = {
  readonly lessonId: string;
  readonly courseSlug: string;
  readonly live: boolean;
  /** The live video that the pending asset's go-live would replace; null for a first upload or a live link. */
  readonly displacedAssetId: string | null;
};
type Verdict =
  | { readonly failed: null; readonly ownerUserId: number }
  | { readonly failed: GoLiveCheck; readonly ownerUserId: number | null };
type Finished = { readonly result: GoLiveResult; readonly lessonId: string | null };
/** How steps (c) and (d) ended: the asset moved onto the render, the copy was stored alone, or another call moved first. */
type Finish = "moved" | "copy_stored" | "lost";

// No lock: this read only learns which course to lock first.
const FIND_ROW_SQL = `SELECT lesson_id, course_slug, asset_id, pending_asset_id FROM lesson_media
  WHERE pending_asset_id = $1 OR asset_id = $1`;
// A course save holds the course FOR UPDATE, so no save can change the lesson until this commits.
const LOCK_COURSE_SQL = "SELECT slug FROM courses WHERE slug = $1 FOR SHARE";
const LOCK_ROW_SQL = "SELECT course_slug, asset_id, pending_asset_id FROM lesson_media WHERE lesson_id = $1 FOR UPDATE";
const LOCK_ASSET_SQL = "SELECT status FROM media_assets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE";
// The completing render's kind, bound to the asset as COMPLETE_RENDER_SQL binds it. No lock: a render's kind never
// changes once it is inserted, and COMPLETE_RENDER_SQL's own condition still decides the race.
const RENDER_KIND_SQL = "SELECT kind FROM media_renders WHERE id = $1 AND asset_id = $2";
const MOVE_ASSET_SQL = `UPDATE media_assets SET status = $2, current_render_id = $3, duration_ms = $4, updated_at = NOW()
  WHERE id = $1 AND status = ANY($5::text[]) RETURNING id`;
// state.ts job_complete_confirmed. Binding the asset keeps another asset's render from becoming this one's.
const COMPLETE_RENDER_SQL = `UPDATE media_renders SET status = 'complete', completed_at = NOW(), master_playlist = $3,
    media_playlists = $4::jsonb, renditions = $5::jsonb, duration_ms = $6, poster_key = $7
  WHERE id = $1 AND asset_id = $2 AND status = 'submitted' RETURNING id`;
// The first three go-live checks, each its own column. Both rows are locked by now.
const CHECKS_SQL = `SELECT EXISTS (SELECT 1 FROM course_lessons l WHERE l.id = $1 AND l.course_slug = $2) AS lesson_in_course,
    c.university_id IS NOT DISTINCT FROM a.university_id AS same_university, a.owner_user_id
  FROM courses c, media_assets a WHERE c.slug = $2 AND a.id = $3`;
const OWNER_SQL = "SELECT id, email, role, university_id, university_status FROM users WHERE id = $1";
const ATTACH_SQL = `UPDATE lesson_media SET asset_id = $2, pending_asset_id = NULL, attached_by = $3, attached_at = NOW()
  WHERE lesson_id = $1`;
const REFUSE_SQL = "UPDATE lesson_media SET pending_asset_id = NULL WHERE lesson_id = $1 AND pending_asset_id = $2";
const DELETE_TRANSCRIPT_SQL = "DELETE FROM lesson_transcripts WHERE lesson_id = $1";

const MAX_RENDITIONS = 32;
const INT_MAX = 2_147_483_647; // duration_ms is an INT
const PRINTABLE = /^[\x21-\x7e]{1,1024}$/;
// The playlist route serves this name from the stored master, so a rendition stored under it could never be served (C40).
const MASTER_PLAYLIST = "master.m3u8";
// One file name as MediaConvert writes them flat in hls/, as playback-links.ts' playlist names are.
const RENDITION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.m3u8$/;
const NO_FACTS: Row = Object.freeze({ lesson_in_course: false, same_university: false, owner_user_id: null });
const LOST = Object.freeze({ ok: false, reason: "lost_the_race" } as const);
const ATTACHED = Object.freeze({ ok: true, outcome: "attached" } as const);
const FLIPPED = Object.freeze({ ok: true, outcome: "render_flipped" } as const);
const UNLINKED = Object.freeze({ ok: true, outcome: "unlinked" } as const);
const COPY_STORED = Object.freeze({ ok: true, outcome: "copy_stored" } as const);
const RENDER_KIND_RULE = "must be transcode or edit";

const isRenderKind = (value: unknown): value is "transcode" | "edit" => value === "transcode" || value === "edit";

// readDeliveryText closes a reply over 1 MiB unread, so no playlist stored here is longer.
const isPlaylistText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= MIB;
const isRenditionName = (name: string): boolean => PRINTABLE.test(name) && RENDITION_NAME.test(name) && name !== MASTER_PLAYLIST;

function checkedPlaylists(value: unknown): Readonly<Record<string, string>> {
  const entries = typeof value === "object" && value !== null && !Array.isArray(value) ? Object.entries(value) : [];
  const fits = entries.length > 0 && entries.length <= MAX_RENDITIONS
    && entries.every(([name, text]) => isRenditionName(name) && isPlaylistText(text));
  if (!fits) {
    throw new TypeError(
      `mediaPlaylists must map 1 to ${MAX_RENDITIONS} rendition names, each one .m3u8 file name other than ${MASTER_PLAYLIST},`
        + " to playlists of 1 byte to 1 MiB",
    );
  }
  return Object.freeze(Object.fromEntries(entries) as Record<string, string>);
}

function checkedRenditions(value: unknown, playlists: Readonly<Record<string, string>>): readonly string[] {
  const fits = Array.isArray(value) && value.length === Object.keys(playlists).length && new Set(value).size === value.length
    && value.every((name: unknown) => typeof name === "string" && Object.hasOwn(playlists, name));
  if (!fits) throw new TypeError("renditions must list each of mediaPlaylists' names once");
  return Object.freeze([...(value as string[])]);
}

function durationOf(value: unknown): number | null {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > INT_MAX) {
    throw new TypeError(`durationMs must be null or a whole number of milliseconds from 0 to ${INT_MAX}`);
  }
  return value as number;
}

// One file directly in this render's posters/, under a key prefix of at most one folder (rules.ts), as
// playback.ts anchors a key (C40). The ids are checked lowercase UUIDs, so they are safe in the pattern.
function posterKeyOf(value: unknown, assetId: string, renderId: string): string | null {
  if (value === null) return null;
  const poster = new RegExp(`^(?:[^/]+/)?assets/${assetId}/renders/${renderId}/posters/[A-Za-z0-9][A-Za-z0-9._-]*$`);
  if (typeof value !== "string" || !PRINTABLE.test(value) || !poster.test(value) || value.includes("..")) {
    throw new TypeError("posterKey must be null or one file directly in this render's posters/ folder, 1 to 1024 printable characters");
  }
  return value;
}

function checkedRender(value: unknown): FinishedRender {
  if (typeof value !== "object" || value === null) throw new TypeError("render must be an object");
  const render = value as Readonly<Record<keyof FinishedRender, unknown>>;
  const assetId = uuidOf("assetId", render.assetId);
  const renderId = uuidOf("renderId", render.renderId);
  if (!isPlaylistText(render.masterPlaylist)) throw new TypeError("masterPlaylist must be the playlist's text, 1 byte to 1 MiB");
  const mediaPlaylists = checkedPlaylists(render.mediaPlaylists);
  return Object.freeze({
    assetId,
    renderId,
    masterPlaylist: render.masterPlaylist,
    mediaPlaylists,
    renditions: checkedRenditions(render.renditions, mediaPlaylists),
    durationMs: durationOf(render.durationMs),
    posterKey: posterKeyOf(render.posterKey, assetId, renderId),
  });
}

/** Steps (a) and (b): the lesson whose row still names the asset once locked, or null. */
async function lockLink(client: QueryClient, assetId: string): Promise<Link | null> {
  const { rows } = await client.query(FIND_ROW_SQL, [assetId]);
  if (rows.length === 0) return null;
  const lessonId = lessonIdOf("lesson_id", rows[0].lesson_id);
  const courseSlug = courseSlugOf("course_slug", rows[0].course_slug);
  await client.query(LOCK_COURSE_SQL, [courseSlug]);
  const { rows: locked } = await client.query(LOCK_ROW_SQL, [lessonId]);
  // Between the read and the lock the row may have been replaced, reset or deleted.
  const row: Row | undefined = locked[0];
  if (row === undefined || row.course_slug !== courseSlug) return null;
  if (row.pending_asset_id === assetId) {
    return { lessonId, courseSlug, live: false, displacedAssetId: uuidOrNull("asset_id", row.asset_id) };
  }
  return row.asset_id === assetId ? { lessonId, courseSlug, live: true, displacedAssetId: null } : null;
}

// A first render finds its asset processing (state.ts:52); an edit render finds it ready (57), and so
// does a trimmed take's full-length copy, a transcode, which finishRender tells apart by its kind.
function completionEdge(status: unknown): AssetTrigger | null {
  if (status === "processing") return "first_render_complete";
  if (status === "ready") return "edit_render_completes";
  return null;
}

/** The completing render's kind; null when the asset has no such render, which COMPLETE_RENDER_SQL would not find either. */
async function renderKind(client: QueryClient, done: FinishedRender): Promise<"transcode" | "edit" | null> {
  const { rows } = await client.query(RENDER_KIND_SQL, [done.renderId, done.assetId]);
  // A kind no render may have is refused, never read as an edit, which would put learners on the copy.
  return rows.length === 0 ? null : checked("kind", rows[0].kind, isRenderKind, RENDER_KIND_RULE);
}

/** The render complete, with its outputs (state.ts job_complete_confirmed); false when it was no longer submitted. */
async function storeRender(client: QueryClient, done: FinishedRender): Promise<boolean> {
  const rendered = await client.query(COMPLETE_RENDER_SQL, [
    done.renderId, done.assetId, done.masterPlaylist, JSON.stringify(done.mediaPlaylists), JSON.stringify(done.renditions),
    done.durationMs, done.posterKey,
  ]);
  return rendered.rows.length > 0;
}

/**
 * Steps (c) and (d): the asset ready on this render, and the render complete; lost when either moved first. A
 * transcode completing on a ready asset is the full-length copy (the TK design's T9): its render is completed alone,
 * so the asset keeps its current render and length. Every other render moves the asset as it always has.
 */
async function finishRender(client: QueryClient, done: FinishedRender): Promise<Finish> {
  const { rows } = await client.query(LOCK_ASSET_SQL, [done.assetId]);
  const trigger = completionEdge(rows.length === 0 ? null : rows[0].status);
  if (trigger === null) return "lost";
  if (trigger === "edit_render_completes") {
    const kind = await renderKind(client, done);
    if (kind === null) return "lost";
    if (kind === "transcode") return (await storeRender(client, done)) ? "copy_stored" : "lost";
  }
  const edge = ASSET_TRANSITIONS[trigger];
  const asset = await client.query(MOVE_ASSET_SQL, [done.assetId, edge.to, done.renderId, done.durationMs, [...edge.from]]);
  if (asset.rows.length === 0) return "lost";
  return (await storeRender(client, done)) ? "moved" : "lost";
}

/** The owner asked again, as they are now: their users row through accessFor, never whoever's request finished the job. */
async function ownerMayUpload(client: QueryClient, userId: number, lessonId: string): Promise<boolean> {
  const { rows } = await client.query(OWNER_SQL, [userId]);
  if (rows.length === 0) return false;
  const row: Row = rows[0];
  const access = accessFor(textOf("email", row.email), {
    role: textOrNull("role", row.role),
    university_id: idOrNull("university_id", row.university_id),
    university_status: textOrNull("university_status", row.university_status),
  });
  const who: Who = { userId, ...access };
  return canUploadForLesson(who, lessonId, client);
}

/** Step (e): each go-live check on its own, in order, naming the first that fails. */
async function goLiveChecks(client: QueryClient, link: Link, assetId: string): Promise<Verdict> {
  const { rows } = await client.query(CHECKS_SQL, [link.lessonId, link.courseSlug, assetId]);
  // Both rows are locked, so none can be missing; if one were, nothing goes live.
  const facts: Row = rows.length === 0 ? NO_FACTS : rows[0];
  const ownerUserId = idOrNull("owner_user_id", facts.owner_user_id);
  if (facts.lesson_in_course !== true) return { failed: "lesson_not_in_course", ownerUserId };
  if (facts.same_university !== true) return { failed: "university_mismatch", ownerUserId };
  if (ownerUserId === null) return { failed: "no_owner", ownerUserId };
  const allowed = await ownerMayUpload(client, ownerUserId, link.lessonId);
  return allowed ? { failed: null, ownerUserId } : { failed: "owner_not_allowed", ownerUserId };
}

/** Step (f): the pending asset becomes the live one, attached by its owner. */
async function attach(client: QueryClient, link: Link, assetId: string, ownerUserId: number): Promise<void> {
  await client.query(ATTACH_SQL, [link.lessonId, assetId, ownerUserId]);
  const entry = (action: "detach" | "attach", id: string): AuditEntry =>
    ({ userId: ownerUserId, action, assetId: id, lessonId: link.lessonId });
  // A replaced live video leaves the lesson here, so its detach row comes first, in the same INSERT.
  const displaced = link.displacedAssetId === null ? [] : [entry("detach", link.displacedAssetId)];
  await writeAudit([...displaced, entry("attach", assetId)], client);
  // The transcript described the lesson's YouTube video, which this one replaces.
  await client.query(DELETE_TRANSCRIPT_SQL, [link.lessonId]);
}

async function completeInTransaction(client: PoolClient, done: FinishedRender): Promise<Settled<Finished>> {
  const link = await lockLink(client, done.assetId);
  const finished = await finishRender(client, done);
  if (finished === "lost") return rollBack({ result: LOST, lessonId: null });
  // The copy changes no pointer and no lesson, so it commits before the link's checks, whatever the link: no audit row.
  if (finished === "copy_stored") return commit({ result: COPY_STORED, lessonId: null });
  if (link === null) return commit({ result: UNLINKED, lessonId: null });
  if (link.live) return commit({ result: FLIPPED, lessonId: link.lessonId });
  const verdict = await goLiveChecks(client, link, done.assetId);
  if (verdict.failed === null) {
    await attach(client, link, done.assetId, verdict.ownerUserId);
    return commit({ result: ATTACHED, lessonId: link.lessonId });
  }
  // The asset stays ready and unlinked; showing it to the lesson's managers is later work.
  await client.query(REFUSE_SQL, [link.lessonId, done.assetId]);
  const { failed: check, ownerUserId } = verdict;
  const entry = { userId: ownerUserId, action: "attach_refused", assetId: done.assetId, lessonId: link.lessonId, detail: check } as const;
  await writeAudit([entry], client);
  return commit({ result: Object.freeze({ ok: true, outcome: "attach_refused", check } as const), lessonId: link.lessonId });
}

/**
 * Stores a completed render and makes the asset ready on it, in one transaction. The lesson's
 * pending asset goes live when the go-live checks pass for its owner; otherwise the refusal is
 * audited and logged after the commit. lost_the_race means another call finished it first.
 */
export async function completeRender(render: FinishedRender, pool: TransactionPool = db): Promise<GoLiveResult> {
  const done = checkedRender(render);
  const { result, lessonId } = await withTransaction((client) => completeInTransaction(client, done), pool);
  if (result.ok && result.outcome === "attach_refused") {
    // Ids and the check's name only.
    console.warn(JSON.stringify({ event: "media_attach_refused", assetId: done.assetId, lessonId, check: result.check }));
  }
  return result;
}
