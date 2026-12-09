import { DeleteObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import {
  DeleteTranscriptionJobCommand,
  GetTranscriptionJobCommand,
  type LanguageCode,
  StartTranscriptionJobCommand,
  type StartTranscriptionJobCommandInput,
  TranscribeClient,
  type TranscribeClientConfig,
} from "@aws-sdk/client-transcribe";
import { checkedClientOptions, checkedRegion, type ClientOptions } from "./client-options";
import { bytesOf, type DeliveryText, DeliveryTextError, deliveryBucketOf, isNamed, senderOf, utf8Of } from "./delivery";
import { assetPrefix, audioPrefix, captionJobPrefix, isUuid } from "./keys";
import { isLabel, KMS_KEY_RULE, kmsKeyRegion, LABEL_RULE, MIB, SETTINGS_RULE, UUID_RULE } from "./rules";
import type { S3Sender } from "./s3-client";
import type { MediaConfig } from "./types";

// Automatic captions (ARCHITECTURE.md 7.1): one Amazon Transcribe job per caption job row, in the
// settings' Region, reading the full-length copy's M4A and writing its raw output into our own
// delivery bucket under captionJobPrefix, encrypted with the media key. Callers pass keys built by
// keys.ts and the profile, never a path from AWS, and each is held to its asset's folder before
// anything is sent. Every value AWS sends back is untrusted: only a job's own name, its status and
// its subtitle file URI are read, and AWS's text (its failure reason, its transcript URI, an
// error's message) is never read, kept or put in a thrown message. Nothing here logs.

/** The one method the core calls on Transcribe. A TranscribeClient fits, and so does a test's recorder. */
export type TranscribeSender = Pick<TranscribeClient, "send">;

/** Test-only options: made-up credentials, and a stand-in HTTP handler that records requests. */
export type TranscribeClientOptions = ClientOptions<TranscribeClientConfig["requestHandler"]>;

/** A Transcribe reply the core cannot use, such as a job under another name. Never holds values. */
export class TranscribeReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscribeReplyError";
  }
}

/** The spoken language every job is told: captions are English only for now (split Q1 (a)). */
export const TRANSCRIBE_LANGUAGE_CODE: LanguageCode = "en-US";

/** One job to start: the caption job row's id, its asset, and the full-length copy's M4A key. */
export type CaptionJobInput = { readonly jobId: string; readonly assetId: string; readonly audioKey: string };

/** A job's state as the app reads it; missing when AWS no longer has the job. */
export type TranscribeJobStatus = "queued" | "in_progress" | "completed" | "failed" | "missing";

/** What getCaptionJob returns: the status, and whether the reply's subtitle file is our own key. */
export type CaptionJobSnapshot = { readonly status: TranscribeJobStatus; readonly outputMatches: boolean };

type Fields = Readonly<Record<string, unknown>>;
type AwsJobStatus = "QUEUED" | "IN_PROGRESS" | "COMPLETED" | "FAILED";
// Where a job's subtitle file may be named from: the three URI forms of our bucket in our Region,
// and where the asset id sits in a key, all worked out from checked settings before anything is sent.
type OutputPlace = { readonly origins: readonly string[]; readonly assetAt: number };

// A record keyed by AWS's names, read with Object.hasOwn, so nothing inherited maps to a status.
const JOB_STATUSES: Readonly<Record<AwsJobStatus, Exclude<TranscribeJobStatus, "missing">>> = Object.freeze({
  QUEUED: "queued",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  FAILED: "failed",
});
const MISSING_JOB: CaptionJobSnapshot = Object.freeze({ status: "missing", outputMatches: true });
const MISSING_TEXT: DeliveryText = Object.freeze({ kind: "missing" });
// One byte past 1 MiB, as delivery.ts's ranged read asks, so a reply that fills the range shows an
// object longer than the 1 MiB a caption file may be.
const VTT_RANGE = `bytes=0-${MIB}`;
// S3's longest key, and the length of a lowercase UUID.
const MAX_KEY_LENGTH = 1024;
const UUID_LENGTH = 36;
// One name directly in the audio/ folder. Transcribe reads the format from the .m4a name.
const AUDIO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.m4a$/;
const AUDIO_KEY_RULE = "audioKey must be an .m4a file directly in the audio/ folder of one render of the asset, under the settings' keyPrefix";
// Replaces the client's retry step on one Start (the main session's ruling on name reuse): the SDK
// then sends a Start once. A Start it tried again could land after the first had gone through,
// while the next read's own Start already retries safely, as a ConflictException on the same name.
// Object.freeze keeps the literals the options need; tags stays a string[], as the SDK types it.
const ONE_TRY = Object.freeze({ name: "retryMiddleware", step: "finalizeRequest", priority: "high", override: true, tags: ["RETRY"] });

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

// Own properties only, so nothing inherited can stand in for a field of a reply.
const own = (fields: Fields, name: string): unknown => (Object.hasOwn(fields, name) ? fields[name] : undefined);

/**
 * One Transcribe client in cfg.region, at the Regional endpoint
 * https://transcribe.<region>.amazonaws.com. Options are for tests only.
 */
export function createTranscribeClient(cfg: Pick<MediaConfig, "region">, options: TranscribeClientOptions = {}): TranscribeClient {
  // The Region, and only the options that were set: credentials copied, the handler as given.
  const checked = checkedClientOptions(cfg, options);
  return new TranscribeClient({
    // A stalled call fails instead of holding a route open; the SDK's own default lets a socket
    // idle for 5 minutes. Transcribe's control calls answer well under a second, so 3 seconds of
    // idle socket is plenty, as for MediaConvert (jobs.ts). No cap on the whole request. A test's
    // own handler, in checked, replaces these limits. maxAttempts is pinned against
    // AWS_MAX_ATTEMPTS and ~/.aws/config; startCaptionJob sends its Start once.
    requestHandler: { connectionTimeout: 3_000, socketTimeout: 3_000 },
    maxAttempts: 3,
    ...checked,
    // The SDK builds the Regional endpoint from the Region alone. These pins keep any AWS_*
    // variable or ~/.aws/config entry from moving the client to a FIPS, dual-stack or custom host.
    useFipsEndpoint: false,
    useDualstackEndpoint: false,
    ignoreConfiguredEndpointUrls: true,
  });
}

function transcribeSenderOf(client: unknown): TranscribeSender {
  if (!isObject(client) || typeof client.send !== "function") throw new TypeError("client must be a Transcribe client with a send method");
  return client as unknown as TranscribeSender;
}

/**
 * The Transcribe job name of a caption job: alma41-<env>-<jobId>. The row's id is new for every
 * attempt, so the name is the attempt's idempotency token, and the env keeps environments that
 * share an account apart. At most 60 characters, under Transcribe's 200.
 */
export function captionJobName(cfg: Pick<MediaConfig, "env">, jobId: string): string {
  const settings: unknown = cfg;
  if (!isObject(settings)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  const { env } = settings;
  if (!isLabel(env)) throw new TypeError(`env ${LABEL_RULE}`);
  if (!isUuid(jobId)) throw new TypeError(`jobId ${UUID_RULE}`);
  return `alma41-${env}-${jobId}`;
}

/** The two files a job writes, which Transcribe names after the job: its WebVTT subtitles and its JSON transcript. Frozen. */
export function captionJobOutputKeys(cfg: MediaConfig, assetId: string, jobId: string): { readonly vtt: string; readonly json: string } {
  const folder = captionJobPrefix(cfg, assetId, jobId);
  const name = captionJobName(cfg, jobId);
  return Object.freeze({ vtt: `${folder}${name}.vtt`, json: `${folder}${name}.json` });
}

// A key in the audio/ folder of one render of the asset, rebuilt with keys.ts's own builders, so no
// key can send another asset's or another environment's audio to a paid job. No key may hold "..".
function audioKeyOf(cfg: MediaConfig, assetId: string, value: unknown): string {
  const key = typeof value === "string" && value.length <= MAX_KEY_LENGTH && !value.includes("..") ? value : "";
  const renders = `${assetPrefix(cfg, assetId)}renders/`;
  const renderId = key.startsWith(renders) ? key.slice(renders.length, renders.length + UUID_LENGTH) : "";
  if (!isUuid(renderId)) throw new TypeError(AUDIO_KEY_RULE);
  const folder = audioPrefix(cfg, assetId, renderId);
  if (!key.startsWith(folder) || !AUDIO_NAME.test(key.slice(folder.length))) throw new TypeError(AUDIO_KEY_RULE);
  return key;
}

// The settings' own rule (KMS_KEY_RULE), held again for a settings object made by hand.
function kmsKeyOf(cfg: MediaConfig): string {
  const arn = cfg.kmsKeyArn;
  if (kmsKeyRegion(arn) !== checkedRegion(cfg)) throw new TypeError(`kmsKeyArn ${KMS_KEY_RULE}`);
  return arn;
}

// Every value of a Start, checked in this order before anything is sent.
function startInputOf(cfg: MediaConfig, job: CaptionJobInput): StartTranscriptionJobCommandInput {
  const fields: unknown = job;
  if (!isObject(fields)) throw new TypeError("job must be an object with a jobId, an assetId and an audioKey");
  const { jobId, assetId, audioKey } = job;
  const name = captionJobName(cfg, jobId);
  const OutputKey = captionJobPrefix(cfg, assetId, jobId);
  const key = audioKeyOf(cfg, assetId, audioKey);
  const bucket = deliveryBucketOf(cfg);
  // Exactly these seven fields. OutputKey ends in "/", so Transcribe names its files after the job.
  return {
    TranscriptionJobName: name,
    Media: { MediaFileUri: `s3://${bucket}/${key}` },
    LanguageCode: TRANSCRIBE_LANGUAGE_CODE,
    OutputBucketName: bucket,
    OutputKey,
    OutputEncryptionKMSKeyId: kmsKeyOf(cfg),
    Subtitles: { Formats: ["vtt"], OutputStartIndex: 1 },
  };
}

/**
 * Starts the Transcribe job of a caption job row: English speech in the copy's M4A, WebVTT
 * subtitles numbered from 1 into the job's own folder. already_started when Transcribe already has
 * a job of this name, which can only be an earlier Start of this row. Throws a TypeError for a bad
 * value before anything is sent, and TranscribeReplyError for a reply about another job. Any other
 * error is the caller's.
 */
export async function startCaptionJob(client: TranscribeSender, cfg: MediaConfig, job: CaptionJobInput): Promise<"started" | "already_started"> {
  const sender = transcribeSenderOf(client);
  const input = startInputOf(cfg, job);
  const command = new StartTranscriptionJobCommand(input);
  command.middlewareStack.add((next) => (args) => next(args), ONE_TRY);
  let reply: unknown;
  try {
    reply = await sender.send(command);
  } catch (error) {
    // The name is the row's own and unique per attempt, so a conflict is our earlier Start of this job.
    if (isNamed(error, "ConflictException")) return "already_started";
    throw error;
  }
  const started = isObject(reply) ? own(reply, "TranscriptionJob") : undefined;
  if (!isObject(started) || own(started, "TranscriptionJobName") !== input.TranscriptionJobName) {
    throw new TranscribeReplyError("StartTranscriptionJob reply is not about the job asked for");
  }
  return "started";
}

function outputPlaceOf(cfg: MediaConfig, jobId: string): OutputPlace {
  const bucket = deliveryBucketOf(cfg);
  const region = checkedRegion(cfg);
  // Every asset folder is as long as any other, so a job key's asset id starts here. Built through
  // keys.ts, which checks the prefix.
  const assetAt = assetPrefix(cfg, jobId).length - UUID_LENGTH - 1;
  const origins = [`s3://${bucket}/`, `https://s3.${region}.amazonaws.com/${bucket}/`, `https://${bucket}.s3.${region}.amazonaws.com/`];
  return { origins, assetAt };
}

// True when the job lists no subtitle file, or exactly one that is the job's .vtt key in one of our
// bucket's URI forms. The URI is never fetched. getCaptionJob is not told the asset, so the asset id
// is read at its place in the key and the whole key rebuilt and compared: no other job, file, bucket
// or Region matches, but the job's folder under another asset's would. 5.3b reads the output by the
// row's own asset, never by this URI.
function outputMatches(cfg: MediaConfig, jobId: string, job: Fields, place: OutputPlace): boolean {
  const subtitles = own(job, "Subtitles");
  const uris = isObject(subtitles) ? own(subtitles, "SubtitleFileUris") : undefined;
  if (uris === undefined || (Array.isArray(uris) && uris.length === 0)) return true;
  if (!Array.isArray(uris) || uris.length !== 1 || typeof uris[0] !== "string") return false;
  const uri: string = uris[0];
  const origin = place.origins.find((start) => uri.startsWith(start));
  if (origin === undefined) return false;
  const key = uri.slice(origin.length);
  const assetId = key.slice(place.assetAt, place.assetAt + UUID_LENGTH);
  return isUuid(assetId) && key === captionJobOutputKeys(cfg, assetId, jobId).vtt;
}

/**
 * A caption job's Transcribe status, and whether its subtitle file is the job's own .vtt key;
 * missing when Transcribe no longer has the job. Reads the job's name, status and subtitle file
 * URIs only. Throws a TypeError for a bad value before anything is sent, and TranscribeReplyError
 * for a reply about another job or with no known status. Any other error is the caller's.
 */
export async function getCaptionJob(client: TranscribeSender, cfg: MediaConfig, jobId: string): Promise<CaptionJobSnapshot> {
  const sender = transcribeSenderOf(client);
  const name = captionJobName(cfg, jobId);
  const place = outputPlaceOf(cfg, jobId);
  let reply: unknown;
  try {
    reply = await sender.send(new GetTranscriptionJobCommand({ TranscriptionJobName: name }));
  } catch (error) {
    if (isNamed(error, "NotFoundException")) return MISSING_JOB;
    throw error;
  }
  const job = isObject(reply) ? own(reply, "TranscriptionJob") : undefined;
  if (!isObject(job) || own(job, "TranscriptionJobName") !== name) {
    throw new TranscribeReplyError("GetTranscriptionJob reply is not about the job asked for");
  }
  const status = own(job, "TranscriptionJobStatus");
  if (typeof status !== "string" || !Object.hasOwn(JOB_STATUSES, status)) {
    throw new TranscribeReplyError("GetTranscriptionJob reply has no known job status");
  }
  return Object.freeze({ status: JOB_STATUSES[status as AwsJobStatus], outputMatches: outputMatches(cfg, jobId, job, place) });
}

/**
 * Deletes a caption job's Transcribe job, which leaves its output files in our bucket. Every error
 * is the caller's: telling a job that is gone from another bad request would mean reading AWS's text.
 */
export async function deleteCaptionJob(client: TranscribeSender, cfg: MediaConfig, jobId: string): Promise<void> {
  const sender = transcribeSenderOf(client);
  const name = captionJobName(cfg, jobId);
  await sender.send(new DeleteTranscriptionJobCommand({ TranscriptionJobName: name }));
}

/**
 * Reads a job's raw WebVTT as text with one ranged GetObject on the delivery bucket, as
 * readCaptionFile reads a caption file; missing when no object is at the key. Throws
 * DeliveryTextError for an object over 1 MiB, bytes that are not UTF-8 and no text at all (empty),
 * and S3ReplyError for a reply it cannot use. The text is untrusted: the caller runs it through the
 * caption checks before anything is stored. Any other S3 error is the caller's.
 */
export async function readCaptionJobVtt(cfg: MediaConfig, s3: S3Sender, assetId: string, jobId: string): Promise<DeliveryText> {
  const Bucket = deliveryBucketOf(cfg);
  const sender = senderOf(s3);
  const Key = captionJobOutputKeys(cfg, assetId, jobId).vtt;
  let reply: unknown;
  try {
    reply = await sender.send(new GetObjectCommand({ Bucket, Key, Range: VTT_RANGE }));
  } catch (error) {
    if (isNamed(error, "NoSuchKey")) return MISSING_TEXT;
    // S3 answers a ranged GET of a 0-byte object with 416 InvalidRange: that is no text.
    if (isNamed(error, "InvalidRange")) throw new DeliveryTextError("empty");
    throw error;
  }
  const text = utf8Of(await bytesOf(reply));
  if (text === "") throw new DeliveryTextError("empty");
  return Object.freeze({ kind: "text", text });
}

/**
 * Deletes a job's two output files, the .vtt and then the .json, with one DeleteObject each. A
 * failure stops it and is the caller's; S3 answers a key that holds nothing with success too.
 */
export async function deleteCaptionJobOutputs(cfg: MediaConfig, s3: S3Sender, assetId: string, jobId: string): Promise<void> {
  const Bucket = deliveryBucketOf(cfg);
  const sender = senderOf(s3);
  const { vtt, json } = captionJobOutputKeys(cfg, assetId, jobId);
  await sender.send(new DeleteObjectCommand({ Bucket, Key: vtt }));
  await sender.send(new DeleteObjectCommand({ Bucket, Key: json }));
}
