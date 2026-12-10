// The browser's caption calls against the caption route's own handlers (plan task 5.1e, decision
// 4). The stand-in fetch hands each request to the route's GET, PUT or DELETE, so the path, the
// method, the body, the header and every refusal are the real ones: a code renamed on either side
// fails here, not in a tutor's browser. If a case fails on a name, the route is right and the table
// in caption-requests.ts is wrong. The setup is caption-route-codes.test.ts's (5.1f): the real
// clients.ts gets made-up credentials and a stand-in HTTP handler, so nothing can reach AWS (rule 14).
// Try again's POST (5.3d) is asked of 5.3b's auto-captions route the same way, with its job records' real SQL.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { createHash } from "node:crypto";
import { getServerSession } from "next-auth/next";
import { POST as postAutoCaptions } from "@/app/api/media/lessons/[lessonId]/auto-captions/route";
import { DELETE, GET, PUT } from "@/app/api/media/lessons/[lessonId]/captions/[language]/route";
import {
  CAPTION_BODY_MAX_BYTES, CAPTION_CALL_LIMIT_MS, CAPTION_SAVE_LIMIT_MS, bodyBytes, captionBody, requestAutoCaptions, requestCaptionRemove,
  requestCaptionSave, requestCaptionText, type AutoCaptionsOutcome, type RemoveOutcome, type SaveOutcome, type TextOutcome,
} from "@/lib/captions/caption-requests";
import { captionVtt } from "@/lib/media/caption-cues";
import type { StaticCredentials } from "@/lib/media/client-options";
import type { MediaConfig } from "@/lib/media/types";
import type { FetchFn } from "@/lib/media/upload-answers";
import type { Who } from "@/lib/server/media/authorization";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { assetRow, colleague, courseRow, learner, owner, watchRow } from "../media/fixtures/authorization";
import { CAPTION_FILE, CAPTION_SQL, CAPTION_VTT, EDITED_CAPTION_VTT, captionRow, fileIdOf } from "../media/fixtures/captions";
import { ASSET_ID, OTHER_RENDER_ID, RENDER_ID } from "../media/fixtures/hls-playlists";
import { LESSON, SQL, captureConsole, editedLiveRow, liveRow, signIn, useRouteEnvironment } from "../media/fixtures/playback";
import { CREATED, UNI, UPDATED, connectTo, poolAnswers, poolQuery, resetPool, type Answers, type Row } from "../media/fixtures/repository";
import {
  TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, s3ErrorReply, type CannedResponse, type CapturedRequest, type CapturingHandler,
} from "../media/fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "../media/fixtures/settings";
import { CAPTION_JOB_SQL, JOB } from "../media/fixtures/transcribe";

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
jest.mock("@/lib/media/transcribe", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/transcribe")>("@/lib/media/transcribe");
  return {
    ...actual,
    createTranscribeClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createTranscribeClient(cfg, mockClientOptions.current)),
  };
});

isolateAwsEnvironment();
restoreSettingsVariables();
useRouteEnvironment();
// Keeps the console quiet: each refusal the route logs writes a line.
captureConsole();

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
});

/** The asset's row as saveCaption and removeCaption lock it: ready and not deleted. */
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
  /** removeCaption's RETURNING row; null when the language had no file. */
  readonly removed?: Row | null;
  /** latestCaptionJob's row: the video's newest automatic-captions job; null for a video with none. */
  readonly job?: Row | null;
  /** createCaptionJob's count of the video's jobs: those running, and the attempts in the last 24 hours. */
  readonly attempts?: Row;
};

const rowsOf = (row: Row | null): readonly Row[] => (row === null ? [] : [row]);

/** The route's statements, each by a substring, with the rows it gets: a save lists its row, and a removal takes the fixture's file off. */
function answersFor(db: DbSetup): Answers {
  const { watch = watchRow(), course = courseRow(), limited = false, live = liveRow(), owned = assetRow(), asset = storedAsset() } = db;
  const { caption = captionRow(), locked = READY, held = [], removed = { file_id: CAPTION_FILE } } = db;
  const { job = null, attempts = { active: "0", today: "1", retry_ms: 1 } } = db;
  return [
    [SQL.watch, rowsOf(watch)],
    ["SELECT c.owner_user_id, c.university_id FROM course_lessons", rowsOf(course)],
    [SQL.limit, limited ? [] : [{ allowed: true, retry_ms: 0 }]],
    [SQL.retry, [{ retry_ms: 42_000 }]],
    [SQL.live, rowsOf(live)],
    ["SELECT owner_user_id, university_id, deleted_at FROM media_assets", rowsOf(owned)],
    ["SELECT id, university_id, owner_user_id, kind, status", rowsOf(asset)],
    [CAPTION_SQL.find, rowsOf(caption)],
    [CAPTION_SQL.lockAsset, [locked]],
    [CAPTION_SQL.held, held],
    [CAPTION_SQL.save, []],
    [CAPTION_SQL.remove, rowsOf(removed)],
    // Try again's: the newest job, then createCaptionJob's full-length copy, its counts, the app's lock and count, and its row.
    [CAPTION_JOB_SQL.latest, rowsOf(job)],
    [CAPTION_JOB_SQL.copy, [{ id: RENDER_ID, duration_ms: 600_000 }]],
    [CAPTION_JOB_SQL.assetCounts, [attempts]],
    [CAPTION_JOB_SQL.jobsLock, [{}]],
    [CAPTION_JOB_SQL.appCounts, [{ today: "0", retry_ms: 1 }]],
    [CAPTION_JOB_SQL.insert, [{ created_at: CREATED }]],
  ];
}

type World = { readonly requests: readonly CapturedRequest[] };

/** Sets up the pool and S3 for one request or more: S3 gives the replies in order, and any request past them fails. */
function setUp(db: DbSetup = {}, replies: readonly CannedResponse[] = []): World {
  const client = poolAnswers(answersFor(db));
  connectTo(client);
  const capture = capturingHandler(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  // clients.ts builds its clients once per settings object, so the settings are read afresh and
  // this world's handler is the one that gets the requests.
  resetMediaSettingsForTests();
  return { requests: capture.requests };
}

// Each request names this machine as its host, which the dev guard needs.
const HOST = "localhost:3000";
const HANDLERS: ReadonlyMap<string, typeof GET> = new Map([["GET", GET], ["PUT", PUT], ["DELETE", DELETE]]);

/**
 * The stand-in fetch: the browser's own request, handed to the route's handler for its method as
 * Next hands it over, with the lesson id and the language read from where the route's folders put
 * them. A path of any other shape, or another method, throws, which the calls read as failed.
 */
const routeFetch: FetchFn = (url, init) => {
  const parts = url.split("/");
  const [start, api, media, lessons, lessonId, captions, language, end] = parts;
  if (parts.length !== 8 || [start, api, media, lessons, captions, end].join("/") !== "/api/media/lessons/captions/") {
    throw new Error(`not the caption route's path: ${url}`);
  }
  const handler = HANDLERS.get(String(init.method));
  if (handler === undefined) throw new Error(`not a method of the caption route: ${String(init.method)}`);
  const request = new Request(`http://${HOST}${url}`, {
    method: init.method, headers: { ...(init.headers as Readonly<Record<string, string>> | undefined), host: HOST }, body: init.body, signal: init.signal,
  });
  return handler(request, { params: Promise.resolve({ lessonId: decodeURIComponent(lessonId), language: decodeURIComponent(language) }) });
};

const fresh = (): AbortSignal => new AbortController().signal;
const save = (body: string, lessonId: string = LESSON): Promise<SaveOutcome> =>
  requestCaptionSave(lessonId, "en", body, fresh(), routeFetch, CAPTION_SAVE_LIMIT_MS);
const remove = (): Promise<RemoveOutcome> => requestCaptionRemove(LESSON, "en", fresh(), routeFetch, CAPTION_CALL_LIMIT_MS);
const text = (): Promise<TextOutcome> => requestCaptionText(LESSON, "en", fresh(), routeFetch, CAPTION_CALL_LIMIT_MS);

const refused = (reason: string): { readonly kind: "refused"; readonly reason: string } => ({ kind: "refused", reason });
const FAILED = { kind: "failed" };
const LIMITED = { kind: "limited", retryAfterMs: 42_000 };
const GOOD_BODY = captionBody("English", FILE);
/** The course's owner when someone else uploaded the video: a lesson's manager who may not change its captions. */
const NOT_THE_UPLOADER: DbSetup = { course: courseRow({ owner_user_id: colleague.userId }) };
const databaseFault = (): void => {
  poolQuery.mockRejectedValue(new Error("connection to db.internal.example failed for user app"));
};

/** One request's world: who asks, the rows and S3's replies, anything set once those are in place, and what the browser must make of the answer. */
type Case = {
  readonly who?: Who | null;
  readonly db?: DbSetup;
  readonly replies?: readonly CannedResponse[];
  readonly then?: () => void;
  readonly outcome: unknown;
  /**
   * What the route asked of S3, by method: nothing unless a row says. Several refusals read as
   * failed, S3's own among them, so the outcome alone can't tell a request refused at the door
   * from one that got as far as S3 and failed there. This can.
   */
  readonly asked?: readonly string[];
};

function arrange({ who, db, replies, then }: Case): World {
  signIn(who === undefined ? owner : who);
  const world = setUp(db, replies);
  then?.();
  return world;
}

describe("a save, asked of the route itself", () => {
  it("a saved file's answer reads as saved, with each left-out count under its own name and the new file's revision", async () => {
    const { requests } = setUp({ asset: storedAsset({ duration_ms: 10_000 }) }, [PUT_DONE]);
    // 5.1f's file of four cues: one kept, one starting at the video's end, one after it, one with no length.
    const fourCues = fileOf(
      ["WEBVTT"], ["00:00:01.000 --> 00:00:04.000", "One"], ["00:00:10.000 --> 00:00:11.000", "At the end"],
      ["00:00:12.000 --> 00:00:13.000", "After the end"], ["00:00:05.000 --> 00:00:05.000", "No length"],
    );
    const outcome = await save(captionBody("English", fourCues));
    // The route makes the file's id itself, so the revision is hashed here from the key it put.
    const fileId = (requests[0].path.split("/").pop() as string).slice(0, -".vtt".length);
    expect(outcome).toStrictEqual({
      kind: "saved", language: "en", label: "English", cueCount: 1, leftOutAfterEnd: 2, leftOutNoLength: 1, revision: revisionOf(fileId),
    });
    expect((outcome as { readonly revision: string }).revision).toMatch(/^[0-9a-f]{16}$/);
    expect(requests.map((request) => request.method)).toEqual(["PUT"]);
  });

  // 5.1f's six files (its test of the codes): each refusal the route's own cleaning gives.
  it.each<readonly [code: string, file: () => string]>([
    ["caption_not_utf8", () => fileOf(["WEBVTT"], ["00:00:01.000 --> 00:00:02.000", "Caf" + String.fromCodePoint(0xfffd) + " au lait"])],
    ["caption_no_cues", () => "Hello"],
    ["caption_none_inside", () => fileOf(["WEBVTT"], ["00:10:00.000 --> 00:10:01.000", "At the end"])],
    ["caption_too_many_cues", () => captionVtt(Array.from({ length: 20_001 }, () => ({ start: 1, end: 2, text: "a" })))],
    ["caption_long_text", () => fileOf(["00:00:01.000 --> 00:00:02.000", "a".repeat(501)])],
    // 1 MiB and 159 bytes once written: caption-text.test.ts has the arithmetic.
    ["caption_too_large", () => captionVtt(Array.from({ length: 1_955 }, () => ({ start: 1, end: 2, text: "a".repeat(500) })))],
  ])("each file the route refuses reads as its own reason: %s", async (code, file) => {
    const { requests } = setUp();
    expect(await save(captionBody("English", file()))).toEqual(refused(code));
    expect(requests).toEqual([]);
  });

  it.each<readonly [label: string, body: string, lessonId: string, world: Case]>([
    ["a body whose label is empty", captionBody("", FILE), LESSON, { outcome: refused("caption_bad_name") }],
    ["signed out", GOOD_BODY, LESSON, { who: null, outcome: refused("signed_out") }],
    ["a learner, whom the role check refuses", GOOD_BODY, LESSON, { who: learner, outcome: refused("lesson_gone") }],
    ["the course's owner when someone else uploaded the video", GOOD_BODY, LESSON, { who: colleague, db: NOT_THE_UPLOADER, outcome: refused("caption_not_uploader") }],
    ["a tutor who doesn't manage the lesson", GOOD_BODY, LESSON, { who: colleague, outcome: refused("lesson_gone") }],
    ["no live video", GOOD_BODY, LESSON, { db: { live: null }, outcome: refused("wrong_state") }],
    ["an edit's render live", GOOD_BODY, LESSON, { db: { live: editedLiveRow() }, outcome: refused("caption_edited_video") }],
    ["captions in 10 other languages", GOOD_BODY, LESSON, {
      db: { held: ["ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"].map((language, index) => ({ language, file_id: fileIdOf(index + 1) })) },
      replies: [PUT_DONE, DELETE_DONE], outcome: refused("caption_too_many_languages"), asked: ["PUT", "DELETE"],
    }],
    ["the revision of a file saved over since", captionBody("English", FILE, revisionOf(CAPTION_FILE)), LESSON, {
      db: { caption: captionRow({ file_id: fileIdOf(5) }) }, outcome: refused("stale"),
    }],
    ["the limit reached", GOOD_BODY, LESSON, { db: { limited: true }, outcome: LIMITED }],
    ["captions off", GOOD_BODY, LESSON, { then: () => useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" }), outcome: refused("captions_off") }],
    ["lecture video off", GOOD_BODY, LESSON, { then: () => useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" }), outcome: FAILED }],
    ["S3 refusing the put", GOOD_BODY, LESSON, { replies: [s3ErrorReply(403, "AccessDenied")], outcome: FAILED, asked: ["PUT"] }],
    ["a database fault", GOOD_BODY, LESSON, { then: databaseFault, outcome: FAILED }],
    ["a body that isn't the route's shape", "{}", LESSON, { outcome: FAILED }],
    // The path takes this id, and the route's own rule for a lesson id does not: its bare 400 is a fault in the caller.
    ["a lesson id the route refuses", GOOD_BODY, "ab", { outcome: FAILED }],
  ])("the route's other refusals of a save read as the browser expects: %s", async (_label, body, lessonId, world) => {
    const { requests } = arrange(world);
    expect(await save(body, lessonId)).toEqual(world.outcome);
    expect(requests.map((request) => request.method)).toEqual(world.asked ?? []);
  });

  it("the browser's 2 MB check is the route's cap: a body of exactly CAPTION_BODY_MAX_BYTES is read, and one byte more is refused as too big", async () => {
    const shell = bodyBytes(captionBody("English", ""));
    const atTheCap = captionBody("English", "x".repeat(CAPTION_BODY_MAX_BYTES - shell));
    expect(bodyBytes(atTheCap)).toBe(CAPTION_BODY_MAX_BYTES);
    setUp();
    // Read whole: the route goes on to the file's own check, and a run of x holds no caption.
    expect(await save(atTheCap)).toEqual(refused("caption_no_cues"));
    setUp();
    const oneMore = captionBody("English", "x".repeat(CAPTION_BODY_MAX_BYTES - shell + 1));
    expect(bodyBytes(oneMore)).toBe(CAPTION_BODY_MAX_BYTES + 1);
    expect(await save(oneMore)).toEqual(refused("file_too_big"));
  });
});

describe("a removal, asked of the route itself", () => {
  it.each<readonly [label: string, world: Case]>([
    ["a file removed", { replies: [DELETE_DONE], outcome: { kind: "removed" }, asked: ["DELETE"] }],
    ["a language with no file", { db: { removed: null }, outcome: { kind: "removed" } }],
    ["no live video", { db: { live: null }, outcome: refused("wrong_state") }],
    ["a video no longer ready under the lock", { db: { locked: { status: "deleting", deleted_at: null } }, outcome: refused("wrong_state") }],
    ["the course's owner who didn't upload the video", { who: colleague, db: NOT_THE_UPLOADER, outcome: refused("caption_not_uploader") }],
    ["a learner, whom the role check refuses", { who: learner, outcome: refused("lesson_gone") }],
    ["a tutor who doesn't manage the lesson", { who: colleague, outcome: refused("lesson_gone") }],
    ["signed out", { who: null, outcome: refused("signed_out") }],
    ["the limit reached", { db: { limited: true }, outcome: LIMITED }],
    ["captions off", { then: () => useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" }), outcome: refused("captions_off") }],
    ["lecture video off", { then: () => useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" }), outcome: FAILED }],
    ["a database fault", { then: databaseFault, outcome: FAILED }],
  ])("a removal's answers read as the browser expects: %s", async (_label, world) => {
    const { requests } = arrange(world);
    expect(await remove()).toEqual(world.outcome);
    expect(requests.map((request) => request.method)).toEqual(world.asked ?? []);
  });
});

describe("the file's read, asked of the route itself", () => {
  it("the caption file's answer gives its text with the revision of the file it read", async () => {
    arrange({ who: learner, replies: [fileReply(CAPTION_VTT)], outcome: null });
    // Hashed here from the row's file and the live render, never read from the route.
    expect(await text()).toStrictEqual({ kind: "ok", text: CAPTION_VTT, revision: revisionOf(CAPTION_FILE) });
  });

  // Task 5.3c: the stored file re-timed to the edit's kept parts, with the edit's own render's revision.
  it("an edited video's file answers its text re-timed, with the edit render's revision", async () => {
    arrange({ who: learner, db: { live: editedLiveRow({ render_id: OTHER_RENDER_ID }) }, replies: [fileReply(CAPTION_VTT)], outcome: null });
    expect(await text()).toStrictEqual({ kind: "ok", text: EDITED_CAPTION_VTT, revision: revisionOf(CAPTION_FILE, OTHER_RENDER_ID) });
  });

  it.each<readonly [label: string, world: Case]>([
    ["no file in that language", { db: { caption: null }, outcome: { kind: "gone" } }],
    ["captions off", { then: () => useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" }), outcome: { kind: "gone" } }],
    ["no object at the file's key", { replies: [s3ErrorReply(404, "NoSuchKey")], outcome: { kind: "gone" }, asked: ["GET"] }],
    ["every caption in a cut part of an edit", {
      db: { live: editedLiveRow({ render_edit: { kept: [{ startMs: 8_000, endMs: 600_000 }] } }) }, replies: [fileReply(CAPTION_VTT)], outcome: { kind: "gone" },
      asked: ["GET"],
    }],
    ["signed out", { who: null, outcome: { kind: "signed_out" } }],
    ["the limit reached", { db: { limited: true }, outcome: LIMITED }],
    ["S3 refusing the read", { replies: [s3ErrorReply(403, "AccessDenied")], outcome: FAILED, asked: ["GET"] }],
    ["lecture video off", { then: () => useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" }), outcome: FAILED }],
  ])("the file's refusals read as the browser expects: %s", async (_label, world) => {
    const { requests } = arrange(world);
    expect(await text()).toEqual(world.outcome);
    expect(requests.map((request) => request.method)).toEqual(world.asked ?? []);
  });
});

describe("Try again, asked of the route itself", () => {
  /**
   * The stand-in fetch for Try again: the browser's POST handed to 5.3b's handler, with the lesson id read from where
   * the route's folders put it. Any other path or method throws, which the call reads as failed.
   */
  const autoRouteFetch: FetchFn = (url, init) => {
    const parts = url.split("/");
    const [start, api, media, lessons, lessonId, route, end] = parts;
    if (parts.length !== 7 || [start, api, media, lessons, route, end].join("/") !== "/api/media/lessons/auto-captions/" || init.method !== "POST") {
      throw new Error(`not the auto-captions route's POST: ${String(init.method)} ${url}`);
    }
    const request = new Request(`http://${HOST}${url}`, {
      method: "POST", headers: { ...(init.headers as Readonly<Record<string, string>> | undefined), host: HOST }, body: init.body, signal: init.signal,
    });
    return postAutoCaptions(request, { params: Promise.resolve({ lessonId: decodeURIComponent(lessonId) }) });
  };
  const tryAgain = (lessonId: string = LESSON): Promise<AutoCaptionsOutcome> => requestAutoCaptions(lessonId, fresh(), autoRouteFetch, CAPTION_CALL_LIMIT_MS);
  /** The newest job as latestCaptionJob reads it: Transcribe failed it, with one attempt in the last 24 hours. */
  const jobRow = (changes: Row = {}): Row => ({
    id: JOB, asset_id: ASSET_ID, render_id: RENDER_ID, language: "en", status: "failed", error_code: "transcribe_failed", started_by: null,
    created_at: CREATED, claimable: false, starting_too_long: false, submitted_too_long: false, attempts_today: "1", copy_duration_ms: 600_000, ...changes,
  });
  /** 5.3b's world for Try again: a failed job, no English file, and room under both caps; captions automatic unless a row says. */
  const autoWorld = (world: Omit<Case, "db"> & { readonly db?: DbSetup; readonly settings?: Readonly<Record<string, string>> }): Case => ({
    ...world, db: { job: jobRow(), caption: null, ...world.db },
    then: () => {
      useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto", ...world.settings });
      world.then?.();
    },
  });

  it("a Try again the route takes reads as started, with the route's own autoCaptions", async () => {
    const { requests } = arrange(autoWorld({ outcome: null }));
    expect(await tryAgain()).toEqual({ kind: "started", autoCaptions: { state: "making", language: "en", canTryAgain: false } });
    expect(requests).toEqual([]);
  });

  it.each<readonly [label: string, lessonId: string, world: Case]>([
    ["no session", LESSON, autoWorld({ who: null, outcome: refused("signed_out") })],
    ["captions off", LESSON, autoWorld({ settings: { MEDIA_CAPTIONS: "off" }, outcome: refused("captions_off") })],
    ["captions upload", LESSON, autoWorld({ settings: { MEDIA_CAPTIONS: "upload" }, outcome: refused("auto_captions_off") })],
    ["lecture video off", LESSON, autoWorld({ settings: { MEDIA_PIPELINE: "off" }, outcome: FAILED })],
    ["a learner, whom the role check refuses", LESSON, autoWorld({ who: learner, outcome: refused("lesson_gone") })],
    ["a tutor who doesn't manage the lesson", LESSON, autoWorld({ who: colleague, outcome: refused("lesson_gone") })],
    ["the limit reached", LESSON, autoWorld({ db: { limited: true }, outcome: LIMITED })],
    ["no live video", LESSON, autoWorld({ db: { live: null }, outcome: refused("wrong_state") })],
    ["the course's owner when someone else uploaded the video", LESSON, autoWorld({ who: colleague, db: NOT_THE_UPLOADER, outcome: refused("caption_not_uploader") })],
    ["a job being made", LESSON, autoWorld({ db: { job: jobRow({ status: "starting", error_code: null, claimable: true }) }, outcome: refused("auto_captions_active") })],
    ["three jobs in the last 24 hours", LESSON, autoWorld({ db: { attempts: { active: "0", today: "3", retry_ms: 3_600_000 } }, outcome: refused("auto_captions_limit") })],
    ["English already has a file", LESSON, autoWorld({ db: { caption: captionRow() }, outcome: refused("auto_captions_exists") })],
    ["a lesson id the route refuses", "ab", autoWorld({ outcome: FAILED })],
    ["a database fault", LESSON, autoWorld({ then: databaseFault, outcome: FAILED })],
    // An edit's render live: the route takes Try again there too, since a job reads the original's sound (5.3b).
    ["an edit's render live", LESSON, autoWorld({ db: { live: editedLiveRow() }, outcome: { kind: "started", autoCaptions: { state: "making", language: "en", canTryAgain: false } } })],
  ])("each refusal of the route reads as its own outcome, and no request reaches AWS: %s", async (_label, lessonId, world) => {
    const { requests } = arrange(world);
    expect(await tryAgain(lessonId)).toEqual(world.outcome);
    expect(requests).toEqual([]);
  });
});
