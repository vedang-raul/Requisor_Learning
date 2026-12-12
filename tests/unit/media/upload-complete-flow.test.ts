// POST /api/media/uploads/<assetId>/complete/ with S3 and MediaConvert (build 2.5b; plan task 2.5;
// pre-flight C27, C29, C31 and C32): the last reports are recorded, S3 completes the upload with the
// server's stored parts once ListParts agrees and the size is the declared one, the first 64 bytes
// must show the declared container, and one transaction takes the upload to processing with a new
// render, whose job starts after the COMMIT (P15). Rejections, a vanished upload, a racing cancel
// or replace and failed AWS calls each get their own answer. upload-complete-route.test.ts covers
// the rest.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import { unwrapContentKey } from "@/lib/media/content-keys";
import type { AssetStatus, MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST } from "@/app/api/media/uploads/[assetId]/complete/route";
import { owner } from "./fixtures/authorization";
import { JOB_ID } from "./fixtures/mediaconvert";
import { captureConsole, currentSettings, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, LESSON, OWNER, resetPool, type Answers } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturedRequest, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables } from "./fixtures/settings";
import {
  ACCESS_DENIED, COMPLETED_REPLY, JOB_CREATED, JOB_REFUSED, NO_CONTENT, NOT_FOUND, NO_SUCH_UPLOAD_REPLY, headReply, listedReply, reportOf,
  sniffReply, storedOf,
} from "./fixtures/upload-replies";
import {
  SQL, assetState, bodyOf, keyOf, noAwsInsideTransactions, paramsOf, pendingFor, startState, stepRequest, uploadIdOf, useWorld,
  type AssetState, type S3Log, type World, type WorldOptions, type WorldState,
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

const MIB = 1024 * 1024;
const NO_STORE = "private, no-store";
const LIST = "s3:ListParts";
const COMPLETE = "s3:CompleteMultipartUpload";
const HEAD = "s3:HeadObject";
const SNIFF = "s3:GetObject";
const DELETE_OBJECT = "s3:DeleteObject";
const ABORT = "s3:AbortMultipartUpload";
const CREATE_JOB = "mc:CreateJob";
const LOCK_STATUS = "SELECT status FROM media_assets WHERE id = $1 FOR UPDATE";
const REPLACED = { error: "This upload was replaced or cancelled.", code: "replaced" };
const UNAVAILABLE = { error: "Lecture video is not available right now." };
const CREATE_JOB_FAILED = "The video couldn't be sent for processing. Try again.";
/** The reports and the S3 replies of a complete that gets as far as the sniff. */
const LAST_REPORT = { reports: [reportOf(4)] };
const TO_SNIFF: readonly CannedResponse[] = [listedReply(), COMPLETED_REPLY, sniffReply("mp4")];
const UP_TO_SNIFF = ["BEGIN", "COMMIT", LIST, COMPLETE, SNIFF];
const GAP = listedReply([[1, 16 * MIB], [2, 16 * MIB], [4, 2 * MIB]]);

/** An open upload whose parts the server recorded up to `upTo`, still its lesson's pending upload. */
const recorded = (upTo: number, status: AssetStatus = "uploading", changes: Partial<AssetState> = {}): WorldState => startState({
  assets: [assetState(ASSET, status, changes)],
  links: [pendingFor(ASSET)],
  parts: Array.from({ length: upTo }, (_, index) => storedOf(ASSET, index + 1)),
});

/** The asset's lock finds these statuses in turn, recordReports' first, then beginProcessing's; null finds no row. */
const lockFinds = (...statuses: readonly (AssetStatus | null)[]): Answers =>
  [[LOCK_STATUS, (_params, asked) => (statuses[asked] === null ? [] : [{ status: statuses[asked] }])]];

function setUp(state: WorldState, replies: readonly CannedResponse[] = [], options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

const call = (body: unknown): Promise<Response> => POST(stepRequest("complete", ASSET, body), paramsOf(ASSET));
const statusOf = (world: World): AssetStatus | undefined => world.state().assets.find((asset) => asset.id === ASSET)?.status;
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);

/** A request's method and path, and whether it names an upload id, which a DeleteObject never does. */
const deleteOf = ({ method, path, query }: CapturedRequest): readonly unknown[] => [method, path, Object.hasOwn(query, "uploadId")];

async function answerOf(response: Response): Promise<readonly unknown[]> {
  return [response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body];
}

describe("POST /api/media/uploads/<assetId>/complete/: an upload that passes", () => {
  it("completes the upload, sniffs it, then takes it to processing with a new render whose job is running", async () => {
    const { world } = setUp(recorded(3), [...TO_SNIFF, JOB_CREATED]);
    expect(await answerOf(await call(LAST_REPORT))).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(world.events).toEqual([...UP_TO_SNIFF, "BEGIN", "COMMIT", CREATE_JOB]);
    expect(noAwsInsideTransactions(world.events)).toBe(true);
    expect([statusOf(world), world.state().parts]).toEqual(["processing", [1, 2, 3, 4].map((n) => storedOf(ASSET, n))]);
    expect(world.state().audit).toEqual([{ userId: OWNER, action: "upload_complete", assetId: ASSET, lessonId: LESSON, detail: null }]);
    expect(world.state().renders.map(({ assetId, status, jobId }) => [assetId, status, jobId])).toEqual([[ASSET, "submitted", JOB_ID]]);
  });

  it("completes with the stored parts, reads 64 bytes, and starts the job with the render's id and its stored key", async () => {
    const { world, s3 } = setUp(recorded(3), [...TO_SNIFF, JOB_CREATED]);
    await call(LAST_REPORT);
    const [list, complete, sniff, createJob] = s3.requests;
    expect(complete).toMatchObject({ method: "POST", path: `/${keyOf(ASSET)}`, query: { uploadId: uploadIdOf(ASSET) } });
    expect(complete.body?.match(/<PartNumber>\d+<\/PartNumber>/g)).toEqual([1, 2, 3, 4].map((n) => `<PartNumber>${n}</PartNumber>`));
    expect([sniff.method, sniff.path, sniff.headers.range]).toEqual(["GET", `/${keyOf(ASSET)}`, "bytes=0-63"]);
    expect([list, complete, sniff].map((request) => request.headers["x-amz-expected-bucket-owner"])).toEqual(Array(3).fill("111122223333"));
    const [render] = world.state().renders;
    const key = unwrapContentKey(render.contentKeyWrapped, currentSettings().wrapSecrets, render.id);
    expect((JSON.parse(String(createJob.body)) as { readonly clientRequestToken?: unknown }).clientRequestToken).toBe(render.id);
    expect(createJob.body).toContain(`"staticKeyValue":"${key.toString("hex")}"`);
  });

  it("takes a one-part recording straight from awaiting_upload, its only report coming with complete (K4a)", async () => {
    const size = 3 * MIB;
    const changes = { source: "recording", container: "webm", sourceKey: keyOf(ASSET, "webm"), sizeBytes: size } as const;
    const replies = [listedReply([[1, size]]), COMPLETED_REPLY, sniffReply("webm"), JOB_CREATED];
    const { world } = setUp(recorded(0, "awaiting_upload", changes), replies);
    expect((await bodyOf(await call({ reports: [reportOf(1, size)] }))).body).toEqual({ status: "processing" });
    expect([statusOf(world), world.events]).toEqual(["processing", [...UP_TO_SNIFF, "BEGIN", "COMMIT", CREATE_JOB]]);
    expect(world.state().audit).toHaveLength(1);
  });

  // The TK design's T6: complete's trim rides past the reports, S3 and the sniff to the transaction, whose first version
  // is then an edit render of the trim's one span, and the job clips the original to it.
  describe("a recording the recorder trimmed", () => {
    const size = 3 * MIB;
    const changes = { source: "recording", container: "webm", sourceKey: keyOf(ASSET, "webm"), sizeBytes: size } as const;
    const trim = { startMs: 4000, endMs: 751_000 };
    const takeEdit = { kept: [trim], origin: "take" };
    type Sent = { readonly settings?: { readonly inputs?: readonly { readonly inputClippings?: unknown }[] } };
    const clipsOf = (request: CapturedRequest): unknown => (JSON.parse(String(request.body)) as Sent).settings?.inputs?.[0]?.inputClippings;

    it("completes it as any recording, then makes its first version an edit of the span, whose job clips to it", async () => {
      const replies = [listedReply([[1, size]]), COMPLETED_REPLY, sniffReply("webm"), JOB_CREATED];
      const { world, s3 } = setUp(recorded(0, "awaiting_upload", changes), replies);
      expect(await answerOf(await call({ reports: [reportOf(1, size)], trim }))).toEqual([200, NO_STORE, { status: "processing" }]);
      expect([statusOf(world), world.events]).toEqual(["processing", [...UP_TO_SNIFF, "BEGIN", "COMMIT", CREATE_JOB]]);
      expect(noAwsInsideTransactions(world.events)).toBe(true);
      expect(world.state().renders.map(({ kind, edit, status }) => [kind, edit, status])).toEqual([["edit", takeEdit, "submitted"]]);
      expect(clipsOf(s3.requests[3])).toEqual([{ startTimecode: "00:00:04:00", endTimecode: "00:12:30:29" }]);
    });

    // Another call took the upload past S3 after the gate read it, so recordReports' lock finds it uploaded and the
    // route goes on as for an uploaded upload. The fake's row stays as the gate read it, so its move is let through.
    it("passes the span on when the lock finds the upload already uploaded by another call", async () => {
      const overrides: Answers = [...lockFinds("uploaded", "uploaded"), [SQL.moveAsset, ([id]) => [{ id }]]];
      const { world, s3 } = setUp(recorded(0, "awaiting_upload", changes), [JOB_CREATED], { overrides });
      expect((await bodyOf(await call({ reports: [reportOf(1, size)], trim }))).body).toEqual({ status: "processing" });
      expect(world.state().renders.map(({ kind, edit }) => [kind, edit])).toEqual([["edit", takeEdit]]);
      expect([world.events, world.state().audit]).toEqual([["BEGIN", "ROLLBACK", "BEGIN", "COMMIT", CREATE_JOB], []]);
      expect(clipsOf(s3.requests[0])).toEqual([{ startTimecode: "00:00:04:00", endTimecode: "00:12:30:29" }]);
    });
  });

  it("goes on to the sniff when an earlier complete's S3 call went through: HeadObject shows the whole upload", async () => {
    const { world } = setUp(recorded(4), [NO_SUCH_UPLOAD_REPLY, headReply(), sniffReply("mp4"), JOB_CREATED]);
    expect((await bodyOf(await call({ reports: [] }))).body).toEqual({ status: "processing" });
    expect(world.events).toEqual(["BEGIN", "COMMIT", LIST, HEAD, SNIFF, "BEGIN", "COMMIT", CREATE_JOB]);
    expect(world.state().audit).toHaveLength(1);
  });

  it("answers failed when CreateJob is refused: the render is error and the asset failed, logged by event and route alone", async () => {
    const { world } = setUp(recorded(3), [...TO_SNIFF, JOB_REFUSED]);
    expect(await answerOf(await call(LAST_REPORT))).toEqual([200, NO_STORE, { status: "failed", error: CREATE_JOB_FAILED }]);
    expect(statusOf(world)).toBe("failed");
    expect(world.state().renders.map(({ status, errorCode, errorMessage }) => [status, errorCode, errorMessage]))
      .toEqual([["error", "create_job_failed", CREATE_JOB_FAILED]]);
    expect(world.events).toEqual([...UP_TO_SNIFF, "BEGIN", "COMMIT", CREATE_JOB, "BEGIN", "COMMIT"]);
    expect(noAwsInsideTransactions(world.events)).toBe(true);
    expect(logged()).toEqual([{ event: "media_create_job_failed", route: "upload_complete" }]);
  });
});

describe("POST /api/media/uploads/<assetId>/complete/: an upload that breaks the rules", () => {
  it.each<readonly [string, number, CannedResponse, number]>([
    ["gap", 2, GAP, 4],
    ["size_mismatch", 2, listedReply([[1, 16 * MIB], [2, 16 * MIB], [3, 16 * MIB]]), 3],
  ])("aborts and rejects an upload whose parts fail the check (%s), answering why", async (reason, upTo, listed, last) => {
    const { world, s3 } = setUp(recorded(upTo), [listed, NO_CONTENT]);
    expect(await answerOf(await call({ reports: [reportOf(last)] }))).toEqual([200, NO_STORE, { status: "rejected", reason }]);
    expect([statusOf(world), world.events, world.state().renders]).toEqual(["rejected", ["BEGIN", "COMMIT", LIST, ABORT], []]);
    expect(s3.requests[1]).toMatchObject({ method: "DELETE", query: { uploadId: uploadIdOf(ASSET) } });
  });

  it("still rejects the upload when the abort fails, logging the abort by the asset's id and the error's name", async () => {
    const { world } = setUp(recorded(2), [GAP, ACCESS_DENIED]);
    expect((await bodyOf(await call({ reports: [reportOf(4)] }))).body).toEqual({ status: "rejected", reason: "gap" });
    expect(statusOf(world)).toBe("rejected");
    expect(logged()).toEqual([{ event: "media_abort_failed", route: "upload_complete", assetId: ASSET, error: "AccessDenied" }]);
  });

  it("answers 409 replaced when another call moved the upload before it could be rejected", async () => {
    const { world } = setUp(recorded(2), [GAP, NO_CONTENT], { overrides: [[SQL.moveAsset, []]] });
    expect(await answerOf(await call({ reports: [reportOf(4)] }))).toEqual([409, NO_STORE, REPLACED]);
    expect(world.events).toEqual(["BEGIN", "COMMIT", LIST, ABORT]);
  });

  it("deletes an original whose first bytes show another container, then rejects it as wrong_file_type (K4b)", async () => {
    const { world, s3 } = setUp(recorded(3), [listedReply(), COMPLETED_REPLY, sniffReply("webm"), NO_CONTENT]);
    expect(await answerOf(await call(LAST_REPORT))).toEqual([200, NO_STORE, { status: "rejected", reason: "wrong_file_type" }]);
    expect([statusOf(world), world.events, world.state().renders]).toEqual(["rejected", [...UP_TO_SNIFF, DELETE_OBJECT], []]);
    expect(deleteOf(s3.requests[3])).toEqual(["DELETE", `/${keyOf(ASSET)}`, false]);
  });

  it("answers 502 when that delete fails, leaving the upload as it was so complete can run again", async () => {
    const { world } = setUp(recorded(3), [listedReply(), COMPLETED_REPLY, sniffReply("webm"), ACCESS_DENIED]);
    expect(await answerOf(await call(LAST_REPORT))).toEqual([502, NO_STORE, UNAVAILABLE]);
    expect(statusOf(world)).toBe("uploading");
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "upload_complete", error: "AccessDenied", httpStatus: 403 }]);
  });
});

describe("POST /api/media/uploads/<assetId>/complete/: races and failures", () => {
  it("answers 409 upload_gone when S3 holds neither the upload nor its object, and ends the upload", async () => {
    const { world } = setUp(recorded(3), [NO_SUCH_UPLOAD_REPLY, NOT_FOUND]);
    const body = { error: "This upload is no longer in storage. Start it again.", code: "upload_gone" };
    expect(await answerOf(await call(LAST_REPORT))).toEqual([409, NO_STORE, body]);
    expect([statusOf(world), world.events]).toEqual(["deleting", ["BEGIN", "COMMIT", LIST, HEAD]]);
  });

  it("answers 409 replaced when the upload is gone and another call already moved it on", async () => {
    const { world } = setUp(recorded(3), [NO_SUCH_UPLOAD_REPLY, NOT_FOUND], { overrides: [[SQL.moveAsset, []]] });
    expect(await answerOf(await call(LAST_REPORT))).toEqual([409, NO_STORE, REPLACED]);
    expect(statusOf(world)).toBe("uploading");
  });

  it("answers 502 when ListParts fails, changing nothing", async () => {
    const { world } = setUp(recorded(3), [ACCESS_DENIED]);
    expect(await answerOf(await call(LAST_REPORT))).toEqual([502, NO_STORE, UNAVAILABLE]);
    expect([statusOf(world), world.events]).toEqual(["uploading", ["BEGIN", "COMMIT", LIST]]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "upload_complete", error: "AccessDenied", httpStatus: 403 }]);
  });

  // S3 may have completed it: a 503 to all 3 of the SDK's tries of the HeadObject leaves that open.
  it("answers 502 when the upload is gone and HeadObject can't tell whether its object is there, leaving it uploading", async () => {
    const unavailable: CannedResponse = { status: 503 };
    const { world } = setUp(recorded(3), [NO_SUCH_UPLOAD_REPLY, unavailable, unavailable, unavailable]);
    expect(await answerOf(await call(LAST_REPORT))).toEqual([502, NO_STORE, UNAVAILABLE]);
    expect([statusOf(world), world.events]).toEqual(["uploading", ["BEGIN", "COMMIT", LIST, HEAD, HEAD, HEAD]]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "upload_complete", error: "Unknown", httpStatus: 503 }]);
  });

  it("answers processing, with no second job, when another complete took the upload to processing first", async () => {
    const { world } = setUp(recorded(3), TO_SNIFF, { overrides: lockFinds("uploading", "processing") });
    expect(await answerOf(await call(LAST_REPORT))).toEqual([200, NO_STORE, { status: "processing" }]);
    expect([world.events, world.state().renders, world.state().audit]).toEqual([[...UP_TO_SNIFF, "BEGIN", "ROLLBACK"], [], []]);
  });

  it.each<AssetStatus | null>(["deleting", "rejected", null])(
    "deletes the original S3 just completed when the asset ended first (%s), then answers 409 replaced (C31)",
    async (status) => {
      const { world, s3 } = setUp(recorded(3), [...TO_SNIFF, NO_CONTENT], { overrides: lockFinds("uploading", status) });
      expect(await answerOf(await call(LAST_REPORT))).toEqual([409, NO_STORE, REPLACED]);
      expect(world.events).toEqual([...UP_TO_SNIFF, "BEGIN", "ROLLBACK", DELETE_OBJECT]);
      expect(deleteOf(s3.requests[3])).toEqual(["DELETE", `/${keyOf(ASSET)}`, false]);
      expect(world.state().renders).toEqual([]);
    },
  );

  it("logs a failed delete of that original by the asset's id and the error's name, and the answer stands", async () => {
    setUp(recorded(3), [...TO_SNIFF, ACCESS_DENIED], { overrides: lockFinds("uploading", "deleting") });
    expect((await call(LAST_REPORT)).status).toBe(409);
    expect(logged()).toEqual([{ event: "media_delete_failed", route: "upload_complete", assetId: ASSET, error: "AccessDenied" }]);
  });

  // The gate saw the lesson's link, but a course save removed the lesson or its media row (2.7, C34),
  // or a course delete took the link with it, before the transaction locked the link: no render and no
  // paid job. A replace or a DELETE moves the upload to deleting in the same transaction that unlinks
  // it: the C31 path above.
  it("ends the upload and deletes the original S3 just completed when its lesson stopped waiting for it", async () => {
    const { world, s3 } = setUp(recorded(3), [...TO_SNIFF, NO_CONTENT], { overrides: [[SQL.lockPending, []]] });
    expect(await answerOf(await call(LAST_REPORT))).toEqual([409, NO_STORE, REPLACED]);
    expect(world.events).toEqual([...UP_TO_SNIFF, "BEGIN", "ROLLBACK", DELETE_OBJECT]);
    expect(deleteOf(s3.requests[3])).toEqual(["DELETE", `/${keyOf(ASSET)}`, false]);
    expect([statusOf(world), world.state().renders, world.state().audit]).toEqual(["deleting", [], []]);
  });

  it("answers 409 replaced, deleting nothing, when another call ended that upload before this one could", async () => {
    const { world } = setUp(recorded(3), TO_SNIFF, { overrides: [[SQL.lockPending, []], [SQL.moveAsset, []]] });
    expect(await answerOf(await call(LAST_REPORT))).toEqual([409, NO_STORE, REPLACED]);
    expect(world.events).toEqual([...UP_TO_SNIFF, "BEGIN", "ROLLBACK"]);
    expect([statusOf(world), world.state().renders, world.state().audit]).toEqual(["uploading", [], []]);
  });
});
