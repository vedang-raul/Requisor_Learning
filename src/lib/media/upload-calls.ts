import { refusalOf, retryAfterMsOf, type FetchFn, type StopReason, type UploadTimers } from "./upload-answers";

// The part uploader's calls to the app's parts and complete routes (plan task 3.1), and the
// pauses between tries that part uploads share. Split from part-uploader.ts to keep each file
// small; it imports nothing from there, and part-uploader.ts re-exports the names it shares.

/** How many tries each part and each app call gets. */
export const MAX_ATTEMPTS = 7;
/** How long one app call may take, its body included. */
export const CALL_LIMIT_MS = 120_000;
/**
 * The longest Retry-After waited out. The parts and complete routes limit in fixed 60 s windows
 * (parts/route.ts:22, complete/route.ts:32), so theirs is at most 60; a longer one is a guard.
 */
export const MAX_RATE_WAIT_MS = 60_000;

const FIRST_DELAY_MS = 1000;
const MAX_DELAY_MS = 30_000;

/**
 * The pause after the nth failed try, with equal jitter: half the capped exponential delay, plus
 * up to half again by random, from 0 to 1. Tabs that failed together then spread out.
 */
export function retryDelayMs(failedAttempts: number, random: number): number {
  if (!Number.isSafeInteger(failedAttempts) || failedAttempts < 1) throw new TypeError("failedAttempts must be a whole number from 1");
  if (!(random >= 0 && random <= 1)) throw new TypeError("random must be a number from 0 to 1");
  const delay = Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** (failedAttempts - 1));
  return Math.ceil(delay / 2 + random * (delay / 2));
}

/**
 * Waits ms on the caller's timers, or until the signal aborts, whichever comes first. Its timer
 * and its listener come off either way.
 */
export function pause<Id>(timers: UploadTimers<Id>, ms: number, signal: AbortSignal): Promise<void> {
  const { setTimer, clearTimer } = timers;
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const wake = (): void => {
      clearTimer(timer);
      signal.removeEventListener("abort", wake);
      resolve();
    };
    const timer = setTimer(() => {
      signal.removeEventListener("abort", wake);
      resolve();
    }, ms);
    signal.addEventListener("abort", wake);
  });
}

/** Why an app call stopped the run, as the run's outcome carries it. */
export type CallStop = {
  readonly reason: StopReason;
  readonly httpStatus: number | null;
  readonly retryAfterMs: number | null;
  readonly rejectReason: string | null;
};

/** How an app call ended: a 200 with its body read as JSON (undefined when it isn't), a stop, or the run's own end. */
export type CallResult =
  | { readonly kind: "answered"; readonly body: unknown }
  | { readonly kind: "stopped"; readonly stop: CallStop }
  | { readonly kind: "ended" };

/** What an app call takes from the run. signal is the run's own, which aborts when the run ends. */
export type CallSetup<Id> = {
  readonly fetchFn: FetchFn;
  readonly timers: UploadTimers<Id>;
  readonly random: () => number;
  readonly signal: AbortSignal;
};

const ENDED: CallResult = Object.freeze({ kind: "ended" });

/** One try: the route's answer, with the body read only where the uploader uses it, or a failure the backoff covers. */
type Try =
  | { readonly kind: "answer"; readonly status: number; readonly retryAfter: string | null; readonly body: unknown }
  | { readonly kind: "network" };

const NETWORK: Try = Object.freeze({ kind: "network" });

/** A request's own signal under a time limit, and what undoes the limit once the request settles. */
type Limit = { readonly signal: AbortSignal; readonly release: () => void };

/**
 * A signal of the call's own that aborts with the run's or when ms have passed. Linked by hand, as
 * playback-session.ts:110-132 does, because Safari 15 is in scope: AbortSignal.any came in Safari
 * 17.4 and AbortSignal.timeout in Safari 16. callRoute checks the run's signal right before each
 * try, so it hasn't aborted here.
 */
function limitTo<Id>(timers: UploadTimers<Id>, ms: number, signal: AbortSignal): Limit {
  const { setTimer, clearTimer } = timers;
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  signal.addEventListener("abort", stop);
  const timer = setTimer(stop, ms);
  return {
    signal: controller.signal,
    release: () => {
      clearTimer(timer);
      signal.removeEventListener("abort", stop);
    },
  };
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * One POST of the body. The time limit lasts until the body has been read, as
 * playback-session.ts:142-164 does, so a body that never ends is cut off too. Only a 200's body
 * and a 409's code are read; any other answer is decided by its status and headers.
 */
async function tryOnce<Id>(setup: CallSetup<Id>, url: string, body: string): Promise<Try> {
  const { fetchFn } = setup;
  const limit = limitTo(setup.timers, CALL_LIMIT_MS, setup.signal);
  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      body,
      signal: limit.signal,
    });
    const { status } = response;
    const text = status === 200 || status === 409 ? await response.text() : "";
    return { kind: "answer", status, retryAfter: response.headers.get("Retry-After"), body: jsonOf(text) };
  } catch {
    // A rejected fetch, a body that failed partway, the time limit or the run's end.
    return NETWORK;
  } finally {
    limit.release();
  }
}

const stopWith = (reason: StopReason, httpStatus: number | null, retryAfterMs: number | null = null): CallStop =>
  ({ reason, httpStatus, retryAfterMs, rejectReason: null });

/** What one try calls for: an end, or another try after waitMs (null for the backoff), with the stop that applies when no try is left. */
type Verdict =
  | { readonly kind: "end"; readonly result: CallResult }
  | { readonly kind: "again"; readonly waitMs: number | null; readonly stop: CallStop };

const again = (waitMs: number | null, stop: CallStop): Verdict => ({ kind: "again", waitMs, stop });
const stopNow = (stop: CallStop): Verdict => ({ kind: "end", result: { kind: "stopped", stop } });

function verdictOf(attempt: Try): Verdict {
  if (attempt.kind === "network") return again(null, stopWith("offline", null));
  const { status } = attempt;
  if (status === 200) return { kind: "end", result: { kind: "answered", body: attempt.body } };
  if (status >= 500 && status <= 599) return again(null, stopWith("server_error", status));
  if (status === 429) {
    const waitMs = retryAfterMsOf(attempt.retryAfter);
    const stop = stopWith("rate_limited", status, waitMs);
    // A wait past the guard isn't waited out: the caller decides when to try again.
    return waitMs !== null && waitMs > MAX_RATE_WAIT_MS ? stopNow(stop) : again(waitMs, stop);
  }
  // Every other status is final: the routes' refusals, and anything they never send.
  const { reason, rejectReason } = refusalOf(status, attempt.body);
  return stopNow({ reason, httpStatus: status, retryAfterMs: null, rejectReason });
}

/**
 * POSTs the JSON body to an upload route, up to MAX_ATTEMPTS times. A network failure, the time
 * limit or a 5xx waits out the backoff, and a 429 its Retry-After when that is 60 s or less, or
 * the backoff when it has none. Every try sends the same body, which the routes take again
 * safely (repository.ts:109-112). Once the run's signal aborts, nothing more is sent and whatever
 * comes back is dropped.
 */
export async function callRoute<Id>(setup: CallSetup<Id>, url: string, body: string): Promise<CallResult> {
  const { random } = setup;
  for (let failures = 1; !setup.signal.aborted; failures += 1) {
    const verdict = verdictOf(await tryOnce(setup, url, body));
    if (setup.signal.aborted) break;
    if (verdict.kind === "end") return verdict.result;
    if (failures >= MAX_ATTEMPTS) return { kind: "stopped", stop: verdict.stop };
    await pause(setup.timers, verdict.waitMs ?? retryDelayMs(failures, random()), setup.signal);
  }
  return ENDED;
}
