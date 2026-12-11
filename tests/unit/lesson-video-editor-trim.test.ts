// The lesson video editor's better trim (the save mock of 11 Dec, Open Design project requisor-feedback-1211,
// editor-save.html, frame S3, "A better trim"; the owner took every default that day), in the shell: what each of
// the trim's inputs does to the edit and the video, driven through the tree the shell returns, as a tutor would. The
// handles drag and take the arrow keys, the typed times commit on Enter or on leaving the box, the nudges move a
// tenth, Set start here and Set end here take where the video stands, and a click on the timeline moves the video.
// Every move is held as edit-cuts.ts holds it: to the video, and the start half a second before the end. Jest has no
// DOM here, so the setup is copied from tests/unit/lesson-video-editor.test.ts, as the pauses and reading files do:
// the stand-in hooks (useReducer, useRef, useState by call order, useEffect written down), the stand-ins for the
// editing preview, the play engine, the question, the leave box, the leave target and Escape, and the helpers mount,
// render, state, editNow, propsOf, elementsOf, textIn, one, press, videoProps, standIn, settle, lastInput and
// openWith. New here: the views' editorView watched around the real one, so a test can reach a handler no control
// would call, the trim's own helpers (boxOf, typeIn, keyIn, leave, keyOn, nudge, drag and clickAt), and S3's video,
// 2:26 never edited, which the tutor trims to 0:05 and 2:20.
import * as React from "react";
import { isValidElement, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { CAP_SECONDS, LESSON_TITLE, LIVE_KEPT, ORIGINAL_MS } from "./video/fixtures/editor-frames";
import { EditorVideo, type EditorVideoHandle } from "@/components/lesson/uploaded-video/editor-video";
import { LessonVideoEditor, type LessonVideoEditorProps } from "@/components/tutor/lesson-video-editor";
import { editorView, type EditorViewProps } from "@/components/tutor/lesson-video-editor-views";
import { askConfirm } from "@/components/ui/confirm-dialog";
import { browserLeaveTarget } from "@/components/layout/uploads-provider";
import type { EditorState } from "@/lib/media/editor-state";
import type { RenderOutcome } from "@/lib/media/render-request";
import { openEdit, TRIM_GAP_SECONDS, type Edit, type EditSource } from "@/lib/video/edit-cuts";
import { editorFrame } from "@/lib/video/editor-frame";
import type { ShellAction, ShellState } from "@/lib/video/editor-shell";
import { DOT, EDITOR_WORDS } from "@/lib/video/editor-words";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Slot = { current: unknown };
type State = ShellState<Edit, unknown>;
type Action = ShellAction<Edit, unknown>;
type Reducer = (state: State, action: Action) => State;
/** One useState's value, and its setter, which keeps each value it is handed for the next render and records it. */
type StateSlot = { value: unknown; readonly set: jest.Mock };
type Hooks = {
  slots: Slot[]; next: number; states: StateSlot[]; nextState: number; state: State | undefined; reducer: Reducer | undefined;
  effects: AskedEffect[]; dispatched: Action[];
};
const freshHooks = (): Hooks => ({ slots: [], next: 0, states: [], nextState: 0, state: undefined, reducer: undefined, effects: [], dispatched: [] });
const mockHooks: Hooks = freshHooks();

function mockDispatch(action: Action): void {
  mockHooks.dispatched.push(action);
  if (mockHooks.state !== undefined && mockHooks.reducer !== undefined) mockHooks.state = mockHooks.reducer(mockHooks.state, action);
}

jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    useReducer: (reducer: Reducer, arg: unknown, init: (arg: unknown) => State): [State, typeof mockDispatch] => {
      mockHooks.reducer = reducer;
      mockHooks.state ??= init(arg);
      return [mockHooks.state, mockDispatch];
    },
    useRef: (initial: unknown): Slot => {
      const at = mockHooks.next++;
      return (mockHooks.slots[at] ??= { current: initial });
    },
    useState: (initial: unknown): [unknown, jest.Mock] => {
      const at = mockHooks.nextState++;
      if (mockHooks.states[at] === undefined) {
        const slot: StateSlot = { value: initial, set: jest.fn((value: unknown) => { slot.value = value; }) };
        mockHooks.states[at] = slot;
      }
      return [mockHooks.states[at].value, mockHooks.states[at].set];
    },
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => { mockHooks.effects.push({ effect, deps }); },
  };
});

jest.mock("@/components/lesson/uploaded-video/editor-video", () => ({ EditorVideo: jest.fn(() => null) }));
jest.mock("@/lib/video/play-edit", () => ({ playEdit: jest.fn(() => jest.fn()) }));
jest.mock("@/components/ui/confirm-dialog", () => ({ askConfirm: jest.fn() }));
jest.mock("@/lib/uploads/leave-warning", () => ({ warnWhile: jest.fn(() => jest.fn()) }));
jest.mock("@/components/layout/uploads-provider", () => ({ browserLeaveTarget: jest.fn() }));
jest.mock("@/lib/captions/caption-editor-effects", () => {
  const actual = jest.requireActual<typeof import("@/lib/captions/caption-editor-effects")>("@/lib/captions/caption-editor-effects");
  return { ...actual, closeOnEscape: jest.fn(() => jest.fn()) };
});
// Watched around the real one: what the views are handed, its handlers included.
jest.mock("@/components/tutor/lesson-video-editor-views", () => {
  const actual = jest.requireActual<typeof import("@/components/tutor/lesson-video-editor-views")>("@/components/tutor/lesson-video-editor-views");
  return { ...actual, editorView: jest.fn(actual.editorView) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const ASSET_ID = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
/** S3's video: 2:26, never edited (editor-save.html:821). */
const S3_SOURCE: EditSource = Object.freeze({ originalMs: 146_000, kept: null });
const makeVersion = jest.fn((_assetId: string, _lessonId: string, _body: unknown) => new Promise<RenderOutcome>(() => undefined));
const onClose = jest.fn();
const PROPS: LessonVideoEditorProps = { assetId: ASSET_ID, lessonId: "lesson-1", title: LESSON_TITLE, maxDurationSeconds: CAP_SECONDS, makeVersion, onClose };
// The shell's effects, in the order it asks for them: the leave box and the session hold.
const LEAVE_BOX = 3;
const HOLD = 5;
/** The shell's third useState: the text typed in a time box, after the reading's two (PTd-2). */
const TRIM_DRAFT = 2;
const START = EDITOR_WORDS.startAt;
const END = EDITOR_WORDS.endAt;

type Props = Readonly<Record<string, unknown>>;
type Fn = (event?: unknown) => void;
type Rendered = { readonly tree: ReactElement; readonly effects: readonly AskedEffect[] };
type VideoProps = {
  readonly onSession: (source: EditSource & { readonly editor: EditorState | null }) => void; readonly onHandle: (handle: EditorVideoHandle | null) => void;
};
type StandIn = { currentTime: number; paused: boolean; ended: boolean; seeking: boolean; readyState: number; play: jest.Mock; pause: jest.Mock };
type KeyEvent = { readonly key: string; readonly shiftKey: boolean; readonly preventDefault: jest.Mock; readonly stopPropagation: jest.Mock };

function render(): Rendered {
  mockHooks.next = 0;
  mockHooks.nextState = 0;
  const before = mockHooks.effects.length;
  const tree = LessonVideoEditor(PROPS);
  return { tree, effects: mockHooks.effects.slice(before) };
}
const state = (): State => {
  if (mockHooks.state === undefined) throw new Error("no state yet");
  return mockHooks.state;
};
const editNow = (): Edit => {
  const { edit } = state();
  if (edit === null) throw new Error("no edit yet");
  return edit;
};
const propsOf = (element: ReactElement): Props => element.props as Props;
function elementsOf(node: ReactNode): readonly ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => elementsOf(child));
  if (!isValidElement(node)) return [];
  return [node, ...elementsOf((node.props as { readonly children?: ReactNode }).children)];
}
const textIn = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map((child) => textIn(child)).join("")
      : isValidElement(node) ? textIn((node.props as { readonly children?: ReactNode }).children) : "";
const one = (found: readonly ReactElement[]): ReactElement => {
  if (found.length !== 1) throw new Error(`${found.length} elements, not one`);
  return found[0];
};
/** The button the newest render draws with this text or this name, pressed. */
const press = (name: string): void =>
  (propsOf(one(elementsOf(render().tree).filter((each) => each.type === "button" && (textIn(each) === name || propsOf(each)["aria-label"] === name)))).onClick as Fn)();
const buttonOf = (name: string): Props =>
  propsOf(one(elementsOf(render().tree).filter((each) => each.type === "button" && (textIn(each) === name || propsOf(each)["aria-label"] === name))));
const videoProps = (tree: ReactElement): VideoProps => propsOf(one(elementsOf(tree).filter((element) => element.type === EditorVideo))) as unknown as VideoProps;
const standIn = (currentTime = 0): StandIn => ({
  currentTime, paused: true, ended: false, seeking: false, readyState: 4, play: jest.fn(() => Promise.resolve()), pause: jest.fn(),
});
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const lastInput = (mock: unknown): Record<string, unknown> => {
  const { calls } = (mock as jest.Mock).mock;
  return calls[calls.length - 1][0] as Record<string, unknown>;
};
/** What the views were handed at the newest render, its handlers included. */
const shown = (): EditorViewProps => lastInput(editorView) as unknown as EditorViewProps;
const draftNow = (): unknown => mockHooks.states[TRIM_DRAFT].value;

/** The editor mounted and opened on the source, its preview's handle giving the element: the render after both. */
function openWith(element: StandIn | null, source: EditSource = S3_SOURCE): Rendered {
  const first = render();
  first.effects[0].effect();
  videoProps(first.tree).onSession({ ...source, editor: null });
  videoProps(first.tree).onHandle({ media: () => element });
  return render();
}

/** The time box a row's label names, on the newest render. */
function boxOf(word: string): Props {
  const tree = render().tree;
  const label = one(elementsOf(tree).filter((element) => element.type === "label" && textIn(element) === word));
  return propsOf(one(elementsOf(tree).filter((element) => element.type === "input" && propsOf(element).id === propsOf(label).htmlFor)));
}
const keyEvent = (key: string, shiftKey = false): KeyEvent =>
  ({ key, shiftKey, ctrlKey: false, altKey: false, metaKey: false, preventDefault: jest.fn(), stopPropagation: jest.fn() } as KeyEvent);
const typeIn = (word: string, text: string): void => (boxOf(word).onChange as Fn)({ target: { value: text } });
function keyIn(word: string, key: string): KeyEvent {
  const event = keyEvent(key);
  (boxOf(word).onKeyDown as Fn)(event);
  return event;
}
const leave = (word: string): void => (boxOf(word).onBlur as Fn)();
/** A handle by its name, on the newest render. */
const handleOf = (word: string): Props =>
  propsOf(one(elementsOf(render().tree).filter((element) => propsOf(element).role === "slider" && propsOf(element)["aria-label"] === word)));
const keyOn = (word: string, key: string, shiftKey = false): void => (handleOf(word).onKeyDown as Fn)(keyEvent(key, shiftKey));
/** The timeline's box on the page: 1,000 px wide from 0. */
const BOX = Object.freeze({ left: 0, width: 1000 });
/**
 * Where a handle's middle stands on BOX, on the newest render: its value on the frame's length. Until the review of 11
 * Dec this read the length from the handle's aria-valuemax, which is now as far as that handle can go.
 */
function middleOf(word: string): number {
  const value = Number(handleOf(word)["aria-valuenow"]);
  const { frame } = shown();
  if (frame === null) throw new Error("no frame yet");
  return (BOX.width * value) / frame.trim.max;
}
/**
 * Drags a handle from its middle to x, each step on the newest render; let go there unless held. The move is sent even
 * to the spot of the press, as a pen's or a finger's can be (the review of 11 Dec): until then this helper skipped it.
 */
function drag(word: string, x: number, letGo = true): void {
  const held = new Set<unknown>();
  const element = {
    parentElement: { getBoundingClientRect: () => BOX }, hasPointerCapture: (id: unknown) => held.has(id),
    setPointerCapture: (id: unknown) => { held.add(id); }, releasePointerCapture: (id: unknown) => { held.delete(id); },
  };
  const at = (clientX: number) => ({ currentTarget: element, pointerId: 1, button: 0, clientX });
  (handleOf(word).onPointerDown as Fn)(at(middleOf(word)));
  (handleOf(word).onPointerMove as Fn)(at(x));
  if (letGo) (handleOf(word).onPointerUp as Fn)(at(x));
}
/** A click on the timeline at x: on the box that holds the track. */
function clickAt(x: number): void {
  const tree = render().tree;
  const track = one(elementsOf(tree).filter((element) => propsOf(element).role === "img"));
  const box = one(elementsOf(tree).filter((element) => [propsOf(element).children].flat(Infinity).includes(track)));
  (propsOf(box).onClick as Fn)({ clientX: x, currentTarget: { getBoundingClientRect: () => BOX } });
}
/** S3's moment: the handles dragged to 0:05 and 2:20. */
function s3Moment(): void {
  drag(START, (BOX.width * 5) / 146);
  drag(END, (BOX.width * 140) / 146);
}

beforeEach(() => {
  jest.clearAllMocks();
  (askConfirm as jest.Mock).mockImplementation(() => Promise.resolve(false));
  (browserLeaveTarget as jest.Mock).mockReturnValue({ addEventListener: jest.fn(), removeEventListener: jest.fn() });
  Object.assign(mockHooks, freshHooks());
});

describe("the typed times", () => {
  it("TR1 a typed time shows as it is typed and commits on Enter: the start moves, the video shows it, the box shows tenths", () => {
    const element = standIn(30);
    openWith(element);
    typeIn(START, "5");
    expect([draftNow(), boxOf(START).value, boxOf(END).value, editNow().trimStart]).toEqual([{ side: "start", text: "5" }, "5", "2:26.0", 0]);
    const enter = keyIn(START, "Enter");
    expect([editNow().trimStart, element.currentTime, draftNow(), boxOf(START).value, enter.preventDefault.mock.calls.length]).toEqual([5, 5, null, "0:05.0", 1]);
  });

  it("TR2 leaving the box commits too, the video left where it stands, and S3's moment reads as S2's bar", () => {
    const element = standIn();
    openWith(element);
    typeIn(START, "0:05");
    leave(START);
    typeIn(END, "2:20.0");
    leave(END);
    // The video went to the typed time here too until the review of 11 Dec, which found that the click that leaves a
    // box may be Set ... here or a mark, which then read the typed time: it stays at 0:00 now (TR15). Enter still moves
    // it (TR1).
    expect([editNow().trimStart, editNow().trimEnd, element.currentTime, draftNow(), boxOf(END).value]).toEqual([5, 140, 0, null, "2:20.0"]);
    // The bar is S2's, whole seconds as before (S3's notes): the typed times changed only the way the trim is set.
    expect(editorFrame(editNow(), [], 0).saveLine).toBe(`Start 0:05${DOT}End 2:20${DOT}New length 2:15`);
  });

  it("TR3 a time that can't be read, or lies past the video's end, puts the last good one back and moves nothing", () => {
    const element = standIn();
    openWith(element);
    typeIn(START, "0:05");
    keyIn(START, "Enter");
    const before = editNow();
    const sent = mockHooks.dispatched.length;
    element.currentTime = 70;
    const refused: ReadonlyArray<readonly [string, string, string]> = [
      [START, "abc", "0:05.0"], [START, "1:75", "0:05.0"], [START, "", "0:05.0"], [END, "2:26.1", "2:26.0"], [END, "3:00", "2:26.0"], [END, "-1", "2:26.0"],
    ];
    for (const [word, text, back] of refused) {
      typeIn(word, text);
      expect(boxOf(word).value).toBe(text);
      if (word === START) keyIn(word, "Enter");
      else leave(word);
      expect([editNow() === before, draftNow(), boxOf(word).value]).toEqual([true, null, back]);
    }
    expect([mockHooks.dispatched.length, element.currentTime]).toEqual([sent, 70]);
  });

  it("TR4 Escape puts the last good one back, and the editor stays open", async () => {
    openWith(standIn());
    typeIn(END, "1:00");
    const escape = keyIn(END, "Escape");
    await settle();
    expect([draftNow(), boxOf(END).value, editNow().trimEnd, escape.stopPropagation.mock.calls.length, onClose.mock.calls.length, (askConfirm as jest.Mock).mock.calls.length])
      .toEqual([null, "2:26.0", 146, 1, 0, 0]);
  });

  it("TR15 a box left for Set end here or Mark start commits its time, and the button reads where the video stood", () => {
    // The review of 11 Dec: the box's blur comes before the click, and it moved the video to the typed time, so Set end
    // here took 0:05.5 (half a second after the start typed) and left a half-second version.
    const element = standIn(140);
    openWith(element);
    typeIn(START, "0:05");
    leave(START);
    expect([editNow().trimStart, element.currentTime]).toEqual([5, 140]);
    press(EDITOR_WORDS.setEndHere);
    expect([editNow().trimStart, editNow().trimEnd, element.currentTime]).toEqual([5, 140, 140]);
    // Mark start the same way marks 2:20, not the 0:10 just typed.
    typeIn(START, "0:10");
    leave(START);
    press(EDITOR_WORDS.markStart);
    expect([editNow().trimStart, editNow().startMark, element.currentTime]).toEqual([10, 140, 140]);
  });
});

describe("the nudges, the keys and Set ... here", () => {
  it("TR5 a nudge moves its side a tenth, the video shows it, a playing edit stops; at the edges they are off", () => {
    const element = standIn();
    openWith(element);
    const names = [EDITOR_WORDS.startEarlier, EDITOR_WORDS.startLater, EDITOR_WORDS.endEarlier, EDITOR_WORDS.endLater];
    // Off by aria-disabled since the review of 11 Dec, not disabled, so the press that reaches an edge keeps the focus.
    const offs = (): readonly unknown[] => names.map((name) => [buttonOf(name)["aria-disabled"], buttonOf(name).disabled]);
    expect(offs()).toEqual([[true, undefined], [undefined, undefined], [undefined, undefined], [true, undefined]]);
    press(EDITOR_WORDS.playEdit);
    press(EDITOR_WORDS.startLater);
    expect([editNow().trimStart, element.currentTime, state().playing, element.pause.mock.calls.length]).toEqual([0.1, 0.1, false, 1]);
    press(EDITOR_WORDS.endEarlier);
    expect([editNow().trimEnd, element.currentTime, offs()]).toEqual([145.9, 145.9, names.map(() => [undefined, undefined])]);
    press(EDITOR_WORDS.startEarlier);
    press(EDITOR_WORDS.endLater);
    expect([editNow().trimStart, editNow().trimEnd, element.currentTime]).toEqual([0, 146, 146]);
    // Pressed again at the edge, now off but still focused and clickable, a nudge changes nothing and leaves the video
    // where it is; so does a press at an edge from an older tree, whose button was on.
    const sent = mockHooks.dispatched.length;
    element.currentTime = 30;
    press(EDITOR_WORDS.startEarlier);
    press(EDITOR_WORDS.endLater);
    shown().onTrim.nudge("start", -0.1);
    expect([mockHooks.dispatched.length, element.currentTime]).toEqual([sent, 30]);
  });

  it("TR6 Set start here and Set end here take where the video stands, in whole milliseconds, and leave it there", () => {
    const element = standIn(62.4371);
    openWith(element);
    press(EDITOR_WORDS.setStartHere);
    expect([editNow().trimStart, element.currentTime, boxOf(START).value]).toEqual([62.437, 62.4371, "1:02.4"]);
    element.currentTime = 100.25;
    press(EDITOR_WORDS.setEndHere);
    expect([editNow().trimEnd, element.currentTime, boxOf(END).value]).toEqual([100.25, 100.25, "1:40.3"]);
    // With no video standing, as with Mark start, nothing happens.
    videoProps(render().tree).onHandle(null);
    const before = editNow();
    press(EDITOR_WORDS.setStartHere);
    press(EDITOR_WORDS.setEndHere);
    expect(editNow()).toBe(before);
  });

  it("TR7 the handles' keys: ArrowRight a tenth, with Shift a second, Home and End as far as they go; the video shows each", () => {
    const element = standIn();
    openWith(element);
    keyOn(START, "ArrowRight");
    expect([editNow().trimStart, element.currentTime, handleOf(START)["aria-valuenow"], handleOf(START)["aria-valuetext"]]).toEqual([0.1, 0.1, 0.1, "0:00.1"]);
    keyOn(START, "ArrowRight", true);
    expect([editNow().trimStart, element.currentTime]).toEqual([1.1, 1.1]);
    keyOn(END, "ArrowLeft", true);
    keyOn(END, "ArrowDown");
    expect([editNow().trimEnd, element.currentTime, handleOf(END)["aria-valuetext"]]).toEqual([144.9, 144.9, "2:24.9"]);
    keyOn(END, "End");
    keyOn(START, "Home");
    expect([editNow().trimStart, editNow().trimEnd, element.currentTime]).toEqual([0, 146, 0]);
    // A key no handle takes never reaches the shell from the views; handed one, the shell changes nothing.
    const before = editNow();
    shown().onTrim.key("start", { key: "a", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
    expect(editNow()).toBe(before);
  });
});

describe("the handles and the timeline", () => {
  it("TR8 a drag moves the handle as far as the pointer went, and the video shows the spot: S3's moment", () => {
    const element = standIn();
    openWith(element);
    drag(START, (BOX.width * 5) / 146);
    expect([editNow().trimStart, element.currentTime]).toEqual([5, 5]);
    drag(END, (BOX.width * 140) / 146);
    expect([editNow().trimEnd, element.currentTime]).toEqual([140, 140]);
    // Where S3 draws them (editor-save.html:861, :862), the boxes reading 0:05.0 and 2:20.0.
    expect([handleOf(START).style, handleOf(END).style, boxOf(START).value, boxOf(END).value]).toEqual([{ left: "3.42%" }, { left: "95.89%" }, "0:05.0", "2:20.0"]);
    // Held but not moved, a handle moves nothing.
    const sent = mockHooks.dispatched.length;
    drag(START, (BOX.width * 5) / 146);
    expect(mockHooks.dispatched.length).toBe(sent);
  });

  it("TR9 a click on the timeline moves the video there and leaves the trim alone", () => {
    const element = standIn();
    openWith(element);
    s3Moment();
    const before = editNow();
    const sent = mockHooks.dispatched.length;
    // S3's click at 42.74%, which moved the video to 1:02.
    clickAt(427.4);
    expect([element.currentTime, editNow() === before, mockHooks.dispatched.length]).toEqual([62.4, true, sent]);
    // The next poll moves the playhead there; the handles stay where the trim is.
    mockDispatch({ type: "polled", time: 62.4, paused: true });
    expect([handleOf(START).style, handleOf(END).style]).toEqual([{ left: "3.42%" }, { left: "95.89%" }]);
    // With no video standing, a click does nothing.
    videoProps(render().tree).onHandle(null);
    clickAt(100);
    expect(element.currentTime).toBe(62.4);
  });

  it("TR14 a press whose pointer moves on the very spot keeps a time off the tenths exact, and the video where it stands", () => {
    // The review of 11 Dec: a pen's pressure or a finger's contact changing sends a pointermove on the spot, which read
    // the handle's own place rounded to the tenth, so 62.437 s became 62.4 s, the video jumped and Save turned on.
    const element = standIn(62.4371);
    openWith(element);
    press(EDITOR_WORDS.setStartHere);
    const set = editNow();
    const sent = mockHooks.dispatched.length;
    drag(START, middleOf(START));
    expect([editNow() === set, editNow().trimStart, element.currentTime, mockHooks.dispatched.length]).toEqual([true, 62.437, 62.4371, sent]);
    // A drag that does go its 3 px moves it the whole way, and the video shows the spot: 10 px of 1,000 is 1.46 s.
    drag(START, middleOf(START) + 10);
    expect([editNow().trimStart, element.currentTime]).toEqual([63.9, 63.9]);
  });

  it("TR16 the handle with the keyboard's focus is drawn over the other only where it can move away: Home on the end, End on the start", () => {
    // The verify of 11 Dec: Home on the End handle held the end half a second after the start at 0, and Shift+Tab gave
    // the start the focus, which drew it over the end (focus-visible:z-[2]), though only the end could move.
    openWith(standIn());
    const lifted = (word: string): boolean => String(handleOf(word).className).split(" ").includes("focus-visible:z-[2]");
    keyOn(END, "Home");
    expect([editNow().trimStart, editNow().trimEnd, lifted(START), lifted(END)]).toEqual([0, 0.5, false, true]);
    // The mirror at the video's end: End on the start holds it half a second before an end at 2:26, which can't move.
    keyOn(END, "End");
    keyOn(START, "End");
    expect([editNow().trimStart, editNow().trimEnd, lifted(START), lifted(END)]).toEqual([145.5, 146, true, false]);
  });
});

describe("the rules every input keeps", () => {
  it("TR10 the start stays half a second before the end, and the end half a second after the start, from every input", () => {
    const element = standIn();
    openWith(element);
    s3Moment();
    // Each input from S3's moment, 0:05 to 2:20, typed back before it.
    const fromEach = (inputs: readonly (() => void)[]): readonly (readonly number[])[] => inputs.map((input) => {
      typeIn(START, "0:05");
      keyIn(START, "Enter");
      typeIn(END, "2:20");
      keyIn(END, "Enter");
      input();
      return [editNow().trimStart, editNow().trimEnd];
    });
    const starts = fromEach([
      () => { typeIn(START, "2:25"); keyIn(START, "Enter"); }, () => keyOn(START, "End"), () => drag(START, BOX.width),
      () => { element.currentTime = 145; press(EDITOR_WORDS.setStartHere); }, () => { typeIn(START, "2:19.4"); leave(START); press(EDITOR_WORDS.startLater); press(EDITOR_WORDS.startLater); },
    ]);
    expect(starts).toEqual(starts.map(() => [140 - TRIM_GAP_SECONDS, 140]));
    const ends = fromEach([
      () => { typeIn(END, "0:01"); keyIn(END, "Enter"); }, () => keyOn(END, "Home"), () => drag(END, 0),
      () => { element.currentTime = 2; press(EDITOR_WORDS.setEndHere); }, () => { typeIn(END, "0:05.6"); leave(END); press(EDITOR_WORDS.endEarlier); press(EDITOR_WORDS.endEarlier); },
    ]);
    expect(ends).toEqual(ends.map(() => [5, 5 + TRIM_GAP_SECONDS]));
    // There, the nudge toward the other end is off: by aria-disabled since the review of 11 Dec, so it keeps the focus.
    expect([buttonOf(EDITOR_WORDS.endEarlier)["aria-disabled"], buttonOf(EDITOR_WORDS.startLater)["aria-disabled"]]).toEqual([true, true]);
  });

  it("TR11 an untouched editor stays as it opened: Save stays off, nothing is held, and Close asks nothing", async () => {
    const element = standIn(42);
    openWith(element, { originalMs: ORIGINAL_MS, kept: LIVE_KEPT });
    const opened = editNow();
    expect([boxOf(START).value, boxOf(END).value]).toEqual(["0:04.0", "12:31.0"]);
    // Passing through both boxes, Enter with nothing typed, the shown times typed back, a handle pressed and let go,
    // a key no handle takes, and a click on the timeline.
    leave(START);
    keyIn(END, "Enter");
    typeIn(START, "0:04.0");
    keyIn(START, "Enter");
    typeIn(END, "12:31");
    leave(END);
    typeIn(START, "4");
    leave(START);
    drag(START, (BOX.width * 4) / 761);
    keyOn(END, "Tab");
    clickAt(500);
    const after = render();
    expect([editNow() === opened, editNow().trimStart, editNow().trimEnd, element.currentTime]).toEqual([true, 4, 751, 380.5]);
    expect([buttonOf(EDITOR_WORDS.save)["aria-disabled"], after.effects[LEAVE_BOX].deps, after.effects[HOLD].deps]).toEqual([true, [false], [null]]);
    press(EDITOR_WORDS.close);
    await settle();
    expect([(askConfirm as jest.Mock).mock.calls.length, onClose.mock.calls.length, makeVersion.mock.calls.length]).toEqual([0, 1, 0]);
    // The same video opened afresh is the very edit the tutor left.
    expect(opened).toEqual(openEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS));
  });

  it("TR12 before the first session no handler changes anything: there is no edit to step from, and nothing is sent", () => {
    // The views draw no trim then; a handler kept from that first render still finds no edit, as the cut steps don't.
    render();
    const first = shown();
    first.onTrim.move("start", 10);
    first.onTrim.nudge("end", -0.1);
    first.onTrim.type("start", "0:10");
    first.onCut();
    first.onGoBack();
    first.onTryAgain();
    expect([state().edit, mockHooks.dispatched, makeVersion.mock.calls]).toEqual([null, [], []]);
    // Opened afterwards, the edit is the video's own.
    openWith(standIn());
    expect(editNow()).toEqual(openEdit(S3_SOURCE, CAP_SECONDS));
  });

  it("TR13 a trim from any input is a change: Save turns on with S2's line, and Close asks first", async () => {
    openWith(standIn());
    s3Moment();
    const after = render();
    expect([buttonOf(EDITOR_WORDS.save)["aria-disabled"], after.effects[LEAVE_BOX].deps]).toEqual([undefined, [true]]);
    press(EDITOR_WORDS.close);
    await settle();
    expect([(askConfirm as jest.Mock).mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0]);
  });
});
