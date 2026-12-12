import type { PlannedPart } from "./parts";

// What the part uploader (plan task 3.1) makes of the answers it gets: a Retry-After header, the
// parts route's signed URLs, complete's 200, the upload routes' refusals and S3's PUT statuses.
// Each reader is pure and never throws, so its test table is its whole contract. The types the
// app-call loop in upload-calls.ts shares with part-uploader.ts live here too, so that loop needs
// nothing from part-uploader.ts, which re-exports them.

/** Why a run stopped short of complete's answer. The callers choose the words (plan 1079-1091). */
export type StopReason =
  | "offline"
  | "server_error"
  | "rate_limited"
  | "signed_out"
  | "forbidden"
  | "not_found"
  | "replaced"
  | "expired"
  | "wrong_state"
  | "rejected"
  | "upload_gone"
  | "storage_refused"
  | "etag_missing"
  | "unexpected";

/** The statuses complete answers once S3 holds the whole upload. */
export type CompletedStatus = "uploaded" | "processing" | "ready" | "failed" | "quarantined";

/** One part the parts route signed, in the shape uploads.ts:45 gives it. */
export type SignedPartUrl = { readonly partNumber: number; readonly size: number; readonly url: string };

/** What a refusal means to the uploader: why the run stops, and the rejection's own reason when it has one. */
export type Refusal = { readonly reason: StopReason; readonly rejectReason: string | null };

/** What complete's 200 means: the upload is complete, or it stopped for good. */
export type CompleteOutcome =
  | { readonly kind: "completed"; readonly status: CompletedStatus }
  | { readonly kind: "stopped"; readonly reason: "rejected" | "upload_gone"; readonly rejectReason: string | null };

/** What S3's answer to a part's PUT calls for. */
export type PutVerdict = "ok" | "fresh_url" | "retry" | "refused";

/** The part of fetch the uploader uses. The window's fetch fits it. */
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The timer functions the uploader uses: the window's setTimeout and clearTimeout fit. Each is
 * called bare, since the window's own throw when called on any other object (player-effects.ts:26-29).
 */
export type UploadTimers<Id> = { readonly setTimer: (cb: () => void, ms: number) => Id; readonly clearTimer: (id: Id) => void };

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

// rate-limit.ts:75 sends whole seconds. Nine digits at most keeps the product a safe integer; a
// date, a fraction or anything else falls back to the caller's backoff.
const WHOLE_SECONDS = /^\d{1,9}$/;
const COMPLETED_STATUSES: readonly string[] = ["uploaded", "processing", "ready", "failed", "quarantined"];
const GONE_STATUSES: readonly string[] = ["deleting", "deleted"];
// The statuses that decide a refusal whatever its body says (access.ts:36 and 42, upload-gate.ts:117).
const STATUS_REASONS: ReadonlyMap<number, StopReason> = new Map<number, StopReason>([
  [401, "signed_out"],
  [403, "forbidden"],
  [404, "not_found"],
]);
// The 409 codes the parts and complete routes send that name their own stop (upload-gate.ts:66-69, 103-121).
const CONFLICT_REASONS: readonly StopReason[] = ["replaced", "expired", "wrong_state", "upload_gone"];
// A 400 too: S3 answers an expired session token with 400 ExpiredToken, which only a new signature cures.
const FRESH_URL_STATUSES: readonly number[] = [400, 403, 404];
const RETRY_STATUSES: readonly number[] = [408, 429, 500, 502, 503, 504];

/** A Retry-After header's wait in milliseconds, when it is whole seconds; null otherwise. */
export function retryAfterMsOf(value: string | null): number | null {
  return value !== null && WHOLE_SECONDS.test(value) ? Number(value) * 1000 : null;
}

const isHttpsUrl = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

function signedPartOf(value: unknown, sizes: ReadonlyMap<number, number>): SignedPartUrl | null {
  if (!isFields(value)) return null;
  const { partNumber, size, url } = value;
  if (typeof partNumber !== "number" || typeof size !== "number" || sizes.get(partNumber) !== size || !isHttpsUrl(url)) return null;
  return Object.freeze({ partNumber, size, url });
}

/**
 * The parts route's 200 for the parts wanted: each wanted part once, in any order, at its planned
 * size, with an https URL. Other fields are left behind. Anything else gives null, since a URL
 * for the wrong part or size would fail at S3 or store the wrong bytes.
 */
export function readSignedParts(body: unknown, wanted: readonly PlannedPart[]): readonly SignedPartUrl[] | null {
  if (!isFields(body) || !Array.isArray(body.parts) || body.parts.length !== wanted.length) return null;
  const sizes = new Map(wanted.map((part): [number, number] => [part.partNumber, part.size]));
  const parts = (body.parts as readonly unknown[]).map((value) => signedPartOf(value, sizes));
  if (parts.some((part) => part === null)) return null;
  const read = parts as readonly SignedPartUrl[];
  return new Set(read.map((part) => part.partNumber)).size === read.length ? Object.freeze(read) : null;
}

const reasonOf = (body: Fields): string | null => (typeof body.reason === "string" ? body.reason : null);

/**
 * What complete's 200 means. afterUpload answers an upload rejected earlier with its status alone
 * (complete/route.ts:131), so a rejection's reason may be null. Any other answer gives null, which
 * the uploader reads as unexpected.
 */
export function completeOutcomeOf(body: unknown): CompleteOutcome | null {
  const status = isFields(body) ? body.status : undefined;
  if (typeof status !== "string") return null;
  if (COMPLETED_STATUSES.includes(status)) return { kind: "completed", status: status as CompletedStatus };
  if (status === "rejected") return { kind: "stopped", reason: "rejected", rejectReason: reasonOf(body as Fields) };
  return GONE_STATUSES.includes(status) ? { kind: "stopped", reason: "upload_gone", rejectReason: null } : null;
}

/**
 * Why an upload route's refusal stops the run. The status decides first; only a 409 is read for
 * its code. Any other status, a 409 with another code, and a body that isn't an object (the caller
 * passes undefined for one that wasn't JSON) give unexpected.
 */
export function refusalOf(status: number, body: unknown): Refusal {
  const byStatus = STATUS_REASONS.get(status);
  if (byStatus !== undefined) return { reason: byStatus, rejectReason: null };
  const code = status === 409 && isFields(body) ? body.code : undefined;
  const named = CONFLICT_REASONS.find((reason) => reason === code);
  if (named !== undefined) return { reason: named, rejectReason: null };
  if (code === "rejected") return { reason: "rejected", rejectReason: reasonOf(body as Fields) };
  return { reason: "unexpected", rejectReason: null };
}

/** What S3's status for a part's PUT calls for: storing it, a new URL, the same URL again, or the end. */
export function putAnswerOf(status: number): PutVerdict {
  if (status >= 200 && status <= 299) return "ok";
  if (FRESH_URL_STATUSES.includes(status)) return "fresh_url";
  return RETRY_STATUSES.includes(status) ? "retry" : "refused";
}
