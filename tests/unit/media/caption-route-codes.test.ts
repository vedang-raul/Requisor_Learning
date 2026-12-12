// The caption route's answers that the caption screens act on (task 5.1f): a refused file's code
// beside its words, the two counts of left-out captions in a saved file's answer, and the revision
// the GET answers in X-Caption-Revision, which the caption editor's PUT and, since FB-LANGS C3,
// Translate again's POST take back. caption-routes.test.ts covers the checks, their order and the S3
// requests, so this file keeps no timeline. The real clients.ts gets made-up credentials and a
// stand-in HTTP handler, so nothing can reach AWS (rule 14).
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { createHash } from "node:crypto";
import { captionVtt } from "@/lib/media/caption-cues";
import type { StaticCredentials } from "@/lib/media/client-options";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { GET, PUT } from "@/app/api/media/lessons/[lessonId]/captions/[language]/route";
import { POST as TRANSLATE } from "@/app/api/media/lessons/[lessonId]/captions/[language]/translate/route";
import type { Who } from "@/lib/server/media/authorization";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { assetRow, courseRow, learner, owner, watchRow } from "./fixtures/authorization";
import { CAPTION_SETTINGS_SQL, settingsRow } from "./fixtures/caption-settings";
import { CAPTION_LINEAGE_SQL, CAPTION_TRANSLATION_SQL, NEWER_SOURCE, SOURCE_FILE, SPANISH_FILE, translationRow } from "./fixtures/caption-translation";
import { CAPTION_FILE, CAPTION_SQL, CAPTION_VTT, EDITED_CAPTION_VTT, EDIT_KEPT, captionRow, fileIdOf } from "./fixtures/captions";
import { ASSET_ID, OTHER_RENDER_ID, RENDER_ID } from "./fixtures/hls-playlists";
import { LESSON, SQL, captureConsole, editedLiveRow, liveRow, signIn, useRouteEnvironment } from "./fixtures/playback";
import {
  CREATED, UNI, UPDATED, connectTo, poolAnswers, resetPool, statementsOf, type Answers, type FakeClient, type Row,
} from "./fixtures/repository";
import {
  TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, s3ErrorReply, type CannedResponse, type CapturedRequest, type CapturingHandler,
} from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";

// Rule 14: the real clients.ts, with both AWS client factories given made-up credentials and a
// stand-in handler, so nothing can reach AWS and any request that tried would be recorded.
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
// Keeps the console quiet: a read that finds no object at the file's key, and one S3 refuses, each log a line,
// as does a damaged cut list, whose line one test reads.
const output = captureConsole();

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
});

const NO_STORE = "private, no-store";
const NO_CAPTIONS = { error: "No captions are available for this lesson." };
const EDITED = { error: "Captions can't be added to an edited video yet.", code: "caption_edited_video" };
const STALE = { error: "These captions were changed somewhere else. Reload them, then make your changes again.", code: "stale" };
/** The asset's row as saveCaption locks it: ready and not deleted. */
const READY: Row = Object.freeze({ status: "ready", deleted_at: null });

/** The live asset as getAsset reads it: ready on its first transcode, 10 minutes long. */
const storedAsset = (changes: Row = {}): Row => ({
  id: ASSET_ID, university_id: UNI, owner_user_id: owner.userId, kind: "video", status: "ready",
  source_key: `dev-test/assets/${ASSET_ID}/source.webm`, container: "webm", source: "recording", file_name: "take 1.webm",
  source_bytes: "52428800", duration_ms: 600_000, upload_id: null, current_render_id: RENDER_ID, created_at: CREATED, updated_at: UPDATED,
  deleted_at: null, ...changes,
});

/** S3's answers: a PutObject's and a DeleteObject's. */
const PUT_DONE: CannedResponse = { status: 200, headers: { etag: '"4d5a2f0b9c1e7a3b6d8f0e2c4a6b8d0f"' } };
const DELETE_DONE: CannedResponse = { status: 204 };

/** A ranged GetObject's 206 reply holding the file, with its length as given (the file's own unless a test says). */
function fileReply(text: string | Uint8Array, size = typeof text === "string" ? Buffer.byteLength(text) : text.byteLength): CannedResponse {
  return { status: 206, headers: { "content-length": String(size), "content-range": `bytes 0-${size - 1}/${size}` }, body: text };
}

/** captionVersion's value, computed here: the first 16 hex characters of SHA-256 over media-caption:<file>:<render>. */
const revisionOf = (fileId: string, renderId: string = RENDER_ID): string =>
  createHash("sha256").update(`media-caption:${fileId}:${renderId}`, "utf8").digest("hex").slice(0, 16);

/** A file of blocks, each given as its lines, with an empty line after each block. */
const fileOf = (...blocks: readonly (readonly string[])[]): string => blocks.map((lines) => `${lines.join("\n")}\n\n`).join("");
/** A tutor's caption file as the browser reads it: one cue, in plain ASCII. */
const FILE = fileOf(["WEBVTT"], ["00:00:01.000 --> 00:00:04.000", "Hello and welcome."]);

type DbSetup = {
  /** canWatchLessonMedia's row; null for a lesson that doesn't exist. */
  readonly watch?: Row | null;
  /** Whether the shared limiter finds the person over the route's limit. */
  readonly limited?: boolean;
  /** getLiveMedia's row; null when the lesson has no playable live video. */
  readonly live?: Row | null;
  /** canManageAsset's row: the live asset's owner and university. */
  readonly owned?: Row | null;
  /** getAsset's row, the whole live asset; null when it went away. */
  readonly asset?: Row | null;
  /** captionFor's row; null when the language has no file. */
  readonly caption?: Row | null;
  /** The asset's caption languages and files, as saveCaption reads them under the lock. */
  readonly held?: readonly Row[];
  /** Answers for statements the caption route doesn't run, such as Translate again's reads (FB-LANGS C3). */
  readonly more?: Answers;
};

const rowsOf = (row: Row | null): readonly Row[] => (row === null ? [] : [row]);

/** The route's statements, each by a substring, with the rows it gets: the lesson's course is the owner's, and a save lists its row. */
function answersFor(db: DbSetup): Answers {
  const { watch = watchRow(), limited = false, live = liveRow(), owned = assetRow(), asset = storedAsset(), caption = captionRow(), held = [], more = [] } = db;
  return [
    [SQL.watch, rowsOf(watch)],
    ["SELECT c.owner_user_id, c.university_id FROM course_lessons", [courseRow()]],
    [SQL.limit, limited ? [] : [{ allowed: true, retry_ms: 0 }]],
    [SQL.retry, [{ retry_ms: 42_000 }]],
    [SQL.live, rowsOf(live)],
    ["SELECT owner_user_id, university_id, deleted_at FROM media_assets", rowsOf(owned)],
    ["SELECT id, university_id, owner_user_id, kind, status", rowsOf(asset)],
    [CAPTION_SQL.find, rowsOf(caption)],
    [CAPTION_SQL.lockAsset, [READY]],
    [CAPTION_SQL.held, held],
    [CAPTION_SQL.save, []],
    ...more,
  ];
}

type World = { readonly client: FakeClient; readonly requests: readonly CapturedRequest[] };

/** Sets up the pool and S3 for one request or more: S3 gives the replies in order, and any request past them fails. */
function setUp(db: DbSetup = {}, replies: readonly CannedResponse[] = []): World {
  const client = poolAnswers(answersFor(db));
  connectTo(client);
  const capture = capturingHandler(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  // clients.ts builds its clients once per settings object, so the settings are read afresh and
  // this world's handler is the one that gets the requests.
  resetMediaSettingsForTests();
  return { client, requests: capture.requests };
}

// Each request names this machine as its host, which the dev guard needs.
const HOST = "localhost:3000";
const ROUTE = `http://${HOST}/api/media/lessons/${LESSON}/captions/en/`;
const context = () => ({ params: Promise.resolve({ lessonId: LESSON, language: "en" }) });
const getCaption = (): Promise<Response> => GET(new Request(ROUTE, { headers: { host: HOST } }), context());
const putCaption = (body: unknown): Promise<Response> => PUT(new Request(ROUTE, {
  method: "PUT", headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify(body),
}), context());
const answerOf = async (response: Response): Promise<readonly unknown[]> =>
  [response.status, response.headers.get("Cache-Control"), await response.json()];

describe("PUT /api/media/lessons/<lessonId>/captions/<language>/: what a caption screen acts on (5.1f)", () => {
  // Each sentence is the server's draft, which no screen shows: a screen picks its own card by the
  // code. The live asset is 600,000 ms long, so a cue at 00:10:00.000 starts at the video's end. A
  // file code that refusal() didn't know would make the route answer 500 here, which ties
  // caption-text.ts's six codes to route-gates.ts's list at run time, as the type-check does.
  it.each<readonly [string, string, () => string]>([
    [
      "caption_not_utf8", "That file isn't UTF-8 text. Save it as UTF-8 and try again.",
      () => fileOf(["WEBVTT"], ["00:00:01.000 --> 00:00:02.000", "Caf" + String.fromCodePoint(0xfffd) + " au lait"]),
    ],
    ["caption_no_cues", "That file has no captions in it. Use a .vtt or .srt subtitle file.", () => "Hello"],
    [
      "caption_none_inside", "None of that file's captions can show during this video. Check the file's times, and that it is for this video.",
      () => fileOf(["WEBVTT"], ["00:10:00.000 --> 00:10:01.000", "At the end"]),
    ],
    [
      "caption_too_many_cues", "That file has more than 20,000 captions. Remove some and try again.",
      () => captionVtt(Array.from({ length: 20_001 }, () => ({ start: 1, end: 2, text: "a" }))),
    ],
    [
      "caption_long_text", "A caption in that file is over 500 characters. Shorten it and try again.",
      () => fileOf(["00:00:01.000 --> 00:00:02.000", "a".repeat(501)]),
    ],
    [
      // 1 MiB and 159 bytes once written: caption-text.test.ts has the arithmetic.
      "caption_too_large", "The captions in that file come to over 1 MiB. Remove some and try again.",
      () => captionVtt(Array.from({ length: 1_955 }, () => ({ start: 1, end: 2, text: "a".repeat(500) }))),
    ],
  ])("answers 400 with the code %s beside the words, with no S3 request and no transaction", async (code, error, textOf) => {
    const { client, requests } = setUp();
    expect(await answerOf(await putCaption({ label: "English", text: textOf() }))).toEqual([400, NO_STORE, { error, code }]);
    expect(requests).toEqual([]);
    expect(statementsOf(client)).not.toContain("BEGIN");
  });

  it("answers the two left-out counts in place of leftOut, each kind under its own name", async () => {
    setUp({ asset: storedAsset({ duration_ms: 10_000 }) }, [PUT_DONE]);
    const text = fileOf(
      ["WEBVTT"], ["00:00:01.000 --> 00:00:04.000", "One"], ["00:00:10.000 --> 00:00:11.000", "At the end"],
      ["00:00:12.000 --> 00:00:13.000", "After the end"], ["00:00:05.000 --> 00:00:05.000", "No length"],
    );
    const response = await putCaption({ label: "English", text });
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toEqual({
      language: "en", label: "English", cueCount: 1, leftOutAfterEnd: 2, leftOutNoLength: 1, revision: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    expect(Object.keys(body as object)).toEqual(["language", "label", "cueCount", "leftOutAfterEnd", "leftOutNoLength", "revision"]);
  });
});

describe("GET /api/media/lessons/<lessonId>/captions/<language>/: the served file's revision (5.1f)", () => {
  // The expected value is hashed here from the row's file and the live render, never read from the route.
  it.each<readonly [string, Who, DbSetup, string]>([
    ["to a lesson's manager", owner, {}, revisionOf(CAPTION_FILE)],
    ["to a learner, the value their track's src carries", learner, {}, revisionOf(CAPTION_FILE)],
    ["for another file", owner, { caption: captionRow({ file_id: fileIdOf(5) }) }, revisionOf(fileIdOf(5))],
    ["for another render", owner, { live: liveRow({ render_id: OTHER_RENDER_ID }) }, revisionOf(CAPTION_FILE, OTHER_RENDER_ID)],
  ])("serves the file with its revision in X-Caption-Revision, built from the file it read and the live render: %s", async (_label, who, db, revision) => {
    signIn(who);
    setUp(db, [fileReply(CAPTION_VTT)]);
    const response = await getCaption();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(CAPTION_VTT);
    expect(response.headers.get("X-Caption-Revision")).toBe(revision);
  });

  // Only the served file carries one: a refusal names no file, so it has no revision to give.
  it.each<readonly [string, Who | null, DbSetup, readonly CannedResponse[], number]>([
    ["no file in that language", owner, { caption: null }, [], 404],
    ["no object at the file's key", owner, {}, [s3ErrorReply(404, "NoSuchKey")], 404],
    ["S3 refusing the read", owner, {}, [s3ErrorReply(403, "AccessDenied")], 502],
    ["the limit reached", owner, { limited: true }, [], 429],
    ["no session", null, {}, [], 401],
  ])("answers no X-Caption-Revision with %s", async (_label, who, db, replies, status) => {
    signIn(who);
    setUp(db, replies);
    const response = await getCaption();
    expect([response.status, response.headers.get("X-Caption-Revision")]).toEqual([status, null]);
  });

  it("the header is the revision the editor's PUT takes: a save that sends it back is saved, and the same value is stale once another file holds the language", async () => {
    setUp({ held: [{ language: "en", file_id: CAPTION_FILE }] }, [fileReply(CAPTION_VTT), PUT_DONE, DELETE_DONE]);
    const revision = (await getCaption()).headers.get("X-Caption-Revision");
    expect(revision).toBe(revisionOf(CAPTION_FILE));
    const editorBody = { label: "English", text: FILE, revision };
    expect((await putCaption(editorBody)).status).toBe(200);
    // Another file holds the language now, as after someone else's save.
    const later = setUp({ caption: captionRow({ file_id: fileIdOf(5) }) });
    expect(await answerOf(await putCaption(editorBody))).toEqual([409, NO_STORE, STALE]);
    expect(later.requests).toEqual([]);
  });
});

describe("GET on an edited video: the file re-timed to its kept parts (5.3c)", () => {
  // The revision is built from the edit's own render, so the player's ?v= changes when it goes live.
  it("answers the re-timed file with the edit render's revision, to a learner", async () => {
    signIn(learner);
    setUp({ live: editedLiveRow({ render_id: OTHER_RENDER_ID }) }, [fileReply(CAPTION_VTT)]);
    const response = await getCaption();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/vtt; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await response.text()).toBe(EDITED_CAPTION_VTT);
    expect(response.headers.get("X-Caption-Revision")).toBe(revisionOf(CAPTION_FILE, OTHER_RENDER_ID));
    expect(response.headers.get("X-Caption-Revision")).toBe("0b7415d67eb0cf4d");
  });

  // The render's kind decides, never the edit column: a transcode's is NULL when inserted, and one
  // that held a list anyway still plays the whole original.
  it("serves a transcode's file as stored, byte for byte, whatever its edit column holds", async () => {
    setUp({ live: liveRow({ render_edit: { kept: EDIT_KEPT } }) }, [fileReply(CAPTION_VTT)]);
    const response = await getCaption();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(CAPTION_VTT);
  });

  it("answers the one 404, with no revision, when every cue is in a cut part, after its one read", async () => {
    const { requests } = setUp({ live: editedLiveRow({ render_edit: { kept: [{ startMs: 8_000, endMs: 600_000 }] } }) }, [fileReply(CAPTION_VTT)]);
    const response = await getCaption();
    expect(response.headers.get("X-Caption-Revision")).toBeNull();
    expect(await answerOf(response)).toEqual([404, NO_STORE, NO_CAPTIONS]);
    expect(requests.map((request) => request.method)).toEqual(["GET"]);
  });

  // A damaged list costs the captions, never the video: getLiveMedia reads it as no kept spans and
  // logs the refusal by the error's name alone, so the GET answers the one 404 and reads nothing.
  it("a damaged stored cut list answers the one 404, reads no file and logs only the error's name", async () => {
    const { requests } = setUp({ live: liveRow({ render_kind: "edit", render_edit: { kept: [] } }) });
    const response = await getCaption();
    expect(response.headers.get("X-Caption-Revision")).toBeNull();
    expect(await answerOf(response)).toEqual([404, NO_STORE, NO_CAPTIONS]);
    const lines = output.lines();
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([{ event: "media_cut_list_refused", error: "TypeError" }]);
    expect(lines.join("\n")).not.toMatch(/render_edit|kept/);
    expect(requests).toEqual([]);
  });

  // PUT answers the edit 409 before its revision check, so the GET's revision opens no way to save.
  it("an editor sending back the re-timed file's revision is refused as an edited video, and nothing is put", async () => {
    setUp({ live: editedLiveRow() }, [fileReply(CAPTION_VTT)]);
    const revision = (await getCaption()).headers.get("X-Caption-Revision");
    expect(revision).toBe(revisionOf(CAPTION_FILE));
    const later = setUp({ live: editedLiveRow() });
    expect(await answerOf(await putCaption({ label: "English", text: FILE, revision }))).toEqual([409, NO_STORE, EDITED]);
    expect(later.requests).toEqual([]);
  });

  // A learner's track carries its session's render in ?v= (the revision), and the session stays on that render until it
  // renews, up to 15 minutes, while this GET re-times to whatever is live. So while an edit is live, a track whose ?v= is
  // another render's gets the one 404 before any read, and no file timed for one render shows over another (review R1).
  const getWith = (v: string): Promise<Response> => GET(new Request(`${ROUTE}?v=${v}`, { headers: { host: HOST } }), context());

  it.each<readonly [string, string]>([
    ["the original's, from a session opened before the edit went live", revisionOf(CAPTION_FILE, RENDER_ID)],
    ["one that names no render", "0000000000000000"],
  ])("while an edit is live, a track whose ?v= is another render's gets the one 404 and reads no file: %s", async (_label, v) => {
    signIn(learner);
    const { requests } = setUp({ live: editedLiveRow({ render_id: OTHER_RENDER_ID }) }, [fileReply(CAPTION_VTT)]);
    const response = await getWith(v);
    expect(response.headers.get("X-Caption-Revision")).toBeNull();
    expect(await answerOf(response)).toEqual([404, NO_STORE, NO_CAPTIONS]);
    expect(requests).toEqual([]);
  });

  it("while an edit is live, a track whose ?v= is the edit's own gets the re-timed file", async () => {
    signIn(learner);
    setUp({ live: editedLiveRow({ render_id: OTHER_RENDER_ID }) }, [fileReply(CAPTION_VTT)]);
    const response = await getWith(revisionOf(CAPTION_FILE, OTHER_RENDER_ID));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(EDITED_CAPTION_VTT);
  });

  // A tutor's save on a transcode changes the file, never the video's times, so a session from before the save keeps
  // getting the file as it is now (a refusal there would cost correct captions until the renewal).
  it("on a transcode, a track whose ?v= is from before a tutor's save still gets the file as it is now", async () => {
    signIn(learner);
    setUp({ caption: captionRow({ file_id: fileIdOf(5) }) }, [fileReply(CAPTION_VTT)]);
    const response = await getWith(revisionOf(CAPTION_FILE));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(CAPTION_VTT);
    expect(response.headers.get("X-Caption-Revision")).toBe(revisionOf(fileIdOf(5)));
  });
});

describe("Translate again takes the revision the caption GET answers (FB-LANGS C3, design 7.2)", () => {
  // Spanish a translation made from English's first file, and English saved again since, so the Spanish row is stale; a
  // Translate again of it is running, so a press whose revision passes is refused only as active, before any S3 read.
  const SPANISH = captionRow({ language: "es", label: `Espa${String.fromCodePoint(0xf1)}ol`, file_id: SPANISH_FILE, source: "transcribe" });
  const RUNNING = translationRow({
    source_file_id: NEWER_SOURCE, replaces_file_id: SPANISH_FILE, status: "starting", file_id: null, sent_chars: 0, started_by: owner.userId,
  });
  const MORE: Answers = [
    [CAPTION_SETTINGS_SQL.find, [settingsRow({ due: [] })]],
    [CAPTION_SQL.list, [captionRow({ file_id: NEWER_SOURCE }), SPANISH]],
    [CAPTION_LINEAGE_SQL.marks, [{ language: "es", source_language: "en", source_file_id: SOURCE_FILE, file_id: SPANISH_FILE, saved_file_id: null }]],
    [CAPTION_TRANSLATION_SQL.latest, [{ ...RUNNING, attempts_today: 1 }]],
    [CAPTION_TRANSLATION_SQL.fromSource, [RUNNING]],
  ];
  const SPANISH_ROUTE = `http://${HOST}/api/media/lessons/${LESSON}/captions/es/`;
  const spanish = () => ({ params: Promise.resolve({ lessonId: LESSON, language: "es" }) });
  const translateAgain = (revision: string | null): Promise<Response> => TRANSLATE(new Request(`${SPANISH_ROUTE}translate/`, {
    method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify({ revision }),
  }), spanish());

  it("passes the revision check with the X-Caption-Revision value, and answers stale for another render's", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: "on" });
    setUp({ caption: SPANISH, more: MORE }, [fileReply(CAPTION_VTT)]);
    const revision = (await GET(new Request(SPANISH_ROUTE, { headers: { host: HOST } }), spanish())).headers.get("X-Caption-Revision");
    expect(revision).toBe(revisionOf(SPANISH_FILE));
    const later = setUp({ caption: SPANISH, more: MORE });
    expect(await answerOf(await translateAgain(revision))).toEqual([409, NO_STORE, { error: "These captions are being translated.", code: "translation_active" }]);
    expect(await answerOf(await translateAgain(revisionOf(SPANISH_FILE, OTHER_RENDER_ID)))).toEqual([
      409, NO_STORE, { error: "These captions were changed somewhere else. Reload them, then try again.", code: "stale" },
    ]);
    expect(later.requests).toEqual([]);
  });
});
