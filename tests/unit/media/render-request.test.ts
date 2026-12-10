// The client for the renders route (plan task 3.2d2, which folds in E1's client piece E1c-1 without its 202
// row; E2a): POST /api/media/assets/<assetId>/renders/ with {}, a failed video's Try again, or { kept }, an
// edit's kept parts, with the editor's state beside them when it sends one (PTb). renderAnswerOf reads every answer into an outcome, by its status and the body's own
// fields only, and requestRender makes the one call and never throws. fetch is a stand-in here; the route's own answers,
// built with the server's helpers, are read in render-request-contract.test.ts.
import { renderAnswerOf, requestRender, type EditRequestBody, type RenderOutcome, type RenderRefusal } from "@/lib/media/render-request";
import type { FetchFn } from "@/lib/media/upload-answers";
import { E1_STATE } from "../video/fixtures/editor-frames";

const PATH = "/api/media/assets/3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607/renders/";
const STARTED: RenderOutcome = { kind: "started" };
const FAILED: RenderOutcome = { kind: "failed" };
const OFFLINE: RenderOutcome = { kind: "offline" };
const ABORTED: RenderOutcome = { kind: "aborted" };
const refused = (reason: RenderRefusal, httpStatus: number): RenderOutcome => ({ kind: "refused", reason, httpStatus });
const ERROR = { error: "Refused." };

/** A signal no one aborts. */
const open = (): AbortSignal => new AbortController().signal;
/** A fetch that answers every call with the response. */
const answering = (response: Response): FetchFn => async () => response;

// Every answer the route, its gates or the app in front of it can give, with what it means to the client.
const ANSWERS: ReadonlyArray<readonly [label: string, status: number, body: unknown, retryAfter: string | null, outcome: RenderOutcome]> = [
  ["200 processing", 200, { status: "processing" }, null, STARTED],
  ["200 failed, its message dropped", 200, { status: "failed", error: "The video couldn't be sent for processing. Try again." }, null, FAILED],
  ["200 with another status", 200, { status: "ready" }, null, refused("unexpected", 200)],
  ["200 {}", 200, {}, null, refused("unexpected", 200)],
  ["200 with no body", 200, undefined, null, refused("unexpected", 200)],
  ["201", 201, { status: "processing" }, null, refused("unexpected", 201)],
  ["202, which the route never sends", 202, { status: "processing" }, null, refused("unexpected", 202)],
  ["204", 204, undefined, null, refused("unexpected", 204)],
  ["400", 400, ERROR, null, refused("invalid", 400)],
  ["401", 401, { error: "Unauthorized" }, null, refused("signed_out", 401)],
  ["403", 403, { error: "Forbidden" }, null, refused("forbidden", 403)],
  ["404", 404, { error: "No such video." }, null, refused("not_found", 404)],
  ["409 render_in_progress", 409, { ...ERROR, code: "render_in_progress" }, null, refused("render_in_progress", 409)],
  ["409 not_pending", 409, { ...ERROR, code: "not_pending" }, null, refused("not_pending", 409)],
  ["409 edit_not_available", 409, { ...ERROR, code: "edit_not_available" }, null, refused("edit_not_available", 409)],
  ["409 not_retryable", 409, { ...ERROR, code: "not_retryable" }, null, refused("not_retryable", 409)],
  ["409 with another code", 409, { ...ERROR, code: "live" }, null, refused("unexpected", 409)],
  ["409 with no code", 409, ERROR, null, refused("unexpected", 409)],
  ["413", 413, ERROR, null, refused("too_large", 413)],
  ["429 with a wait", 429, ERROR, "42", { kind: "rate_limited", retryAfterMs: 42_000 }],
  ["429 with no wait", 429, ERROR, null, { kind: "rate_limited", retryAfterMs: null }],
  ["429 with the daily limit's code and its wait", 429, { ...ERROR, code: "version_limit" }, "7201", { kind: "version_limit", retryAfterMs: 7_201_000 }],
  ["429 with the daily limit's code and no wait", 429, { ...ERROR, code: "version_limit" }, null, { kind: "version_limit", retryAfterMs: null }],
  ["429 with a 409's code", 429, { ...ERROR, code: "render_in_progress" }, "5", { kind: "rate_limited", retryAfterMs: 5000 }],
  ["409 with the daily limit's code, read only from a 429", 409, { ...ERROR, code: "version_limit" }, null, refused("unexpected", 409)],
  ["400 with the daily limit's code", 400, { ...ERROR, code: "version_limit" }, null, refused("invalid", 400)],
  ["503", 503, { error: "Lecture video is switched off." }, null, refused("off", 503)],
  ["302", 302, undefined, null, refused("unexpected", 302)],
  ["405", 405, undefined, null, refused("unexpected", 405)],
  ["500", 500, ERROR, null, refused("unexpected", 500)],
  ["500 with a 409's code, read only from a 409", 500, { ...ERROR, code: "not_pending" }, null, refused("unexpected", 500)],
  ["502", 502, ERROR, null, refused("unexpected", 502)],
];

describe("the renders route's answers", () => {
  it.each(ANSWERS)("reads %s", (_label, status, body, retryAfter, outcome) => {
    expect(renderAnswerOf(status, body, retryAfter)).toEqual(outcome);
  });

  it("reads the status and the code from the body's own fields only", () => {
    // A prototype's field, a body that isn't a plain object, and a value that isn't the field's string find nothing.
    // "constructor" and "toString" name Object's own members, so a lookup by key would find them.
    const notStarted: readonly unknown[] = [
      Object.create({ status: "processing" }), ["processing"], "processing", null, { status: "constructor" }, { status: ["processing"] },
    ];
    for (const body of notStarted) expect([body, renderAnswerOf(200, body, null)]).toEqual([body, refused("unexpected", 200)]);
    const noCode: readonly unknown[] = [
      Object.create({ code: "not_pending" }), ["not_pending"], "not_pending", null, { code: "constructor" }, { code: "toString" }, { code: ["not_pending"] },
    ];
    for (const body of noCode) expect([body, renderAnswerOf(409, body, null)]).toEqual([body, refused("unexpected", 409)]);
    // A frozen answer reads as any other.
    expect(renderAnswerOf(409, Object.freeze({ code: "not_retryable" }), null)).toEqual(refused("not_retryable", 409));
    // The daily limit's code too: a 429 is version_limit only by its body's own field.
    const noLimitCode: readonly unknown[] = [
      Object.create({ code: "version_limit" }), ["version_limit"], "version_limit", null, { code: ["version_limit"] },
    ];
    for (const body of noLimitCode) expect([body, renderAnswerOf(429, body, "9")]).toEqual([body, { kind: "rate_limited", retryAfterMs: 9000 }]);
  });

  it("reads Retry-After in whole seconds only", () => {
    expect([renderAnswerOf(429, ERROR, "5"), renderAnswerOf(429, ERROR, "0")]).toEqual([
      { kind: "rate_limited", retryAfterMs: 5000 }, { kind: "rate_limited", retryAfterMs: 0 },
    ]);
    // A fraction, a date, nothing, a sign, a space or more than nine digits falls back to no wait.
    for (const header of ["1.5", "Wed, 21 Oct 2026 07:28:00 GMT", "", "-5", " 5", "1234567890", null]) {
      expect([header, renderAnswerOf(429, ERROR, header)]).toEqual([header, { kind: "rate_limited", retryAfterMs: null }]);
    }
    // Only a 429 reads it.
    expect(renderAnswerOf(503, ERROR, "5")).toEqual(refused("off", 503));
  });
});

describe("asking the renders route to try again", () => {
  it("sends one POST with {} as JSON and the player's options, calling fetch as a plain function", async () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit; readonly self: unknown }> = [];
    // As the window's fetch does, it would throw when called on any other object.
    const fetchFn = function (this: unknown, url: string, init: RequestInit): Promise<Response> {
      calls.push({ url, init, self: this });
      return Promise.resolve(Response.json({ status: "processing" }));
    };
    const signal = open();
    await expect(requestRender(PATH, {}, signal, fetchFn)).resolves.toEqual(STARTED);
    expect(calls).toEqual([{
      url: PATH,
      self: undefined,
      init: {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", cache: "no-store", credentials: "same-origin", redirect: "error", signal,
      },
    }]);
    expect(calls[0].init.signal).toBe(signal);
  });

  it("sends an edit's kept parts as the body it is given", async () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
    const fetchFn: FetchFn = async (url, init) => {
      calls.push({ url, init });
      return Response.json({ status: "processing" });
    };
    const signal = open();
    const kept = [{ startMs: 0, endMs: 61_500 }, { startMs: 120_000, endMs: 180_250 }];
    await expect(requestRender(PATH, { kept }, signal, fetchFn)).resolves.toEqual(STARTED);
    expect(calls).toEqual([{
      url: PATH,
      init: {
        method: "POST", headers: { "Content-Type": "application/json" }, body: '{"kept":[{"startMs":0,"endMs":61500},{"startMs":120000,"endMs":180250}]}',
        cache: "no-store", credentials: "same-origin", redirect: "error", signal,
      },
    }]);
  });

  it("RQ1 sends an edit's kept parts and the editor's state as the body it is given", async () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
    const fetchFn: FetchFn = async (url, init) => {
      calls.push({ url, init });
      return Response.json({ status: "processing" });
    };
    const signal = open();
    const kept = [{ startMs: 0, endMs: 61_500 }, { startMs: 120_000, endMs: 180_250 }];
    // Types only (checked by tsc; Jest transpiles without type checks): without EditRequestBody's editor
    // field, tsc fails both this line (TS2353) and the call below (TS2322: through EmptyRequestBody's
    // index signature, the union types editor as never).
    const body: EditRequestBody = { kept, editor: E1_STATE };
    await expect(requestRender(PATH, { kept, editor: E1_STATE }, signal, fetchFn)).resolves.toEqual(STARTED);
    expect(calls).toEqual([{
      url: PATH,
      init: {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        cache: "no-store", credentials: "same-origin", redirect: "error", signal,
      },
    }]);
  });

  it("reads the daily limit's 429 through the call", async () => {
    const limit = Response.json({ error: "x", code: "version_limit" }, { status: 429, headers: { "Retry-After": "7200" } });
    await expect(requestRender(PATH, {}, open(), answering(limit))).resolves.toEqual({ kind: "version_limit", retryAfterMs: 7_200_000 });
  });

  it("reads the answer it gets, its header included", async () => {
    await expect(requestRender(PATH, {}, open(), answering(Response.json({ status: "failed", error: "No." })))).resolves.toEqual(FAILED);
    await expect(requestRender(PATH, {}, open(), answering(Response.json({ ...ERROR, code: "not_pending" }, { status: 409 })))).resolves
      .toEqual(refused("not_pending", 409));
    const limited = Response.json(ERROR, { status: 429, headers: { "Retry-After": "7" } });
    await expect(requestRender(PATH, {}, open(), answering(limited))).resolves.toEqual({ kind: "rate_limited", retryAfterMs: 7000 });
  });

  it("never throws: a rejection is offline, an abort is aborted, and a body that isn't JSON is no body", async () => {
    // A rejected call, as fetch rejects with no network, and a fetch that throws as it is called.
    await expect(requestRender(PATH, {}, open(), () => Promise.reject(new TypeError("Failed to fetch")))).resolves.toEqual(OFFLINE);
    const throwing: FetchFn = () => {
      throw new TypeError("Illegal invocation");
    };
    await expect(requestRender(PATH, {}, open(), throwing)).resolves.toEqual(OFFLINE);
    // An aborted signal: fetch rejects with the abort's reason, which is aborted, never offline.
    const aborted = new AbortController();
    aborted.abort();
    await expect(requestRender(PATH, {}, aborted.signal, (_url, init) => Promise.reject(init.signal?.reason))).resolves.toEqual(ABORTED);
    // An abort while the body is read.
    const reading = new AbortController();
    const cutOff = {
      status: 200,
      headers: new Headers(),
      json: (): Promise<unknown> => {
        reading.abort();
        return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
      },
    } as unknown as Response;
    await expect(requestRender(PATH, {}, reading.signal, answering(cutOff))).resolves.toEqual(ABORTED);
    // A body that isn't JSON is no body: a 409 without its code, and a 200 without its status, are unexpected.
    await expect(requestRender(PATH, {}, open(), answering(new Response("Conflict", { status: 409 })))).resolves.toEqual(refused("unexpected", 409));
    await expect(requestRender(PATH, {}, open(), answering(new Response("<html></html>", { status: 200 })))).resolves.toEqual(refused("unexpected", 200));
    // A 429 reads its wait from its header whatever its body.
    const limited = new Response("Too many requests.", { status: 429, headers: { "Retry-After": "3" } });
    await expect(requestRender(PATH, {}, open(), answering(limited))).resolves.toEqual({ kind: "rate_limited", retryAfterMs: 3000 });
  });

  it("reads no body once the signal has aborted", async () => {
    // The answer came, but the caller gave up before its body was read: the call is over for it.
    const controller = new AbortController();
    const json = jest.fn(async (): Promise<unknown> => ({ status: "processing" }));
    const answered = { status: 200, headers: new Headers(), json } as unknown as Response;
    const fetchFn: FetchFn = async () => {
      controller.abort();
      return answered;
    };
    await expect(requestRender(PATH, {}, controller.signal, fetchFn)).resolves.toEqual(ABORTED);
    expect(json).not.toHaveBeenCalled();
  });
});
