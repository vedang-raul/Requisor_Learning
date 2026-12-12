// startCopy (the TK design's T10): the full-length copy of a take the recorder trimmed. It makes the copy's render id
// and a content key wrapped for it, queues the copy in one transaction (copy-render.ts), and only once that has
// committed (P15) sends the render's CreateJob with copy: true and no kept spans, so lecture-v1 writes the 360p rung
// and the M4A alone, at the cap clip (T5). A refused copy sends nothing. The real copy-render.ts, render-jobs.ts and
// clients.ts run, with made-up credentials and a capturing handler, so nothing can reach AWS (rule 16).
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import { unwrapContentKey } from "@/lib/media/content-keys";
import { isUuid } from "@/lib/media/keys";
import type { MediaConfig } from "@/lib/media/types";
import { startCopy } from "@/lib/server/media/copy-jobs";
import type { MediaSettings } from "@/lib/server/media/settings";
import { isRefusalOf, loose } from "./fixtures/errors";
import { JOB_ID } from "./fixtures/mediaconvert";
import { captureConsole, currentSettings, useRouteEnvironment } from "./fixtures/playback";
import {
  ASSET, LESSON, OTHER_RENDER, OWNER, fakeClient, fold, poolConnect, poolQuery, rejectionOf, resetPool, type Answers, type FakeClient, type Row,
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

// copy-render.ts's statements, each named by a part no other statement here holds.
const LESSON_LOCK = "SELECT lm.lesson_id, (lm.asset_id = $1) IS TRUE AS live FROM lesson_media lm";
const ASSET_LOCK = "SELECT status, source_key, current_render_id, owner_user_id FROM media_assets";
const COUNTS = "COUNT(*) FILTER (WHERE kind = 'transcode' AND status = 'complete') AS copies";
const INSERT_RENDER = "INSERT INTO media_renders";
const AUDIT = "INSERT INTO media_audit";
// render-jobs.ts's, and failRender's after a refused CreateJob.
const MARK_CHECKED = "UPDATE media_renders SET checked_at = NOW()";
const MARK_SUBMITTED = "UPDATE media_renders SET status = 'submitted', job_id = $2";
const LOCK = "SELECT a.id FROM media_assets a JOIN media_renders r";
const MOVE_RENDER = "UPDATE media_renders SET status = $2, error_code = $3";
const MOVE_ASSET = "UPDATE media_assets SET status = $2";
const KEYS = [LESSON_LOCK, ASSET_LOCK, COUNTS, INSERT_RENDER, AUDIT, MARK_CHECKED, MARK_SUBMITTED, LOCK, MOVE_RENDER, MOVE_ASSET];
const CREATE_JOB = "mc:POST /2017-08-29/jobs";
const QUEUE = ["BEGIN", LESSON_LOCK, ASSET_LOCK, COUNTS, INSERT_RENDER, AUDIT, "COMMIT"];

const SOURCE_KEY = `dev-test/assets/${ASSET}/source.webm`;
const JOB_CREATED: CannedResponse = { status: 201, headers: { "content-type": "application/json" }, body: JSON.stringify({ job: { id: JOB_ID } }) };
/** MediaConvert's refusal, with prose that names the account as AWS's can; BadRequestException is never retried. */
const REFUSED: CannedResponse = {
  status: 400,
  headers: { "content-type": "application/json", "x-amzn-errortype": "BadRequestException" },
  body: JSON.stringify({ message: "arn:aws:iam::111122223333:role/test-mediaconvert can't be passed" }),
};
/** The asset's renders as the copy's counts read them, by default the trimmed version alone. */
const counted = (changes: Row = {}): Row => ({ copies: "0", rendering: "0", over_cap: "0", copies_today: "0", copies_lately: "0", ...changes });

type Run = { readonly client: FakeClient; readonly timeline: readonly string[]; readonly requests: readonly CapturedRequest[] };

// MediaConvert's JSON body is a Uint8Array subclass whose string methods print an SDK warning; decoding it is quiet.
const decoded = (body: unknown): unknown => (body instanceof Uint8Array ? new TextDecoder().decode(body) : body);

/** The pool's statements and MediaConvert's requests in one timeline: a trimmed take live and ready, with no copy, unless the answers say otherwise. */
function setUp(replies: readonly CannedResponse[], answers: Answers = []): Run {
  const timeline: string[] = [];
  const client = fakeClient([
    ...answers,
    [LESSON_LOCK, [{ lesson_id: LESSON, live: true }]],
    [ASSET_LOCK, [{ status: "ready", source_key: SOURCE_KEY, current_render_id: OTHER_RENDER, owner_user_id: OWNER }]],
    [COUNTS, [counted()]],
    [MARK_CHECKED, (params) => [{ id: params[0] }]],
    [MARK_SUBMITTED, (params) => [{ id: params[0] }]],
    [LOCK, [{ id: ASSET }]],
    [MOVE_RENDER, (params) => [{ id: params[0] }]],
  ]);
  const query = async (sql: string, params?: readonly unknown[]) => {
    timeline.push(fold(sql));
    return client.query(sql, params);
  };
  poolQuery.mockImplementation(query);
  poolConnect.mockResolvedValue({ query, release: client.release });
  const capture = capturingHandler(...replies);
  const handle = (request: Parameters<typeof capture.handler.handle>[0]) => {
    timeline.push(`mc:${request.method} ${request.path}`);
    return capture.handler.handle({ ...request, body: decoded(request.body) });
  };
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: { handle } };
  return { client, timeline, requests: capture.requests };
}

const steps = (run: Run): readonly string[] => run.timeline.map((step) => KEYS.find((key) => step.includes(key)) ?? step);
const paramsOf = (run: Run, key: string): readonly unknown[] | undefined => run.client.calls.find((call) => call.sql.includes(key))?.params;
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);

type Group = { readonly name?: string; readonly outputs?: readonly { readonly nameModifier?: string; readonly extension?: string }[] };
type Input = { readonly inputClippings?: unknown; readonly fileInput?: string };
type Sent = {
  readonly clientRequestToken?: string;
  readonly settings?: { readonly inputs?: readonly Input[]; readonly outputGroups?: readonly Group[] };
};
const sentJob = (run: Run): Sent => JSON.parse(run.requests[0]?.body ?? "{}") as Sent;

describe("startCopy: the copy queued, then its job", () => {
  it("queues the copy, and only after its COMMIT claims the render and sends one CreateJob with copy: true and no kept spans", async () => {
    const run = setUp([JOB_CREATED]);
    expect(await startCopy(currentSettings(), ASSET)).toEqual({ ok: true, outcome: "submitted" });
    expect(steps(run)).toEqual([...QUEUE, MARK_CHECKED, CREATE_JOB, MARK_SUBMITTED]);
    const job = sentJob(run);
    const groups = job.settings?.outputGroups ?? [];
    // The 360p rung alone and the M4A, with no posters (lecture-v1's copy, T5)...
    expect(groups.map((group) => group.name)).toEqual(["HLS", "Audio extract"]);
    expect(groups.map((group) => (group.outputs ?? []).map((out) => out.nameModifier ?? out.extension))).toEqual([["_360p"], ["m4a"]]);
    // ...of the whole take up to the cap and its margin, the clip a first transcode takes: no kept span cuts it.
    expect(job.settings?.inputs?.[0]?.inputClippings).toEqual([{ endTimecode: "00:30:01:00" }]);
    expect(job.settings?.inputs?.[0]?.fileInput).toBe(`s3://test-originals/${SOURCE_KEY}`);
    expect(logged()).toEqual([]);
  });

  it("makes the render its job follows: a new id, the job's token, and a content key wrapped for that id alone", async () => {
    const run = setUp([JOB_CREATED]);
    await startCopy(currentSettings(), ASSET);
    const [renderId, assetId, kind, edit, status, wrapped] = paramsOf(run, INSERT_RENDER) ?? [];
    expect([isUuid(renderId), assetId, kind, edit, status]).toEqual([true, ASSET, "transcode", null, "queued"]);
    expect([paramsOf(run, MARK_CHECKED), paramsOf(run, MARK_SUBMITTED), sentJob(run).clientRequestToken]).toEqual([
      [renderId], [renderId, JOB_ID], renderId,
    ]);
    const key = unwrapContentKey(wrapped as Uint8Array, currentSettings().wrapSecrets, String(renderId));
    expect(run.requests[0].body).toContain(`"staticKeyValue":"${key.toString("hex")}"`);
  });

  it("makes a new render id and content key for each copy", async () => {
    const run = setUp([JOB_CREATED, JOB_CREATED]);
    await startCopy(currentSettings(), ASSET);
    await startCopy(currentSettings(), ASSET);
    const inserts = run.client.calls.filter((call) => call.sql.includes(INSERT_RENDER)).map((call) => call.params);
    expect(new Set(inserts.map((params) => params[0])).size).toBe(2);
    expect(Buffer.from(inserts[0][5] as Uint8Array).equals(Buffer.from(inserts[1][5] as Uint8Array))).toBe(false);
  });

  it("fails the copy when MediaConvert refuses its CreateJob, logged by event and route alone, and the live video stays as it is", async () => {
    const run = setUp([REFUSED]);
    expect(await startCopy(currentSettings(), ASSET)).toEqual({ ok: true, outcome: "failed" });
    expect(steps(run)).toEqual([...QUEUE, MARK_CHECKED, CREATE_JOB, "BEGIN", LOCK, MOVE_RENDER, MOVE_ASSET, "COMMIT"]);
    expect(paramsOf(run, MOVE_RENDER)?.slice(1, 3)).toEqual(["error", "create_job_failed"]);
    // From processing only, which the ready asset can't match (state.ts:53).
    expect(paramsOf(run, MOVE_ASSET)?.slice(1)).toEqual(["failed", ["processing"]]);
    expect(logged()).toEqual([{ event: "media_create_job_failed", route: "lesson_status" }]);
  });
});

describe("startCopy: a copy that isn't queued", () => {
  it.each<readonly [string, Answers, string]>([
    ["made in the last ten minutes", [[COUNTS, [counted({ copies_today: "1", copies_lately: "1" })]]], "too_soon"],
    ["already there", [[COUNTS, [counted({ copies: "1" })]]], "has_copy"],
    ["of a video that is no lesson's live one", [[LESSON_LOCK, []]], "not_live"],
  ])("sends nothing for a copy %s: no claim, no CreateJob", async (_label, answers, refused) => {
    const run = setUp([JOB_CREATED], answers);
    expect(await startCopy(currentSettings(), ASSET)).toEqual({ ok: false, refused });
    expect(steps(run).slice(-1)).toEqual(["ROLLBACK"]);
    expect([steps(run).filter((step) => step === MARK_CHECKED || step === INSERT_RENDER), run.requests]).toEqual([[], []]);
  });

  it("throws a fault in the transaction on, having sent nothing", async () => {
    const run = setUp([JOB_CREATED], [[COUNTS, new Error("connection to db.internal:5432 reset")]]);
    expect(await rejectionOf(() => startCopy(currentSettings(), ASSET))).toEqual(new Error("connection to db.internal:5432 reset"));
    expect(run.requests).toEqual([]);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["no settings", () => startCopy(loose<MediaSettings>(null), ASSET), "settings"],
    ["settings with no wrap secrets", () => startCopy(loose<MediaSettings>({ media: currentSettings().media }), ASSET), "settings"],
    ["a bad asset id", () => startCopy(currentSettings(), "x"), "assetId"],
  ])("refuses %s before any statement or request", async (_label, call, field) => {
    const run = setUp([JOB_CREATED]);
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect([run.timeline, run.requests]).toEqual([[], []]);
  });
});
