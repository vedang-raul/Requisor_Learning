// POST /api/media/uploads/ before its work (build 2.5a; pre-flight C19, C20, C23 and C24). It checks,
// in order: the dev guard, the session and role, the settings, the body and its fields, who may
// upload for the lesson, the rate limit and the open-upload cap. Each refusal comes before any AWS
// call or transaction. upload-create-flow.test.ts covers the work itself.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST, runtime } from "@/app/api/media/uploads/route";
import { colleague, learner, owner, superAdmin, uniAdmin } from "./fixtures/authorization";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { LESSON, OLD_ASSET, OWNER, callWith, poolQuery, ran, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import {
  OTHER_LESSONS, SQL, accountKey, assetState, bodyOf, createReply, pendingFor, postRequest, startState, useWorld,
  type S3Log, type World, type WorldOptions, type WorldState,
} from "./fixtures/upload-routes";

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

const UPLOAD = { lessonId: LESSON, container: "mp4", size: 50 * 1024 * 1024, source: "file", fileName: "lecture.mp4", replaces: null };

/** A fake database in the given state, and S3 answering with the given replies (none by default). */
function setUp(state: WorldState = startState(), options: WorldOptions = {}, ...replies: readonly CannedResponse[]): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

const post = (body: unknown = UPLOAD, options?: Parameters<typeof postRequest>[1]): Promise<Response> => POST(postRequest(body, options));

/** The answer refused the request before any AWS call, statement or transaction. */
async function expectRefusedEarly(response: Response, status: number, error: string, s3: S3Log): Promise<void> {
  expect(response.status).toBe(status);
  expect((await bodyOf(response)).body).toEqual({ error });
  expect(poolQuery).not.toHaveBeenCalled();
  expect(s3.requests).toEqual([]);
}

it("runs on Node", () => {
  expect(runtime).toBe("nodejs");
});

describe("POST /api/media/uploads/: the checks before the body", () => {
  it("answers 503 to a request the dev guard refuses, before reading the session", async () => {
    const { s3 } = setUp();
    await expectRefusedEarly(await post(UPLOAD, { host: "evil.example:3000" }), 503, "Lecture video is not available on this server.", s3);
    expect(getServerSession).not.toHaveBeenCalled();
  });

  it("answers 401 without a session", async () => {
    const { s3 } = setUp();
    signIn(null);
    await expectRefusedEarly(await post(), 401, "Unauthorized", s3);
  });

  it("answers 403 to a learner, who may not upload", async () => {
    const { s3 } = setUp();
    signIn(learner);
    await expectRefusedEarly(await post(), 403, "Forbidden", s3);
  });

  it("answers 503 when the pipeline is off, without reading the body", async () => {
    const { s3 } = setUp();
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    const request = postRequest(UPLOAD);
    await expectRefusedEarly(await POST(request), 503, "Lecture video is switched off.", s3);
    expect(request.bodyUsed).toBe(false);
  });

  it("answers a generic 503 when the settings are bad, logging only the variables at fault", async () => {
    const { s3 } = setUp();
    useSettingsInProcessEnv({ MEDIA_PLAYBACK_TOKEN_SECRET: "too-short" });
    await expectRefusedEarly(await post(), 503, "Lecture video is not available right now.", s3);
    expect(output.lines().map((line) => JSON.parse(line) as unknown)).toEqual([
      { event: "media_settings_invalid", route: "upload_create", variables: ["MEDIA_PLAYBACK_TOKEN_SECRET"] },
    ]);
  });

  it("answers a generic 503 in production with the pipeline on, before any AWS call or statement (L11)", async () => {
    const { s3 } = setUp();
    useSettingsInProcessEnv({ NODE_ENV: "production" });
    // The dev guard lets this host through only in production, so the settings are what refuse.
    await expectRefusedEarly(await post(UPLOAD, { host: "lecture.test" }), 503, "Lecture video is not available right now.", s3);
    expect(output.lines().map((line) => JSON.parse(line) as unknown)).toEqual([
      { event: "media_settings_invalid", route: "upload_create", variables: ["MEDIA_PIPELINE"] },
    ]);
  });
});

describe("POST /api/media/uploads/: the body", () => {
  it("answers 413 to a body over 4 KiB", async () => {
    const { s3 } = setUp();
    const response = await post({ ...UPLOAD, fileName: "a".repeat(4096) });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expectRefusedEarly(response, 413, "The request is too large.", s3);
  });

  it.each<readonly [string, unknown, Parameters<typeof postRequest>[1], string]>([
    ["a form's content type", UPLOAD, { type: "application/x-www-form-urlencoded" }, "The request must be JSON."],
    ["text/plain, which a page on another site can send", UPLOAD, { type: "text/plain" }, "The request must be JSON."],
    ["broken JSON", "{", undefined, "The request must be JSON."],
    ["a list", [UPLOAD], undefined, "The upload request must be a JSON object."],
    ["a course slug, which comes from the lesson", { ...UPLOAD, courseSlug: "intro-course" }, undefined, "The upload request holds a field it can't have."],
    ["no lesson id", { ...UPLOAD, lessonId: undefined }, undefined, "Invalid lesson id."],
    ["a container it can't take", { ...UPLOAD, container: "avi" }, undefined, "The video must be a webm, mp4, mov or mkv file."],
    ["another source", { ...UPLOAD, source: "camera" }, undefined, "The upload must be a file or a recording."],
    ["a size over the cap", { ...UPLOAD, size: 17_179_869_185 }, undefined, "The video's size is missing or over the limit."],
    ["a file name that is not text", { ...UPLOAD, fileName: 7 }, undefined, "The file name must be text."],
    ["no replaces", { ...UPLOAD, replaces: undefined }, undefined, "replaces must be null or the id of the upload the lesson is waiting for."],
  ])("answers 400 to %s", async (_label, body, options, error) => {
    const { s3 } = setUp();
    const response = await post(body, options);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expectRefusedEarly(response, 400, error, s3);
  });
});

describe("POST /api/media/uploads/: who, how often, how many", () => {
  it("answers 404 to a tutor who doesn't manage the lesson, before the rate limit", async () => {
    const { world, s3 } = setUp();
    signIn(colleague);
    const response = await post();
    expect(response.status).toBe(404);
    expect((await bodyOf(response)).body).toEqual({ error: "No such lesson." });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(callWith(world.client, SQL.lessonCourse).params).toEqual([LESSON]);
    expect(ran(world.client, SQL.limit)).toBe(false);
    expect([world.events, s3.requests]).toEqual([[], []]);
  });

  it("answers the same 404 for a lesson that doesn't exist", async () => {
    const { world } = setUp();
    const response = await post({ ...UPLOAD, lessonId: "no-such-lesson" });
    expect([response.status, (await bodyOf(response)).body]).toEqual([404, { error: "No such lesson." }]);
    expect(world.events).toEqual([]);
  });

  it("answers the app's 429 once the caller is over 10 creates a minute, under its own scope", async () => {
    const { world, s3 } = setUp(startState(), { limited: true });
    const response = await post();
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(callWith(world.client, SQL.limit).params).toEqual(["media:upload-create", accountKey(OWNER), 10, 60_000]);
    expect(ran(world.client, SQL.openUploads)).toBe(false);
    expect([world.events, s3.requests]).toEqual([[], []]);
  });

  it("answers 409 too_many_uploads with the open uploads' titles alone, at 3 open uploads on other lessons", async () => {
    const others = OTHER_LESSONS.map((lessonId, index) => [assetState(`${index}a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d`, index === 0 ? "awaiting_upload" : "uploading"), lessonId] as const);
    const { world, s3 } = setUp(startState({ assets: others.map(([asset]) => asset), links: others.map(([asset, lessonId]) => pendingFor(asset.id, lessonId)) }));
    const response = await post();
    expect(response.status).toBe(409);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const { body, keys } = await bodyOf(response);
    expect(keys).toEqual(["code", "error", "lessons"]);
    expect(body.code).toBe("too_many_uploads");
    expect(body.lessons).toEqual([
      { title: "Week 2: More", courseTitle: "Introduction to Biology" },
      { title: "Week 3: More", courseTitle: "Introduction to Biology" },
      { title: "Week 4: More", courseTitle: "Introduction to Biology" },
    ]);
    expect(callWith(world.client, SQL.openUploads).params).toEqual([OWNER, LESSON]);
    expect([world.events, s3.requests]).toEqual([[], []]);
  });

  it("counts only open uploads, so two open ones and a stale one let a third start", async () => {
    const stale = assetState(OLD_ASSET, "uploading", { stale: true });
    const open = [assetState("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", "uploading"), assetState("2a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", "uploading")];
    const assets = [stale, ...open];
    const links = assets.map((asset, index) => pendingFor(asset.id, OTHER_LESSONS[index]));
    const { s3 } = setUp(startState({ assets, links }), {}, createReply());
    expect((await post()).status).toBe(200);
    expect(s3.requests).toHaveLength(1);
  });

  it.each([["the university's admin", uniAdmin], ["a super admin", superAdmin]])("lets %s, who manages the lesson, start an upload", async (_label, who) => {
    const { world } = setUp(startState(), {}, createReply());
    signIn(who);
    expect((await post()).status).toBe(200);
    expect(world.state().assets.map((asset) => asset.ownerUserId)).toEqual([who.userId]);
  });
});
