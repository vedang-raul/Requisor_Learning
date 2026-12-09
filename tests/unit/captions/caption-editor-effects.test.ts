// What the caption editor's shell does with the browser (plan task 5.2c, part 2): what Edit opens
// the editor on, the two tables that turn 5.1e's outcomes into 5.2b's actions, the one request the
// state names, Escape, the field the reducer names and the row the video shows. Each helper takes
// everything it touches as an argument, so these tests hand it stand-ins: the fetch stand-ins are
// copies of upload-requests.test.ts's (one writes down each call and answers; one never answers and
// rejects once its signal aborts), and a document is a few jest.fn's.
jest.mock("@/lib/captions/caption-requests", () => {
  const actual = jest.requireActual<typeof import("@/lib/captions/caption-requests")>("@/lib/captions/caption-requests");
  return { ...actual, requestCaptionText: jest.fn(actual.requestCaptionText), requestCaptionSave: jest.fn(actual.requestCaptionSave) };
});

import {
  HEAD_IDS, closeOnEscape, editTargetOf, fieldDomId, focusField, followRow, loadActionOf, numberDomId, rowDomId, runEditorRequest,
  saveActionOf,
} from "@/lib/captions/caption-editor-effects";
import { initialEditorState, type EditorAction, type EditorRequest } from "@/lib/captions/caption-editor";
import { LOAD_CARDS, SAVE_CARDS } from "@/lib/captions/caption-editor-words";
import {
  CAPTION_CALL_LIMIT_MS, CAPTION_SAVE_LIMIT_MS, requestCaptionSave, requestCaptionText, type SaveOutcome, type SaveRefusal, type TextOutcome,
} from "@/lib/captions/caption-requests";
import type { FetchFn } from "@/lib/media/upload-answers";
import { MOCK_VTT, NEXT_REVISION, REVISION } from "./fixtures/caption-editor";

const LESSON = "lesson-1";
const PATH = "/api/media/lessons/lesson-1/captions/en/";
/** A fixed time, as a saved answer's stamp. */
const T = Date.UTC(2026, 11, 8, 10, 42, 0);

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

/** A stand-in for fetch that never answers, and rejects with its signal's reason once that aborts. */
function unanswered(): { readonly fetchFn: FetchFn; readonly calls: readonly FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push([url, init]);
    return new Promise<Response>((_resolve, reject) => {
      const { signal } = init;
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener("abort", () => reject(signal.reason));
    });
  };
  return { fetchFn, calls };
}

/** Lets every promise that is ready run, as the browser does between tasks. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const SAVED_BODY = { language: "en", label: "English", cueCount: 6, leftOutAfterEnd: 0, leftOutNoLength: 0, revision: NEXT_REVISION };

const LOAD: EditorRequest = { id: 3, kind: "load" };
const SAVE: EditorRequest = { id: 4, kind: "save", vtt: MOCK_VTT, revision: REVISION };

type Run = { readonly dispatched: EditorAction[]; readonly now: jest.Mock; readonly cleanup: () => void };

function run(request: EditorRequest | null, fetchFn: FetchFn): Run {
  const dispatched: EditorAction[] = [];
  const now = jest.fn(() => T);
  const cleanup = runEditorRequest({ request, lessonId: LESSON, language: "en", label: "English", fetchFn, now, dispatch: (action) => dispatched.push(action) });
  return { dispatched, now, cleanup };
}

/** A stand-in document: one element per id, each with focus and scrollIntoView, and the element that has focus. */
function standInDocument(ids: readonly string[], activeTag: string | null = null) {
  const elements = new Map(ids.map((id) => [id, { focus: jest.fn(), scrollIntoView: jest.fn() }]));
  return {
    elements,
    getElementById: jest.fn((id: string) => elements.get(id) ?? null),
    activeElement: activeTag === null ? null : { tagName: activeTag },
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  };
}

/** The stand-in as the page's document, which it stands in for: the helpers read only the parts it has. */
const asDoc = (stand: ReturnType<typeof standInDocument>): Document => stand as unknown as Document;

beforeEach(() => {
  jest.clearAllMocks();
});

describe("what Edit opens the editor on", () => {
  it("T1 editTargetOf: a row and the live video's lengths make what Edit opens", () => {
    expect(editTargetOf({ language: "en", name: "English" }, { captionLengthMs: 2_538_347, durationMs: 2_538_347 })).toStrictEqual({
      language: "en", label: "English", languageName: "English", lengthMs: 2_538_347, lengthKnown: true,
    });
    expect(editTargetOf({ language: "en", name: "English" }, { captionLengthMs: 14_401_500, durationMs: null })).toMatchObject({
      lengthMs: 14_401_500, lengthKnown: false,
    });
    // The server falls back for a length of 0 too (caption-text.ts:131-133): the length is the video's own only when the two agree.
    expect(editTargetOf({ language: "en", name: "English" }, { captionLengthMs: 14_401_500, durationMs: 0 })).toMatchObject({
      lengthMs: 14_401_500, lengthKnown: false,
    });
  });

  it("T2 the sentences use the list's English name for the code, and the name learners see for a code outside the list", () => {
    const live = { captionLengthMs: 2_538_347, durationMs: 2_538_347 };
    expect(editTargetOf({ language: "es-419", name: "Latino" }, live)).toMatchObject({ language: "es-419", label: "Latino", languageName: "Spanish (Latin America)" });
    expect(editTargetOf({ language: "tlh", name: "Klingon" }, live)).toMatchObject({ language: "tlh", label: "Klingon", languageName: "Klingon" });
  });

  it.each([
    ["no live video", null],
    ["no caption length", { captionLengthMs: null, durationMs: null }],
    ["a length of 0", { captionLengthMs: 0, durationMs: 0 }],
    ["a length below 0", { captionLengthMs: -1, durationMs: null }],
    ["a length that is not whole", { captionLengthMs: 1.5, durationMs: null }],
    ["a length that is not a number", { captionLengthMs: Number.NaN, durationMs: null }],
    ["a length of 100 hours", { captionLengthMs: 360_000_000, durationMs: null }],
  ])("T3 no target without a live video or without a length the editor can open on: %s", (_name, live) => {
    expect(editTargetOf({ language: "en", name: "English" }, live)).toBeNull();
  });

  it("T3 a length just under 100 hours gives a target, and the editor opens on it", () => {
    const target = editTargetOf({ language: "en", name: "English" }, { captionLengthMs: 359_999_999, durationMs: null });
    expect(target).toMatchObject({ lengthMs: 359_999_999, lengthKnown: false });
    expect(() => initialEditorState({ lengthMs: target?.lengthMs ?? 0, lengthKnown: target?.lengthKnown ?? false })).not.toThrow();
  });
});

describe("the two tables", () => {
  it.each<[string, TextOutcome, EditorAction | null]>([
    ["ok", { kind: "ok", text: MOCK_VTT, revision: REVISION }, { type: "loaded", request: 7, text: MOCK_VTT, revision: REVISION }],
    ["gone", { kind: "gone" }, { type: "loadFailed", request: 7, why: "gone" }],
    ["limited", { kind: "limited", retryAfterMs: 60_000 }, { type: "loadFailed", request: 7, why: "limited" }],
    ["signed_out", { kind: "signed_out" }, { type: "loadFailed", request: 7, why: "failed" }],
    ["failed", { kind: "failed" }, { type: "loadFailed", request: 7, why: "failed" }],
    ["aborted", { kind: "aborted" }, null],
  ])("L1 each answer to a load is one action for the request it answers: %s", (_name, outcome, action) => {
    expect(loadActionOf(7, outcome)).toStrictEqual(action);
  });

  const refused = (reason: SaveRefusal): SaveOutcome => ({ kind: "refused", reason });
  it.each<[string, SaveOutcome, EditorAction | null]>([
    ["saved", { kind: "saved", ...SAVED_BODY, leftOutAfterEnd: 2, leftOutNoLength: 1 }, { type: "saved", request: 7, revision: NEXT_REVISION, at: T }],
    ["stale", refused("stale"), { type: "saveFailed", request: 7, why: "stale" }],
    ["caption_not_uploader", refused("caption_not_uploader"), { type: "saveFailed", request: 7, why: "not_allowed" }],
    ["lesson_gone", refused("lesson_gone"), { type: "saveFailed", request: 7, why: "lesson_gone" }],
    ["wrong_state", refused("wrong_state"), { type: "saveFailed", request: 7, why: "video_changed" }],
    ["caption_edited_video", refused("caption_edited_video"), { type: "saveFailed", request: 7, why: "video_changed" }],
    ["captions_off", refused("captions_off"), { type: "saveFailed", request: 7, why: "captions_off" }],
    ["signed_out", refused("signed_out"), { type: "saveFailed", request: 7, why: "signed_out" }],
    ["limited", { kind: "limited", retryAfterMs: null }, { type: "saveFailed", request: 7, why: "limited" }],
    ["failed", { kind: "failed" }, { type: "saveFailed", request: 7, why: "failed" }],
    ["aborted", { kind: "aborted" }, null],
  ])("S1 each answer to a save is one action for the request it answers: %s", (_name, outcome, action) => {
    expect(saveActionOf(7, outcome, T)).toStrictEqual(action);
  });

  it.each<SaveRefusal>([
    "caption_bad_name", "caption_not_utf8", "caption_no_cues", "caption_none_inside", "caption_too_many_cues", "caption_long_text",
    "caption_too_large", "caption_too_many_languages", "file_too_big",
  ])("S2 a refusal the editor's own checks rule out shows as a failed save: %s", (reason) => {
    expect(saveActionOf(7, refused(reason), T)).toStrictEqual({ type: "saveFailed", request: 7, why: "failed" });
  });

  it.each(["something_new", "constructor", "toString"])("S3 a reason it doesn't know is a failed save, an inherited name too: %s", (reason) => {
    expect(saveActionOf(7, refused(reason as SaveRefusal), T)).toStrictEqual({ type: "saveFailed", request: 7, why: "failed" });
  });

  it("S4 every kind the tables hand over has a card", () => {
    const loads: readonly TextOutcome[] = [{ kind: "gone" }, { kind: "limited", retryAfterMs: null }, { kind: "signed_out" }, { kind: "failed" }];
    const reasons: readonly string[] = [
      "stale", "caption_not_uploader", "lesson_gone", "wrong_state", "caption_edited_video", "captions_off", "signed_out", "caption_bad_name",
      "caption_not_utf8", "caption_no_cues", "caption_none_inside", "caption_too_many_cues", "caption_long_text", "caption_too_large",
      "caption_too_many_languages", "file_too_big", "something_new", "constructor", "toString",
    ];
    const saves: readonly SaveOutcome[] = [...reasons.map((reason) => refused(reason as SaveRefusal)), { kind: "limited", retryAfterMs: null }, { kind: "failed" }];
    const whys = (actions: readonly (EditorAction | null)[]): readonly string[] =>
      actions.map((action) => (action !== null && "why" in action ? action.why : "none"));
    const own = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);
    expect(whys(loads.map((outcome) => loadActionOf(1, outcome))).filter((why) => !own(LOAD_CARDS, why))).toEqual([]);
    expect(whys(saves.map((outcome) => saveActionOf(1, outcome, T))).filter((why) => !own(SAVE_CARDS, why))).toEqual([]);
  });
});

describe("the request the state names", () => {
  it("Q1 with no request it asks nothing", () => {
    const { fetchFn, calls } = answering(() => json(200, {}));
    const { cleanup } = run(null, fetchFn);
    expect(calls).toEqual([]);
    expect(() => cleanup()).not.toThrow();
    expect(calls).toEqual([]);
  });

  it("Q2 a load asks for the language's file once and hands the reducer its text and revision under the request's id", async () => {
    const { fetchFn, calls } = answering(() => new Response(MOCK_VTT, { status: 200, headers: { "X-Caption-Revision": REVISION } }));
    const { dispatched } = run(LOAD, fetchFn);
    await settle();
    expect(calls.map(([url, init]) => [url, init.method])).toEqual([[PATH, "GET"]]);
    expect(dispatched).toStrictEqual([{ type: "loaded", request: 3, text: MOCK_VTT, revision: REVISION }]);
  });

  it("Q3 a save sends the name, the file and the revision, and stamps the answer with the time it came", async () => {
    const { fetchFn, calls } = answering(() => json(200, SAVED_BODY));
    const { dispatched, now } = run(SAVE, fetchFn);
    expect(now).not.toHaveBeenCalled();
    await settle();
    expect(calls.map(([url, init]) => [url, init.method])).toEqual([[PATH, "PUT"]]);
    expect(JSON.parse(String(calls[0][1].body))).toStrictEqual({ label: "English", text: MOCK_VTT, revision: REVISION });
    expect(now).toHaveBeenCalledTimes(1);
    expect(dispatched).toStrictEqual([{ type: "saved", request: 4, revision: NEXT_REVISION, at: T }]);
  });

  it("Q4 an answer that comes after the cleanup is dropped", async () => {
    const quiet = unanswered();
    const waiting = run(LOAD, quiet.fetchFn);
    expect(quiet.calls[0][1].signal?.aborted).toBe(false);
    waiting.cleanup();
    expect(quiet.calls[0][1].signal?.aborted).toBe(true);
    await settle();
    expect(waiting.dispatched).toEqual([]);

    const prompt = answering(() => new Response(MOCK_VTT, { status: 200, headers: { "X-Caption-Revision": REVISION } }));
    const answered = run(LOAD, prompt.fetchFn);
    answered.cleanup();
    await settle();
    expect(prompt.calls).toHaveLength(1);
    expect(answered.dispatched).toEqual([]);

    // The shell's own check, not only the call's: an answer that arrives whole after the cleanup is dropped too.
    (requestCaptionText as jest.Mock).mockImplementationOnce(() => Promise.resolve({ kind: "ok", text: MOCK_VTT, revision: REVISION }));
    const late = run(LOAD, prompt.fetchFn);
    late.cleanup();
    await settle();
    expect(late.dispatched).toEqual([]);
  });

  it.each<[string, () => Response, string]>([
    ["409 stale", () => json(409, { code: "stale" }), "stale"],
    ["401", () => json(401, {}), "signed_out"],
    ["429", () => json(429, {}), "limited"],
    ["503 captions_off", () => json(503, { code: "captions_off" }), "captions_off"],
    ["a bare 403", () => json(403, {}), "lesson_gone"],
  ])("Q5 a refused save reaches the reducer as its kind: %s", async (_name, respond, why) => {
    const { fetchFn } = answering(respond);
    const { dispatched } = run(SAVE, fetchFn);
    await settle();
    expect(dispatched).toStrictEqual([{ type: "saveFailed", request: 4, why }]);
  });

  it("Q5 a fetch that rejects is a failed save", async () => {
    const fetchFn: FetchFn = () => Promise.reject(new TypeError("Failed to fetch"));
    const { dispatched } = run(SAVE, fetchFn);
    await settle();
    expect(dispatched).toStrictEqual([{ type: "saveFailed", request: 4, why: "failed" }]);
  });

  it("Q6 each call runs under its own limit", async () => {
    run(LOAD, answering(() => json(500, {})).fetchFn);
    run(SAVE, answering(() => json(500, {})).fetchFn);
    await settle();
    const textCalls = (requestCaptionText as jest.Mock).mock.calls;
    const saveCalls = (requestCaptionSave as jest.Mock).mock.calls;
    expect([textCalls.length, saveCalls.length]).toEqual([1, 1]);
    expect(textCalls[0][4]).toBe(20_000);
    expect(saveCalls[0][5]).toBe(60_000);
    expect([textCalls[0][4], saveCalls[0][5]]).toEqual([CAPTION_CALL_LIMIT_MS, CAPTION_SAVE_LIMIT_MS]);
  });
});

describe("Escape, the field to move to and the row to follow", () => {
  type KeyListener = (event: { key: string; isComposing?: boolean; preventDefault: () => void }) => void;
  const listenerOf = (doc: ReturnType<typeof standInDocument>): KeyListener => doc.addEventListener.mock.calls[0][1] as KeyListener;

  it("K1 Escape closes, once for each press", () => {
    const doc = standInDocument([]);
    const onClose = jest.fn();
    closeOnEscape({ doc: asDoc(doc), asking: { current: false }, onClose });
    expect(doc.addEventListener).toHaveBeenCalledTimes(1);
    expect(doc.addEventListener.mock.calls[0][0]).toBe("keydown");
    const preventDefault = jest.fn();
    listenerOf(doc)({ key: "Escape", preventDefault });
    expect([onClose.mock.calls.length, preventDefault.mock.calls.length]).toEqual([1, 1]);
  });

  it.each<[string, boolean, { key: string; isComposing?: boolean }]>([
    ["a question open", true, { key: "Escape" }],
    ["text being composed", false, { key: "Escape", isComposing: true }],
    ["another key", false, { key: "Enter" }],
  ])("K2 it leaves the key alone while a question is open, while text is being composed, and for any other key: %s", (_name, asking, key) => {
    const doc = standInDocument([]);
    const onClose = jest.fn();
    closeOnEscape({ doc: asDoc(doc), asking: { current: asking }, onClose });
    const preventDefault = jest.fn();
    listenerOf(doc)({ ...key, preventDefault });
    expect([onClose.mock.calls.length, preventDefault.mock.calls.length]).toEqual([0, 0]);
  });

  it("K3 its cleanup takes exactly its own listener off", () => {
    const doc = standInDocument([]);
    const stop = closeOnEscape({ doc: asDoc(doc), asking: { current: false }, onClose: jest.fn() });
    expect(doc.removeEventListener).not.toHaveBeenCalled();
    stop();
    expect(doc.removeEventListener.mock.calls).toEqual([["keydown", listenerOf(doc)]]);
  });

  it("F1 focusField moves to a row's field by its id", () => {
    const doc = standInDocument(["caption-row-12-text"]);
    focusField({ doc: asDoc(doc), target: { row: 12, field: "text" } });
    expect(doc.getElementById.mock.calls).toEqual([["caption-row-12-text"]]);
    expect(doc.elements.get("caption-row-12-text")?.focus).toHaveBeenCalledTimes(1);

    const empty = standInDocument([]);
    focusField({ doc: asDoc(empty), target: null });
    expect(empty.getElementById).not.toHaveBeenCalled();
    expect(() => focusField({ doc: asDoc(empty), target: { row: 12, field: "start" } })).not.toThrow();
  });

  it("F2 the ids name a row and its parts", () => {
    expect(rowDomId(12)).toBe("caption-row-12");
    expect(numberDomId(12)).toBe("caption-row-12-number");
    expect([fieldDomId(12, "start"), fieldDomId(12, "end"), fieldDomId(12, "text")]).toEqual([
      "caption-row-12-start", "caption-row-12-end", "caption-row-12-text",
    ]);
    expect(Object.isFrozen(HEAD_IDS)).toBe(true);
    expect(HEAD_IDS).toStrictEqual({ start: "caption-head-start", end: "caption-head-end", text: "caption-head-text" });
  });

  it("W1 followRow brings the row into view while the video plays on a wide screen", () => {
    const doc = standInDocument(["caption-row-12"], "BUTTON");
    followRow({ doc: asDoc(doc), row: 12, video: { paused: false }, wide: true });
    expect(doc.getElementById.mock.calls).toEqual([["caption-row-12"]]);
    expect(doc.elements.get("caption-row-12")?.scrollIntoView.mock.calls).toEqual([[{ block: "nearest" }]]);

    // With nothing focused it follows too, and a row that isn't drawn is no fault.
    const unfocused = standInDocument(["caption-row-12"]);
    followRow({ doc: asDoc(unfocused), row: 12, video: { paused: false }, wide: true });
    expect(unfocused.elements.get("caption-row-12")?.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(() => followRow({ doc: asDoc(unfocused), row: 99, video: { paused: false }, wide: true })).not.toThrow();
  });

  it.each<[string, number | null, { paused: boolean } | null, boolean, string | null]>([
    ["paused", 12, { paused: true }, true, null],
    ["narrow", 12, { paused: false }, false, null],
    ["no video", 12, null, true, null],
    ["no row", null, { paused: false }, true, null],
    ["typing in a time field", 12, { paused: false }, true, "INPUT"],
    ["typing in the words", 12, { paused: false }, true, "TEXTAREA"],
  ])("W2 it leaves the page alone when paused, when narrow, with no video or no row, and while the tutor is in a field: %s", (_name, row, video, wide, active) => {
    const doc = standInDocument(["caption-row-12"], active);
    followRow({ doc: asDoc(doc), row, video, wide });
    expect(doc.elements.get("caption-row-12")?.scrollIntoView).not.toHaveBeenCalled();
  });
});
