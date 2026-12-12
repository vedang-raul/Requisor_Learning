// People, rows, requests, tokens and console capture for the playback route tests (plan task
// 2.9). Each test file mocks next-auth/next, @/lib/auth/auth, @/lib/server/db and the two AWS
// client factories itself, since jest.mock is hoisted per file; this module reads the mocked
// session and pool. The live render uses the captured playlists' asset and render ids, so its
// stored playlists pass the core's checks, and its content key is wrapped for its own render id
// (build 2.9, amendment 8).
import { inspect } from "node:util";
import { getServerSession } from "next-auth/next";
import { parseWrapSecrets, wrapContentKey } from "@/lib/media/content-keys";
import type { Who } from "@/lib/server/media/authorization";
import { issuePlaybackToken, type IssuedPlaybackToken, type PlaybackGrant } from "@/lib/server/media/playback-token";
import { getMediaSettings, resetMediaSettingsForTests, type MediaSettings } from "@/lib/server/media/settings";
import { learner, watchRow } from "./authorization";
import { CAPTION_LINEAGE_SQL } from "./caption-translation";
import { CAPTION_SQL, EDIT_KEPT } from "./captions";
import { ASSET_ID, OTHER_RENDER_ID, RENDER_ID, RENDER_PREFIX, RENDITIONS, readPlaylist } from "./hls-playlists";
import { LESSON, poolAnswers, type Answer, type Answers, type FakeClient, type Row } from "./repository";
import { TEST_WRAP_SECRET, useSettingsInProcessEnv } from "./settings";

export { LESSON };

/** Another asset that went live in place of ASSET_ID. */
export const REPLACEMENT_ASSET_ID = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e";
/** The render an edit of ASSET_ID made current. */
export const EDIT_RENDER_ID = OTHER_RENDER_ID;

/** The live render's content key: made-up bytes that tests look for in every log line. */
export const CONTENT_KEY = Buffer.from("7a1c93e05b4fd2869e31c4a87f0b5d62", "hex");
/** CONTENT_KEY wrapped for the live render, as ingest stores it in media_renders.content_key_wrapped. */
export const WRAPPED_KEY = wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_WRAP_SECRET), RENDER_ID);
/** The stored poster: the second frame capture, as pickPosterKey picks it. */
export const POSTER_KEY = `${RENDER_PREFIX}posters/poster.0000001.jpg`;

/** The rendition playlists as ingest stores them: keyed by the master's URIs, bare file names. */
export const MEDIA_PLAYLISTS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(RENDITIONS.map((name) => [name, readPlaylist(name)])),
);

/**
 * A row of getLiveMedia's query for the lesson's live asset and its current render: a first
 * transcode, whose edit column is NULL, unless a test makes it an edit's render (editedLiveRow).
 */
export const liveRow = (changes: Row = {}): Row => ({
  asset_id: ASSET_ID,
  render_id: RENDER_ID,
  master_playlist: readPlaylist("master.m3u8"),
  media_playlists: MEDIA_PLAYLISTS,
  renditions: [...RENDITIONS],
  content_key_wrapped: WRAPPED_KEY,
  poster_key: POSTER_KEY,
  render_kind: "transcode",
  render_edit: null,
  ...changes,
});

/**
 * An edit's render live, its cut list stored as render-edit.ts stores it ({ kept }). It keeps
 * render_id RENDER_ID, which WRAPPED_KEY is wrapped for, unless a test gives EDIT_RENDER_ID.
 */
export const editedLiveRow = (changes: Row = {}): Row => liveRow({ render_kind: "edit", render_edit: { kept: EDIT_KEPT }, ...changes });

/** A substring of each statement the routes run, as the fake pool matches them. */
export const SQL = Object.freeze({
  watch: "SELECT c.slug AS course_slug",
  live: "SELECT a.id AS asset_id, r.id AS render_id",
  limit: "INSERT INTO ai_rate_limits",
  retry: "SELECT GREATEST(1, CEIL(",
  audit: "INSERT INTO media_audit",
  /** listCaptions' statement, which the session runs for the live video's caption tracks (task 5.1c). */
  captions: CAPTION_SQL.list,
  /** translationMarks' statement, which the session runs for the tracks' "(translated)" mark (FB-LANGS C4, design 3.8). */
  marks: CAPTION_LINEAGE_SQL.marks,
});

export type PoolSetup = {
  /** canWatchLessonMedia's row; null for a lesson that does not exist. */
  readonly watch?: Row | null;
  /** getLiveMedia's row; null when the lesson has no playable live video. */
  readonly live?: Row | null;
  /** Whether the shared limiter finds the person over the route's limit. */
  readonly limited?: boolean;
  /** listCaptions' rows, in the order the statement gives them; none unless a test lists some. */
  readonly captions?: readonly Row[];
  /** translationMarks' rows (the video's complete translations), or the error it throws; none unless a test lists some. */
  readonly marks?: Answer;
};

/** Makes the shared pool answer the routes' statements; any other statement gets no rows. */
export function answerPool({ watch = watchRow(), live = liveRow(), limited = false, captions = [], marks = [] }: PoolSetup = {}): FakeClient {
  const answers: Answers = [
    [SQL.watch, watch === null ? [] : [watch]],
    [SQL.live, live === null ? [] : [live]],
    [SQL.limit, limited ? [] : [{ allowed: true, retry_ms: 0 }]],
    [SQL.retry, [{ retry_ms: 42_000 }]],
    [SQL.audit, []],
    [SQL.captions, captions],
    [SQL.marks, marks],
  ];
  return poolAnswers(answers);
}

/** Signs the person in, as next-auth's session holds them, or signs everyone out. */
export function signIn(who: Who | null): void {
  const session = who === null ? null : {
    user: {
      id: String(who.userId), email: `person${who.userId}@example.edu`, role: who.role, superAdmin: who.superAdmin,
      universityId: who.universityId, pending: false,
    },
  };
  (getServerSession as jest.Mock).mockResolvedValue(session);
}

/** A GET addressed to this machine, which the dev guard lets through when MEDIA_DEV_LOOPBACK=1. */
export const getRequest = (path: string, host = "localhost:3000"): Request =>
  new Request(`http://localhost:3000${path}`, { headers: { host } });

/** The settings the routes read, once useRouteEnvironment has put them in process.env. */
export function currentSettings(): MediaSettings {
  const settings = getMediaSettings();
  if (settings === null) throw new Error("the media pipeline is off in this test");
  return settings;
}

/** A token as the session route issues it: the learner, the lesson and the live render, from now. */
export function tokenFor(changes: Partial<PlaybackGrant> = {}, now: number = Date.now(), ttlSeconds?: number): IssuedPlaybackToken {
  const settings = currentSettings();
  const cfg = { playbackUrlTtlSeconds: ttlSeconds ?? settings.media.playbackUrlTtlSeconds };
  const grant: PlaybackGrant = { userId: learner.userId, lessonId: LESSON, assetId: ASSET_ID, renderId: RENDER_ID, ...changes };
  return issuePlaybackToken(settings.playbackTokenSecret, cfg, grant, now);
}

/**
 * Around each test: the test settings with the pipeline on, the dev guard open, and settings read
 * afresh. Call it after isolateAwsEnvironment, which puts the whole environment back after each test.
 */
export function useRouteEnvironment(): void {
  beforeEach(() => {
    process.env.MEDIA_DEV_LOOPBACK = "1";
    resetMediaSettingsForTests();
    useSettingsInProcessEnv();
  });
  afterAll(() => resetMediaSettingsForTests());
}

/** Everything the console was given during a test, one entry per call. */
export type ConsoleCapture = { readonly lines: () => readonly string[] };

const LEVELS = ["error", "warn", "info", "log", "debug"] as const;

// Buffers and objects as the console would print them, so bytes in any form are caught.
const shown = (value: unknown): string => (typeof value === "string" ? value : inspect(value, { depth: 5 }));

/** Silences the console around each test and keeps what it was given. */
export function captureConsole(): ConsoleCapture {
  let spies: jest.SpyInstance[] = [];
  beforeEach(() => {
    spies = LEVELS.map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
  });
  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
  });
  return { lines: () => spies.flatMap((spy) => spy.mock.calls.map((args: unknown[]) => args.map(shown).join(" "))) };
}

/** The key's bytes as text in every form a log could hold them: hex, spaced hex, base64 and raw. */
export const contentKeyForms = (): readonly string[] => {
  const hex = CONTENT_KEY.toString("hex");
  return [
    hex, hex.toUpperCase(), inspect(CONTENT_KEY).slice("<Buffer ".length, -1), CONTENT_KEY.toString("base64"),
    CONTENT_KEY.toString("base64url"), CONTENT_KEY.toString("latin1"),
  ];
};
