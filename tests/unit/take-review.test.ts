// R1's take and its trim, in the shell (board row TK; the trim mock of 11 Dec, recorder-trim.html, R1 and R2; the TK
// design's T12, D10 and D11): the take's video ref, the seek that makes a take of unknown length seekable, the
// playhead's poll, Play the edit from the start handle on the editor's engine, a change of the trim that stops it, the
// text typed in a time box, and the trim's handlers (trim-handlers.ts) over the recorder's trim. Jest has no DOM here,
// so the setup follows tests/unit/lesson-video-editor-trim.test.ts: the stand-in hooks (useReducer, useRef and
// useState by call order, useEffect written down), a stand-in for the play engine, the views watched around the real
// ones, so a test reads what they were handed, and a stand-in window for the effects. The trim is a stand-in for
// useTakeTrim's handle, built from that module's own helpers, so a step applies to the newest trim as the hook's does.
import * as React from "react";
import { isValidElement, type DependencyList, type EffectCallback, type ReactElement, type ReactNode } from "react";
import { TakeReview, type TakeReviewProps } from "@/components/tutor/take-review";
import { takeReviewView, type TakeReviewViewProps } from "@/components/tutor/take-review-views";
import { resetTrim, type TakeTrimHandle } from "@/components/tutor/take-trim-state";
import { TAKE_TRIM } from "@/lib/uploads/take-words";
import type { Edit } from "@/lib/video/edit-cuts";
import type { ShellAction, ShellState } from "@/lib/video/editor-shell";
import { EDITOR_WORDS } from "@/lib/video/editor-words";
import { playEdit } from "@/lib/video/play-edit";
import { openTakeTrim, wireTrim } from "@/lib/video/take-trim-frame";
import { moveTrim } from "@/lib/video/trim-input";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Slot = { current: unknown };
type State = ShellState<true, never>;
type Action = ShellAction<true, never>;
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

jest.mock("@/lib/video/play-edit", () => ({ playEdit: jest.fn(() => jest.fn()) }));
// Watched around the real one: what the views are handed, the ref and the handlers included.
jest.mock("@/components/tutor/take-review-views", () => {
  const actual = jest.requireActual<typeof import("@/components/tutor/take-review-views")>("@/components/tutor/take-review-views");
  return { ...actual, takeReviewView: jest.fn(actual.takeReviewView) };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const URL = "blob:http://localhost:3000/5d1c7a2e-0f4b-4c8e-9a61-2b3c4d5e6f70";
/** The mock's take, 12:41, under the dev account's cap. */
const TAKE_SECONDS = 761;
const CAP = 1800;
const PUT = React.createElement("div", { id: "put-box" }, "Put it in your lesson");
/** The shell's effects, in the order it asks for them: the playhead's poll, then Play the edit's engine. */
const POLL = 0;
const PLAY = 1;
/** The far seek that makes the browser work a take's length out (video-editor.tsx's onMetadata). */
const FAR = 1e9;

type Props = Readonly<Record<string, unknown>>;
type Fn = (event?: unknown) => void;
type Rendered = { readonly tree: ReactElement; readonly effects: readonly AskedEffect[] };
/** The take's video as the browser gives it: what the engine, the poll, the handlers and the seek read and move. */
type StandIn = {
  currentTime: number; duration: number; paused: boolean; ended: boolean; seeking: boolean; readyState: number;
  play: jest.Mock; pause: jest.Mock; addEventListener: jest.Mock; removeEventListener: jest.Mock;
};
const standIn = (currentTime = 0, duration = TAKE_SECONDS): StandIn => ({
  currentTime, duration, paused: true, ended: false, seeking: false, readyState: 4, play: jest.fn(() => Promise.resolve()), pause: jest.fn(),
  addEventListener: jest.fn(), removeEventListener: jest.fn(),
});

function opened(): Edit {
  const edit = openTakeTrim(TAKE_SECONDS, CAP);
  if (edit === null) throw new Error("no trim for the mock's take");
  return edit;
}
/** R2's moment: the handles moved to 0:04 and 12:31. */
const trimmed = (): Edit => moveTrim(moveTrim(opened(), "start", 4), "end", 751);

/**
 * A stand-in for useTakeTrim's handle, as the hook gives it: edit is the trim a render draws; change steps from the
 * newest and answers null for a step that changes nothing; reset opens the trim whole again (resetTrim); wire is
 * wireTrim's. Each call is written down.
 */
let trimNow: Edit;
let changed: Edit[];
const handle = (): TakeTrimHandle => {
  const change = (step: (current: Edit) => Edit): Edit | null => {
    const next = step(trimNow);
    if (next === trimNow) return null;
    trimNow = next;
    changed.push(next);
    return next;
  };
  return { edit: trimNow, change, reset: () => change(resetTrim), wire: () => wireTrim(trimNow, CAP) };
};

let waiting = false;
function render(): Rendered {
  mockHooks.next = 0;
  mockHooks.nextState = 0;
  const before = mockHooks.effects.length;
  const props: TakeReviewProps = { url: URL, trim: handle(), waiting, put: PUT };
  const tree = TakeReview(props);
  return { tree, effects: mockHooks.effects.slice(before) };
}
const state = (): State => {
  if (mockHooks.state === undefined) throw new Error("no state yet");
  return mockHooks.state;
};
const lastInput = (mock: unknown): Record<string, unknown> => {
  const { calls } = (mock as jest.Mock).mock;
  return calls[calls.length - 1][0] as Record<string, unknown>;
};
/** What the views were handed at the newest render. */
const shown = (): TakeReviewViewProps => lastInput(takeReviewView) as unknown as TakeReviewViewProps;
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
/** The button the newest render draws with this text or this name. */
const buttonOf = (name: string): Props => propsOf(one(elementsOf(render().tree).filter((each) =>
  (each.type === "button" || propsOf(each).variant !== undefined) && (textIn(each) === name || propsOf(each)["aria-label"] === name))));
const press = (name: string): void => (buttonOf(name).onClick as Fn)();
/** The time box a row's label names, on the newest render. */
function boxOf(word: string): Props {
  const tree = render().tree;
  const label = one(elementsOf(tree).filter((element) => element.type === "label" && textIn(element) === word));
  return propsOf(one(elementsOf(tree).filter((element) => element.type === "input" && propsOf(element).id === propsOf(label).htmlFor)));
}
/** The take's video on the newest render. */
const videoOf = (): Props => propsOf(one(elementsOf(render().tree).filter((element) => element.type === "video")));
/** The browser setting the shell's ref on the take's video, as it does once the video is on the page. */
function standing(element: StandIn | null): void {
  render();
  (shown().video as { current: unknown }).current = element;
}

/** Whether React would run an effect again: it compares each dependency with Object.is. */
function rerunsFor(before: DependencyList | undefined, after: DependencyList | undefined): boolean {
  if (before === undefined || after === undefined || before.length !== after.length) return true;
  return before.some((dependency, index) => !Object.is(dependency, after[index]));
}

type Win = { readonly setInterval: jest.Mock; readonly clearInterval: jest.Mock; readonly setTimeout: jest.Mock; readonly clearTimeout: jest.Mock };
// Runs something with a stand-in window on the global object, where the effects find it in a browser, then takes it
// away again: a server render has none.
function onPage<T>(act: (win: Win) => T): T {
  const win: Win = { setInterval: jest.fn(() => 31), clearInterval: jest.fn(), setTimeout: jest.fn(), clearTimeout: jest.fn() };
  const saved = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  try {
    return act(win);
  } finally {
    if (saved === undefined) Reflect.deleteProperty(globalThis, "window");
    else Object.defineProperty(globalThis, "window", saved);
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(mockHooks, freshHooks());
  trimNow = opened();
  changed = [];
  waiting = false;
});

describe("R1's take and its trim, in the shell", () => {
  it("hands the views the take, its ref, the trim's frame at the playhead, the draft, the wait and the put box", () => {
    const first = render();
    const props = shown();
    expect([props.url, props.video, props.draft, props.waiting, props.playing, props.put]).toEqual([URL, { current: null }, null, false, false, PUT]);
    // The frame is the trim's own (take-trim-frame.ts), with the playhead at 0:00 before the first poll.
    expect([props.frame.label, props.frame.canReset, props.frame.keptSpans]).toEqual(["Timeline, 12:41 in all: playhead at 0:00. Edited length 12:41.", false, [{ start: 0, end: 761 }]]);
    // The video is drawn with the very ref the shell reads, and the same ref at every render.
    expect((one(elementsOf(first.tree).filter((element) => element.type === "video")) as unknown as { readonly ref: unknown }).ref).toBe(props.video);
    render();
    expect(shown().video).toBe(props.video);
    // The poll once, for good, and the engine keyed on the play alone.
    expect(first.effects.map(({ deps }) => deps)).toEqual([[], [false]]);
    // The wait is TakePanel's: a press out, or the lesson not found.
    waiting = true;
    render();
    expect(shown().waiting).toBe(true);
  });

  it("Play the edit seeks the take to the start handle, then runs the editor's engine on the kept part with the window's timers", () => {
    trimNow = trimmed();
    const element = standIn(300);
    standing(element);
    const shownFirst = render();
    expect(shownFirst.effects[PLAY].effect()).toBeUndefined();
    press(EDITOR_WORDS.playEdit);
    // D10: from the start handle, 0:04, not from where the take stood; the engine plays from where the video stands.
    expect([element.currentTime, state().playing]).toEqual([4, true]);
    const playing = render();
    expect(playing.effects[PLAY].deps).toEqual([true]);
    expect(rerunsFor(shownFirst.effects[PLAY].deps, playing.effects[PLAY].deps)).toBe(true);
    const { win, stop } = onPage((stand) => ({ win: stand, stop: playing.effects[PLAY].effect() }));
    const input = lastInput(playEdit);
    expect(input).toEqual({ media: expect.any(Function), kept: [{ start: 4, end: 751 }], setTimer: win.setTimeout, clearTimer: win.clearTimeout, onDone: expect.any(Function) });
    expect([(input.media as () => unknown)(), stop]).toEqual([element, (playEdit as jest.Mock).mock.results[0].value]);
    // While it plays, Play the edit is off, with no handler; a poll doesn't restart the engine.
    expect([buttonOf(EDITOR_WORDS.playEdit)["aria-disabled"], buttonOf(EDITOR_WORDS.playEdit).onClick, shown().playing]).toEqual([true, undefined, true]);
    expect(rerunsFor(playing.effects[PLAY].deps, render().effects[PLAY].deps)).toBe(false);
    // The engine's end ends the play, and Play the edit is on again.
    (input.onDone as () => void)();
    expect([state().playing, typeof buttonOf(EDITOR_WORDS.playEdit).onClick]).toEqual([false, "function"]);
    // A second press before the next render, from the same tree, plays nothing more: it would seek the take back.
    const twice = buttonOf(EDITOR_WORDS.playEdit).onClick as Fn;
    twice();
    element.currentTime = 100;
    twice();
    expect([element.currentTime, mockHooks.dispatched.filter((action) => action.type === "playEdit").length]).toEqual([100, 2]);
  });

  it("with nothing trimmed, Play the edit plays the whole take from its start; with no video standing it does nothing", () => {
    const element = standIn(300);
    standing(element);
    press(EDITOR_WORDS.playEdit);
    expect([element.currentTime, state().playing]).toEqual([0, true]);
    const shownPlaying = render();
    onPage(() => shownPlaying.effects[PLAY].effect());
    expect(lastInput(playEdit).kept).toEqual([{ start: 0, end: 761 }]);
    // No video on the page yet: nothing to seek or play, so nothing happens.
    Object.assign(mockHooks, freshHooks());
    standing(null);
    press(EDITOR_WORDS.playEdit);
    expect([state().playing, mockHooks.dispatched]).toEqual([false, []]);
  });

  it("a change of the trim stops the play: the take pauses, the engine's effect ends, and the video shows the moved end", () => {
    const element = standIn(300);
    standing(element);
    press(EDITOR_WORDS.playEdit);
    const playing = render();
    element.paused = false;
    // A step that changes nothing (the start can't go earlier than 0:00) leaves the edit playing.
    press(EDITOR_WORDS.startEarlier);
    expect([changed.length, element.pause.mock.calls.length, state().playing]).toEqual([0, 0, true]);
    // One that moves the start: the take pauses, the play ends, so React stops the engine, and the video shows 0:00.1.
    press(EDITOR_WORDS.startLater);
    expect([changed.length, element.pause.mock.calls.length, state().playing, element.currentTime]).toEqual([1, 1, false, 0.1]);
    expect(rerunsFor(playing.effects[PLAY].deps, render().effects[PLAY].deps)).toBe(true);
    // Reset is a change too: played again, then Reset, the trim is whole again and the play ends.
    press(EDITOR_WORDS.playEdit);
    expect(state().playing).toBe(true);
    press(TAKE_TRIM.reset);
    expect([trimNow, element.pause.mock.calls.length, state().playing]).toEqual([opened(), 2, false]);
    // A change while nothing plays pauses nothing.
    press(EDITOR_WORDS.endEarlier);
    expect([changed.length, element.pause.mock.calls.length]).toEqual([3, 2]);
  });

  it("a change ends the play even with no take standing, and a second Reset from the same tree, with nothing left to reset, stops nothing", () => {
    const element = standIn(300);
    standing(element);
    press(EDITOR_WORDS.playEdit);
    // The take's video gone from the page (its ref cleared) while the edit plays: a change still ends the play, and
    // nothing is paused or sought.
    (shown().video as { current: unknown }).current = null;
    press(EDITOR_WORDS.startLater);
    expect([state().playing, element.pause.mock.calls.length, trimNow.trimStart, element.currentTime]).toEqual([false, 0, 0.1, 0]);
    // Back on the page and playing again, Reset pressed twice before the next render: the first puts the trim back
    // whole and ends the play; the second finds the trim whole already, so it changes and stops nothing.
    (shown().video as { current: unknown }).current = element;
    press(EDITOR_WORDS.playEdit);
    const reset = buttonOf(TAKE_TRIM.reset).onClick as Fn;
    reset();
    reset();
    expect([trimNow, element.pause.mock.calls.length, changed.length, state().playing]).toEqual([opened(), 1, 2, false]);
  });

  it("the poll moves the playhead: four times a second on the window's interval, until the shell goes", () => {
    trimNow = trimmed();
    const element = standIn(380);
    standing(element);
    const { win, cleanup } = onPage((stand) => ({ win: stand, cleanup: render().effects[POLL].effect() as () => void }));
    expect(win.setInterval.mock.calls).toEqual([[expect.any(Function), 250]]);
    (win.setInterval.mock.calls[0][0] as () => void)();
    expect(mockHooks.dispatched[mockHooks.dispatched.length - 1]).toEqual({ type: "polled", time: 380, paused: true });
    // R2's moment: the playhead at 6:20, in the frame and in the track's text alternative.
    render();
    expect([state().position, shown().frame.playhead, shown().frame.label]).toEqual([380, 49.93, "Timeline, 12:41 in all: playhead at 6:20. Edited length 12:27."]);
    cleanup();
    expect(win.clearInterval.mock.calls).toEqual([[31]]);
  });

  it("a take whose length the browser doesn't know is sought far past its end once, so it can be sought, then back to its start", () => {
    const element = standIn(0, Number.POSITIVE_INFINITY);
    standing(element);
    (videoOf().onLoadedMetadata as Fn)();
    expect([element.currentTime, element.addEventListener.mock.calls]).toEqual([FAR, [["durationchange", expect.any(Function)]]]);
    const settle = element.addEventListener.mock.calls[0][1] as () => void;
    // Still unknown: it waits.
    settle();
    expect([element.currentTime, element.removeEventListener.mock.calls]).toEqual([FAR, []]);
    // Known: back to the start, and it stops listening. The timeline keeps the recorder's clock (D11).
    element.duration = 761.3;
    settle();
    expect([element.currentTime, element.removeEventListener.mock.calls]).toEqual([0, [["durationchange", settle]]]);
    expect(shown().frame.trim.max).toBe(761);
    // Once: the length read again changes nothing.
    element.duration = Number.NaN;
    (videoOf().onLoadedMetadata as Fn)();
    expect([element.currentTime, element.addEventListener.mock.calls.length]).toEqual([0, 1]);
  });

  it("a take whose length the browser knows is left where it is, and so is a video not yet standing", () => {
    const known = standIn(0, 761.2);
    standing(known);
    (videoOf().onLoadedMetadata as Fn)();
    expect([known.currentTime, known.addEventListener.mock.calls]).toEqual([0, []]);
    // A length of 0, or none (NaN), is not known.
    for (const duration of [0, Number.NaN]) {
      Object.assign(mockHooks, freshHooks());
      const unknown = standIn(0, duration);
      standing(unknown);
      (videoOf().onLoadedMetadata as Fn)();
      expect(unknown.currentTime).toBe(FAR);
    }
    Object.assign(mockHooks, freshHooks());
    standing(null);
    expect(() => (videoOf().onLoadedMetadata as Fn)()).not.toThrow();
  });

  it("the trim's handlers work on the recorder's trim and the take: a move shows its end, leaving a box keeps the take where it stands", () => {
    const element = standIn(200);
    standing(element);
    // A nudge moves the start, and the take shows it (trim-handlers.ts's move).
    press(EDITOR_WORDS.startLater);
    expect([trimNow.trimStart, element.currentTime]).toEqual([0.1, 0.1]);
    // Typing is the shell's draft, shown in its own box; leaving the box commits it, and the take stays where it stands.
    (boxOf(EDITOR_WORDS.endAt).onChange as Fn)({ target: { value: "12:00" } });
    const typing = boxOf(EDITOR_WORDS.endAt);
    expect([shown().draft, typing.value]).toEqual([{ side: "end", text: "12:00" }, "12:00"]);
    (typing.onBlur as Fn)();
    render();
    expect([trimNow.trimEnd, element.currentTime, shown().draft]).toEqual([720, 0.1, null]);
    // Set start here reads where the take stands.
    element.currentTime = 30;
    press(EDITOR_WORDS.setStartHere);
    expect([trimNow.trimStart, element.currentTime]).toEqual([30, 30]);
    // The Trim before upload box's parts are the recorder's: its legend, and Reset, on now that something is trimmed.
    expect([textIn(one(elementsOf(render().tree).filter((element2) => element2.type === "legend"))), typeof buttonOf(TAKE_TRIM.reset).onClick]).toEqual([TAKE_TRIM.legend, "function"]);
  });
});
