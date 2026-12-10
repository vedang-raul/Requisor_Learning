// POST /api/media/assets/<assetId>/renders/: the gate (build 2.6c; plan task 2.6; pre-flight C44 and
// C45; E1). The dev guard, the session and role, the path's id, the settings and the body, which must
// be an empty JSON object or exactly the kept parts of the video, held to their span rules and the
// cap, with or without the editor's state beside them (PTb), come before any statement. Then canManageAsset, the route's rate limit, the lesson that has
// the asset, and whether the caller may upload for that lesson, for a retry, an edit and Try again
// on a live video's failed new version (E2a) alike. A missing video and a caller who may not manage
// it answer the same 404, so neither tells whether the video exists; a caller who may manage it but
// can no longer upload for its lesson is told so with 403, as the parts and complete routes tell an
// uploader. renders-flow.test.ts covers the retry itself, and renders-edit-flow.test.ts the edit and
// Try again.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import { parseWrapSecrets, wrapContentKey } from "@/lib/media/content-keys";
import { readEditorState } from "@/lib/media/editor-state";
import type { AssetStatus, MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST, runtime } from "@/app/api/media/assets/[assetId]/renders/route";
import { canUploadForLesson, type Who } from "@/lib/server/media/authorization";
import { colleague, learner, otherAdmin, otherTutor, owner, removedOwner, superAdmin, uniAdmin } from "./fixtures/authorization";
import { CONTENT_KEY, captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, LESSON, OTHER_RENDER, OWNER, RENDER, callWith, firstIndex, poolQuery, ran, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { TEST_WRAP_SECRET, restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { JOB_CREATED } from "./fixtures/upload-replies";
import { RENDER_SQL, renderState } from "./fixtures/upload-renders";
import {
  SQL, accountKey, assetState, bodyOf, liveFor, paramsOf, pendingFor, rendersRequest, startState, useWorld, type AssetState, type S3Log,
  type World, type WorldOptions, type WorldState,
} from "./fixtures/upload-routes";
import { E1_STATE } from "../video/fixtures/editor-frames";

// Rule 16: the real clients.ts, with both AWS client factories given made-up credentials and a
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

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
});

afterEach(() => jest.restoreAllMocks());

const NO_STORE = "private, no-store";
const NO_SUCH_VIDEO = { error: "No such video." };
const NOT_JSON = "The request must be JSON.";
const NOT_A_RENDER_BODY = "The request must be an empty JSON object, or the kept parts of the video.";
const BAD_SPANS = "The kept parts must be up to 1,000 time ranges in whole milliseconds, in order, each at least 0.2 seconds long.";
const TOO_LONG = "The edited video would be longer than the allowed length.";
const PAST_END = "The kept parts run past the end of the video.";
// The test settings' cap is 1800 seconds, so 54,000 frames at 30 per second, ending by 1,801,000 ms with the clip's margin.
const CAP_MS = 1_800_000;
const span = (startMs: number, endMs: number) => ({ startMs, endMs });
/** n spans of 200 ms, one a second: about 34 bytes each as JSON. */
const spans = (count: number) => ({ kept: Array.from({ length: count }, (_, index) => span(index * 1_000, index * 1_000 + 200)) });
/** A body of exactly the given bytes, whose one field isn't kept. */
const padded = (bytes: number) => ({ pad: "x".repeat(bytes - '{"pad":""}'.length) });
/** States readEditorState refuses: not an object, a list, another version, a key too many, a level past 20. */
const REFUSED_STATES: readonly unknown[] = [
  null, "state", 7, [], { ...E1_STATE, v: 2 }, { ...E1_STATE, extra: 1 }, { ...E1_STATE, pauses: { ...E1_STATE.pauses, level: 21 } },
];
/** The largest state of decision 5: 1,000 pause spans, in order and apart, all inside 100 hours. */
const bigState = () => ({
  v: 1,
  trim: { startMs: 0, endMs: 359_999_000 },
  cuts: [],
  pauses: {
    on: true, level: 20, spans: Array.from({ length: 1_000 }, (_, i) => ({ startMs: 350_000_000 + 2_000 * i, endMs: 350_001_000 + 2_000 * i })),
  },
});
const BIG_STATE = bigState();
const PENDING_EDIT = { error: "Only a lesson's live video can be edited.", code: "edit_not_available" };
const CREATE_JOB_FAILED = "The video couldn't be sent for processing. Try again.";
/** The first render's content key, wrapped for its own id: the refused render's, or the live video's. */
const WRAPPED = wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_WRAP_SECRET), RENDER);

/** The lesson's pending upload, failed, with the error render its refused CreateJob left. */
const failed = (changes: Partial<AssetState> = {}): WorldState => startState({
  assets: [assetState(ASSET, "failed", changes)],
  links: [pendingFor(ASSET)],
  renders: [renderState(RENDER, ASSET, WRAPPED, { status: "error", errorCode: "create_job_failed", errorMessage: CREATE_JOB_FAILED })],
});

/** The lesson's live video, ready on its complete first transcode. */
const live = (changes: Partial<AssetState> = {}): WorldState => startState({
  assets: [assetState(ASSET, "ready", { uploadId: null, currentRenderId: RENDER, ...changes })],
  links: [liveFor(ASSET)],
  renders: [renderState(RENDER, ASSET, WRAPPED, { status: "complete", durationMs: 600_000 })],
});

/** The lesson's live video whose new version failed: an edit render after its first transcode, keeping one part. */
const liveFailed = (changes: Partial<AssetState> = {}): WorldState => {
  const start = live(changes);
  const version = renderState(OTHER_RENDER, ASSET, WRAPPED, { kind: "edit", status: "error", errorCode: "job_error", edit: { kept: [span(0, 61_500)] } });
  return { ...start, renders: [...start.renders, version] };
};

/**
 * Decision 7: a retry, an edit and Try again on a failed version pass the same gates in the same
 * order before the route branches. Each with its body, the video it asks about, and that video's
 * status once it goes ahead.
 */
const ASKS: ReadonlyArray<readonly [ask: string, body: unknown, video: (changes?: Partial<AssetState>) => WorldState, after: AssetStatus]> = [
  ["a retry", {}, failed, "processing"],
  ["an edit", { kept: [span(0, 61_500)] }, live, "ready"],
  ["Try again on a failed version", {}, liveFailed, "ready"],
  // RR5: an edit that sends the editor's state passes the same gates in the same order.
  ["an edit with the editor's state", { kept: [span(0, 61_500)], editor: E1_STATE }, live, "ready"],
];

function setUp(state: WorldState = failed(), replies: readonly CannedResponse[] = [], options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

const call = (assetId: string = ASSET, body: unknown = {}, options?: { readonly type?: string; readonly host?: string }): Promise<Response> =>
  POST(rendersRequest(assetId, body, options), paramsOf(assetId));

async function answerOf(response: Response): Promise<readonly unknown[]> {
  return [response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body];
}

it("runs on Node", () => {
  expect(runtime).toBe("nodejs");
});

describe.each(ASKS)("POST /api/media/assets/<assetId>/renders/: before any statement, for %s", (_ask, body) => {
  it("answers 503 to a request the dev guard refuses, before reading the session", async () => {
    setUp();
    const response = await call(ASSET, body, { host: "evil.example:3000" });
    expect([response.status, (await bodyOf(response)).body]).toEqual([503, { error: "Lecture video is not available on this server." }]);
    expect(getServerSession).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Who | null, number]>([
    ["no session", null, 401], ["a learner", learner, 403], ["the owner, made a student", removedOwner, 403],
  ])("refuses %s with %i before any query", async (_label, who, status) => {
    setUp();
    signIn(who);
    expect((await call(ASSET, body)).status).toBe(status);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each(["x", ASSET.toUpperCase(), `${ASSET}x`])("answers 400 to the path id %p", async (assetId) => {
    setUp();
    expect(await answerOf(await call(assetId, body))).toEqual([400, NO_STORE, { error: "Invalid video id." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 503 when the pipeline is off, before any query", async () => {
    setUp();
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect(await answerOf(await call(ASSET, body))).toEqual([503, NO_STORE, { error: "Lecture video is switched off." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("POST /api/media/assets/<assetId>/renders/: the body, before any statement", () => {
  it("413 only above 64 KiB, so 1,000 spans fit", async () => {
    const { world } = setUp();
    expect(await answerOf(await call(ASSET, padded(64 * 1024 + 1)))).toEqual([413, NO_STORE, { error: "The request is too large." }]);
    expect(await answerOf(await call(ASSET, padded(64 * 1024)))).toEqual([400, NO_STORE, { error: NOT_A_RENDER_BODY }]);
    expect(poolQuery).not.toHaveBeenCalled();
    const thousand = spans(1_000);
    expect(JSON.stringify(thousand).length).toBeGreaterThan(32 * 1024);
    // Past the body's checks: the failed upload is no live video, which only the lesson's managers learn after the gate.
    expect(await answerOf(await call(ASSET, thousand))).toEqual([409, NO_STORE, PENDING_EDIT]);
    expect(world.events).toEqual([]);
  });

  it.each<readonly [string, unknown, string | undefined, string]>([
    ["a body that isn't JSON", "{", undefined, NOT_JSON],
    ["no body at all", "", undefined, NOT_JSON],
    ["a form", "a=1", "application/x-www-form-urlencoded", NOT_JSON],
    ["an object with a field", { extra: 1 }, undefined, NOT_A_RENDER_BODY],
    ["an object whose one field is __proto__", '{"__proto__":1}', undefined, NOT_A_RENDER_BODY],
    ["an array", "[]", undefined, NOT_A_RENDER_BODY],
    ["null", "null", undefined, NOT_A_RENDER_BODY],
    ["a string", '"text"', undefined, NOT_A_RENDER_BODY],
    ["a number", "42", undefined, NOT_A_RENDER_BODY],
    ["kept beside another field", { kept: [span(0, 1_000)], extra: 1 }, undefined, NOT_A_RENDER_BODY],
    ["kept beside __proto__", '{"kept":[{"startMs":0,"endMs":1000}],"__proto__":1}', undefined, NOT_A_RENDER_BODY],
    // RR3: the editor's state comes only beside kept, and with nothing else.
    ["RR3 editor alone", { editor: E1_STATE }, undefined, NOT_A_RENDER_BODY],
    ["RR3 editor beside another field", { editor: E1_STATE, extra: 1 }, undefined, NOT_A_RENDER_BODY],
    ["RR3 kept and editor beside a third field", { kept: [span(0, 1_000)], editor: E1_STATE, extra: 1 }, undefined, NOT_A_RENDER_BODY],
    ["RR3 kept and editor beside __proto__", '{"kept":[{"startMs":0,"endMs":1000}],"editor":{},"__proto__":1}', undefined, NOT_A_RENDER_BODY],
    ["kept that isn't a list", { kept: "0-1000" }, undefined, BAD_SPANS],
    ["no kept parts", { kept: [] }, undefined, BAD_SPANS],
    ["1,001 kept parts", spans(1_001), undefined, BAD_SPANS],
    ["a part under 0.2 seconds", { kept: [span(0, 199)] }, undefined, BAD_SPANS],
    ["a part in seconds", { kept: [span(0.5, 61.5)] }, undefined, BAD_SPANS],
    ["a part with a third key", { kept: [{ ...span(0, 1_000), label: "intro" }] }, undefined, BAD_SPANS],
    ["parts out of order", { kept: [span(5_000, 6_000), span(0, 1_000)] }, undefined, BAD_SPANS],
    ["parts one frame over the cap", { kept: [span(0, CAP_MS + 1)] }, undefined, TOO_LONG],
    ["a part ending past the cap and its margin", { kept: [span(1_000_000, CAP_MS + 1_001)] }, undefined, PAST_END],
    // The last part's end is the one held to the bound, not the first's.
    ["a second part ending past the cap and its margin", { kept: [span(0, 1_000), span(1_000_000, CAP_MS + 1_001)] }, undefined, PAST_END],
  ])("answers 400 to %s, before any query", async (_label, sent, type, error) => {
    setUp();
    expect(await answerOf(await call(ASSET, sent, type === undefined ? undefined : { type }))).toEqual([400, NO_STORE, { error }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("lets through parts of exactly the cap's frames once normalized, and a part ending at the cap plus its margin", async () => {
    // The two parts share frame 27,000: one by one they hold 27,001 and 27,000 frames, one over the
    // cap, but 54,000 once normalizing merges them, and the cap counts the normalized parts (Decision 2).
    const sharingAFrame = [span(0, 900_010), span(900_020, CAP_MS)];
    for (const kept of [[span(0, CAP_MS)], sharingAFrame, [span(1_000_000, CAP_MS + 1_000)]]) {
      setUp();
      // The failed upload is no live video: refused after the gate, so the body passed.
      expect(await answerOf(await call(ASSET, { kept }))).toEqual([409, NO_STORE, PENDING_EDIT]);
    }
  });

  it("RR1 takes { kept, editor } in either key order, past the body's checks", async () => {
    const editorFirst = `{"editor":${JSON.stringify(E1_STATE)},"kept":[{"startMs":0,"endMs":61500}]}`;
    for (const sent of [{ kept: [span(0, 61_500)], editor: E1_STATE }, editorFirst]) {
      setUp();
      // The failed upload is no live video: refused after the gate, so the body passed.
      expect(await answerOf(await call(ASSET, sent))).toEqual([409, NO_STORE, PENDING_EDIT]);
    }
    // Nothing is logged: the drop line belongs to the live branch, and this state is one the reader takes.
    expect(output.lines()).toEqual([]);
  });

  it("RR2 a 1,000-span state beside 100 kept parts fits the body; 1,000 kept parts beside it do not", async () => {
    expect(readEditorState(BIG_STATE)).not.toBeNull();
    expect(JSON.stringify(BIG_STATE).length).toBeGreaterThan(39_000);
    const fits = { ...spans(100), editor: BIG_STATE };
    const tooLarge = { ...spans(1_000), editor: BIG_STATE };
    expect(JSON.stringify(fits).length).toBeLessThan(64 * 1024);
    expect(JSON.stringify(tooLarge).length).toBeGreaterThan(64 * 1024);
    setUp();
    expect(await answerOf(await call(ASSET, tooLarge))).toEqual([413, NO_STORE, { error: "The request is too large." }]);
    expect(poolQuery).not.toHaveBeenCalled();
    // Past the body's checks: the failed upload is no live video.
    expect(await answerOf(await call(ASSET, fits))).toEqual([409, NO_STORE, PENDING_EDIT]);
  });

  it.each(REFUSED_STATES.map((value) => [value] as const))("RR4 a refused editor never makes a 400: %p", async (value) => {
    setUp();
    expect(await answerOf(await call(ASSET, { kept: [span(0, 61_500)], editor: value }))).toEqual([409, NO_STORE, PENDING_EDIT]);
    expect(output.lines()).toEqual([]);
  });

  // The checker's M1: kept is read first, so an editor beside refused parts, taken or refused, never
  // changes the refusal.
  it.each<readonly [string, unknown, string]>([
    ["kept that isn't a list", "0-1000", BAD_SPANS],
    ["no kept parts", [], BAD_SPANS],
    ["a part under 0.2 seconds", [span(0, 199)], BAD_SPANS],
    ["parts one frame over the cap", [span(0, CAP_MS + 1)], TOO_LONG],
    ["a part ending past the cap and its margin", [span(1_000_000, CAP_MS + 1_001)], PAST_END],
  ])("M1 an editor beside refused kept parts answers the same 400 sentence, with no query and no log: %s", async (_label, kept, error) => {
    setUp();
    for (const sent of [{ kept }, { kept, editor: E1_STATE }, { kept, editor: "state" }]) {
      expect(await answerOf(await call(ASSET, sent))).toEqual([400, NO_STORE, { error }]);
    }
    expect(poolQuery).not.toHaveBeenCalled();
    expect(output.lines()).toEqual([]);
  });
});

describe.each(ASKS)("POST /api/media/assets/<assetId>/renders/: who may ask, for %s", (_ask, body, video, after) => {
  it.each<readonly [string, Who]>([
    ["a colleague tutor at the same university", colleague],
    ["another university's tutor", otherTutor],
    ["another university's admin", otherAdmin],
  ])("answers 404 to %s, who may not manage the video, and changes nothing", async (_label, who) => {
    const state = video();
    const { world, s3 } = setUp(state);
    signIn(who);
    expect(await answerOf(await call(ASSET, body))).toEqual([404, NO_STORE, NO_SUCH_VIDEO]);
    expect(callWith(world.client, SQL.ownsAsset).params).toEqual([ASSET]);
    expect(ran(world.client, SQL.limit)).toBe(false);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], state]);
  });

  it("answers 404 to the course's owner, who may upload for the lesson, on a video the university's admin uploaded", async () => {
    const state = video({ ownerUserId: uniAdmin.userId });
    const { world, s3 } = setUp(state);
    expect(await canUploadForLesson(owner, LESSON)).toBe(true);
    expect(await answerOf(await call(ASSET, body))).toEqual([404, NO_STORE, NO_SUCH_VIDEO]);
    expect(ran(world.client, SQL.limit)).toBe(false);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], state]);
  });

  it.each<readonly [string, WorldState]>([
    ["its failed upload", failed()],
    ["its live video, which only the lesson's managers learn is live", live()],
    ["its live video whose new version failed", liveFailed()],
  ])("answers 403 to the video's owner once the course went to another tutor, for %s, checked after the lesson is found", async (_label, start) => {
    const state = { ...start, courses: start.courses.map((course) => ({ ...course, ownerUserId: 99 })) };
    const { world, s3 } = setUp(state);
    expect(await answerOf(await call(ASSET, body))).toEqual([403, NO_STORE, { error: "You can no longer upload for this lesson." }]);
    expect(firstIndex(world.client, SQL.renderLesson)).toBeLessThan(firstIndex(world.client, SQL.lessonCourse));
    expect(callWith(world.client, SQL.lessonCourse).params).toEqual([LESSON]);
    // Try again's read of the failed version never runs for someone who can no longer upload for the lesson.
    expect(ran(world.client, RENDER_SQL.newest)).toBe(false);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], state]);
  });

  it.each<readonly [string, WorldState]>([
    ["a deleted video", startState({ assets: [assetState(ASSET, "deleted", { deletedAt: new Date("2026-11-30T00:00:00Z") })] })],
    ["a video that doesn't exist", startState()],
  ])("answers 404 to its owner for %s", async (_label, state) => {
    const { world } = setUp(state);
    expect(await answerOf(await call(ASSET, body))).toEqual([404, NO_STORE, NO_SUCH_VIDEO]);
    expect([world.events, ran(world.client, SQL.limit)]).toEqual([[], false]);
  });

  it("answers the app's 429 once the caller is over 10 calls a minute, checked after canManageAsset and before the lesson", async () => {
    const state = video();
    const { world, s3 } = setUp(state, [], { limited: true });
    const response = await call(ASSET, body);
    expect([response.status, response.headers.get("Retry-After"), (await bodyOf(response)).body]).toEqual(
      [429, "42", { error: "Too many requests. Please wait a moment before trying again." }],
    );
    // One limiter for all three, so a retry, an edit and Try again share the 10 a minute.
    expect(callWith(world.client, SQL.limit).params).toEqual(["media:renders", accountKey(OWNER), 10, 60_000]);
    expect(firstIndex(world.client, SQL.ownsAsset)).toBeLessThan(firstIndex(world.client, SQL.limit));
    expect(ran(world.client, SQL.renderLesson)).toBe(false);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], state]);
  });

  it.each<readonly [string, Who]>([["the university's admin", uniAdmin], ["a super admin", superAdmin]])(
    "lets %s go ahead on the owner's video, and records them as the one who asked",
    async (_label, who) => {
      const { world } = setUp(video(), [JOB_CREATED]);
      signIn(who);
      expect(await answerOf(await call(ASSET, body))).toEqual([200, NO_STORE, { status: "processing" }]);
      expect(world.state().audit).toEqual([{ userId: who.userId, action: "render", assetId: ASSET, lessonId: LESSON, detail: null }]);
      expect(world.state().assets.map((asset) => asset.status)).toEqual([after]);
    },
  );
});
