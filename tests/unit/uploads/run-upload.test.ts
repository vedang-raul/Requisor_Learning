// The uploader's own module (plan task 3.2a, decision 5), which the provider loads with import()
// at the first start: the create call, the one call to 3.1's uploadParts, and what each way a run
// ends means here. 3.1's uploader and its PUT are stand-ins: uploadParts writes down the run it
// is handed and ends as each test says, and xhrPutPart writes down the factory it is given and
// hands back a function of its own, so the test can tell it apart. part-uploader.test.ts and
// part-put.test.ts cover the real ones. fetch is a stand-in that throws when called on an object,
// as the window's fetch does. 3.2d1: sendUpload hands uploadParts the parts the server holds, so a
// Retry carries on rather than sending again. 3.2e-F1: it hands on the parts S3 holds that no call
// reported too, and a stop Retry carries on, or an abort, hands them back.
import { uploadParts, type UploadOutcome, type UploadRun } from "@/lib/media/part-uploader";
import { xhrPutPart } from "@/lib/media/part-put";
import type { PartRecord } from "@/lib/media/parts";
import type { TakeTrim } from "@/lib/media/take-trim";
import { createUpload, sendUpload } from "@/lib/uploads/run-upload";
import type { CreateRefusal, Created, FetchFn, RunHooks, RunOutcome, StartJob } from "@/lib/uploads/types";

jest.mock("@/lib/media/part-uploader", () => ({ uploadParts: jest.fn() }));
jest.mock("@/lib/media/part-put", () => ({ xhrPutPart: jest.fn(() => () => Promise.resolve({ kind: "failed" })) }));

const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const SIZE = 3000;
const FILE = new File([new Uint8Array(SIZE)], "lecture 1.mp4", { type: "video/mp4" });
const JOB: StartJob = { lessonId: "intro-course-lesson-1", file: FILE, container: "mp4", source: "file", replaces: null };
/** The mock's take (recorder-trim.html) sent whole: startTake's job for an untrimmed take, which has no trim key. */
const TAKE_FILE = new File([new Uint8Array(SIZE)], "pricing-bread-recording.webm", { type: "video/webm" });
const WHOLE_TAKE: StartJob = { lessonId: "intro-course-lesson-1", file: TAKE_FILE, container: "webm", source: "recording", replaces: null };
/** R2's trim of it (recorder-trim.html:396), and the take's job with that trim (the TK design's T11). */
const TRIM: TakeTrim = Object.freeze({ startMs: 4000, endMs: 751_000 });
const TRIMMED: StartJob = { ...WHOLE_TAKE, trim: TRIM };
// maxParts below S3's 10,000, so a run given S3_MAX_PARTS instead of the create's limit shows.
const CREATED: Created = { assetId: ASSET, partSize: 16 * 1024 * 1024, maxParts: 640, partCount: 1 };
const FIXED = "The upload could not be started.";
// A new upload: no part is held yet.
const NONE_DONE: readonly PartRecord[] = Object.freeze([]);
// Nor does S3 hold a part that no call reported.
const NONE_UNREPORTED: readonly PartRecord[] = Object.freeze([]);
// Friday 4 December 2026, 12:00:00 UTC.
const T = Date.UTC(2026, 11, 4, 12, 0, 0);

const uploads = jest.mocked(uploadParts);
const puts = jest.mocked(xhrPutPart);

type FetchCall = readonly [url: string, init: RequestInit];

/** A stand-in for fetch that writes down each call and answers with a fresh Response; called on an object, it throws. */
function answering(respond: () => Response): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn = function (this: unknown, url: string, init: RequestInit): Promise<Response> {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    calls.push([url, init]);
    return Promise.resolve(respond());
  };
  return { fetchFn, calls };
}

const anySignal = (): AbortSignal => new AbortController().signal;
const create = (respond: () => Response, job: StartJob = JOB) => createUpload(job, { fetch: answering(respond).fetchFn, signal: anySignal() });

/** The hooks the controller hands sendUpload, each its own object so the test can tell them apart. */
function hooksFor(locks: LockManager | null = { request: jest.fn(), query: jest.fn() } as unknown as LockManager): RunHooks {
  return { fetch: answering(() => Response.json({})).fetchFn, signal: anySignal(), locks, onProgress: jest.fn() };
}

/** The run sendUpload handed uploadParts, the only one. */
function onlyRun(): UploadRun<unknown> {
  expect(uploads).toHaveBeenCalledTimes(1);
  return uploads.mock.calls[0][0] as UploadRun<unknown>;
}

beforeEach(() => {
  uploads.mockReset();
  puts.mockClear();
  uploads.mockResolvedValue({ kind: "completed", status: "processing" });
});

describe("creating an upload", () => {
  it("creates the upload with one POST of exactly six fields", async () => {
    const { fetchFn, calls } = answering(() => Response.json({ ...CREATED }));
    const signal = anySignal();
    await expect(createUpload(JOB, { fetch: fetchFn, signal })).resolves.toEqual({ ok: true, created: CREATED });
    expect(calls).toHaveLength(1);
    const [[url, { body, signal: sent, ...settings }]] = calls;
    expect(url).toBe("/api/media/uploads/");
    expect(settings).toStrictEqual({
      method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", credentials: "same-origin", redirect: "error",
    });
    // Compared in a boolean: two signals look alike to toEqual.
    expect(sent === signal).toBe(true);
    // replaces goes even when null, so the route knows the tab showed no pending upload.
    expect(Object.entries(JSON.parse(String(body)) as object)).toEqual([
      ["lessonId", "intro-course-lesson-1"], ["container", "mp4"], ["size", SIZE], ["source", "file"], ["fileName", "lecture 1.mp4"], ["replaces", null],
    ]);
    const replacing = answering(() => Response.json({ ...CREATED }));
    const take = new File([new Uint8Array(10)], "take 2.webm", { type: "video/webm" });
    await createUpload({ lessonId: "intro-course-lesson-2", file: take, container: "webm", source: "recording", replaces: OTHER_ASSET }, {
      fetch: replacing.fetchFn, signal,
    });
    expect(JSON.parse(String(replacing.calls[0][1].body))).toStrictEqual({
      lessonId: "intro-course-lesson-2", container: "webm", size: 10, source: "recording", fileName: "take 2.webm", replaces: OTHER_ASSET,
    });
  });

  it("sends a trimmed take's create with the same six fields: the trim rides on complete, never on the create (the TK design's D1)", async () => {
    const { fetchFn, calls } = answering(() => Response.json({ ...CREATED }));
    await createUpload(TRIMMED, { fetch: fetchFn, signal: anySignal() });
    expect(JSON.parse(String(calls[0][1].body))).toStrictEqual({
      lessonId: "intro-course-lesson-1", container: "webm", size: SIZE, source: "recording", fileName: "pricing-bread-recording.webm", replaces: null,
    });
  });

  it("hands back the upload's id, part size, part limit and part count, and refuses a 200 whose fields don't pass", async () => {
    const answer = { assetId: ASSET, partSize: 16_777_216, maxParts: 386, partCount: 386 };
    await expect(create(() => Response.json({ ...answer, extra: true }))).resolves.toStrictEqual({ ok: true, created: answer });
    for (const maxParts of [1, 10_000]) {
      await expect(create(() => Response.json({ ...answer, maxParts }))).resolves.toEqual({ ok: true, created: { ...answer, maxParts } });
    }
    const refused = { ok: false, refusal: { httpStatus: 200, error: FIXED, code: null, retryAfterMs: null, extra: {} } };
    const bad: ReadonlyArray<readonly [field: string, value: unknown]> = [
      ["assetId", "not-a-uuid"], ["assetId", ASSET.toUpperCase()], ["assetId", undefined], ["partSize", 0], ["partSize", 1.5], ["partSize", "16777216"],
      ["maxParts", 0], ["maxParts", 1.5], ["maxParts", 10_001], ["maxParts", null], ["partCount", 0], ["partCount", -1],
    ];
    const results = await Promise.all(bad.map(async ([field, value]) => [field, value, await create(() => Response.json({ ...answer, [field]: value }))]));
    expect(results).toEqual(bad.map(([field, value]) => [field, value, refused]));
    await expect(create(() => new Response("<html></html>", { status: 200 }))).resolves.toEqual(refused);
    await expect(create(() => Response.json(null))).resolves.toEqual(refused);
  });

  it("hands back each refusal with its status, message, code, extra fields and wait", async () => {
    const lessons = [{ title: "Week 2", courseTitle: "Intro" }];
    const pending = { assetId: OTHER_ASSET, status: "uploading", source: "file", createdAt: "2026-12-04T11:00:00.000Z", mine: false };
    const tooMany = "You already have 3 uploads in progress. Finish or cancel one first.";
    const exists = "This lesson already has an upload in progress.";
    const wait = "Too many requests. Please wait a moment before trying again.";
    const refusal = (httpStatus: number, error: string, more: Partial<CreateRefusal> = {}): CreateRefusal =>
      ({ httpStatus, error, code: null, retryAfterMs: null, extra: {}, ...more });
    const rows: ReadonlyArray<readonly [label: string, respond: () => Response, refusal: CreateRefusal]> = [
      ["too many uploads", () => Response.json({ error: tooMany, code: "too_many_uploads", lessons }, { status: 409 }),
        refusal(409, tooMany, { code: "too_many_uploads", extra: { lessons } })],
      ["an upload already there", () => Response.json({ error: exists, code: "upload_exists", ...pending }, { status: 409 }),
        refusal(409, exists, { code: "upload_exists", extra: pending })],
      ["a 429 with its wait", () => Response.json({ error: wait }, { status: 429, headers: { "Retry-After": "42" } }),
        refusal(429, wait, { retryAfterMs: 42_000 })],
      ["a 429 whose wait doesn't read", () => Response.json({ error: wait }, { status: 429, headers: { "Retry-After": "Fri, 04 Dec 2026 12:01:00 GMT" } }),
        refusal(429, wait)],
      ["a 503 with a wait, which only a 429 has read", () => Response.json({ error: "Lecture video is not set up." }, { status: 503, headers: { "Retry-After": "5" } }),
        refusal(503, "Lecture video is not set up.")],
      ["a 401", () => Response.json({ error: "Unauthorized" }, { status: 401 }), refusal(401, "Unauthorized")],
      ["a 400", () => Response.json({ error: "Invalid lesson id." }, { status: 400 }), refusal(400, "Invalid lesson id.")],
      ["a 500 that isn't JSON", () => new Response("Internal Server Error", { status: 500 }), refusal(500, FIXED)],
      ["an empty message and a code that isn't text", () => Response.json({ error: "", code: 409 }, { status: 409 }), refusal(409, FIXED)],
      ["a body that is a list", () => Response.json([{ error: "x" }], { status: 409 }), refusal(409, FIXED)],
      ["a body that fails partway", () => new Response(new ReadableStream({
        start(stream) {
          stream.error(new TypeError("terminated"));
        },
      }), { status: 409 }), refusal(409, FIXED)],
    ];
    const results = await Promise.all(rows.map(async ([label, respond]) => [label, await create(respond)]));
    expect(results).toEqual(rows.map(([label, , expected]) => [label, { ok: false, refusal: expected }]));
    // No answer at all: status 0.
    const unreachable: FetchFn = () => Promise.reject(new TypeError("Failed to fetch"));
    const throwing: FetchFn = () => {
      throw new TypeError("Failed to fetch");
    };
    for (const fetchFn of [unreachable, throwing]) {
      await expect(createUpload(JOB, { fetch: fetchFn, signal: anySignal() })).resolves.toEqual({ ok: false, refusal: refusal(0, FIXED) });
    }
  });
});

describe("sending an upload", () => {
  it("runs uploadParts once with the file as the blob, the file's size, and the create's part size and limit", async () => {
    await expect(sendUpload(CREATED, JOB, hooksFor(), NONE_DONE, NONE_UNREPORTED)).resolves.toEqual({ kind: "uploaded" });
    const { upload: { done, unreported, ...upload } } = onlyRun();
    expect(upload).toStrictEqual({ assetId: ASSET, blob: FILE, sizeBytes: SIZE, partSize: CREATED.partSize, maxParts: CREATED.maxParts });
    expect(upload.blob).toBe(FILE);
    expect([done, unreported]).toEqual([[], []]);
  });

  it("hands the uploader complete's fields: the trim for a trimmed take's job, and none at all for a file or a take sent whole (T11)", async () => {
    await sendUpload(CREATED, TRIMMED, hooksFor(), NONE_DONE, NONE_UNREPORTED);
    const run = onlyRun();
    expect(run.completeFields).toStrictEqual({ trim: TRIM });
    expect(run.completeFields?.trim).toBe(TRIM);
    // A Retry runs the kept job again (uploads-controller.ts's restart), so its run gets the same fields.
    uploads.mockClear();
    await sendUpload(CREATED, TRIMMED, hooksFor(), NONE_DONE, NONE_UNREPORTED);
    expect(onlyRun().completeFields).toStrictEqual({ trim: TRIM });
    // A file's job, and a take sent whole, which startTake gives no trim key: no completeFields, so complete's body is today's.
    for (const job of [JOB, WHOLE_TAKE]) {
      uploads.mockClear();
      await sendUpload(CREATED, job, hooksFor(), NONE_DONE, NONE_UNREPORTED);
      expect([job.source, Object.hasOwn(onlyRun(), "completeFields")]).toEqual([job.source, false]);
    }
  });

  it("sends the parts the server already holds as done", async () => {
    // A Retry carries on: the parts its stop left go to uploadParts as they are, so none is sent again.
    const held: readonly PartRecord[] = Object.freeze([Object.freeze({ partNumber: 1, etag: "0a1b2c3d", size: SIZE })]);
    await sendUpload(CREATED, JOB, hooksFor(), held, NONE_UNREPORTED);
    expect(onlyRun().upload.done).toBe(held);
    // A new upload's empty list goes as it is too.
    uploads.mockClear();
    await sendUpload(CREATED, JOB, hooksFor(), NONE_DONE, NONE_UNREPORTED);
    expect(onlyRun().upload.done).toBe(NONE_DONE);
  });

  it("gives the uploader the parts and complete paths, each with its trailing slash", async () => {
    await sendUpload(CREATED, JOB, hooksFor(), NONE_DONE, NONE_UNREPORTED);
    const { routes } = onlyRun();
    expect([routes.partsUrl(ASSET), routes.completeUrl(ASSET)]).toEqual([
      `/api/media/uploads/${ASSET}/parts/`, `/api/media/uploads/${ASSET}/complete/`,
    ]);
    // Built from the id the uploader asks for.
    expect([routes.partsUrl(OTHER_ASSET), routes.completeUrl(OTHER_ASSET)]).toEqual([
      `/api/media/uploads/${OTHER_ASSET}/parts/`, `/api/media/uploads/${OTHER_ASSET}/complete/`,
    ]);
  });

  it("builds the uploader's env from the hooks and the browser", async () => {
    const hooks = hooksFor();
    await sendUpload(CREATED, JOB, hooks, NONE_DONE, NONE_UNREPORTED);
    const { env, signal } = onlyRun();
    expect([env.fetchFn === hooks.fetch, env.locks === hooks.locks, signal === hooks.signal]).toEqual([true, true, true]);
    // The PUT is xhrPutPart's, on a new XMLHttpRequest for each part.
    expect(puts).toHaveBeenCalledTimes(1);
    expect(env.putPart).toBe(puts.mock.results[0].value);
    class StubXhr {}
    const original = Object.getOwnPropertyDescriptor(globalThis, "XMLHttpRequest");
    Object.defineProperty(globalThis, "XMLHttpRequest", { configurable: true, writable: true, value: StubXhr });
    try {
      const createXhr = puts.mock.calls[0][0];
      const [first, second] = [createXhr(), createXhr()];
      expect([first instanceof StubXhr, second instanceof StubXhr, first === second]).toEqual([true, true, false]);
    } finally {
      if (original === undefined) delete (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
      else Object.defineProperty(globalThis, "XMLHttpRequest", original);
    }
    // The timers, the clock and random are the browser's own, looked up when called.
    jest.useFakeTimers({ now: T });
    const random = jest.spyOn(Math, "random").mockReturnValue(0.25);
    try {
      const fired = jest.fn();
      env.timers.setTimer(() => fired("kept"), 1000);
      const dropped = env.timers.setTimer(() => fired("dropped"), 2000);
      env.timers.clearTimer(dropped);
      expect(jest.getTimerCount()).toBe(1);
      // Each timer waits the time it is given, no less and no more: 3.1's stall and call limits and
      // its pauses before a retry all rest on it.
      jest.advanceTimersByTime(999);
      expect(fired).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(fired.mock.calls).toEqual([["kept"]]);
      jest.advanceTimersByTime(4000);
      expect(fired.mock.calls).toEqual([["kept"]]);
      expect([env.now(), env.random()]).toEqual([T + 5000, 0.25]);
    } finally {
      random.mockRestore();
      jest.useRealTimers();
    }
    // A browser with no Web Locks runs without one.
    uploads.mockClear();
    const bare = hooksFor(null);
    await sendUpload(CREATED, JOB, bare, NONE_DONE, NONE_UNREPORTED);
    expect(onlyRun().env.locks).toBeNull();
  });

  it("passes on only uploadedBytes from each progress report", async () => {
    const hooks = hooksFor();
    await sendUpload(CREATED, JOB, hooks, NONE_DONE, NONE_UNREPORTED);
    const { onProgress } = onlyRun();
    onProgress?.({ uploadedBytes: 1500, confirmedBytes: 1000, sizeBytes: SIZE });
    onProgress?.({ uploadedBytes: 1200, confirmedBytes: 1000, sizeBytes: SIZE });
    expect(jest.mocked(hooks.onProgress).mock.calls).toEqual([[1500], [1200]]);
  });

  it("maps each end to an outcome", async () => {
    const done: readonly PartRecord[] = Object.freeze([Object.freeze({ partNumber: 1, etag: "0a1b2c3d", size: 1000 })]);
    const unreported: readonly PartRecord[] = Object.freeze([Object.freeze({ partNumber: 2, etag: "4e5f6a7b", size: 1000 })]);
    const stopped = (reason: Extract<UploadOutcome, { kind: "stopped" }>["reason"], more: Partial<Extract<UploadOutcome, { kind: "stopped" }>> = {}): UploadOutcome =>
      ({ kind: "stopped", reason, done, unreported, retryAfterMs: null, rejectReason: null, httpStatus: null, ...more });
    const refused = (outcome: UploadOutcome): RunOutcome => {
      if (outcome.kind !== "stopped") throw new Error("a refusal row needs a stopped outcome");
      return { kind: "refused", reason: outcome.reason, rejectReason: outcome.rejectReason, httpStatus: outcome.httpStatus, done };
    };
    const refusals: readonly UploadOutcome[] = [
      stopped("forbidden", { httpStatus: 403 }), stopped("not_found", { httpStatus: 404 }), stopped("replaced", { httpStatus: 409 }),
      stopped("expired", { httpStatus: 409 }), stopped("wrong_state", { httpStatus: 409 }), stopped("rejected", { httpStatus: 409, rejectReason: "too_long" }),
      stopped("rejected", { httpStatus: 200, rejectReason: null }), stopped("upload_gone", { httpStatus: 409 }),
      stopped("storage_refused", { httpStatus: 503 }), stopped("etag_missing", { httpStatus: 200 }), stopped("unexpected"),
    ];
    const rows: ReadonlyArray<readonly [outcome: UploadOutcome, expected: RunOutcome]> = [
      ...(["uploaded", "processing", "ready", "failed", "quarantined"] as const)
        .map((status) => [{ kind: "completed", status }, { kind: "uploaded" }] as const),
      [{ kind: "aborted", done, unreported }, { kind: "canceled", done, unreported }],
      [{ kind: "busy" }, { kind: "stopped", why: "locked", reason: null, retryAfterMs: null, done: [] }],
      [stopped("signed_out", { httpStatus: 401 }), { kind: "stopped", why: "signed_out", reason: "signed_out", retryAfterMs: null, done, unreported }],
      [stopped("offline"), { kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done, unreported }],
      [stopped("server_error", { httpStatus: 503 }), { kind: "stopped", why: "network", reason: "server_error", retryAfterMs: null, done, unreported }],
      [stopped("rate_limited", { httpStatus: 429, retryAfterMs: 120_000 }),
        { kind: "stopped", why: "network", reason: "rate_limited", retryAfterMs: 120_000, done, unreported }],
      // A refusal carries no unreported: neither Retry nor a resume carries it on.
      ...refusals.map((outcome) => [outcome, refused(outcome)] as const),
    ];
    const results: Array<readonly [UploadOutcome, RunOutcome]> = [];
    for (const [outcome] of rows) {
      uploads.mockResolvedValueOnce(outcome);
      results.push([outcome, await sendUpload(CREATED, JOB, hooksFor(), NONE_DONE, NONE_UNREPORTED)]);
    }
    expect(results).toEqual(rows);
    // done is 3.1's own list, passed on.
    uploads.mockResolvedValueOnce({ kind: "aborted", done, unreported });
    const canceled = await sendUpload(CREATED, JOB, hooksFor(), NONE_DONE, NONE_UNREPORTED);
    expect(canceled.kind === "canceled" && canceled.done).toBe(done);
    // A rejection, which only bad arguments give, is let through for the controller to map.
    const fault = new TypeError("upload.blob must be a Blob of upload.sizeBytes bytes");
    uploads.mockRejectedValueOnce(fault);
    await expect(sendUpload(CREATED, JOB, hooksFor(), NONE_DONE, NONE_UNREPORTED)).rejects.toBe(fault);
  });

  it("(f) The layers: run-upload hands uploadParts the unreported parts, and hands back a stop's and an abort's", async () => {
    // A Retry or a resume: the parts S3 holds that no call reported go to uploadParts as they are, so none is sent again.
    const done: readonly PartRecord[] = Object.freeze([Object.freeze({ partNumber: 1, etag: "0a1b2c3d", size: 1000 })]);
    const unreported: readonly PartRecord[] = Object.freeze([Object.freeze({ partNumber: 2, etag: "4e5f6a7b", size: 1000 })]);
    await sendUpload(CREATED, JOB, hooksFor(), done, unreported);
    expect([onlyRun().upload.done === done, onlyRun().upload.unreported === unreported]).toEqual([true, true]);
    // 3.1's own list comes back on each stop Retry carries on and on an abort, which a pause turns into a stop.
    const ends: readonly UploadOutcome[] = [
      { kind: "stopped", reason: "offline", done, unreported, retryAfterMs: null, rejectReason: null, httpStatus: null },
      { kind: "stopped", reason: "signed_out", done, unreported, retryAfterMs: null, rejectReason: null, httpStatus: 401 },
      { kind: "aborted", done, unreported },
    ];
    for (const end of ends) {
      uploads.mockResolvedValueOnce(end);
      const outcome = await sendUpload(CREATED, JOB, hooksFor(), done, unreported);
      expect([end.kind, outcome.kind !== "uploaded" && outcome.kind !== "refused" && outcome.unreported === unreported]).toEqual([end.kind, true]);
    }
    // A refusal, which nothing carries on, has none.
    uploads.mockResolvedValueOnce({ kind: "stopped", reason: "replaced", done, unreported, retryAfterMs: null, rejectReason: null, httpStatus: 409 });
    expect(Object.keys(await sendUpload(CREATED, JOB, hooksFor(), done, unreported)).sort()).toEqual(["done", "httpStatus", "kind", "reason", "rejectReason"]);
  });
});
