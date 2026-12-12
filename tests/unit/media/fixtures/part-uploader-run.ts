// The shared harness of the uploadParts tests (part-uploader.test.ts and part-uploader-unreported.test.ts):
// one upload's inputs on the stand-ins in part-uploader.ts, a run started at time 0 on Jest's fake timers,
// and readers for its calls and its outcome. The test files switch the fake timers on themselves.
import {
  uploadParts, type PartUpload, type UploadOutcome, type UploadProgress, type UploaderEnv,
} from "@/lib/media/part-uploader";
import { partPlan, type PartRecord } from "@/lib/media/parts";
import { thrownBy } from "./errors";
import {
  bareTimers, etagOf, fakeBlob, fakeLocks, fakeRouter, fakeRoutes, fakeTransport, json, stored, type FakeLocks,
  type PutCall, type PutResponder, type RouteCall, type RouteHandler, type RouteReply, type Transport,
} from "./part-uploader";
import { ASSET, MIB } from "./uploads";

// S3's smallest part, so a plan of many parts stays small. No test allocates the bytes.
export const PART = 5 * MIB;
export const COMPLETED: UploadOutcome = { kind: "completed", status: "processing" };

export const settle = (): Promise<void> => jest.advanceTimersByTimeAsync(0);
export const advance = (ms: number): Promise<void> => jest.advanceTimersByTimeAsync(ms);

/** A part the server already recorded, with a bare ETag, as the resume read gives one. */
export const doneAt = (partNumber: number, size = PART): PartRecord => ({ partNumber, etag: `done-${partNumber}`, size });

/** The report the uploader sends for a PUT that stored answered. */
export const reportOf = (put: PutCall): PartRecord => ({ partNumber: put.partNumber, etag: etagOf(put), size: PART });

/** The report of a part S3 stored on the URL of the given signing, counted across the run from 1, as stored answers it. */
export const storedOn = (partNumber: number, sig: number): PartRecord => ({ partNumber, etag: `etag-${partNumber}-${sig}`, size: PART });

/** Whether S3 stored the PUT's part: it settled with S3's 200, not failed or aborted while out. */
export function storedPut(put: PutCall): boolean {
  const answer = put.answer();
  return answer?.kind === "answered" && answer.status === 200;
}

/** The reports of every part S3 stored in the run, lowest part first. */
export const storedBy = (transport: Transport): readonly PartRecord[] =>
  transport.puts.filter(storedPut).map(reportOf).sort((a, b) => a.partNumber - b.partNumber);

/** A part S3 stored in an earlier run that no call reported, as that run's outcome hands it back. */
export const heldAt = (partNumber: number, size = PART): PartRecord => ({ partNumber, etag: `held-${partNumber}`, size });

export type Stop = {
  readonly done?: readonly PartRecord[]; readonly unreported?: readonly PartRecord[]; readonly httpStatus?: number | null;
  readonly retryAfterMs?: number | null; readonly rejectReason?: string | null;
};

export const stopped = (reason: string, fields: Stop = {}): unknown =>
  ({ kind: "stopped", reason, done: [], unreported: [], retryAfterMs: null, rejectReason: null, httpStatus: null, ...fields });

/** The two lists a stop or an abort hands back, which the next run starts from. */
export type Lists = { readonly done: readonly PartRecord[]; readonly unreported: readonly PartRecord[] };

export const listsOf = (outcome: unknown): Lists => {
  const { done, unreported } = outcome as Lists;
  return { done, unreported };
};

/** A 429 as rate-limit.ts builds one, with the Retry-After given. */
export const tooMany = (retryAfter?: string): Response =>
  json(429, { error: "Too many requests. Please wait a moment before trying again." }, retryAfter === undefined ? {} : { "Retry-After": retryAfter });

export type Turn = RouteReply | "route" | ((call: RouteCall) => RouteReply);

/** A route handler that gives each call the next answer in turn, then the route's own answers. */
export function inTurn(...turns: readonly Turn[]): RouteHandler {
  let index = 0;
  return (call, own) => {
    const turn = turns[index] ?? "route";
    index += 1;
    if (turn === "route") return own();
    return typeof turn === "function" ? turn(call) : turn;
  };
}

/** Settles every open PUT with S3's 200, over and over, until no PUT is left open. */
export async function answerOpen(transport: Transport): Promise<void> {
  for (let open = transport.open(); open.length > 0; open = transport.open()) {
    open.forEach((put) => put.settle(stored(put)));
    await settle();
  }
}

/** Reads the outcome without waiting for it: undefined while the run is out, { threw } for a rejection. */
export function resultOf(promise: Promise<UploadOutcome>): () => unknown {
  let result: unknown;
  void promise.then(
    (settled) => {
      result = settled;
    },
    (error: unknown) => {
      result = { threw: error };
    },
  );
  return () => result;
}

export type Options = {
  /** How many parts, 1 when not given. */
  readonly parts?: number;
  /** The last part's size, PART when not given. */
  readonly lastPart?: number;
  readonly done?: readonly PartRecord[];
  /** Left out of the upload when not given, as a new upload's first run leaves it. */
  readonly unreported?: readonly PartRecord[];
  readonly onParts?: RouteHandler;
  readonly onComplete?: RouteHandler;
  readonly respond?: PutResponder;
  readonly holdAborts?: boolean;
  /** A free lock when not given; null for a browser without Web Locks. */
  readonly locks?: FakeLocks | null;
  readonly onProgress?: (progress: UploadProgress) => void;
  /** Aborts the caller's signal before the run starts. */
  readonly abortFirst?: boolean;
  /** env.random, () => 0 when not given. */
  readonly random?: () => number;
  /** env.now, the global clock when not given. */
  readonly now?: () => number;
  /** The run's completeFields (the TK design's T11), left out of the run when not given, as a file's upload leaves them. */
  readonly completeFields?: Readonly<Record<string, unknown>>;
};

/** One upload's inputs: the plan, the stand-ins and the run's own arguments. */
export function inputs(options: Options = {}) {
  const count = options.parts ?? 1;
  const sizeBytes = (count - 1) * PART + (options.lastPart ?? PART);
  const plan = partPlan(sizeBytes, { partSize: PART, maxParts: 10_000, maxBytes: sizeBytes });
  const router = fakeRouter(plan, { parts: options.onParts, complete: options.onComplete }, options.done);
  const transport = fakeTransport(options.respond, { holdAborts: options.holdAborts });
  const blob = fakeBlob(sizeBytes);
  const locks = options.locks === undefined ? fakeLocks() : options.locks;
  const routes = fakeRoutes();
  const caller = new AbortController();
  const events: UploadProgress[] = [];
  const upload: PartUpload = {
    assetId: ASSET, blob, sizeBytes, partSize: PART, maxParts: 10_000, done: options.done ?? [],
    ...(options.unreported === undefined ? {} : { unreported: options.unreported }),
  };
  const env: UploaderEnv<unknown> = {
    fetchFn: router.fetchFn, putPart: transport.putPart, locks: locks === null ? null : locks.locks, timers: bareTimers(),
    now: options.now ?? (() => Date.now()), random: options.random ?? (() => 0),
  };
  const onProgress = options.onProgress ?? ((progress: UploadProgress): void => {
    events.push(progress);
  });
  return { plan, sizeBytes, router, transport, blob, locks, routes, caller, events, upload, env, onProgress };
}

/** Starts one upload at time 0 and returns its stand-ins, with a reader for its outcome. */
export function start(options: Options = {}) {
  jest.setSystemTime(0);
  const pieces = inputs(options);
  const { upload, routes, env, caller, onProgress } = pieces;
  if (options.abortFirst === true) caller.abort();
  const fields = options.completeFields === undefined ? {} : { completeFields: options.completeFields };
  const promise = uploadParts({ upload, routes, env, signal: caller.signal, onProgress, ...fields });
  return { ...pieces, promise, outcome: resultOf(promise) };
}

export const rejectionOf = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (error: unknown) => error);
export const isIllegal = (call: () => unknown): boolean => {
  const error = thrownBy(call);
  return error instanceof TypeError && error.message === "Illegal invocation";
};
export const numbersOf = (call: RouteCall, field: "reports" | "want"): readonly number[] => {
  const list = (call.body as Readonly<Record<string, readonly unknown[]>>)[field];
  return list.map((item) => (typeof item === "number" ? item : (item as PartRecord).partNumber));
};
export const range = (from: number, to: number): readonly number[] => Array.from({ length: to - from + 1 }, (_, index) => from + index);
