import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TranscribeClient } from "@aws-sdk/client-transcribe";
import * as ts from "typescript";
import { DeliveryTextError } from "@/lib/media/delivery";
import { audioPrefix, hlsPrefix } from "@/lib/media/keys";
import { KMS_KEY_RULE, LABEL_RULE, MIB, UUID_RULE } from "@/lib/media/rules";
import {
  captionJobName, captionJobOutputKeys, createTranscribeClient, deleteCaptionJob, deleteCaptionJobOutputs, getCaptionJob, readCaptionJobVtt,
  startCaptionJob, TRANSCRIBE_LANGUAGE_CODE, type CaptionJobInput, type TranscribeClientOptions, TranscribeReplyError, type TranscribeSender,
} from "@/lib/media/transcribe";
import type { MediaConfig, MediaRegion } from "@/lib/media/types";
import { CAPTION_VTT } from "./fixtures/captions";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { loose, thrownBy } from "./fixtures/errors";
import { handlerSettings } from "./fixtures/http-handler";
import { originCapturingHandler } from "./fixtures/mediaconvert";
import { fakeS3, isolateAwsEnvironment, refusesField, rejectsField, s3Exception, TEST_CREDENTIALS } from "./fixtures/s3";
import {
  ASSET_ID, AUDIO_KEY, bodyOf, fakeTranscribe, JOB, JOB_NAME, jobReply, JSON_KEY, jsonReply, OTHER_JOB, OUTPUT_KEY, RENDER_ID, startReply,
  TRANSCRIBE_ERROR_MESSAGE, transcribeException, VTT_KEY, wireError,
} from "./fixtures/transcribe";

// Automatic captions' Transcribe core (plan task 5.3a). Requests go to a recorder fake or, through
// a real client, to a capturing handler. The credentials are made up, so nothing reaches AWS. Task
// 5.3b tells getCaptionJob the row's asset, and keeps the paid commands' names in this one module.

isolateAwsEnvironment();

const REGIONS: readonly MediaRegion[] = ["us-east-1", "us-east-2", "us-west-1", "us-west-2"];
const REGIONAL = "transcribe.us-east-2.amazonaws.com";
const KMS_ARN = TEST_MEDIA_CONFIG.kmsKeyArn;
const PROD: MediaConfig = Object.freeze({ ...TEST_MEDIA_CONFIG, keyPrefix: "" });
const AUDIO_FOLDER = audioPrefix(TEST_MEDIA_CONFIG, ASSET_ID, RENDER_ID);
const OTHER_RENDER = "4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c";
const START_INPUT = Object.freeze({
  TranscriptionJobName: JOB_NAME,
  Media: { MediaFileUri: `s3://test-delivery/${AUDIO_KEY}` },
  LanguageCode: "en-US",
  OutputBucketName: "test-delivery",
  OutputKey: OUTPUT_KEY,
  OutputEncryptionKMSKeyId: KMS_ARN,
  Subtitles: { Formats: ["vtt"], OutputStartIndex: 1 },
});
const JOB_INPUT: CaptionJobInput = Object.freeze({ jobId: JOB, assetId: ASSET_ID, audioKey: AUDIO_KEY });

const offline = (requestHandler: TranscribeClientOptions["requestHandler"], cfg: Pick<MediaConfig, "region"> = TEST_MEDIA_CONFIG): TranscribeClient =>
  createTranscribeClient(cfg, { credentials: TEST_CREDENTIALS, requestHandler });
const failureOf = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (failure: unknown) => failure);
/** What a call resolves to, or the error it rejects with. */
const settled = (promise: Promise<unknown>): Promise<unknown> => promise.catch((failure: unknown) => failure);
const withSettings = (change: Readonly<Record<string, unknown>>): MediaConfig => loose<MediaConfig>({ ...TEST_MEDIA_CONFIG, ...change });
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const object = (bytes: Uint8Array, length: unknown = bytes.byteLength) => ({ ContentLength: length, Body: bodyOf(bytes) });
const start = (job: unknown = JOB_INPUT, cfg: MediaConfig = TEST_MEDIA_CONFIG) => {
  const fake = fakeTranscribe({ StartTranscriptionJobCommand: [startReply()] });
  return { fake, result: settled(startCaptionJob(fake.client, cfg, loose<CaptionJobInput>(job))) };
};
const get = (reply: unknown, cfg: MediaConfig = TEST_MEDIA_CONFIG) =>
  getCaptionJob(fakeTranscribe({ GetTranscriptionJobCommand: [reply] }).client, cfg, ASSET_ID, JOB);
const subtitled = (uris: unknown) => jobReply("COMPLETED", { Subtitles: { Formats: ["vtt"], SubtitleFileUris: uris } });

describe("createTranscribeClient", () => {
  it.each(REGIONS)("sends %s requests to the Regional endpoint, offline", async (region) => {
    const capture = originCapturingHandler(jsonReply(jobReply("QUEUED")));
    await getCaptionJob(offline(capture.handler, { region }), { ...TEST_MEDIA_CONFIG, region }, ASSET_ID, JOB);
    expect(capture.origins).toEqual([{ protocol: "https:", hostname: `transcribe.${region}.amazonaws.com`, port: undefined }]);
    expect(capture.requests.map((request) => [request.method, request.path, request.headers["x-amz-target"]]))
      .toEqual([["POST", "/", "Transcribe.GetTranscriptionJob"]]);
  });

  it.each([
    ["AWS_USE_FIPS_ENDPOINT", "true"],
    ["AWS_USE_DUALSTACK_ENDPOINT", "true"],
    ["AWS_ENDPOINT_URL", "https://elsewhere.example"],
    ["AWS_ENDPOINT_URL_TRANSCRIBE", "https://transcribe.elsewhere.example"],
  ])("keeps the Regional endpoint when %s is set, which moves a client made without the pins", async (name, value) => {
    process.env[name] = value;
    const control = originCapturingHandler(jsonReply(jobReply("QUEUED")));
    const unpinned = new TranscribeClient({ region: "us-east-2", credentials: { ...TEST_CREDENTIALS }, requestHandler: control.handler });
    await getCaptionJob(unpinned, TEST_MEDIA_CONFIG, ASSET_ID, JOB);
    expect(control.origins[0]?.hostname).not.toBe(REGIONAL);
    const capture = originCapturingHandler(jsonReply(jobReply("QUEUED")));
    await getCaptionJob(offline(capture.handler), TEST_MEDIA_CONFIG, ASSET_ID, JOB);
    expect(capture.origins.map((origin) => origin.hostname)).toEqual([REGIONAL]);
  });

  it("makes a new client in the settings' Region on every call", async () => {
    const client = createTranscribeClient(TEST_MEDIA_CONFIG);
    expect(client).toBeInstanceOf(TranscribeClient);
    expect(createTranscribeClient(TEST_MEDIA_CONFIG)).not.toBe(client);
    await expect(client.config.region()).resolves.toBe("us-east-2");
  });

  it("gives the SDK a copy of the credentials, which it writes into", async () => {
    const credentials = { ...TEST_CREDENTIALS };
    const capture = originCapturingHandler(jsonReply(jobReply("QUEUED")));
    await getCaptionJob(createTranscribeClient(TEST_MEDIA_CONFIG, { credentials, requestHandler: capture.handler }), TEST_MEDIA_CONFIG, ASSET_ID, JOB);
    expect(credentials).toStrictEqual({ ...TEST_CREDENTIALS });
  });

  it("signs with the static credentials it is given, and sends no session token when it has none", async () => {
    const capture = originCapturingHandler(jsonReply(jobReply("QUEUED")));
    await getCaptionJob(offline(capture.handler), TEST_MEDIA_CONFIG, ASSET_ID, JOB);
    const headers = capture.requests[0]?.headers ?? {};
    expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=TESTACCESSKEYID\/\d{8}\/us-east-2\/transcribe\/aws4_request,/);
    expect(headers).not.toHaveProperty("x-amz-security-token");
  });

  it("keeps a session token, which temporary credentials need", async () => {
    const credentials = { ...TEST_CREDENTIALS, sessionToken: "test-session-token" };
    const capture = originCapturingHandler(jsonReply(jobReply("QUEUED")));
    await getCaptionJob(createTranscribeClient(TEST_MEDIA_CONFIG, { credentials, requestHandler: capture.handler }), TEST_MEDIA_CONFIG, ASSET_ID, JOB);
    expect(capture.requests[0]?.headers["x-amz-security-token"]).toBe("test-session-token");
  });

  it.each(["eu-west-1", "us-gov-west-1", "US-EAST-2", undefined])("refuses the Region %j", (region) => {
    expect(refusesField(() => createTranscribeClient(loose<MediaConfig>({ region })), "region")).toBe(true);
  });

  it.each([null, "us-east-2"])("refuses settings of %j", (cfg) => {
    expect(refusesField(() => createTranscribeClient(loose<MediaConfig>(cfg)), "cfg")).toBe(true);
  });

  it.each([
    ["options", null],
    ["credentials", { credentials: "TESTACCESSKEYID" }],
    ["credentials", { credentials: { accessKeyId: "TESTACCESSKEYID", secretAccessKey: "" } }],
    ["credentials", { credentials: { ...TEST_CREDENTIALS, sessionToken: 5 } }],
    ["requestHandler", { requestHandler: {} }],
    ["requestHandler", { requestHandler: () => undefined }],
  ])("refuses options with a bad %s, naming no credential", (field, options) => {
    const call = () => createTranscribeClient(TEST_MEDIA_CONFIG, loose<TranscribeClientOptions>(options));
    expect(refusesField(call, field)).toBe(true);
    expect((thrownBy(call) as Error).message).not.toMatch(/TESTACCESSKEYID|test-secret-access-key/);
  });
});

// A stalled call must fail, not hold a route open. Transcribe's control calls answer well under a
// second, so the MediaConvert client's limits fit it too (jobs.test.ts).
describe("createTranscribeClient: network limits", () => {
  it("connects within 3 seconds, idles 3 at most, caps no whole request, and keeps an injected handler", async () => {
    const settings = await handlerSettings(createTranscribeClient(TEST_MEDIA_CONFIG));
    expect([settings.connectionTimeout, settings.socketTimeout, settings.requestTimeout]).toEqual([3_000, 3_000, undefined]);
    const capture = originCapturingHandler(jsonReply(jobReply("QUEUED")));
    expect(offline(capture.handler).config.requestHandler).toBe(capture.handler);
  });

  it("tries a call 3 times at most though AWS_MAX_ATTEMPTS is 10", async () => {
    process.env.AWS_MAX_ATTEMPTS = "10";
    const unpinned = new TranscribeClient({ region: "us-east-2", credentials: { ...TEST_CREDENTIALS } });
    await expect(unpinned.config.maxAttempts()).resolves.toBe(10);
    await expect(createTranscribeClient(TEST_MEDIA_CONFIG).config.maxAttempts()).resolves.toBe(3);
  });

  // A Start the SDK tried again could land after the first had gone through; the next read's own
  // Start retries safely instead, as a ConflictException (the main session's ruling on name reuse).
  it("never retries a Start: a server error is sent once, where Get tries 3 times", async () => {
    const started = originCapturingHandler(wireError("InternalFailureException", 500), wireError("InternalFailureException", 500));
    const failure = await failureOf(startCaptionJob(offline(started.handler), TEST_MEDIA_CONFIG, JOB_INPUT));
    expect(failure).toMatchObject({ name: "InternalFailureException" });
    expect(started.requests).toHaveLength(1);
    const read = originCapturingHandler(...Array.from({ length: 3 }, () => wireError("InternalFailureException", 500)));
    expect(await failureOf(getCaptionJob(offline(read.handler), TEST_MEDIA_CONFIG, ASSET_ID, JOB))).toMatchObject({ name: "InternalFailureException" });
    expect(read.requests).toHaveLength(3);
  });
});

describe("captionJobName and captionJobOutputKeys", () => {
  it("names a job alma41-<env>-<jobId>", () => {
    expect(captionJobName(TEST_MEDIA_CONFIG, JOB)).toBe(JOB_NAME);
    expect(captionJobName({ env: "main" }, JOB)).toBe(`alma41-main-${JOB}`);
    expect(captionJobName({ env: `a${"b".repeat(15)}` }, JOB)).toHaveLength(60);
  });

  it.each(["", "Dev", "d", "a".repeat(17), "dev_x", "1dev", 5, undefined])("refuses the env %j, naming env", (env) => {
    expect((thrownBy(() => captionJobName(loose<MediaConfig>({ env }), JOB)) as Error).message).toBe(`env ${LABEL_RULE}`);
  });

  it.each(["", JOB.toUpperCase(), `${JOB}/`, "../x", 5, undefined])("refuses the job id %j, naming jobId", (jobId) => {
    const error = thrownBy(() => captionJobName(TEST_MEDIA_CONFIG, loose<string>(jobId)));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toBe(`jobId ${UUID_RULE}`);
  });

  it("refuses settings that are not an object, naming cfg", () => {
    expect(refusesField(() => captionJobName(loose<MediaConfig>(null), JOB), "cfg")).toBe(true);
  });

  it("keeps a job's output in its own folder, named after the job", () => {
    const keys = captionJobOutputKeys(TEST_MEDIA_CONFIG, ASSET_ID, JOB);
    expect(keys).toStrictEqual({ vtt: VTT_KEY, json: JSON_KEY });
    expect(Object.isFrozen(keys)).toBe(true);
    const prod = captionJobOutputKeys(PROD, ASSET_ID, JOB);
    expect([prod.vtt, prod.json].filter((key) => !key.startsWith(`assets/${ASSET_ID}/captions/auto/${JOB}/`))).toEqual([]);
  });
});

describe("startCaptionJob", () => {
  it("sends exactly the job name alma41-<env>-<id>, the M4A's s3 URI, en-US, our bucket, the auto folder, the media key ARN and VTT subtitles from 1, and nothing else", async () => {
    const { fake, result } = start();
    expect(await result).toBe("started");
    expect(fake.sent).toStrictEqual([{ name: "StartTranscriptionJobCommand", input: START_INPUT }]);
    expect(TRANSCRIBE_LANGUAGE_CODE).toBe("en-US");
  });

  it("puts the same seven fields on the wire", async () => {
    const capture = originCapturingHandler(jsonReply(startReply()));
    await expect(startCaptionJob(offline(capture.handler), TEST_MEDIA_CONFIG, JOB_INPUT)).resolves.toBe("started");
    expect(capture.requests).toHaveLength(1);
    const [request] = capture.requests;
    expect([request.method, request.path, request.headers["x-amz-target"], request.headers["content-type"]])
      .toEqual(["POST", "/", "Transcribe.StartTranscriptionJob", "application/x-amz-json-1.1"]);
    expect(JSON.parse(request.body ?? "")).toStrictEqual(START_INPUT);
  });

  it("a repeated job name answers already_started", async () => {
    const fake = fakeTranscribe({ StartTranscriptionJobCommand: [transcribeException("ConflictException", 400)] });
    await expect(startCaptionJob(fake.client, TEST_MEDIA_CONFIG, JOB_INPUT)).resolves.toBe("already_started");
    const capture = originCapturingHandler(wireError("ConflictException"));
    await expect(startCaptionJob(offline(capture.handler), TEST_MEDIA_CONFIG, JOB_INPUT)).resolves.toBe("already_started");
    expect(capture.requests).toHaveLength(1);
  });

  it.each([
    ["BadRequestException", transcribeException("BadRequestException", 400)],
    ["LimitExceededException", transcribeException("LimitExceededException", 400)],
    ["InternalFailureException", transcribeException("InternalFailureException", 500)],
    ["a network error", new Error("socket hang up")],
  ])("passes on %s unchanged", async (_label, failure) => {
    const fake = fakeTranscribe({ StartTranscriptionJobCommand: [failure] });
    await expect(startCaptionJob(fake.client, TEST_MEDIA_CONFIG, JOB_INPUT)).rejects.toBe(failure);
  });

  const BAD_START_REPLIES: readonly (readonly [string, unknown])[] = [
    ["an empty reply", {}],
    ["a null job", { TranscriptionJob: null }],
    ["a job without a name", { TranscriptionJob: {} }],
    ["another job's name", { TranscriptionJob: { TranscriptionJobName: `alma41-dev-${OTHER_JOB}` } }],
    ["an inherited name", { TranscriptionJob: Object.create({ TranscriptionJobName: JOB_NAME }) }],
    ["an inherited job", Object.create({ TranscriptionJob: startReply().TranscriptionJob })],
    ["no reply at all", undefined],
    ["a string reply", JOB_NAME],
  ];

  it.each(BAD_START_REPLIES)("refuses a Start reply that is not about our job: %s", async (_label, reply) => {
    const fake = fakeTranscribe({ StartTranscriptionJobCommand: [reply] });
    const error = await failureOf(startCaptionJob(fake.client, TEST_MEDIA_CONFIG, JOB_INPUT));
    expect(error).toBeInstanceOf(TranscribeReplyError);
    expect(error).toMatchObject({ name: "TranscribeReplyError", message: "StartTranscriptionJob reply is not about the job asked for" });
  });

  const AUDIO_KEY_RULE = "audioKey must be an .m4a file directly in the audio/ folder of one render of the asset, under the settings' keyPrefix";
  const BAD_AUDIO_KEYS: readonly (readonly [string, unknown])[] = [
    ["the M4A of another asset", `${audioPrefix(TEST_MEDIA_CONFIG, OTHER_JOB, RENDER_ID)}audio.m4a`],
    ["a file in the render's hls/ folder", `${hlsPrefix(TEST_MEDIA_CONFIG, ASSET_ID, RENDER_ID)}audio.m4a`],
    ["a file in a folder under audio/", `${AUDIO_FOLDER}nested/audio.m4a`],
    ["an MP4", `${AUDIO_FOLDER}audio.mp4`],
    ["a name that goes on past .m4a", `${AUDIO_FOLDER}audio.m4a.json`],
    ["a name with ..", `${AUDIO_FOLDER}a..m4a`],
    ["the audio/ folder alone", AUDIO_FOLDER],
    ["a name that is only the extension", `${AUDIO_FOLDER}.m4a`],
    ["a render id that is not a UUID", `dev-test/assets/${ASSET_ID}/renders/not-a-uuid-not-a-uuid-not-a-uuid-1234/audio/audio.m4a`],
    ["an uppercase render id", `dev-test/assets/${ASSET_ID}/renders/${RENDER_ID.toUpperCase()}/audio/audio.m4a`],
    ["the key without the settings' prefix", AUDIO_KEY.slice("dev-test/".length)],
    ["the original upload", `dev-test/assets/${ASSET_ID}/source.webm`],
    ["a key over 1024 characters", `${AUDIO_FOLDER}${"x".repeat(1024)}.m4a`],
    ["a number", 5],
    ["no key", undefined],
  ];

  it.each(BAD_AUDIO_KEYS)("refuses the audio key %s before anything is sent", async (_label, audioKey) => {
    const { fake, result } = start({ ...JOB_INPUT, audioKey });
    const error = await result;
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toBe(AUDIO_KEY_RULE);
    expect(fake.sent).toEqual([]);
  });

  // The job input names no render, so any render of the asset passes: 5.3b builds the key from the
  // job row's own render id (lectureV1Outputs), and which copy to read is its rule (full-length-copy.ts).
  it("accepts the M4A of another render of the same asset: which copy to read is the caller's", async () => {
    const audioKey = `${audioPrefix(TEST_MEDIA_CONFIG, ASSET_ID, OTHER_RENDER)}audio.m4a`;
    const { fake, result } = start({ ...JOB_INPUT, audioKey });
    expect(await result).toBe("started");
    expect(fake.sent[0]?.input).toMatchObject({ Media: { MediaFileUri: `s3://test-delivery/${audioKey}` } });
  });

  const BAD_STARTS: readonly (readonly [string, unknown, MediaConfig, string])[] = [
    ["a bad job id", { ...JOB_INPUT, jobId: "x" }, TEST_MEDIA_CONFIG, `jobId ${UUID_RULE}`],
    ["a bad asset id", { ...JOB_INPUT, assetId: "x" }, TEST_MEDIA_CONFIG, `assetId ${UUID_RULE}`],
    ["a KMS key in us-west-2", JOB_INPUT, withSettings({ kmsKeyArn: KMS_ARN.replace(":us-east-2:", ":us-west-2:") }), `kmsKeyArn ${KMS_KEY_RULE}`],
    ["a KMS alias", JOB_INPUT, withSettings({ kmsKeyArn: "arn:aws:kms:us-east-2:111122223333:alias/media" }), `kmsKeyArn ${KMS_KEY_RULE}`],
    ["no KMS key", JOB_INPUT, withSettings({ kmsKeyArn: undefined }), `kmsKeyArn ${KMS_KEY_RULE}`],
    ["a bad env", JOB_INPUT, withSettings({ env: "Dev" }), `env ${LABEL_RULE}`],
  ];

  it.each(BAD_STARTS)("refuses %s before anything is sent", async (_label, job, cfg, message) => {
    const { fake, result } = start(job, cfg);
    const error = await result;
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toBe(message);
    expect(fake.sent).toEqual([]);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad delivery bucket", () => startCaptionJob(fakeTranscribe().client, withSettings({ deliveryBucket: "Bad_Bucket" }), JOB_INPUT), "deliveryBucket"],
    ["a bad key prefix", () => startCaptionJob(fakeTranscribe().client, withSettings({ keyPrefix: "Dev/" }), JOB_INPUT), "keyPrefix"],
    ["a bad Region", () => startCaptionJob(fakeTranscribe().client, withSettings({ region: "eu-west-1" }), JOB_INPUT), "region"],
    ["no job", () => startCaptionJob(fakeTranscribe().client, TEST_MEDIA_CONFIG, loose<CaptionJobInput>(null)), "job"],
    ["no settings", () => startCaptionJob(fakeTranscribe().client, loose<MediaConfig>(null), JOB_INPUT), "cfg"],
  ])("refuses %s before anything is sent, naming the field", async (_label, call, field) => {
    expect(await rejectsField(call, field)).toBe(true);
  });

  it("refuses a client without send before anything else", async () => {
    const error = await failureOf(startCaptionJob(loose({}), TEST_MEDIA_CONFIG, JOB_INPUT));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toBe("client must be a Transcribe client with a send method");
  });

  it("no message the module throws repeats a value", async () => {
    const replies = await Promise.all(BAD_START_REPLIES.map(([, reply]) =>
      failureOf(startCaptionJob(fakeTranscribe({ StartTranscriptionJobCommand: [reply] }).client, TEST_MEDIA_CONFIG, JOB_INPUT))));
    const keys = await Promise.all(BAD_AUDIO_KEYS.map(([, audioKey]) => start({ ...JOB_INPUT, audioKey }).result));
    const starts = await Promise.all(BAD_STARTS.map(([, job, cfg]) => start(job, cfg).result));
    const messages = [...replies, ...keys, ...starts].map((error) => (error instanceof Error ? error.message : "no error"));
    expect(messages).not.toContain("no error");
    const values = [TRANSCRIBE_ERROR_MESSAGE, KMS_ARN, "test-delivery", JOB, ASSET_ID, RENDER_ID];
    expect(messages.filter((message) => values.some((value) => message.includes(value)))).toEqual([]);
  });
});

describe("getCaptionJob", () => {
  it.each([
    ["QUEUED", "queued"],
    ["IN_PROGRESS", "in_progress"],
    ["COMPLETED", "completed"],
    ["FAILED", "failed"],
  ])("maps %s to %s", async (status, mapped) => {
    const fake = fakeTranscribe({ GetTranscriptionJobCommand: [jobReply(status)] });
    const result = await getCaptionJob(fake.client, TEST_MEDIA_CONFIG, ASSET_ID, JOB);
    expect(result).toStrictEqual({ status: mapped, outputMatches: true });
    expect(Object.isFrozen(result)).toBe(true);
    expect(fake.sent).toStrictEqual([{ name: "GetTranscriptionJobCommand", input: { TranscriptionJobName: JOB_NAME } }]);
  });

  it("answers missing for a job AWS no longer has", async () => {
    await expect(get(transcribeException("NotFoundException", 400))).resolves.toStrictEqual({ status: "missing", outputMatches: true });
    const capture = originCapturingHandler(wireError("NotFoundException"));
    await expect(getCaptionJob(offline(capture.handler), TEST_MEDIA_CONFIG, ASSET_ID, JOB)).resolves.toStrictEqual({ status: "missing", outputMatches: true });
    expect(capture.requests).toHaveLength(1);
  });

  it("getCaptionJob never returns FailureReason or any URI", async () => {
    const result = await get(jobReply("FAILED", {
      FailureReason: TRANSCRIBE_ERROR_MESSAGE,
      Transcript: { TranscriptFileUri: `https://s3.us-east-2.amazonaws.com/test-delivery/${JSON_KEY}` },
    }));
    expect(result).toStrictEqual({ status: "failed", outputMatches: true });
    expect(JSON.stringify(result)).not.toMatch(/arn:|https:/);
  });

  it.each<readonly [string, unknown, MediaConfig]>([
    ["the s3 URI", subtitled([`s3://test-delivery/${VTT_KEY}`]), TEST_MEDIA_CONFIG],
    ["the path-style https URL", subtitled([`https://s3.us-east-2.amazonaws.com/test-delivery/${VTT_KEY}`]), TEST_MEDIA_CONFIG],
    ["the virtual-hosted https URL", subtitled([`https://test-delivery.s3.us-east-2.amazonaws.com/${VTT_KEY}`]), TEST_MEDIA_CONFIG],
    ["no Subtitles", jobReply("COMPLETED"), TEST_MEDIA_CONFIG],
    ["empty Subtitles", jobReply("COMPLETED", { Subtitles: {} }), TEST_MEDIA_CONFIG],
    ["an empty list", subtitled([]), TEST_MEDIA_CONFIG],
    ["our key without a prefix, as in production", subtitled([`s3://test-delivery/assets/${ASSET_ID}/captions/auto/${JOB}/${JOB_NAME}.vtt`]), PROD],
    ["the production https URL", subtitled([`https://s3.us-east-2.amazonaws.com/test-delivery/assets/${ASSET_ID}/captions/auto/${JOB}/${JOB_NAME}.vtt`]), PROD],
    // Own properties only: an inherited subtitle field lists no file, so 5.3b reads the job's own key.
    ["an inherited Subtitles, which lists no file", {
      TranscriptionJob: Object.assign(Object.create({ Subtitles: { SubtitleFileUris: ["s3://other-delivery/x.vtt"] } }), {
        TranscriptionJobName: JOB_NAME, TranscriptionJobStatus: "COMPLETED",
      }),
    }, TEST_MEDIA_CONFIG],
    ["inherited SubtitleFileUris, which list no file", jobReply("COMPLETED", { Subtitles: Object.create({ SubtitleFileUris: ["s3://other-delivery/x.vtt"] }) }), TEST_MEDIA_CONFIG],
  ])("a subtitle URI that names our key matches: %s", async (_label, reply, cfg) => {
    await expect(get(reply, cfg)).resolves.toStrictEqual({ status: "completed", outputMatches: true });
  });

  const other = (folder: string) => `s3://test-delivery/${folder}${JOB_NAME}.vtt`;
  it.each<readonly [string, unknown, MediaConfig]>([
    ["the .json", subtitled([`s3://test-delivery/${JSON_KEY}`]), TEST_MEDIA_CONFIG],
    ["another job's .vtt", subtitled([`s3://test-delivery/dev-test/assets/${ASSET_ID}/captions/auto/${OTHER_JOB}/alma41-dev-${OTHER_JOB}.vtt`]), TEST_MEDIA_CONFIG],
    ["our name in another job's folder", subtitled([other(`dev-test/assets/${ASSET_ID}/captions/auto/${OTHER_JOB}/`)]), TEST_MEDIA_CONFIG],
    ["our name in a render's audio/ folder", subtitled([other(`dev-test/assets/${ASSET_ID}/renders/${RENDER_ID}/audio/`)]), TEST_MEDIA_CONFIG],
    ["an asset segment that is not a UUID", subtitled([other(`dev-test/assets/${"x".repeat(36)}/captions/auto/${JOB}/`)]), TEST_MEDIA_CONFIG],
    ["the .vtt one level up, without auto/", subtitled([other(`dev-test/assets/${ASSET_ID}/captions/${JOB}/`)]), TEST_MEDIA_CONFIG],
    // getCaptionJob is told the row's asset (task 5.3b), so only that asset's folder holds our key.
    ["our job's folder and name under another asset's folder", subtitled([other(`dev-test/assets/${RENDER_ID}/captions/auto/${JOB}/`)]), TEST_MEDIA_CONFIG],
    ["another bucket", subtitled([`s3://other-delivery/${VTT_KEY}`]), TEST_MEDIA_CONFIG],
    ["us-west-2, path-style", subtitled([`https://s3.us-west-2.amazonaws.com/test-delivery/${VTT_KEY}`]), TEST_MEDIA_CONFIG],
    ["us-west-2, virtual-hosted", subtitled([`https://test-delivery.s3.us-west-2.amazonaws.com/${VTT_KEY}`]), TEST_MEDIA_CONFIG],
    ["http", subtitled([`http://s3.us-east-2.amazonaws.com/test-delivery/${VTT_KEY}`]), TEST_MEDIA_CONFIG],
    ["S3:// in capitals", subtitled([`S3://test-delivery/${VTT_KEY}`]), TEST_MEDIA_CONFIG],
    ["a query string", subtitled([`s3://test-delivery/${VTT_KEY}?versionId=1`]), TEST_MEDIA_CONFIG],
    ["our URI twice", subtitled([`s3://test-delivery/${VTT_KEY}`, `s3://test-delivery/${VTT_KEY}`]), TEST_MEDIA_CONFIG],
    ["a number in the list", subtitled([5]), TEST_MEDIA_CONFIG],
    ["a string in place of the list", subtitled(`s3://test-delivery/${VTT_KEY}`), TEST_MEDIA_CONFIG],
    ["the key without dev-test/", subtitled([`s3://test-delivery/assets/${ASSET_ID}/captions/auto/${JOB}/${JOB_NAME}.vtt`]), TEST_MEDIA_CONFIG],
    ["the dev key, in production", subtitled([`s3://test-delivery/${VTT_KEY}`]), PROD],
  ])("flags a subtitle URI that is not our key: %s", async (_label, reply, cfg) => {
    await expect(get(reply, cfg)).resolves.toStrictEqual({ status: "completed", outputMatches: false });
  });

  it.each([
    ["not our name", { TranscriptionJob: { TranscriptionJobName: `alma41-dev-${OTHER_JOB}`, TranscriptionJobStatus: "COMPLETED" } }],
    ["no TranscriptionJob", {}],
    ["no reply at all", undefined],
    ["an inherited name", { TranscriptionJob: Object.create({ TranscriptionJobName: JOB_NAME, TranscriptionJobStatus: "COMPLETED" }) }],
  ])("refuses a Get reply that is not about our job: %s", async (_label, reply) => {
    const error = await failureOf(get(reply));
    expect(error).toBeInstanceOf(TranscribeReplyError);
    expect((error as Error).message).toBe("GetTranscriptionJob reply is not about the job asked for");
  });

  it.each([
    ["PAUSED", jobReply("PAUSED")],
    ["completed", jobReply("completed")],
    ["constructor", jobReply("constructor")],
    ["no status", jobReply(undefined)],
    ["an inherited status", { TranscriptionJob: Object.assign(Object.create({ TranscriptionJobStatus: "COMPLETED" }), { TranscriptionJobName: JOB_NAME }) }],
  ])("refuses a Get reply with no known status: %s", async (_label, reply) => {
    const error = await failureOf(get(reply));
    expect(error).toBeInstanceOf(TranscribeReplyError);
    expect((error as Error).message).toBe("GetTranscriptionJob reply has no known job status");
  });

  it.each([
    ["BadRequestException", transcribeException("BadRequestException", 400)],
    ["LimitExceededException", transcribeException("LimitExceededException", 400)],
    ["a network error", new Error("socket hang up")],
  ])("passes on any other Get error unchanged: %s", async (_label, failure) => {
    await expect(get(failure)).rejects.toBe(failure);
  });

  it("a completed job read through a real client", async () => {
    const reply = subtitled([`https://s3.us-east-2.amazonaws.com/test-delivery/${VTT_KEY}`]);
    const capture = originCapturingHandler(jsonReply(reply));
    await expect(getCaptionJob(offline(capture.handler), TEST_MEDIA_CONFIG, ASSET_ID, JOB)).resolves.toStrictEqual({ status: "completed", outputMatches: true });
    expect(JSON.parse(capture.requests[0]?.body ?? "")).toStrictEqual({ TranscriptionJobName: JOB_NAME });
  });
});

describe("deleteCaptionJob", () => {
  it("sends only the job's name", async () => {
    const fake = fakeTranscribe({ DeleteTranscriptionJobCommand: [{}] });
    await expect(deleteCaptionJob(fake.client, TEST_MEDIA_CONFIG, JOB)).resolves.toBeUndefined();
    expect(fake.sent).toStrictEqual([{ name: "DeleteTranscriptionJobCommand", input: { TranscriptionJobName: JOB_NAME } }]);
  });

  it.each([
    ["BadRequestException", transcribeException("BadRequestException", 400)],
    ["NotFoundException", transcribeException("NotFoundException", 400)],
    ["LimitExceededException", transcribeException("LimitExceededException", 400)],
    ["any other error", new Error("x")],
  ])("passes every Delete error on: %s", async (_label, failure) => {
    const fake = fakeTranscribe({ DeleteTranscriptionJobCommand: [failure] });
    await expect(deleteCaptionJob(fake.client, TEST_MEDIA_CONFIG, JOB)).rejects.toBe(failure);
  });
});

describe("refusals before Get or Delete", () => {
  const calls: readonly (readonly [string, (client: ReturnType<typeof fakeTranscribe>["client"]) => Promise<unknown>, string])[] = [
    ["Get, a bad job id", (client) => getCaptionJob(client, TEST_MEDIA_CONFIG, ASSET_ID, "x"), "jobId"],
    ["Get, a bad asset id", (client) => getCaptionJob(client, TEST_MEDIA_CONFIG, "x", JOB), "assetId"],
    ["Get, a bad env", (client) => getCaptionJob(client, withSettings({ env: "" }), ASSET_ID, JOB), "env"],
    ["Get, a bad bucket", (client) => getCaptionJob(client, withSettings({ deliveryBucket: "Bad_Bucket" }), ASSET_ID, JOB), "deliveryBucket"],
    ["Get, a bad Region", (client) => getCaptionJob(client, withSettings({ region: "eu-west-1" }), ASSET_ID, JOB), "region"],
    ["Get, a bad keyPrefix", (client) => getCaptionJob(client, withSettings({ keyPrefix: "Dev/" }), ASSET_ID, JOB), "keyPrefix"],
    ["Delete, a bad job id", (client) => deleteCaptionJob(client, TEST_MEDIA_CONFIG, JOB.toUpperCase()), "jobId"],
    ["Delete, a bad env", (client) => deleteCaptionJob(client, withSettings({ env: undefined }), JOB), "env"],
  ];

  it.each(calls)("refuses a bad job id or env before sending Get or Delete: %s", async (_label, call, field) => {
    const fake = fakeTranscribe({ GetTranscriptionJobCommand: [jobReply("QUEUED")], DeleteTranscriptionJobCommand: [{}] });
    expect(await rejectsField(() => call(fake.client), field)).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it.each<readonly [string, (client: TranscribeSender) => Promise<unknown>]>([
    ["Get", (client) => getCaptionJob(client, TEST_MEDIA_CONFIG, ASSET_ID, JOB)],
    ["Delete", (client) => deleteCaptionJob(client, TEST_MEDIA_CONFIG, JOB)],
  ])("refuses a client without send: %s", async (_label, call) => {
    await expect(call(loose({ send: "x" }))).rejects.toThrow("client must be a Transcribe client with a send method");
  });
});

describe("readCaptionJobVtt", () => {
  const read = (reply: unknown) => readCaptionJobVtt(TEST_MEDIA_CONFIG, fakeS3({ GetObjectCommand: [reply] }).client, ASSET_ID, JOB);

  it("makes one ranged GET of the job's .vtt", async () => {
    const fake = fakeS3({ GetObjectCommand: [object(utf8(CAPTION_VTT))] });
    const result = await readCaptionJobVtt(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, JOB);
    expect(result).toStrictEqual({ kind: "text", text: CAPTION_VTT });
    expect(Object.isFrozen(result)).toBe(true);
    expect(fake.sent).toStrictEqual([{ name: "GetObjectCommand", input: { Bucket: "test-delivery", Key: VTT_KEY, Range: `bytes=0-${MIB}` } }]);
  });

  it("answers missing for NoSuchKey", async () => {
    const result = await read(s3Exception("NoSuchKey", 404));
    expect(result).toStrictEqual({ kind: "missing" });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each<readonly [string, unknown]>([
    ["S3's InvalidRange", s3Exception("InvalidRange", 416)],
    ["a 0-byte body", object(new Uint8Array(0))],
    ["a byte order mark alone", object(Uint8Array.from([0xef, 0xbb, 0xbf]))],
  ])("reads %s as empty", async (_label, reply) => {
    const error = await failureOf(read(reply));
    expect(error).toBeInstanceOf(DeliveryTextError);
    expect(error).toMatchObject({ reason: "empty" });
  });

  it("reads at most 1 MiB: a longer object is refused unread and its stream closed", async () => {
    const reply = object(new Uint8Array(8), MIB + 1);
    expect(await failureOf(read(reply))).toMatchObject({ name: "DeliveryTextError", reason: "too_large" });
    expect(reply.Body.destroy).toHaveBeenCalledTimes(1);
    expect(reply.Body.transformToByteArray).not.toHaveBeenCalled();
  });

  it("refuses bytes that are not UTF-8", async () => {
    expect(await failureOf(read(object(Uint8Array.from([0xff, 0xfe]))))).toMatchObject({ reason: "not_utf8" });
  });

  it("passes on AccessDenied unchanged", async () => {
    const failure = s3Exception("AccessDenied", 403);
    await expect(read(failure)).rejects.toBe(failure);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => readCaptionJobVtt(TEST_MEDIA_CONFIG, fakeS3().client, "x", JOB), "assetId"],
    ["a bad job id", () => readCaptionJobVtt(TEST_MEDIA_CONFIG, fakeS3().client, ASSET_ID, "x"), "jobId"],
    ["a bad bucket", () => readCaptionJobVtt(withSettings({ deliveryBucket: "Bad_Bucket" }), fakeS3().client, ASSET_ID, JOB), "deliveryBucket"],
    ["a bad env", () => readCaptionJobVtt(withSettings({ env: "" }), fakeS3().client, ASSET_ID, JOB), "env"],
    ["a client without send", () => readCaptionJobVtt(TEST_MEDIA_CONFIG, loose({}), ASSET_ID, JOB), "s3"],
  ])("refuses bad ids or a bad bucket before reading: %s", async (_label, call, field) => {
    expect(await rejectsField(call, field)).toBe(true);
  });
});

describe("deleteCaptionJobOutputs", () => {
  it("deletes the .vtt, then the .json", async () => {
    const fake = fakeS3({ DeleteObjectCommand: [{}, {}] });
    await expect(deleteCaptionJobOutputs(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, JOB)).resolves.toBeUndefined();
    expect(fake.sent).toStrictEqual([
      { name: "DeleteObjectCommand", input: { Bucket: "test-delivery", Key: VTT_KEY } },
      { name: "DeleteObjectCommand", input: { Bucket: "test-delivery", Key: JSON_KEY } },
    ]);
  });

  it("stops at a failed delete and passes the error on", async () => {
    const failure = s3Exception("AccessDenied", 403);
    const fake = fakeS3({ DeleteObjectCommand: [failure, {}] });
    await expect(deleteCaptionJobOutputs(TEST_MEDIA_CONFIG, fake.client, ASSET_ID, JOB)).rejects.toBe(failure);
    expect(fake.sent).toHaveLength(1);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => deleteCaptionJobOutputs(TEST_MEDIA_CONFIG, fakeS3().client, "x", JOB), "assetId"],
    ["a bad job id", () => deleteCaptionJobOutputs(TEST_MEDIA_CONFIG, fakeS3().client, ASSET_ID, "../x"), "jobId"],
    ["a bad bucket", () => deleteCaptionJobOutputs(withSettings({ deliveryBucket: "" }), fakeS3().client, ASSET_ID, JOB), "deliveryBucket"],
  ])("refuses bad ids before deleting: %s", async (_label, call, field) => {
    expect(await rejectsField(call, field)).toBe(true);
  });
});

// No AWS text may be read, stored or logged (the split's security shape). The returned objects are
// checked above; this checks the code itself, comments left out, as go-live.test.ts scans for the
// one module that deletes a transcript.
describe("the source text", () => {
  it("names no FailureReason or TranscriptFileUri and logs nothing", () => {
    const file = join(__dirname, "..", "..", "..", "src", "lib", "media", "transcribe.ts");
    const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { removeComments: true } }).outputText;
    expect(["FailureReason", "TranscriptFileUri", "console."].filter((text) => code.includes(text))).toEqual([]);
    expect(code).toContain("TranscriptionJobName");
  });

  // Every paid Start goes through startCaptionJob's one-try rule, and every Delete through its own
  // function, so no other file may name the two commands, even in a comment (5.3a's security review).
  it("no file under src/ but transcribe.ts names StartTranscriptionJobCommand or DeleteTranscriptionJobCommand", () => {
    const src = join(__dirname, "..", "..", "..", "src");
    const core = join(src, "lib", "media", "transcribe.ts");
    const files = readdirSync(src, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    const names = ["StartTranscriptionJobCommand", "DeleteTranscriptionJobCommand"];
    const naming = files.filter((file) => file !== core && names.some((name) => readFileSync(file, "utf8").includes(name)));
    expect(naming).toEqual([]);
    expect(files.length).toBeGreaterThan(100);
    expect(names.filter((name) => readFileSync(core, "utf8").includes(name))).toEqual(names);
  });
});
