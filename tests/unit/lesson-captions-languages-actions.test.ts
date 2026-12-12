// What each caption languages' press in the tutor's Captions area does (board row FB-LANGS, task D6; the approved
// caption-languages mock, frames L1 to L5, approved by the product owner on 11 Dec, and the design's section 3.7): a box's
// tick or untick, L3 b's question before an untick that removes captions made by machine, Translate again with L4 c's
// question where the tutor saved the translation in the editor, and L5's Try again; the two calls the page hands in (task
// D5's), and their answers. As lesson-captions-actions.test.ts does, Jest runs in node with no DOM, so useRef, useReducer and
// useEffect are stand-ins that keep the refs between renders, count the redraws asked for and write down each effect; the
// tests call LessonCaptions, run its effects by hand and press its controls through the elements it returns. The rules are the
// real ones, watched; the calls are stand-ins whose answers each test settles. Kept beside that file, which is near the
// 800-line cap. lesson-captions-languages.test.ts holds what each state draws. Plain ASCII: Spanish's own name is built from
// its code point.
import * as React from "react";
import { isValidElement, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { LessonCaptions, type LanguageRequests, type LessonCaptionsProps } from "@/components/tutor/lesson-captions";
import { Button } from "@/components/ui/button";
import { requestAutoCaptions, requestCaptionRemove, requestCaptionSave, type RemoveOutcome } from "@/lib/captions/caption-requests";
import { stepCaptionLanguages, stepCaptionsArea, type AreaEvent, type AreaRead, type LanguageEvent } from "@/lib/captions/captions-area";
import type { SettingsOutcome, TranslateOutcome } from "@/lib/captions/captions-area-languages";
import type { AutoCaptions, CaptionFile, CaptionLanguages, CaptionLanguageState, CaptionLanguageTranslation, LiveVideo } from "@/lib/uploads/types";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Ref = { current: unknown };

// What React keeps for the one LessonCaptions on the page, kept here by the stand-in hooks: its refs, by the order the
// component asks for them; how many redraws it asked for; and the effects it asked for.
type Count = (count: number) => number;
type Hooks = { refs: Ref[]; nextRef: number; redraws: number; effects: AskedEffect[]; reducer: Count };
const freshHooks = (): Hooks => ({ refs: [], nextRef: 0, redraws: 0, effects: [], reducer: (count) => count });
const mockHooks: Hooks = freshHooks();

/** React's dispatch for the area's counter: one function for the component's whole life. */
function mockRedraw(): void {
  mockHooks.redraws = mockHooks.reducer(mockHooks.redraws);
}

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    useReducer: (reducer: Count): [number, () => void] => {
      mockHooks.reducer = reducer;
      return [mockHooks.redraws, mockRedraw];
    },
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); },
    useRef: (initial: unknown): Ref => {
      const at = mockHooks.nextRef++;
      return (mockHooks.refs[at] ??= { current: initial });
    },
  };
});

// The area's own calls answer with promises the tests settle; Remove's is the one an untick of captions made by machine makes.
jest.mock("@/lib/captions/caption-requests", () => ({
  ...jest.requireActual<typeof import("@/lib/captions/caption-requests")>("@/lib/captions/caption-requests"),
  requestCaptionSave: jest.fn(),
  requestCaptionRemove: jest.fn(),
  requestAutoCaptions: jest.fn(),
}));

// The real rules, both steps watched: which events reach which is these tests' point.
jest.mock("@/lib/captions/captions-area", () => {
  const actual = jest.requireActual<typeof import("@/lib/captions/captions-area")>("@/lib/captions/captions-area");
  return { ...actual, stepCaptionsArea: jest.fn(actual.stepCaptionsArea), stepCaptionLanguages: jest.fn(actual.stepCaptionLanguages) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

/** A local time: 2 pm on 8 Dec 2026. */
const T = new Date(2026, 11, 8, 14, 0, 0).getTime();
const ASSET = "0b9f6c1e-8a1d-4c39-9a51-3f0e2d7c6b5a";
const LESSON_ID = "intro-course-lesson-1";
const R1 = "00aa11bb22cc33dd";
const SPANISH_NAME = `Espa${String.fromCharCode(0xf1)}ol`;
const TRANSLATING_LINE = "Spanish captions are being translated from the English ones.";
const BOTH = "English captions are made from the video's sound. Spanish captions are translated from the English ones.";
// L3 b's question, on the box of Spanish made by machine; L4 c's, before Translate again replaces what the tutor saved in the editor.
const L3_B = {
  title: "Remove the Spanish captions?", message: "Learners who open the lesson from now on won't see them. To bring them back, tick Spanish again.",
  confirm: "Remove captions", cancel: "Keep the captions", danger: true,
};
const L4_C = {
  title: "Translate the Spanish captions again?", message: "This replaces all 642 Spanish captions, with any changes made to them in the editor.",
  confirm: "Translate again", cancel: "Keep the captions", danger: false,
};
const TRANSLATE_AGAIN = "Translate the Spanish captions again";

const EN_AUTO: CaptionFile = { language: "en", label: "English", cueCount: 642, updatedAt: new Date(T).toISOString(), revision: "0123456789abcdef", source: "transcribe" };
const EN_OWN: CaptionFile = { ...EN_AUTO, source: "upload" };
/** Spanish translated by machine (class 1), or saved from that in the editor (class 2), its English since changed or not. */
const spanish = (machine: boolean, stale: boolean): CaptionFile => ({
  language: "es", label: SPANISH_NAME, cueCount: 642, updatedAt: new Date(T).toISOString(), revision: R1, source: machine ? "transcribe" : "upload",
  translation: { from: "en", machine, stale },
});
const entry = (state: CaptionLanguageState, over: Partial<CaptionLanguageTranslation> = {}): CaptionLanguageTranslation =>
  ({ language: "es", state, due: state === "waiting" || state === "translating", canTryAgain: false, noTries: false, ...over });
const languagesWith = (spanishEntry: CaptionLanguageTranslation | null): CaptionLanguages => ({
  spoken: "en", ticked: spanishEntry === null ? ["en"] : ["en", "es"], fromSound: true, canChangeSpoken: false,
  translations: spanishEntry === null ? [] : [spanishEntry],
});
const ENGLISH_ONLY = languagesWith(null);
const WAITING = languagesWith(entry("waiting"));
const TRANSLATING = languagesWith(entry("translating"));
const MADE = languagesWith(entry("none"));
const FAILED_TRY = languagesWith(entry("failed", { canTryAgain: true }));
const AUTO_MADE: AutoCaptions = { state: "made", language: "en", canTryAgain: false };
const AUTO_FAILED: AutoCaptions = { state: "failed", language: "en", canTryAgain: true };
/** English made and Spanish unticked: a video whose captions were first made before translation was switched on (L1 c). */
const LIVE: LiveVideo = {
  status: "ready", source: "file", fileName: "week-3-supply-chains.mp4", durationMs: 2_538_000, assetId: ASSET, newVersion: null, edited: false, canEdit: true,
  captions: [EN_AUTO], captionLengthMs: 2_538_000, canChangeCaptions: true, autoCaptions: AUTO_MADE, captionLanguages: ENGLISH_ONLY,
};
const liveWith = (captions: readonly CaptionFile[], captionLanguages: CaptionLanguages, over: Partial<LiveVideo> = {}): LiveVideo =>
  ({ ...LIVE, captions, captionLanguages, ...over });

type Deferred<T> = { readonly promise: Promise<T>; readonly resolve: (value: T) => void };
/** A promise and the function that settles it, for an answer the test hands in when it chooses. */
function deferred<T>(): Deferred<T> {
  const settle: { resolve: (value: T) => void } = { resolve: () => undefined };
  const promise = new Promise<T>((resolve) => { settle.resolve = resolve; });
  return { promise, resolve: (value) => settle.resolve(value) };
}

let settings: Deferred<SettingsOutcome>[] = [];
let translates: Deferred<TranslateOutcome>[] = [];
let removes: Deferred<RemoveOutcome>[] = [];
let requests: { readonly settings: jest.Mock; readonly translate: jest.Mock } & LanguageRequests;
let confirmRemove: jest.Mock;
let clock: { readonly mockRestore: () => void } | null = null;

beforeEach(() => {
  settings = [];
  translates = [];
  removes = [];
  jest.mocked(stepCaptionsArea).mockClear();
  jest.mocked(stepCaptionLanguages).mockClear();
  requests = {
    settings: jest.fn(() => {
      const answer = deferred<SettingsOutcome>();
      settings.push(answer);
      return answer.promise;
    }),
    translate: jest.fn(() => {
      const answer = deferred<TranslateOutcome>();
      translates.push(answer);
      return answer.promise;
    }),
  };
  confirmRemove = jest.fn(async () => true);
  jest.mocked(requestCaptionSave).mockReset();
  jest.mocked(requestAutoCaptions).mockReset().mockImplementation(() => new Promise(() => undefined));
  jest.mocked(requestCaptionRemove).mockReset().mockImplementation(() => {
    const answer = deferred<RemoveOutcome>();
    removes.push(answer);
    return answer.promise;
  });
});
afterEach(() => {
  clock?.mockRestore();
  clock = null;
});

function propsWith(over: Partial<LessonCaptionsProps> = {}): LessonCaptionsProps {
  return {
    lessonId: LESSON_ID, live: LIVE, readAt: T, now: T + 20_000, waiting: false, confirmRemove, onReload: jest.fn(), onEdit: jest.fn(),
    languageRequests: requests, ...over,
  };
}

/** A new LessonCaptions on the page, with nothing kept from before. */
function mount(): void {
  Object.assign(mockHooks, freshHooks());
}

type Rendered = { readonly tree: ReactElement; readonly effects: readonly AskedEffect[] };
/** One render, as React calls the component: the elements it returns, and the effects it asked for. */
function renderOnce(props: LessonCaptionsProps): Rendered {
  mockHooks.nextRef = 0;
  const before = mockHooks.effects.length;
  const tree = LessonCaptions(props) as ReactElement;
  return { tree, effects: mockHooks.effects.slice(before) };
}

type Opened = Rendered & { readonly close: () => void };
/** A new area: its first render, then its mount effect, as React runs it once the area is drawn. close is the area going. */
function opened(props: LessonCaptionsProps): Opened {
  mount();
  const rendered = renderOnce(props);
  const cleanup = rendered.effects[0].effect();
  return { ...rendered, close: () => { if (typeof cleanup === "function") cleanup(); } };
}

/** Every element in the tree, in order; the components inside it aren't expanded, so no handler is dropped. */
function elementsOf(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsOf(child));
  if (!isValidElement(node)) return [];
  const { children } = node.props as { readonly children?: ReactNode };
  return [node, ...elementsOf(children)];
}
type Props = Readonly<Record<string, unknown>>;
const propsOf = (element: ReactElement): Props => element.props as Props;
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
const ofType = (node: ReactNode, type: unknown): readonly ReactElement[] => elementsOf(node).filter((element) => element.type === type);
const withRole = (node: ReactNode, role: string): readonly ReactElement[] => elementsOf(node).filter((element) => propsOf(element).role === role);
/** The one Button whose text, or whose accessible name, is this. */
function buttonCalled(tree: ReactNode, name: string): ReactElement {
  const found = ofType(tree, Button).filter((button) => textIn(button) === name || propsOf(button)["aria-label"] === name);
  if (found.length !== 1) throw new Error(`${found.length} buttons are called ${name}`);
  return found[0];
}
/** Presses a Button as a person can: one drawn off can't be pressed, so the check fails. */
function press(tree: ReactNode, name: string): void {
  const props = propsOf(buttonCalled(tree, name));
  if (props.disabled === true) throw new Error(`${name} is drawn off`);
  (props.onClick as () => void)();
}
/** The box whose label reads this. */
function boxCalled(tree: ReactNode, name: string): ReactElement {
  const found = ofType(tree, "label").filter((label) => textIn(label) === name).flatMap((label) => ofType(label, "input"));
  if (found.length !== 1) throw new Error(`${found.length} boxes are called ${name}`);
  return found[0];
}
/** Ticks or unticks a box as a person can: one drawn off can't be pressed, so the check fails. */
function toggle(tree: ReactNode, name: string): void {
  const props = propsOf(boxCalled(tree, name));
  if (props.disabled === true) throw new Error(`${name}'s box is drawn off`);
  (props.onChange as (event: unknown) => void)({ target: { checked: props.checked !== true } });
}
/** Each box: its language, and whether it is ticked and drawn off. */
const boxesIn = (tree: ReactNode): readonly unknown[] => ofType(tree, "label").filter((label) => ofType(label, "input").length === 1)
  .map((label) => [textIn(label), propsOf(ofType(label, "input")[0]).checked, propsOf(ofType(label, "input")[0]).disabled]);
/** Each card's bold first line. */
const cardTitles = (tree: ReactNode): readonly string[] => withRole(tree, "alert").map((card) => textIn(ofType(card, "p")[0]));
/** Lets a settled promise's callbacks run. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/** The caption languages' events that reached the rules. */
const languageEvents = (): readonly LanguageEvent[] => jest.mocked(stepCaptionLanguages).mock.calls.map(([, event]) => event);
/** The area's own events that reached the rules, the reads left out. */
const areaEvents = (): readonly AreaEvent[] => jest.mocked(stepCaptionsArea).mock.calls.map(([, event]) => event).filter((event) => event.type !== "read");
/** The last read that reached the rules. */
function lastRead(): AreaRead {
  const reads = jest.mocked(stepCaptionsArea).mock.calls.map(([, event]) => event).filter((event) => event.type === "read");
  const last = reads.slice(-1)[0];
  if (last === undefined || last.type !== "read") throw new Error("no read reached the rules");
  return last.read;
}

describe("the caption languages' presses in the Captions area (board row FB-LANGS, task D6)", () => {
  it("each render hands the rules the read's caption languages, only where the page hands in their calls", () => {
    mount();
    renderOnce(propsWith());
    expect(lastRead()).toEqual({
      assetId: ASSET, captions: LIVE.captions, canChangeCaptions: true, autoCaptions: AUTO_MADE, captionLengthMs: 2_538_000, durationMs: 2_538_000,
      versionBeingMade: false, sentAt: T, captionLanguages: ENGLISH_ONLY,
    });
    expect(lastRead().captionLanguages).toBe(LIVE.captionLanguages);
    // Without the calls the area is as while translation is off: nothing could save a box's change.
    const keysOf = (props: LessonCaptionsProps): readonly string[] => {
      mount();
      renderOnce(props);
      return Object.keys(lastRead());
    };
    expect([
      keysOf(propsWith({ languageRequests: undefined })), keysOf(propsWith({ live: { ...LIVE, captionLanguages: undefined } })), keysOf(propsWith({ live: null })),
    ].map((keys) => keys.includes("captionLanguages"))).toEqual([false, false, false]);
    mount();
    expect(boxesIn(renderOnce(propsWith({ languageRequests: undefined })).tree)).toEqual([]);
  });

  it("a tick makes the settings call the rules hand back: the PUT's body, a signal of its own, fetch and the 20-second limit; the boxes wait", () => {
    const props = propsWith();
    const { tree } = opened(props);
    expect(boxesIn(tree)).toEqual([["English", true, true], ["Spanish", false, false]]);
    toggle(tree, "Spanish");
    expect(languageEvents()).toEqual([{ type: "tick", language: "es" }]);
    const { calls } = requests.settings.mock;
    expect(calls).toEqual([[LESSON_ID, { spokenLanguage: "en", languages: ["en", "es"] }, expect.any(AbortSignal), fetch, 20_000]]);
    expect([(calls[0][2] as AbortSignal).aborted, confirmRemove.mock.calls.length, mockHooks.redraws]).toEqual([false, 0, 1]);
    // The box moved at once, and every box waits while the change saves.
    expect(boxesIn(renderOnce(props).tree)).toEqual([["English", true, true], ["Spanish", true, true]]);
    // The tree drawn before the press still holds the box on: a second press sends nothing more.
    toggle(tree, "Spanish");
    expect(calls.length).toBe(1);
  });

  it("the settings call's answer reaches the rules with the call's id and the time it came: saved shows the line and the translating line", async () => {
    const props = propsWith();
    toggle(opened(props).tree, "Spanish");
    clock = jest.spyOn(Date, "now").mockReturnValue(T + 30_000);
    settings[0].resolve({ kind: "saved", captionLanguages: TRANSLATING });
    await flush();
    expect(languageEvents().slice(-1)).toEqual([{ type: "settings_answered", id: 1, outcome: { kind: "saved", captionLanguages: TRANSLATING }, at: T + 30_000 }]);
    const next = renderOnce(props).tree;
    expect([boxesIn(next), withRole(next, "status").map((line) => textIn(line))]).toEqual([[["English", true, true], ["Spanish", true, false]], [TRANSLATING_LINE]]);
    expect(ofType(next, "p").map((line) => textIn(line))).toContain(BOTH);
  });

  it("an untick that removes nothing sends the settings change at once, with no question", () => {
    toggle(opened(propsWith({ live: liveWith([EN_AUTO], WAITING) })).tree, "Spanish");
    expect([confirmRemove.mock.calls, languageEvents()]).toEqual([[], [{ type: "untick", language: "es" }]]);
    expect(requests.settings.mock.calls.map((call) => call[1])).toEqual([{ spokenLanguage: "en", languages: ["en"] }]);
  });

  it("unticking Spanish made by machine asks L3 b's question first: Keep the captions sends nothing, and Remove captions removes it, which unticks it", async () => {
    const answers: Deferred<boolean>[] = [];
    confirmRemove.mockImplementation(() => {
      const answer = deferred<boolean>();
      answers.push(answer);
      return answer.promise;
    });
    const props = propsWith({ live: liveWith([EN_AUTO, spanish(true, false)], MADE) });
    const { tree } = opened(props);
    toggle(tree, "Spanish");
    expect(confirmRemove.mock.calls).toEqual([[L3_B]]);
    answers[0].resolve(false);
    await flush();
    expect([languageEvents(), jest.mocked(requestCaptionRemove).mock.calls]).toEqual([[], []]);
    toggle(tree, "Spanish");
    answers[1].resolve(true);
    await flush();
    expect(languageEvents()).toEqual([{ type: "untick", language: "es" }]);
    expect(jest.mocked(requestCaptionRemove).mock.calls).toEqual([[LESSON_ID, "es", expect.any(AbortSignal), fetch, 20_000]]);
    expect(requests.settings).not.toHaveBeenCalled();
    clock = jest.spyOn(Date, "now").mockReturnValue(T + 40_000);
    removes[0].resolve({ kind: "removed" });
    await flush();
    expect(areaEvents().slice(-1)).toEqual([{ type: "remove_answered", id: 1, outcome: { kind: "removed" }, at: T + 40_000 }]);
    const removed = renderOnce(props).tree;
    expect([boxesIn(removed), ofType(removed, "li").length]).toEqual([[["English", true, true], ["Spanish", false, false]], 1]);
  });

  it("Translate again on a machine translation sends the press at once, with the row's revision; its answer shows the translating line", async () => {
    const props = propsWith({ live: liveWith([EN_OWN, spanish(true, true)], MADE) });
    press(opened(props).tree, TRANSLATE_AGAIN);
    expect([confirmRemove.mock.calls, languageEvents()]).toEqual([[], [{ type: "translate", language: "es", button: "translate_again" }]]);
    // 60_000, changed on purpose with the client review's RC-2: a translate press has the save's limit (see its own test below).
    expect(requests.translate.mock.calls).toEqual([[LESSON_ID, "es", R1, expect.any(AbortSignal), fetch, 60_000]]);
    expect(withRole(renderOnce(props).tree, "status")).toEqual([]);
    clock = jest.spyOn(Date, "now").mockReturnValue(T + 30_000);
    const outcome: TranslateOutcome = { kind: "translating", translation: entry("translating") };
    translates[0].resolve(outcome);
    await flush();
    expect(languageEvents().slice(-1)).toEqual([{ type: "translate_answered", id: 1, outcome, at: T + 30_000 }]);
    expect(withRole(renderOnce(props).tree, "status").map((line) => textIn(line))).toEqual([TRANSLATING_LINE]);
  });

  it("Translate again on a translation saved in the editor asks L4 c's question first, in the primary style; only Translate again sends it", async () => {
    const answers: Deferred<boolean>[] = [];
    confirmRemove.mockImplementation(() => {
      const answer = deferred<boolean>();
      answers.push(answer);
      return answer.promise;
    });
    const { tree } = opened(propsWith({ live: liveWith([EN_OWN, spanish(false, true)], MADE) }));
    press(tree, TRANSLATE_AGAIN);
    expect(confirmRemove.mock.calls).toEqual([[L4_C]]);
    answers[0].resolve(false);
    await flush();
    expect([languageEvents(), requests.translate.mock.calls]).toEqual([[], []]);
    press(tree, TRANSLATE_AGAIN);
    answers[1].resolve(true);
    await flush();
    // 60_000 on purpose with RC-2, as above.
    expect(requests.translate.mock.calls).toEqual([[LESSON_ID, "es", R1, expect.any(AbortSignal), fetch, 60_000]]);
  });

  it("L5's Try again sends {} for its language, and A3's Try again beside it stays English's own call", () => {
    const props = propsWith({ live: liveWith([], FAILED_TRY, { autoCaptions: AUTO_FAILED }) });
    const [, translation] = withRole(opened(props).tree, "alert");
    press(translation, "Try again");
    expect(languageEvents()).toEqual([{ type: "translate", language: "es", button: "try_again" }]);
    // 60_000 on purpose with RC-2, as above.
    expect(requests.translate.mock.calls).toEqual([[LESSON_ID, "es", null, expect.any(AbortSignal), fetch, 60_000]]);
    expect(requestAutoCaptions).not.toHaveBeenCalled();
    const [english] = withRole(opened(props).tree, "alert");
    press(english, "Try again");
    expect([jest.mocked(requestAutoCaptions).mock.calls.length, requests.translate.mock.calls.length]).toEqual([1, 1]);
  });

  // The client review's RC-1: after a failed Translate again, L5 a's Try again sends the row's revision (D3), so beside a
  // translation the tutor saved in the editor it would replace their changes with no question; it asks L4 c's first, as the
  // row's own Translate again does (L4's notes).
  it("L5 a's Try again after a failed Translate again of a translation saved in the editor asks L4 c's question first; only Translate again sends it", async () => {
    const answers: Deferred<boolean>[] = [];
    confirmRemove.mockImplementation(() => {
      const answer = deferred<boolean>();
      answers.push(answer);
      return answer.promise;
    });
    const [card] = withRole(opened(propsWith({ live: liveWith([EN_OWN, spanish(false, true)], FAILED_TRY) })).tree, "alert");
    press(card, "Try again");
    expect(confirmRemove.mock.calls).toEqual([[L4_C]]);
    answers[0].resolve(false);
    await flush();
    expect([languageEvents(), requests.translate.mock.calls]).toEqual([[], []]);
    press(card, "Try again");
    answers[1].resolve(true);
    await flush();
    expect(languageEvents()).toEqual([{ type: "translate", language: "es", button: "try_again" }]);
    expect(requests.translate.mock.calls.map((call) => call.slice(0, 3))).toEqual([[LESSON_ID, "es", R1]]);
    // Beside a machine translation, which holds no changes of the tutor's, it goes at once, as the row's Translate again does.
    const [machine] = withRole(opened(propsWith({ live: liveWith([EN_OWN, spanish(true, true)], FAILED_TRY) })).tree, "alert");
    press(machine, "Try again");
    expect([confirmRemove.mock.calls.length, requests.translate.mock.calls.map((call) => call.slice(0, 3))]).toEqual([2, [[LESSON_ID, "es", R1], [LESSON_ID, "es", R1]]]);
  });

  // The client review's RC-2: the translate route reads English's file from storage before it answers, as a save stores its file,
  // so a press has the save's limit. With a call's 20 seconds, a slow read that went on to start the translation showed C4 m's
  // "Check your connection" line beside it. A settings change reads nothing from storage, and keeps a call's limit.
  it("a translate press gives its call the save's 60 seconds, and a settings change a call's 20", () => {
    press(opened(propsWith({ live: liveWith([EN_OWN, spanish(true, true)], MADE) })).tree, TRANSLATE_AGAIN);
    toggle(opened(propsWith()).tree, "Spanish");
    expect([requests.translate.mock.calls.map((call) => call[5]), requests.settings.mock.calls.map((call) => call[4])]).toEqual([[60_000], [20_000]]);
  });

  it("a change refused because the lesson is gone puts the box back, with the refused Remove's card under the settings, whose Reload course reloads", async () => {
    const onReload = jest.fn();
    const props = propsWith({ onReload });
    toggle(opened(props).tree, "Spanish");
    settings[0].resolve({ kind: "refused", reason: "lesson_gone" });
    await flush();
    const tree = renderOnce(props).tree;
    expect([boxesIn(tree), cardTitles(tree)]).toEqual([[["English", true, true], ["Spanish", false, false]], ["This lesson is gone, or you can no longer change it."]]);
    press(tree, "Reload course");
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it("while a new version is being made the boxes and Translate again are drawn off, and a press reached anyway sends nothing", async () => {
    const making: LiveVideo = liveWith([EN_OWN, spanish(true, true)], MADE, { newVersion: { renderStatus: "queued", keptMs: 2_400_000, createdAt: new Date(T).toISOString() } });
    const { tree } = opened(propsWith({ live: making }));
    expect([boxesIn(tree), propsOf(buttonCalled(tree, TRANSLATE_AGAIN)).disabled]).toEqual([[["English", true, true], ["Spanish", true, true]], true]);
    // Handlers reached anyway, as a stale tree's could be: the rules send nothing, after L3 b's question too.
    (propsOf(boxCalled(tree, "Spanish")).onChange as () => void)();
    (propsOf(buttonCalled(tree, TRANSLATE_AGAIN)).onClick as () => void)();
    await flush();
    expect([requests.settings.mock.calls.length, requests.translate.mock.calls.length, jest.mocked(requestCaptionRemove).mock.calls.length]).toEqual([0, 0, 0]);
  });

  it("an area that has gone drops the languages' answers and aborts their calls, and a question answered after it went sends nothing", async () => {
    const ticking = opened(propsWith());
    toggle(ticking.tree, "Spanish");
    ticking.close();
    expect((requests.settings.mock.calls[0][2] as AbortSignal).aborted).toBe(true);
    jest.mocked(stepCaptionLanguages).mockClear();
    settings[0].resolve({ kind: "saved", captionLanguages: TRANSLATING });
    await flush();
    expect(languageEvents()).toEqual([]);
    // The same for a press of Translate again.
    const pressing = opened(propsWith({ live: liveWith([EN_OWN, spanish(true, true)], MADE) }));
    press(pressing.tree, TRANSLATE_AGAIN);
    pressing.close();
    expect((requests.translate.mock.calls[0][3] as AbortSignal).aborted).toBe(true);
    jest.mocked(stepCaptionLanguages).mockClear();
    translates[0].resolve({ kind: "translating", translation: entry("translating") });
    await flush();
    expect(languageEvents()).toEqual([]);
    // L4 c's question answered yes after the area went sends nothing.
    const answer = deferred<boolean>();
    confirmRemove.mockImplementation(() => answer.promise);
    const asking = opened(propsWith({ live: liveWith([EN_OWN, spanish(false, true)], MADE) }));
    press(asking.tree, TRANSLATE_AGAIN);
    asking.close();
    answer.resolve(true);
    await flush();
    expect([languageEvents(), requests.translate.mock.calls.length]).toEqual([[], 1]);
  });

  it("a press on a tree drawn before the page took the calls away is answered aborted, which puts back what it moved", async () => {
    const props = propsWith({ live: liveWith([EN_AUTO], FAILED_TRY) });
    opened(props);
    // The same read with no calls handed in: the rules keep the list they have, its caption languages with it.
    const bare: LessonCaptionsProps = { ...props, languageRequests: undefined };
    toggle(renderOnce(bare).tree, "Spanish");
    await flush();
    expect(languageEvents()).toEqual([
      { type: "untick", language: "es" }, { type: "settings_answered", id: 1, outcome: { kind: "aborted" }, at: expect.any(Number) },
    ]);
    expect(boxesIn(renderOnce(bare).tree)).toEqual([["English", true, true], ["Spanish", true, false]]);
    const [card] = withRole(renderOnce(bare).tree, "alert");
    press(card, "Try again");
    await flush();
    expect(languageEvents().slice(-2)).toEqual([
      { type: "translate", language: "es", button: "try_again" }, { type: "translate_answered", id: 2, outcome: { kind: "aborted" }, at: expect.any(Number) },
    ]);
    expect([requests.settings.mock.calls.length, requests.translate.mock.calls.length, cardTitles(renderOnce(bare).tree)])
      .toEqual([0, 0, ["Couldn't translate the Spanish captions."]]);
  });
});
