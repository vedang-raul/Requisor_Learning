import { MediaConvertClient } from "@aws-sdk/client-mediaconvert";
import {
  cancelJob,
  createMediaConvertClient,
  getJob,
  type MediaConvertClientOptions,
  MediaConvertReplyError,
  startJob,
} from "@/lib/media/jobs";
import { buildLectureV1Job } from "@/lib/media/profiles/lecture-v1";
import type { MediaConfig, MediaRegion } from "@/lib/media/types";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { handlerSettings } from "./fixtures/http-handler";
import { LECTURE_V1_EXPECTED, LECTURE_V1_INPUT, RENDER_ID } from "./fixtures/lecture-v1-expected";
import { fakeMediaConvert, JOB_ID, originCapturingHandler } from "./fixtures/mediaconvert";
import { type CannedResponse, isolateAwsEnvironment, refusesField, rejectsField, TEST_CREDENTIALS } from "./fixtures/s3";

// MediaConvert calls (plan task 1.10); its job events are tested in jobs-events.test.ts. Requests
// go to a recorder fake or, through a real client, to a capturing handler. The credentials are
// made up, so nothing reaches AWS.

isolateAwsEnvironment();

const REGIONS: readonly MediaRegion[] = ["us-east-1", "us-east-2", "us-west-1", "us-west-2"];
const REGIONAL = "mediaconvert.us-east-2.amazonaws.com";
const JOB_PATH = `/2017-08-29/jobs/${JOB_ID}`;
const PROGRESSING_REPLY = JSON.stringify({ job: { id: JOB_ID, status: "PROGRESSING" } });
const BAD_JOB_IDS: readonly unknown[] = ["", "../jobs", `${JOB_ID}/cancel`, "j".repeat(65), "job id", 5, undefined];

const offline = (
  requestHandler: MediaConvertClientOptions["requestHandler"],
  cfg: Pick<MediaConfig, "region"> = TEST_MEDIA_CONFIG,
): MediaConvertClient => createMediaConvertClient(cfg, { credentials: TEST_CREDENTIALS, requestHandler });

const lectureJob = () => buildLectureV1Job(TEST_MEDIA_CONFIG, LECTURE_V1_INPUT);

// MediaConvert's REST names: the SDK's member names with a lowercase first letter. The keys of
// the map members (UserMetadata, AudioSelectors) are data, so they stay as they are.
const MAP_MEMBERS = new Set(["UserMetadata", "AudioSelectors"]);
function wireForm(value: unknown, keepKeys = false): unknown {
  if (Array.isArray(value)) return value.map((item) => wireForm(item));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    keepKeys ? key : `${key.charAt(0).toLowerCase()}${key.slice(1)}`,
    wireForm(child, !keepKeys && MAP_MEMBERS.has(key)),
  ]));
}

describe("createMediaConvertClient", () => {
  it.each(REGIONS)("sends %s requests to the Regional endpoint, offline, with no endpoint lookup first", async (region) => {
    const capture = originCapturingHandler({ status: 200, body: PROGRESSING_REPLY });
    await getJob(offline(capture.handler, { region }), JOB_ID);
    expect(capture.origins).toEqual([{ protocol: "https:", hostname: `mediaconvert.${region}.amazonaws.com`, port: undefined }]);
    expect(capture.requests.map((request) => [request.method, request.path])).toEqual([["GET", JOB_PATH]]);
  });

  it.each([
    ["AWS_USE_FIPS_ENDPOINT", "true"],
    ["AWS_USE_DUALSTACK_ENDPOINT", "true"],
    ["AWS_ENDPOINT_URL", "https://elsewhere.example"],
    ["AWS_ENDPOINT_URL_MEDIACONVERT", "https://mediaconvert.elsewhere.example"],
  ])("keeps the Regional endpoint when %s is set, which moves a client made without the pins", async (name, value) => {
    process.env[name] = value;
    const control = originCapturingHandler({ status: 200, body: PROGRESSING_REPLY });
    const unpinned = new MediaConvertClient({ region: "us-east-2", credentials: { ...TEST_CREDENTIALS }, requestHandler: control.handler });
    await getJob(unpinned, JOB_ID);
    expect(control.origins[0]?.hostname).not.toBe(REGIONAL);
    const capture = originCapturingHandler({ status: 200, body: PROGRESSING_REPLY });
    await getJob(offline(capture.handler), JOB_ID);
    expect(capture.origins.map((origin) => origin.hostname)).toEqual([REGIONAL]);
  });

  it("makes a new client in the settings' Region on every call", async () => {
    const client = createMediaConvertClient(TEST_MEDIA_CONFIG);
    expect(client).toBeInstanceOf(MediaConvertClient);
    expect(createMediaConvertClient(TEST_MEDIA_CONFIG)).not.toBe(client);
    await expect(client.config.region()).resolves.toBe("us-east-2");
  });

  it("gives the SDK a copy of the credentials, which it writes into", async () => {
    const credentials = { ...TEST_CREDENTIALS };
    const capture = originCapturingHandler({ status: 200, body: PROGRESSING_REPLY });
    await getJob(createMediaConvertClient(TEST_MEDIA_CONFIG, { credentials, requestHandler: capture.handler }), JOB_ID);
    expect(credentials).toStrictEqual({ ...TEST_CREDENTIALS });
  });

  it("signs with the static credentials it is given, and sends no session token when it has none", async () => {
    const capture = originCapturingHandler({ status: 200, body: PROGRESSING_REPLY });
    await getJob(offline(capture.handler), JOB_ID);
    const headers = capture.requests[0]?.headers ?? {};
    expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=TESTACCESSKEYID\/\d{8}\/us-east-2\/mediaconvert\/aws4_request,/);
    expect(headers).not.toHaveProperty("x-amz-security-token");
  });

  it("keeps a session token, which temporary credentials need", async () => {
    const credentials = { ...TEST_CREDENTIALS, sessionToken: "test-session-token" };
    const capture = originCapturingHandler({ status: 200, body: PROGRESSING_REPLY });
    await getJob(createMediaConvertClient(TEST_MEDIA_CONFIG, { credentials, requestHandler: capture.handler }), JOB_ID);
    expect(capture.requests[0]?.headers["x-amz-security-token"]).toBe("test-session-token");
    expect(credentials).toStrictEqual({ ...TEST_CREDENTIALS, sessionToken: "test-session-token" });
  });

  it.each(["eu-west-1", "us-gov-west-1", "US-EAST-2", undefined])("refuses the Region %j", (region) => {
    expect(refusesField(() => createMediaConvertClient(loose<MediaConfig>({ region })), "region")).toBe(true);
  });

  it.each([null, "us-east-2"])("refuses settings of %j", (cfg) => {
    expect(refusesField(() => createMediaConvertClient(loose<MediaConfig>(cfg)), "cfg")).toBe(true);
  });

  it.each([
    ["options", null],
    ["credentials", { credentials: "TESTACCESSKEYID" }],
    ["credentials", { credentials: { accessKeyId: "TESTACCESSKEYID", secretAccessKey: "" } }],
    ["credentials", { credentials: { ...TEST_CREDENTIALS, sessionToken: 5 } }],
    ["requestHandler", { requestHandler: {} }],
    ["requestHandler", { requestHandler: () => undefined }],
  ])("refuses options with a bad %s, naming no credential", (field, options) => {
    const call = () => createMediaConvertClient(TEST_MEDIA_CONFIG, loose<MediaConvertClientOptions>(options));
    expect(refusesField(call, field)).toBe(true);
    expect((thrownBy(call) as Error).message).not.toMatch(/TESTACCESSKEYID|test-secret-access-key/);
  });
});

// C11: a MediaConvert call that stalls must fail, not hold a route open. The SDK's own default
// lets a socket idle for 5 minutes and sets no connection timeout. MediaConvert answers well
// under a second, so 3 seconds of idle socket is plenty, and CreateJob's 3 tries fit inside the
// 12-second bound render-jobs.ts puts on it. S3, which streams bodies, keeps 30 (s3-client.test.ts).
describe("createMediaConvertClient: network limits", () => {
  it("connects within 3 seconds, lets a socket idle 3 at most, caps no whole request, and keeps an injected handler", async () => {
    const settings = await handlerSettings(createMediaConvertClient(TEST_MEDIA_CONFIG));
    expect([settings.connectionTimeout, settings.socketTimeout, settings.requestTimeout]).toEqual([3_000, 3_000, undefined]);
    const capture = originCapturingHandler({ status: 200, body: PROGRESSING_REPLY });
    expect(offline(capture.handler).config.requestHandler).toBe(capture.handler);
  });

  it("tries a call 3 times at most, though AWS_MAX_ATTEMPTS moves a client made without the pin", async () => {
    process.env.AWS_MAX_ATTEMPTS = "10";
    const unpinned = new MediaConvertClient({ region: "us-east-2", credentials: { ...TEST_CREDENTIALS } });
    await expect(unpinned.config.maxAttempts()).resolves.toBe(10);
    await expect(createMediaConvertClient(TEST_MEDIA_CONFIG).config.maxAttempts()).resolves.toBe(3);
  });
});

describe("startJob", () => {
  it("sends the built job as one CreateJob and returns the job id, frozen", async () => {
    const fake = fakeMediaConvert({ CreateJobCommand: [{ $metadata: {}, Job: { Id: JOB_ID, Status: "SUBMITTED" } }] });
    const started = await startJob(fake.client, lectureJob());
    expect(started).toStrictEqual({ jobId: JOB_ID });
    expect(Object.isFrozen(started)).toBe(true);
    expect(fake.sent).toEqual([{ name: "CreateJobCommand", input: LECTURE_V1_EXPECTED }]);
  });

  it("puts every field of the job on the wire, to the Regional endpoint: none is dropped or renamed", async () => {
    const capture = originCapturingHandler({ status: 201, body: JSON.stringify({ job: { id: JOB_ID } }) });
    await expect(startJob(offline(capture.handler), lectureJob())).resolves.toStrictEqual({ jobId: JOB_ID });
    expect(capture.origins).toEqual([{ protocol: "https:", hostname: REGIONAL, port: undefined }]);
    expect(capture.requests.map((request) => [request.method, request.path])).toEqual([["POST", "/2017-08-29/jobs"]]);
    expect(JSON.parse(capture.requests[0]?.body ?? "null")).toStrictEqual(wireForm(LECTURE_V1_EXPECTED));
  });

  it.each([
    ["no Job", { $metadata: {} }],
    ["a Job without an Id", { Job: { Status: "SUBMITTED" } }],
    ["an empty Id", { Job: { Id: "" } }],
    ["an Id that is not a job id", { Job: { Id: "../jobs" } }],
    ["nothing at all", undefined],
  ])("throws MediaConvertReplyError for a reply with %s", async (_label, reply) => {
    const fake = fakeMediaConvert({ CreateJobCommand: [reply] });
    await expect(startJob(fake.client, lectureJob())).rejects.toThrow(MediaConvertReplyError);
  });

  it("throws MediaConvertReplyError when the real client gets a reply without an id", async () => {
    const capture = originCapturingHandler({ status: 201, body: "{}" });
    await expect(startJob(offline(capture.handler), lectureJob())).rejects.toThrow(MediaConvertReplyError);
  });

  it("passes on an error the SDK throws, unchanged", async () => {
    const refused = new Error("refused by the fake");
    const fake = fakeMediaConvert({ CreateJobCommand: [refused] });
    await expect(startJob(fake.client, lectureJob())).rejects.toBe(refused);
  });

  it.each([
    ["job", null],
    ["job", { Role: "r", Queue: "q", ClientRequestToken: RENDER_ID }],
    ["job", { ...LECTURE_V1_EXPECTED, Role: undefined }],
    ["job", { ...LECTURE_V1_EXPECTED, Queue: "" }],
    ["job.ClientRequestToken", { ...LECTURE_V1_EXPECTED, ClientRequestToken: undefined }],
    ["job.ClientRequestToken", { ...LECTURE_V1_EXPECTED, ClientRequestToken: "retry-1" }],
  ])("refuses a bad %s and sends nothing", async (field, job) => {
    const fake = fakeMediaConvert();
    expect(await rejectsField(() => startJob(fake.client, loose(job)), field)).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it.each([null, {}, { send: "send" }])("refuses a client of %j", async (mc) => {
    expect(await rejectsField(() => startJob(loose(mc), lectureJob()), "mc")).toBe(true);
  });
});

// The caller's bound on CreateJob (render-jobs.ts): the SDK hands the signal to the HTTP handler on
// each try, and an aborted request is a client error, which the SDK never tries again.
describe("startJob: its abort signal", () => {
  const created = (): CannedResponse => ({ status: 201, body: JSON.stringify({ job: { id: JOB_ID } }) });

  /** A capturing handler that records each try's signal and, as the SDK's own handler does, refuses an aborted one. */
  function signalHandler(...responses: readonly CannedResponse[]) {
    const capture = originCapturingHandler(...responses);
    const signals: unknown[] = [];
    const handle = (request: Parameters<typeof capture.handler.handle>[0], options: { readonly abortSignal?: AbortSignal } = {}) => {
      signals.push(options.abortSignal);
      if (options.abortSignal?.aborted === true) return Promise.reject(Object.assign(new Error("Request aborted"), { name: "AbortError" }));
      return capture.handler.handle(request);
    };
    return { handler: { handle }, requests: capture.requests, signals };
  }

  it("hands the signal to the HTTP handler on every try", async () => {
    const recorder = signalHandler({ status: 503 }, { status: 503 }, created());
    const { signal } = new AbortController();
    await expect(startJob(offline(recorder.handler), lectureJob(), { abortSignal: signal })).resolves.toStrictEqual({ jobId: JOB_ID });
    expect(recorder.signals).toHaveLength(3);
    expect(recorder.signals.every((each) => each === signal)).toBe(true);
  });

  it("rejects with AbortError once its signal has aborted, and tries no more", async () => {
    const recorder = signalHandler(created(), created());
    const error = await startJob(offline(recorder.handler), lectureJob(), { abortSignal: AbortSignal.abort() }).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ name: "AbortError" });
    expect([recorder.signals.length, recorder.requests]).toEqual([1, []]);
  });

  it("sends no signal when it is given none", async () => {
    const recorder = signalHandler(created());
    await expect(startJob(offline(recorder.handler), lectureJob())).resolves.toStrictEqual({ jobId: JOB_ID });
    expect(recorder.signals).toEqual([undefined]);
  });

  it.each([
    ["options", null],
    ["options", "signal"],
    ["options.abortSignal", { abortSignal: {} }],
    ["options.abortSignal", { abortSignal: new AbortController() }],
  ])("refuses bad %s and sends nothing", async (field, options) => {
    const fake = fakeMediaConvert();
    expect(await rejectsField(() => startJob(fake.client, lectureJob(), loose(options)), field)).toBe(true);
    expect(fake.sent).toEqual([]);
  });
});

describe("getJob", () => {
  const reply = (fields: Readonly<Record<string, unknown>>) =>
    ({ $metadata: {}, Job: { Id: JOB_ID, Role: "r", Settings: {}, ...fields } });

  it("maps a COMPLETE job: its status and the longest output duration", async () => {
    const details = [{ OutputDetails: [{ DurationInMs: 30041 }, { DurationInMs: 29990 }] }, { OutputDetails: [{ DurationInMs: 30053 }, {}] }];
    const fake = fakeMediaConvert({ GetJobCommand: [reply({ Status: "COMPLETE", OutputGroupDetails: details })] });
    const job = await getJob(fake.client, JOB_ID);
    expect(job).toStrictEqual({ jobId: JOB_ID, status: "COMPLETE", errorCode: null, errorMessage: null, outputDurationMs: 30053 });
    expect(Object.isFrozen(job)).toBe(true);
    expect(fake.sent).toEqual([{ name: "GetJobCommand", input: { Id: JOB_ID } }]);
  });

  it("maps an ERROR job's code and message", async () => {
    const fake = fakeMediaConvert({ GetJobCommand: [reply({ Status: "ERROR", ErrorCode: 1040, ErrorMessage: "Invalid audio selector" })] });
    await expect(getJob(fake.client, JOB_ID)).resolves.toStrictEqual({
      jobId: JOB_ID, status: "ERROR", errorCode: 1040, errorMessage: "Invalid audio selector", outputDurationMs: null,
    });
  });

  it.each(["SUBMITTED", "PROGRESSING", "CANCELED"])("maps a %s job", async (status) => {
    const fake = fakeMediaConvert({ GetJobCommand: [reply({ Status: status })] });
    await expect(getJob(fake.client, JOB_ID)).resolves.toStrictEqual({
      jobId: JOB_ID, status, errorCode: null, errorMessage: null, outputDurationMs: null,
    });
  });

  it("leaves out durations and error fields of the wrong type", async () => {
    const details = [{ OutputDetails: [{ DurationInMs: -1 }, { DurationInMs: 1.5 }, { DurationInMs: "100" }, null] }, null, { OutputDetails: "x" }];
    const fake = fakeMediaConvert({ GetJobCommand: [reply({ Status: "ERROR", ErrorCode: "1040", ErrorMessage: 5, OutputGroupDetails: details })] });
    await expect(getJob(fake.client, JOB_ID)).resolves.toStrictEqual({
      jobId: JOB_ID, status: "ERROR", errorCode: null, errorMessage: null, outputDurationMs: null,
    });
  });

  it("reads a real GetJob reply through the client: one GET of the job at the Regional endpoint", async () => {
    const body = JSON.stringify({ job: {
      id: JOB_ID, status: "ERROR", errorCode: 1040, errorMessage: "Invalid audio selector",
      outputGroupDetails: [{ outputDetails: [{ durationInMs: 30041 }] }],
    } });
    const capture = originCapturingHandler({ status: 200, body });
    await expect(getJob(offline(capture.handler), JOB_ID)).resolves.toStrictEqual({
      jobId: JOB_ID, status: "ERROR", errorCode: 1040, errorMessage: "Invalid audio selector", outputDurationMs: 30041,
    });
    expect(capture.requests.map((request) => [request.method, request.path])).toEqual([["GET", JOB_PATH]]);
    expect(capture.origins[0]?.hostname).toBe(REGIONAL);
  });

  it.each([
    ["no Job", { $metadata: {} }],
    ["no Status", reply({})],
    ["an unknown Status", reply({ Status: "QUEUED" })],
    ["another job's Id", reply({ Id: "1671476818694-other1", Status: "COMPLETE" })],
    ["nothing at all", undefined],
  ])("throws MediaConvertReplyError for a reply with %s, naming no value from it", async (_label, answer) => {
    const fake = fakeMediaConvert({ GetJobCommand: [answer] });
    const error = await getJob(fake.client, JOB_ID).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(MediaConvertReplyError);
    expect((error as Error).message).not.toMatch(/QUEUED|other1|1671476818694/);
  });

  it.each(BAD_JOB_IDS)("refuses the job id %j and sends nothing", async (jobId) => {
    const fake = fakeMediaConvert();
    expect(await rejectsField(() => getJob(fake.client, loose<string>(jobId)), "jobId")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("refuses a client without a send method", async () => {
    expect(await rejectsField(() => getJob(loose({}), JOB_ID), "mc")).toBe(true);
  });
});

describe("cancelJob", () => {
  it("sends one CancelJob for the job and resolves with nothing", async () => {
    const fake = fakeMediaConvert({ CancelJobCommand: [{ $metadata: {} }] });
    await expect(cancelJob(fake.client, JOB_ID)).resolves.toBeUndefined();
    expect(fake.sent).toEqual([{ name: "CancelJobCommand", input: { Id: JOB_ID } }]);
  });

  it("is one DELETE of the job at the Regional endpoint through the real client", async () => {
    const capture = originCapturingHandler({ status: 202, body: "{}" });
    await expect(cancelJob(offline(capture.handler), JOB_ID)).resolves.toBeUndefined();
    expect(capture.requests.map((request) => [request.method, request.path])).toEqual([["DELETE", JOB_PATH]]);
    expect(capture.origins[0]?.hostname).toBe(REGIONAL);
  });

  it("passes on an error the SDK throws, unchanged", async () => {
    const refused = new Error("refused by the fake");
    await expect(cancelJob(fakeMediaConvert({ CancelJobCommand: [refused] }).client, JOB_ID)).rejects.toBe(refused);
  });

  it.each(BAD_JOB_IDS)("refuses the job id %j and sends nothing", async (jobId) => {
    const fake = fakeMediaConvert();
    expect(await rejectsField(() => cancelJob(fake.client, loose<string>(jobId)), "jobId")).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("refuses a client without a send method", async () => {
    expect(await rejectsField(() => cancelJob(loose(null), JOB_ID), "mc")).toBe(true);
  });
});

describe("MediaConvertReplyError", () => {
  it("is an Error with its own name", () => {
    const error = new MediaConvertReplyError("GetJob reply is broken");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("MediaConvertReplyError");
    expect(error.message).toBe("GetJob reply is broken");
  });
});
