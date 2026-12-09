// What the controller's two test files share (inactivity.test.ts and inactivity-limits.test.ts,
// plan tasks 3.4 and 3.4-L3): the times, a stand-in for the session holds, and a controller over
// Jest's clock and timers, with the shared stamp as a variable behind two mock functions and the
// session read and the sign-out as mock functions. Each test file turns the fake timers on and off
// itself, in its own beforeEach and afterEach.
import { createInactivityGuard, type GuardDependencies } from "@/lib/session/inactivity";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
// Saturday 5 December 2026, 09:00:00 UTC.
export const START = Date.UTC(2026, 11, 5, 9, 0, 0);

/**
 * A stand-in for the session holds: the longest limit among the holds taken, or null for none, and
 * the listeners told when it is set.
 */
export function makeHolds(initialLimit: number | null) {
  let limit = initialLimit;
  let listeners: readonly (() => void)[] = [];
  return {
    subscribe(listener: () => void): () => void {
      listeners = [...listeners, listener];
      return () => {
        listeners = listeners.filter((each) => each !== listener);
      };
    },
    holdLimit: (): number | null => limit,
    /** Sets the limit and tells every listener, as a hold or a release does. */
    set(next: number | null): void {
      limit = next;
      listeners.forEach((listener) => listener());
    },
    /** Sets the limit and tells no one. */
    quietly(next: number | null): void {
      limit = next;
    },
    listeners: (): readonly (() => void)[] => listeners,
  };
}

export type Options = {
  /** The limit of a hold already taken when the guard starts, or null for none. */
  readonly held?: number | null;
  readonly stamp?: string | null;
  /** Storage, the session read and the sign-out all throw, as a blocked browser API does. */
  readonly failing?: boolean;
  readonly setTimer?: GuardDependencies["setTimer"];
};

/** A controller that starts now, with what it reaches the world through. */
export function setup({ held = null, stamp = null, failing = false, setTimer }: Options = {}) {
  let stored = stamp;
  const holds = makeHolds(held);
  const blocked = (): never => {
    throw new Error("blocked");
  };
  const readShared = jest.fn<string | null, []>(() => (failing ? blocked() : stored));
  const writeShared = jest.fn<void, [string]>((value) => {
    if (failing) blocked();
    stored = value;
  });
  const refresh = jest.fn<void, []>(() => {
    if (failing) blocked();
  });
  const signOut = jest.fn<void, []>(() => {
    if (failing) blocked();
  });
  const deps: GuardDependencies = {
    now: () => Date.now(),
    setTimer: setTimer ?? ((run, ms) => setTimeout(run, ms)),
    clearTimer: (timer) => clearTimeout(timer),
    readShared,
    writeShared,
    refresh,
    signOut,
    subscribeHolds: (listener) => holds.subscribe(listener),
    holdLimit: holds.holdLimit,
  };
  const guard = createInactivityGuard(deps);
  const setStamp = (value: string | null): void => {
    stored = value;
  };
  return { guard, holds, readShared, writeShared, refresh, signOut, setStamp };
}

/** Moves the clock to the given time after START, running every timer due by then on the way. */
export function advanceTo(offset: number): void {
  jest.advanceTimersByTime(START + offset - Date.now());
}
