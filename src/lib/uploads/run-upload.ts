import { isUuid } from "@/lib/media/keys";
import { xhrPutPart } from "@/lib/media/part-put";
import { uploadParts, type UploadOutcome } from "@/lib/media/part-uploader";
import { S3_MAX_PARTS, type PartRecord } from "@/lib/media/parts";
import { retryAfterMsOf, type StopReason } from "@/lib/media/upload-answers";
import type { CreateRefusal, CreateResult, Created, FetchFn, RunHooks, RunOutcome, StartJob } from "@/lib/uploads/types";

// The uploader's own module (plan task 3.2a, decision 5): the create call, the one call to 3.1's
// uploadParts, and what each way a run ends means to the provider. The provider loads it with
// import() at the first start, and nothing else in src/ names it (uploads-boundary.test.ts), so
// the part uploader and its XHR PUT stay out of the app shell's chunk. 3.1 makes the parts and
// complete calls itself, with their retries and 429 waits, so this module has no calls of its own
// but the create.

const CREATE_PATH = "/api/media/uploads/";
// The words when the route gives none of its own: no answer, a body that isn't JSON, or no error in it.
const FIXED_ERROR = "The upload could not be started.";
// The stops Retry can cure once the network or the server is back.
const NETWORK_REASONS: ReadonlySet<StopReason> = new Set<StopReason>(["offline", "server_error", "rate_limited"]);

// Frozen, as they are handed out to every caller.
const UPLOADED: RunOutcome = Object.freeze({ kind: "uploaded" });
// Another tab holds the upload's lock (3.1's decision 6): nothing was sent, so no parts are done.
const LOCKED: RunOutcome = Object.freeze({ kind: "stopped", why: "locked", reason: null, retryAfterMs: null, done: Object.freeze([]) });

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isPositiveCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const refusal = (httpStatus: number, more: Partial<CreateRefusal> = {}): CreateResult =>
  ({ ok: false, refusal: { httpStatus, error: FIXED_ERROR, code: null, retryAfterMs: null, extra: {}, ...more } });

/** The create route's 200 (uploads/route.ts:119-120), its four fields and nothing else; null when any fails. */
function createdOf(body: unknown): Created | null {
  if (!isFields(body)) return null;
  const { assetId, partSize, maxParts, partCount } = body;
  if (!isUuid(assetId) || !isPositiveCount(partSize) || !isPositiveCount(partCount)) return null;
  // The range readUploadRules holds maxParts to (parts.ts:120); 3.1 refuses a run outside it.
  if (!isPositiveCount(maxParts) || maxParts > S3_MAX_PARTS) return null;
  return { assetId, partSize, maxParts, partCount };
}

async function bodyOf(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * Asks the create route for a new upload, with the status reader's cache, credentials and redirect
 * settings. Never throws: a 200 whose fields pass gives created; any other answer gives a refusal
 * with the route's status (0 when no answer came), its message, its code, a 429's wait, and its
 * other fields as data, such as too_many_uploads' lessons or upload_exists' pending upload.
 */
export async function createUpload(job: StartJob, io: { readonly fetch: FetchFn; readonly signal: AbortSignal }): Promise<CreateResult> {
  // Taken out, so fetch is called as a plain function: browsers throw "Illegal invocation" for io.fetch(...).
  const { fetch: fetchFn, signal } = io;
  let response: Response;
  try {
    response = await fetchFn(CREATE_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      // replaces goes even when null, so the route knows the tab showed no pending upload (upload-steps.ts:102-103).
      body: JSON.stringify({
        lessonId: job.lessonId, container: job.container, size: job.file.size, source: job.source, fileName: job.file.name, replaces: job.replaces,
      }),
      signal,
    });
  } catch {
    return refusal(0);
  }
  const body = await bodyOf(response);
  if (response.status === 200) {
    const created = createdOf(body);
    return created === null ? refusal(200) : { ok: true, created };
  }
  // The refusal's other fields (route-gates.ts:39-48) are kept as data: the callers choose the words.
  const { error, code, ...extra } = isFields(body) ? body : {};
  return refusal(response.status, {
    error: typeof error === "string" && error !== "" ? error : FIXED_ERROR,
    code: typeof code === "string" ? code : null,
    // Only a 429's wait is read: the rate limiter sends Retry-After with it (rate-limit.ts:71-91).
    retryAfterMs: response.status === 429 ? retryAfterMsOf(response.headers.get("Retry-After")) : null,
    extra,
  });
}

/**
 * A stop, by its reason: signed out, a network stop Retry can cure, or a refusal Retry would meet again. The two
 * Retry carries on keep 3.1's unreported, so it reports those parts rather than sending them again; a refusal has none.
 */
function stoppedOf(outcome: Extract<UploadOutcome, { kind: "stopped" }>): RunOutcome {
  const { reason, done, unreported, retryAfterMs, rejectReason, httpStatus } = outcome;
  if (reason === "signed_out") return { kind: "stopped", why: "signed_out", reason, retryAfterMs, done, unreported };
  if (NETWORK_REASONS.has(reason)) return { kind: "stopped", why: "network", reason, retryAfterMs, done, unreported };
  // storage_refused counts here even after S3 5xx answers; reason and httpStatus ride along for the card.
  return { kind: "refused", reason, rejectReason, httpStatus, done };
}

/**
 * What a run's end means to the provider. completed is uploaded whatever its status: "failed" there
 * means the render didn't start (complete/route.ts:52-55), which the lesson status shows.
 */
function outcomeOf(outcome: UploadOutcome): RunOutcome {
  switch (outcome.kind) {
    case "completed":
      return UPLOADED;
    case "aborted":
      // A pause's abort turns into a stop the wizard resumes (uploads-controller.ts), so it keeps unreported too.
      return { kind: "canceled", done: outcome.done, unreported: outcome.unreported };
    case "busy":
      return LOCKED;
    case "stopped":
      return stoppedOf(outcome);
  }
}

/**
 * Sends the created upload's parts through 3.1's uploadParts and maps how the run ended. done is the
 * parts the server holds, which uploadParts sends no more: [] for a new upload, and a stop's done for
 * a Retry (plan task 3.2d1), so a Retry carries on rather than sending again. unreported is the parts
 * S3 holds that the server isn't known to have, which uploadParts reports first and sends no more: []
 * for a new upload, and a stop's or a pause's for a Retry or a resume (3.2e-F1). A take's trim goes to
 * complete beside its reports (the TK design's T11), from the job, so a Retry, which runs the kept job again,
 * sends the same trim; a job with none sends complete exactly { reports }. A rejection, which only
 * bad arguments give (3.1's step 4), is let through for the controller to map.
 */
export async function sendUpload(
  created: Created, job: StartJob, hooks: RunHooks, done: readonly PartRecord[], unreported: readonly PartRecord[],
): Promise<RunOutcome> {
  const outcome = await uploadParts({
    upload: {
      assetId: created.assetId, blob: job.file, sizeBytes: job.file.size,
      partSize: created.partSize, maxParts: created.maxParts, done, unreported,
    },
    // With the trailing slash (next.config.mjs:6): without it Next answers 308, redirect "error"
    // rejects that, and every call would end as offline. The id is a checked UUID, so it needs no encoding.
    routes: {
      partsUrl: (assetId) => `/api/media/uploads/${assetId}/parts/`,
      completeUrl: (assetId) => `/api/media/uploads/${assetId}/complete/`,
    },
    // The browser's own timers, clock and random, looked up when called.
    env: {
      fetchFn: hooks.fetch,
      putPart: xhrPutPart(() => new XMLHttpRequest()),
      locks: hooks.locks,
      timers: { setTimer: (cb, ms) => setTimeout(cb, ms), clearTimer: (id) => clearTimeout(id) },
      now: () => Date.now(),
      random: () => Math.random(),
    },
    signal: hooks.signal,
    // Only uploadedBytes, which dips when a try fails; the store takes the dip.
    onProgress: (progress) => hooks.onProgress(progress.uploadedBytes),
    ...(job.trim === undefined ? {} : { completeFields: { trim: job.trim } }),
  });
  return outcomeOf(outcome);
}
