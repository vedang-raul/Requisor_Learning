import type { KeptSpan } from "./clips";
import type { EditorState } from "./editor-state";
import { retryAfterMsOf, type FetchFn } from "./upload-answers";

// The client for the renders route, POST /api/media/assets/<assetId>/renders/ (build 2.6c; plan task 3.2d2,
// which folds in E1's client piece E1c-1 without its 202 row; E2a): Try again sends {}, and an edit sends
// { kept }, or { kept, editor } with the editor's own state beside its kept parts (PTb). renderAnswerOf reads
// every answer into an outcome, by its status and the body's own fields, and requestRender makes the one call
// and never throws. It runs in the browser, through the uploads controller in every member's shell chunk, so
// it loads no package and no builtin (part-uploader-boundary.test.ts): clips and editor-state are imported for
// their types alone. As a core module it holds no app path: the caller passes the URL (lesson-status.ts's
// rendersPath).

/** Try again's body: the empty JSON object the route takes (the route's renderBodyOrRefusal). */
export type EmptyRequestBody = Readonly<Record<string, never>>;
/** An edit's body: its kept parts, as the route's keptOrRefusal reads them, and the editor's state when it sends one. */
export type EditRequestBody = { readonly kept: readonly KeptSpan[]; readonly editor?: EditorState };
/** Either body the renders route takes. */
export type RenderRequestBody = EmptyRequestBody | EditRequestBody;

/** Why the route didn't start a render, as a code the caller words: the four 409 codes pass through. */
export type RenderRefusal =
  | "invalid"
  | "signed_out"
  | "forbidden"
  | "not_found"
  | "render_in_progress"
  | "not_pending"
  | "edit_not_available"
  | "not_retryable"
  | "too_large"
  | "off"
  | "unexpected";

/**
 * The route's 409 codes (renders/route.ts:35-40): the video has moved on from what the call needs, so a status
 * read shows what it is now. A list, so a code such as "constructor" finds nothing.
 */
export const RENDER_CONFLICTS: readonly RenderRefusal[] = Object.freeze(["render_in_progress", "not_pending", "edit_not_available", "not_retryable"]);

/** What the call came to. A failed job drops the server's message: the caller chooses the words. */
export type RenderOutcome =
  | { readonly kind: "started" }
  | { readonly kind: "failed" }
  | { readonly kind: "refused"; readonly reason: RenderRefusal; readonly httpStatus: number }
  | { readonly kind: "rate_limited"; readonly retryAfterMs: number | null }
  // The video has had its 10 new versions in the last 24 hours; the wait runs until the oldest is a day old.
  // rate_limited is the app's limiter and the retry's own count, which send no code.
  | { readonly kind: "version_limit"; readonly retryAfterMs: number | null }
  | { readonly kind: "offline" }
  | { readonly kind: "aborted" };

type Fields = Readonly<Record<string, unknown>>;

// Frozen, as they are handed out to every caller.
const STARTED: RenderOutcome = Object.freeze({ kind: "started" });
const FAILED: RenderOutcome = Object.freeze({ kind: "failed" });
const OFFLINE: RenderOutcome = Object.freeze({ kind: "offline" });
const ABORTED: RenderOutcome = Object.freeze({ kind: "aborted" });
// The code of the renders route's daily limit of new versions, read from a 429's own body only.
const VERSION_LIMIT_CODE = "version_limit";
// The statuses that decide a refusal whatever the body says (route-gates.ts's refusal(), access.ts:36 and 42).
const STATUS_REASONS: ReadonlyMap<number, RenderRefusal> = new Map<number, RenderRefusal>([
  [400, "invalid"],
  [401, "signed_out"],
  [403, "forbidden"],
  [404, "not_found"],
  [413, "too_large"],
  [503, "off"],
]);

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** A field the body holds itself, never one from a prototype; undefined for any other body. */
const ownField = (body: unknown, name: string): unknown => (isFields(body) && Object.hasOwn(body, name) ? body[name] : undefined);

const refused = (reason: RenderRefusal, httpStatus: number): RenderOutcome => ({ kind: "refused", reason, httpStatus });

/** A 200's own status: the job started, or the route couldn't start it (renders/route.ts:59-60). Any other is unexpected. */
function successOf(body: unknown): RenderOutcome {
  const status = ownField(body, "status");
  if (status === "processing") return STARTED;
  return status === "failed" ? FAILED : refused("unexpected", 200);
}

/**
 * What an answer means to the client. The status decides, and only a 200, a 409 and a 429 are read for their
 * body's own fields: a 429 for the daily limit's code alone. A 429's wait is Retry-After in whole seconds (3.1's
 * retryAfterMsOf). Any other status, a 202 included, which the route never sends, is unexpected.
 */
export function renderAnswerOf(status: number, body: unknown, retryAfter: string | null): RenderOutcome {
  if (status === 200) return successOf(body);
  if (status === 429) {
    const retryAfterMs = retryAfterMsOf(retryAfter);
    return ownField(body, "code") === VERSION_LIMIT_CODE ? { kind: "version_limit", retryAfterMs } : { kind: "rate_limited", retryAfterMs };
  }
  const byStatus = STATUS_REASONS.get(status);
  if (byStatus !== undefined) return refused(byStatus, status);
  const code = status === 409 ? ownField(body, "code") : undefined;
  return refused(RENDER_CONFLICTS.find((reason) => reason === code) ?? "unexpected", status);
}

/**
 * Asks the route at the caller's URL for a render: one POST of the body as JSON, never from a cache, with the
 * session cookie, never following a redirect, on the caller's signal, which is all the time limit it has. fetch
 * is called as a plain function. Never throws: a rejected call is offline, or aborted once the signal has; a body
 * that isn't JSON is no body; and once the signal has aborted, no body is read, so the call is aborted.
 */
export async function requestRender(url: string, body: RenderRequestBody, signal: AbortSignal, fetchFn: FetchFn): Promise<RenderOutcome> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal,
    });
  } catch {
    return signal.aborted ? ABORTED : OFFLINE;
  }
  if (signal.aborted) return ABORTED;
  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    if (signal.aborted) return ABORTED;
    answer = undefined;
  }
  return renderAnswerOf(response.status, answer, response.headers.get("Retry-After"));
}
