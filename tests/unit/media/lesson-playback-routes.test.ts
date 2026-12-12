// The two playback routes a signed-in viewer calls by lesson (plan task 2.9; build 2.9, amendments
// 1, 5, 6 and 7): GET /api/media/lessons/<lessonId>/playback/ starts a playback session, and
// GET /api/media/lessons/<lessonId>/poster/ redirects to the live render's poster. Both check, in
// order: the dev guard, the session, the lesson id, the settings, who may watch, the rate limit,
// then the live video.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { createHash } from "node:crypto";
import { join } from "node:path";
import type { StaticCredentials } from "@/lib/media/client-options";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { GET as getPoster, runtime as posterRuntime } from "@/app/api/media/lessons/[lessonId]/poster/route";
import { GET as startSession, runtime as sessionRuntime } from "@/app/api/media/lessons/[lessonId]/playback/route";
import { captionPath, captionVersion, mediaEdit } from "@/lib/server/media/playback-links";
import { verifyPlaybackToken } from "@/lib/server/media/playback-token";
import { readPlaybackSession } from "@/lib/player/playback-session";
import { DRAFT, NO_LIVE_ASSET, NO_MEDIA_ROW, learner, otherLearner, owner, watchRow } from "./fixtures/authorization";
import { SAVED_FILE, SOURCE_FILE, SPANISH_FILE, TUTOR_FILE, translationRow } from "./fixtures/caption-translation";
import { CAPTION_FILE, OLD_CAPTION_FILE, captionRow } from "./fixtures/captions";
import { ASSET_ID, RENDER_ID, RENDER_PREFIX } from "./fixtures/hls-playlists";
import { SRC, loadsFrom } from "./fixtures/module-graph";
import {
  EDIT_RENDER_ID, LESSON, POSTER_KEY, REPLACEMENT_ASSET_ID, SQL, answerPool, captureConsole, currentSettings, editedLiveRow, getRequest, liveRow,
  signIn, useRouteEnvironment,
} from "./fixtures/playback";
import { callWith, poolQuery, ran, resetPool, type Row } from "./fixtures/repository";
import { TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";

// Rule 14: the real clients.ts, with both AWS client factories given made-up credentials and a
// capturing handler, so nothing can reach AWS and any request that tried would be recorded.
const mockClientOptions: { current: { credentials?: StaticCredentials; requestHandler?: CapturingHandler["handler"] } } = { current: {} };
jest.mock("@/lib/media/s3-client", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/s3-client")>("@/lib/media/s3-client");
  return { ...actual, createS3Client: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createS3Client(cfg, mockClientOptions.current)) };
});
jest.mock("@/lib/media/jobs", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/jobs")>("@/lib/media/jobs");
  return {
    ...actual,
    createMediaConvertClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createMediaConvertClient(cfg, mockClientOptions.current)),
  };
});

isolateAwsEnvironment();
restoreSettingsVariables();
useRouteEnvironment();
const output = captureConsole();
let capture: CapturingHandler;

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(learner);
  capture = capturingHandler();
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
});

afterEach(() => {
  jest.restoreAllMocks();
  expect(capture.requests).toEqual([]);
});

type Route = (request: Request, context: { params: Promise<{ lessonId: string }> }) => Promise<Response>;
const ROUTES: readonly (readonly [string, Route])[] = [["playback", startSession], ["poster", getPoster]];
const call = (route: Route, lessonId: string = LESSON, host?: string): Promise<Response> =>
  route(getRequest(`/api/media/lessons/${lessonId}/x/`, host), { params: Promise.resolve({ lessonId }) });
const errorOf = async (response: Response): Promise<unknown> => (await response.json() as { error?: unknown }).error;
const accountKey = (userId: number): string => createHash("sha256").update(String(userId)).digest("hex");

// A poster key outside the live render's posters/ folder is an ingest fault, logged as one line with
// its event and the route, and nothing that names the key, the asset or a render (pre-flight B17).
function expectPosterKeyRefusalLogged(route: string): void {
  const lines = output.lines();
  expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([{ event: "media_poster_key_refused", route }]);
  expect(lines.join("\n")).not.toMatch(new RegExp(`${ASSET_ID}|${RENDER_ID}|${EDIT_RENDER_ID}|posters/|hls/|dev-test`));
}

it("runs both routes on Node", () => {
  expect([sessionRuntime, posterRuntime]).toEqual(["nodejs", "nodejs"]);
});

describe.each(ROUTES)("GET /api/media/lessons/<lessonId>/%s/: the checks before the work", (_, route) => {
  it("answers 503 to a request the dev guard refuses, before reading the session", async () => {
    const response = await call(route, LESSON, "evil.example:3000");
    expect(response.status).toBe(503);
    expect(getServerSession).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 401 without a session", async () => {
    signIn(null);
    expect((await call(route)).status).toBe(401);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 400 to a lesson id that is not one", async () => {
    const response = await call(route, "a/b");
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 503 when the pipeline is off, and runs no database query", async () => {
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect((await call(route)).status).toBe(503);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers a generic 503 when the settings are bad, logging only the variables at fault", async () => {
    useSettingsInProcessEnv({ MEDIA_PLAYBACK_TOKEN_SECRET: "too-short" });
    const response = await call(route);
    expect(response.status).toBe(503);
    expect(await errorOf(response)).toBe("Lecture video is not available right now.");
    expect(output.lines()).toHaveLength(1);
    expect(JSON.parse(output.lines()[0])).toMatchObject({ event: "media_settings_invalid", variables: ["MEDIA_PLAYBACK_TOKEN_SECRET"] });
    expect(output.lines()[0]).not.toContain("too-short");
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each([
    ["a lesson with only a pending upload", NO_MEDIA_ROW],
    ["a lesson whose video was detached", NO_LIVE_ASSET],
    ["a reading lesson", { format: "reading" }],
    ["a draft lesson", DRAFT],
  ])("answers 404 for %s, to a learner", async (__, changes) => {
    const pool = answerPool({ watch: watchRow(changes) });
    expect((await call(route)).status).toBe(404);
    expect(ran(pool, SQL.limit) || ran(pool, SQL.live)).toBe(false);
  });

  it("answers 404 to a learner of another university", async () => {
    signIn(otherLearner);
    answerPool();
    expect((await call(route)).status).toBe(404);
  });

  it("asks who may watch the lesson as the signed-in person, who is never pending, so the check runs", async () => {
    const pool = answerPool({ watch: null });
    expect((await call(route)).status).toBe(404);
    expect(callWith(pool, SQL.watch).params).toEqual([LESSON]);
  });

  it("answers 404 when no video is live after all, and logs nothing", async () => {
    answerPool({ live: null });
    expect((await call(route)).status).toBe(404);
    expect(output.lines()).toEqual([]);
  });

  it("answers the app's 429 once the person is over the route's limit, before reading the live video", async () => {
    const pool = answerPool({ limited: true });
    const response = await call(route);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(ran(pool, SQL.live)).toBe(false);
    expect(callWith(pool, SQL.limit).params[1]).toBe(accountKey(learner.userId));
  });

  it("answers a generic 500 to a database fault, logging only the error's name", async () => {
    poolQuery.mockRejectedValue(new Error("connection to db.internal.example failed for user app"));
    const response = await call(route);
    expect(response.status).toBe(500);
    expect(output.lines().map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ event: "media_route_failed", error: "Error" }),
    ]);
    expect(output.lines().join("\n")).not.toContain("db.internal");
  });
});

describe("GET /api/media/lessons/<lessonId>/playback/", () => {
  const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
  const sessionOf = async (response: Response): Promise<Record<string, unknown>> => response.json() as Promise<Record<string, unknown>>;

  it("starts a session: the master playlist under a fresh token, the poster route, no captions yet, the expiry, the version and the edit", async () => {
    jest.spyOn(Date, "now").mockReturnValue(NOW);
    answerPool();
    const response = await call(startSession);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const session = await sessionOf(response);
    const token = /^\/api\/media\/play\/([^/]+)\/master\.m3u8$/.exec(String(session.src))?.[1];
    expect(verifyPlaybackToken(currentSettings().playbackTokenSecret, token, NOW)).toEqual({
      v: 1, userId: learner.userId, lessonId: LESSON, assetId: ASSET_ID, renderId: RENDER_ID, exp: NOW + 600_000,
    });
    expect(session).toEqual({
      src: `/api/media/play/${token}/master.m3u8`, poster: `/api/media/lessons/${LESSON}/poster/`, captions: [],
      expiresAt: new Date(NOW + 600_000).toISOString(), version: expect.stringMatching(/^[0-9a-f]{16}$/),
      edit: mediaEdit(RENDER_ID),
    });
    // The player's own reader takes this answer: a field renamed here and above together would pass
    // this file while every session failed in the player.
    expect(readPlaybackSession(session)).not.toBeNull();
  });

  it("shows no asset or render id outside the token", async () => {
    answerPool({ captions: [captionRow()] });
    const { src, ...rest } = await sessionOf(await call(startSession));
    // A session with a caption track, so its src is held to the same rule, and its file's id too.
    expect(rest.captions).toHaveLength(1);
    expect(JSON.stringify(rest)).not.toMatch(new RegExp(`${ASSET_ID}|${RENDER_ID}|${CAPTION_FILE}`));
    expect(String(src)).not.toMatch(new RegExp(`${ASSET_ID}|${RENDER_ID}`));
  });

  it("writes one playback_session audit row, for the person, the asset and the lesson", async () => {
    const pool = answerPool();
    await call(startSession);
    expect(pool.calls.filter((entry) => entry.sql.includes(SQL.audit))).toHaveLength(1);
    expect(callWith(pool, SQL.audit).params).toEqual([[learner.userId], ["playback_session"], [ASSET_ID], [LESSON], [null]]);
  });

  it("keeps its version across an edit, and changes it when another video goes live", async () => {
    const versionWith = async (live: Record<string, unknown>): Promise<unknown> => {
      answerPool({ live: liveRow(live) });
      return (await sessionOf(await call(startSession))).version;
    };
    const before = await versionWith({});
    expect(await versionWith({ render_id: EDIT_RENDER_ID, content_key_wrapped: Buffer.alloc(45, 1) })).toBe(before);
    expect(await versionWith({ asset_id: REPLACEMENT_ASSET_ID })).not.toBe(before);
  });

  // The version stays across an edit, so the player tells an edit from a renewal by this value.
  it("the session's edit changes when an edit makes another render live, and stays for the same render", async () => {
    const editWith = async (live: Record<string, unknown>): Promise<unknown> => {
      answerPool({ live: liveRow(live) });
      return (await sessionOf(await call(startSession))).edit;
    };
    const before = await editWith({});
    expect(await editWith({})).toBe(before);
    expect(await editWith({ render_id: EDIT_RENDER_ID, content_key_wrapped: Buffer.alloc(45, 1) })).not.toBe(before);
  });

  // Task 5.1c: each track at the lesson's caption route, its ?v= the first 16 hex digits of
  // sha256("media-caption:<fileId>:<renderId>"), worked out apart from this code (Python's hashlib).
  // The French name is the longest media_captions.label takes, its last character an emoji: 40
  // characters as Array.from counts them, and 41 UTF-16 units. Built from its code, so this file
  // stays ASCII.
  it("lists the live video's caption files when captions are on", async () => {
    const longest = `${"a".repeat(39)}${String.fromCodePoint(0x1f600)}`;
    const pool = answerPool({ captions: [
      captionRow({ language: "en", label: "English" }),
      captionRow({ language: "fr", label: longest, file_id: OLD_CAPTION_FILE, cue_count: 812 }),
    ] });
    const session = await sessionOf(await call(startSession));
    expect(session.captions).toEqual([
      { language: "en", label: "English", src: `/api/media/lessons/${LESSON}/captions/en/?v=485a6aa404ad2be0` },
      { language: "fr", label: longest, src: `/api/media/lessons/${LESSON}/captions/fr/?v=75e1d40d9d7dae8b` },
    ]);
    expect(callWith(pool, SQL.captions).params).toEqual([ASSET_ID]);
    // The player's reader keeps the whole list (task 5.1d). A list it refuses costs only the
    // captions, so a session that isn't null would hide a drift between the route and the player.
    expect(readPlaybackSession(session)?.captions).toEqual(session.captions);
  });

  it("keeps the statement's order, whatever the names", async () => {
    answerPool({ captions: [
      captionRow({ language: "de", label: "Zwei", file_id: OLD_CAPTION_FILE }),
      captionRow({ language: "en", label: "Eins" }),
    ] });
    const captions = (await sessionOf(await call(startSession))).captions as readonly { readonly language: string }[];
    expect(captions.map(({ language }) => language)).toEqual(["de", "en"]);
  });

  it("lists no captions, and runs no caption query, when captions are off", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" });
    const pool = answerPool({ captions: [captionRow()] });
    const response = await call(startSession);
    expect(response.status).toBe(200);
    expect((await sessionOf(response)).captions).toEqual([]);
    expect(ran(pool, SQL.captions)).toBe(false);
  });

  // Only off empties the list: auto lists the files as upload does, automatic captions among them.
  it("lists the caption files under auto as under upload", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto" });
    answerPool({ captions: [captionRow()] });
    expect((await sessionOf(await call(startSession))).captions).toEqual([
      { language: "en", label: "English", src: `/api/media/lessons/${LESSON}/captions/en/?v=485a6aa404ad2be0` },
    ]);
  });

  // Task 5.3c: the caption route re-times an edit's files, so the session lists them as it lists a
  // transcode's, each with a version of its file and the edit's own render, from :229's row.
  it("lists an edited video's tracks at the caption route, with the edit render's revision", async () => {
    const live = editedLiveRow({ render_id: EDIT_RENDER_ID, content_key_wrapped: Buffer.alloc(45, 1) });
    const pool = answerPool({ live, captions: [captionRow()] });
    const response = await call(startSession);
    expect(response.status).toBe(200);
    const session = await sessionOf(response);
    expect(session.captions).toEqual([{ language: "en", label: "English", src: `/api/media/lessons/${LESSON}/captions/en/?v=0b7415d67eb0cf4d` }]);
    expect(session.edit).toBe(mediaEdit(EDIT_RENDER_ID));
    expect(ran(pool, SQL.captions)).toBe(true);
    expect(readPlaybackSession(session)?.captions).toEqual(session.captions);
  });

  it("lists none for an edit while captions are off, and runs no caption query", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" });
    const pool = answerPool({ live: editedLiveRow(), captions: [captionRow()] });
    const response = await call(startSession);
    expect(response.status).toBe(200);
    expect((await sessionOf(response)).captions).toEqual([]);
    expect(ran(pool, SQL.captions)).toBe(false);
  });

  // A damaged cut list costs an edit its captions, never its video (task 5.3c): the session starts
  // with no tracks and runs no caption query, and getLiveMedia's line is all that is logged.
  it("starts the session with no captions when an edit's stored cut list can't be read, and logs only that", async () => {
    const pool = answerPool({ live: editedLiveRow({ render_edit: { kept: [] } }), captions: [captionRow()] });
    const response = await call(startSession);
    expect(response.status).toBe(200);
    const session = await sessionOf(response);
    expect(session.captions).toEqual([]);
    expect(readPlaybackSession(session)).not.toBeNull();
    expect(ran(pool, SQL.captions)).toBe(false);
    const lines = output.lines();
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([{ event: "media_cut_list_refused", error: "TypeError" }]);
    expect(lines.join("\n")).not.toMatch(new RegExp(`${ASSET_ID}|${RENDER_ID}|render_edit|kept`));
  });

  // As a bad poster key costs only the poster: a caption row the reader refuses costs the captions,
  // never the video, and is logged by its event, the route and the error's name alone.
  it("starts the session with no captions when their list can't be read, and logs only that", async () => {
    answerPool({ captions: [captionRow(), captionRow({ language: "en-us", file_id: OLD_CAPTION_FILE })] });
    const response = await call(startSession);
    expect(response.status).toBe(200);
    const session = await sessionOf(response);
    expect(session.captions).toEqual([]);
    expect(readPlaybackSession(session)).not.toBeNull();
    const lines = output.lines();
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      { event: "media_captions_list_failed", route: "playback_session", error: "TypeError" },
    ]);
    expect(lines.join("\n")).not.toMatch(new RegExp(`${ASSET_ID}|${RENDER_ID}|${CAPTION_FILE}|${OLD_CAPTION_FILE}|en-us`));
  });

  it("offers no poster, and logs nothing, when the render has none", async () => {
    answerPool({ live: liveRow({ poster_key: null }) });
    expect((await sessionOf(await call(startSession))).poster).toBeNull();
    expect(output.lines()).toEqual([]);
  });

  it("offers no poster when the render's poster is not in its posters/ folder, and logs only that the key was refused", async () => {
    answerPool({ live: liveRow({ poster_key: `${RENDER_PREFIX}hls/master_720p_00001.ts` }) });
    expect((await sessionOf(await call(startSession))).poster).toBeNull();
    expectPosterKeyRefusalLogged("playback_session");
  });

  it("lets the lesson's tutor preview a draft", async () => {
    signIn(owner);
    answerPool({ watch: watchRow(DRAFT) });
    expect((await call(startSession)).status).toBe(200);
  });

  it("limits each person to 30 sessions a minute, in its own scope", async () => {
    const pool = answerPool();
    await call(startSession);
    expect(callWith(pool, SQL.limit).params).toEqual(["media:playback-session", accountKey(learner.userId), 30, 60_000]);
  });

  it("logs nothing on success: no token, no URL", async () => {
    answerPool();
    await call(startSession);
    expect(output.lines()).toEqual([]);
  });
});

// FB-LANGS C4 (design 3.2, 3.8, decision 13): the session marks a machine translation's own file (class 1),
// worked out per session from the video's complete translations by file id and never stored: its stored name
// gains " (translated)" while the whole stays within 40 characters. A file the tutor saved from a translation in
// the editor (class 2), a Replace, the tutor's own files and the automatic English keep their stored names.
describe("GET /api/media/lessons/<lessonId>/playback/: the translated mark", () => {
  // Spanish's own name, its one letter outside ASCII built here, so this file stays plain ASCII.
  const ESPANOL = `Espa${String.fromCodePoint(0xf1)}ol`;
  const AUTO_ENGLISH = captionRow({ source: "transcribe" });
  /** The Spanish file a translation made, listed as finishTranslation lists it. */
  const TRANSLATED = captionRow({ language: "es", label: ESPANOL, file_id: SPANISH_FILE, cue_count: 642, source: "transcribe" });
  type Track = { readonly language: string; readonly label: string; readonly src: string };
  const sessionOf = async (response: Response): Promise<Record<string, unknown>> => response.json() as Promise<Record<string, unknown>>;
  const tracksOf = (session: Record<string, unknown>): readonly Track[] => session.captions as readonly Track[];
  const labelsOf = async (response: Response): Promise<readonly (readonly [string, string])[]> =>
    tracksOf(await sessionOf(response)).map(({ language, label }) => [language, label] as const);

  it.each(["auto", "upload"])("lists a translation's own file as Spanish's name and ' (translated)' under captions %s, the automatic English as 'English'", async (mode) => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: mode });
    const pool = answerPool({ captions: [AUTO_ENGLISH, TRANSLATED], marks: [translationRow()] });
    const session = await sessionOf(await call(startSession));
    expect(session.captions).toEqual([
      { language: "en", label: "English", src: `/api/media/lessons/${LESSON}/captions/en/?v=485a6aa404ad2be0` },
      { language: "es", label: `${ESPANOL} (translated)`, src: captionPath(LESSON, "es", captionVersion(SPANISH_FILE, RENDER_ID)) },
    ]);
    // One statement per session (design 3.2), for the live asset.
    expect(pool.calls.filter((entry) => entry.sql.includes(SQL.marks)).map((entry) => entry.params)).toEqual([[ASSET_ID]]);
    // The player's own reader keeps the marked list whole: a name it refused would cost every track.
    expect(readPlaybackSession(session)?.captions).toEqual(session.captions);
    expect(output.lines()).toEqual([]);
  });

  it.each<readonly [string, Row, Row]>([
    ["after an editor save: the file the tutor saved from the translation (class 2)", { file_id: SAVED_FILE, source: "upload" }, { saved_file_id: SAVED_FILE }],
    ["after a Replace of the translation, which carries no lineage", { file_id: TUTOR_FILE, source: "upload" }, {}],
    ["after a Replace of the file saved in the editor", { file_id: TUTOR_FILE, source: "upload" }, { saved_file_id: SAVED_FILE }],
  ])("lists the Spanish track under its stored name %s", async (_label, listed, mark) => {
    answerPool({ captions: [AUTO_ENGLISH, captionRow({ language: "es", label: ESPANOL, ...listed })], marks: [translationRow(mark)] });
    expect(await labelsOf(await call(startSession))).toEqual([["en", "English"], ["es", ESPANOL]]);
  });

  it("lists the tutor's own tracks as they named them, and marks nothing for a translation the video no longer lists", async () => {
    answerPool({
      captions: [captionRow(), captionRow({ language: "es-419", label: "Spanish (Latin America)", file_id: TUTOR_FILE })],
      marks: [translationRow()],
    });
    expect(await labelsOf(await call(startSession))).toEqual([["en", "English"], ["es-419", "Spanish (Latin America)"]]);
  });

  // ESPANOL, a space and 19 or 20 letters: 27 or 28 characters, and 40 or 41 with the mark.
  it.each<readonly [number, boolean]>([[19, true], [20, false]])(
    "lists a translation named with %i more letters marked: %p, so a marked name never passes 40 characters",
    async (letters, marked) => {
      const name = `${ESPANOL} ${"x".repeat(letters)}`;
      answerPool({ captions: [{ ...TRANSLATED, label: name }], marks: [translationRow()] });
      const session = await sessionOf(await call(startSession));
      expect(tracksOf(session).map((track) => track.label)).toEqual([marked ? `${name} (translated)` : name]);
      expect(readPlaybackSession(session)?.captions).toHaveLength(1);
    },
  );

  // As a caption list that can't be read costs the captions, a mark read that fails costs only the marks.
  it.each<readonly [string, Error | readonly Row[], string]>([
    ["fails", new Error(`relation "media_caption_translations" does not exist for ${ASSET_ID}`), "Error"],
    ["gives a damaged row", [translationRow({ source_language: "en-US" })], "TypeError"],
  ])("lists every track under its stored name when the marks read %s, and logs only that, by the error's name", async (_label, marks, error) => {
    answerPool({ captions: [AUTO_ENGLISH, TRANSLATED], marks });
    const response = await call(startSession);
    expect(response.status).toBe(200);
    const session = await sessionOf(response);
    expect(tracksOf(session).map(({ language, label }) => [language, label])).toEqual([["en", "English"], ["es", ESPANOL]]);
    expect(readPlaybackSession(session)?.captions).toHaveLength(2);
    const lines = output.lines();
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([{ event: "media_translation_marks_failed", route: "playback_session", error }]);
    expect(lines.join(" ")).not.toMatch(new RegExp(`${ASSET_ID}|${SPANISH_FILE}|${SOURCE_FILE}|media_caption_translations|en-US`));
  });

  it("reads no marks for a session with no tracks", async () => {
    const pool = answerPool({ marks: [translationRow()] });
    expect(tracksOf(await sessionOf(await call(startSession)))).toEqual([]);
    expect(ran(pool, SQL.marks)).toBe(false);
  });

  it("reads no marks while captions are off", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" });
    const pool = answerPool({ captions: [TRANSLATED], marks: [translationRow()] });
    expect(tracksOf(await sessionOf(await call(startSession)))).toEqual([]);
    expect(ran(pool, SQL.marks)).toBe(false);
  });

  // Design 3.5 and decision 7: the Translate package loads only where translation runs, never in a learner's route.
  it("loads no Translate package, directly or through its imports, though it reads the marks", () => {
    const { files, packages } = loadsFrom(join(SRC, "app", "api", "media", "lessons", "[lessonId]", "playback", "route.ts"));
    expect(files).toContain(join(SRC, "lib", "server", "media", "caption-lineage.ts"));
    expect(packages).not.toContain("@aws-sdk/client-translate");
  });
});

describe("GET /api/media/lessons/<lessonId>/poster/", () => {
  it("redirects (307) to a presigned poster on the delivery bucket that lasts the TTL, and is never stored", async () => {
    const pool = answerPool();
    const response = await call(getPoster);
    expect(response.status).toBe(307);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const location = new URL(String(response.headers.get("Location")));
    expect(location.origin).toBe("https://test-delivery.s3.us-east-2.amazonaws.com");
    expect(location.pathname).toBe(`/${POSTER_KEY}`);
    expect(location.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(location.searchParams.get("response-cache-control")).toBe("private, no-store");
    expect(ran(pool, SQL.audit)).toBe(false);
    expect(output.lines()).toEqual([]);
  });

  const expectNoPoster = async (posterKey: string | null): Promise<void> => {
    answerPool({ live: liveRow({ poster_key: posterKey }) });
    const response = await call(getPoster);
    expect(response.status).toBe(404);
    expect(response.headers.get("Location")).toBeNull();
  };

  it("answers 404, and logs nothing, when the live render has no poster", async () => {
    await expectNoPoster(null);
    expect(output.lines()).toEqual([]);
  });

  it("answers 404 when the live render names a poster of another render, and logs only that the key was refused", async () => {
    await expectNoPoster(`dev-test/assets/${ASSET_ID}/renders/${EDIT_RENDER_ID}/posters/poster.0000000.jpg`);
    expectPosterKeyRefusalLogged("poster");
  });

  it("limits each person to 60 posters a minute, in its own scope", async () => {
    const pool = answerPool();
    await call(getPoster);
    expect(callWith(pool, SQL.limit).params).toEqual(["media:poster", accountKey(learner.userId), 60, 60_000]);
  });
});
