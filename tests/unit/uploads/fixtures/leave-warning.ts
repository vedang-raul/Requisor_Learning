// The stand-ins the leave warning's tests share (plan task 3.5): leave-warning.test.ts and
// uploads-provider-leave.test.ts. The source is 3.2a's real store, driven by hand, with a listener
// set that tells its listeners only when the state object changes, as 3.2a's controller does. The
// target is a stand-in window. It writes down each add and remove, and keeps one Set of listeners
// per event type, so a second add of the same function for the same type keeps one, as the DOM
// does. It writes down any options a call is given as well, so a test that expects exactly
// "add beforeunload" also pins that there were none: the DOM keys a listener on its capture flag
// too, and drops a once listener after its first event, and these Sets model neither. Jest runs
// in node, with no DOM, and Node's own Event can't stand in for beforeunload: it treats
// returnValue as the old boolean, which reads false once preventDefault has run and ignores a
// true. So leave() hands the listeners a plain object. Nothing here names leave-warning.ts, so
// the provider test fails on its own while the provider has no warning.
import type { RunOutcome, UploadsEvent, UploadsState } from "@/lib/uploads/types";
import { applyUploadsEvent, emptyUploads } from "@/lib/uploads/uploads-store";

export const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
export const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
export const THIRD_ASSET = "c4d5e6f7-0819-4a2b-9c3d-4e5f60718293";
const LESSON = "intro-course-lesson-1";
// Friday 4 December 2026, 12:00:00 UTC.
const T = Date.UTC(2026, 11, 4, 12, 0, 0);

/** An upload of this tab starts sending its parts, once its create call has answered. */
export const started = (assetId: string) =>
  ({
    type: "started",
    upload: { assetId, lessonId: LESSON, fileName: "lecture.mp4", sizeBytes: 1000, source: "file" },
    at: T,
  }) satisfies UploadsEvent;

/** Progress of a sending upload. */
export const progressed = (assetId: string, uploadedBytes: number) =>
  ({ type: "progressed", assetId, uploadedBytes }) satisfies UploadsEvent;

/** The upload's run ended, as the outcome says. */
export const finished = (assetId: string, outcome: RunOutcome) =>
  ({ type: "finished", assetId, outcome, at: T + 1000 }) satisfies UploadsEvent;

/** One outcome for each end 3.2a keeps, by name. Each but uploaded, which has no parts list, holds none. */
export const ENDS: ReadonlyArray<readonly [end: string, outcome: RunOutcome]> = [
  ["uploaded", { kind: "uploaded" }],
  ["refused (forbidden, 403)", { kind: "refused", reason: "forbidden", rejectReason: null, httpStatus: 403, done: [] }],
  ["stopped by the network (offline)", { kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [] }],
  ["stopped as signed_out", { kind: "stopped", why: "signed_out", reason: "signed_out", retryAfterMs: null, done: [] }],
  ["stopped as locked", { kind: "stopped", why: "locked", reason: null, retryAfterMs: null, done: [] }],
  ["canceled", { kind: "canceled", done: [] }],
];

/** What the warning reads of a controller, over 3.2a's real store, and what the tests drive it with. */
export type UploadsByHand = {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => UploadsState;
  /** Applies the event, and tells every listener when the state object changed. */
  readonly apply: (event: UploadsEvent) => void;
  readonly subscriberCount: () => number;
};

export function makeUploadSource(): UploadsByHand {
  const listeners = new Set<() => void>();
  let state = emptyUploads();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    apply: (event) => {
      const next = applyUploadsEvent(state, event);
      if (next === state) return;
      state = next;
      for (const listener of [...listeners]) listener();
    },
    subscriberCount: () => listeners.size,
  };
}

/** The plain event leave() hands each beforeunload listener, as a browser's starts out. */
export type HandedEvent = { readonly preventDefault: jest.Mock<void, []>; returnValue: unknown };

/** A stand-in window, and what it saw. */
export type LeaveTargetByHand = {
  /** What the warning is handed: the window's two listener methods. */
  readonly target: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /** Each call so far, in order, as "add <type>" or "remove <type>", then any options it was given, as JSON. */
  readonly calls: () => readonly string[];
  /** How many beforeunload listeners it holds now: the size of the tests' "Set". */
  readonly listenerCount: () => number;
  /** The page unloads: every beforeunload listener gets one plain event, which comes back. */
  readonly leave: () => HandedEvent;
};

/** A call's options as the calls list writes them: nothing when none were given, else a space and their JSON. */
const optionsWritten = (options: unknown): string => (options === undefined ? "" : ` ${JSON.stringify(options)}`);

export function makeLeaveTarget(): LeaveTargetByHand {
  const calls: string[] = [];
  const byType = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const listenersOf = (type: string): Set<EventListenerOrEventListenerObject> => {
    const known = byType.get(type);
    if (known !== undefined) return known;
    const fresh = new Set<EventListenerOrEventListenerObject>();
    byType.set(type, fresh);
    return fresh;
  };
  const target: LeaveTargetByHand["target"] = {
    addEventListener: (type, listener, options) => {
      calls.push(`add ${type}${optionsWritten(options)}`);
      if (listener !== null) listenersOf(type).add(listener);
    },
    removeEventListener: (type, listener, options) => {
      calls.push(`remove ${type}${optionsWritten(options)}`);
      if (listener !== null) listenersOf(type).delete(listener);
    },
  };
  return {
    target,
    calls: () => [...calls],
    listenerCount: () => listenersOf("beforeunload").size,
    leave: () => {
      const event: HandedEvent = { preventDefault: jest.fn<void, []>(), returnValue: "" };
      // Cast, since tsc checks tests: the listeners take an Event, and this plain object stands in for one.
      const handed = event as unknown as Event;
      for (const listener of listenersOf("beforeunload")) {
        if (typeof listener === "function") listener(handed);
        else listener.handleEvent(handed);
      }
      return event;
    },
  };
}
