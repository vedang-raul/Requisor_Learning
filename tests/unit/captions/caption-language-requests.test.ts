// The caption languages' two calls (board row FB-LANGS, task D5; design 3.6, 7.1 and 7.2): a settings change's PUT to
// the caption-settings route, and Try again's or Translate again's POST to the translate route, and what each answer
// means, read by its status and, on that status, by the route's own code. As caption-requests.test.ts does for the
// caption route's calls, the module takes fetch as an argument, so these tests hand it stand-ins (copies of that file's):
// one that writes down each call, answers as each test says and throws when called on an object, as the window's fetch
// does; one that never answers and rejects once its signal aborts. The time limit is a setTimeout, so its tests run on
// Jest's fake timers and count the live ones. caption-answers-contract.test.ts asks the two routes themselves.
import type { LanguageRequests } from "@/components/tutor/lesson-captions";
import {
  CAPTION_LANGUAGE_REQUESTS, captionSettingsPath, captionTranslatePath, requestCaptionSettings, requestCaptionTranslation, settingsAnswerOf,
  settingsBody, translateAnswerOf, translateBody, type CaptionSettingsChange,
} from "@/lib/captions/caption-language-requests";
import { CAPTION_CALL_LIMIT_MS } from "@/lib/captions/caption-requests";
import type { SettingsOutcome, TranslateOutcome } from "@/lib/captions/captions-area-languages";
import type { FetchFn } from "@/lib/media/upload-answers";

const LESSON = "intro-course-lesson-1";
const SETTINGS_PATH = `/api/media/lessons/${LESSON}/caption-settings/`;
const TRANSLATE_PATH = `/api/media/lessons/${LESSON}/captions/es/translate/`;
const REVISION = "0123456789abcdef";
const LIMIT = CAPTION_CALL_LIMIT_MS;
/** A tick of Spanish, as the area asks for it (L1): English spoken, English and Spanish ticked. */
const TICK: CaptionSettingsChange = { spokenLanguage: "en", languages: ["en", "es"] };
const TICK_BODY = '{"spokenLanguage":"en","languages":["en","es"]}';

// The routes' answers as design 3.6 words them: Spanish being translated, and the caption languages around it (L2 b).
const TRANSLATING = Object.freeze({ language: "es", state: "translating", due: true, canTryAgain: false, noTries: false });
const PART = Object.freeze({ spoken: "en", ticked: ["en", "es"], fromSound: true, canChangeSpoken: false, translations: [TRANSLATING] });
const SAVED = { kind: "saved", captionLanguages: PART };
const STARTED = { kind: "translating", translation: TRANSLATING };

type FetchCall = readonly [url: string, init: RequestInit];
type Outcome = SettingsOutcome | TranslateOutcome;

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

/** A stand-in whose answer arrives with the status but whose body never does: reading it rejects once the request's signal aborts. */
function stalledBody(status: number): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push([url, init]);
    return Promise.resolve({ status, headers: new Headers(), json: () => stalledOn(init.signal) } as unknown as Response);
  };
  return { fetchFn, calls };
}

/** An answer whose body's read fails, as a connection cut mid-body makes it. */
const brokenBody = (status: number): Response => ({ status, headers: new Headers(), json: () => Promise.reject(new TypeError("terminated")) }) as unknown as Response;

const json = (status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): Response => Response.json(body, { status, headers });
const refused = (reason: string): { readonly kind: "refused"; readonly reason: string } => ({ kind: "refused", reason });
const FAILED = { kind: "failed" };
const ABORTED = { kind: "aborted" };
const fresh = (): AbortSignal => new AbortController().signal;
const without = (fields: Readonly<Record<string, unknown>>, name: string): Readonly<Record<string, unknown>> =>
  Object.fromEntries(Object.entries(fields).filter(([key]) => key !== name));

/** Each route's codes, on the one status each comes with (route-gates.ts; design 7.1 and 7.2, as task C3 built them). */
const SETTINGS_CODES: readonly (readonly [status: number, code: string])[] = [
  [403, "caption_not_uploader"], [409, "caption_too_many_languages"], [409, "stale"], [409, "wrong_state"], [409, "translation_off"],
  [409, "auto_captions_off"], [503, "captions_off"],
];
const TRANSLATE_CODES: readonly (readonly [status: number, code: string])[] = [
  [403, "caption_not_uploader"], [409, "stale"], [409, "wrong_state"], [409, "caption_edited_video"], [409, "caption_too_many_languages"],
  [409, "translation_active"], [409, "translation_limit"], [409, "translation_exists"], [409, "translation_refused"], [409, "translation_off"],
  [409, "auto_captions_off"], [503, "captions_off"],
];
const CODED_STATUSES: readonly number[] = [400, 403, 409, 500, 503];

/** The answers both routes give the same way: the limit, the session, the lesson, the role and the uploader (design 7.1, 7.2). */
type AnswerRow = readonly [label: string, status: number, body: unknown, retryAfter: string | null, outcome: unknown];
const SHARED_ANSWERS: readonly AnswerRow[] = [
  ["429 with Retry-After", 429, { error: "Too many requests." }, "42", { kind: "limited", retryAfterMs: 42_000 }],
  ["429 with no header", 429, { error: "Too many requests." }, null, { kind: "limited", retryAfterMs: null }],
  ["401", 401, { error: "Unauthorized" }, null, refused("signed_out")],
  ["401 with a code, which it is never read for", 401, { code: "stale" }, null, refused("signed_out")],
  ["404", 404, { error: "No such lesson." }, null, refused("lesson_gone")],
  ["404 with a code, which it is never read for", 404, { code: "wrong_state" }, null, refused("lesson_gone")],
  ["403 with the uploader's code: a co-tutor", 403, { error: "Only the uploader.", code: "caption_not_uploader" }, null, refused("caption_not_uploader")],
  ["403 with no code: the role check's Forbidden", 403, { error: "Forbidden" }, null, refused("lesson_gone")],
  ["403 with the middleware's pending_approval", 403, { error: "Waiting for approval.", code: "pending_approval" }, null, refused("lesson_gone")],
  ["403 with another status's code", 403, { code: "captions_off" }, null, refused("lesson_gone")],
  ["403 whose code is only on the body's prototype", 403, Object.create({ code: "caption_not_uploader" }), null, refused("lesson_gone")],
  ["403 whose body is a list", 403, Object.assign([{ code: "caption_not_uploader" }], { code: "caption_not_uploader" }), null, refused("lesson_gone")],
  ["400 with no code: a body or a language the route refuses", 400, { error: "Invalid language." }, null, FAILED],
  ["400 with a 409's code", 400, { code: "stale" }, null, FAILED],
  ["409 with no code", 409, { error: "Conflict." }, null, FAILED],
  ["409 with a code no language route sends", 409, { code: "auto_captions_limit" }, null, FAILED],
  ["409 with a code that isn't text", 409, { code: ["stale"] }, null, FAILED],
  ["409 whose code is only on the body's prototype", 409, Object.create({ code: "stale" }), null, FAILED],
  ["409 whose body is a list", 409, Object.assign([{ code: "stale" }], { code: "stale" }), null, FAILED],
  ["409 whose body is null", 409, null, null, FAILED],
  ["409 whose body wasn't JSON", 409, undefined, null, FAILED],
  ["413", 413, { error: "The request is too large." }, null, FAILED],
  ["503 with no code: lecture video off, or not available", 503, { error: "Lecture video is switched off." }, null, FAILED],
  ["503 with a 409's code", 503, { code: "stale" }, null, FAILED],
  ["500 with a 409's code", 500, { code: "stale" }, null, FAILED],
  ["502: S3 failed", 502, { error: "Lecture video is not available right now." }, null, FAILED],
  ["204", 204, undefined, null, FAILED],
  ["302", 302, undefined, null, FAILED],
];

const settingsWith = (respond: () => Response): Promise<SettingsOutcome> => requestCaptionSettings(LESSON, TICK, fresh(), answering(respond).fetchFn, LIMIT);
const pressWith = (respond: () => Response, revision: string | null = null): Promise<TranslateOutcome> =>
  requestCaptionTranslation(LESSON, "es", revision, fresh(), answering(respond).fetchFn, LIMIT);

afterEach(() => {
  jest.useRealTimers();
});

describe("the two routes' paths and bodies", () => {
  it("the settings path is the status path plus caption-settings/, with the trailing slash, for a lesson id that stays one segment", () => {
    expect(captionSettingsPath(LESSON)).toBe(SETTINGS_PATH);
    // Encoded, so the id stays one path segment whatever it holds.
    expect(captionSettingsPath("a b/c")).toBe("/api/media/lessons/a%20b%2Fc/caption-settings/");
    for (const lessonId of ["", ".", ".."]) expect(() => captionSettingsPath(lessonId)).toThrow(TypeError);
  });

  it("the translate path is the status path plus captions/<language>/translate/, for a language translation can make and no other", () => {
    expect([captionTranslatePath(LESSON, "es"), captionTranslatePath(LESSON, "en")]).toEqual([TRANSLATE_PATH, `/api/media/lessons/${LESSON}/captions/en/translate/`]);
    expect(captionTranslatePath("a b/c", "es")).toBe("/api/media/lessons/a%20b%2Fc/captions/es/translate/");
    for (const lessonId of ["", ".", ".."]) expect(() => captionTranslatePath(lessonId, "es")).toThrow(TypeError);
    // The route takes en and es alone (design 7.2): a caption language it can't translate is never a path segment.
    for (const language of ["fr", "es-419", "EN", "", "es/", "../es", "constructor", "__proto__"]) {
      expect(() => captionTranslatePath(LESSON, language)).toThrow(new TypeError("language must be an automatic caption language, en or es"));
    }
  });

  it("a settings change's body is exactly { spokenLanguage, languages }, and only one the route's rule takes (design 7.1)", () => {
    expect(settingsBody(TICK)).toBe(TICK_BODY);
    expect(settingsBody({ spokenLanguage: "en", languages: ["en"] })).toBe('{"spokenLanguage":"en","languages":["en"]}');
    // The area's call carries its id and kind beside the two: only the two are sent.
    const call = { id: 4, kind: "settings", spokenLanguage: "en", languages: ["es", "en"] } as CaptionSettingsChange;
    expect(Object.keys(JSON.parse(settingsBody(call)) as object)).toEqual(["spokenLanguage", "languages"]);
    const refusedBodies: readonly unknown[] = [
      { spokenLanguage: "fr", languages: ["en", "fr"] }, { spokenLanguage: "EN", languages: ["EN"] }, { spokenLanguage: 1, languages: [1] },
      { spokenLanguage: "en", languages: "en" }, { spokenLanguage: "en", languages: [] }, { spokenLanguage: "en", languages: ["es"] },
      { spokenLanguage: "en", languages: ["en", "en"] }, { spokenLanguage: "en", languages: ["en", "fr"] }, { spokenLanguage: "en", languages: ["en", "es", "en"] },
      { spokenLanguage: "constructor", languages: ["constructor"] }, null,
    ];
    for (const body of refusedBodies) expect(() => settingsBody(body as CaptionSettingsChange)).toThrow(TypeError);
  });

  it("a press's body is {} for Try again and { revision } for Translate again, the revision in the status route's form", () => {
    expect([translateBody(null), translateBody(REVISION)]).toEqual(["{}", '{"revision":"0123456789abcdef"}']);
    for (const revision of ["0123456789ABCDEF", "0123456789abcde", "0123456789abcdef0", "", "0123456789abcdeg", 16]) {
      expect(() => translateBody(revision as string)).toThrow(new TypeError("revision must be 16 lowercase hex characters, as the status route lists it"));
    }
  });
});

describe("a settings change", () => {
  it("is one PUT of exactly the body as JSON with the status reader's options, on a signal of its own, with fetch called as a plain function", async () => {
    const { fetchFn, calls } = answering(() => json(200, { captionLanguages: PART }));
    const caller = new AbortController();
    await expect(requestCaptionSettings(LESSON, TICK, caller.signal, fetchFn, LIMIT)).resolves.toEqual(SAVED);
    expect(calls).toHaveLength(1);
    const [[url, { signal, ...settings }]] = calls;
    expect(url).toBe(SETTINGS_PATH);
    expect(settings).toStrictEqual({
      method: "PUT", headers: { "Content-Type": "application/json" }, body: TICK_BODY, cache: "no-store", credentials: "same-origin", redirect: "error",
    });
    // The request's own signal, so the limit can end it without ending the caller's.
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal === caller.signal).toBe(false);
  });

  it.each<AnswerRow>([
    ["200 with the caption languages", 200, { captionLanguages: PART }, null, SAVED],
    ["200 with a code beside them, which a 200 is never read for", 200, { captionLanguages: PART, code: "stale" }, null, SAVED],
    ["202, which the settings route never sends", 202, { captionLanguages: PART }, null, FAILED],
    ["409 with a code only the translate route sends", 409, { code: "translation_limit" }, null, FAILED],
    ...SHARED_ANSWERS,
  ])("reads a settings change's answer by its status and, on that status, its own code: %s", (_label, status, body, retryAfter, outcome) => {
    expect(settingsAnswerOf(status, body, retryAfter)).toEqual(outcome);
  });

  it("each of the settings route's seven codes counts on its own status, and on no other", () => {
    expect(SETTINGS_CODES.map(([status, code]) => settingsAnswerOf(status, { error: "The server's draft words.", code }, null)))
      .toEqual(SETTINGS_CODES.map(([, code]) => refused(code)));
    // On any other status a code counts for nothing: a 403 is then the role's, and the rest are failures.
    const elsewhere = SETTINGS_CODES.flatMap(([own, code]) => CODED_STATUSES.filter((status) => status !== own).map((status): readonly [number, string] => [status, code]));
    expect(elsewhere).toHaveLength(28);
    expect(elsewhere.map(([status, code]) => settingsAnswerOf(status, { code }, null)))
      .toEqual(elsewhere.map(([status]) => (status === 403 ? refused("lesson_gone") : FAILED)));
  });

  it.each<readonly [label: string, body: unknown]>([
    ["no caption languages", {}],
    ["caption languages of null", { captionLanguages: null }],
    ["the caption languages only on the body's prototype", Object.create({ captionLanguages: PART })],
    ["a ticked list without the spoken language", { captionLanguages: { ...PART, ticked: ["es"] } }],
    ["a language outside en and es", { captionLanguages: { ...PART, ticked: ["en", "fr"], translations: [{ ...TRANSLATING, language: "fr" }] } }],
    ["no entry for a ticked language", { captionLanguages: { ...PART, translations: [] } }],
    ["an entry in a state the route never words", { captionLanguages: { ...PART, translations: [{ ...TRANSLATING, state: "done" }] } }],
    ["an entry whose due isn't true or false", { captionLanguages: { ...PART, translations: [{ ...TRANSLATING, due: "yes" }] } }],
    ["no fromSound", { captionLanguages: without(PART, "fromSound") }],
    ["a list", Object.assign([{ captionLanguages: PART }], { captionLanguages: PART })],
    ["text", JSON.stringify({ captionLanguages: PART })],
    ["nothing that read as JSON", undefined],
  ])("a saved answer needs caption languages that read as the status route's do (task D2): failed for %s", (_label, body) => {
    expect(settingsAnswerOf(200, body, null)).toEqual(FAILED);
  });

  it("a saved answer gives a new object with the reader's keys alone, for English alone as for both", () => {
    const body = { captionLanguages: { ...PART, translations: [{ ...TRANSLATING, attempts: 2 }], extra: true } };
    const saved = settingsAnswerOf(200, body, null);
    expect(saved).toStrictEqual(SAVED);
    expect((saved as { readonly captionLanguages: unknown }).captionLanguages === body.captionLanguages).toBe(false);
    // An untick of Spanish answers English alone (L1 c).
    const englishOnly = { spoken: "en", ticked: ["en"], fromSound: true, canChangeSpoken: false, translations: [] };
    expect(settingsAnswerOf(200, { captionLanguages: englishOnly }, null)).toStrictEqual({ kind: "saved", captionLanguages: englishOnly });
  });

  it("reads the answer through the call, with the header's wait and a body that isn't JSON", async () => {
    await expect(settingsWith(() => json(409, { error: "x", code: "caption_too_many_languages" }))).resolves.toEqual(refused("caption_too_many_languages"));
    await expect(settingsWith(() => json(429, { error: "Too many requests." }, { "Retry-After": "42" }))).resolves.toEqual({ kind: "limited", retryAfterMs: 42_000 });
    await expect(settingsWith(() => new Response("<html>Bad gateway</html>", { status: 503 }))).resolves.toEqual(FAILED);
    await expect(settingsWith(() => new Response("Forbidden", { status: 403 }))).resolves.toEqual(refused("lesson_gone"));
    await expect(settingsWith(() => new Response("saved", { status: 200 }))).resolves.toEqual(FAILED);
    // The fixed outcomes are handed out frozen, as they are the same objects for every caller.
    expect([Object.isFrozen(settingsAnswerOf(500, undefined, null)), Object.isFrozen(settingsAnswerOf(200, {}, null))]).toEqual([true, true]);
  });
});

describe("Try again and Translate again", () => {
  it("each is one POST, of {} or of { revision }, as JSON with the status reader's options, on a signal of its own, with fetch called as a plain function", async () => {
    for (const [revision, body] of [[null, "{}"], [REVISION, '{"revision":"0123456789abcdef"}']] as const) {
      const { fetchFn, calls } = answering(() => json(202, { translation: TRANSLATING }));
      const caller = new AbortController();
      await expect(requestCaptionTranslation(LESSON, "es", revision, caller.signal, fetchFn, LIMIT)).resolves.toEqual(STARTED);
      expect(calls).toHaveLength(1);
      const [[url, { signal, ...settings }]] = calls;
      expect(url).toBe(TRANSLATE_PATH);
      expect(settings).toStrictEqual({
        method: "POST", headers: { "Content-Type": "application/json" }, body, cache: "no-store", credentials: "same-origin", redirect: "error",
      });
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal === caller.signal).toBe(false);
    }
  });

  it.each<AnswerRow>([
    ["202 with Spanish being translated", 202, { translation: TRANSLATING }, null, STARTED],
    ["202 with a code beside it, which a 202 is never read for", 202, { translation: TRANSLATING, code: "stale" }, null, STARTED],
    ["200, which the translate route never sends", 200, { translation: TRANSLATING }, null, FAILED],
    ...SHARED_ANSWERS,
  ])("reads a press's answer by its status and, on that status, its own code: %s", (_label, status, body, retryAfter, outcome) => {
    expect(translateAnswerOf(status, body, retryAfter, "es")).toEqual(outcome);
  });

  it("each of the translate route's twelve codes counts on its own status, and on no other", () => {
    expect(TRANSLATE_CODES.map(([status, code]) => translateAnswerOf(status, { error: "The server's draft words.", code }, null, "es")))
      .toEqual(TRANSLATE_CODES.map(([, code]) => refused(code)));
    const elsewhere = TRANSLATE_CODES.flatMap(([own, code]) => CODED_STATUSES.filter((status) => status !== own).map((status): readonly [number, string] => [status, code]));
    expect(elsewhere).toHaveLength(48);
    expect(elsewhere.map(([status, code]) => translateAnswerOf(status, { code }, null, "es")))
      .toEqual(elsewhere.map(([status]) => (status === 403 ? refused("lesson_gone") : FAILED)));
  });

  it.each<readonly [label: string, body: unknown]>([
    ["no translation", {}],
    ["a translation of null", { translation: null }],
    ["the translation only on the body's prototype", Object.create({ translation: TRANSLATING })],
    ["the entry of another language than the one asked", { translation: { ...TRANSLATING, language: "en" } }],
    ["an entry waiting", { translation: { ...TRANSLATING, state: "waiting" } }],
    ["an entry failed", { translation: { ...TRANSLATING, state: "failed", due: false } }],
    ["an entry with nothing under way", { translation: { ...TRANSLATING, state: "none", due: false } }],
    ["an entry in a state the route never words", { translation: { ...TRANSLATING, state: "done" } }],
    ["an entry whose flag isn't true or false", { translation: { ...TRANSLATING, canTryAgain: 0 } }],
    ["an entry with no due", { translation: without(TRANSLATING, "due") }],
    ["a language outside en and es", { translation: { ...TRANSLATING, language: "fr" } }],
    ["a list", Object.assign([{ translation: TRANSLATING }], { translation: TRANSLATING })],
    ["text", JSON.stringify({ translation: TRANSLATING })],
    ["nothing that read as JSON", undefined],
  ])("a 202 counts only with an entry for the language asked, being translated, that reads as the status route's do: failed for %s", (_label, body) => {
    expect(translateAnswerOf(202, body, null, "es")).toEqual(FAILED);
  });

  it("a 202's entry is a new object with its five keys alone, for whichever language was asked", () => {
    const body = { translation: { ...TRANSLATING, attemptsToday: 1 } };
    const started = translateAnswerOf(202, body, null, "es");
    expect(started).toStrictEqual(STARTED);
    expect((started as { readonly translation: unknown }).translation === body.translation).toBe(false);
    const english = { ...TRANSLATING, language: "en" };
    expect(translateAnswerOf(202, { translation: english }, null, "en")).toStrictEqual({ kind: "translating", translation: english });
  });

  it("reads the answer through the call, with the header's wait and a body that isn't JSON", async () => {
    await expect(pressWith(() => json(409, { error: "x", code: "translation_refused" }))).resolves.toEqual(refused("translation_refused"));
    await expect(pressWith(() => json(409, { error: "x", code: "translation_active" }), REVISION)).resolves.toEqual(refused("translation_active"));
    await expect(pressWith(() => json(429, { error: "Too many requests." }, { "Retry-After": "42" }))).resolves.toEqual({ kind: "limited", retryAfterMs: 42_000 });
    await expect(pressWith(() => new Response("Accepted", { status: 202 }))).resolves.toEqual(FAILED);
    await expect(pressWith(() => new Response("Forbidden", { status: 403 }))).resolves.toEqual(refused("lesson_gone"));
    // The call reads the entry for the language it asked for: Spanish's entry answers no press for English.
    const english = answering(() => json(202, { translation: TRANSLATING }));
    await expect(requestCaptionTranslation(LESSON, "en", null, fresh(), english.fetchFn, LIMIT)).resolves.toEqual(FAILED);
    expect(english.calls.map(([url]) => url)).toEqual([`/api/media/lessons/${LESSON}/captions/en/translate/`]);
    expect([Object.isFrozen(translateAnswerOf(500, undefined, null, "es")), Object.isFrozen(translateAnswerOf(202, {}, null, "es"))]).toEqual([true, true]);
  });
});

/** The three asks, each with an answer that reads, what that answer means, and an answer whose broken body leaves nothing to read. */
type Call = {
  readonly run: (signal: AbortSignal, fetchFn: FetchFn) => Promise<Outcome>;
  readonly answered: () => Response;
  readonly outcome: unknown;
  readonly broken: () => Response;
};
const CALLS: readonly (readonly [name: string, call: Call])[] = [
  ["a settings change", {
    run: (signal, fetchFn) => requestCaptionSettings(LESSON, TICK, signal, fetchFn, LIMIT),
    answered: () => json(200, { captionLanguages: PART }), outcome: SAVED, broken: () => brokenBody(200),
  }],
  ["Try again", {
    run: (signal, fetchFn) => requestCaptionTranslation(LESSON, "es", null, signal, fetchFn, LIMIT),
    answered: () => json(202, { translation: TRANSLATING }), outcome: STARTED, broken: () => brokenBody(202),
  }],
  ["Translate again", {
    run: (signal, fetchFn) => requestCaptionTranslation(LESSON, "es", REVISION, signal, fetchFn, LIMIT),
    answered: () => json(202, { translation: TRANSLATING }), outcome: STARTED, broken: () => brokenBody(409),
  }],
];

describe("the calls' limits", () => {
  it.each(CALLS)("never throws: no answer, a fetch that throws, or a body that fails gives failed: %s", async (_name, call) => {
    const rejecting: FetchFn = () => Promise.reject(new TypeError("Failed to fetch"));
    const throwing: FetchFn = () => {
      throw new TypeError("Failed to fetch");
    };
    await expect(call.run(fresh(), rejecting)).resolves.toEqual(FAILED);
    await expect(call.run(fresh(), throwing)).resolves.toEqual(FAILED);
    await expect(call.run(fresh(), answering(call.broken).fetchFn)).resolves.toEqual(FAILED);
  });

  it("a lesson id that wouldn't stay one segment, or a language, a body or a revision the server's rule refuses, is never asked for and reads as failed", async () => {
    const asks: readonly ((fetchFn: FetchFn) => Promise<Outcome>)[] = [
      ...["", ".", ".."].flatMap((lessonId) => [
        (fetchFn: FetchFn) => requestCaptionSettings(lessonId, TICK, fresh(), fetchFn, LIMIT),
        (fetchFn: FetchFn) => requestCaptionTranslation(lessonId, "es", null, fresh(), fetchFn, LIMIT),
      ]),
      ...["fr", "EN", "es-419", "../es"].map((language) => (fetchFn: FetchFn) => requestCaptionTranslation(LESSON, language, null, fresh(), fetchFn, LIMIT)),
      (fetchFn) => requestCaptionSettings(LESSON, { spokenLanguage: "en", languages: ["es"] }, fresh(), fetchFn, LIMIT),
      (fetchFn) => requestCaptionSettings(LESSON, { spokenLanguage: "en", languages: ["en", "fr"] }, fresh(), fetchFn, LIMIT),
      (fetchFn) => requestCaptionTranslation(LESSON, "es", "0123456789ABCDEF", fresh(), fetchFn, LIMIT),
    ];
    expect(asks).toHaveLength(13);
    for (const ask of asks) {
      const refusedAsk = answering(() => json(200, { captionLanguages: PART }));
      await expect(ask(refusedAsk.fetchFn)).resolves.toEqual(FAILED);
      expect(refusedAsk.calls).toHaveLength(0);
    }
  });

  it.each(CALLS)("gives up as failed after 20 seconds, and as aborted when the caller's signal aborts, leaving no timer: %s", async (_name, call) => {
    jest.useFakeTimers();
    const slow = unanswered();
    const outcomes: Outcome[] = [];
    void call.run(fresh(), slow.fetchFn).then((outcome) => outcomes.push(outcome));
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(LIMIT - 1);
    expect([slow.calls[0][1].signal?.aborted, outcomes]).toEqual([false, []]);
    await jest.advanceTimersByTimeAsync(1);
    expect([slow.calls[0][1].signal?.aborted, outcomes, jest.getTimerCount()]).toEqual([true, [FAILED], 0]);
    // The caller's abort ends it at once, its limit with it.
    const caller = new AbortController();
    const held = unanswered();
    const answer = call.run(caller.signal, held.fetchFn);
    caller.abort();
    await expect(answer).resolves.toEqual(ABORTED);
    expect(Object.isFrozen(await answer)).toBe(true);
    expect([held.calls[0][1].signal?.aborted, jest.getTimerCount()]).toEqual([true, 0]);
    // A signal that has aborted already sends a request that is aborted from the start.
    const gone = new AbortController();
    gone.abort();
    const late = unanswered();
    await expect(call.run(gone.signal, late.fetchFn)).resolves.toEqual(ABORTED);
    expect([late.calls[0][1].signal?.aborted, jest.getTimerCount()]).toEqual([true, 0]);
    // An answer in time takes its limit away.
    await expect(call.run(fresh(), answering(call.answered).fetchFn)).resolves.toEqual(call.outcome);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each(CALLS)("an abort while the answer's body is read is aborted, and the time limit there is failed: %s", async (_name, call) => {
    jest.useFakeTimers();
    const caller = new AbortController();
    const outcomes: Outcome[] = [];
    void call.run(caller.signal, stalledBody(200).fetchFn).then((outcome) => outcomes.push(outcome));
    await jest.advanceTimersByTimeAsync(1000);
    expect(outcomes).toEqual([]);
    caller.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect([outcomes, jest.getTimerCount()]).toEqual([[ABORTED], 0]);
    const late: Outcome[] = [];
    void call.run(fresh(), stalledBody(202).fetchFn).then((outcome) => late.push(outcome));
    await jest.advanceTimersByTimeAsync(LIMIT - 1);
    expect(late).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);
    expect([late, jest.getTimerCount()]).toEqual([[FAILED], 0]);
  });
});

describe("the calls the tutor page hands the Captions area", () => {
  it("are the two requests, frozen, in the shape of lesson-captions.tsx's LanguageRequests (option (a) of U4's note: the page passes them)", () => {
    const handed: LanguageRequests = CAPTION_LANGUAGE_REQUESTS;
    expect(handed).toStrictEqual({ settings: requestCaptionSettings, translate: requestCaptionTranslation });
    expect(Object.isFrozen(CAPTION_LANGUAGE_REQUESTS)).toBe(true);
  });
});
