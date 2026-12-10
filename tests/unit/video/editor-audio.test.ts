// Asking PTb's audio route for a short-lived URL of the video's full-length copy's M4A, and checking
// the answer (plan task PTc). The module takes fetch as an argument, so these tests hand it stand-ins
// that write down each call and answer with Node's own Response objects; the main one throws when
// called on an object, as the window's fetch does (caption-requests.test.ts:29-30). The time limit
// is a setTimeout, so its tests run on Jest's fake timers, with editor-session.test.ts's helpers
// copied in, since that file exports none. No URL here holds a real signature.
import { isUuid } from "@/lib/media/keys";
import type { FetchFn } from "@/lib/media/upload-answers";
import * as editorAudio from "@/lib/video/editor-audio";
import { editorAudioPath, readEditorAudio, requestEditorAudio, type EditorAudioResult } from "@/lib/video/editor-audio";

const ASSET_ID = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const AUDIO_PATH = "/api/media/assets/3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607/editor/audio/";
const ANSWER = Object.freeze({ url: "https://media.example/audio.m4a?token=t", expiresAt: "2026-12-09T18:10:00.000Z" });

type FetchCall = readonly [url: string, init: RequestInit];

/** A stand-in for fetch that writes down each call and answers with a fresh response; called on an object, it throws, as the window's fetch does. */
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

/** Checks one call to fetch: the audio path, the request's settings and this very signal. */
function expectAudioRequest([url, init]: readonly [unknown, RequestInit?], signal: AbortSignal): void {
  const { signal: sent, ...settings } = init ?? {};
  expect(url).toBe(AUDIO_PATH);
  expect(settings).toStrictEqual({ method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error" });
  // Compared in a boolean: two signals look alike to toEqual, and Jest's diff can't print Node's signals.
  expect(sent === signal).toBe(true);
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe("editorAudioPath", () => {
  it("builds the audio path with the trailing slash, for a canonical lowercase UUID only", () => {
    expect(editorAudioPath(ASSET_ID)).toBe(AUDIO_PATH);
    const refused = [ASSET_ID.toUpperCase(), `${ASSET_ID}/`, "", "..", "a b", "intro-course-lesson-1"];
    refused.forEach((id) => expect(() => editorAudioPath(id)).toThrow(TypeError));
    const throws = (id: string): boolean => {
      try {
        editorAudioPath(id);
        return false;
      } catch {
        return true;
      }
    };
    const ids = [ASSET_ID, ...refused];
    expect(ids.map((id) => [id, throws(id)])).toEqual(ids.map((id) => [id, !isUuid(id)]));
  });
});

describe("readEditorAudio", () => {
  const withUrl = (url: unknown): unknown => ({ ...ANSWER, url });
  const withExpiry = (expiresAt: unknown): unknown => ({ ...ANSWER, expiresAt });
  // Each row: what is wrong, and the body. A URL of 8,193 characters is named, not printed.
  const REFUSED: ReadonlyArray<readonly [what: string, body: unknown]> = [
    ["an http URL", withUrl("http://media.example/a.m4a")],
    ["a user and a password", withUrl("https://user:pw@media.example/a")],
    ["a user", withUrl("https://user@media.example/a")],
    ["a password with no user", withUrl("https://:pw@media.example/a")],
    ["a path alone", withUrl("/audio.m4a")],
    ["a URL with no scheme", withUrl("//media.example/a")],
    ["an ftp URL", withUrl("ftp://media.example/a")],
    ["a fragment", withUrl("https://media.example/a#t=5")],
    ["a bare trailing #", withUrl("https://media.example/a#")],
    ["a space", withUrl("https://media.example/a b")],
    ["a newline", withUrl("https://media.example/a\n")],
    ["a character past ASCII", withUrl(`https://media.example/${String.fromCharCode(0xe9)}`)],
    ["a URL of 8,193 characters", withUrl(`https://${"a".repeat(8185)}`)],
    ["an empty URL", withUrl("")],
    ["a number for the URL", withUrl(7)],
    ["null for the URL", withUrl(null)],
    ["no URL", { expiresAt: ANSWER.expiresAt }],
    ["an expiry without milliseconds", withExpiry("2026-12-09T18:10:00Z")],
    ["an expiry on 30 February", withExpiry("2026-02-30T18:10:00.000Z")],
    ["an expiry in words", withExpiry("soon")],
    ["a number for the expiry", withExpiry(0)],
    ["null for the expiry", withExpiry(null)],
    ["no expiry", { url: ANSWER.url }],
    ["a third key", { ...ANSWER, ttl: 600 }],
    ["a URL that throws when read", { expiresAt: ANSWER.expiresAt, get url(): string { throw new Error("unreadable"); } }],
    ["a body of null", null],
    ["a body that is a string", "x"],
    ["a body that is a list", []],
    ["a body that is a number", 7],
  ];

  it.each(REFUSED)("refuses an answer whose URL is not a plain https URL, or whose expiry or keys are not the route's (%s)", (_what, body) => {
    expect(readEditorAudio(body)).toBeNull();
  });

  it("takes a URL of exactly 8,192 characters", () => {
    const url = `https://media.example/${"a".repeat(8170)}`;
    expect(url).toHaveLength(8192);
    expect(readEditorAudio({ ...ANSWER, url })).toEqual({ ...ANSWER, url });
  });
});

describe("requestEditorAudio", () => {
  it("asks the route once: GET, never from a cache, with the cookie, never following a redirect, on the caller's signal, calling fetch bare", async () => {
    const { fetchFn, calls } = answering(() => Response.json(ANSWER));
    const { signal } = new AbortController();
    await expect(requestEditorAudio(ASSET_ID, signal, fetchFn)).resolves.toEqual({ kind: "ok", audio: ANSWER });
    expect(calls).toHaveLength(1);
    expectAudioRequest(calls[0], signal);
  });

  it("a 2xx holding exactly a URL and its expiry gives ok with a frozen copy", async () => {
    const parsed = { ...ANSWER };
    const fetchFn: FetchFn = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(parsed) } as unknown as Response);
    const result = await requestEditorAudio(ASSET_ID, anySignal(), fetchFn);
    expect(result).toEqual({ kind: "ok", audio: ANSWER });
    const audio = result.kind === "ok" ? result.audio : null;
    expect([audio === parsed, Object.isFrozen(audio), Object.isFrozen(parsed)]).toEqual([false, true, false]);
    const read = readEditorAudio(parsed);
    expect([read === parsed, Object.isFrozen(read)]).toEqual([false, true]);
  });

  it("any other status gives refused with that status", async () => {
    const statuses = [400, 401, 403, 404, 409, 429, 500, 503];
    const results = await Promise.all(statuses.map((status) =>
      requestEditorAudio(ASSET_ID, anySignal(), answering(() => Response.json({ error: "Refused." }, { status })).fetchFn)));
    expect(results).toEqual(statuses.map((status) => ({ kind: "refused", status })));
  });

  it("never throws: a network error, a redirect, an abort, a body that is not JSON or not an answer, and an id the path refuses all give failed", async () => {
    // The browser's fetch on a redirect, told redirect: "error", rejects with a TypeError.
    const fetches: readonly FetchFn[] = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => {
        throw new TypeError("fetch is not a function");
      },
      () => Promise.reject(new DOMException("This operation was aborted", "AbortError")),
      answering(() => new Response("not json", { headers: { "Content-Type": "application/json" } })).fetchFn,
      answering(() => Response.json({ url: ANSWER.url })).fetchFn,
    ];
    const results = await Promise.all(fetches.map((fetchFn) => requestEditorAudio(ASSET_ID, anySignal(), fetchFn)));
    expect(results).toEqual(fetches.map(() => ({ kind: "failed" })));
    expect(results.map((result) => Object.isFrozen(result))).toEqual(fetches.map(() => true));
    const { fetchFn, calls } = answering(() => Response.json(ANSWER));
    await expect(requestEditorAudio("not-an-id", anySignal(), fetchFn)).resolves.toEqual({ kind: "failed" });
    expect(calls).toEqual([]);
  });
});

// editor-session.test.ts:264-322, copied (that file exports none of its helpers) and typed for
// EditorAudioResult.

/**
 * A stand-in for fetch that never answers. Like the browser's fetch, it rejects with the signal's
 * reason once the signal aborts, at once if it already has. It writes down each call.
 */
function unanswered(): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push([url, init]);
    return new Promise<Response>((_resolve, reject) => {
      if (init.signal?.aborted) reject(init.signal.reason);
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
  };
  return { fetchFn, calls };
}

/**
 * A stand-in for fetch whose answer comes at once but whose body never ends, as on a connection
 * held partway through. Like the browser's, the body fails with the signal's reason once it aborts.
 */
const stalledBody: FetchFn = (_url, init) => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
  start(stream) {
    stream.enqueue(new TextEncoder().encode('{"url":'));
    init.signal?.addEventListener("abort", () => stream.error(init.signal?.reason));
  },
})));

/** A stand-in for fetch that holds its one request until the test answers it. */
function answerLater(): { readonly fetchFn: FetchFn; readonly answer: (response: Response) => void } {
  let answer: (response: Response) => void = () => undefined;
  const fetchFn: FetchFn = () => new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { fetchFn, answer: (response) => answer(response) };
}

/**
 * Reads the request's result without waiting for it: undefined while it is out. A rejection is
 * kept as { threw }, so a request that throws, which it promises never to do, fails the test
 * instead of slipping by.
 */
function resultOf(request: Promise<EditorAudioResult>): () => unknown {
  let result: unknown;
  void request.then(
    (settled) => {
      result = settled;
    },
    (error: unknown) => {
      result = { threw: error };
    },
  );
  return () => result;
}

/** Lets every promise callback run, on Jest's fake timers, without moving their clock. */
const settle = (): Promise<void> => jest.advanceTimersByTimeAsync(0);

/** Takes AbortSignal.any and AbortSignal.timeout away, as Safari 15 lacks both, and returns what puts them back. */
function withoutNewerAbortSignals(): () => void {
  const saved = (["any", "timeout"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(AbortSignal, name)] as const);
  saved.forEach(([name]) => Reflect.deleteProperty(AbortSignal, name));
  return () => saved.forEach(([name, descriptor]) => descriptor && Object.defineProperty(AbortSignal, name, descriptor));
}

const SECOND = 1000;
// Any limit will do: the caller picks it (editor-session.test.ts:326).
const LIMIT_MS = 5 * SECOND;

/** No answer, and an answer whose body never ends, each end as failed when the limit passes, on a signal of the request's own. */
async function endsAtTheLimit(): Promise<void> {
  const { fetchFn, calls } = unanswered();
  const caller = new AbortController();
  const result = resultOf(requestEditorAudio(ASSET_ID, caller.signal, fetchFn, LIMIT_MS));
  await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
  expect(result()).toBeUndefined();
  await jest.advanceTimersByTimeAsync(1);
  expect(result()).toEqual({ kind: "failed" });
  expect(jest.getTimerCount()).toBe(0);
  const [[url, { signal: sent, ...settings }]] = calls;
  expect(url).toBe(AUDIO_PATH);
  expect(settings).toStrictEqual({ method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error" });
  expect([sent === caller.signal, sent?.aborted, caller.signal.aborted]).toEqual([false, true, false]);
  const stalled = resultOf(requestEditorAudio(ASSET_ID, caller.signal, stalledBody, LIMIT_MS));
  await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
  expect(stalled()).toBeUndefined();
  await jest.advanceTimersByTimeAsync(1);
  expect(stalled()).toEqual({ kind: "failed" });
  expect(jest.getTimerCount()).toBe(0);
}

/** An answer, and a refusal, answered in time: each leaves no timer and takes its listener off the caller's signal. */
async function releasedInTime(): Promise<void> {
  const answers: ReadonlyArray<readonly [response: Response, result: EditorAudioResult]> = [
    [Response.json(ANSWER), { kind: "ok", audio: ANSWER }],
    [Response.json({ error: "Not found." }, { status: 404 }), { kind: "refused", status: 404 }],
  ];
  for (const [response, result] of answers) {
    const { fetchFn, answer } = answerLater();
    const caller = new AbortController();
    const added = jest.spyOn(caller.signal, "addEventListener");
    const removed = jest.spyOn(caller.signal, "removeEventListener");
    const request = requestEditorAudio(ASSET_ID, caller.signal, fetchFn, LIMIT_MS);
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
    answer(response);
    await expect(request).resolves.toEqual(result);
    expect(jest.getTimerCount()).toBe(0);
    expect(added.mock.calls).toStrictEqual([["abort", expect.any(Function)]]);
    expect(removed.mock.calls).toStrictEqual([["abort", added.mock.calls[0][1]]]);
  }
}

/** The caller's abort, later or already done, ends the request and clears its timer. */
async function endsAtTheCallersAbort(): Promise<void> {
  const { fetchFn, calls } = unanswered();
  const caller = new AbortController();
  const result = resultOf(requestEditorAudio(ASSET_ID, caller.signal, fetchFn, LIMIT_MS));
  await jest.advanceTimersByTimeAsync(SECOND);
  expect([result(), jest.getTimerCount()]).toEqual([undefined, 1]);
  caller.abort();
  await jest.advanceTimersByTimeAsync(SECOND);
  expect(result()).toEqual({ kind: "failed" });
  expect(calls[0][1].signal?.aborted).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
  const late = unanswered();
  const lateResult = resultOf(requestEditorAudio(ASSET_ID, caller.signal, late.fetchFn, LIMIT_MS));
  await settle();
  expect(lateResult()).toEqual({ kind: "failed" });
  expect(jest.getTimerCount()).toBe(0);
}

/** The limit and the caller's abort each still end it with AbortSignal.any and AbortSignal.timeout gone. */
async function worksOnSafari15(): Promise<void> {
  const restore = withoutNewerAbortSignals();
  try {
    expect(["any", "timeout"].filter((name) => name in AbortSignal)).toEqual([]);
    const limited = unanswered();
    const byLimit = resultOf(requestEditorAudio(ASSET_ID, anySignal(), limited.fetchFn, LIMIT_MS));
    await jest.advanceTimersByTimeAsync(LIMIT_MS);
    expect(byLimit()).toEqual({ kind: "failed" });
    const caller = new AbortController();
    const aborted = unanswered();
    const byCaller = resultOf(requestEditorAudio(ASSET_ID, caller.signal, aborted.fetchFn, LIMIT_MS));
    await settle();
    expect(byCaller()).toBeUndefined();
    caller.abort();
    await settle();
    expect(byCaller()).toEqual({ kind: "failed" });
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    restore();
  }
  expect([typeof AbortSignal.any, typeof AbortSignal.timeout]).toEqual(["function", "function"]);
}

describe("requestEditorAudio with a time limit", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("with a time limit, a request not settled in time is aborted and gives failed, and the limit is undone once the request settles", async () => {
    await endsAtTheLimit();
    await releasedInTime();
    await endsAtTheCallersAbort();
    await worksOnSafari15();
  });
});

describe("the module", () => {
  it("logs nothing and exports only its three functions", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => jest.spyOn(console, name).mockImplementation(() => undefined));
    const results = await Promise.all([
      requestEditorAudio(ASSET_ID, anySignal(), answering(() => Response.json(ANSWER)).fetchFn),
      requestEditorAudio(ASSET_ID, anySignal(), answering(() => Response.json({ error: "Gone." }, { status: 404 })).fetchFn),
      requestEditorAudio(ASSET_ID, anySignal(), () => Promise.reject(new TypeError("Failed to fetch"))),
    ]);
    expect(results.map(({ kind }) => kind)).toEqual(["ok", "refused", "failed"]);
    expect(spies.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
    expect(Object.keys(editorAudio).sort()).toEqual(["editorAudioPath", "readEditorAudio", "requestEditorAudio"]);
  });
});
