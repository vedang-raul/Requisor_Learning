import { contentKeyHex } from "@/lib/media/content-keys";
import { cancelJob, getJob, type JobSnapshot, type MediaConvertJobStatus, type MediaConvertSender, startJob } from "@/lib/media/jobs";
import { isUuid } from "@/lib/media/keys";
import { buildLectureV1Job, LECTURE_V1_CLIP_MARGIN_SECONDS } from "@/lib/media/profiles/lecture-v1";
import type { createS3Client } from "@/lib/media/s3-client";
import { detectContainer, matchesDeclared } from "@/lib/media/sniff";
import type { Container, MediaConfig } from "@/lib/media/types";
import {
  abortUpload,
  bareEtag,
  completeUpload,
  createUpload,
  type PartsCheck,
  signPartUrls,
  sniffContainer,
  type StoredPart,
  type UploadRef,
  type UploadRules,
  uploadRules,
} from "@/lib/media/uploads";
import { containerOf } from "./smoke-env";
import { discardBody, exposesEtag, type Fetch, fetchWithin, SMOKE_ORIGIN } from "./smoke-http";
import { checkOutputs } from "./smoke-outputs";
import {
  type Check,
  check,
  describeError,
  failedChecks,
  replyFailure,
  type Reporter,
  reportChecks,
  runStep,
  seconds,
  SmokeFailure,
} from "./smoke-report";

// The smoke run's steps (plan task 1.13), in code so that every run is the same. The smoke
// test hands in the real clients, fetch, the test video and the saver for step 5's captures;
// the unit tests hand in stand-ins.
// Steps 0 to 4 stop the run when they fail, because each needs the one before it. A failure
// leaves nothing open behind it: an unfinished upload is aborted and a running job canceled.

// The clip's cap: 5 minutes of lecture-v1 costs about $0.32, at $3.89 per lecture hour.
const SMOKE_MAX_SECONDS = 300;
const CLIP_CHECK = "4 the clip ended past a shorter input and the job completed";
const POLL_EVERY_MS = 10_000;
const POLL_LIMIT_MS = 15 * 60_000;
const PUT_TIMEOUT_MS = 5 * 60_000;
const SNIFF_BYTES = 64;
// Over 16 MiB, so a recording's 8 MiB parts are three or more and the last one is short.
const MIN_VIDEO_BYTES = 16 * 1024 * 1024;
// The plan's step 2 signs two part URLs at a time.
const URLS_PER_BATCH = 2;
const FINISHED: ReadonlySet<MediaConvertJobStatus> = new Set<MediaConvertJobStatus>(["COMPLETE", "ERROR", "CANCELED"]);

/** The test video, read a slice at a time so that a large file never sits in memory whole. */
export type SmokeFile = {
  /** Its file name. Only the extension is used, and the name is never printed. */
  readonly name: string;
  readonly size: number;
  readonly read: (offset: number, length: number) => Promise<Uint8Array<ArrayBuffer>>;
};

/** Everything the run calls. */
export type SmokeDeps = Reporter & {
  readonly cfg: MediaConfig;
  readonly s3: ReturnType<typeof createS3Client>;
  readonly mc: MediaConvertSender;
  readonly fetch: Fetch;
  readonly file: SmokeFile;
  /** A new lowercase UUID on each call, such as crypto.randomUUID. */
  readonly newId: () => string;
  /** A new 16-byte content key, such as newContentKey. */
  readonly newKey: () => Uint8Array;
  readonly sleep: (ms: number) => Promise<void>;
  /**
   * Saves one file of a render for review, by its plain name: its ids.json, or a playlist that
   * captureProblem passed. It must never write over a file: the smoke test's saver uses wx.
   */
  readonly saveCapture: (renderId: string, name: string, text: string) => void;
};

/** What a run that reached the end found. */
export type SmokeResult = {
  readonly assetId: string;
  readonly renderId: string;
  readonly jobId: string;
  readonly checks: readonly Check[];
  /** The labels of the checks that failed. The smoke test expects none. */
  readonly failed: readonly string[];
};

/** One part of the test video. */
export type PartSlice = { readonly partNumber: number; readonly offset: number; readonly length: number };

type SmokeIds = { readonly assetId: string; readonly renderId: string };
type LocalVideo = { readonly container: Container; readonly size: number; readonly rules: UploadRules; readonly parts: readonly PartSlice[] };
type PutReply = { readonly part: StoredPart; readonly exposesEtag: boolean };
type SentParts = { readonly stored: readonly StoredPart[]; readonly exposeEtag: boolean };
type StartedRender = { readonly jobId: string; readonly contentKey: Uint8Array; readonly clipEndSeconds: number };

/** The test video's parts, cut at the rules' part size. Refuses a size the upload's caps refuse. */
export function planParts(size: number, rules: UploadRules): readonly PartSlice[] {
  if (!Number.isSafeInteger(size) || size < 1) throw new SmokeFailure("MEDIA_SMOKE_FILE must hold a whole number of bytes, at least one");
  if (size > rules.maxBytes) throw new SmokeFailure("MEDIA_SMOKE_FILE is over MEDIA_MAX_UPLOAD_BYTES");
  const count = Math.ceil(size / rules.partSize);
  if (count > rules.maxParts) throw new SmokeFailure("MEDIA_SMOKE_FILE needs more parts than an upload may have");
  const slices = Array.from({ length: count }, (_, index) => {
    const offset = index * rules.partSize;
    return Object.freeze({ partNumber: index + 1, offset, length: Math.min(rules.partSize, size - offset) });
  });
  return Object.freeze(slices);
}

/** The items in groups of `size`, in order. The last group may be shorter. */
export function batchesOf<T>(items: readonly T[], size: number): readonly (readonly T[])[] {
  if (!Number.isSafeInteger(size) || size < 1) throw new SmokeFailure("a batch size must be a whole number from 1");
  const count = Math.ceil(items.length / size);
  return Object.freeze(Array.from({ length: count }, (_, index) => Object.freeze(items.slice(index * size, (index + 1) * size))));
}

/** Polls GetJob every 10 seconds until the job ends, for up to 15 minutes. */
export async function pollJob(run: Pick<SmokeDeps, "mc" | "now" | "sleep">, jobId: string): Promise<JobSnapshot> {
  const started = run.now();
  for (;;) {
    const snapshot = await getJob(run.mc, jobId);
    if (FINISHED.has(snapshot.status)) return snapshot;
    if (run.now() - started >= POLL_LIMIT_MS) throw new SmokeFailure("the job did not finish within 15 minutes");
    await run.sleep(POLL_EVERY_MS);
  }
}

// Step 0, before any AWS call: a mistake found here costs nothing.
async function checkLocalFile(deps: Pick<SmokeDeps, "cfg" | "file">): Promise<LocalVideo> {
  const { cfg, file } = deps;
  const container = containerOf(file.name);
  if (container === null) throw new SmokeFailure("MEDIA_SMOKE_FILE must end in .webm, .mp4, .mov or .mkv");
  if (!Number.isSafeInteger(file.size) || file.size <= MIN_VIDEO_BYTES) {
    throw new SmokeFailure("MEDIA_SMOKE_FILE must be over 16 MiB, so the upload has three parts or more");
  }
  // The plan's step 2 puts 8 MiB parts, a recording's part size.
  const rules = uploadRules(cfg, "recording");
  const parts = planParts(file.size, rules);
  if (!matchesDeclared(container, detectContainer(await file.read(0, SNIFF_BYTES)))) {
    throw new SmokeFailure(`MEDIA_SMOKE_FILE's first bytes do not match its .${container} name`);
  }
  return Object.freeze({ container, size: file.size, rules, parts });
}

function newIds(deps: Pick<SmokeDeps, "newId">): SmokeIds {
  const assetId = deps.newId();
  const renderId = deps.newId();
  if (!isUuid(assetId) || !isUuid(renderId) || assetId === renderId) {
    throw new SmokeFailure("newId must give a new lowercase UUID on each call");
  }
  return Object.freeze({ assetId, renderId });
}

async function putPart(deps: Pick<SmokeDeps, "fetch" | "file">, url: string, slice: PartSlice): Promise<PutReply> {
  const body = await deps.file.read(slice.offset, slice.length);
  if (body.byteLength !== slice.length) throw new SmokeFailure("MEDIA_SMOKE_FILE gave fewer bytes than its size: it changed during the run");
  // With an Origin, S3 answers as it would answer the browser, so the reply shows whether ETag is exposed.
  const response = await fetchWithin(deps.fetch, url, { method: "PUT", body, headers: { origin: SMOKE_ORIGIN } }, PUT_TIMEOUT_MS);
  if (response.status !== 200) throw await replyFailure(`part ${slice.partNumber} PUT`, response);
  await discardBody(response);
  const etag = response.headers.get("etag");
  if (etag === null) throw new SmokeFailure(`part ${slice.partNumber} PUT: the reply has no ETag`);
  const part = Object.freeze({ partNumber: slice.partNumber, etag: bareEtag(etag) });
  return Object.freeze({ part, exposesEtag: exposesEtag(response.headers) });
}

async function uploadParts(deps: SmokeDeps, upload: UploadRef, video: LocalVideo): Promise<SentParts> {
  let replies: readonly PutReply[] = [];
  for (const batch of batchesOf(video.parts, URLS_PER_BATCH)) {
    // Each URL is signed for its slice's length (K5e), so S3 takes no other body.
    const parts = batch.map(({ partNumber, length }) => ({ partNumber, size: length }));
    const signed = await signPartUrls(deps.cfg, deps.s3, upload, parts, video.rules);
    // signPartUrls keeps the order of the parts it is given.
    for (const [index, slice] of batch.entries()) replies = [...replies, await putPart(deps, signed[index].url, slice)];
  }
  return Object.freeze({ stored: replies.map(({ part }) => part), exposeEtag: replies.every((reply) => reply.exposesEtag) });
}

// completeUpload holds the parts to the test video's size (C7), so another size is size_mismatch.
function checkCompleted(outcome: PartsCheck): void {
  if (!outcome.ok) throw new SmokeFailure(`the part check refused the upload (${outcome.reason}), and completeUpload aborted it`);
}

async function sniffOriginal(deps: SmokeDeps, upload: UploadRef, container: Container): Promise<void> {
  const detected = await sniffContainer(deps.cfg, deps.s3, upload.key);
  if (!matchesDeclared(container, detected)) throw new SmokeFailure(`the stored original's first bytes do not match its .${container} name`);
}

async function startRender(deps: SmokeDeps, ids: SmokeIds, upload: UploadRef): Promise<StartedRender> {
  const contentKey = deps.newKey();
  // lecture-v1 ends its input clip a margin past this cap (K6a b), past the end of any test video
  // shorter than 5 minutes.
  const capSeconds = Math.min(deps.cfg.maxDurationSeconds, SMOKE_MAX_SECONDS);
  const job = buildLectureV1Job(deps.cfg, {
    ...ids,
    sourceKey: upload.key,
    contentKeyHex: contentKeyHex(contentKey),
    maxDurationSeconds: capSeconds,
  });
  const { jobId } = await startJob(deps.mc, job);
  return Object.freeze({ jobId, contentKey, clipEndSeconds: capSeconds + LECTURE_V1_CLIP_MARGIN_SECONDS });
}

function checkFinished(snapshot: JobSnapshot): void {
  if (snapshot.status === "COMPLETE") return;
  // The job's error message can name buckets and keys, so only its code is printed.
  const code = snapshot.errorCode === null ? "" : ` with error code ${snapshot.errorCode}`;
  throw new SmokeFailure(`the job ended ${snapshot.status}${code}`);
}

// K8: does MediaConvert accept a clip end past the end of a shorter input, as every lecture
// under the cap has? A completed job says yes only when its output is clearly shorter than the
// clip: an output as long as the clip means the test video was not shorter (or was padded to
// it), and a reply without output lengths leaves the question, and Phase 2's guard, open.
function clipCheck(snapshot: JobSnapshot, clipEndSeconds: number): Check {
  const ms = snapshot.outputDurationMs;
  const output = ms === null ? "output length unknown" : `output ${seconds(ms)} s`;
  return check(CLIP_CHECK, ms !== null && ms < (clipEndSeconds - 1) * 1000, `${output}, clip end ${clipEndSeconds} s`);
}

async function tidy(reporter: Reporter, done: string, undone: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    reporter.log(`cleanup: ${done}`);
  } catch (error) {
    reporter.log(`cleanup: could not ${undone}: ${describeError(error)}`);
  }
}

async function cleanUp(deps: SmokeDeps, upload: UploadRef | null, jobId: string | null): Promise<void> {
  if (jobId !== null) await tidy(deps, "canceled the job", "cancel the job", () => cancelJob(deps.mc, jobId));
  if (upload !== null) await tidy(deps, "aborted the upload", "abort the upload", () => abortUpload(deps.cfg, deps.s3, upload));
}

/** The whole smoke run: steps 0 to 7, then a count of the checks. Throws at a failed step 0 to 4. */
export async function runMediaSmoke(deps: SmokeDeps): Promise<SmokeResult> {
  const video = await runStep(deps, "0 check the local file", () => checkLocalFile(deps));
  const ids = newIds(deps);
  deps.log(`asset ${ids.assetId}, render ${ids.renderId}`);
  // What a failure leaves to clean up: the upload until it is completed, the job until it ends.
  let openUpload: UploadRef | null = null;
  let runningJob: string | null = null;
  try {
    const upload = await runStep(deps, "1 create upload", () => createUpload(deps.cfg, deps.s3, ids.assetId, video.container));
    openUpload = upload;
    const sent = await runStep(deps, "2 upload parts", () => uploadParts(deps, upload, video));
    await runStep(deps, "3 complete the upload", async () => {
      const outcome = await completeUpload(deps.cfg, deps.s3, upload, sent.stored, video.rules, video.size);
      // Completed, or aborted by completeUpload itself: either way nothing is left open.
      openUpload = null;
      checkCompleted(outcome);
    });
    await runStep(deps, "3 sniff the original", () => sniffOriginal(deps, upload, video.container));
    const render = await runStep(deps, "4 start the job", () => startRender(deps, ids, upload));
    runningJob = render.jobId;
    deps.log(`job ${render.jobId}`);
    const finished = await runStep(deps, "4 transcode", async () => {
      const snapshot = await pollJob(deps, render.jobId);
      runningJob = null;
      checkFinished(snapshot);
      return snapshot;
    });
    // Logged under step 4, and counted with the other checks so that a failure lands in `failed`.
    const clip = reportChecks(deps, [clipCheck(finished, render.clipEndSeconds)]);
    const outputs = { ...ids, upload, rules: video.rules, size: video.size, contentKey: render.contentKey, partsExposeEtag: sent.exposeEtag };
    const checks = Object.freeze([...clip, ...(await checkOutputs(deps, outputs))]);
    const failed = failedChecks(checks);
    deps.log(`done: ${checks.length} checks, ${failed.length} failed`);
    return Object.freeze({ ...ids, jobId: render.jobId, checks, failed });
  } finally {
    await cleanUp(deps, openUpload, runningJob);
  }
}
