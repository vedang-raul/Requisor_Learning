import { isUuid } from "./keys";
import type { PutAnswer, PutPart } from "./part-put";
import { bareEtagOrNull, partPlan, type PartRecord, type PlannedPart } from "./parts";
import { UUID_RULE } from "./rules";
import {
  completeOutcomeOf, putAnswerOf, readSignedParts, type CompletedStatus, type FetchFn, type StopReason, type UploadTimers,
} from "./upload-answers";
import { callRoute, MAX_ATTEMPTS, pause, retryDelayMs, type CallResult, type CallSetup, type CallStop } from "./upload-calls";

// The one part uploader that the Upload tab (plan task 3.2a) and the recorder (3.3) share (plan
// task 3.1; ARCHITECTURE.md 8.2). It sends an upload's parts to S3 three at a time, tries each part
// again on its own after a pause, asks the parts route for URLs and tells it what S3 stored, then
// completes the upload, all under a Web Lock per asset so a second tab in the same browser sends
// nothing. It runs in the browser: it loads no package, and the routes, fetch, the PUT, the locks
// and the clocks all come in as arguments. It returns an outcome and shows nothing; the callers
// choose the words. It never creates, reads, deletes or retries renders.

export { CALL_LIMIT_MS, MAX_ATTEMPTS, MAX_RATE_WAIT_MS, retryDelayMs } from "./upload-calls";
export type { CompletedStatus, FetchFn, StopReason, UploadTimers } from "./upload-answers";

/** Parts out at once (plan 1027). */
export const PARTS_IN_FLIGHT = 3;
/** How long a part URL is used after it arrives: URLs live 900 s (uploads.ts:82), and the bucket caps a signature's age at 20 minutes. */
export const URL_FRESH_MS = 600_000;
/** How long a PUT may go with no bytes sent before it is cut off and tried again. */
export const STALL_MS = 30_000;
/** The parts route's MAX_REPORTS and MAX_WANTED (upload-reports.ts:25-28), which upload-answers-contract.test.ts pins. */
export const REPORTS_PER_CALL = 16;
export const URLS_PER_CALL = 8;

/** The part of a LockManager the uploader uses. The browser's navigator.locks fits it. */
export type UploadLocks = { request<T>(name: string, options: { readonly ifAvailable: true }, cb: (lock: unknown) => T): Promise<T> };

/** One upload: the file or recording, its numbers, and the parts the server already recorded, with bare ETags. */
export type PartUpload = {
  readonly assetId: string;
  readonly blob: Pick<Blob, "size" | "slice">;
  readonly sizeBytes: number;
  readonly partSize: number;
  readonly maxParts: number;
  readonly done: readonly PartRecord[];
  /**
   * The parts S3 holds that no call reported, as an earlier run's outcome hands them back: none is sent again, and
   * the first calls report them, 16 a call. None when left out, as for a new upload.
   */
  readonly unreported?: readonly PartRecord[];
};

/**
 * Builds the app's route paths, so the core holds none and can be lifted into the second product.
 * Each returns the path exactly as the app serves it, with the trailing slash this app's
 * trailingSlash setting needs: calls go with redirect "error", so a path that redirects fails like
 * a network failure, and after its tries the run stops as offline.
 */
export type UploadRoutes = { readonly partsUrl: (assetId: string) => string; readonly completeUrl: (assetId: string) => string };

/** What the uploader reaches the world through; the browser passes fetch, xhrPutPart, navigator.locks ?? null and its timers. */
export type UploaderEnv<Id> = {
  readonly fetchFn: FetchFn;
  readonly putPart: PutPart;
  readonly locks: UploadLocks | null;
  readonly timers: UploadTimers<Id>;
  readonly now: () => number;
  readonly random: () => number;
};

/** uploadedBytes adds the bytes of PUTs in flight to the confirmed parts' bytes, so it dips when a PUT fails. */
export type UploadProgress = { readonly uploadedBytes: number; readonly confirmedBytes: number; readonly sizeBytes: number };

export type UploadRun<Id> = {
  readonly upload: PartUpload;
  readonly routes: UploadRoutes;
  readonly env: UploaderEnv<Id>;
  readonly signal: AbortSignal;
  readonly onProgress?: (progress: UploadProgress) => void;
  /**
   * More of complete's body, sent before its reports, such as the recorder's trim of a take (the TK design's T11): a
   * plain object without reports, copied as the run starts. Left out, complete's body is exactly { reports }.
   */
  readonly completeFields?: Readonly<Record<string, unknown>>;
};

/**
 * How a run ended. done is what the server is known to have recorded, sorted: the parts done at
 * the start, and the reports of every parts call whose 200 held the signed parts it asked for. A
 * 200 that doesn't stops the run as unexpected, and its reports stay out of done. It is safe to
 * pass back as done. unreported is every other part the run knows S3 holds, sorted: those given as
 * unreported and those S3 answered 200 for since, less any in done. So the reports a call took but
 * got no record of, complete's among them, are never lost, and passed back as unreported none is
 * sent again (3.2e-F1).
 */
export type UploadOutcome =
  | { readonly kind: "completed"; readonly status: CompletedStatus }
  | { readonly kind: "busy" }
  | { readonly kind: "aborted"; readonly done: readonly PartRecord[]; readonly unreported: readonly PartRecord[] }
  | {
      readonly kind: "stopped";
      readonly reason: StopReason;
      readonly done: readonly PartRecord[];
      readonly unreported: readonly PartRecord[];
      readonly retryAfterMs: number | null;
      readonly rejectReason: string | null;
      readonly httpStatus: number | null;
    };

/** What ended a run, before done is added to an abort or a stop. */
type Ending =
  | { readonly kind: "completed"; readonly status: CompletedStatus }
  | { readonly kind: "aborted" }
  | { readonly kind: "stopped"; readonly stop: CallStop };

/** The run's arguments, checked: the plan, the done and unreported parts copied, the two route paths and complete's other fields copied. */
type Checked = {
  readonly plan: readonly PlannedPart[];
  readonly done: readonly PartRecord[];
  readonly unreported: readonly PartRecord[];
  readonly partsUrl: string;
  readonly completeUrl: string;
  readonly completeFields: Readonly<Record<string, unknown>>;
};

/** A part URL on hand, and when it arrived by env.now(). */
type HeldUrl = { readonly url: string; readonly at: number };

/** Why a part's PUT failed: on the way (or stalled), or with S3's status. */
type Failure = { readonly status: number | null };

const BUSY: UploadOutcome = Object.freeze({ kind: "busy" });
const ABORTED: Ending = Object.freeze({ kind: "aborted" });
const NETWORK_FAILURE: Failure = Object.freeze({ status: null });

const stopFor = (reason: StopReason, httpStatus: number | null = null): Ending =>
  ({ kind: "stopped", stop: { reason, httpStatus, retryAfterMs: null, rejectReason: null } });

const byNumber = (a: PartRecord, b: PartRecord): number => a.partNumber - b.partNumber;
const sorted = (records: readonly PartRecord[]): readonly PartRecord[] => Object.freeze([...records].sort(byNumber));

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

const NO_FIELDS: Fields = Object.freeze({});

/** An object made as {} or with no prototype at all: never an array, a class's object, a map or a date. */
function isPlainObject(value: unknown): value is Fields {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * complete's other fields, as a frozen copy taken now, so a later change to the caller's object sends nothing new; none
 * when left out. The uploader sends the reports itself, last, so a field named reports is refused.
 */
function completeFieldsOf(value: unknown): Fields {
  if (value === undefined) return NO_FIELDS;
  if (!isPlainObject(value) || Object.hasOwn(value, "reports")) throw new TypeError("completeFields must be a plain object without reports");
  return Object.freeze({ ...value });
}

function doneRecordOf(value: unknown, field: string, sizes: ReadonlyMap<number, number>): PartRecord {
  const { partNumber, etag, size } = isFields(value) ? value : {};
  if (typeof partNumber !== "number" || typeof size !== "number" || sizes.get(partNumber) !== size) {
    throw new TypeError(`${field} must be a part on the plan, at its planned size, listed once`);
  }
  if (typeof etag !== "string" || bareEtagOrNull(etag) !== etag) {
    throw new TypeError(`${field}.etag must be a bare ETag, as the resume read gives it`);
  }
  return Object.freeze({ partNumber, etag, size });
}

/** Checks upload.done or upload.unreported, both by the same rules; what names what the list holds. */
function checkParts(value: unknown, field: string, what: string, plan: readonly PlannedPart[]): readonly PartRecord[] {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array of ${what}`);
  const sizes = new Map(plan.map((part): [number, number] => [part.partNumber, part.size]));
  const records = value.map((item: unknown, index) => doneRecordOf(item, `${field}[${index}]`, sizes));
  // Built from the end, the map keeps each part number's earliest index.
  const earliest = new Map(records.map((record, index): [number, number] => [record.partNumber, index]).reverse());
  const repeat = records.findIndex((record, index) => earliest.get(record.partNumber) !== index);
  if (repeat !== -1) throw new TypeError(`${field}[${repeat}] must be a part on the plan, at its planned size, listed once`);
  return Object.freeze(records);
}

function routePath(routes: UploadRoutes, name: "partsUrl" | "completeUrl", assetId: string): string {
  const path: unknown = typeof routes[name] === "function" ? routes[name](assetId) : undefined;
  if (typeof path !== "string") throw new TypeError(`routes.${name} must be a function that returns the route's path`);
  return path;
}

/** Checks a run's arguments before any lock or request. An error names the field, such as upload.done[2]. */
function checkRun<Id>({ upload, routes, completeFields }: UploadRun<Id>): Checked {
  if (!isUuid(upload.assetId)) throw new TypeError(`upload.assetId ${UUID_RULE}`);
  // The plan is cut from sizeBytes, so a blob of another size would send the wrong bytes.
  if (typeof upload.blob?.slice !== "function" || upload.blob.size !== upload.sizeBytes) {
    throw new TypeError("upload.blob must be a Blob of upload.sizeBytes bytes");
  }
  const plan = partPlan(upload.sizeBytes, { partSize: upload.partSize, maxParts: upload.maxParts, maxBytes: upload.sizeBytes });
  const done = checkParts(upload.done, "upload.done", "the parts the server has recorded", plan);
  // Left out, it is none; null is refused, as it is for done.
  const { unreported = [] } = upload;
  const held = checkParts(unreported, "upload.unreported", "the parts S3 holds that no call reported", plan);
  // Both lists come from one outcome, which never puts a part in both, so a part in both counts as done.
  const recorded = new Set(done.map((part) => part.partNumber));
  const partsUrl = routePath(routes, "partsUrl", upload.assetId);
  return {
    plan, done, unreported: held.filter((part) => !recorded.has(part.partNumber)), partsUrl,
    completeUrl: routePath(routes, "completeUrl", upload.assetId), completeFields: completeFieldsOf(completeFields),
  };
}

/** The outcome, from what the server recorded and every part S3 holds that done lacked at the start. */
function outcomeOf(ending: Ending, recorded: readonly PartRecord[], held: readonly PartRecord[]): UploadOutcome {
  if (ending.kind === "completed") return { kind: "completed", status: ending.status };
  // Recorded wins: a part a call reported and the server recorded is done, never unreported too.
  const numbers = new Set(recorded.map((part) => part.partNumber));
  const unreported = sorted(held.filter((part) => !numbers.has(part.partNumber)));
  if (ending.kind === "aborted") return { kind: "aborted", done: sorted(recorded), unreported };
  const { reason, retryAfterMs, rejectReason, httpStatus } = ending.stop;
  return { kind: "stopped", reason, done: sorted(recorded), unreported, retryAfterMs, rejectReason, httpStatus };
}

/** What complete's answer ends the run with. When the run has ended already, its first ending stands. */
function completeEnding(result: CallResult): Ending {
  if (result.kind === "ended") return ABORTED;
  if (result.kind === "stopped") return { kind: "stopped", stop: result.stop };
  const outcome = completeOutcomeOf(result.body);
  if (outcome === null) return stopFor("unexpected", 200);
  if (outcome.kind === "completed") return outcome;
  return { kind: "stopped", stop: { reason: outcome.reason, httpStatus: 200, retryAfterMs: null, rejectReason: outcome.rejectReason } };
}

/**
 * One run, from the lock to complete's answer. The first ending wins: it aborts the run's own
 * signal, which every PUT, call and pause follows, and the run resolves only once all of them have
 * settled, so the lock never goes while a request runs.
 */
class PartRun<Id> {
  private readonly controller = new AbortController();
  private readonly calls: CallSetup<Id>;
  private readonly confirmed: Set<number>;
  /** Bytes sent by each part's PUT in flight. */
  private readonly sending = new Map<number, number>();
  private readonly urls = new Map<number, HeldUrl>();
  private recorded: readonly PartRecord[];
  /** Parts S3 stored that no call has reported yet. */
  private pending: readonly PartRecord[];
  /**
   * Every part S3 holds that done lacked at the start: the unreported parts, then each part S3 stores. A call takes
   * reports out of pending, so the outcome's unreported is worked out from this, and a report no call got recorded
   * is never lost.
   */
  private held: readonly PartRecord[];
  private confirmedBytes: number;
  /** Every part before it is confirmed or held by a lane, since a lane keeps its part to the end. */
  private cursor = 0;
  private callOut: Promise<void> | null = null;
  private ending: Ending | null = null;

  constructor(private readonly run: UploadRun<Id>, private readonly checked: Checked) {
    const { fetchFn, timers, random } = run.env;
    this.calls = { fetchFn, timers, random, signal: this.controller.signal };
    // S3 holds the unreported parts too: no lane sends them, progress counts them, and the first calls report them.
    const onS3 = [...checked.done, ...checked.unreported];
    this.confirmed = new Set(onS3.map((part) => part.partNumber));
    this.recorded = checked.done;
    this.pending = checked.unreported;
    this.held = checked.unreported;
    this.confirmedBytes = onS3.reduce((sum, part) => sum + part.size, 0);
  }

  async start(): Promise<UploadOutcome> {
    const { signal } = this.run;
    const onAbort = (): void => {
      this.end(ABORTED);
    };
    signal.addEventListener("abort", onAbort);
    try {
      // The caller may have aborted while the lock was being granted.
      if (signal.aborted) onAbort();
      this.emit();
      return outcomeOf(await this.work(), this.recorded, this.held);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private async work(): Promise<Ending> {
    await Promise.all(Array.from({ length: PARTS_IN_FLIGHT }, () => this.lane()));
    if (this.ending !== null) return this.ending;
    try {
      return await this.finish();
    } catch {
      // A timer, clock or random that broke its promise during the drain or complete. Each call's
      // fetch has settled by then, so the run stops as it does when this happens in a lane.
      return this.end(stopFor("unexpected"));
    }
  }

  /** The first ending wins, and stops everything still out. Returns the ending that stands. */
  private end(ending: Ending): Ending {
    if (this.ending === null) {
      this.ending = ending;
      this.controller.abort();
    }
    return this.ending;
  }

  /** A progress event, unless the run has ended. A listener that throws changes nothing. */
  private emit(): void {
    const { onProgress } = this.run;
    if (onProgress === undefined || this.ending !== null) return;
    const inFlight = Array.from(this.sending.values()).reduce((sum, bytes) => sum + bytes, 0);
    const { confirmedBytes } = this;
    try {
      onProgress({ uploadedBytes: confirmedBytes + inFlight, confirmedBytes, sizeBytes: this.run.upload.sizeBytes });
    } catch {
      // The listener's own failure is not the upload's.
    }
  }

  /** One of the lanes: it takes the lowest part left, keeps it until S3 has it, then takes the next. */
  private async lane(): Promise<void> {
    try {
      while (this.ending === null) {
        const part = this.take();
        if (part === null) return;
        await this.send(part);
      }
    } catch {
      // A transport, timer or clock that broke its promise: stop rather than leave a part behind.
      this.end(stopFor("unexpected"));
    }
  }

  private take(): PlannedPart | null {
    const { plan } = this.checked;
    while (this.cursor < plan.length && this.confirmed.has(plan[this.cursor].partNumber)) this.cursor += 1;
    const part = this.cursor < plan.length ? plan[this.cursor] : null;
    this.cursor += 1;
    return part;
  }

  /** Up to MAX_ATTEMPTS PUTs of one part, with a pause after each failed one but the last. */
  private async send(part: PlannedPart): Promise<void> {
    const { random } = this.run.env;
    for (let failures = 1; ; failures += 1) {
      const url = await this.urlFor(part.partNumber);
      // The run may have ended while the URL came back. A PUT started now would miss the run's abort.
      if (url === null || this.ending !== null) return;
      const answer = await this.put(part, url);
      if (this.ending !== null) return;
      const failure = this.failureOf(part, answer);
      if (failure === null) return;
      this.emit();
      if (failures >= MAX_ATTEMPTS) {
        this.end(failure.status === null ? stopFor("offline") : stopFor("storage_refused", failure.status));
        return;
      }
      await pause(this.run.env.timers, retryDelayMs(failures, random()), this.controller.signal);
    }
  }

  /**
   * What a PUT's answer means for its part: null once S3 has it or the answer ended the run, or
   * the failure to try again. A 400, 403 or 404 drops the URL, so the next try waits for a URL
   * from a parts call that starts after the failure; any other failure keeps it while it is fresh.
   */
  private failureOf(part: PlannedPart, answer: PutAnswer): Failure | null {
    // failed, or aborted by the stall clock: the run's own end was handled before.
    if (answer.kind !== "answered") return NETWORK_FAILURE;
    const verdict = putAnswerOf(answer.status);
    if (verdict === "ok") {
      this.store(part, answer.status, answer.etag);
      return null;
    }
    if (verdict === "refused") {
      this.end(stopFor("storage_refused", answer.status));
      return null;
    }
    if (verdict === "fresh_url") this.urls.delete(part.partNumber);
    return { status: answer.status };
  }

  private store(part: PlannedPart, status: number, etagHeader: string | null): void {
    const etag = bareEtagOrNull(etagHeader);
    // Without its ETag the part can't be completed, and trying again would send it for nothing.
    if (etag === null) {
      this.end(stopFor("etag_missing", status));
      return;
    }
    this.confirmed.add(part.partNumber);
    this.urls.delete(part.partNumber);
    this.confirmedBytes += part.size;
    const record: PartRecord = { partNumber: part.partNumber, etag, size: part.size };
    this.pending = [...this.pending, record];
    this.held = [...this.held, record];
    this.emit();
  }

  /**
   * One PUT of the part. Its signal aborts when the run ends, or when STALL_MS pass with no bytes
   * sent; any bytes sent restart that clock. It resolves only once the PUT has settled, so a part
   * never has two PUTs out at once.
   */
  private async put(part: PlannedPart, url: string): Promise<PutAnswer> {
    const { putPart, timers: { setTimer, clearTimer } } = this.run.env;
    const attempt = new AbortController();
    const stop = (): void => attempt.abort();
    let live = true;
    let clock = setTimer(stop, STALL_MS);
    const onSent = (bytes: number): void => {
      if (!live || attempt.signal.aborted) return;
      clearTimer(clock);
      clock = setTimer(stop, STALL_MS);
      this.sending.set(part.partNumber, bytes);
      this.emit();
    };
    this.controller.signal.addEventListener("abort", stop);
    this.sending.set(part.partNumber, 0);
    try {
      const start = (part.partNumber - 1) * this.run.upload.partSize;
      return await putPart(url, this.run.upload.blob.slice(start, start + part.size), onSent, attempt.signal);
    } finally {
      live = false;
      clearTimer(clock);
      this.controller.signal.removeEventListener("abort", stop);
      this.sending.delete(part.partNumber);
    }
  }

  private freshUrl(partNumber: number): string | null {
    const { now } = this.run.env;
    const held = this.urls.get(partNumber);
    return held !== undefined && now() - held.at < URL_FRESH_MS ? held.url : null;
  }

  /** A fresh URL for the part, from those on hand or from the parts call out or a new one; null once the run has ended. */
  private async urlFor(partNumber: number): Promise<string | null> {
    while (this.ending === null) {
      const url = this.freshUrl(partNumber);
      if (url !== null) return url;
      await this.partsCall();
    }
    return null;
  }

  /** Only one parts call is out at a time: a lane that needs a URL joins it, or starts one. */
  private partsCall(): Promise<void> {
    if (this.callOut === null) {
      this.callOut = this.callParts().finally(() => {
        this.callOut = null;
      });
    }
    return this.callOut;
  }

  /**
   * One parts call: up to 16 reports, lowest part first, and the lowest 8 or fewer parts that
   * aren't confirmed, have no PUT in flight and have no fresh URL. Its reports join done only once
   * the route's 200 reads as exactly the parts wanted.
   */
  private async callParts(): Promise<void> {
    const reports = [...this.pending].sort(byNumber);
    this.pending = reports.slice(REPORTS_PER_CALL);
    const sent = reports.slice(0, REPORTS_PER_CALL);
    const wanted = this.checked.plan.filter(({ partNumber }) =>
      !this.confirmed.has(partNumber) && !this.sending.has(partNumber) && this.freshUrl(partNumber) === null).slice(0, URLS_PER_CALL);
    const body = JSON.stringify({ reports: sent, want: wanted.map((part) => part.partNumber) });
    const result = await callRoute(this.calls, this.checked.partsUrl, body);
    if (result.kind === "ended") return;
    if (result.kind === "stopped") {
      this.end({ kind: "stopped", stop: result.stop });
      return;
    }
    const signed = readSignedParts(result.body, wanted);
    if (signed === null) {
      this.end(stopFor("unexpected", 200));
      return;
    }
    const { now } = this.run.env;
    const at = now();
    this.recorded = [...this.recorded, ...sent];
    signed.forEach((part) => this.urls.set(part.partNumber, { url: part.url, at }));
  }

  /**
   * Every part is confirmed: reports-only calls until 16 or fewer reports are left, since a call
   * may carry no more, then complete with the rest, after the run's completeFields. callRoute sends
   * nothing once the run has ended, so a reports-only call that stops the run sends no complete.
   */
  private async finish(): Promise<Ending> {
    while (this.ending === null && this.pending.length > REPORTS_PER_CALL) await this.partsCall();
    const reports = [...this.pending].sort(byNumber);
    this.pending = [];
    const body = JSON.stringify({ ...this.checked.completeFields, reports });
    return this.end(completeEnding(await callRoute(this.calls, this.checked.completeUrl, body)));
  }
}

/**
 * Sends an upload's parts and completes it (plan task 3.1). Bad arguments reject with a TypeError
 * before any lock or request. An already-aborted signal answers aborted at once. With locks, the
 * run happens inside the lock media-upload:<assetId>, taken only if no other tab holds it (busy
 * otherwise) and held until complete answers. With locks null, as in Safari 15.0 to 15.3, which
 * have no Web Locks, it runs without one.
 */
export async function uploadParts<Id>(run: UploadRun<Id>): Promise<UploadOutcome> {
  const checked = checkRun(run);
  if (run.signal.aborted) return { kind: "aborted", done: sorted(checked.done), unreported: sorted(checked.unreported) };
  // Those Safari versions have no navigator.locks, though the DOM types say it is always there, so
  // a caller that leaves out its ?? null passes undefined: that runs without a lock as well.
  const locks = run.env.locks ?? null;
  if (locks === null) return new PartRun(run, checked).start();
  try {
    return await locks.request(`media-upload:${run.upload.assetId}`, { ifAvailable: true },
      (lock) => (lock === null ? BUSY : new PartRun(run, checked).start()));
  } catch {
    return {
      kind: "stopped", reason: "unexpected", done: sorted(checked.done), unreported: sorted(checked.unreported),
      retryAfterMs: null, rejectReason: null, httpStatus: null,
    };
  }
}
