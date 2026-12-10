import {
  CancelJobCommand,
  CreateJobCommand,
  type CreateJobCommandInput,
  GetJobCommand,
  MediaConvertClient,
  type MediaConvertClientConfig,
} from "@aws-sdk/client-mediaconvert";
import { checkedClientOptions, type ClientOptions } from "./client-options";
import { isUuid } from "./keys";
import { isBucketName } from "./rules";
import type { MediaConfig } from "./types";

// MediaConvert jobs (ARCHITECTURE.md 8.3): the client, the three calls the app makes, and the
// reader for the job state change events that EventBridge delivers.

/** The one method the core calls on MediaConvert. A MediaConvertClient fits, and so does a test's recorder. */
export type MediaConvertSender = Pick<MediaConvertClient, "send">;

/** Test-only options: made-up credentials, and a stand-in HTTP handler that records requests. */
export type MediaConvertClientOptions = ClientOptions<MediaConvertClientConfig["requestHandler"]>;

/** A MediaConvert reply the core cannot use, such as a job without an id. Never holds values. */
export class MediaConvertReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MediaConvertReplyError";
  }
}

/** What startJob returns. */
export type StartedJob = { readonly jobId: string };

/** startJob's options: a signal that aborts CreateJob, such as AbortSignal.timeout's, handed to every try. */
export type StartJobOptions = { readonly abortSignal?: AbortSignal };

/** The statuses GetJob reports. */
export type MediaConvertJobStatus = "SUBMITTED" | "PROGRESSING" | "COMPLETE" | "CANCELED" | "ERROR";

/** What getJob returns. */
export type JobSnapshot = {
  readonly jobId: string;
  readonly status: MediaConvertJobStatus;
  /** MediaConvert's error code, such as 1040, when the job has one. */
  readonly errorCode: number | null;
  readonly errorMessage: string | null;
  /**
   * The video's length in milliseconds once outputs exist: the HLS group's longest output, never a
   * frame capture's, which MediaConvert gives 10 s a capture (ER1-F6). Null before then, or when the
   * reply can't say which group is the HLS one. GetJob carries no input duration, so this is the
   * length after the input clip, which ends a margin past the cap: an output over the cap shows an
   * upload over it (the profile's isOverDurationCap, K6a b).
   */
  readonly outputDurationMs: number | null;
};

/** The job statuses parseMediaConvertEvent accepts. */
export type JobEventStatus = "INPUT_INFORMATION" | "PROGRESSING" | "COMPLETE" | "ERROR" | "CANCELED";

/** The ids every parsed event carries. */
export type JobEventIds = {
  /** EventBridge's id for the event, which the webhook records to drop repeats. */
  readonly eventId: string;
  readonly jobId: string;
  readonly assetId: string;
  readonly renderId: string;
};

/** A job state change, read from an EventBridge event. Only COMPLETE and ERROR carry more than ids. */
export type JobEvent =
  | (JobEventIds & { readonly status: "INPUT_INFORMATION" | "PROGRESSING" | "CANCELED" })
  | (JobEventIds & {
      readonly status: "COMPLETE";
      /** Each s3:// .m3u8 path the event names, once: master playlists first, then the renditions'. */
      readonly playlistPaths: readonly string[];
      /** The video's length in milliseconds, the HLS group's longest output, as getJob reads it; null with no HLS group. */
      readonly outputDurationMs: number | null;
    })
  | (JobEventIds & { readonly status: "ERROR"; readonly errorCode: number | null; readonly errorMessage: string | null });

type Fields = Readonly<Record<string, unknown>>;

const JOB_STATUSES: Readonly<Record<MediaConvertJobStatus, true>> = {
  SUBMITTED: true,
  PROGRESSING: true,
  COMPLETE: true,
  CANCELED: true,
  ERROR: true,
};
const EVENT_STATUSES: Readonly<Record<JobEventStatus, true>> = {
  INPUT_INFORMATION: true,
  PROGRESSING: true,
  COMPLETE: true,
  ERROR: true,
  CANCELED: true,
};
// Job ids look like 1671476818694-phptj0. An id goes into a request path, so nothing but
// letters, digits and hyphens may get through.
const JOB_ID = /^[A-Za-z0-9-]{1,64}$/;
// EventBridge's event ids are UUIDs. Any spelling of a short token passes; placeholders and
// paths do not.
const EVENT_ID = /^[A-Za-z0-9-]{1,128}$/;
const EVENT_SOURCE = "aws.mediaconvert";
const EVENT_DETAIL_TYPE = "MediaConvert Job State Change";
// A playlist in printable ASCII; isPlaylistPath holds the captured bucket to the settings' rule.
const PLAYLIST_PATH = /^s3:\/\/([^/]+)\/[\x21-\x7e]{1,1024}\.m3u8$/;
// The HLS group's type as a job's settings spell it (OutputGroupSettings.Type, buildLectureV1Job's
// hlsGroup), and as a COMPLETE event's outputGroupDetails spell it (AWS's event samples, A.30).
const HLS_SETTINGS_TYPE = "HLS_GROUP_SETTINGS";
const HLS_EVENT_TYPE = "HLS_GROUP";

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

const isJobId = (value: unknown): value is string => typeof value === "string" && JOB_ID.test(value);

const isDuration = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

const isPlaylistPath = (value: unknown): value is string =>
  typeof value === "string" && isBucketName(PLAYLIST_PATH.exec(value)?.[1]);

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

// Own properties only, so nothing inherited can stand in for a field of an event or reply.
const own = (fields: Fields, name: string): unknown => (Object.hasOwn(fields, name) ? fields[name] : undefined);

/**
 * One MediaConvert client in cfg.region, at the Regional endpoint
 * https://mediaconvert.<region>.amazonaws.com. Options are for tests only.
 */
export function createMediaConvertClient(cfg: Pick<MediaConfig, "region">, options: MediaConvertClientOptions = {}): MediaConvertClient {
  // The Region, and only the options that were set: credentials copied, the handler as given.
  const checked = checkedClientOptions(cfg, options);
  return new MediaConvertClient({
    // C11: a stalled call fails instead of holding a route open; the SDK's own default lets a
    // socket idle for 5 minutes. MediaConvert answers well under a second, so 3 seconds of idle
    // socket is plenty, and 3 tries fit inside the 12-second bound the caller puts on CreateJob;
    // S3, which streams bodies, keeps 30. No cap on the whole request, as in createS3Client. A
    // test's own handler, in checked, replaces these limits. maxAttempts is pinned against
    // AWS_MAX_ATTEMPTS and ~/.aws/config.
    requestHandler: { connectionTimeout: 3_000, socketTimeout: 3_000 },
    maxAttempts: 3,
    ...checked,
    // The SDK builds the Regional endpoint from the Region alone and never calls
    // DescribeEndpoints. These pins keep any AWS_* variable or ~/.aws/config entry from moving
    // the client to a FIPS, dual-stack or custom host.
    useFipsEndpoint: false,
    useDualstackEndpoint: false,
    ignoreConfiguredEndpointUrls: true,
  });
}

function senderOf(mc: unknown): MediaConvertSender {
  if (!isObject(mc) || typeof mc.send !== "function") throw new TypeError("mc must be a MediaConvert client with a send method");
  return mc as unknown as MediaConvertSender;
}

function jobIdOf(value: unknown): string {
  if (!isJobId(value)) throw new TypeError("jobId must be a MediaConvert job id: 1 to 64 letters, digits or hyphens");
  return value;
}

// Without its token the SDK makes up a new one on every call, and a retried CreateJob would
// start a second, paid job instead of returning the first.
function jobOf(job: CreateJobCommandInput): CreateJobCommandInput {
  // Checked as unknown, since callers outside TypeScript can pass anything.
  const fields: unknown = job;
  if (!isObject(fields) || !isObject(fields.Settings) || !isText(fields.Role) || !isText(fields.Queue)) {
    throw new TypeError("job must be job settings from a profile builder, with a Role, a Queue and Settings");
  }
  if (!isUuid(fields.ClientRequestToken)) throw new TypeError("job.ClientRequestToken must be the render id, a lowercase UUID");
  return job;
}

// Checked as unknown, since callers outside TypeScript can pass anything.
function abortSignalOf(options: StartJobOptions): AbortSignal | undefined {
  const fields: unknown = options;
  if (!isObject(fields)) throw new TypeError("options must be an object");
  const { abortSignal } = fields;
  if (abortSignal !== undefined && !(abortSignal instanceof AbortSignal)) throw new TypeError("options.abortSignal must be an AbortSignal");
  return abortSignal;
}

// The longest duration among the outputs of these groups, or null when none has a whole one.
function longestOutput(groups: readonly unknown[], outputsField: string, durationField: string): number | null {
  const durations = groups
    .flatMap((group) => (isObject(group) ? listOf(own(group, outputsField)) : []))
    .map((output) => (isObject(output) ? own(output, durationField) : undefined))
    .filter(isDuration);
  return durations.length === 0 ? null : durations.reduce((longest, duration) => Math.max(longest, duration));
}

// Only the HLS group's outputs give the video's length: the posters' frame capture output reads 10 s
// a capture, so the longest of every group rounded a short video up to the next 10 s (ER1-F6).
// GetJob's OutputGroupDetails carry no type: each stands at its group's place in the job's
// Settings.OutputGroups, whose OutputGroupSettings.Type names it. The places count only when both
// lists are there and as long, so a reply that can't say which is the HLS group gives no length.
function hlsDetailsOf(job: Fields): readonly unknown[] {
  const details = own(job, "OutputGroupDetails");
  const settings = own(job, "Settings");
  const groups = isObject(settings) ? own(settings, "OutputGroups") : undefined;
  if (!Array.isArray(details) || !Array.isArray(groups) || details.length !== groups.length) return [];
  return details.filter((_detail, index) => {
    const group: unknown = groups[index];
    const groupSettings = isObject(group) ? own(group, "OutputGroupSettings") : undefined;
    return isObject(groupSettings) && own(groupSettings, "Type") === HLS_SETTINGS_TYPE;
  });
}

// A COMPLETE event's groups each name their type, so the HLS group is the one that says so.
const hlsGroupsOf = (groups: unknown): readonly unknown[] =>
  listOf(groups).filter((group) => isObject(group) && own(group, "type") === HLS_EVENT_TYPE);

/**
 * Starts a job, such as one from buildLectureV1Job, and returns MediaConvert's id for it. An
 * aborted signal rejects with the SDK's AbortError, which it never tries again.
 */
export async function startJob(mc: MediaConvertSender, job: CreateJobCommandInput, options: StartJobOptions = {}): Promise<StartedJob> {
  const sender = senderOf(mc);
  const input = jobOf(job);
  const abortSignal = abortSignalOf(options);
  const reply: unknown = await sender.send(new CreateJobCommand(input), abortSignal === undefined ? {} : { abortSignal });
  const id = isObject(reply) && isObject(reply.Job) ? own(reply.Job, "Id") : undefined;
  if (!isJobId(id)) throw new MediaConvertReplyError("CreateJob reply has no valid job id");
  return Object.freeze({ jobId: id });
}

/** A job's status, error code and message, and its HLS group's longest output duration once known. */
export async function getJob(mc: MediaConvertSender, jobId: string): Promise<JobSnapshot> {
  const sender = senderOf(mc);
  const Id = jobIdOf(jobId);
  const reply: unknown = await sender.send(new GetJobCommand({ Id }));
  const job = isObject(reply) ? own(reply, "Job") : undefined;
  if (!isObject(job) || own(job, "Id") !== Id) throw new MediaConvertReplyError("GetJob reply is not about the job asked for");
  const status = own(job, "Status");
  if (typeof status !== "string" || !Object.hasOwn(JOB_STATUSES, status)) {
    throw new MediaConvertReplyError("GetJob reply has no known job status");
  }
  const errorCode = own(job, "ErrorCode");
  const errorMessage = own(job, "ErrorMessage");
  return Object.freeze({
    jobId: Id,
    status: status as MediaConvertJobStatus,
    errorCode: Number.isSafeInteger(errorCode) ? (errorCode as number) : null,
    errorMessage: typeof errorMessage === "string" ? errorMessage : null,
    outputDurationMs: longestOutput(hlsDetailsOf(job), "OutputDetails", "DurationInMs"),
  });
}

/** Asks MediaConvert to cancel a job. */
export async function cancelJob(mc: MediaConvertSender, jobId: string): Promise<void> {
  const sender = senderOf(mc);
  const Id = jobIdOf(jobId);
  await sender.send(new CancelJobCommand({ Id }));
}

// Both field names that AWS's samples use: an HLS group's playlistFilePaths holds its master
// playlist, and each output's outputFilePaths holds a rendition playlist or a file.
function playlistPathsOf(groups: unknown): readonly string[] {
  const objects = listOf(groups).filter(isObject);
  const masters = objects.flatMap((group) => listOf(own(group, "playlistFilePaths")));
  const outputs = objects
    .flatMap((group) => listOf(own(group, "outputDetails")))
    .flatMap((output) => (isObject(output) ? listOf(own(output, "outputFilePaths")) : []));
  return Object.freeze([...new Set([...masters, ...outputs].filter(isPlaylistPath))]);
}

function idsOf(eventId: string, detail: Fields): JobEventIds | null {
  const jobId = own(detail, "jobId");
  const metadata = own(detail, "userMetadata");
  const assetId = isObject(metadata) ? own(metadata, "assetId") : undefined;
  const renderId = isObject(metadata) ? own(metadata, "renderId") : undefined;
  if (!isJobId(jobId) || !isUuid(assetId) || !isUuid(renderId)) return null;
  return { eventId, jobId, assetId, renderId };
}

function eventFor(status: JobEventStatus, ids: JobEventIds, detail: Fields): JobEvent {
  switch (status) {
    case "COMPLETE": {
      const groups = own(detail, "outputGroupDetails");
      return { ...ids, status, playlistPaths: playlistPathsOf(groups), outputDurationMs: longestOutput(hlsGroupsOf(groups), "outputDetails", "durationInMs") };
    }
    case "ERROR": {
      const errorCode = own(detail, "errorCode");
      const errorMessage = own(detail, "errorMessage");
      return {
        ...ids,
        status,
        errorCode: Number.isSafeInteger(errorCode) ? (errorCode as number) : null,
        errorMessage: typeof errorMessage === "string" ? errorMessage : null,
      };
    }
    default:
      // AWS's INPUT_INFORMATION sample lists stream facts (codec, size, frame rate) but no
      // duration, so there is nothing more to read from it.
      return { ...ids, status };
  }
}

/**
 * Reads an EventBridge "MediaConvert Job State Change" by its shape and ids. Returns null for
 * anything else: another source or detail-type, no event or job id, ids in userMetadata that
 * are not lowercase UUIDs, or a status the app does not act on. It never throws. It does not
 * read userMetadata's app or env, so it cannot tell that the app started the job: the
 * EventBridge rule and the webhook handler check that (ARCHITECTURE.md 9.5).
 */
export function parseMediaConvertEvent(body: unknown): JobEvent | null {
  if (!isObject(body) || own(body, "source") !== EVENT_SOURCE || own(body, "detail-type") !== EVENT_DETAIL_TYPE) return null;
  const eventId = own(body, "id");
  const detail = own(body, "detail");
  if (typeof eventId !== "string" || !EVENT_ID.test(eventId) || !isObject(detail)) return null;
  const ids = idsOf(eventId, detail);
  const status = own(detail, "status");
  if (ids === null || typeof status !== "string" || !Object.hasOwn(EVENT_STATUSES, status)) return null;
  return Object.freeze(eventFor(status as JobEventStatus, ids, detail));
}
