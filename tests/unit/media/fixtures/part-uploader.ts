import type { PutAnswer, PutPart } from "@/lib/media/part-put";
import type { FetchFn, UploadLocks, UploadRoutes, UploadTimers } from "@/lib/media/part-uploader";
import { bareEtagOrNull, type PartRecord, type PlannedPart } from "@/lib/media/parts";
import { readTakeTrim } from "@/lib/media/take-trim";
import { ASSET } from "./uploads";

// Stand-ins for what the part uploader takes (plan task 3.1): the tab's Web Locks, S3's PUTs, the
// app's two upload routes and the chosen file. None reaches a network or holds more than a few
// bytes: the blob only writes down its slices, and every URL is made up. Each stand-in for a
// function the browser checks the receiver of behaves as the browser does: fetch, setTimeout and
// clearTimeout throw "Illegal invocation" when called on any object, and LockManager's request and
// Blob's slice when called on anything but their own object.

const ILLEGAL = "Illegal invocation";

/** Throws as the window's own functions do when called on an object, such as the object of arguments. */
function calledBare(receiver: unknown): void {
  if (receiver !== undefined) throw new TypeError(ILLEGAL);
}

/** The parts and complete routes' paths for the made-up asset. */
export const PARTS_URL = `/api/media/uploads/${ASSET}/parts/`;
export const COMPLETE_URL = `/api/media/uploads/${ASSET}/complete/`;

/** The two route builders, writing down each URL they build. */
export function fakeRoutes(): UploadRoutes & { readonly built: readonly string[] } {
  const built: string[] = [];
  return {
    built,
    partsUrl: (assetId) => {
      built.push(`parts ${assetId}`);
      return `/api/media/uploads/${assetId}/parts/`;
    },
    completeUrl: (assetId) => {
      built.push(`complete ${assetId}`);
      return `/api/media/uploads/${assetId}/complete/`;
    },
  };
}

/** An env.random that gives each value in turn and then starts again, so each pause shows it drew its own. */
export function randomInTurn(...values: readonly number[]): () => number {
  let index = 0;
  return () => {
    const value = values[index % values.length];
    index += 1;
    return value;
  };
}

/** Runs act once the given number of microtasks have passed, as one answer may come that long after another; 0 runs it at once. */
export function afterTicks(ticks: number, act: () => void): void {
  if (ticks === 0) {
    act();
    return;
  }
  void Promise.resolve().then(() => afterTicks(ticks - 1, act));
}

/** The global setTimeout and clearTimeout (Jest's fakes in these tests), each refusing a receiver. */
export function bareTimers(): UploadTimers<unknown> {
  return {
    setTimer: function setTimer(this: unknown, callback: () => void, ms: number): unknown {
      calledBare(this);
      return setTimeout(callback, ms);
    },
    clearTimer: function clearTimer(this: unknown, id: unknown): void {
      calledBare(this);
      clearTimeout(id as number);
    },
  };
}

export type LockRequest = { readonly name: string; readonly options: unknown };

export type FakeLocks = {
  readonly locks: UploadLocks;
  readonly requests: readonly LockRequest[];
  /** True while a granted lock's callback has not settled, which is when a real one is held. */
  readonly held: () => boolean;
};

/**
 * A tab's LockManager. free grants the lock; taken is another tab holding it, so the callback gets
 * null at once, as ifAvailable gives; failing rejects the request. A granted lock stays held until
 * the promise the callback returned settles.
 */
export function fakeLocks(state: "free" | "taken" | "failing" = "free"): FakeLocks {
  const requests: LockRequest[] = [];
  let holding = 0;
  const locks: UploadLocks = {
    request<T>(this: unknown, name: string, options: { readonly ifAvailable: true }, callback: (lock: unknown) => T): Promise<T> {
      if (this !== locks) throw new TypeError(ILLEGAL);
      requests.push({ name, options });
      if (state === "failing") return Promise.reject(new Error("The lock request failed."));
      if (state === "taken") return Promise.resolve().then(() => callback(null));
      holding += 1;
      return Promise.resolve()
        .then(() => callback({ name, mode: "exclusive" }))
        .finally(() => {
          holding -= 1;
        });
    },
  };
  return { locks, requests, held: () => holding > 0 };
}

/** One PUT the uploader made, and what the test can do with it. */
export type PutCall = {
  readonly url: string;
  readonly partNumber: number;
  /** Which signing the URL came from, counted across the run from 1. */
  readonly sig: number;
  /** 1 for the part's first PUT, 2 for its second, and so on. */
  readonly attempt: number;
  readonly body: Blob;
  readonly signal: AbortSignal;
  readonly startedAt: number;
  /** Reports bytes sent, as the browser's upload progress does. */
  readonly progress: (bytes: number) => void;
  /** Ends the PUT with the answer, once; later calls change nothing. */
  readonly settle: (answer: PutAnswer) => void;
  readonly settled: () => boolean;
  /** The answer the PUT settled with, or null while it is out, so a test can tell which parts S3 stored. */
  readonly answer: () => PutAnswer | null;
};

/** Decides each PUT's answer as it starts, or holds it for the test to settle. */
export type PutResponder = (put: PutCall) => PutAnswer | "hold";

export const answered = (status: number, etag: string | null): PutAnswer => ({ kind: "answered", status, etag });
/** S3's 200 with an ETag in double quotes, as S3 sends it. */
export const stored = (put: PutCall): PutAnswer => answered(200, `"etag-${put.partNumber}-${put.sig}"`);
/** The bare ETag the uploader reports for a PUT that stored answered. */
export const etagOf = (put: PutCall): string => `etag-${put.partNumber}-${put.sig}`;
export const FAILED: PutAnswer = { kind: "failed" };
const ABORTED: PutAnswer = { kind: "aborted" };

export type Transport = {
  readonly putPart: PutPart;
  readonly puts: readonly PutCall[];
  /** The PUTs not settled yet. */
  readonly open: () => readonly PutCall[];
  readonly maxInFlight: () => number;
  /** The most PUTs of any one part that were ever out at once. */
  readonly maxInFlightOfOnePart: () => number;
  /** Settles the aborted PUTs that holdAborts kept open. */
  readonly releaseAborts: () => void;
};

const PART_URL = /\/part-(\d+)\?sig=(\d+)$/;

/**
 * S3 for PUTs. Each answer comes a microtask after it is decided, as a browser's events do. An
 * aborted PUT settles as aborted at once, or, with holdAborts, only when the test releases it.
 */
export function fakeTransport(respond: PutResponder = stored, options: { readonly holdAborts?: boolean } = {}): Transport {
  const puts: PutCall[] = [];
  const held: PutCall[] = [];
  let maxInFlight = 0;
  let maxOfOnePart = 0;
  const open = (): readonly PutCall[] => puts.filter((put) => !put.settled());
  const later = (put: PutCall, answer: PutAnswer): void => {
    void Promise.resolve().then(() => put.settle(answer));
  };
  const putPart: PutPart = function putPart(this: unknown, url, body, onSent, signal) {
    calledBare(this);
    return new Promise<PutAnswer>((resolve) => {
      const [, part, sig] = PART_URL.exec(url) ?? [];
      let done = false;
      let settledWith: PutAnswer | null = null;
      const put: PutCall = {
        url, partNumber: Number(part), sig: Number(sig), body, signal, startedAt: Date.now(),
        attempt: puts.filter((earlier) => earlier.partNumber === Number(part)).length + 1,
        progress: (bytes) => onSent(bytes),
        settle: (answer) => {
          if (done) return;
          done = true;
          settledWith = answer;
          resolve(answer);
        },
        settled: () => done,
        answer: () => settledWith,
      };
      puts.push(put);
      maxInFlight = Math.max(maxInFlight, open().length);
      maxOfOnePart = Math.max(maxOfOnePart, open().filter((other) => other.partNumber === put.partNumber).length);
      signal.addEventListener("abort", () => (options.holdAborts === true ? held.push(put) : later(put, ABORTED)));
      const answer = respond(put);
      if (answer !== "hold") later(put, answer);
    });
  };
  return {
    putPart,
    puts,
    open,
    maxInFlight: () => maxInFlight,
    maxInFlightOfOnePart: () => maxOfOnePart,
    releaseAborts: () => held.splice(0).forEach((put) => put.settle(ABORTED)),
  };
}

export type RouteName = "parts" | "complete";

/** One fetch the uploader made. */
export type RouteCall = {
  readonly route: RouteName | null;
  readonly url: string;
  readonly init: RequestInit;
  /** The body read as JSON. */
  readonly body: unknown;
  readonly at: number;
  /** Answers a call its handler held. */
  readonly answer: (response: Response) => void;
};

/** A Response, a call held open until the test answers it or it aborts, or a network failure. */
export type RouteReply = Response | "hold" | "network";

/** Decides one call's answer. The route's own answer, as the fake route gives it, is one call away. */
export type RouteHandler = (call: RouteCall, routeAnswer: () => Response) => RouteReply;

export type Router = {
  readonly fetchFn: FetchFn;
  readonly calls: readonly RouteCall[];
  readonly of: (route: RouteName) => readonly RouteCall[];
};

/** A JSON answer with the status and headers given. */
export const json = (status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A route's refusal, as refusal() in route-gates.ts builds one, with a code when given. */
export const refused = (status: number, code?: string, extra: Readonly<Record<string, unknown>> = {}): Response =>
  json(status, { error: "Refused.", ...(code === undefined ? {} : { code }), ...extra });

/** A 200 whose body starts but never ends, as on a connection held partway. It fails with the signal's reason once the call aborts. */
export function stalledBody(call: RouteCall): Response {
  const { signal } = call.init;
  return new Response(new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(new TextEncoder().encode('{"parts":'));
      signal?.addEventListener("abort", () => stream.error(signal.reason));
    },
  }), { status: 200 });
}

/** A 200 whose body fails partway with a network error, as when the connection drops. */
export const brokenBody = (): Response => new Response(new ReadableStream<Uint8Array>({
  start(stream) {
    stream.error(new TypeError("network error"));
  },
}), { status: 200 });

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const hasKeys = (value: Fields, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const unique = (numbers: readonly number[]): boolean => new Set(numbers).size === numbers.length;

// The route's checks (upload-reports.ts): at most 16 reports, each of a part on the plan at its size
// with an ETag, once; at most 8 wanted part numbers, each on the plan, once; and no other field.
// Changed on purpose for the TK design's T11: complete may also carry a trim the core's readTakeTrim
// takes, as upload-reports.ts's FIELDS let it since T6, so a run with completeFields can complete here.
const completeFits = (body: Fields): boolean =>
  hasKeys(body, ["reports"]) || (hasKeys(body, ["reports", "trim"]) && readTakeTrim(body.trim) !== null);
function reportsFit(reports: unknown, plan: readonly PlannedPart[]): boolean {
  if (!Array.isArray(reports) || reports.length > 16) return false;
  const fit = reports.every((report: unknown) => isFields(report) && hasKeys(report, ["partNumber", "etag", "size"])
    && plan[(report.partNumber as number) - 1]?.size === report.size && bareEtagOrNull(report.etag) !== null);
  return fit && unique(reports.map((report: Fields) => report.partNumber as number));
}

function wantFits(want: unknown, plan: readonly PlannedPart[]): boolean {
  if (!Array.isArray(want) || want.length > 8) return false;
  return want.every((n: unknown) => Number.isSafeInteger(n) && plan[(n as number) - 1] !== undefined) && unique(want as number[]);
}

/**
 * The app's parts and complete routes for one upload's plan. Like the real ones, they keep the
 * server's record of the parts reported, starting from the parts done before the run. Parts holds
 * each body to the route's checks, records its reports, then signs each wanted part with a
 * made-up https URL. Complete holds its reports to the same checks and records them. It answers
 * processing when the record covers every part of the plan; otherwise it answers rejected
 * missing_part, as the complete route does once S3 holds a part the record lacks
 * (complete/route.ts:194-199, parts.ts:218). So a run that completes has lost no report. Either
 * route answers 400 to a body the real route would refuse. A handler may answer otherwise; a
 * call's reports are recorded only when its handler asks for the route's own answer. A held or
 * unanswered call rejects with the signal's reason once it aborts, as the browser's fetch does.
 * Every call is written down with its body and settings.
 */
export function fakeRouter(
  plan: readonly PlannedPart[],
  handlers: { readonly parts?: RouteHandler; readonly complete?: RouteHandler } = {},
  done: readonly PartRecord[] = [],
): Router {
  const calls: RouteCall[] = [];
  const recorded = new Set(done.map((part) => part.partNumber));
  let signed = 0;
  const sign = (want: readonly number[]): Response => json(200, {
    parts: want.map((n) => ({ partNumber: n, size: plan[n - 1].size, url: `https://bucket.test/${ASSET}/part-${n}?sig=${(signed += 1)}` })),
  });
  const routeAnswer = (route: RouteName, body: unknown): Response => {
    const fits = isFields(body) && reportsFit(body.reports, plan)
      && (route === "parts" ? hasKeys(body, ["reports", "want"]) && wantFits(body.want, plan) : completeFits(body));
    if (!fits) return refused(400);
    ((body as Fields).reports as readonly Fields[]).forEach((report) => recorded.add(report.partNumber as number));
    if (route === "parts") return sign((body as Fields).want as number[]);
    const covered = plan.every((part) => recorded.has(part.partNumber));
    return json(200, covered ? { status: "processing" } : { status: "rejected", reason: "missing_part" });
  };
  const fetchFn: FetchFn = function fetchFn(this: unknown, url, init) {
    calledBare(this);
    return new Promise<Response>((resolve, reject) => {
      const route: RouteName | null = url === PARTS_URL ? "parts" : url === COMPLETE_URL ? "complete" : null;
      const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      const call: RouteCall = { route, url, init, body, at: Date.now(), answer: resolve };
      calls.push(call);
      const { signal } = init;
      signal?.addEventListener("abort", () => reject(signal.reason));
      if (signal?.aborted === true) {
        reject(signal.reason);
        return;
      }
      if (route === null) {
        resolve(refused(404));
        return;
      }
      const reply = (handlers[route] ?? ((_call, own) => own()))(call, () => routeAnswer(route, body));
      if (reply === "network") reject(new TypeError("Failed to fetch"));
      else if (reply !== "hold") resolve(reply);
    });
  };
  return { fetchFn, calls, of: (route) => calls.filter((call) => call.route === route) };
}

export type FakeBlob = Pick<Blob, "size" | "slice"> & {
  /** Each slice call's arguments, and the Blob it returned. */
  readonly slices: readonly { readonly args: readonly unknown[]; readonly piece: Blob }[];
};

/** A file of the size given that holds no bytes: each slice is a tiny Blob naming its range. */
export function fakeBlob(size: number): FakeBlob {
  const slices: { readonly args: readonly unknown[]; readonly piece: Blob }[] = [];
  const blob: FakeBlob = {
    size,
    slices,
    slice(this: unknown, ...args: unknown[]): Blob {
      if (this !== blob) throw new TypeError(ILLEGAL);
      const piece = new Blob([`${String(args[0])}-${String(args[1])}`]);
      slices.push({ args, piece });
      return piece;
    },
  };
  return blob;
}
