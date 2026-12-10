// Asking for a video's editing session and checking the answer (plan task E2c, decision 19). The
// module takes fetch as an argument, so these tests hand it a stand-in that writes down each call
// and answers with Node's own Response objects, as playback-session.test.ts does. The route's
// answer is built with the server's own link helpers, so the reader's copied rules are pinned to
// them: the playlist's name to lecture-v1's renditions, and the kept list to clips.ts's
// readKeptSpans. The editor's state (PTb) is readEditorState's own answer, not a copy. The token is built by hand, since the token's signing changes beside this part;
// playlistPath still checks its form. The time limit is a setTimeout, so its tests run on Jest's
// fake timers.
import { readKeptSpans, type KeptSpan } from "@/lib/media/clips";
import { readEditorState } from "@/lib/media/editor-state";
import { isUuid } from "@/lib/media/keys";
import { LECTURE_V1_RENDITION_PLAYLISTS } from "@/lib/media/profiles/lecture-v1";
import {
  editorSessionPath, readEditorSession, requestEditorSession, type EditorSession, type EditorSessionResult,
} from "@/lib/player/editor-session";
import type { FetchFn } from "@/lib/player/playback-session";
import { MASTER_PLAYLIST, keyPath, mediaEdit, mediaVersion, playlistPath } from "@/lib/server/media/playback-links";
import { E1_STATE, LIVE_KEPT } from "../video/fixtures/editor-frames";

const ASSET_ID = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const RENDER_ID = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
// Friday 20 November 2026, 12:00:00 UTC: when the route issued the token.
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const EDITOR_PATH = "/api/media/assets/3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607/editor/";
const LOWEST = "master_360p.m3u8";

const base64url = (text: string | Buffer): string => Buffer.from(text).toString("base64url");
const CLAIMS = { v: 1, userId: 7, lessonId: "intro-course-lesson-1", assetId: ASSET_ID, renderId: RENDER_ID, exp: NOW + 600_000 };
const TOKEN = `${base64url(JSON.stringify(CLAIMS))}.${base64url(Buffer.alloc(32, 7))}`;
const SRC = playlistPath(TOKEN, LOWEST);

/** The route's answer. Its kept spans and its editor's state are plain copies, so freezing them is the reader's. */
const ROUTE_ANSWER = Object.freeze({
  src: SRC,
  expiresAt: new Date(NOW + 600_000).toISOString(),
  version: mediaVersion(ASSET_ID),
  edit: mediaEdit(RENDER_ID),
  originalMs: 761_000,
  kept: LIVE_KEPT.map((span) => ({ ...span })),
  editor: JSON.parse(JSON.stringify(E1_STATE)) as unknown,
});

/** What the editor takes from that answer. */
const SESSION: EditorSession = {
  src: SRC, expiresAt: "2026-11-20T12:10:00.000Z", version: ROUTE_ANSWER.version, edit: ROUTE_ANSWER.edit, originalMs: 761_000,
  kept: [{ startMs: 4_000, endMs: 192_000 }, { startMs: 245_000, endMs: 751_000 }], editor: E1_STATE,
};

/** States readEditorState refuses: not an object, a list, another version, a key too many, a level past 20. */
const REFUSED_STATES: readonly unknown[] = [
  null, "state", 7, [], { ...E1_STATE, v: 2 }, { ...E1_STATE, extra: 1 }, { ...E1_STATE, pauses: { ...E1_STATE.pauses, level: 21 } },
];

type Body = Readonly<Record<string, unknown>>;

/** The route's answer with one field set to the value. */
const answerWith = (field: string, value: unknown): Body => ({ ...ROUTE_ANSWER, [field]: value });

/** The route's answer without the field. */
const answerWithout = (field: string): Body => Object.fromEntries(Object.entries(ROUTE_ANSWER).filter(([name]) => name !== field));

/** Each value beside what readEditorSession makes of the answer holding it, so a failure names the value. */
const readEach = (field: string, values: readonly unknown[]): readonly unknown[] =>
  values.map((value) => [value, readEditorSession(answerWith(field, value))]);

/** What readEach gives when every value is refused. */
const allRefused = (values: readonly unknown[]): readonly unknown[] => values.map((value) => [value, null]);

type FetchCall = readonly [url: string, init: RequestInit];

/** A stand-in for fetch that writes down each call and answers with a fresh Response from respond. */
function answering(respond: () => Response): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push([url, init]);
    return Promise.resolve(respond());
  };
  return { fetchFn, calls };
}

const anySignal = (): AbortSignal => new AbortController().signal;

/** Checks one call to fetch: the editor's session path, the request's settings and this very signal. */
function expectSessionRequest([url, init]: readonly [unknown, RequestInit?], signal: AbortSignal): void {
  const { signal: sent, ...settings } = init ?? {};
  expect(url).toBe(EDITOR_PATH);
  expect(settings).toStrictEqual({ method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error" });
  // Compared in a boolean: two signals look alike to toEqual, and Jest's diff can't print Node's signals.
  expect(sent === signal).toBe(true);
}

/** The src for a token written by hand, for tokens playlistPath refuses. */
const srcFor = (token: string): string => `/api/media/play/${token}/${LOWEST}`;

afterEach(() => {
  jest.restoreAllMocks();
});

describe("editorSessionPath", () => {
  it("builds the path with the trailing slash, for a canonical lowercase UUID only", () => {
    expect(editorSessionPath(ASSET_ID)).toBe(EDITOR_PATH);
    const refused = [ASSET_ID.toUpperCase(), `${ASSET_ID}/`, "", "..", "a b", "intro-course-lesson-1"];
    refused.forEach((id) => expect(() => editorSessionPath(id)).toThrow(TypeError));
    const throws = (id: string): boolean => {
      try {
        editorSessionPath(id);
        return false;
      } catch {
        return true;
      }
    };
    const ids = [ASSET_ID, ...refused];
    expect(ids.map((id) => [id, throws(id)])).toEqual(ids.map((id) => [id, !isUuid(id)]));
  });
});

describe("readEditorSession", () => {
  it("accepts the route's answer", () => {
    expect(readEditorSession(ROUTE_ANSWER)).toEqual(SESSION);
    expect(readEditorSession(answerWith("kept", null))).toEqual({ ...SESSION, kept: null });
    const dashed = "a-_b.c_-d";
    const longest = `${"a".repeat(511)}.${"b".repeat(512)}`;
    expect(longest).toHaveLength(1024);
    const srcs = [playlistPath(dashed, LOWEST), playlistPath(longest, LOWEST)];
    expect(srcs.map((src) => readEditorSession(answerWith("src", src))?.src)).toEqual(srcs);
  });

  it("refuses a src that is not the lowest rendition's playlist under /api/media/play/", () => {
    const others = LECTURE_V1_RENDITION_PLAYLISTS.filter((name) => name !== LOWEST).map((name) => playlistPath(TOKEN, name));
    expect(others.length).toBeGreaterThan(0);
    const refused = [
      playlistPath(TOKEN, MASTER_PLAYLIST), ...others,
      `${SRC}?x=1`, `${SRC}#t=5`, `${SRC}/`, `https://evil.example${SRC}`, `//evil.example${SRC}`,
      `/api/media/play/../play/${TOKEN}/${LOWEST}`, keyPath(TOKEN),
      // Tokens playlistPath refuses, so written as strings: no dot; "+", "=" or "/"; 1,025 characters.
      srcFor("abcdef"), srcFor("ab+c.def"), srcFor("ab=c.def"), srcFor("ab/c.def"), srcFor(`${"a".repeat(512)}.${"b".repeat(512)}`),
      "", 7, null, [],
    ];
    expect(readEach("src", refused)).toEqual(allRefused(refused));
    expect(readEditorSession(answerWithout("src"))).toBeNull();
  });

  it("the playlist it takes is one of lecture-v1's renditions", () => {
    expect(LECTURE_V1_RENDITION_PLAYLISTS).toContain(LOWEST);
    expect(readEditorSession(answerWith("src", playlistPath(TOKEN, LOWEST)))).toEqual(SESSION);
  });

  it("refuses an expiresAt, a version or an edit the route would not write", () => {
    const times = ["2026-11-20 12:10:00", "2026-11-20T12:10:00Z", "2026-02-30T12:10:00.000Z", "soon", NOW, null];
    expect(readEach("expiresAt", times)).toEqual(allRefused(times));
    expect(readEditorSession(answerWithout("expiresAt"))).toBeNull();
    for (const field of ["version", "edit"]) {
      const good = String(ROUTE_ANSWER[field as "version" | "edit"]);
      const hashes = [good.toUpperCase(), good.slice(1), `${good}0`, `${good.slice(1)}g`, `${good.slice(1)} `, "", 16, null];
      expect(readEach(field, hashes)).toEqual(allRefused(hashes));
      expect(readEditorSession(answerWithout(field))).toBeNull();
    }
    // The two differ, so a reader that copied one into the other would fail the first test.
    expect(ROUTE_ANSWER.version).not.toBe(ROUTE_ANSWER.edit);
  });

  it("refuses an original length that is not a whole number of milliseconds from 1 to under 100 hours", () => {
    const refused = [0, -1, 1.5, NaN, Infinity, "761000", null, 360_000_000];
    expect(readEach("originalMs", refused)).toEqual(allRefused(refused));
    expect(readEditorSession(answerWithout("originalMs"))).toBeNull();
    const taken = [1, 761_000, 359_999_999];
    expect(taken.map((originalMs) => readEditorSession(answerWith("originalMs", originalMs))?.originalMs)).toEqual(taken);
  });

  it("kept is null or exactly a list readKeptSpans takes", () => {
    const span = (startMs: number, endMs: number): KeptSpan => ({ startMs, endMs });
    const spans = (count: number): readonly KeptSpan[] => Array.from({ length: count }, (_, i) => span(1000 * i, 1000 * i + 500));
    // eslint-disable-next-line no-sparse-arrays -- a list with a hole, which a for ... of loop counts
    const holed = [span(0, 1000), , span(4000, 5000)];
    const table: readonly unknown[] = [
      null, [], [span(0, 1000)], [span(0, 1000), span(1000, 2000)], [span(0, 1000), span(500, 2000)], [span(2000, 3000), span(0, 1000)],
      [span(0, 199)], [span(0, 200)], [{ startMs: 0, endMs: 1000, more: 1 }], [{ startMs: 0 }],
      [{ startMs: -1, endMs: 1000 }], [{ startMs: 0.5, endMs: 1000 }], [{ startMs: "0", endMs: 1000 }],
      [span(0, 359_999_999)], [span(0, 360_000_000)], spans(1000), spans(1001), holed, { 0: span(0, 1000), length: 1 }, "kept", 7,
    ];
    const read = table.map((value) => [value, readEditorSession(answerWith("kept", value))]);
    const expected = table.map((value) => {
      const server = readKeptSpans(value);
      return [value, value !== null && server === null ? null : { ...SESSION, kept: value === null ? null : server }];
    });
    expect(read).toEqual(expected);
    // Both sides of the rule are in the table.
    expect(read.filter(([, session]) => session === null).length).toBeGreaterThan(5);
    expect(read.filter(([, session]) => session !== null).length).toBeGreaterThan(5);
    expect(readEditorSession(answerWithout("kept"))).toBeNull();
  });

  it("SE2 keeps only its seven fields, and hands the kept parts and the editor's state out as frozen copies", () => {
    const answer = { ...ROUTE_ANSWER, poster: "/api/media/lessons/intro-course-lesson-1/poster/", captions: [], more: true };
    const session = readEditorSession(answer) as EditorSession;
    expect(Object.keys(session).sort()).toEqual(["edit", "editor", "expiresAt", "kept", "originalMs", "src", "version"]);
    const kept = session.kept as readonly KeptSpan[];
    expect([Object.isFrozen(kept), kept.every((span) => Object.isFrozen(span))]).toEqual([true, true]);
    expect([kept === answer.kept, kept.some((span, index) => span === answer.kept[index])]).toEqual([false, false]);
    expect(answer.kept.some((span) => Object.isFrozen(span))).toBe(false);
    expect([Object.isFrozen(session.editor), session.editor === answer.editor, Object.isFrozen(answer.editor)]).toEqual([true, false, false]);
  });

  it("SE3 a missing or refused editor reads as null, and the session still opens with its other six fields", () => {
    expect(readEditorSession(answerWithout("editor"))).toEqual({ ...SESSION, editor: null });
    expect(REFUSED_STATES.map((value) => [value, readEditorSession(answerWith("editor", value))])).toEqual(
      REFUSED_STATES.map((value) => [value, { ...SESSION, editor: null }]),
    );
  });

  it("SE4 the editor field is readEditorState's own answer", () => {
    const values = [E1_STATE, ...REFUSED_STATES];
    expect(values.map((value) => [value, readEditorSession(answerWith("editor", value))?.editor])).toEqual(
      values.map((value) => [value, readEditorState(value)]),
    );
  });

  it("refuses a body that is not an object: null, a string, a number or an array", () => {
    const bodies = [null, "session", 42, [ROUTE_ANSWER]];
    expect(bodies.map((body) => [body, readEditorSession(body)])).toEqual(bodies.map((body) => [body, null]));
  });
});

describe("requestEditorSession", () => {
  it("asks the editor route once: GET, never from a cache, with the cookie, never following a redirect, on the caller's signal", async () => {
    const { fetchFn, calls } = answering(() => Response.json(ROUTE_ANSWER));
    const { signal } = new AbortController();
    await requestEditorSession(ASSET_ID, signal, fetchFn);
    expect(calls).toHaveLength(1);
    expectSessionRequest(calls[0], signal);
  });

  it("a 2xx holding a session gives ok with the server's clock, and null without a Date header that reads", async () => {
    const dated = answering(() => Response.json(ROUTE_ANSWER, { headers: { Date: "Fri, 20 Nov 2026 12:00:00 GMT" } }));
    await expect(requestEditorSession(ASSET_ID, anySignal(), dated.fetchFn)).resolves.toEqual({ kind: "ok", session: SESSION, serverNow: NOW });
    const dates = [undefined, "not a date", "Fri Nov 20 12:00:00 2026", "2026-11-20T12:00:00"];
    const results = await Promise.all(dates.map((date) => {
      const headers: Record<string, string> = date === undefined ? {} : { Date: date };
      return requestEditorSession(ASSET_ID, anySignal(), answering(() => Response.json(ROUTE_ANSWER, { headers })).fetchFn);
    }));
    expect(results).toEqual(dates.map(() => ({ kind: "ok", session: SESSION, serverNow: null })));
  });

  it("any other status gives refused with that status", async () => {
    const statuses = [400, 401, 403, 404, 409, 429, 500, 502, 503];
    const results = await Promise.all(statuses.map((status) =>
      requestEditorSession(ASSET_ID, anySignal(), answering(() => Response.json({ error: "Refused." }, { status })).fetchFn)));
    expect(results).toEqual(statuses.map((status) => ({ kind: "refused", status })));
  });

  it("never throws: a network error, a redirect, an abort, a body that is not JSON or not a session, and an id the path refuses all give failed", async () => {
    // The browser's fetch on a redirect, told redirect: "error", rejects with a TypeError.
    const browserFetch: FetchFn = (_url, init) =>
      init.redirect === "error" ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(Response.json(ROUTE_ANSWER));
    const signInPage = (): Response => new Response("<!doctype html><title>Sign in</title>", { headers: { "Content-Type": "text/html" } });
    const fetches: readonly FetchFn[] = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => {
        throw new TypeError("fetch is not a function");
      },
      browserFetch,
      () => Promise.reject(new DOMException("This operation was aborted", "AbortError")),
      answering(signInPage).fetchFn,
      answering(() => Response.json(answerWithout("edit"))).fetchFn,
      answering(() => Response.json(null)).fetchFn,
    ];
    const results = await Promise.all(fetches.map((fetchFn) => requestEditorSession(ASSET_ID, anySignal(), fetchFn)));
    expect(results).toEqual(fetches.map(() => ({ kind: "failed" })));

    const { fetchFn, calls } = answering(() => Response.json(ROUTE_ANSWER));
    await expect(requestEditorSession("not-an-id", anySignal(), fetchFn)).resolves.toEqual({ kind: "failed" });
    expect(calls).toEqual([]);

    const globalFetch = jest.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(ROUTE_ANSWER));
    const { signal } = new AbortController();
    await expect(requestEditorSession(ASSET_ID, signal)).resolves.toEqual({ kind: "ok", session: SESSION, serverNow: null });
    expect(globalFetch).toHaveBeenCalledTimes(1);
    expectSessionRequest(globalFetch.mock.calls[0], signal);
  });
});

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
    stream.enqueue(new TextEncoder().encode('{"src":'));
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
function resultOf(request: Promise<EditorSessionResult>): () => unknown {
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
// Any limit will do: the caller picks it.
const LIMIT_MS = 5 * SECOND;

/** No answer, and an answer whose body never ends, each end as failed when the limit passes, on a signal of the request's own. */
async function endsAtTheLimit(): Promise<void> {
  const { fetchFn, calls } = unanswered();
  const caller = new AbortController();
  const result = resultOf(requestEditorSession(ASSET_ID, caller.signal, fetchFn, LIMIT_MS));
  await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
  expect(result()).toBeUndefined();
  await jest.advanceTimersByTimeAsync(1);
  expect(result()).toEqual({ kind: "failed" });
  expect(jest.getTimerCount()).toBe(0);
  const [[url, { signal: sent, ...settings }]] = calls;
  expect(url).toBe(EDITOR_PATH);
  expect(settings).toStrictEqual({ method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error" });
  expect([sent === caller.signal, sent?.aborted, caller.signal.aborted]).toEqual([false, true, false]);
  const stalled = resultOf(requestEditorSession(ASSET_ID, caller.signal, stalledBody, LIMIT_MS));
  await jest.advanceTimersByTimeAsync(LIMIT_MS - 1);
  expect(stalled()).toBeUndefined();
  await jest.advanceTimersByTimeAsync(1);
  expect(stalled()).toEqual({ kind: "failed" });
  expect(jest.getTimerCount()).toBe(0);
}

/** A session, and a refusal, answered in time: each leaves no timer and takes its listener off the caller's signal. */
async function releasedInTime(): Promise<void> {
  const answers: ReadonlyArray<readonly [response: Response, result: EditorSessionResult]> = [
    [Response.json(ROUTE_ANSWER), { kind: "ok", session: SESSION, serverNow: null }],
    [Response.json({ error: "Not found." }, { status: 404 }), { kind: "refused", status: 404 }],
  ];
  for (const [response, result] of answers) {
    const { fetchFn, answer } = answerLater();
    const caller = new AbortController();
    const added = jest.spyOn(caller.signal, "addEventListener");
    const removed = jest.spyOn(caller.signal, "removeEventListener");
    const request = requestEditorSession(ASSET_ID, caller.signal, fetchFn, LIMIT_MS);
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
  const result = resultOf(requestEditorSession(ASSET_ID, caller.signal, fetchFn, LIMIT_MS));
  await jest.advanceTimersByTimeAsync(SECOND);
  expect([result(), jest.getTimerCount()]).toEqual([undefined, 1]);
  caller.abort();
  await jest.advanceTimersByTimeAsync(SECOND);
  expect(result()).toEqual({ kind: "failed" });
  expect(calls[0][1].signal?.aborted).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
  const late = unanswered();
  const lateResult = resultOf(requestEditorSession(ASSET_ID, caller.signal, late.fetchFn, LIMIT_MS));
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
    const byLimit = resultOf(requestEditorSession(ASSET_ID, anySignal(), limited.fetchFn, LIMIT_MS));
    await jest.advanceTimersByTimeAsync(LIMIT_MS);
    expect(byLimit()).toEqual({ kind: "failed" });
    const caller = new AbortController();
    const aborted = unanswered();
    const byCaller = resultOf(requestEditorSession(ASSET_ID, caller.signal, aborted.fetchFn, LIMIT_MS));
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

describe("requestEditorSession with a time limit", () => {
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
