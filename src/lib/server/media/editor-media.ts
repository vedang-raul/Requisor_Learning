// What the video editor reads of a lesson's live video (plan task E2b): the asset, the render
// learners play with the kept parts of its edit and the editor's state stored beside them (PTb), and
// the asset's full-length copy, which the editor plays. This module, render-edit.ts and
// full-length-copy.ts (5.3a: automatic captions read the copy there, under the asset's lock) pick the
// copy by one rule, each pinned to render-edit.ts's text by a test; the routes and the pauses wave
// read the copy and the live version's kept parts through here.
//
// The copy is the asset's oldest complete transcode. For a file, or a take sent whole, that is its first
// version, an uncut transcode, and nothing deletes a superseded render, so that render's lowest rendition
// is the original from start to end. A take the recorder trimmed before upload goes live on an edit
// render instead (the TK design), so it has no transcode until the lesson status read queues its
// full-length copy (copy-render.ts): the whole take, with only the 360p rung and the M4A, which go-live
// stores without showing it to learners. So the one rule finds the copy either way. render-edit.ts reads
// the copy's length by the same rule, so the editor's length and the edit's bound are one number.
//
// Only the copy's lowest rendition leaves the module (the app plan's decision 22): the sweep is to
// keep only that one of a superseded copy. Like lesson-media.ts, it opens no transaction and loads
// no AWS module; it reads through the shared pool or the client it is given.
import { readKeptSpans, type KeptSpan } from "@/lib/media/clips";
import { readEditorState, type EditorState } from "@/lib/media/editor-state";
import { LECTURE_V1_LOWEST_RENDITION_PLAYLIST } from "@/lib/media/profiles/lecture-v1";
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import { checkClient, checked, countOrNull, lessonIdOf, uuidOf } from "./fields";
import type { EditorClaims } from "./playback-token";

/** The one playlist an editor's token gets: the copy's lowest rendition. */
export const EDITOR_PLAYLIST = LECTURE_V1_LOWEST_RENDITION_PLAYLIST;

/** The asset's full-length copy, as the editor plays it. */
export type EditorCopy = {
  readonly renderId: string;
  /** The copy's lowest rendition as ingest stored it: the only playlist text that leaves this module. */
  readonly playlist: string;
  /** The copy's content key, wrapped for its own render id (plan decision 18). A copy, so pg's buffer is never shared. */
  readonly contentKeyWrapped: Uint8Array;
  /** The original's length in milliseconds, from 1. */
  readonly durationMs: number;
};

/** The lesson's live video, for an editing session. */
export type EditorMedia = {
  readonly assetId: string;
  /** The render learners play: the copy itself until an edit goes live. */
  readonly currentRenderId: string;
  /** The kept spans of the render learners play when it is an edit's, in original time; null for a first version. */
  readonly kept: readonly KeptSpan[] | null;
  /** The render learners play: its editor's stored state when it is an edit's that stored one; null otherwise. */
  readonly editor: EditorState | null;
  /** Null when the asset has no complete transcode, or one without its lowest rendition or a stored length. */
  readonly copy: EditorCopy | null;
};

type Row = Readonly<Record<string, unknown>>;

// The lesson's live video as LIVE_SQL (lesson-media.ts) finds it: ready, undeleted, of the course's
// university, on a current, complete render (cr). cp is the asset's full-length copy: its oldest
// complete transcode, the render the edit's first-length read uses (render-edit.ts). A LEFT JOIN,
// so a video without one still answers, with no copy. The kind is the render's, under an alias:
// media_assets has a kind column of its own.
const EDITOR_SQL = `SELECT a.id AS asset_id, cr.id AS current_render_id, cr.kind AS current_kind, cr.edit AS current_edit,
    cp.id AS copy_render_id, cp.media_playlists AS copy_media_playlists, cp.content_key_wrapped AS copy_content_key_wrapped,
    cp.duration_ms AS copy_duration_ms
  FROM course_lessons l JOIN courses c ON c.slug = l.course_slug
  JOIN lesson_media lm ON lm.lesson_id = l.id AND lm.course_slug = l.course_slug
  JOIN media_assets a ON a.id = lm.asset_id
  JOIN media_renders cr ON cr.id = a.current_render_id AND cr.asset_id = a.id
  LEFT JOIN LATERAL (SELECT id, media_playlists, content_key_wrapped, duration_ms FROM media_renders
    WHERE asset_id = a.id AND kind = 'transcode' AND status = 'complete' ORDER BY created_at, id LIMIT 1) cp ON TRUE
  WHERE l.id = $1 AND a.status = 'ready' AND a.deleted_at IS NULL AND cr.status = 'complete'
    AND a.university_id IS NOT DISTINCT FROM c.university_id`;

const WRAPPED_KEY_BYTES = 45; // content-keys.ts: version, nonce, ciphertext and tag

// lesson-media.ts's isRenderKind, which it doesn't export.
const isRenderKind = (value: unknown): value is "transcode" | "edit" => value === "transcode" || value === "edit";

const isFields = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

// The render learners play: its kept spans when it is an edit's, as lesson-media.ts reads a stored
// cut list. A damaged kind is refused rather than read as a transcode, which would hide a live
// edit's cuts, and a list readKeptSpans refuses is a damaged row, never an empty list.
function readKept(row: Row): readonly KeptSpan[] | null {
  const kind = checked("current_kind", row.current_kind, isRenderKind, "must be transcode or edit");
  if (kind === "transcode") return null;
  const kept = isFields(row.current_edit) ? readKeptSpans(row.current_edit.kept) : null;
  if (kept === null) throw new TypeError("current_edit must be a cut list of kept spans that readKeptSpans takes");
  return kept;
}

// The editor's state stored beside those kept spans, when the render is an edit's. Unlike readKept,
// a state readEditorState refuses reads as none rather than a damaged row: it only helps a reopened
// editor, which rebuilds from the kept spans without it.
function readEditor(row: Row): EditorState | null {
  return row.current_kind === "edit" && isFields(row.current_edit) ? readEditorState(row.current_edit.editor) : null;
}

// The copy's lowest rendition, or null when the copy has none.
function readLowestPlaylist(value: unknown): string | null {
  if (!isFields(value)) throw new TypeError("copy_media_playlists must be an object of playlist texts");
  if (!Object.hasOwn(value, EDITOR_PLAYLIST)) return null;
  const text = value[EDITOR_PLAYLIST];
  if (typeof text !== "string" || text === "") throw new TypeError("copy_media_playlists must be an object of playlist texts");
  return text;
}

function readWrappedKey(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== WRAPPED_KEY_BYTES) {
    throw new TypeError(`copy_content_key_wrapped must be the ${WRAPPED_KEY_BYTES}-byte wrapped key`);
  }
  return Uint8Array.from(value);
}

// No copy, and none of its other columns read, when the asset has no complete transcode. A copy
// without its lowest rendition or a stored length can't be played or drawn, so it counts as none.
function readCopy(row: Row): EditorCopy | null {
  if (row.copy_render_id === null) return null;
  const renderId = uuidOf("copy_render_id", row.copy_render_id);
  const playlist = readLowestPlaylist(row.copy_media_playlists);
  const contentKeyWrapped = readWrappedKey(row.copy_content_key_wrapped);
  const durationMs = countOrNull("copy_duration_ms", row.copy_duration_ms);
  if (playlist === null || durationMs === null || durationMs < 1) return null;
  return Object.freeze({ renderId, playlist, contentKeyWrapped, durationMs });
}

/** The lesson's live video with its full-length copy, or null when it has no playable live video. */
export async function getEditorMedia(lessonId: string, client: QueryClient = db): Promise<EditorMedia | null> {
  checkClient(client);
  const { rows } = await client.query(EDITOR_SQL, [lessonIdOf("lessonId", lessonId)]);
  if (rows.length === 0) return null;
  const row: Row = rows[0];
  return Object.freeze({
    assetId: uuidOf("asset_id", row.asset_id),
    currentRenderId: uuidOf("current_render_id", row.current_render_id),
    kept: readKept(row),
    // After kept, so a damaged kind still throws first.
    editor: readEditor(row),
    copy: readCopy(row),
  });
}

/**
 * The copy an editor's token may play: the media's copy while the lesson's live video is still the
 * token's asset and that copy is still the token's render, or null. It never reads currentRenderId,
 * so an edit going live during an editing session leaves the token good. It takes only claims that
 * verifyEditorToken returned: a watching token's claims are a compile error here.
 */
export function servesEditorGrant(media: EditorMedia | null, claims: EditorClaims): EditorCopy | null {
  if (media !== null && typeof media !== "object") throw new TypeError("media must be the lesson's editor media or null");
  if (typeof claims !== "object" || claims === null) throw new TypeError("claims must be an editor token's claims");
  return media !== null && media.assetId === claims.assetId && media.copy !== null && media.copy.renderId === claims.renderId
    ? media.copy
    : null;
}
