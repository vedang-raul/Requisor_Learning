// The caption route, /api/media/lessons/<lessonId>/captions/<language>/ (plan task 5.1c): GET serves
// one caption track of the lesson's live video itself, as text/vtt, to whoever may watch the lesson;
// PUT saves a tutor's .vtt or .srt file, cleaned, as the language's track, and DELETE removes it, for
// the lesson's managers who may also manage the video. The checks run in order: the dev guard, the
// session, the lesson id, the language, the settings, the captions switch, who may watch or manage
// the lesson and the rate limit, then the live video. The caption editor's PUT also sends the
// revision it read, and a save made since answers 409 stale (task 5.2s). Statements and S3 requests
// go on one timeline, as fixtures/reconcile.ts builds it, so a test can check that a save puts its
// object before the transaction and deletes the one it replaced only after the commit. Each test
// states the S3 requests it expects. The real clients.ts gets made-up credentials and a stand-in
// HTTP handler, so nothing can reach AWS (rule 14).
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { createHash } from "node:crypto";
import type { StaticCredentials } from "@/lib/media/client-options";
import { isUuid } from "@/lib/media/keys";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { DELETE, GET, PUT, runtime } from "@/app/api/media/lessons/[lessonId]/captions/[language]/route";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { DRAFT, assetRow, colleague, courseRow, learner, owner, uniAdmin, watchRow } from "./fixtures/authorization";
import { CAPTION_FILE, CAPTION_SQL, CAPTION_VTT, EDITED_CAPTION_VTT, OLD_CAPTION_FILE, captionRow, fileIdOf } from "./fixtures/captions";
import { ASSET_ID, RENDER_ID } from "./fixtures/hls-playlists";
import { EDIT_RENDER_ID, LESSON, SQL, captureConsole, editedLiveRow, liveRow, signIn, useRouteEnvironment } from "./fixtures/playback";
import {
  CREATED, UNI, UPDATED, callWith, fakeClient, fold, poolConnect, poolQuery, resetPool, type Answers, type FakeClient, type Row,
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
const output = captureConsole();

// Every S3 handler a test made, with the number of replies it was given: each must get exactly
// that many requests, so no test sends one more or one fewer S3 request than it states. A failed
// delete after the answer is only logged, so without this an extra one could pass unseen.
let handlers: { readonly requests: readonly CapturedRequest[]; readonly expected: number }[] = [];

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(learner);
  // No replies until a test sets up its own, so a request in a test that expects none is caught.
  const capture = capturingHandler();
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  handlers = [{ requests: capture.requests, expected: 0 }];
});

afterEach(() => {
  expect(handlers.map(({ requests }) => requests.length)).toEqual(handlers.map(({ expected }) => expected));
});

const NO_STORE = "private, no-store";
// The account in the test settings' KMS key ARN, which s3Sender names as every bucket's owner.
const ACCOUNT = "111122223333";
const NO_CAPTIONS = { error: "No captions are available for this lesson." };
const UNAVAILABLE = { error: "Lecture video is not available right now." };
const NO_SUCH_LESSON = { error: "No such lesson." };
const NOT_THE_UPLOADER = { error: "Only the video's uploader or a university admin can change its captions.", code: "caption_not_uploader" };
const NOT_READY = { error: "Captions can be added once the lesson's video is ready.", code: "wrong_state" };
const NOTHING_TO_REMOVE = { error: "The lesson has no ready video to remove captions from.", code: "wrong_state" };
const EDITED = { error: "Captions can't be added to an edited video yet.", code: "caption_edited_video" };
const TOO_MANY = { error: "A video can have captions in at most 10 languages.", code: "caption_too_many_languages" };
const OFF = { error: "Captions are switched off.", code: "captions_off" };
// Both bodies the PUT takes: the upload area's, and the caption editor's with its revision (task 5.2s).
const NOT_A_CAPTION_BODY = { error: "The request must be a JSON object with exactly a label and a text, or a label, a text and a revision." };
const BAD_NAME = { error: "The captions' name must be 1 to 40 characters.", code: "caption_bad_name" };
const NO_CUES = { error: "That file has no captions in it. Use a .vtt or .srt subtitle file.", code: "caption_no_cues" };
const STALE = { error: "These captions were changed somewhere else. Reload them, then make your changes again.", code: "stale" };

/** A tutor's .srt file as the browser reads it: CRLF line ends, and a character outside ASCII. */
const SRT = "1\r\n00:00:01,000 --> 00:00:04,000\r\nHello and welcome.\r\n\r\n2\r\n00:00:04,500 --> 00:00:07,250\r\nToday: caf\u00e9 au lait.\r\n";
/** What the cleaning makes of SRT: WebVTT as captionVtt writes it, its cues numbered. */
const SAVED_VTT = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\nHello and welcome.\n\n2\n00:00:04.500 --> 00:00:07.250\nToday: caf\u00e9 au lait.\n";
const FILE_BODY = Object.freeze({ label: "English", text: SRT });
/** The asset's row as saveCaption and removeCaption lock it: ready and not deleted. */
const READY: Row = Object.freeze({ status: "ready", deleted_at: null });

/** The live asset as getAsset reads it: ready on its first transcode, 10 minutes long. */
const storedAsset = (changes: Row = {}): Row => ({
  id: ASSET_ID, university_id: UNI, owner_user_id: owner.userId, kind: "video", status: "ready",
  source_key: `dev-test/assets/${ASSET_ID}/source.webm`, container: "webm", source: "recording", file_name: "take 1.webm",
  source_bytes: "52428800", duration_ms: 600_000, upload_id: null, current_render_id: RENDER_ID, created_at: CREATED, updated_at: UPDATED,
  deleted_at: null, ...changes,
});

/** S3's answers: a PutObject's, a DeleteObject's, and a refusal. */
const PUT_DONE: CannedResponse = { status: 200, headers: { etag: '"4d5a2f0b9c1e7a3b6d8f0e2c4a6b8d0f"' } };
const DELETE_DONE: CannedResponse = { status: 204 };
const ACCESS_DENIED: CannedResponse = s3ErrorReply(403, "AccessDenied");

/** A ranged GetObject's 206 reply holding the file, with its length as given (the file's own unless a test says). */
function fileReply(text: string | Uint8Array, size = typeof text === "string" ? Buffer.byteLength(text) : text.byteLength): CannedResponse {
  return { status: 206, headers: { "content-length": String(size), "content-range": `bytes 0-${size - 1}/${size}` }, body: text };
}

/** A substring of each statement the route runs, under the name its timeline step takes. */
const STATEMENTS = Object.freeze({
  watch: SQL.watch,
  manageLesson: "SELECT c.owner_user_id, c.university_id FROM course_lessons",
  limit: SQL.limit,
  retry: SQL.retry,
  live: SQL.live,
  manageAsset: "SELECT owner_user_id, university_id, deleted_at FROM media_assets",
  asset: "SELECT id, university_id, owner_user_id, kind, status",
  find: CAPTION_SQL.find,
  lock: CAPTION_SQL.lockAsset,
  held: CAPTION_SQL.held,
  save: CAPTION_SQL.save,
  remove: CAPTION_SQL.remove,
});

type DbSetup = {
  /** canWatchLessonMedia's row; null for a lesson that doesn't exist. */
  readonly watch?: Row | null;
  /** canManageLessonMedia's row, the lesson's course; null for a lesson in no course. */
  readonly course?: Row | null;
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
  /** The asset's row under saveCaption's and removeCaption's lock. */
  readonly locked?: Row;
  /** The asset's caption languages and files, as saveCaption reads them under the lock. */
  readonly held?: readonly Row[];
  /** The INSERT's answer: no rows, or an error it throws. */
  readonly save?: readonly Row[] | Error;
  /** removeCaption's RETURNING row; null when the language had no file. */
  readonly removed?: Row | null;
};

const rowsOf = (row: Row | null): readonly Row[] => (row === null ? [] : [row]);

function answersFor(db: DbSetup): Answers {
  const { watch = watchRow(), course = courseRow(), limited = false, live = liveRow(), owned = assetRow(), asset = storedAsset() } = db;
  const { caption = captionRow(), locked = READY, held = [], save = [], removed = { file_id: CAPTION_FILE } } = db;
  return [
    [STATEMENTS.watch, rowsOf(watch)],
    [STATEMENTS.manageLesson, rowsOf(course)],
    [STATEMENTS.limit, limited ? [] : [{ allowed: true, retry_ms: 0 }]],
    [STATEMENTS.retry, [{ retry_ms: 42_000 }]],
    [STATEMENTS.live, rowsOf(live)],
    [STATEMENTS.manageAsset, rowsOf(owned)],
    [STATEMENTS.asset, rowsOf(asset)],
    [STATEMENTS.find, rowsOf(caption)],
    [STATEMENTS.lock, [locked]],
    [STATEMENTS.held, held],
    [STATEMENTS.save, save],
    [STATEMENTS.remove, rowsOf(removed)],
  ];
}

type World = { readonly client: FakeClient; readonly timeline: readonly string[]; readonly requests: readonly CapturedRequest[] };
type Handle = CapturingHandler["handler"]["handle"];

// One timeline step per S3 request: the method, the bucket and the key.
const labelOf = (request: Parameters<Handle>[0]): string => `s3:${request.method} ${request.hostname.split(".")[0]} ${request.path.slice(1)}`;
const decoded = (body: unknown): unknown => (body instanceof Uint8Array ? new TextDecoder().decode(body) : body);

/** Sets up the pool and S3 for one request or more: the statements and the requests on one timeline. */
function setUp(db: DbSetup = {}, replies: readonly CannedResponse[] = []): World {
  const timeline: string[] = [];
  const client = fakeClient(answersFor(db));
  const query = async (sql: string, params?: readonly unknown[]) => {
    timeline.push(fold(sql));
    return client.query(sql, params);
  };
  poolQuery.mockImplementation(query);
  poolConnect.mockResolvedValue({ query, release: client.release });
  const capture = capturingHandler(...replies);
  const handle: Handle = async (request) => {
    timeline.push(labelOf(request));
    return capture.handler.handle({ ...request, body: decoded(request.body) });
  };
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: { handle } };
  handlers.push({ requests: capture.requests, expected: replies.length });
  // clients.ts builds its clients once per settings object, so the settings are read afresh and
  // this world's handler is the one that gets the requests.
  resetMediaSettingsForTests();
  return { client, timeline, requests: capture.requests };
}

const NAMED: readonly (readonly [string, string])[] = Object.entries(STATEMENTS);
/** The timeline with each statement named by the key it holds; BEGIN, COMMIT, ROLLBACK and S3 requests as they are. */
const steps = (world: World): readonly string[] => world.timeline.map((step) => NAMED.find(([, key]) => step.includes(key))?.[0] ?? step);

type Target = { readonly lessonId?: string; readonly language?: string; readonly host?: string; readonly type?: string };
const ORIGIN = "http://localhost:3000";
const routeOf = ({ lessonId = LESSON, language = "en" }: Target): string => `${ORIGIN}/api/media/lessons/${lessonId}/captions/${language}/`;
const contextOf = ({ lessonId = LESSON, language = "en" }: Target) => ({ params: Promise.resolve({ lessonId, language }) });
const hostOf = (target: Target): string => target.host ?? "localhost:3000";

const getCaption = (target: Target = {}): Promise<Response> =>
  GET(new Request(`${routeOf(target)}?v=485a6aa404ad2be0`, { headers: { host: hostOf(target) } }), contextOf(target));
/** A PUT with a JSON body, or text sent as it is. */
const putRequest = (body: unknown = FILE_BODY, target: Target = {}): Request => new Request(routeOf(target), {
  method: "PUT", headers: { host: hostOf(target), "content-type": target.type ?? "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const putCaption = (body?: unknown, target: Target = {}): Promise<Response> => PUT(putRequest(body, target), contextOf(target));
const deleteCaption = (target: Target = {}): Promise<Response> =>
  DELETE(new Request(routeOf(target), { method: "DELETE", headers: { host: hostOf(target) } }), contextOf(target));

const answerOf = async (response: Response): Promise<readonly unknown[]> =>
  [response.status, response.headers.get("Cache-Control"), await response.json()];
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const accountKey = (userId: number): string => createHash("sha256").update(String(userId)).digest("hex");
const keyOf = (fileId: string): string => `dev-test/assets/${ASSET_ID}/captions/${fileId}.vtt`;
/** captionVersion's value, computed here: the first 16 hex characters of SHA-256 over media-caption:<file>:<render>. */
const revisionOf = (fileId: string, renderId: string = RENDER_ID): string =>
  createHash("sha256").update(`media-caption:${fileId}:${renderId}`, "utf8").digest("hex").slice(0, 16);
const NEW_KEY = new RegExp(`^/dev-test/assets/${ASSET_ID}/captions/([0-9a-f-]{36})\\.vtt$`);
/** The file id in each PutObject's key: the route makes the id itself. */
const putIds = (world: World): readonly string[] =>
  world.requests.filter((request) => request.method === "PUT").map((request) => NEW_KEY.exec(request.path)?.[1] ?? "no caption key");
/** A body of exactly the given bytes: the label, and a text of "x" that holds no cue. */
const padded = (bytes: number): string => {
  const shell = JSON.stringify({ label: "English", text: "" });
  return JSON.stringify({ label: "English", text: "x".repeat(bytes - shell.length) });
};

it("runs on Node", () => {
  expect(runtime).toBe("nodejs");
});

describe("GET /api/media/lessons/<lessonId>/captions/<language>/", () => {
  it("serves the file as text/vtt that no cache keeps, read with one ranged GET on the delivery bucket", async () => {
    const world = setUp({}, [fileReply(CAPTION_VTT)]);
    const response = await getCaption();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/vtt; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await response.text()).toBe(CAPTION_VTT);
    expect(steps(world)).toEqual(["watch", "limit", "live", "find", `s3:GET test-delivery ${keyOf(CAPTION_FILE)}`]);
    expect(callWith(world.client, STATEMENTS.find).params).toEqual([ASSET_ID, "en"]);
    expect(world.requests[0].headers).toMatchObject({ range: "bytes=0-1048576", "x-amz-expected-bucket-owner": ACCOUNT });
    expect(output.lines()).toEqual([]);
  });

  it("serves a lesson's manager on a draft, as the session does", async () => {
    signIn(owner);
    setUp({ watch: watchRow(DRAFT) }, [fileReply(CAPTION_VTT)]);
    expect((await getCaption()).status).toBe(200);
  });

  // Only off hides captions: auto serves the files as upload does, automatic captions among them.
  it("serves the file under auto as under upload", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto" });
    setUp({}, [fileReply(CAPTION_VTT)]);
    const response = await getCaption();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(CAPTION_VTT);
  });

  it("serves an edited video's file re-timed to its kept parts, after the same one GET", async () => {
    const world = setUp({ live: editedLiveRow() }, [fileReply(CAPTION_VTT)]);
    const response = await getCaption();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/vtt; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await response.text()).toBe(EDITED_CAPTION_VTT);
    expect(steps(world)).toEqual(["watch", "limit", "live", "find", `s3:GET test-delivery ${keyOf(CAPTION_FILE)}`]);
    expect(output.lines()).toEqual([]);
  });

  // The same words for every 404, so none tells a learner why.
  it.each<readonly [string, DbSetup, Target, () => void, readonly string[]]>([
    ["a language in another case", {}, { language: "en-us" }, () => undefined, []],
    ["captions switched off", {}, {}, () => useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" }), []],
    ["a learner on a draft lesson", { watch: watchRow(DRAFT) }, {}, () => undefined, ["watch"]],
    ["no live video", { live: null }, {}, () => undefined, ["watch", "limit", "live"]],
    ["no file in that language", { caption: null }, {}, () => undefined, ["watch", "limit", "live", "find"]],
  ])("answers the one 404 for %s, with no S3 request", async (_label, db, target, before, ran) => {
    const world = setUp(db);
    before();
    expect(await answerOf(await getCaption(target))).toEqual([404, NO_STORE, NO_CAPTIONS]);
    expect(steps(world)).toEqual(ran);
    expect(world.requests).toEqual([]);
  });

  it("answers the one 404 when the bucket has no object at the file's key, and logs only that", async () => {
    const world = setUp({}, [s3ErrorReply(404, "NoSuchKey")]);
    expect(await answerOf(await getCaption())).toEqual([404, NO_STORE, NO_CAPTIONS]);
    expect(world.requests).toHaveLength(1);
    expect(logged()).toEqual([{ event: "media_caption_file_missing", route: "caption_read" }]);
    expect(output.lines().join("\n")).not.toMatch(new RegExp(`${ASSET_ID}|${CAPTION_FILE}|captions/|dev-test`));
  });

  it("answers requireAccess's 401 without a session, with no Cache-Control, before any statement", async () => {
    signIn(null);
    const response = await getCaption();
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([401, null]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("limits each person to 60 reads a minute, in its own scope, with the app's 429 and no Cache-Control", async () => {
    const world = setUp({ limited: true });
    const response = await getCaption();
    expect([response.status, response.headers.get("Retry-After"), response.headers.get("Cache-Control")]).toEqual([429, "42", null]);
    expect(callWith(world.client, STATEMENTS.limit).params).toEqual(["media:captions", accountKey(learner.userId), 60, 60_000]);
    expect(steps(world)).toEqual(["watch", "limit", "retry"]);
  });

  it.each<readonly [string, CannedResponse, string, number | null]>([
    ["S3 refuses the read", ACCESS_DENIED, "AccessDenied", 403],
    ["S3's reply has no length", { status: 206, body: CAPTION_VTT }, "S3ReplyError", null],
  ])("answers a generic 502 when %s, logging the error's name and S3's status alone", async (_label, reply, error, httpStatus) => {
    setUp({}, [reply]);
    expect(await answerOf(await getCaption())).toEqual([502, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "caption_read", error, httpStatus }]);
  });

  it.each<readonly [string, CannedResponse]>([
    ["over 1 MiB", fileReply("WEBVTT\n", 1024 * 1024 + 1)],
    ["not UTF-8", fileReply(new Uint8Array([0x57, 0xff, 0x0a]))],
    ["empty, which S3 answers with InvalidRange", s3ErrorReply(416, "InvalidRange")],
  ])("answers the generic 500 when the stored file is %s, a fault in the bucket", async (_label, reply) => {
    setUp({}, [reply]);
    expect(await answerOf(await getCaption())).toEqual([500, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "caption_read", error: "DeliveryTextError" }]);
  });

  it("answers 503 when the pipeline is off, and 503 to a request the dev guard refuses, before reading the session", async () => {
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect(await answerOf(await getCaption())).toEqual([503, NO_STORE, { error: "Lecture video is switched off." }]);
    const guarded = await getCaption({ host: "evil.example:3000" });
    expect([guarded.status, guarded.headers.get("Cache-Control")]).toEqual([503, NO_STORE]);
    expect(getServerSession).toHaveBeenCalledTimes(1);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 400 to a lesson id that isn't one, before any statement", async () => {
    expect(await answerOf(await getCaption({ lessonId: "a/b" }))).toEqual([400, NO_STORE, { error: "Invalid lesson id." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

type Write = (target?: Target) => Promise<Response>;
const WRITES: readonly (readonly [string, Write, Readonly<Record<string, unknown>>, string])[] = [
  ["PUT", (target = {}) => putCaption(FILE_BODY, target), NOT_READY, "caption_save"],
  ["DELETE", (target = {}) => deleteCaption(target), NOTHING_TO_REMOVE, "caption_delete"],
];

describe.each(WRITES)("%s /api/media/lessons/<lessonId>/captions/<language>/: the checks before the work", (_method, write, notReady, route) => {
  beforeEach(() => signIn(owner));

  it("answers a generic 500 to a database fault, logging the route and the error's name alone", async () => {
    setUp();
    poolQuery.mockRejectedValue(new Error("connection to db.internal.example failed for user app"));
    expect(await answerOf(await write())).toEqual([500, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual([{ event: "media_route_failed", route, error: "Error" }]);
    expect(output.lines().join("\n")).not.toContain("db.internal");
  });

  it("answers 503 to a request the dev guard refuses, before reading the session", async () => {
    const response = await write({ host: "evil.example:3000" });
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([503, NO_STORE]);
    expect(getServerSession).not.toHaveBeenCalled();
  });

  it("answers requireAccess's 401 without a session and its 403 to a learner, neither with Cache-Control, before any statement", async () => {
    signIn(null);
    const signedOut = await write();
    signIn(learner);
    const learnerAnswer = await write();
    const answers = [signedOut, learnerAnswer].map((response) => [response.status, response.headers.get("Cache-Control")]);
    expect(answers).toEqual([[401, null], [403, null]]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Target, Readonly<Record<string, unknown>>]>([
    ["a lesson id", { lessonId: "a/b" }, { error: "Invalid lesson id." }],
    ["a language", { language: "EN" }, { error: "Invalid language." }],
    ["a language in another case", { language: "en-us" }, { error: "Invalid language." }],
  ])("answers 400 to %s that isn't one, before any statement", async (_label, target, body) => {
    expect(await answerOf(await write(target))).toEqual([400, NO_STORE, body]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 503 when the pipeline is off, before any statement", async () => {
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect(await answerOf(await write())).toEqual([503, NO_STORE, { error: "Lecture video is switched off." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 503 while captions are off, before any statement", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" });
    expect(await answerOf(await write())).toEqual([503, NO_STORE, OFF]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 404 to a tutor who doesn't manage the lesson", async () => {
    signIn(colleague);
    const world = setUp();
    expect(await answerOf(await write())).toEqual([404, NO_STORE, NO_SUCH_LESSON]);
    expect(steps(world)).toEqual(["manageLesson"]);
  });

  // A course's owner manages its lessons, but only the video's uploader, an admin of its university
  // or a super admin may change its captions (ARCHITECTURE.md 9.4).
  it("answers 403 to the course's owner when someone else uploaded the video, with no S3 request", async () => {
    signIn(colleague);
    const world = setUp({ course: courseRow({ owner_user_id: colleague.userId }) });
    expect(await answerOf(await write())).toEqual([403, NO_STORE, NOT_THE_UPLOADER]);
    expect(steps(world)).toEqual(["manageLesson", "limit", "live", "manageAsset"]);
    expect(world.requests).toEqual([]);
  });

  it("answers 409 wrong_state, with no S3 request, when no video is live", async () => {
    const world = setUp({ live: null });
    expect(await answerOf(await write())).toEqual([409, NO_STORE, notReady]);
    expect(steps(world)).toEqual(["manageLesson", "limit", "live"]);
    expect(world.requests).toEqual([]);
  });

  it("limits each person to 10 caption writes a minute, in the scope PUT and DELETE share, with the app's 429", async () => {
    const world = setUp({ limited: true });
    const response = await write();
    expect([response.status, response.headers.get("Retry-After"), response.headers.get("Cache-Control")]).toEqual([429, "42", null]);
    expect(callWith(world.client, STATEMENTS.limit).params).toEqual(["media:caption-write", accountKey(owner.userId), 10, 60_000]);
    expect(steps(world)).toEqual(["manageLesson", "limit", "retry"]);
  });
});

describe("PUT /api/media/lessons/<lessonId>/captions/<language>/", () => {
  beforeEach(() => signIn(owner));

  it("puts the cleaned file, then lists it in one transaction, then deletes the file it replaced once that has committed", async () => {
    const world = setUp({ held: [{ language: "en", file_id: OLD_CAPTION_FILE }, { language: "fr", file_id: fileIdOf(1) }] }, [PUT_DONE, DELETE_DONE]);
    const response = await putCaption();
    const [fileId] = putIds(world);
    // The new file's revision, as the status read lists it, so an editor's next save names this file (task 5.2s).
    expect(await answerOf(response)).toEqual([200, NO_STORE, { language: "en", label: "English", cueCount: 2, leftOutAfterEnd: 0, leftOutNoLength: 0, revision: revisionOf(fileId) }]);
    // No revision sent, so no read of the language's file: the upload area's Replace overwrites on purpose.
    expect(steps(world)).toEqual([
      "manageLesson", "limit", "live", "manageAsset", "asset", `s3:PUT test-delivery ${keyOf(fileId)}`,
      "BEGIN", "lock", "held", "save", "COMMIT", `s3:DELETE test-delivery ${keyOf(OLD_CAPTION_FILE)}`,
    ]);
    const [put, deleted] = world.requests;
    expect(put.body).toBe(SAVED_VTT);
    expect(put.headers).toMatchObject({ "content-type": "text/vtt; charset=utf-8", "x-amz-expected-bucket-owner": ACCOUNT });
    expect(deleted.headers["x-amz-expected-bucket-owner"]).toBe(ACCOUNT);
    // The uploader check and the bound read the live asset by its own id, never its render's.
    expect(callWith(world.client, STATEMENTS.manageAsset).params).toEqual([ASSET_ID]);
    expect(callWith(world.client, STATEMENTS.asset).params).toEqual([ASSET_ID]);
    expect(callWith(world.client, STATEMENTS.save).params).toEqual([ASSET_ID, "en", "English", "upload", fileId, 2, owner.userId]);
    expect(output.lines()).toEqual([]);
  });

  // Not even tried: a delete with no file id would fail before S3 and only be logged.
  it("deletes nothing after a first save", async () => {
    const world = setUp({}, [PUT_DONE]);
    expect((await putCaption()).status).toBe(200);
    expect(steps(world).slice(-5)).toEqual(["BEGIN", "lock", "held", "save", "COMMIT"]);
    expect(world.requests.map((request) => request.method)).toEqual(["PUT"]);
    expect(output.lines()).toEqual([]);
  });

  // The id is the caption's revision: made here for every request, never read from the body, and
  // never answered, so a retried request can't reuse one. Its hash with the render is answered.
  it("makes the file's id itself, a new one for every request, and answers only its revision", async () => {
    const world = setUp({}, [PUT_DONE, PUT_DONE]);
    const answers = [await (await putCaption()).text(), await (await putCaption()).text()];
    const ids = putIds(world);
    expect(ids.filter(isUuid)).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(world.client.calls.filter((call) => call.sql.includes(STATEMENTS.save)).map((call) => call.params[4])).toEqual(ids);
    expect(answers.join("\n")).not.toMatch(new RegExp(ids.join("|")));
    // Two saves of one language, two files, so two revisions (task 5.2s).
    expect(answers.map((text) => (JSON.parse(text) as { readonly revision?: unknown }).revision)).toEqual(ids.map((id) => revisionOf(id)));
  });

  it("lets a university admin save the captions of a video someone else uploaded", async () => {
    signIn(uniAdmin);
    const world = setUp({}, [PUT_DONE]);
    expect((await putCaption()).status).toBe(200);
    expect(callWith(world.client, STATEMENTS.save).params[6]).toBe(uniAdmin.userId);
  });

  it("saves the name as it was cleaned: whitespace folded and the ends trimmed", async () => {
    const world = setUp({}, [PUT_DONE]);
    const response = await putCaption({ label: "  English \t (UK)  ", text: SRT });
    expect(await response.json()).toMatchObject({ label: "English (UK)" });
    expect(callWith(world.client, STATEMENTS.save).params[2]).toBe("English (UK)");
  });

  it("saves under auto as under upload", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto" });
    setUp({}, [PUT_DONE]);
    expect((await putCaption()).status).toBe(200);
  });

  it("answers 404 to a tutor who doesn't manage the lesson without reading even a 3 MiB body", async () => {
    signIn(colleague);
    const world = setUp();
    const request = putRequest(padded(3 * 1024 * 1024));
    expect(await answerOf(await PUT(request, contextOf({})))).toEqual([404, NO_STORE, NO_SUCH_LESSON]);
    expect(request.bodyUsed).toBe(false);
    expect(steps(world)).toEqual(["manageLesson"]);
  });

  it("answers the app's 429 before reading the body", async () => {
    setUp({ limited: true });
    const request = putRequest();
    expect((await PUT(request, contextOf({}))).status).toBe(429);
    expect(request.bodyUsed).toBe(false);
  });

  it("refuses an edited video with 409 once canManageAsset passes, before the bound, the put and any transaction", async () => {
    const world = setUp({ live: editedLiveRow() });
    expect(await answerOf(await putCaption())).toEqual([409, NO_STORE, EDITED]);
    expect(steps(world)).toEqual(["manageLesson", "limit", "live", "manageAsset"]);
    expect(world.requests).toEqual([]);
  });

  it("answers 403, not 409, to a course owner who didn't upload an edited video", async () => {
    signIn(colleague);
    setUp({ course: courseRow({ owner_user_id: colleague.userId }), live: editedLiveRow() });
    expect(await answerOf(await putCaption())).toEqual([403, NO_STORE, NOT_THE_UPLOADER]);
  });

  it("answers 409 wrong_state, with no S3 request, when the live asset has gone by the time it is read", async () => {
    const world = setUp({ asset: null });
    expect(await answerOf(await putCaption())).toEqual([409, NO_STORE, NOT_READY]);
    expect(world.requests).toEqual([]);
  });

  // Every go-live writes its render's length over duration_ms, an edit's too (go-live.ts), so the
  // length is the original's only while the asset is still on the render getLiveMedia found, a
  // first transcode. An edit that went live between the two reads would cut the file at its length.
  it("answers 409 wrong_state, with no S3 request, when another render went live after the live video was read", async () => {
    const world = setUp({ asset: storedAsset({ current_render_id: EDIT_RENDER_ID, duration_ms: 4_000 }) });
    expect(await answerOf(await putCaption())).toEqual([409, NO_STORE, NOT_READY]);
    expect(steps(world)).toEqual(["manageLesson", "limit", "live", "manageAsset", "asset"]);
    expect(world.requests).toEqual([]);
  });

  it("reads a body of exactly 2 MiB, and answers 413 to one byte more, before reading the live video", async () => {
    const world = setUp();
    expect(await answerOf(await putCaption(padded(2 * 1024 * 1024)))).toEqual([400, NO_STORE, NO_CUES]);
    expect(steps(world)).toEqual(["manageLesson", "limit", "live", "manageAsset", "asset"]);
    const over = setUp();
    expect(await answerOf(await putCaption(padded(2 * 1024 * 1024 + 1)))).toEqual([413, NO_STORE, { error: "The request is too large." }]);
    expect(steps(over)).toEqual(["manageLesson", "limit"]);
  });

  it("answers 400 to a body that isn't sent as JSON, without reading it", async () => {
    setUp();
    const request = putRequest(JSON.stringify(FILE_BODY), { type: "text/plain" });
    expect(await answerOf(await PUT(request, contextOf({})))).toEqual([400, NO_STORE, { error: "The request must be JSON." }]);
    expect(request.bodyUsed).toBe(false);
  });

  it.each<readonly [string, unknown]>([
    ["no text", { label: "English" }],
    ["no label", { text: SRT }],
    ["a third key, such as a file id", { label: "English", text: SRT, fileId: CAPTION_FILE }],
    ["a label that isn't text", { label: 5, text: SRT }],
    ["a text that isn't text", { label: "English", text: ["WEBVTT"] }],
    ["a list", [FILE_BODY]],
    ["null", null],
  ])("answers 400 to a body with %s, before reading the live video", async (_label, body) => {
    const world = setUp();
    expect(await answerOf(await putCaption(body))).toEqual([400, NO_STORE, NOT_A_CAPTION_BODY]);
    expect(steps(world)).toEqual(["manageLesson", "limit"]);
  });

  it.each([["empty", ""], ["spaces", "  \t "], ["unseen characters alone", "\u200b\u202e"], ["41 characters", "x".repeat(41)]])(
    "answers 400 to a name that is %s, before reading the live video",
    async (_label, label) => {
      const world = setUp();
      expect(await answerOf(await putCaption({ label, text: SRT }))).toEqual([400, NO_STORE, BAD_NAME]);
      expect(steps(world)).toEqual(["manageLesson", "limit"]);
    },
  );

  it("answers 400 with the file's words when it holds no captions, with no S3 request", async () => {
    const world = setUp();
    expect(await answerOf(await putCaption({ label: "English", text: "Hello" }))).toEqual([400, NO_STORE, NO_CUES]);
    expect(world.requests).toEqual([]);
  });

  // The bound is the live asset's length; with none stored, the furthest a live video reaches:
  // (14,400 s, the highest cap, + 1 s of clip margin) x 1000 + 500 ms of slack, never the setting.
  it("the bound from durationMs, and the fallback when it is null", async () => {
    const short = setUp({ asset: storedAsset({ duration_ms: 10_000 }) }, [PUT_DONE]);
    const tenSeconds = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nOne\n\n00:00:09.000 --> 00:00:12.000\nTwo\n\n00:00:10.000 --> 00:00:11.000\nThree\n";
    const shortAnswer = await (await putCaption({ label: "English", text: tenSeconds })).json();
    expect(shortAnswer).toEqual({ language: "en", label: "English", cueCount: 2, leftOutAfterEnd: 1, leftOutNoLength: 0, revision: revisionOf(putIds(short)[0]) });
    expect(short.requests[0].body).toBe("WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\nOne\n\n2\n00:00:09.000 --> 00:00:10.000\nTwo\n");
    const unknown = setUp({ asset: storedAsset({ duration_ms: null }) }, [PUT_DONE]);
    const fourHours = "WEBVTT\n\n00:31:00.000 --> 00:31:01.000\nPast the setting\n\n04:00:01.000 --> 04:00:02.000\nCut\n\n"
      + "04:00:01.500 --> 04:00:03.000\nLeft out\n";
    expect(await (await putCaption({ label: "English", text: fourHours })).json()).toMatchObject({ cueCount: 2, leftOutAfterEnd: 1, leftOutNoLength: 0 });
    expect(unknown.requests[0].body).toBe("WEBVTT\n\n1\n00:31:00.000 --> 00:31:01.000\nPast the setting\n\n2\n04:00:01.000 --> 04:00:01.500\nCut\n");
  });

  it("answers a generic 502, with no transaction, when the put fails", async () => {
    const world = setUp({}, [ACCESS_DENIED]);
    expect(await answerOf(await putCaption())).toEqual([502, NO_STORE, UNAVAILABLE]);
    const [fileId] = putIds(world);
    expect(steps(world)).toEqual(["manageLesson", "limit", "live", "manageAsset", "asset", `s3:PUT test-delivery ${keyOf(fileId)}`]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "caption_save", error: "AccessDenied", httpStatus: 403 }]);
  });

  it("deletes the new file again when the save finds the video no longer ready, and answers 409 wrong_state", async () => {
    const world = setUp({ locked: { status: "processing", deleted_at: null } }, [PUT_DONE, DELETE_DONE]);
    expect(await answerOf(await putCaption())).toEqual([409, NO_STORE, NOT_READY]);
    const [fileId] = putIds(world);
    expect(steps(world).slice(-4)).toEqual(["BEGIN", "lock", "ROLLBACK", `s3:DELETE test-delivery ${keyOf(fileId)}`]);
  });

  it("deletes the new file again when the video has captions in 10 other languages", async () => {
    const others = ["ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"]
      .map((language, index) => ({ language, file_id: fileIdOf(index + 1) }));
    const world = setUp({ held: others }, [PUT_DONE, DELETE_DONE]);
    expect(await answerOf(await putCaption())).toEqual([409, NO_STORE, TOO_MANY]);
    const [fileId] = putIds(world);
    expect(steps(world).slice(-5)).toEqual(["BEGIN", "lock", "held", "ROLLBACK", `s3:DELETE test-delivery ${keyOf(fileId)}`]);
  });

  it("deletes the new file again when the save fails, then answers the generic 500", async () => {
    const world = setUp({ save: new Error("deadlock detected on relation media_captions") }, [PUT_DONE, DELETE_DONE]);
    expect(await answerOf(await putCaption())).toEqual([500, NO_STORE, UNAVAILABLE]);
    const [fileId] = putIds(world);
    expect(steps(world).slice(-6)).toEqual(["BEGIN", "lock", "held", "save", "ROLLBACK", `s3:DELETE test-delivery ${keyOf(fileId)}`]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "caption_save", error: "Error" }]);
  });

  it("still answers 200 when the replaced file's delete fails, and logs one line with no key or file id", async () => {
    const world = setUp({ held: [{ language: "en", file_id: OLD_CAPTION_FILE }] }, [PUT_DONE, ACCESS_DENIED]);
    expect((await putCaption()).status).toBe(200);
    const [fileId] = putIds(world);
    expect(logged()).toEqual([{ event: "media_caption_delete_failed", route: "caption_save", assetId: ASSET_ID, error: "AccessDenied" }]);
    expect(output.lines().join("\n")).not.toMatch(new RegExp(`${OLD_CAPTION_FILE}|${fileId}|captions/|dev-test`));
  });
});

// The caption editor's save (task 5.2s): with a revision, the PUT reads the language's file once
// canManageAsset and the edit check pass, answers 409 stale with nothing put unless that file's
// revision is the one sent, and has saveCaption check the same file again under the asset's lock.
describe("PUT /api/media/lessons/<lessonId>/captions/<language>/: the editor's revision", () => {
  beforeEach(() => signIn(owner));
  const editorBody = (revision: unknown): Readonly<Record<string, unknown>> => ({ ...FILE_BODY, revision });

  // HELD holds the expected file here, so this run is the same whether or not saveCaption checks it
  // again under the lock: the race test below pins that check.
  it("saves with the current revision: the file read outside the lock before the put, and the new file's revision answered", async () => {
    const world = setUp({ held: [{ language: "en", file_id: CAPTION_FILE }] }, [PUT_DONE, DELETE_DONE]);
    const response = await putCaption(editorBody(revisionOf(CAPTION_FILE)));
    const [fileId] = putIds(world);
    expect(await answerOf(response)).toEqual([200, NO_STORE, { language: "en", label: "English", cueCount: 2, leftOutAfterEnd: 0, leftOutNoLength: 0, revision: revisionOf(fileId) }]);
    expect(steps(world)).toEqual([
      "manageLesson", "limit", "live", "manageAsset", "find", "asset", `s3:PUT test-delivery ${keyOf(fileId)}`,
      "BEGIN", "lock", "held", "save", "COMMIT", `s3:DELETE test-delivery ${keyOf(CAPTION_FILE)}`,
    ]);
    expect(callWith(world.client, STATEMENTS.find).params).toEqual([ASSET_ID, "en"]);
    // SAVE's $5 is the new file's id: the expected one is compared in code under the lock, never sent.
    expect([fileId === CAPTION_FILE, callWith(world.client, STATEMENTS.save).params[4]]).toEqual([false, fileId]);
  });

  it.each<readonly [string, DbSetup, string]>([
    ["a revision of a file saved over since", { caption: captionRow({ file_id: fileIdOf(5) }) }, revisionOf(CAPTION_FILE)],
    ["a revision when the language has no file now", { caption: null }, revisionOf(CAPTION_FILE)],
    ["a revision built for another render", {}, revisionOf(CAPTION_FILE, EDIT_RENDER_ID)],
  ])("answers 409 stale, with no S3 request and no transaction, to %s", async (_label, db, revision) => {
    const world = setUp(db);
    expect(await answerOf(await putCaption(editorBody(revision)))).toEqual([409, NO_STORE, STALE]);
    expect(steps(world)).toEqual(["manageLesson", "limit", "live", "manageAsset", "find"]);
  });

  it("answers 409 stale when a save lands between the read and the lock, deleting the new file after the rollback", async () => {
    const world = setUp({ held: [{ language: "en", file_id: fileIdOf(5) }] }, [PUT_DONE, DELETE_DONE]);
    expect(await answerOf(await putCaption(editorBody(revisionOf(CAPTION_FILE))))).toEqual([409, NO_STORE, STALE]);
    const [fileId] = putIds(world);
    expect(steps(world).slice(-5)).toEqual(["BEGIN", "lock", "held", "ROLLBACK", `s3:DELETE test-delivery ${keyOf(fileId)}`]);
  });

  it("answers 403 to a course owner who didn't upload the video before any revision read", async () => {
    signIn(colleague);
    const world = setUp({ course: courseRow({ owner_user_id: colleague.userId }) });
    expect(await answerOf(await putCaption(editorBody(revisionOf(CAPTION_FILE))))).toEqual([403, NO_STORE, NOT_THE_UPLOADER]);
    expect(steps(world)).toEqual(["manageLesson", "limit", "live", "manageAsset"]);
  });

  it("answers the edit 409 to an edited video, even with a stale revision, before any revision read", async () => {
    const world = setUp({ live: editedLiveRow(), caption: captionRow({ file_id: fileIdOf(5) }) });
    expect(await answerOf(await putCaption(editorBody(revisionOf(CAPTION_FILE))))).toEqual([409, NO_STORE, EDITED]);
    expect(steps(world)).toEqual(["manageLesson", "limit", "live", "manageAsset"]);
  });

  it.each<readonly [string, unknown]>([
    ["a revision of null", editorBody(null)],
    ["a revision that is a number", editorBody(1234567890123456)],
    ["a revision in capitals", editorBody("0123456789ABCDEF")],
    ["a revision of 15 characters", editorBody("0123456789abcde")],
    ["a revision of 17 characters", editorBody("0123456789abcdef0")],
    ["a revision with a letter past f", editorBody("0123456789abcdeg")],
    ["a fourth key", { ...editorBody("0123456789abcdef"), fileId: CAPTION_FILE }],
    ["a revision and no text", { label: "English", revision: "0123456789abcdef" }],
    ["__proto__ in the revision's place", '{"label":"English","text":"x","__proto__":"0123456789abcdef"}'],
  ])("answers 400 to an editor's body with %s, before reading the live video", async (_label, body) => {
    const world = setUp();
    expect(await answerOf(await putCaption(body))).toEqual([400, NO_STORE, NOT_A_CAPTION_BODY]);
    expect(steps(world)).toEqual(["manageLesson", "limit"]);
  });
});

describe("DELETE /api/media/lessons/<lessonId>/captions/<language>/", () => {
  beforeEach(() => signIn(owner));

  it("takes the language's file off the list in one transaction, then deletes it once that has committed, reading no body", async () => {
    const world = setUp({}, [DELETE_DONE]);
    const headers = { host: "localhost:3000", "content-type": "application/json" };
    const request = new Request(routeOf({}), { method: "DELETE", headers, body: "{}" });
    expect(await answerOf(await DELETE(request, contextOf({})))).toEqual([200, NO_STORE, { removed: true }]);
    expect(steps(world)).toEqual([
      "manageLesson", "limit", "live", "manageAsset", "BEGIN", "lock", "remove", "COMMIT", `s3:DELETE test-delivery ${keyOf(CAPTION_FILE)}`,
    ]);
    expect(callWith(world.client, STATEMENTS.manageAsset).params).toEqual([ASSET_ID]);
    expect(callWith(world.client, STATEMENTS.remove).params).toEqual([ASSET_ID, "en"]);
    expect(world.requests[0].headers["x-amz-expected-bucket-owner"]).toBe(ACCOUNT);
    expect(request.bodyUsed).toBe(false);
  });

  it("answers removed false, with no S3 request, when the language has no file, so a repeat does no harm", async () => {
    const world = setUp({ removed: null });
    expect(await answerOf(await deleteCaption())).toEqual([200, NO_STORE, { removed: false }]);
    expect(steps(world).slice(-4)).toEqual(["BEGIN", "lock", "remove", "COMMIT"]);
    expect(world.requests).toEqual([]);
  });

  it("answers 409 wrong_state, with no S3 request, when the video is no longer ready under the lock", async () => {
    const world = setUp({ locked: { status: "deleting", deleted_at: null } });
    expect(await answerOf(await deleteCaption())).toEqual([409, NO_STORE, NOTHING_TO_REMOVE]);
    expect(steps(world).slice(-3)).toEqual(["BEGIN", "lock", "ROLLBACK"]);
    expect(world.requests).toEqual([]);
  });

  // An edit's render serves its files re-timed; removing one works the same.
  it("removes an edited video's file too", async () => {
    const world = setUp({ live: editedLiveRow() }, [DELETE_DONE]);
    expect(await answerOf(await deleteCaption())).toEqual([200, NO_STORE, { removed: true }]);
    expect(world.requests.map((request) => request.method)).toEqual(["DELETE"]);
  });

  it("lets a university admin remove the captions of a video someone else uploaded", async () => {
    signIn(uniAdmin);
    setUp({}, [DELETE_DONE]);
    expect((await deleteCaption()).status).toBe(200);
  });

  it("still answers removed true when the file's delete fails, and logs one line with no key or file id", async () => {
    setUp({}, [ACCESS_DENIED]);
    expect(await answerOf(await deleteCaption())).toEqual([200, NO_STORE, { removed: true }]);
    expect(logged()).toEqual([{ event: "media_caption_delete_failed", route: "caption_delete", assetId: ASSET_ID, error: "AccessDenied" }]);
    expect(output.lines().join("\n")).not.toMatch(new RegExp(`${CAPTION_FILE}|captions/|dev-test`));
  });
});
