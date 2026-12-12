// DELETE /api/media/lessons/<lessonId>/captions/<language>/ (plan task 5.1c; FB-LANGS B8): Remove takes the
// language's file off the lesson's live video in one transaction and deletes its object once that has
// committed. The same transaction settles the video's caption languages (design 3.3, decision 16): any
// language but the spoken one comes off the ticks and off due and its running translation ends, and the spoken
// language's removal is recorded once its newest job completed. A co-tutor is refused before it opens. These
// were caption-routes.test.ts's DELETE tests, moved here with B8's so that file stays under 800 lines; it keeps
// the checks every write shares and their order. Statements and S3 requests go on one timeline, as there. The
// real clients.ts gets made-up credentials and a stand-in HTTP handler, so nothing can reach AWS (rule 14).
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));
// Design 7.10: a refused removal schedules nothing after its answer; the real after() is kept out.
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));

import { after } from "next/server";
import type { StaticCredentials } from "@/lib/media/client-options";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { DELETE } from "@/app/api/media/lessons/[lessonId]/captions/[language]/route";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { assetRow, colleague, courseRow, learner, owner, uniAdmin } from "./fixtures/authorization";
import { CAPTION_SETTINGS_SQL, settingsRow } from "./fixtures/caption-settings";
import { CAPTION_LINEAGE_SQL, SPANISH_FILE, TUTOR_FILE } from "./fixtures/caption-translation";
import { CAPTION_FILE, CAPTION_SQL } from "./fixtures/captions";
import { ASSET_ID } from "./fixtures/hls-playlists";
import { LESSON, SQL, captureConsole, editedLiveRow, liveRow, signIn, useRouteEnvironment } from "./fixtures/playback";
import { callWith, fakeClient, fold, poolConnect, poolQuery, resetPool, type Answers, type FakeClient, type Row } from "./fixtures/repository";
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
// that many requests, so no test sends one more or one fewer S3 request than it states.
let handlers: { readonly requests: readonly CapturedRequest[]; readonly expected: number }[] = [];

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  jest.mocked(after).mockReset();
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
const NOT_THE_UPLOADER = { error: "Only the video's uploader or a university admin can change its captions.", code: "caption_not_uploader" };
const NOTHING_TO_REMOVE = { error: "The lesson has no ready video to remove captions from.", code: "wrong_state" };
/** The asset's row as removeCaption locks it: ready and not deleted. */
const READY: Row = Object.freeze({ status: "ready", deleted_at: null });
/** S3's answers: a DeleteObject's, and a refusal. */
const DELETE_DONE: CannedResponse = { status: 204 };
const ACCESS_DENIED: CannedResponse = s3ErrorReply(403, "AccessDenied");

/** A substring of each statement the route runs, under the name its timeline step takes. */
const STATEMENTS = Object.freeze({
  manageLesson: "SELECT c.owner_user_id, c.university_id FROM course_lessons",
  limit: SQL.limit,
  live: SQL.live,
  manageAsset: "SELECT owner_user_id, university_id, deleted_at FROM media_assets",
  lock: CAPTION_SQL.lockAsset,
  held: CAPTION_SQL.held,
  remove: CAPTION_SQL.remove,
  // FB-LANGS B8: what a removal settles in its transaction: the settings row under its lock, then an untick and
  // the end of a running translation, or the spoken language's removal recorded, or a video's first row
  // written after the read of whether it has a caption job.
  settings: CAPTION_SETTINGS_SQL.lock,
  untick: CAPTION_SETTINGS_SQL.untick,
  markRemoved: CAPTION_SETTINGS_SQL.markRemoved,
  markRemovedFirst: CAPTION_SETTINGS_SQL.markRemovedFirst,
  firstSettings: CAPTION_SETTINGS_SQL.insert,
  anyJob: CAPTION_SQL.anyJob,
  endRunning: CAPTION_LINEAGE_SQL.endRunning,
});

type DbSetup = {
  /** canManageLessonMedia's row, the lesson's course; null for a lesson in no course. */
  readonly course?: Row | null;
  /** getLiveMedia's row; null when the lesson has no playable live video. */
  readonly live?: Row | null;
  /** The asset's row under removeCaption's lock. */
  readonly locked?: Row;
  /** The asset's caption languages and files, as a removal reads them for a video's first settings row. */
  readonly held?: readonly Row[];
  /** removeCaption's RETURNING row; null when the language had no file. */
  readonly removed?: Row | null;
  /** The video's caption settings row under the removal's lock; null for a video with no row. */
  readonly settings?: Row | null;
};

const rowsOf = (row: Row | null): readonly Row[] => (row === null ? [] : [row]);

function answersFor(db: DbSetup): Answers {
  const { course = courseRow(), live = liveRow(), locked = READY, held = [], removed = { file_id: CAPTION_FILE }, settings = null } = db;
  return [
    [STATEMENTS.manageLesson, rowsOf(course)],
    [STATEMENTS.limit, [{ allowed: true, retry_ms: 0 }]],
    [STATEMENTS.live, rowsOf(live)],
    [STATEMENTS.manageAsset, [assetRow()]],
    [STATEMENTS.lock, [locked]],
    [STATEMENTS.held, held],
    [STATEMENTS.remove, rowsOf(removed)],
    [STATEMENTS.settings, rowsOf(settings)],
    // A first row goes in only where the lock found none, so its insert always takes.
    [STATEMENTS.firstSettings, [{ asset_id: ASSET_ID }]],
  ];
}

type World = { readonly client: FakeClient; readonly timeline: readonly string[]; readonly requests: readonly CapturedRequest[] };
type Handle = CapturingHandler["handler"]["handle"];

// One timeline step per S3 request: the method, the bucket and the key.
const labelOf = (request: Parameters<Handle>[0]): string => `s3:${request.method} ${request.hostname.split(".")[0]} ${request.path.slice(1)}`;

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
    return capture.handler.handle(request);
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

type Target = { readonly lessonId?: string; readonly language?: string };
const ORIGIN = "http://localhost:3000";
const routeOf = ({ lessonId = LESSON, language = "en" }: Target): string => `${ORIGIN}/api/media/lessons/${lessonId}/captions/${language}/`;
const contextOf = ({ lessonId = LESSON, language = "en" }: Target) => ({ params: Promise.resolve({ lessonId, language }) });
const deleteCaption = (target: Target = {}): Promise<Response> =>
  DELETE(new Request(routeOf(target), { method: "DELETE", headers: { host: "localhost:3000" } }), contextOf(target));

const answerOf = async (response: Response): Promise<readonly unknown[]> =>
  [response.status, response.headers.get("Cache-Control"), await response.json()];
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const keyOf = (fileId: string): string => `dev-test/assets/${ASSET_ID}/captions/${fileId}.vtt`;

describe("DELETE /api/media/lessons/<lessonId>/captions/<language>/", () => {
  beforeEach(() => signIn(owner));

  // Changed on purpose (FB-LANGS B8, design 3.3): the removal's transaction now settles the video's caption
  // languages too. This video has no settings row, so removing English, the spoken language, tries to record
  // spoken_removed; the object is still deleted only after the commit.
  it("takes the language's file off the list in one transaction, then deletes it once that has committed, reading no body", async () => {
    const world = setUp({}, [DELETE_DONE]);
    const headers = { host: "localhost:3000", "content-type": "application/json" };
    const request = new Request(routeOf({}), { method: "DELETE", headers, body: "{}" });
    expect(await answerOf(await DELETE(request, contextOf({})))).toEqual([200, NO_STORE, { removed: true }]);
    expect(steps(world)).toEqual([
      "manageLesson", "limit", "live", "manageAsset", "BEGIN", "lock", "remove", "settings", "markRemovedFirst", "COMMIT",
      `s3:DELETE test-delivery ${keyOf(CAPTION_FILE)}`,
    ]);
    expect(callWith(world.client, STATEMENTS.manageAsset).params).toEqual([ASSET_ID]);
    expect(callWith(world.client, STATEMENTS.remove).params).toEqual([ASSET_ID, "en"]);
    expect(callWith(world.client, STATEMENTS.markRemovedFirst).params).toEqual([ASSET_ID, "en", '["en"]', "[]", owner.userId]);
    expect(world.requests[0].headers["x-amz-expected-bucket-owner"]).toBe(ACCOUNT);
    expect(request.bodyUsed).toBe(false);
  });

  // FB-LANGS B8 (design 3.3, decision 16): Remove unticks a language that isn't the spoken one, takes it off due
  // and ends its running translation, all in the removal's own transaction, by the person who removed it.
  it.each([["the uploader", owner], ["a university admin", uniAdmin]])(
    "unticks Spanish and ends its running translation in the removal's transaction, before the object's delete: %s",
    async (_label, who) => {
      signIn(who);
      const world = setUp({ removed: { file_id: SPANISH_FILE }, settings: settingsRow() }, [DELETE_DONE]);
      expect(await answerOf(await deleteCaption({ language: "es" }))).toEqual([200, NO_STORE, { removed: true }]);
      expect(steps(world)).toEqual([
        "manageLesson", "limit", "live", "manageAsset", "BEGIN", "lock", "remove", "settings", "untick", "endRunning", "COMMIT",
        `s3:DELETE test-delivery ${keyOf(SPANISH_FILE)}`,
      ]);
      expect(callWith(world.client, STATEMENTS.untick).params).toEqual([ASSET_ID, "es", who.userId]);
      expect(callWith(world.client, STATEMENTS.endRunning).params).toEqual([ASSET_ID, "es"]);
      expect(after).not.toHaveBeenCalled();
    },
  );

  it("records the automatic English's removal in the removal's transaction and leaves English ticked", async () => {
    const world = setUp({ settings: settingsRow() }, [DELETE_DONE]);
    expect(await answerOf(await deleteCaption())).toEqual([200, NO_STORE, { removed: true }]);
    expect(steps(world).slice(4)).toEqual(["BEGIN", "lock", "remove", "settings", "markRemoved", "COMMIT", `s3:DELETE test-delivery ${keyOf(CAPTION_FILE)}`]);
    expect(callWith(world.client, STATEMENTS.markRemoved).params).toEqual([ASSET_ID, "en", owner.userId]);
  });

  // The route passes translation's own switch: only with it on does a video with no settings row and no caption
  // job read as the defaults, Spanish ticked, so only then does removing Spanish write the video's first row.
  it("writes a video's first row when Spanish is removed while translation is on, and reads no job while it is off", async () => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: "on" });
    const on = setUp({ removed: { file_id: TUTOR_FILE }, held: [{ language: "en", file_id: CAPTION_FILE }] }, [DELETE_DONE]);
    expect(await answerOf(await deleteCaption({ language: "es" }))).toEqual([200, NO_STORE, { removed: true }]);
    expect(steps(on).slice(4, -1)).toEqual(["BEGIN", "lock", "remove", "settings", "anyJob", "held", "firstSettings", "endRunning", "COMMIT"]);
    expect(callWith(on.client, STATEMENTS.firstSettings).params).toEqual([ASSET_ID, "en", '["en"]', "[]", false, owner.userId]);
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: undefined });
    const off = setUp({ removed: { file_id: TUTOR_FILE } }, [DELETE_DONE]);
    expect(await answerOf(await deleteCaption({ language: "es" }))).toEqual([200, NO_STORE, { removed: true }]);
    expect(steps(off).slice(4, -1)).toEqual(["BEGIN", "lock", "remove", "settings", "endRunning", "COMMIT"]);
    expect(output.lines()).toEqual([]);
  });

  // Design B8 and 7.10: a co-tutor, a course's other manager who didn't upload the video, is refused before the
  // removal's transaction opens (captions route.ts:209-214), so nothing is settled, ended, recorded or deleted.
  it.each(["en", "es"])(
    "refuses a co-tutor's removal of %s with 403 before the transaction: no untick, end or record, no delete, nothing scheduled",
    async (language) => {
      signIn(colleague);
      const world = setUp({ course: courseRow({ owner_user_id: colleague.userId }), settings: settingsRow() });
      expect(await answerOf(await deleteCaption({ language }))).toEqual([403, NO_STORE, NOT_THE_UPLOADER]);
      expect(steps(world)).toEqual(["manageLesson", "limit", "live", "manageAsset"]);
      expect(after).not.toHaveBeenCalled();
      expect(world.requests).toEqual([]);
    },
  );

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
