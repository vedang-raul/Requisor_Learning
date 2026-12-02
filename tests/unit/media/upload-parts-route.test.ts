// POST /api/media/uploads/<assetId>/parts/ (build 2.5b; plan task 2.5; pre-flight C28 and C33):
// records the browser's part reports and signs the next part URLs, each for its planned length
// (K5e). Reports and wanted parts are held to the plan before any write. Once a call wants a part
// past the first 8, ListParts is checked first, and an upload that broke the rules is aborted and
// rejected. An upload started 3 days ago or more is ended. upload-step-gate.test.ts covers the gate
// it shares with complete.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import type { AssetStatus, MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST, runtime } from "@/app/api/media/uploads/[assetId]/parts/route";
import { owner } from "./fixtures/authorization";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables } from "./fixtures/settings";
import { ACCESS_DENIED, NO_CONTENT, listedReply, reportOf, storedOf, type ListedPart } from "./fixtures/upload-replies";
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
const ABORT = "s3:AbortMultipartUpload";
/** 200 MiB in 16 MiB parts: twelve whole parts and an 8 MiB tail, so a call can want a part past 8. */
const LARGE = 200 * MIB;
const EIGHT_PARTS: readonly ListedPart[] = Array.from({ length: 8 }, (_, index): ListedPart => [index + 1, 16 * MIB]);

const pending = (status: AssetStatus, changes: Partial<AssetState> = {}): WorldState =>
  startState({ assets: [assetState(ASSET, status, changes)], links: [pendingFor(ASSET)] });

function setUp(state: WorldState, replies: readonly CannedResponse[] = [], options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

const call = (body: unknown): Promise<Response> => POST(stepRequest("parts", ASSET, body), paramsOf(ASSET));
const statusOf = (world: World): AssetStatus | undefined => world.state().assets.find((asset) => asset.id === ASSET)?.status;
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);

/** A signed part's URL: the bucket's own host and the original's key, signed for its length and for 15 minutes. */
function expectSignedUrl(url: unknown, partNumber: number): void {
  const parsed = new URL(String(url));
  expect([parsed.hostname, parsed.pathname]).toEqual(["test-originals.s3.us-east-2.amazonaws.com", `/${keyOf(ASSET)}`]);
  const query = parsed.searchParams;
  expect([query.get("partNumber"), query.get("uploadId"), query.get("X-Amz-Expires")]).toEqual([String(partNumber), uploadIdOf(ASSET), "900"]);
  expect(query.get("X-Amz-SignedHeaders")).toBe("content-length;host");
}

it("runs on Node", () => {
  expect(runtime).toBe("nodejs");
});

describe("POST /api/media/uploads/<assetId>/parts/: recording and signing", () => {
  it("records the reports, moves a fresh upload to uploading with the first one, and signs the wanted parts", async () => {
    const { world, s3 } = setUp(pending("awaiting_upload"));
    const response = await call({ reports: [reportOf(1)], want: [2, 3, 4] });
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([200, NO_STORE]);
    const { body, keys } = await bodyOf(response);
    expect(keys).toEqual(["parts"]);
    const parts = body.parts as readonly { readonly partNumber: number; readonly size: number; readonly url: string }[];
    expect(parts.map(({ partNumber, size }) => [partNumber, size])).toEqual([[2, 16 * MIB], [3, 16 * MIB], [4, 2 * MIB]]);
    parts.forEach((part) => expectSignedUrl(part.url, part.partNumber));
    expect([statusOf(world), world.state().parts]).toEqual(["uploading", [storedOf(ASSET, 1)]]);
    // Presigning sends nothing, and no ListParts is due while every wanted part is among the first 8.
    expect([world.events, s3.requests]).toEqual([["BEGIN", "COMMIT"], []]);
  });

  it("signs the first parts before any report, leaving a fresh upload awaiting its first part", async () => {
    const { world } = setUp(pending("awaiting_upload"));
    const response = await call({ reports: [], want: [1, 2, 3, 4] });
    expect(((await bodyOf(response)).body.parts as readonly unknown[]).length).toBe(4);
    expect([statusOf(world), world.state().parts]).toEqual(["awaiting_upload", []]);
  });

  it("records the last reports and signs nothing when nothing is wanted", async () => {
    const { world } = setUp(pending("uploading"));
    const response = await call({ reports: [reportOf(3), reportOf(4)], want: [] });
    expect([response.status, (await bodyOf(response)).body]).toEqual([200, { parts: [] }]);
    expect(world.state().parts).toEqual([storedOf(ASSET, 3), storedOf(ASSET, 4)]);
  });

  it("checks ListParts first once a call wants a part past the first 8, then signs while the parts keep the rules", async () => {
    const { world, s3 } = setUp(pending("uploading", { sizeBytes: LARGE }), [listedReply(EIGHT_PARTS)]);
    const response = await call({ reports: [], want: [9, 13] });
    const parts = (await bodyOf(response)).body.parts as readonly { readonly partNumber: number; readonly size: number }[];
    expect(parts.map(({ partNumber, size }) => [partNumber, size])).toEqual([[9, 16 * MIB], [13, 8 * MIB]]);
    expect(world.events).toEqual(["BEGIN", "COMMIT", LIST]);
    expect(s3.requests[0]).toMatchObject({ method: "GET", path: `/${keyOf(ASSET)}`, query: { uploadId: uploadIdOf(ASSET) } });
    expect(s3.requests[0].headers["x-amz-expected-bucket-owner"]).toBe("111122223333");
  });
});

describe("POST /api/media/uploads/<assetId>/parts/: an upload that broke the rules (C33)", () => {
  it.each<readonly [string, readonly ListedPart[]]>([
    ["part_too_large", [[1, 17 * MIB]]],
    ["too_many_parts", [[1, 16 * MIB], [1025, 16 * MIB]]],
  ])("aborts and rejects an upload whose parts break the rules (%s)", async (reason, listed) => {
    const { world, s3 } = setUp(pending("uploading", { sizeBytes: LARGE }), [listedReply(listed), NO_CONTENT]);
    const response = await call({ reports: [], want: [9] });
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([409, NO_STORE]);
    expect((await bodyOf(response)).body).toEqual({ error: "The upload broke the upload rules and was stopped.", code: "rejected", reason });
    expect(statusOf(world)).toBe("rejected");
    expect(world.events).toEqual(["BEGIN", "COMMIT", LIST, ABORT]);
    expect(s3.requests[1]).toMatchObject({ method: "DELETE", query: { uploadId: uploadIdOf(ASSET) } });
  });

  it("answers 409 replaced when another call moved the upload first, and still aborts it", async () => {
    const overrides = [[SQL.moveAsset, []]] as const;
    const { world } = setUp(pending("uploading", { sizeBytes: LARGE }), [listedReply([[1, 17 * MIB]]), NO_CONTENT], { overrides });
    const response = await call({ reports: [], want: [9] });
    expect([response.status, (await bodyOf(response)).body]).toEqual([409, { error: "This upload was replaced or cancelled.", code: "replaced" }]);
    expect(world.events.slice(-1)).toEqual([ABORT]);
  });

  it("answers 502 when ListParts fails, signing nothing and changing nothing", async () => {
    const { world } = setUp(pending("uploading", { sizeBytes: LARGE }), [ACCESS_DENIED]);
    const response = await call({ reports: [], want: [9] });
    expect([response.status, (await bodyOf(response)).body]).toEqual([502, { error: "Lecture video is not available right now." }]);
    expect(statusOf(world)).toBe("uploading");
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "upload_parts", error: "AccessDenied", httpStatus: 403 }]);
  });
});

describe("POST /api/media/uploads/<assetId>/parts/: refusals", () => {
  it("answers 400 to a wanted part past the plan, before any write", async () => {
    const { world, s3 } = setUp(pending("awaiting_upload"));
    const response = await call({ reports: [reportOf(1)], want: [5] });
    expect([response.status, (await bodyOf(response)).body]).toEqual([400, { error: "The parts asked for don't match the upload's parts." }]);
    expect([world.events, s3.requests, statusOf(world), world.state().parts]).toEqual([[], [], "awaiting_upload", []]);
  });

  it("answers 400 to a report whose size is off the plan, before any write", async () => {
    const { world } = setUp(pending("uploading"));
    const response = await call({ reports: [reportOf(4, 16 * MIB)], want: [] });
    expect([response.status, (await bodyOf(response)).body]).toEqual([400, { error: "A part report doesn't match the upload's parts." }]);
    expect([world.events, world.state().parts]).toEqual([[], []]);
  });

  it("ends an upload started 3 days ago or more: 409 expired, the upload deleting and aborted", async () => {
    const { world, s3 } = setUp(pending("uploading", { stale: true }), [NO_CONTENT]);
    const response = await call({ reports: [reportOf(1)], want: [2] });
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([409, NO_STORE]);
    expect((await bodyOf(response)).body).toEqual({ error: "This upload was started 3 days ago or more. Start it again.", code: "expired" });
    expect([statusOf(world), world.events, world.state().parts]).toEqual(["deleting", [ABORT], []]);
    expect(s3.requests[0]).toMatchObject({ method: "DELETE", path: `/${keyOf(ASSET)}`, query: { uploadId: uploadIdOf(ASSET) } });
  });

  it.each<AssetStatus>(["uploaded", "processing", "rejected"])("answers 409 wrong_state to an upload that is %s, writing nothing", async (status) => {
    const { world, s3 } = setUp(pending(status));
    const response = await call({ reports: [reportOf(1)], want: [2] });
    expect([response.status, (await bodyOf(response)).body]).toEqual([409, { error: "This upload is no longer taking parts.", code: "wrong_state" }]);
    expect([world.events, s3.requests, statusOf(world), world.state().parts]).toEqual([["BEGIN", "ROLLBACK"], [], status, []]);
  });

  it("answers the generic 500 when the database fails, logging only the error's name", async () => {
    const { s3 } = setUp(pending("uploading"), [], { overrides: [[SQL.getAsset, new Error("connection to 10.0.0.5 reset")]] });
    const response = await call({ reports: [], want: [1] });
    expect([response.status, (await bodyOf(response)).body]).toEqual([500, { error: "Lecture video is not available right now." }]);
    expect([logged(), s3.requests]).toEqual([[{ event: "media_route_failed", route: "upload_parts", error: "Error" }], []]);
  });

  it("runs every AWS call outside the transaction", async () => {
    const { world } = setUp(pending("uploading", { sizeBytes: LARGE }), [listedReply([[1, 17 * MIB]]), NO_CONTENT]);
    await call({ reports: [reportOf(1)], want: [9] });
    expect(noAwsInsideTransactions(world.events)).toBe(true);
  });
});
