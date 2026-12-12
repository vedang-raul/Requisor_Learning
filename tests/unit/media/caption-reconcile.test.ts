// The status read's automatic captions (plan task 5.3b): caption-reconcile.ts starts a ready live
// video's one automatic job and moves its newest job on, with one Transcribe turn per read under one
// account-wide limiter and no transaction open during an AWS call. The job records are 5.3a's
// caption-jobs.ts, mocked with stand-ins that keep its constants and write their step on the
// timeline, since 5.3a's own tests pin its statements. The limiter's statements and the AWS requests
// go on the same timeline. Transcribe and S3 run through the real clients with made-up credentials
// and a stand-in HTTP handler, so nothing can reach AWS.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("@/lib/server/media/caption-jobs", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-jobs")>("@/lib/server/media/caption-jobs"),
  latestCaptionJob: jest.fn(),
  createCaptionJob: jest.fn(),
  claimCaptionJob: jest.fn(),
  markCaptionJobSubmitted: jest.fn(),
  failCaptionJob: jest.fn(),
  finishCaptionJob: jest.fn(),
}));

import { createHash } from "node:crypto";
import type { StaticCredentials } from "@/lib/media/client-options";
import { captionKey, isUuid } from "@/lib/media/keys";
import type { MediaConfig, MediaEnv } from "@/lib/media/types";
import {
  claimCaptionJob, createCaptionJob, failCaptionJob, finishCaptionJob, latestCaptionJob, markCaptionJobSubmitted, type CaptionJobFinish,
  type CaptionJobRecord, type CaptionJobStart, type CaptionJobStatus,
} from "@/lib/server/media/caption-jobs";
import { autoCaptionsBody, reconcileCaptions, type CaptionTarget } from "@/lib/server/media/caption-reconcile";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { CAPTION_JOB_ID, jobRecord } from "./fixtures/caption-job";
import { CAPTION_VTT } from "./fixtures/captions";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { isRefusalOf, loose } from "./fixtures/errors";
import { OTHER_RENDER_ID } from "./fixtures/hls-playlists";
import { captureConsole, useRouteEnvironment } from "./fixtures/playback";
import { ACCESS_DENIED, DELETED, FOUND, NO_SUCH_KEY, NOT_FOUND, SQL, textReply } from "./fixtures/reconcile";
import { fakeClient, fold, poolConnect, poolQuery, resetPool, type FakeClient } from "./fixtures/repository";
import {
  TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, s3ErrorReply, type CannedResponse, type CapturedRequest, type CapturingHandler,
} from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import {
  ASSET_ID, AUDIO_KEY, JSON_KEY, OTHER_JOB, RENDER_ID, TRANSCRIBE_ERROR_MESSAGE, VTT_KEY, jobReply, jsonReply, startReply,
  wireError as transcribeError,
} from "./fixtures/transcribe";

// The real clients.ts, with every AWS client factory given made-up credentials and a stand-in
// handler, so nothing can reach AWS and any request that tried would be recorded.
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
const output = captureConsole();

// Every handler a test made, with the number of replies it was given: each must get exactly that
// many requests, so no test sends one more or one fewer AWS request than it states.
let handlers: { readonly requests: readonly CapturedRequest[]; readonly expected: number }[] = [];
const STAND_INS = [latestCaptionJob, createCaptionJob, claimCaptionJob, markCaptionJobSubmitted, failCaptionJob, finishCaptionJob];

beforeEach(() => {
  resetPool();
  for (const standIn of STAND_INS) jest.mocked(standIn).mockReset();
  const capture = capturingHandler();
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  handlers = [{ requests: capture.requests, expected: 0 }];
  useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto" });
});

afterEach(() => {
  expect(handlers.map(({ requests }) => requests.length)).toEqual(handlers.map(({ expected }) => expected));
});

/** The full-length copy's M4A: the job row's own render, never the live render. */
const COPY_AUDIO = AUDIO_KEY;
const HEAD_AUDIO = `s3:HEAD test-delivery ${COPY_AUDIO}`;
const READ_VTT = `s3:GET test-delivery ${VTT_KEY}`;
/** deleteCaptionJobOutputs' two DeleteObjects, the .vtt first, and S3's answers to them. */
const OUTPUTS_STEPS: readonly string[] = [`s3:DELETE test-delivery ${VTT_KEY}`, `s3:DELETE test-delivery ${JSON_KEY}`];
const OUTPUTS_GONE: readonly CannedResponse[] = [DELETED, DELETED];
/** The subtitle URI form real replies name, which getCaptionJob reads as the job's own key. */
const OUR_URI = `https://s3.us-east-2.amazonaws.com/test-delivery/${VTT_KEY}`;
const STARTED = jsonReply(startReply());
const COMPLETED = jsonReply(jobReply("COMPLETED", { Subtitles: { Formats: ["vtt"], SubtitleFileUris: [OUR_URI] } }));
const DELETED_JOB = jsonReply({});
const PUT_DONE: CannedResponse = { status: 200, headers: { etag: '"4d5a2f0b9c1e7a3b6d8f0e2c4a6b8d0f"' } };
/** CAPTION_VTT's second cue's text, which holds a letter outside ASCII. */
const CAFE = CAPTION_VTT.split("\n")[6];
/** What the cleaning makes of CAPTION_VTT: WebVTT as captionVtt writes it, its cues numbered. */
const SAVED_VTT = `WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\nHello and welcome.\n\n2\n00:00:04.500 --> 00:00:07.250\n${CAFE}\n`;
/** The live video, ready on a render that is not the job's copy, so reading its audio would show. */
const TARGET: CaptionTarget = Object.freeze({ assetId: ASSET_ID, status: "ready", currentRenderId: OTHER_RENDER_ID });
const ACCOUNT_KEY = createHash("sha256").update("account").digest("hex");
const captionKeyOf = (fileId: string): string => captionKey(TEST_MEDIA_CONFIG, ASSET_ID, fileId);
const CREATED: CaptionJobStart = Object.freeze({ kind: "created", job: jobRecord({ status: "starting" }) });
const SAVED: CaptionJobFinish = Object.freeze({ kind: "saved" });

type Jobs = {
  readonly latest?: CaptionJobRecord | null;
  readonly created?: CaptionJobStart;
  readonly claimed?: boolean;
  /** failCaptionJob's answer: false when another read already ended the job. */
  readonly failed?: boolean;
  readonly finished?: CaptionJobFinish | Error;
  readonly limited?: boolean;
};
type Run = { readonly client: FakeClient; readonly timeline: readonly string[]; readonly requests: readonly CapturedRequest[] };
type Handle = CapturingHandler["handler"]["handle"];

// One timeline step per request: Transcribe's operation, or S3's method, bucket and key.
function labelOf(request: Parameters<Handle>[0]): string {
  if (request.hostname.startsWith("transcribe.")) return `tr:${String(request.headers["x-amz-target"]).replace("Transcribe.", "")}`;
  return `s3:${request.method} ${request.hostname.split(".")[0]} ${request.path.slice(1)}`;
}
const decoded = (body: unknown): unknown => (body instanceof Uint8Array ? new TextDecoder().decode(body) : body);

// Each stand-in writes its step on the timeline first, then answers as the test set it up.
function standIns(timeline: string[], { latest = null, created = CREATED, claimed = true, failed = true, finished = SAVED }: Jobs): void {
  const step = (name: string): void => {
    timeline.push(`job:${name}`);
  };
  jest.mocked(latestCaptionJob).mockImplementation(async () => (step("latestCaptionJob"), latest));
  jest.mocked(createCaptionJob).mockImplementation(async () => (step("createCaptionJob"), created));
  jest.mocked(claimCaptionJob).mockImplementation(async () => (step("claimCaptionJob"), claimed));
  jest.mocked(markCaptionJobSubmitted).mockImplementation(async () => step("markCaptionJobSubmitted"));
  jest.mocked(failCaptionJob).mockImplementation(async () => (step("failCaptionJob"), failed));
  jest.mocked(finishCaptionJob).mockImplementation(async () => {
    step("finishCaptionJob");
    if (finished instanceof Error) throw finished;
    return finished;
  });
}

/** Sets up the limiter's pool, the job stand-ins and AWS for one read or more, on one timeline. */
function setUp(replies: readonly CannedResponse[] = [], jobs: Jobs = {}): Run {
  const timeline: string[] = [];
  const client = fakeClient([
    [SQL.limit, jobs.limited === true ? [] : [{ allowed: true, retry_ms: 0 }]],
    [SQL.retry, [{ retry_ms: 400 }]],
  ]);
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
  standIns(timeline, jobs);
  // clients.ts builds its clients once per settings object, so the settings are read afresh and
  // this run's handler is the one that gets the requests.
  resetMediaSettingsForTests();
  return { client, timeline, requests: capture.requests };
}

const LIMITER: readonly string[] = [SQL.limit, SQL.retry];
/** The timeline with the limiter's statements named by their keys; job steps and requests as they are. */
const steps = (run: Run): readonly string[] => run.timeline.map((step) => LIMITER.find((key) => step.includes(key)) ?? step);
const paramsOf = (run: Run, key: string): readonly unknown[] | undefined => run.client.calls.find((call) => call.sql.includes(key))?.params;
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line));
const bodyOf = (run: Run, index: number): Readonly<Record<string, unknown>> => JSON.parse(run.requests[index]?.body ?? "{}");
const failOf = (code: string): readonly unknown[] => [[CAPTION_JOB_ID, code]];

describe("reconcileCaptions: the first job", () => {
  it.each<readonly [string, MediaEnv, Partial<Record<keyof CaptionTarget, unknown>>]>([
    ["captions upload", { MEDIA_CAPTIONS: "upload" }, {}],
    ["captions off", { MEDIA_CAPTIONS: "off" }, {}],
    ["status processing", {}, { status: "processing" }],
    ["status quarantined", {}, { status: "quarantined" }],
    ["currentRenderId null", {}, { currentRenderId: null }],
  ])("changes nothing, runs no job step, no statement and no request, outside auto and for a video that isn't ready on a current render: %s", async (_label, settings, changes) => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto", ...settings });
    const run = setUp();
    expect(await reconcileCaptions(loose<CaptionTarget>({ ...TARGET, ...changes }))).toStrictEqual({ changed: false });
    expect(run.timeline).toEqual([]);
    expect(output.lines()).toEqual([]);
  });

  it("starts the first job on the full-length copy's M4A: the row first, then one Start under the account-wide limiter, then submitted", async () => {
    const run = setUp([FOUND, STARTED]);
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(steps(run)).toEqual(["job:latestCaptionJob", "job:createCaptionJob", SQL.limit, HEAD_AUDIO, "tr:StartTranscriptionJob", "job:markCaptionJobSubmitted"]);
    expect(jest.mocked(latestCaptionJob).mock.calls).toEqual([[ASSET_ID]]);
    // writeDefaults joined on purpose (FB-LANGS C5): translation's switch, off here, as in the app until it is switched on.
    expect(jest.mocked(createCaptionJob).mock.calls).toEqual([[{ assetId: ASSET_ID, startedBy: null, writeDefaults: false }]]);
    expect(jest.mocked(markCaptionJobSubmitted).mock.calls).toEqual([[CAPTION_JOB_ID]]);
    expect(paramsOf(run, SQL.limit)).toEqual(["media:transcribe", ACCOUNT_KEY, 5, 1000]);
    const start = bodyOf(run, 1) as { TranscriptionJobName?: unknown; Media?: { MediaFileUri?: unknown } };
    expect([start.TranscriptionJobName, start.Media?.MediaFileUri]).toEqual([`alma41-dev-${CAPTION_JOB_ID}`, `s3://test-delivery/${COPY_AUDIO}`]);
    expect(output.lines()).toEqual([]);
  });

  // createCaptionJob checks English itself, in its locked transaction, and leaves its skipped row
  // there (the owner's rule), so the reconcile asks it rather than reading the captions first.
  it("gives no job to a video with English captions: createCaptionJob's own check answers has_captions, and nothing is sent", async () => {
    const run = setUp([], { created: { kind: "has_captions" } });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(steps(run)).toEqual(["job:latestCaptionJob", "job:createCaptionJob"]);
    // writeDefaults joined on purpose (FB-LANGS C5), as in the test before.
    expect(jest.mocked(createCaptionJob).mock.calls).toEqual([[{ assetId: ASSET_ID, startedBy: null, writeDefaults: false }]]);
  });

  // FB-LANGS C5 (design 3.3): with translation on, the read hands the first job translation's switch alone, whether
  // it then inserts a starting row or a skipped one; the job module decides under the asset's lock. Comment changed on
  // purpose (RS-1, 12 Dec: the approved Q3 default): only a starting row comes with the video's caption languages'
  // defaults, and a skipped row with none (caption-jobs.test.ts pins both).
  it.each<readonly [string, CaptionJobStart, readonly string[]]>([
    ["a starting row", CREATED, ["job:latestCaptionJob", "job:createCaptionJob", SQL.limit, HEAD_AUDIO, "tr:StartTranscriptionJob", "job:markCaptionJobSubmitted"]],
    ["a skipped row, the tutor's own English there", { kind: "has_captions" }, ["job:latestCaptionJob", "job:createCaptionJob"]],
  ])("asks the first job for the caption languages' defaults while translation is on: %s", async (_label, created, expected) => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: "on" });
    const run = setUp(created === CREATED ? [FOUND, STARTED] : [], { created });
    await reconcileCaptions(TARGET);
    expect(steps(run)).toEqual(expected);
    expect(jest.mocked(createCaptionJob).mock.calls).toEqual([[{ assetId: ASSET_ID, startedBy: null, writeDefaults: true }]]);
    expect(output.lines()).toEqual([]);
  });

  it("after the tutor removes their English, the skipped row keeps every later read from making a job or sending anything", async () => {
    const run = setUp([], { latest: jobRecord({ status: "skipped", claimable: false }) });
    const results = [await reconcileCaptions(TARGET), await reconcileCaptions(TARGET), await reconcileCaptions(TARGET)];
    expect(results).toEqual([{ changed: false }, { changed: false }, { changed: false }]);
    expect(steps(run)).toEqual(["job:latestCaptionJob", "job:latestCaptionJob", "job:latestCaptionJob"]);
    expect(createCaptionJob).not.toHaveBeenCalled();
  });

  it.each<readonly [string, CaptionJobStart]>([
    ["not_ready", { kind: "not_ready" }],
    ["no_copy", { kind: "no_copy" }],
    ["has_captions", { kind: "has_captions" }],
    ["active", { kind: "active" }],
    ["limit", { kind: "limit", retryAfterMs: 3_600_000 }],
    // The review's R1: another read's job row landed after this read's latestCaptionJob.
    ["exists", { kind: "exists" }],
  ])("starts nothing when createCaptionJob refuses: %s", async (_label, created) => {
    const run = setUp([], { created });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(steps(run).slice(-1)).toEqual(["job:createCaptionJob"]);
    expect(steps(run)).not.toContain(SQL.limit);
  });

  it.each<readonly [string, readonly CannedResponse[], boolean, readonly string[], readonly unknown[]]>([
    ["the limiter full", [], true, [SQL.limit, SQL.retry], []],
    ["Start answers BadRequestException", [FOUND, transcribeError("BadRequestException")], false, [SQL.limit, HEAD_AUDIO, "tr:StartTranscriptionJob"],
      [{ event: "media_aws_failed", route: "lesson_status", step: "start_caption_job", error: "BadRequestException" }]],
    ["the audio check fails", [ACCESS_DENIED], false, [SQL.limit, HEAD_AUDIO],
      [{ event: "media_aws_failed", route: "lesson_status", step: "check_audio", error: "AccessDenied" }]],
  ])("leaves the new row starting when the limiter is full or Start fails, so a later read starts it: %s", async (_label, replies, limited, tail, log) => {
    const run = setUp(replies, { limited });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(steps(run)).toEqual(["job:latestCaptionJob", "job:createCaptionJob", ...tail]);
    expect(markCaptionJobSubmitted).not.toHaveBeenCalled();
    expect(failCaptionJob).not.toHaveBeenCalled();
    expect(logged()).toEqual(log);
    expect(output.lines().join("\n")).not.toContain(TRANSCRIBE_ERROR_MESSAGE);
  });

  // The ruling on a missing audio extract: a Start on it could only fail at AWS, so it is not sent.
  it("fails the new row as no_audio when the copy's M4A is missing, without calling Transcribe", async () => {
    const run = setUp([NOT_FOUND]);
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(steps(run)).toEqual(["job:latestCaptionJob", "job:createCaptionJob", SQL.limit, HEAD_AUDIO, "job:failCaptionJob"]);
    expect(jest.mocked(failCaptionJob).mock.calls).toEqual(failOf("no_audio"));
    expect(markCaptionJobSubmitted).not.toHaveBeenCalled();
    expect(output.lines()).toEqual([]);
  });
});

describe("autoCaptionsBody", () => {
  it.each<readonly [CaptionJobStatus | null, string]>([
    [null, "none"],
    ["starting", "making"],
    ["submitted", "making"],
    ["complete", "made"],
    ["no_speech", "no_speech"],
    ["held", "held"],
    ["failed", "failed"],
    // The tutor's file won before any job ran (the main session's ruling): drawn as held.
    ["skipped", "held"],
  ])("names each job status's state, and none with no job: %s", (status, state) => {
    const job = status === null ? null : jobRecord({ status });
    expect(autoCaptionsBody(job, true, [])).toMatchObject({ state, language: "en" });
  });

  it.each<readonly [CaptionJobStatus, number, boolean | null, readonly string[], boolean]>([
    ["failed", 2, true, [], true],
    ["failed", 3, true, [], false],
    ["failed", 2, false, [], false],
    ["failed", 2, null, [], false],
    ["complete", 0, true, [], false],
    ["no_speech", 0, true, [], false],
    ["skipped", 0, true, [], false],
    // The checker's correction 10: the POST would refuse a video whose English is there.
    ["failed", 2, true, ["en"], false],
    ["failed", 2, true, ["fr"], true],
  ])("offers Try again only for a failed job under 3 tries today, to someone who may change the captions: %s, %d tries, %p, %j", (status, attemptsToday, canChange, languages, expected) => {
    expect(autoCaptionsBody(jobRecord({ status, attemptsToday }), canChange, languages).canTryAgain).toBe(expected);
  });

  it("answers exactly state, language and canTryAgain, frozen, with the job's own language", () => {
    const body = autoCaptionsBody(jobRecord({ language: "fr" }), true, []);
    expect(Object.keys(body)).toEqual(["state", "language", "canTryAgain"]);
    expect(Object.isFrozen(body)).toBe(true);
    expect(body.language).toBe("fr");
    expect(autoCaptionsBody(null, true, [])).toStrictEqual({ state: "none", language: "en", canTryAgain: false });
    expect(Object.isFrozen(autoCaptionsBody(null, null, []))).toBe(true);
  });
});

describe("reconcileCaptions: a job that is there", () => {
  it("starts a claimable starting row again under its claim, and reads a repeated job name as started", async () => {
    const run = setUp([FOUND, transcribeError("ConflictException")], { latest: jobRecord({ status: "starting" }) });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(steps(run)).toEqual(["job:latestCaptionJob", "job:claimCaptionJob", SQL.limit, HEAD_AUDIO, "tr:StartTranscriptionJob", "job:markCaptionJobSubmitted"]);
    expect(jest.mocked(claimCaptionJob).mock.calls).toEqual([[CAPTION_JOB_ID]]);
    expect(output.lines()).toEqual([]);
  });

  // The ruling on a late start: its Start may have gone through, so one Get by name decides, and no
  // second Start is ever sent for it.
  it.each<readonly [string, readonly CannedResponse[], boolean, readonly string[], boolean]>([
    ["Transcribe has the job: submitted, with no second Start", [jsonReply(jobReply("IN_PROGRESS"))], false,
      [SQL.limit, "tr:GetTranscriptionJob", "job:markCaptionJobSubmitted"], true],
    ["Transcribe has no such job: start_failed", [transcribeError("NotFoundException")], false, [SQL.limit, "tr:GetTranscriptionJob", "job:failCaptionJob"], true],
    ["any other answer leaves it", [transcribeError("AccessDeniedException")], false, [SQL.limit, "tr:GetTranscriptionJob"], false],
    ["the limiter full leaves it", [], true, [SQL.limit, SQL.retry], false],
  ])("looks a starting row past 10 minutes up by name, under its claim, before failing it: %s", async (_label, replies, limited, tail, changed) => {
    const run = setUp(replies, { latest: jobRecord({ status: "starting", startingTooLong: true }), limited });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed });
    expect(steps(run)).toEqual(["job:latestCaptionJob", "job:claimCaptionJob", ...tail]);
    expect(jest.mocked(failCaptionJob).mock.calls).toEqual(tail.includes("job:failCaptionJob") ? failOf("start_failed") : []);
    expect(steps(run)).not.toContain("tr:StartTranscriptionJob");
    expect(bodyOf(run, 0)).toEqual(replies.length === 0 ? {} : { TranscriptionJobName: `alma41-dev-${CAPTION_JOB_ID}` });
  });

  it.each<readonly [string, CaptionJobRecord, boolean, readonly string[]]>([
    ["a starting row another read holds", jobRecord({ status: "starting", claimable: false }), true, ["job:latestCaptionJob"]],
    ["a submitted row another read holds", jobRecord({ claimable: false }), true, ["job:latestCaptionJob"]],
    ["a starting row whose claim another read wins", jobRecord({ status: "starting" }), false, ["job:latestCaptionJob", "job:claimCaptionJob"]],
    ["a submitted row whose claim another read wins", jobRecord(), false, ["job:latestCaptionJob", "job:claimCaptionJob"]],
  ])("leaves a job whose claim another read holds: %s", async (_label, latest, claimed, expected) => {
    const run = setUp([], { latest, claimed });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(steps(run)).toEqual(expected);
    expect([markCaptionJobSubmitted, failCaptionJob, finishCaptionJob, createCaptionJob].filter((fn) => jest.mocked(fn).mock.calls.length > 0)).toEqual([]);
  });

  it.each<CaptionJobStatus>(["complete", "no_speech", "held", "failed", "skipped"])("leaves a job that has ended alone: %s", async (status) => {
    const run = setUp([], { latest: jobRecord({ status, claimable: true }) });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(steps(run)).toEqual(["job:latestCaptionJob"]);
  });
});

describe("reconcileCaptions: what it refuses", () => {
  it.each<readonly [string, unknown, string]>([
    ["no target", null, "target"],
    ["assetId x", { ...TARGET, assetId: "x" }, "target.assetId"],
    ["status ready-ish", { ...TARGET, status: "ready-ish" }, "target.status"],
    ["currentRenderId x", { ...TARGET, currentRenderId: "x" }, "target.currentRenderId"],
  ])("throws on a bad target, with the pipeline off, and on a job whose render id is damaged, sending nothing: %s", async (_label, target, field) => {
    const run = setUp();
    const error = await reconcileCaptions(loose<CaptionTarget>(target)).then(() => undefined, (failure: unknown) => failure);
    expect(isRefusalOf(error, field)).toBe(true);
    expect(run.timeline).toEqual([]);
  });

  it("throws on a bad target, with the pipeline off, and on a job whose render id is damaged, sending nothing: the pipeline off", async () => {
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    const run = setUp();
    await expect(reconcileCaptions(TARGET)).rejects.toThrow("The caption reconcile needs MEDIA_PIPELINE=on");
    expect(run.timeline).toEqual([]);
  });

  it("throws on a bad target, with the pipeline off, and on a job whose render id is damaged, sending nothing: a created job's render id x", async () => {
    const run = setUp([], { created: { kind: "created", job: jobRecord({ status: "starting", renderId: "x" }) } });
    const error = await reconcileCaptions(TARGET).then(() => undefined, (failure: unknown) => failure);
    expect(isRefusalOf(error, "renderId")).toBe(true);
    expect(run.requests).toEqual([]);
    expect(markCaptionJobSubmitted).not.toHaveBeenCalled();
  });

  // A value the core refuses inside an AWS step is a fault in the call, not AWS failing: it is thrown
  // on, for the status read to log by its name, and never logged here, where its text could show.
  it("throws a fault in an AWS step's own call on, a TypeError from before the Start is sent, without logging it as AWS failing", async () => {
    const run = setUp([FOUND], { latest: jobRecord({ status: "starting", id: "x" }) });
    const error = await reconcileCaptions(TARGET).then(() => undefined, (failure: unknown) => failure);
    expect(isRefusalOf(error, "jobId")).toBe(true);
    expect(steps(run)).toEqual(["job:latestCaptionJob", "job:claimCaptionJob", SQL.limit, HEAD_AUDIO]);
    expect(markCaptionJobSubmitted).not.toHaveBeenCalled();
    expect(output.lines()).toEqual([]);
  });
});

describe("reconcileCaptions: asking about a submitted job", () => {
  const GET_STEPS: readonly string[] = ["job:latestCaptionJob", "job:claimCaptionJob", SQL.limit, "tr:GetTranscriptionJob"];

  it.each(["QUEUED", "IN_PROGRESS"])("asks about a submitted job once per claim under the limiter, and leaves a queued or running one inside 6 hours: %s", async (status) => {
    const run = setUp([jsonReply(jobReply(status))], { latest: jobRecord() });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(steps(run)).toEqual(GET_STEPS);
    expect(bodyOf(run, 0)).toEqual({ TranscriptionJobName: `alma41-dev-${CAPTION_JOB_ID}` });
    expect(output.lines()).toEqual([]);
  });

  it.each(["QUEUED", "IN_PROGRESS"])("fails a queued or running job after 6 hours as timed_out, and deletes nothing, since a running job can't be deleted: %s", async (status) => {
    const run = setUp([jsonReply(jobReply(status))], { latest: jobRecord({ submittedTooLong: true }) });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(jest.mocked(failCaptionJob).mock.calls).toEqual(failOf("timed_out"));
    expect(steps(run)).toEqual([...GET_STEPS, "job:failCaptionJob"]);
  });

  it("stores transcribe_failed for FAILED, never AWS's FailureReason, and deletes the job", async () => {
    const reason = `The media file s3://test-delivery/dev-test/assets/${ASSET_ID}/renders/x can't be read by arn:aws:iam::111122223333:user/x`;
    const run = setUp([jsonReply(jobReply("FAILED", { FailureReason: reason })), DELETED_JOB], { latest: jobRecord() });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(jest.mocked(failCaptionJob).mock.calls).toEqual(failOf("transcribe_failed"));
    expect(steps(run)).toEqual([...GET_STEPS, "job:failCaptionJob", "tr:DeleteTranscriptionJob"]);
    expect(bodyOf(run, 1)).toEqual({ TranscriptionJobName: `alma41-dev-${CAPTION_JOB_ID}` });
    expect(logged()).toEqual([{ event: "media_caption_job_error", route: "lesson_status" }]);
    const text = output.lines().join("\n");
    expect(["FailureReason", "can't be read", "111122223333", ASSET_ID, "s3://"].filter((value) => text.includes(value))).toEqual([]);
  });

  // The review's R5, as the checker's correction 3 has it for moved: the read that failed the job
  // deleted it, and a second DeleteTranscriptionJob would answer BadRequestException.
  it("a FAILED job another read already failed is not deleted twice: no DeleteTranscriptionJob", async () => {
    const run = setUp([jsonReply(jobReply("FAILED"))], { latest: jobRecord(), failed: false });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(steps(run)).toEqual([...GET_STEPS, "job:failCaptionJob"]);
    expect(logged()).toEqual([{ event: "media_caption_job_error", route: "lesson_status" }]);
  });

  it("fails a job AWS no longer has as transcribe_failed, with no delete", async () => {
    const run = setUp([transcribeError("NotFoundException")], { latest: jobRecord() });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(jest.mocked(failCaptionJob).mock.calls).toEqual(failOf("transcribe_failed"));
    expect(steps(run)).toEqual([...GET_STEPS, "job:failCaptionJob"]);
  });

  it.each<readonly [string, readonly CannedResponse[], boolean, readonly string[], readonly unknown[]]>([
    ["the limiter full", [], true, ["job:latestCaptionJob", "job:claimCaptionJob", SQL.limit, SQL.retry], []],
    ["Get answers AccessDeniedException", [transcribeError("AccessDeniedException")], false, GET_STEPS,
      [{ event: "media_aws_failed", route: "lesson_status", step: "get_caption_job", error: "AccessDeniedException" }]],
  ])("changes nothing when the limiter is full or Get fails, logging the error's name alone: %s", async (_label, replies, limited, expected, log) => {
    const run = setUp(replies, { latest: jobRecord(), limited });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(steps(run)).toEqual(expected);
    expect(logged()).toEqual(log);
    expect([failCaptionJob, finishCaptionJob, markCaptionJobSubmitted].filter((fn) => jest.mocked(fn).mock.calls.length > 0)).toEqual([]);
  });

  // The checker's missing item 4: a reply 5.3a can't use is AWS failing, not a fault in the call.
  it("logs a Get reply about another job by its error name alone, and neither moves nor fails the job", async () => {
    const other = jsonReply({ TranscriptionJob: { TranscriptionJobName: `alma41-dev-${OTHER_JOB}`, TranscriptionJobStatus: "COMPLETED" } });
    const run = setUp([other], { latest: jobRecord() });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(steps(run)).toEqual(GET_STEPS);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "lesson_status", step: "get_caption_job", error: "TranscribeReplyError" }]);
    expect([failCaptionJob, finishCaptionJob, markCaptionJobSubmitted].filter((fn) => jest.mocked(fn).mock.calls.length > 0)).toEqual([]);
  });

  // The review's S1: a Get that keeps failing would otherwise leave a job past 6 hours "making" for
  // ever, with no Try again, as a read that keeps failing would (the checker's correction 9).
  it.each<readonly [string, CannedResponse, string]>([
    ["Get answers AccessDeniedException", transcribeError("AccessDeniedException"), "AccessDeniedException"],
    ["Get answers about another job", jsonReply({ TranscriptionJob: { TranscriptionJobName: `alma41-dev-${OTHER_JOB}`, TranscriptionJobStatus: "COMPLETED" } }),
      "TranscribeReplyError"],
  ])("fails a submitted job past 6 hours whose Get fails as timed_out, and deletes nothing: %s", async (_label, reply, error) => {
    const run = setUp([reply], { latest: jobRecord({ submittedTooLong: true }) });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(jest.mocked(failCaptionJob).mock.calls).toEqual(failOf("timed_out"));
    expect(steps(run)).toEqual([...GET_STEPS, "job:failCaptionJob"]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "lesson_status", step: "get_caption_job", error }]);
  });

  it("leaves a submitted job past 6 hours alone when the limiter is full, so the next read's turn asks about it", async () => {
    const run = setUp([], { latest: jobRecord({ submittedTooLong: true }), limited: true });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(steps(run)).toEqual(["job:latestCaptionJob", "job:claimCaptionJob", SQL.limit, SQL.retry]);
    expect(failCaptionJob).not.toHaveBeenCalled();
  });
});

describe("reconcileCaptions: a completed job", () => {
  const READ_STEPS: readonly string[] = ["job:latestCaptionJob", "job:claimCaptionJob", SQL.limit, "tr:GetTranscriptionJob", READ_VTT];
  const END_STEPS: readonly string[] = ["tr:DeleteTranscriptionJob", ...OUTPUTS_STEPS];
  const END_REPLIES: readonly CannedResponse[] = [DELETED_JOB, ...OUTPUTS_GONE];
  /** The caption the job's finish was handed: its new file id, and its cue count. */
  const finishedWith = (): { readonly fileId: string; readonly cueCount: number } | null => {
    const input = jest.mocked(finishCaptionJob).mock.calls[0]?.[0];
    return input === undefined ? null : input.caption;
  };
  const putOf = (run: Run): string | undefined => run.requests.find((request) => request.method === "PUT")?.body;
  const finished = (kind: CaptionJobFinish["kind"]): CaptionJobFinish => ({ kind });

  it("saves a completed job's subtitles: reads the VTT, cleans it, puts it under a new id, finishes the job, then deletes the job and the raw outputs", async () => {
    const run = setUp([COMPLETED, textReply(CAPTION_VTT), PUT_DONE, ...END_REPLIES], { latest: jobRecord() });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    const fileId = finishedWith()?.fileId ?? "";
    expect(steps(run)).toEqual([...READ_STEPS, `s3:PUT test-delivery ${captionKeyOf(fileId)}`, "job:finishCaptionJob", ...END_STEPS]);
    expect(jest.mocked(finishCaptionJob).mock.calls).toEqual([[{ jobId: CAPTION_JOB_ID, assetId: ASSET_ID, caption: { fileId, cueCount: 2 } }]]);
    expect([isUuid(fileId), fileId === CAPTION_JOB_ID]).toEqual([true, false]);
    expect(putOf(run)).toBe(SAVED_VTT);
    expect(output.lines()).toEqual([]);
  });

  it("cuts the cues at the full-length copy's length, the time they are in", async () => {
    const short = setUp([COMPLETED, textReply(CAPTION_VTT), PUT_DONE, ...END_REPLIES], { latest: jobRecord({ copyDurationMs: 5_000 }) });
    await reconcileCaptions(TARGET);
    expect(putOf(short)?.endsWith(`2\n00:00:04.500 --> 00:00:05.000\n${CAFE}\n`)).toBe(true);
    expect(finishedWith()?.cueCount).toBe(2);
    const unknown = setUp([COMPLETED, textReply(CAPTION_VTT), PUT_DONE, ...END_REPLIES], { latest: jobRecord({ copyDurationMs: null }) });
    await reconcileCaptions(TARGET);
    expect(putOf(unknown)).toBe(SAVED_VTT);
  });

  it.each<readonly [string, CannedResponse]>([
    ["no subtitle file", NO_SUCH_KEY],
    ["an empty one", s3ErrorReply(416, "InvalidRange")],
    ["one with no cues", textReply("WEBVTT\n\n")],
  ])("reads no subtitle file, an empty one and one with no cues as no speech: the job finishes with no caption and nothing is put: %s", async (_label, read) => {
    const run = setUp([COMPLETED, read, ...END_REPLIES], { latest: jobRecord(), finished: finished("no_speech") });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(jest.mocked(finishCaptionJob).mock.calls).toEqual([[{ jobId: CAPTION_JOB_ID, assetId: ASSET_ID, caption: null }]]);
    expect(steps(run)).toEqual([...READ_STEPS, "job:finishCaptionJob", ...END_STEPS]);
    expect(failCaptionJob).not.toHaveBeenCalled();
  });

  // The checker's missing item 8: the video went away while the job ran, so finishCaptionJob failed
  // the job as video_gone itself; the job and its outputs are still ended at AWS.
  it("ends the job at AWS when finishCaptionJob answers not_ready in the no-speech path: no caption is written", async () => {
    const run = setUp([COMPLETED, NO_SUCH_KEY, ...END_REPLIES], { latest: jobRecord(), finished: finished("not_ready") });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(steps(run)).toEqual([...READ_STEPS, "job:finishCaptionJob", ...END_STEPS]);
    expect(finishedWith()).toBeNull();
  });

  it("a job another read already finished is not ended twice in the no-speech path: moved deletes nothing", async () => {
    const run = setUp([COMPLETED, NO_SUCH_KEY], { latest: jobRecord(), finished: finished("moved") });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(steps(run)).toEqual([...READ_STEPS, "job:finishCaptionJob"]);
  });

  it.each<readonly [string, CannedResponse, number, string]>([
    ["a cue of 501 characters", textReply(`WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${"a".repeat(501)}\n`), 600_000, "caption_long_text"],
    ["bytes that are not UTF-8", textReply(Buffer.concat([Buffer.from("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n"), Buffer.from([0xff])])), 600_000, "not_utf8"],
    ["an object over 1 MiB", { status: 206, headers: { "content-length": "1048577", "content-range": "bytes 0-1048576/1048577" }, body: "WEBVTT" }, 600_000, "too_large"],
    ["cues past the copy's end", textReply(CAPTION_VTT), 500, "caption_none_inside"],
  ])("fails output our checks refuse as output_refused, logging only the reason, and puts nothing: %s", async (_label, read, copyDurationMs, reason) => {
    const run = setUp([COMPLETED, read, ...END_REPLIES], { latest: jobRecord({ copyDurationMs }) });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(jest.mocked(failCaptionJob).mock.calls).toEqual(failOf("output_refused"));
    expect(steps(run)).toEqual([...READ_STEPS, "job:failCaptionJob", ...END_STEPS]);
    expect(logged()).toEqual([{ event: "media_caption_output_refused", route: "lesson_status", reason }]);
    const text = output.lines().join("\n");
    expect(["Hello", "aaaa", VTT_KEY].filter((value) => text.includes(value))).toEqual([]);
    expect(finishCaptionJob).not.toHaveBeenCalled();
  });

  it("fails a job whose subtitle URI isn't our key as output_unexpected, without reading it", async () => {
    const elsewhere = jsonReply(jobReply("COMPLETED", { Subtitles: { Formats: ["vtt"], SubtitleFileUris: ["https://s3.us-east-2.amazonaws.com/other-bucket/x.vtt"] } }));
    const run = setUp([elsewhere, ...END_REPLIES], { latest: jobRecord() });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(jest.mocked(failCaptionJob).mock.calls).toEqual(failOf("output_unexpected"));
    expect(steps(run)).toEqual(["job:latestCaptionJob", "job:claimCaptionJob", SQL.limit, "tr:GetTranscriptionJob", "job:failCaptionJob", ...END_STEPS]);
    expect(logged()).toEqual([{ event: "media_caption_output_refused", route: "lesson_status", reason: "unexpected_uri" }]);
  });

  // The review's R5: the read that ended the job deleted it and its outputs.
  it("refused output on a job another read already ended ends nothing twice: no DeleteTranscriptionJob and no outputs deleted", async () => {
    const run = setUp([COMPLETED, textReply(CAPTION_VTT)], { latest: jobRecord({ copyDurationMs: 500 }), failed: false });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(jest.mocked(failCaptionJob).mock.calls).toEqual(failOf("output_refused"));
    expect(steps(run)).toEqual([...READ_STEPS, "job:failCaptionJob"]);
    expect(logged()).toEqual([{ event: "media_caption_output_refused", route: "lesson_status", reason: "caption_none_inside" }]);
  });

  it.each<readonly [CaptionJobFinish["kind"], readonly CannedResponse[], (fileId: string) => readonly string[]]>([
    ["held", [DELETED, ...END_REPLIES], (fileId) => [`s3:DELETE test-delivery ${captionKeyOf(fileId)}`, ...END_STEPS]],
    ["too_many", [DELETED, ...END_REPLIES], (fileId) => [`s3:DELETE test-delivery ${captionKeyOf(fileId)}`, ...END_STEPS]],
    ["not_ready", [DELETED, ...END_REPLIES], (fileId) => [`s3:DELETE test-delivery ${captionKeyOf(fileId)}`, ...END_STEPS]],
    // Another read already ended the job and did its cleanup: only this read's object goes.
    ["moved", [DELETED], (fileId) => [`s3:DELETE test-delivery ${captionKeyOf(fileId)}`]],
  ])("keeps the tutor's file when it landed while the job ran: held deletes the new object, and so do too_many and not_ready: %s", async (kind, tail, after) => {
    const run = setUp([COMPLETED, textReply(CAPTION_VTT), PUT_DONE, ...tail], { latest: jobRecord(), finished: finished(kind) });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    const fileId = finishedWith()?.fileId ?? "";
    expect(steps(run)).toEqual([...READ_STEPS, `s3:PUT test-delivery ${captionKeyOf(fileId)}`, "job:finishCaptionJob", ...after(fileId)]);
  });

  // The checker's correction 3: a second DeleteTranscriptionJob for a job that is gone would answer
  // BadRequestException, logged on every late finisher.
  it("a job another read already finished is not ended twice: moved -> one S3 delete, no DeleteTranscriptionJob, CHANGED", async () => {
    const run = setUp([COMPLETED, textReply(CAPTION_VTT), PUT_DONE, DELETED], { latest: jobRecord(), finished: finished("moved") });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    const fileId = finishedWith()?.fileId ?? "";
    expect(run.requests.filter((request) => request.method === "DELETE").map((request) => request.path.slice(1))).toEqual([captionKeyOf(fileId)]);
    expect(steps(run)).not.toContain("tr:DeleteTranscriptionJob");
    expect(output.lines()).toEqual([]);
  });

  it("deletes the new object, then throws on, when finishCaptionJob throws", async () => {
    const failure = new Error("connection to db.internal:5432 refused");
    const run = setUp([COMPLETED, textReply(CAPTION_VTT), PUT_DONE, DELETED], { latest: jobRecord(), finished: failure });
    await expect(reconcileCaptions(TARGET)).rejects.toBe(failure);
    const fileId = finishedWith()?.fileId ?? "";
    expect(steps(run).slice(-2)).toEqual(["job:finishCaptionJob", `s3:DELETE test-delivery ${captionKeyOf(fileId)}`]);
    expect(steps(run)).not.toContain("tr:DeleteTranscriptionJob");
  });

  it("changes nothing when the put fails, logging the error's name: the job stays submitted for a later read", async () => {
    const run = setUp([COMPLETED, textReply(CAPTION_VTT), ACCESS_DENIED], { latest: jobRecord() });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "lesson_status", step: "put_caption", error: "AccessDenied" }]);
    expect([finishCaptionJob, failCaptionJob].filter((fn) => jest.mocked(fn).mock.calls.length > 0)).toEqual([]);
    expect(steps(run).slice(-1)[0]).toMatch(/^s3:PUT /);
  });

  it("changes nothing when the read fails for any other reason", async () => {
    const run = setUp([COMPLETED, ACCESS_DENIED], { latest: jobRecord() });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: false });
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "lesson_status", step: "read_caption", error: "AccessDenied" }]);
    expect(steps(run)).toEqual(READ_STEPS);
    expect([finishCaptionJob, failCaptionJob].filter((fn) => jest.mocked(fn).mock.calls.length > 0)).toEqual([]);
  });

  // The checker's correction 9: a complete job whose output keeps failing would otherwise say
  // "making" for ever, with no Try again.
  it.each<readonly [string, readonly CannedResponse[], string]>([
    ["the read fails", [COMPLETED, ACCESS_DENIED], "read_caption"],
    ["the put fails", [COMPLETED, textReply(CAPTION_VTT), ACCESS_DENIED], "put_caption"],
  ])("fails a complete job past 6 hours whose output can't be read or put as timed_out, so the tutor gets an end and Try again: %s", async (_label, replies, step) => {
    const run = setUp(replies, { latest: jobRecord({ submittedTooLong: true }) });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(jest.mocked(failCaptionJob).mock.calls).toEqual(failOf("timed_out"));
    expect(steps(run).slice(-1)).toEqual(["job:failCaptionJob"]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "lesson_status", step, error: "AccessDenied" }]);
    expect(finishCaptionJob).not.toHaveBeenCalled();
  });

  it("logs and swallows each cleanup failure by the error's name", async () => {
    const replies = [COMPLETED, textReply(CAPTION_VTT), PUT_DONE, transcribeError("BadRequestException"), ACCESS_DENIED];
    const run = setUp(replies, { latest: jobRecord() });
    expect(await reconcileCaptions(TARGET)).toStrictEqual({ changed: true });
    expect(logged()).toEqual([
      { event: "media_caption_cleanup_failed", route: "lesson_status", step: "delete_job", error: "BadRequestException" },
      { event: "media_caption_cleanup_failed", route: "lesson_status", step: "delete_outputs", error: "AccessDenied" },
    ]);
    expect(steps(run).slice(-2)).toEqual(["tr:DeleteTranscriptionJob", OUTPUTS_STEPS[0]]);
  });

  it("never logs an id, a key, AWS's text or caption text", async () => {
    setUp([FOUND, transcribeError("BadRequestException")]);
    await reconcileCaptions(TARGET);
    const reason = `The media file s3://test-delivery/dev-test/assets/${ASSET_ID}/x can't be read by arn:aws:iam::111122223333:user/x`;
    setUp([jsonReply(jobReply("FAILED", { FailureReason: reason })), DELETED_JOB], { latest: jobRecord() });
    await reconcileCaptions(TARGET);
    setUp([COMPLETED, textReply(`WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello ${"a".repeat(501)}\n`), ...END_REPLIES], { latest: jobRecord() });
    await reconcileCaptions(TARGET);
    setUp([COMPLETED, textReply(CAPTION_VTT), PUT_DONE, transcribeError("BadRequestException"), ACCESS_DENIED], { latest: jobRecord() });
    await reconcileCaptions(TARGET);
    setUp([ACCESS_DENIED]);
    await reconcileCaptions(TARGET);
    const text = output.lines().join("\n");
    expect(output.lines()).toHaveLength(6);
    const values = [ASSET_ID, CAPTION_JOB_ID, RENDER_ID, "dev-test/", "test-delivery", "111122223333", "Hello", "caf", TRANSCRIBE_ERROR_MESSAGE];
    expect(values.filter((value) => text.includes(value))).toEqual([]);
  });
});
