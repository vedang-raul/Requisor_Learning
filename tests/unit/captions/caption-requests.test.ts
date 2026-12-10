// The browser's three calls to the caption route (plan task 5.1e): a save's PUT, a removal's DELETE
// and the file's GET, and Try again's POST to the auto-captions route (5.3d), and what each answer means, read by its status and, on that status, by the
// route's own code (5.1f). The module takes fetch as an argument, so these tests hand it stand-ins
// (copies of upload-requests.test.ts's): one that writes down each call, answers as each test says
// and throws when called on an object, as the window's fetch does; one that never answers and
// rejects once its signal aborts. The time limit is a setTimeout, so its tests run on Jest's fake
// timers and count the live ones. caption-answers-contract.test.ts asks the route itself.
import {
  CAPTION_BODY_MAX_BYTES, CAPTION_CALL_LIMIT_MS, CAPTION_SAVE_LIMIT_MS, autoCaptionsAnswerOf, bodyBytes, captionBody, captionPath, removeAnswerOf,
  requestAutoCaptions, requestCaptionRemove, requestCaptionSave, requestCaptionText, saveAnswerOf,
  type AutoCaptionsOutcome, type RemoveOutcome, type SaveOutcome, type TextOutcome,
} from "@/lib/captions/caption-requests";
import type { FetchFn } from "@/lib/media/upload-answers";

const LESSON = "intro-course-lesson-1";
const PATH = `/api/media/lessons/${LESSON}/captions/en/`;
const REVISION = "0123456789abcdef";
const VTT = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nHello and welcome.\n";
const BODY = captionBody("English", VTT);
const E_ACUTE = String.fromCodePoint(0xe9);
const CLAPPER = String.fromCodePoint(0x1f3ac);

type FetchCall = readonly [url: string, init: RequestInit];
type Outcome = SaveOutcome | RemoveOutcome | TextOutcome | AutoCaptionsOutcome;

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

/** What a body's read gives while it never arrives: a promise that rejects with the request's signal's reason once that aborts. */
const stalledOn = (signal: AbortSignal | null | undefined): Promise<never> => new Promise<never>((_resolve, reject) => {
  if (signal?.aborted) reject(signal.reason);
  signal?.addEventListener("abort", () => reject(signal.reason));
});

/** A stand-in for fetch that never answers, and rejects with its signal's reason once that aborts. */
function unanswered(): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push([url, init]);
    return stalledOn(init.signal);
  };
  return { fetchFn, calls };
}

/** A stand-in whose answer arrives with the status but whose body never does: reading it rejects once the request's signal aborts, as a real body does. */
function stalledBody(status: number): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push([url, init]);
    const stalled = (): Promise<never> => stalledOn(init.signal);
    return Promise.resolve({ status, headers: new Headers({ "X-Caption-Revision": REVISION }), json: stalled, text: stalled } as unknown as Response);
  };
  return { fetchFn, calls };
}

/** An answer whose body's read fails, as a connection cut mid-body makes it. */
const brokenBody = (status: number): Response => ({
  status, headers: new Headers({ "X-Caption-Revision": REVISION }),
  json: () => Promise.reject(new TypeError("terminated")), text: () => Promise.reject(new TypeError("terminated")),
}) as unknown as Response;

const json = (status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): Response => Response.json(body, { status, headers });
const refused = (reason: string): { readonly kind: "refused"; readonly reason: string } => ({ kind: "refused", reason });
const FAILED = { kind: "failed" };
const ABORTED = { kind: "aborted" };

/** A saved file's answer as the route sends it (5.1f). */
const SAVED_BODY = Object.freeze({ language: "en", label: "English", cueCount: 812, leftOutAfterEnd: 3, leftOutNoLength: 1, revision: REVISION });
const SAVED = { kind: "saved", ...SAVED_BODY };

/** Every code the caption route sends, on the status it comes with (5.1f, "The answers after this task"). */
const CODES: readonly (readonly [status: number, code: string])[] = [
  [400, "caption_bad_name"], [400, "caption_not_utf8"], [400, "caption_no_cues"], [400, "caption_none_inside"], [400, "caption_too_many_cues"],
  [400, "caption_long_text"], [400, "caption_too_large"], [403, "caption_not_uploader"], [409, "wrong_state"], [409, "stale"],
  [409, "caption_too_many_languages"], [409, "caption_edited_video"], [503, "captions_off"],
];
const CODED_STATUSES: readonly number[] = [400, 403, 409, 503];

/** The three calls, each with its own time limit, an answer that reads, what that answer means, and an answer whose broken body leaves nothing to read. */
type Call = {
  readonly limitMs: number;
  readonly run: (lessonId: string, language: string, signal: AbortSignal, fetchFn: FetchFn) => Promise<Outcome>;
  readonly answered: () => Response;
  readonly outcome: Outcome;
  readonly broken: () => Response;
};
const CALLS: readonly (readonly [name: string, call: Call])[] = [
  ["a save", {
    limitMs: CAPTION_SAVE_LIMIT_MS,
    run: (lessonId, language, signal, fetchFn) => requestCaptionSave(lessonId, language, BODY, signal, fetchFn, CAPTION_SAVE_LIMIT_MS),
    answered: () => json(200, SAVED_BODY),
    outcome: { kind: "saved", ...SAVED_BODY },
    broken: () => brokenBody(200),
  }],
  ["a removal", {
    limitMs: CAPTION_CALL_LIMIT_MS,
    run: (lessonId, language, signal, fetchFn) => requestCaptionRemove(lessonId, language, signal, fetchFn, CAPTION_CALL_LIMIT_MS),
    answered: () => json(200, { removed: true }),
    outcome: { kind: "removed" },
    // A 200 is read as removed whatever its body, so the broken body comes on a status that needs its code.
    broken: () => brokenBody(409),
  }],
  ["the file's read", {
    limitMs: CAPTION_CALL_LIMIT_MS,
    run: (lessonId, language, signal, fetchFn) => requestCaptionText(lessonId, language, signal, fetchFn, CAPTION_CALL_LIMIT_MS),
    answered: () => new Response(VTT, { status: 200, headers: { "X-Caption-Revision": REVISION } }),
    outcome: { kind: "ok", text: VTT, revision: REVISION },
    broken: () => brokenBody(200),
  }],
];

const fresh = (): AbortSignal => new AbortController().signal;
const saveWith = (respond: () => Response): Promise<SaveOutcome> => requestCaptionSave(LESSON, "en", BODY, fresh(), answering(respond).fetchFn, CAPTION_SAVE_LIMIT_MS);
const removeWith = (respond: () => Response): Promise<RemoveOutcome> => requestCaptionRemove(LESSON, "en", fresh(), answering(respond).fetchFn, CAPTION_CALL_LIMIT_MS);
const textWith = (respond: () => Response): Promise<TextOutcome> => requestCaptionText(LESSON, "en", fresh(), answering(respond).fetchFn, CAPTION_CALL_LIMIT_MS);

afterEach(() => {
  jest.useRealTimers();
});

describe("the caption route's path and a save's body", () => {
  it("names the caption route's path, with the trailing slash, for a lesson id that stays one segment and a language the server's rule takes", () => {
    expect(captionPath(LESSON, "en")).toBe("/api/media/lessons/intro-course-lesson-1/captions/en/");
    expect(["pt-BR", "zh-Hans", "es-419"].map((language) => captionPath(LESSON, language))).toEqual([
      `/api/media/lessons/${LESSON}/captions/pt-BR/`, `/api/media/lessons/${LESSON}/captions/zh-Hans/`, `/api/media/lessons/${LESSON}/captions/es-419/`,
    ]);
    // Encoded, so the id stays one path segment whatever it holds.
    expect(captionPath("a b/c", "en")).toBe("/api/media/lessons/a%20b%2Fc/captions/en/");
    for (const lessonId of ["", ".", ".."]) expect(() => captionPath(lessonId, "en")).toThrow(TypeError);
    // A language becomes a path segment only when the server's own rule takes it.
    for (const language of ["", "EN", "en-us", "en/", "../en", "constructor"]) {
      expect(() => captionPath(LESSON, language)).toThrow(new TypeError("language must be a caption language tag"));
    }
  });

  it("a body is exactly a label and a text, and a revision only when one is given", () => {
    const upload = captionBody("English", "WEBVTT");
    expect(upload).toBe('{"label":"English","text":"WEBVTT"}');
    expect(Object.keys(JSON.parse(upload) as object)).toEqual(["label", "text"]);
    const editors = captionBody("English", "WEBVTT", REVISION);
    expect(Object.keys(JSON.parse(editors) as object)).toEqual(["label", "text", "revision"]);
    expect(JSON.parse(editors)).toEqual({ label: "English", text: "WEBVTT", revision: REVISION });
    // A text with quotes, line breaks and a character outside ASCII comes back as it went in.
    const text = `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n"Caf${E_ACUTE}" ${CLAPPER}\n`;
    const label = `Fran${String.fromCodePoint(0xe7)}ais`;
    expect(JSON.parse(captionBody(label, text))).toEqual({ label, text });
  });

  it("counts a body's bytes as UTF-8, and holds the 2 MB cap", () => {
    expect([bodyBytes("abc"), bodyBytes(E_ACUTE), bodyBytes(CLAPPER), bodyBytes("")]).toEqual([3, 2, 4, 0]);
    // One clapper board is two UTF-16 units, so a count of units would say 2.
    expect(CLAPPER.length).toBe(2);
    expect(CAPTION_BODY_MAX_BYTES).toBe(2_097_152);
  });
});

describe("a save", () => {
  it("a save is one PUT of the body as JSON with the status reader's options, on a signal of its own, with fetch called as a plain function", async () => {
    const { fetchFn, calls } = answering(() => json(200, SAVED_BODY));
    const caller = new AbortController();
    await expect(requestCaptionSave(LESSON, "en", BODY, caller.signal, fetchFn, CAPTION_SAVE_LIMIT_MS)).resolves.toEqual(SAVED);
    expect(calls).toHaveLength(1);
    const [[url, { signal, ...settings }]] = calls;
    expect(url).toBe(PATH);
    expect(settings).toStrictEqual({
      method: "PUT", headers: { "Content-Type": "application/json" }, body: BODY, cache: "no-store", credentials: "same-origin", redirect: "error",
    });
    // The request's own signal, so the limit can end it without ending the caller's.
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal === caller.signal).toBe(false);
  });

  it.each<readonly [label: string, status: number, body: unknown, retryAfter: string | null, outcome: unknown]>([
    ["200 with the saved file", 200, SAVED_BODY, null, SAVED],
    ["200 with a code beside the saved file, which a 200 is never read for", 200, { ...SAVED_BODY, code: "stale" }, null, SAVED],
    ["429 with Retry-After", 429, { error: "Too many requests." }, "42", { kind: "limited", retryAfterMs: 42_000 }],
    ["429 with no header", 429, { error: "Too many requests." }, null, { kind: "limited", retryAfterMs: null }],
    ["401", 401, { error: "Unauthorized" }, null, refused("signed_out")],
    ["404", 404, { error: "No such lesson." }, null, refused("lesson_gone")],
    ["413", 413, { error: "The request is too large." }, null, refused("file_too_big")],
    ["401 with a code, which it is never read for", 401, { code: "captions_off" }, null, refused("signed_out")],
    ["404 with a code, which it is never read for", 404, { code: "wrong_state" }, null, refused("lesson_gone")],
    ["413 with a code, which it is never read for", 413, { code: "caption_too_large" }, null, refused("file_too_big")],
    ["403 with the uploader's code", 403, { error: "Only the uploader.", code: "caption_not_uploader" }, null, refused("caption_not_uploader")],
    ["403 with no code: the role check's Forbidden", 403, { error: "Forbidden" }, null, refused("lesson_gone")],
    ["403 with the middleware's pending_approval", 403, { error: "Waiting for approval.", code: "pending_approval" }, null, refused("lesson_gone")],
    ["403 with another status's code", 403, { code: "captions_off" }, null, refused("lesson_gone")],
    ["400 with no code: a fault in the caller", 400, { error: "Invalid language." }, null, FAILED],
    ["409 with no code", 409, { error: "Conflict." }, null, FAILED],
    ["503 with no code: lecture video off, or not available", 503, { error: "Lecture video is switched off." }, null, FAILED],
    ["409 with a 400's code", 409, { code: "caption_no_cues" }, null, FAILED],
    ["400 with the 503's code", 400, { code: "captions_off" }, null, FAILED],
    ["503 with a 409's code", 503, { code: "wrong_state" }, null, FAILED],
    ["500 with a 409's code", 500, { code: "stale" }, null, FAILED],
    ["409 with a code no caption route sends", 409, { code: "upload_exists" }, null, FAILED],
    ["409 with a code that isn't text", 409, { code: ["stale"] }, null, FAILED],
    ["409 whose code is only on the body's prototype", 409, Object.create({ code: "wrong_state" }), null, FAILED],
    ["403 whose code is only on the body's prototype", 403, Object.create({ code: "caption_not_uploader" }), null, refused("lesson_gone")],
    // A list is no answer of the route's, even one that carries the field as its own.
    ["409 whose body is a list", 409, Object.assign([{ code: "wrong_state" }], { code: "wrong_state" }), null, FAILED],
    ["409 whose body is null", 409, null, null, FAILED],
    ["409 whose body is text", 409, "wrong_state", null, FAILED],
    ["409 whose body wasn't JSON", 409, undefined, null, FAILED],
    ["403 whose body is a list", 403, Object.assign([{ code: "caption_not_uploader" }], { code: "caption_not_uploader" }), null, refused("lesson_gone")],
    ["202, which the route never sends", 202, SAVED_BODY, null, FAILED],
    ["204", 204, undefined, null, FAILED],
    ["302", 302, undefined, null, FAILED],
    ["500", 500, { error: "Lecture video is not available right now." }, null, FAILED],
    ["502", 502, { error: "Lecture video is not available right now." }, null, FAILED],
  ])("reads a save's answer by its status and, on that status, its own code: %s", (_label, status, body, retryAfter, outcome) => {
    expect(saveAnswerOf(status, body, retryAfter)).toEqual(outcome);
  });

  it("reads a save's answer by its status and, on that status, its own code: each of the thirteen codes on its own status, and on no other", () => {
    expect(CODES).toHaveLength(13);
    expect(CODES.map(([status, code]) => saveAnswerOf(status, { error: "The server's draft words.", code }, null))).toEqual(CODES.map(([, code]) => refused(code)));
    // On any other status a code counts for nothing: a 403 is then the role's, and the rest are failures.
    const elsewhere = CODES.flatMap(([own, code]) => CODED_STATUSES.filter((status) => status !== own).map((status): readonly [number, string] => [status, code]));
    expect(elsewhere).toHaveLength(39);
    expect(elsewhere.map(([status, code]) => saveAnswerOf(status, { code }, null)))
      .toEqual(elsewhere.map(([status]) => (status === 403 ? refused("lesson_gone") : FAILED)));
  });

  it("reads a save's answer by its status and, on that status, its own code: through the call, with the header's wait and a body that isn't JSON", async () => {
    await expect(saveWith(() => json(400, { error: "That file has no captions in it.", code: "caption_no_cues" }))).resolves.toEqual(refused("caption_no_cues"));
    await expect(saveWith(() => json(429, { error: "Too many requests." }, { "Retry-After": "42" }))).resolves.toEqual({ kind: "limited", retryAfterMs: 42_000 });
    await expect(saveWith(() => new Response("<html>Bad gateway</html>", { status: 503 }))).resolves.toEqual(FAILED);
    await expect(saveWith(() => new Response("Forbidden", { status: 403 }))).resolves.toEqual(refused("lesson_gone"));
    await expect(saveWith(() => new Response("saved", { status: 200 }))).resolves.toEqual(FAILED);
    // The fixed outcomes are handed out frozen, as they are the same objects for every caller.
    expect(Object.isFrozen(saveAnswerOf(500, undefined, null))).toBe(true);
  });

  it.each<readonly [label: string, body: unknown]>([
    ["no language", { ...SAVED_BODY, language: undefined }],
    ["no label", (({ label: _label, ...rest }) => rest)(SAVED_BODY)],
    ["no cue count", (({ cueCount: _count, ...rest }) => rest)(SAVED_BODY)],
    ["no count of captions after the end", (({ leftOutAfterEnd: _count, ...rest }) => rest)(SAVED_BODY)],
    ["no count of captions with no length", (({ leftOutNoLength: _count, ...rest }) => rest)(SAVED_BODY)],
    ["no revision", (({ revision: _revision, ...rest }) => rest)(SAVED_BODY)],
    ["the old single count in place of the two", { language: "en", label: "English", cueCount: 812, leftOut: 4, revision: REVISION }],
    ["a language in capitals", { ...SAVED_BODY, language: "EN" }],
    ["a language that isn't text", { ...SAVED_BODY, language: 7 }],
    ["an empty label", { ...SAVED_BODY, label: "" }],
    ["a label that isn't text", { ...SAVED_BODY, label: 7 }],
    ["a cue count of 0", { ...SAVED_BODY, cueCount: 0 }],
    ["a cue count of 1.5", { ...SAVED_BODY, cueCount: 1.5 }],
    ["a cue count as text", { ...SAVED_BODY, cueCount: "2" }],
    ["a count after the end of -1", { ...SAVED_BODY, leftOutAfterEnd: -1 }],
    ["a count after the end of 1.5", { ...SAVED_BODY, leftOutAfterEnd: 1.5 }],
    ["a count with no length of -1", { ...SAVED_BODY, leftOutNoLength: -1 }],
    ["a count with no length of 1.5", { ...SAVED_BODY, leftOutNoLength: 1.5 }],
    ["a count as text", { ...SAVED_BODY, leftOutNoLength: "1" }],
    ["a revision in capitals", { ...SAVED_BODY, revision: "0123456789ABCDEF" }],
    ["a revision of 15 characters", { ...SAVED_BODY, revision: "0123456789abcde" }],
    ["a revision of 17 characters", { ...SAVED_BODY, revision: "0123456789abcdef0" }],
    ["a revision that isn't text", { ...SAVED_BODY, revision: 1234567890123456 }],
    ["every field only on the body's prototype", Object.create(SAVED_BODY)],
    ["a list", Object.assign([SAVED_BODY], SAVED_BODY)],
    ["null", null],
    ["text", JSON.stringify(SAVED_BODY)],
    ["nothing that read as JSON", undefined],
  ])("a saved answer needs every field in its own form: failed for %s", (_label, body) => {
    expect(saveAnswerOf(200, body, null)).toEqual(FAILED);
  });

  it("a saved answer needs every field in its own form: the good body gives exactly the six fields, an extra key dropped", () => {
    const outcome = saveAnswerOf(200, { ...SAVED_BODY, fileId: "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d", error: "none" }, null);
    expect(outcome).toStrictEqual({ kind: "saved", language: "en", label: "English", cueCount: 812, leftOutAfterEnd: 3, leftOutNoLength: 1, revision: REVISION });
    // The smallest counts a saved file can carry.
    expect(saveAnswerOf(200, { ...SAVED_BODY, cueCount: 1, leftOutAfterEnd: 0, leftOutNoLength: 0 }, null))
      .toStrictEqual({ kind: "saved", language: "en", label: "English", cueCount: 1, leftOutAfterEnd: 0, leftOutNoLength: 0, revision: REVISION });
  });
});

describe("a removal", () => {
  it.each<readonly [label: string, status: number, body: unknown, retryAfter: string | null, outcome: unknown]>([
    ["200 with removed true", 200, { removed: true }, null, { kind: "removed" }],
    ["200 with removed false: the row was already gone", 200, { removed: false }, null, { kind: "removed" }],
    ["200 with an empty object", 200, {}, null, { kind: "removed" }],
    ["200 whose body wasn't JSON", 200, undefined, null, { kind: "removed" }],
    ["409 wrong_state", 409, { error: "The lesson has no ready video.", code: "wrong_state" }, null, refused("wrong_state")],
    ["409 with a save's code", 409, { code: "stale" }, null, FAILED],
    ["409 with the edit's code", 409, { code: "caption_edited_video" }, null, FAILED],
    ["409 with no code", 409, { error: "Conflict." }, null, FAILED],
    ["409 whose code is only on the body's prototype", 409, Object.create({ code: "wrong_state" }), null, FAILED],
    ["409 with the 403's code", 409, { code: "caption_not_uploader" }, null, FAILED],
    ["409 with the 503's code", 409, { code: "captions_off" }, null, FAILED],
    ["403 with the uploader's code", 403, { code: "caption_not_uploader" }, null, refused("caption_not_uploader")],
    ["403 with no code", 403, { error: "Forbidden" }, null, refused("lesson_gone")],
    ["403 with the middleware's pending_approval", 403, { code: "pending_approval" }, null, refused("lesson_gone")],
    ["403 with the 409's code", 403, { code: "wrong_state" }, null, refused("lesson_gone")],
    ["503 with captions_off", 503, { error: "Captions are switched off.", code: "captions_off" }, null, refused("captions_off")],
    ["503 with no code", 503, { error: "Lecture video is switched off." }, null, FAILED],
    ["503 with the 409's code", 503, { code: "wrong_state" }, null, FAILED],
    ["400 with a code", 400, { code: "wrong_state" }, null, FAILED],
    ["401", 401, { error: "Unauthorized" }, null, refused("signed_out")],
    ["404", 404, { error: "No such lesson." }, null, refused("lesson_gone")],
    ["429 with Retry-After", 429, { error: "Too many requests." }, "42", { kind: "limited", retryAfterMs: 42_000 }],
    ["429 with no header", 429, { error: "Too many requests." }, null, { kind: "limited", retryAfterMs: null }],
    ["413, which a removal never gets", 413, { error: "The request is too large." }, null, FAILED],
    ["202", 202, { removed: true }, null, FAILED],
    ["500", 500, { error: "Lecture video is not available right now." }, null, FAILED],
  ])("a removal is one DELETE with no body, and its answer is read by status and code: %s", (_label, status, body, retryAfter, outcome) => {
    expect(removeAnswerOf(status, body, retryAfter)).toEqual(outcome);
  });

  it("a removal is one DELETE with no body, and its answer is read by status and code: the call", async () => {
    const { fetchFn, calls } = answering(() => json(200, { removed: true }));
    const caller = new AbortController();
    await expect(requestCaptionRemove(LESSON, "en", caller.signal, fetchFn, CAPTION_CALL_LIMIT_MS)).resolves.toEqual({ kind: "removed" });
    expect(calls).toHaveLength(1);
    const [[url, { signal, ...settings }]] = calls;
    expect(url).toBe(PATH);
    expect(settings).toStrictEqual({ method: "DELETE", cache: "no-store", credentials: "same-origin", redirect: "error" });
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal === caller.signal).toBe(false);
    // The answer's own code and header reach the reader through the call.
    await expect(removeWith(() => json(409, { error: "No ready video.", code: "wrong_state" }))).resolves.toEqual(refused("wrong_state"));
    await expect(removeWith(() => json(429, { error: "Too many requests." }, { "Retry-After": "42" }))).resolves.toEqual({ kind: "limited", retryAfterMs: 42_000 });
    await expect(removeWith(() => new Response("removed", { status: 200 }))).resolves.toEqual({ kind: "removed" });
    await expect(removeWith(() => new Response("Conflict", { status: 409 }))).resolves.toEqual(FAILED);
    expect([Object.isFrozen(removeAnswerOf(200, undefined, null)), Object.isFrozen(removeAnswerOf(500, undefined, null))]).toEqual([true, true]);
  });
});

describe("the file's read", () => {
  const served = (headers: Readonly<Record<string, string>>): Response => new Response(VTT, { status: 200, headers: { "Content-Type": "text/vtt; charset=utf-8", ...headers } });

  it("reading a file is one GET, and the text counts only with its revision", async () => {
    const { fetchFn, calls } = answering(() => served({ "X-Caption-Revision": REVISION }));
    const caller = new AbortController();
    await expect(requestCaptionText(LESSON, "en", caller.signal, fetchFn, CAPTION_CALL_LIMIT_MS)).resolves.toEqual({ kind: "ok", text: VTT, revision: REVISION });
    expect(calls).toHaveLength(1);
    const [[url, { signal, ...settings }]] = calls;
    expect(url).toBe(PATH);
    expect(settings).toStrictEqual({ method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error" });
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal === caller.signal).toBe(false);
    const rows: ReadonlyArray<readonly [label: string, respond: () => Response, outcome: unknown]> = [
      ["200 with no revision", () => served({}), FAILED],
      ["200 with a revision in capitals", () => served({ "X-Caption-Revision": "0123456789ABCDEF" }), FAILED],
      ["200 with a revision of 15 characters", () => served({ "X-Caption-Revision": "0123456789abcde" }), FAILED],
      ["200 with the revision under another header's name", () => served({ "X-Revision": REVISION, ETag: REVISION }), FAILED],
      ["200 with an empty file, which still reads", () => new Response("", { status: 200, headers: { "X-Caption-Revision": REVISION } }), { kind: "ok", text: "", revision: REVISION }],
      ["404", () => json(404, { error: "No captions are available for this lesson." }), { kind: "gone" }],
      ["401", () => json(401, { error: "Unauthorized" }), { kind: "signed_out" }],
      ["429 with Retry-After", () => json(429, { error: "Too many requests." }, { "Retry-After": "42" }), { kind: "limited", retryAfterMs: 42_000 }],
      ["429 with no header", () => json(429, { error: "Too many requests." }), { kind: "limited", retryAfterMs: null }],
      ["500", () => json(500, { error: "Lecture video is not available right now." }), FAILED],
      ["503", () => json(503, { error: "Lecture video is switched off." }), FAILED],
      ["403", () => json(403, { error: "Your request to join is waiting for approval.", code: "pending_approval" }), FAILED],
      ["a 404 that carries a revision gives no text", () => new Response(VTT, { status: 404, headers: { "X-Caption-Revision": REVISION } }), { kind: "gone" }],
      ["a 500 that carries a revision gives no text", () => new Response(VTT, { status: 500, headers: { "X-Caption-Revision": REVISION } }), FAILED],
      ["a 206 that carries a revision gives no text", () => new Response(VTT, { status: 206, headers: { "X-Caption-Revision": REVISION } }), FAILED],
      ["a 200 whose text fails", () => brokenBody(200), FAILED],
    ];
    const results = await Promise.all(rows.map(async ([label, respond]) => [label, await textWith(respond)]));
    expect(results).toEqual(rows.map(([label, , outcome]) => [label, outcome]));
    const fixed = await Promise.all([textWith(() => json(404, {})), textWith(() => json(401, {})), textWith(() => json(500, {}))]);
    expect(fixed.map((outcome) => Object.isFrozen(outcome))).toEqual([true, true, true]);
  });
});

describe("the calls' limits", () => {
  it.each(CALLS)("never throws: no answer, a fetch that throws, a body that fails or a path it refuses all give failed, and a refused path is never asked for: %s", async (_name, call) => {
    const rejecting: FetchFn = () => Promise.reject(new TypeError("Failed to fetch"));
    const throwing: FetchFn = () => {
      throw new TypeError("Failed to fetch");
    };
    await expect(call.run(LESSON, "en", fresh(), rejecting)).resolves.toEqual(FAILED);
    await expect(call.run(LESSON, "en", fresh(), throwing)).resolves.toEqual(FAILED);
    await expect(call.run(LESSON, "en", fresh(), answering(call.broken).fetchFn)).resolves.toEqual(FAILED);
    // A lesson id or a language the path refuses is never asked for.
    for (const [lessonId, language] of [["..", "en"], ["", "en"], [LESSON, "EN"], [LESSON, "../en"]] as const) {
      const refusedPath = answering(call.answered);
      await expect(call.run(lessonId, language, fresh(), refusedPath.fetchFn)).resolves.toEqual(FAILED);
      expect(refusedPath.calls).toHaveLength(0);
    }
  });

  it.each(CALLS)("gives up as failed after its time limit, and as aborted when the caller's signal aborts, leaving no timer: %s", async (_name, call) => {
    jest.useFakeTimers();
    const slow = unanswered();
    const outcomes: Outcome[] = [];
    void call.run(LESSON, "en", fresh(), slow.fetchFn).then((outcome) => outcomes.push(outcome));
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(call.limitMs - 1);
    expect([slow.calls[0][1].signal?.aborted, outcomes]).toEqual([false, []]);
    await jest.advanceTimersByTimeAsync(1);
    expect([slow.calls[0][1].signal?.aborted, outcomes, jest.getTimerCount()]).toEqual([true, [FAILED], 0]);
    // The caller's abort ends it at once, its limit with it.
    const caller = new AbortController();
    const held = unanswered();
    const answer = call.run(LESSON, "en", caller.signal, held.fetchFn);
    caller.abort();
    await expect(answer).resolves.toEqual(ABORTED);
    expect(Object.isFrozen(await answer)).toBe(true);
    expect([held.calls[0][1].signal?.aborted, jest.getTimerCount()]).toEqual([true, 0]);
    // A signal that has aborted already sends a request that is aborted from the start.
    const gone = new AbortController();
    gone.abort();
    const late = unanswered();
    await expect(call.run(LESSON, "en", gone.signal, late.fetchFn)).resolves.toEqual(ABORTED);
    expect([late.calls[0][1].signal?.aborted, jest.getTimerCount()]).toEqual([true, 0]);
    // An answer in time takes its limit away.
    const prompt = answering(call.answered);
    await expect(call.run(LESSON, "en", fresh(), prompt.fetchFn)).resolves.toEqual(call.outcome);
    expect(jest.getTimerCount()).toBe(0);
  });

  // The answer's status is in, and its body is still on its way (the main session's correction 21).
  // The caller's own abort there is aborted, as render-request.ts answers it; the time limit there
  // leaves the status alone to read, so a removal's 200 still says the row is gone.
  it.each<readonly [name: string, limited: unknown]>([
    ["a save", FAILED], ["a removal", { kind: "removed" }], ["the file's read", FAILED],
  ])("an abort while the answer's body is read is aborted, and the time limit there reads the answer by its status alone: %s", async (name, limited) => {
    jest.useFakeTimers();
    const call = (CALLS.find(([known]) => known === name) as (typeof CALLS)[number])[1];
    const caller = new AbortController();
    const cut = stalledBody(200);
    const outcomes: Outcome[] = [];
    void call.run(LESSON, "en", caller.signal, cut.fetchFn).then((outcome) => outcomes.push(outcome));
    await jest.advanceTimersByTimeAsync(1000);
    expect([cut.calls.length, outcomes]).toEqual([1, []]);
    caller.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect([outcomes, jest.getTimerCount()]).toEqual([[ABORTED], 0]);
    // The same answer, with no abort: the limit ends the body's read.
    const slow = stalledBody(200);
    const late: Outcome[] = [];
    void call.run(LESSON, "en", fresh(), slow.fetchFn).then((outcome) => late.push(outcome));
    await jest.advanceTimersByTimeAsync(call.limitMs - 1);
    expect(late).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);
    expect([late, jest.getTimerCount()]).toEqual([[limited], 0]);
  });

  it("a save may take 60 seconds and the other calls 20", () => {
    expect([CAPTION_SAVE_LIMIT_MS, CAPTION_CALL_LIMIT_MS]).toEqual([60_000, 20_000]);
  });
});

describe("Try again's call", () => {
  const MAKING = Object.freeze({ state: "making", language: "en", canTryAgain: false });
  const AUTO_FAILED = Object.freeze({ state: "failed", language: "en", canTryAgain: true });
  const AUTO_PATH = `/api/media/lessons/${LESSON}/auto-captions/`;
  /** The auto route's codes, each on the one status it comes with (5.3b's gates and createCaptionJob's refusals). */
  const AUTO_CODES: readonly (readonly [status: number, code: string])[] = [
    [403, "caption_not_uploader"], [409, "auto_captions_off"], [409, "auto_captions_active"], [409, "auto_captions_limit"],
    [409, "auto_captions_exists"], [409, "wrong_state"], [503, "captions_off"],
  ];
  const tryAgainWith = (respond: () => Response): Promise<AutoCaptionsOutcome> =>
    requestAutoCaptions(LESSON, fresh(), answering(respond).fetchFn, CAPTION_CALL_LIMIT_MS);

  it("Try again is one POST of {} as JSON to the auto-captions path with the status reader's options, on a signal of its own, with fetch called as a plain function", async () => {
    const { fetchFn, calls } = answering(() => json(202, { autoCaptions: MAKING }));
    const caller = new AbortController();
    await expect(requestAutoCaptions(LESSON, caller.signal, fetchFn, CAPTION_CALL_LIMIT_MS)).resolves.toEqual({ kind: "started", autoCaptions: MAKING });
    expect(calls).toEqual([[AUTO_PATH, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", cache: "no-store", credentials: "same-origin", redirect: "error",
      signal: expect.any(AbortSignal),
    }]]);
    expect(calls[0][1].signal === caller.signal).toBe(false);
    for (const lessonId of ["..", "", "."]) {
      const refusedPath = answering(() => json(202, { autoCaptions: MAKING }));
      await expect(requestAutoCaptions(lessonId, fresh(), refusedPath.fetchFn, CAPTION_CALL_LIMIT_MS)).resolves.toEqual(FAILED);
      expect(refusedPath.calls).toHaveLength(0);
    }
  });

  it("reads Try again's answer by its status and, on that status, its own code", async () => {
    expect(AUTO_CODES.map(([status, code]) => autoCaptionsAnswerOf(status, { error: "x", code }, null))).toEqual(AUTO_CODES.map(([, code]) => refused(code)));
    // Each code on a status it doesn't come with: failed, or the role check's 403.
    const elsewhere = AUTO_CODES.flatMap(([own, code]) => [400, 403, 409, 500, 503].filter((status) => status !== own).map((status) => [status, code] as const));
    expect(elsewhere.map(([status, code]) => [status, code, autoCaptionsAnswerOf(status, { code }, null)]))
      .toEqual(elsewhere.map(([status, code]) => [status, code, status === 403 ? refused("lesson_gone") : FAILED]));
    expect([401, 404].flatMap((status) => [undefined, {}, { code: "auto_captions_limit" }].map((body) => autoCaptionsAnswerOf(status, body, null))))
      .toEqual([...Array(3).fill(refused("signed_out")), ...Array(3).fill(refused("lesson_gone"))]);
    expect([autoCaptionsAnswerOf(429, {}, "42"), autoCaptionsAnswerOf(429, {}, null)])
      .toEqual([{ kind: "limited", retryAfterMs: 42_000 }, { kind: "limited", retryAfterMs: null }]);
    expect(autoCaptionsAnswerOf(409, Object.create({ code: "auto_captions_active" }), null)).toEqual(FAILED);
    expect([403, 200, 204, 500].map((status) => autoCaptionsAnswerOf(status, { error: "Forbidden" }, null))).toEqual([refused("lesson_gone"), FAILED, FAILED, FAILED]);
    // Through the call: a refusal, and a 202 whose body isn't JSON.
    await expect(tryAgainWith(() => json(409, { error: "x", code: "auto_captions_limit" }))).resolves.toEqual(refused("auto_captions_limit"));
    await expect(tryAgainWith(() => new Response("Accepted", { status: 202 }))).resolves.toEqual(FAILED);
  });

  it("a 202 counts only with an autoCaptions that reads, kept as its three keys", () => {
    const started = autoCaptionsAnswerOf(202, { autoCaptions: { ...AUTO_FAILED, attemptsToday: 1 } }, null);
    expect(started).toStrictEqual({ kind: "started", autoCaptions: { ...AUTO_FAILED } });
    const bodies: readonly unknown[] = [{}, { autoCaptions: { ...MAKING, state: "done" } }, Object.create({ autoCaptions: MAKING }), null];
    expect(bodies.map((body) => autoCaptionsAnswerOf(202, body, null))).toEqual([FAILED, FAILED, FAILED, FAILED]);
  });

  it("Try again never throws, gives up as failed after 20 seconds and as aborted when the caller's signal aborts, and leaves no timer", async () => {
    const rejecting: FetchFn = () => Promise.reject(new TypeError("Failed to fetch"));
    const throwing: FetchFn = () => {
      throw new TypeError("Failed to fetch");
    };
    for (const fetchFn of [rejecting, throwing, answering(() => brokenBody(202)).fetchFn]) {
      await expect(requestAutoCaptions(LESSON, fresh(), fetchFn, CAPTION_CALL_LIMIT_MS)).resolves.toEqual(FAILED);
    }
    jest.useFakeTimers();
    const slow = unanswered();
    const outcomes: AutoCaptionsOutcome[] = [];
    void requestAutoCaptions(LESSON, fresh(), slow.fetchFn, CAPTION_CALL_LIMIT_MS).then((outcome) => outcomes.push(outcome));
    await jest.advanceTimersByTimeAsync(19_999);
    expect([slow.calls[0][1].signal?.aborted, outcomes]).toEqual([false, []]);
    await jest.advanceTimersByTimeAsync(1);
    expect([slow.calls[0][1].signal?.aborted, outcomes, jest.getTimerCount()]).toEqual([true, [FAILED], 0]);
    const caller = new AbortController();
    const answer = requestAutoCaptions(LESSON, caller.signal, unanswered().fetchFn, CAPTION_CALL_LIMIT_MS);
    caller.abort();
    await expect(answer).resolves.toEqual(ABORTED);
    expect([Object.isFrozen(await answer), jest.getTimerCount()]).toEqual([true, 0]);
    await expect(tryAgainWith(() => json(202, { autoCaptions: MAKING }))).resolves.toEqual({ kind: "started", autoCaptions: MAKING });
    expect(jest.getTimerCount()).toBe(0);
  });

  // The answer's status is in, and its body is still on its way, as for the caption route's calls above.
  it("a 202 whose body is still arriving is aborted by the caller's abort, and failed at 20 seconds", async () => {
    jest.useFakeTimers();
    const caller = new AbortController();
    const cut = stalledBody(202);
    const outcomes: AutoCaptionsOutcome[] = [];
    void requestAutoCaptions(LESSON, caller.signal, cut.fetchFn, CAPTION_CALL_LIMIT_MS).then((outcome) => outcomes.push(outcome));
    await jest.advanceTimersByTimeAsync(1000);
    expect([cut.calls.length, outcomes]).toEqual([1, []]);
    caller.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect([outcomes, jest.getTimerCount()]).toEqual([[ABORTED], 0]);
    const late: AutoCaptionsOutcome[] = [];
    void requestAutoCaptions(LESSON, fresh(), stalledBody(202).fetchFn, CAPTION_CALL_LIMIT_MS).then((outcome) => late.push(outcome));
    await jest.advanceTimersByTimeAsync(CAPTION_CALL_LIMIT_MS - 1);
    expect(late).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);
    expect([late, jest.getTimerCount()]).toEqual([[FAILED], 0]);
  });
});
