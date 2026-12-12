// startRenderJob (build 2.5b; plan task 2.5; pre-flight C27, C30 and K4d; E1): a queued render's
// CreateJob under the render's single-flight claim, an edit render's clipped to its kept spans. The
// claim comes before the request, the job id is adopted after it, and a refused CreateJob fails the
// render and moves a processing asset to failed with it. A job id another instance adopted first is
// logged by event and route alone. The real clients.ts runs with made-up credentials and a capturing
// handler, so nothing can reach AWS (rule 16).
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import type { MediaConfig } from "@/lib/media/types";
import { startRenderJob, type RenderJobInput, type RenderJobPool } from "@/lib/server/media/render-jobs";
import type { MediaRoute } from "@/lib/server/media/route-gates";
import { isRefusalOf, loose } from "./fixtures/errors";
import { JOB_ID } from "./fixtures/mediaconvert";
import { CONTENT_KEY, captureConsole, currentSettings, useRouteEnvironment } from "./fixtures/playback";
import {
  ASSET, OTHER_RENDER, RENDER, fakeClient, fold, poolConnect, poolQuery, rejectionOf, resetPool, type FakeClient, type Row,
} from "./fixtures/repository";
import { TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, type CannedResponse, type CapturedRequest } from "./fixtures/s3";
import { restoreSettingsVariables } from "./fixtures/settings";

const mockClientOptions: { current: { credentials?: StaticCredentials; requestHandler?: unknown } } = { current: {} };
jest.mock("@/lib/media/s3-client", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/s3-client")>("@/lib/media/s3-client");
  return { ...actual, createS3Client: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createS3Client(cfg, loose(mockClientOptions.current))) };
});
jest.mock("@/lib/media/jobs", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/jobs")>("@/lib/media/jobs");
  return {
    ...actual,
    createMediaConvertClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createMediaConvertClient(cfg, loose(mockClientOptions.current))),
  };
});

isolateAwsEnvironment();
restoreSettingsVariables();
useRouteEnvironment();
const output = captureConsole();

beforeEach(resetPool);
afterEach(() => jest.restoreAllMocks());

const MARK_CHECKED = "UPDATE media_renders SET checked_at = NOW()";
const MARK_SUBMITTED = "UPDATE media_renders SET status = 'submitted', job_id = $2";
const LATEST = "SELECT id, status, job_id, content_key_wrapped";
const LOCK = "SELECT a.id FROM media_assets a JOIN media_renders r";
const MOVE_RENDER = "UPDATE media_renders SET status = $2, error_code = $3";
const MOVE_ASSET = "UPDATE media_assets SET status = $2";
const CREATE_JOB = "mc:POST /2017-08-29/jobs";
const ROUTE: MediaRoute = "upload_complete";
const SOURCE_KEY = `dev-test/assets/${ASSET}/source.mp4`;

const JOB_CREATED: CannedResponse = { status: 201, headers: { "content-type": "application/json" }, body: JSON.stringify({ job: { id: JOB_ID } }) };
/** MediaConvert's refusal, with prose that names the account as AWS's can; BadRequestException is never retried. */
const REFUSED: CannedResponse = {
  status: 400,
  headers: { "content-type": "application/json", "x-amzn-errortype": "BadRequestException" },
  body: JSON.stringify({ message: "arn:aws:iam::111122223333:role/test-mediaconvert can't be passed" }),
};

type Setup = { readonly claimed?: boolean; readonly adopted?: boolean; readonly latest?: Row | null; readonly renderMoves?: boolean };
type Run = {
  readonly client: FakeClient;
  readonly timeline: readonly string[];
  readonly requests: readonly CapturedRequest[];
  /** The abort signal each MediaConvert try was handed. */
  readonly signals: readonly unknown[];
};

// MediaConvert's JSON body is a Uint8Array subclass whose string methods print an SDK warning; decoding it is quiet.
const decoded = (body: unknown): unknown => (body instanceof Uint8Array ? new TextDecoder().decode(body) : body);

/** The pool's statements and MediaConvert's requests in one timeline, with the database answering as the test sets it up. */
function setUp(replies: readonly CannedResponse[], { claimed = true, adopted = true, latest = null, renderMoves = true }: Setup = {}): Run {
  const timeline: string[] = [];
  const client = fakeClient([
    [MARK_CHECKED, claimed ? [{ id: RENDER }] : []],
    [MARK_SUBMITTED, adopted ? [{ id: RENDER }] : []],
    [LATEST, latest === null ? [] : [latest]],
    [LOCK, [{ id: ASSET }]],
    [MOVE_RENDER, renderMoves ? [{ id: RENDER }] : []],
    [MOVE_ASSET, [{ id: ASSET }]],
  ]);
  const query = async (sql: string, params?: readonly unknown[]) => {
    timeline.push(fold(sql));
    return client.query(sql, params);
  };
  poolQuery.mockImplementation(query);
  poolConnect.mockResolvedValue({ query, release: client.release });
  const capture = capturingHandler(...replies);
  const signals: unknown[] = [];
  // As the SDK's own handler does, an aborted signal is refused before anything is sent.
  const handle = (request: Parameters<typeof capture.handler.handle>[0], options: { readonly abortSignal?: AbortSignal } = {}) => {
    timeline.push(`mc:${request.method} ${request.path}`);
    signals.push(options.abortSignal);
    if (options.abortSignal?.aborted === true) return Promise.reject(Object.assign(new Error("Request aborted"), { name: "AbortError" }));
    return capture.handler.handle({ ...request, body: decoded(request.body) });
  };
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: { handle } };
  return { client, timeline, requests: capture.requests, signals };
}

const input = (changes: Partial<Record<keyof RenderJobInput, unknown>> = {}): RenderJobInput => loose<RenderJobInput>({
  assetId: ASSET, renderId: RENDER, sourceKey: SOURCE_KEY, contentKey: CONTENT_KEY, ...changes,
});
const start = (job: RenderJobInput = input()): Promise<string> => startRenderJob(currentSettings().media, job, ROUTE);
const steps = (run: Run): readonly string[] =>
  run.timeline.map((step) => [MARK_CHECKED, MARK_SUBMITTED, LATEST, LOCK, MOVE_RENDER, MOVE_ASSET].find((key) => step.includes(key)) ?? step);
const paramsOf = (run: Run, key: string): readonly unknown[] | undefined => run.client.calls.find((call) => call.sql.includes(key))?.params;
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);

describe("startRenderJob: a job that starts", () => {
  it("claims the render, sends its CreateJob, then adopts the job id", async () => {
    const run = setUp([JOB_CREATED]);
    expect(await start()).toBe("submitted");
    expect(steps(run)).toEqual([MARK_CHECKED, CREATE_JOB, MARK_SUBMITTED]);
    expect([paramsOf(run, MARK_CHECKED), paramsOf(run, MARK_SUBMITTED)]).toEqual([[RENDER], [RENDER, JOB_ID]]);
    expect(run.requests.map((request) => request.hostname)).toEqual(["mediaconvert.us-east-2.amazonaws.com"]);
    expect(output.lines()).toEqual([]);
  });

  it("sends the render's id as the ClientRequestToken, its content key, and a clip a second past the cap", async () => {
    const run = setUp([JOB_CREATED]);
    await start();
    const body = JSON.parse(run.requests[0].body ?? "{}") as { readonly clientRequestToken?: unknown };
    expect(body.clientRequestToken).toBe(RENDER);
    expect(run.requests[0].body).toContain(`"staticKeyValue":"${CONTENT_KEY.toString("hex")}"`);
    expect(run.requests[0].body).toContain(`"endTimecode":"00:30:01:00"`);
    expect(run.requests[0].body).toContain(`"fileInput":"s3://test-originals/${SOURCE_KEY}"`);
  });

  it("passes an edit render's kept spans to the job", async () => {
    const run = setUp([JOB_CREATED]);
    const kept = [{ startMs: 0, endMs: 60_000 }, { startMs: 120_000, endMs: 180_000 }];
    expect(await start(loose<RenderJobInput>({ ...input(), kept }))).toBe("submitted");
    type Sent = { readonly settings?: { readonly inputs?: readonly { readonly inputClippings?: unknown }[] } };
    const body = JSON.parse(run.requests[0].body ?? "{}") as Sent;
    // One clip per span, both ends included, and no cap clip.
    expect(body.settings?.inputs?.[0]?.inputClippings).toEqual([
      { startTimecode: "00:00:00:00", endTimecode: "00:00:59:29" }, { startTimecode: "00:02:00:00", endTimecode: "00:02:59:29" },
    ]);
  });

  // The TK design's T5: a video's full-length copy writes the 360p rung alone and the M4A, with no posters, and keeps
  // the cap clip. render-jobs passes copy on as it passes kept, and the profile checks it.
  it("passes a full-length copy's copy: true to the job: one HLS rendition, the M4A, no posters, and the cap clip", async () => {
    const run = setUp([JOB_CREATED]);
    expect(await start(input({ copy: true }))).toBe("submitted");
    type Group = { readonly name?: string; readonly outputs?: readonly { readonly nameModifier?: string; readonly extension?: string }[] };
    type Sent = { readonly settings?: { readonly inputs?: readonly { readonly inputClippings?: unknown }[]; readonly outputGroups?: readonly Group[] } };
    const body = JSON.parse(run.requests[0].body ?? "{}") as Sent;
    const groups = body.settings?.outputGroups ?? [];
    expect(groups.map((group) => group.name)).toEqual(["HLS", "Audio extract"]);
    expect(groups.map((group) => (group.outputs ?? []).map((out) => out.nameModifier ?? out.extension))).toEqual([["_360p"], ["m4a"]]);
    expect(body.settings?.inputs?.[0]?.inputClippings).toEqual([{ endTimecode: "00:30:01:00" }]);
  });

  it("starts nothing while another instance holds the render's claim", async () => {
    const run = setUp([], { claimed: false });
    expect(await start()).toBe("claimed_elsewhere");
    expect([steps(run), run.requests]).toEqual([[MARK_CHECKED], []]);
  });
});

describe("startRenderJob: a CreateJob that fails", () => {
  it.each<readonly [string, CannedResponse]>([
    ["refuses it", REFUSED],
    ["answers with no job id", { status: 201, headers: { "content-type": "application/json" }, body: "{}" }],
  ])("fails the render and its asset in one transaction when MediaConvert %s", async (_label, reply) => {
    const run = setUp([reply]);
    expect(await start()).toBe("failed");
    expect(steps(run)).toEqual([MARK_CHECKED, CREATE_JOB, "BEGIN", LOCK, MOVE_RENDER, MOVE_ASSET, "COMMIT"]);
    const message = "The video couldn't be sent for processing. Try again.";
    expect(paramsOf(run, MOVE_RENDER)).toEqual([RENDER, "error", "create_job_failed", message, ["queued"]]);
    expect(paramsOf(run, MOVE_ASSET)).toEqual([ASSET, "failed", ["processing"]]);
    expect(logged()).toEqual([{ event: "media_create_job_failed", route: ROUTE }]);
  });

  it("logs no AWS text, id or key", async () => {
    setUp([REFUSED]);
    await start();
    expect(output.lines().join("\n")).not.toMatch(new RegExp(`arn:|111122223333|${ASSET}|${RENDER}|${CONTENT_KEY.toString("hex")}`));
  });

  it("answers moved_on when the render moved on before it could be failed", async () => {
    const run = setUp([REFUSED], { renderMoves: false });
    expect(await start()).toBe("moved_on");
    expect(steps(run).slice(-2)).toEqual([MOVE_RENDER, "ROLLBACK"]);
  });
});

// CreateJob ends within 12 seconds, inside the render's 15-second claim, so no second call for the
// render can claim it while this one is still sending; latestRender's 38-second window plus these
// 12 seconds keep every try inside MediaConvert's 60 seconds for the token.
describe("startRenderJob: CreateJob's time bound", () => {
  it("sends CreateJob with a signal that aborts it after 12 seconds", async () => {
    const timeout = jest.spyOn(AbortSignal, "timeout");
    const run = setUp([JOB_CREATED]);
    expect(await start()).toBe("submitted");
    expect(timeout.mock.calls).toEqual([[12_000]]);
    expect(run.signals).toHaveLength(1);
    expect(run.signals[0]).toBe(timeout.mock.results[0]?.value);
  });

  it("fails the render once when the bound aborts CreateJob, with no second try", async () => {
    jest.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    const run = setUp([JOB_CREATED, JOB_CREATED]);
    expect(await start()).toBe("failed");
    expect(steps(run)).toEqual([MARK_CHECKED, CREATE_JOB, "BEGIN", LOCK, MOVE_RENDER, MOVE_ASSET, "COMMIT"]);
    expect([run.requests, logged()]).toEqual([[], [{ event: "media_create_job_failed", route: ROUTE }]]);
  });
});

describe("startRenderJob: a job id another instance adopted first (K4d)", () => {
  // latestRender reads the render's kind and edit since the recorder's trim (the TK design's T7): a transcode here.
  const latestRow = (changes: Row = {}): Row => ({
    id: RENDER, status: "submitted", job_id: JOB_ID, content_key_wrapped: Buffer.alloc(45), kind: "transcode", edit: null, resendable: false,
    ...changes,
  });

  it("counts the render as submitted when it already follows this same job", async () => {
    const run = setUp([JOB_CREATED], { adopted: false, latest: latestRow() });
    expect(await start()).toBe("submitted");
    expect(steps(run)).toEqual([MARK_CHECKED, CREATE_JOB, MARK_SUBMITTED, LATEST]);
    expect(paramsOf(run, LATEST)).toEqual([ASSET]);
    expect(output.lines()).toEqual([]);
  });

  it.each<readonly [string, Row]>([
    ["a trimmed take's first version", { kind: "edit", edit: { kept: [{ startMs: 4000, endMs: 751_000 }], origin: "take" } }],
    ["a version with the editor's state", { kind: "edit", edit: { kept: [{ startMs: 0, endMs: 60_000 }], editor: { version: 1 } } }],
  ])("counts %s as submitted when it already follows this same job", async (_label, changes) => {
    setUp([JOB_CREATED], { adopted: false, latest: latestRow(changes) });
    expect(await start(input({ kept: [{ startMs: 0, endMs: 60_000 }] }))).toBe("submitted");
    expect(output.lines()).toEqual([]);
  });

  it.each<readonly [string, Row | null]>([
    ["follows another job", latestRow({ job_id: "1671476818694-other1" })],
    ["is another render", latestRow({ id: OTHER_RENDER })],
    ["can't be found", null],
  ])("logs media_job_not_adopted with no ids when the render %s", async (_label, latest) => {
    setUp([JOB_CREATED], { adopted: false, latest });
    expect(await start()).toBe("moved_on");
    expect(logged()).toEqual([{ event: "media_job_not_adopted", route: ROUTE }]);
    expect(output.lines().join("\n")).not.toMatch(new RegExp(`${ASSET}|${RENDER}|${JOB_ID}`));
  });
});

describe("startRenderJob: what it refuses before it claims", () => {
  it.each<readonly [string, unknown, string]>([
    ["no object", null, "input"],
    ["a bad asset id", { assetId: "x" }, "input.assetId"],
    ["a bad render id", { renderId: "x" }, "input.renderId"],
    ["a key that isn't 16 bytes", { contentKey: Buffer.alloc(32) }, "input.contentKey"],
    ["a key as text", { contentKey: CONTENT_KEY.toString("hex") }, "input.contentKey"],
    ["a source key that isn't text", { sourceKey: 7 }, "input.sourceKey"],
    ["another asset's original", { sourceKey: `dev-test/assets/${RENDER}/source.mp4` }, "sourceKey"],
    ["kept spans that aren't normalized", { kept: [{ startMs: 0, endMs: 1_000 }, { startMs: 1_000, endMs: 2_000 }] }, "kept"],
    ["a copy with kept spans", { copy: true, kept: [{ startMs: 0, endMs: 1_000 }] }, "copy"],
    ["a copy that isn't true", { copy: "yes" }, "copy"],
  ])("refuses %s", async (_label, changes, field) => {
    const job = changes === null ? loose<RenderJobInput>(null) : input(changes as Partial<Record<keyof RenderJobInput, unknown>>);
    const run = setUp([JOB_CREATED]);
    expect(isRefusalOf(await rejectionOf(() => start(job)), field)).toBe(true);
    expect([run.timeline, run.requests]).toEqual([[], []]);
  });

  it("refuses bad settings, a bad route and a bad pool", async () => {
    const run = setUp([JOB_CREATED]);
    const cfg = currentSettings().media;
    expect(isRefusalOf(await rejectionOf(() => startRenderJob(loose<MediaConfig>(null), input(), ROUTE)), "cfg")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => startRenderJob(cfg, input(), loose<MediaRoute>("upload"))), "route")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => startRenderJob(cfg, input(), ROUTE, loose<RenderJobPool>({ query: jest.fn() }))), "pool")).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => startRenderJob(cfg, input(), ROUTE, loose<RenderJobPool>(null))), "pool")).toBe(true);
    expect([run.timeline, run.requests]).toEqual([[], []]);
  });
});
