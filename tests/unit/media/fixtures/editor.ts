// The editor's session (plan task E2b) for its three route tests: the editor's row, an editor's
// token and a pool that answers every statement the session, playlist and key routes run. It loads
// fixtures/playback.ts, so only a test file that mocks next-auth/next, @/lib/auth/auth and
// @/lib/server/db may import it. Its defaults are one world: an edited video, whose full-length copy
// (RENDER_ID, whose stored playlists and wrapped key the playback fixtures already hold) is not the
// render learners play (EDIT_RENDER_ID), and whose edit stored the editor's state beside its kept
// parts (EDITOR_STATE, plan task PTb). KEPT_ONLY is an edit made before the state was stored.
// NEVER_EDITED is the other world.
import type { KeptSpan } from "@/lib/media/clips";
import type { EditorState } from "@/lib/media/editor-state";
import { issueEditorToken, type IssuedEditorToken, type PlaybackGrant } from "@/lib/server/media/playback-token";
import { assetRow, courseRow, owner, watchRow } from "./authorization";
import { ASSET_ID, RENDER_ID } from "./hls-playlists";
import { EDIT_RENDER_ID, LESSON, MEDIA_PLAYLISTS, SQL, WRAPPED_KEY, currentSettings, liveRow } from "./playback";
import { poolAnswers, type Answers, type FakeClient, type Row } from "./repository";
import { SQL as UPLOAD_SQL } from "./upload-routes";

/** A substring of each statement the editor's paths run beyond fixtures/playback.ts's, as the fake pool matches them. */
export const EDITOR_SQL = Object.freeze({
  /** getEditorMedia's one statement. */
  media: "cp.id AS copy_render_id",
  /** canManageAsset's read. */
  ownsAsset: UPLOAD_SQL.ownsAsset,
  /** canUploadForLesson's read. */
  lessonCourse: UPLOAD_SQL.lessonCourse,
  /** renderLessonOf's read. */
  renderLesson: UPLOAD_SQL.renderLesson,
});

/** The one playlist an editor's token gets. */
export const EDITOR_PLAYLIST = "master_360p.m3u8";
/** The copy's stored length: the fixture playlist's twelve segments. */
export const COPY_MS = 71_900;
/** The live version's kept parts, in original time. */
export const KEPT: readonly KeptSpan[] = Object.freeze([{ startMs: 0, endMs: 20_000 }, { startMs: 30_000, endMs: 71_900 }]);

/**
 * The editor's state the live version stored beside KEPT: its trim and its cut give KEPT exactly,
 * and the one pause found lies inside the cut, which PTa's pausesCut drops.
 */
export const EDITOR_STATE: EditorState = Object.freeze({
  v: 1,
  trim: Object.freeze({ startMs: 0, endMs: 71_900 }),
  cuts: Object.freeze([Object.freeze({ startMs: 20_000, endMs: 30_000 })]),
  pauses: Object.freeze({ on: true, level: 10, spans: Object.freeze([Object.freeze({ startMs: 25_000, endMs: 26_000 })]) }),
});

/** A row of getEditorMedia's statement: by default an edited video, whose copy is RENDER_ID and whose current render is EDIT_RENDER_ID. */
export const editorRow = (changes: Row = {}): Row => ({
  asset_id: ASSET_ID,
  current_render_id: EDIT_RENDER_ID,
  current_kind: "edit",
  current_edit: { kept: KEPT, editor: EDITOR_STATE },
  copy_render_id: RENDER_ID,
  copy_media_playlists: MEDIA_PLAYLISTS,
  copy_content_key_wrapped: WRAPPED_KEY,
  copy_duration_ms: COPY_MS,
  ...changes,
});

/** A video never edited: the copy is the render learners play. */
export const UNEDITED: Row = Object.freeze({ current_render_id: RENDER_ID, current_kind: "transcode", current_edit: null });

/** An edit made before the editor's state was stored beside its kept parts: { kept } alone. */
export const KEPT_ONLY: Row = Object.freeze({ current_edit: { kept: KEPT } });

/** An asset with no complete transcode, so no full-length copy. */
export const NO_COPY: Row = Object.freeze({
  copy_render_id: null, copy_media_playlists: null, copy_content_key_wrapped: null, copy_duration_ms: null,
});

/** A token as the editor's session route issues it: the owner, the lesson and the copy, from now. */
export function editorTokenFor(changes: Partial<PlaybackGrant> = {}, now: number = Date.now(), ttlSeconds?: number): IssuedEditorToken {
  const settings = currentSettings();
  const cfg = { playbackUrlTtlSeconds: ttlSeconds ?? settings.media.playbackUrlTtlSeconds };
  const grant: PlaybackGrant = { userId: owner.userId, lessonId: LESSON, assetId: ASSET_ID, renderId: RENDER_ID, ...changes };
  return issueEditorToken(settings.playbackTokenSecret, cfg, grant, now);
}

export type EditorPoolSetup = {
  /** canManageAsset's row; null for a video that does not exist. */
  readonly asset?: Row | null;
  /** renderLessonOf's row; null when no lesson has the video. */
  readonly lesson?: Row | null;
  /** canUploadForLesson's row; null for a lesson in no course. */
  readonly course?: Row | null;
  /** getEditorMedia's row; null when the lesson has no playable live video. */
  readonly media?: Row | null;
  /** getLiveMedia's row, for a learner's token. */
  readonly live?: Row | null;
  /** canWatchLessonMedia's row, for a learner's token. */
  readonly watch?: Row | null;
  /** Whether the shared limiter finds the person over the route's limit. */
  readonly limited?: boolean;
};

const rowsOf = (row: Row | null): readonly Row[] => (row === null ? [] : [row]);

/** Makes the shared pool answer the editor's and the learner's statements; any other statement gets no rows. */
export function answerEditorPool({
  asset = assetRow(),
  lesson = { lesson_id: LESSON, live: true },
  course = courseRow(),
  media = editorRow(),
  live = liveRow({ render_id: EDIT_RENDER_ID }),
  watch = watchRow(),
  limited = false,
}: EditorPoolSetup = {}): FakeClient {
  const answers: Answers = [
    [EDITOR_SQL.media, rowsOf(media)],
    [EDITOR_SQL.ownsAsset, rowsOf(asset)],
    [EDITOR_SQL.renderLesson, rowsOf(lesson)],
    [EDITOR_SQL.lessonCourse, rowsOf(course)],
    [SQL.watch, rowsOf(watch)],
    [SQL.live, rowsOf(live)],
    [SQL.limit, limited ? [] : [{ allowed: true, retry_ms: 0 }]],
    [SQL.retry, [{ retry_ms: 42_000 }]],
    [SQL.audit, []],
  ];
  return poolAnswers(answers);
}

/** The other world, for answerEditorPool: a video never edited, whose copy is the render learners play. */
export const NEVER_EDITED: EditorPoolSetup = Object.freeze({ media: editorRow(UNEDITED), live: liveRow() });
