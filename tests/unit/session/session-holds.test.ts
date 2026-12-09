// The session holds (plan tasks 3.4 and 3.4-L3): what in this tab keeps the session alive, such
// as the recorder while a take is recording or paused, each hold with a limit of its own; the hook
// that holds while it has a limit; and the input reported from a window the tab cannot hear, the
// recorder's floating one. Jest runs in node, with no DOM, and a server render runs no effect, so
// a stand-in useEffect writes down each effect and its dependency list, and the tests run them as
// React does once the component is on the page (hls-player-effect.test.ts does the same). The
// module's holds and subscribers live as long as the test file, so every hold a test takes is
// released after it, and every subscription it makes through listen() is stopped, even when it
// fails. Limits are written out rather than taken from inactivity.ts's constants: 3,600,000 ms is
// a paused take's hour and 16,200,000 ms a recording's 4 hours 30 minutes.
import { createElement, type DependencyList, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  holdSession, reportSessionInput, sessionHoldLimit, subscribeSessionHolds, subscribeSessionInput, useSessionHold, watchSessionInput,
} from "@/lib/session/session-holds";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };

// Each effect a component asks React for, in order.
const mockEffects: AskedEffect[] = [];
jest.mock("react", () => ({
  ...jest.requireActual<typeof import("react")>("react"),
  useEffect: (effect: EffectCallback, deps?: DependencyList): void => {
    mockEffects.push({ effect, deps });
  },
}));

const releases: (() => void)[] = [];
const stops: (() => void)[] = [];

/** Takes a hold that the test releases, or afterEach does. */
function take(limitMs: number): () => void {
  const release = holdSession(limitMs);
  releases.push(release);
  return release;
}

/** Keeps a subscription's stop for afterEach, and hands it back for the test to call. */
function listen(stop: () => void): () => void {
  stops.push(stop);
  return stop;
}

afterEach(() => {
  releases.splice(0).forEach((release) => release());
  stops.splice(0).forEach((stop) => stop());
});

function Probe({ limitMs }: { readonly limitMs: number | null }): null {
  useSessionHold(limitMs);
  return null;
}

/** The one effect a render of the probe asks for. */
function effectFor(limitMs: number | null): AskedEffect {
  const before = mockEffects.length;
  renderToStaticMarkup(createElement(Probe, { limitMs }));
  const effects = mockEffects.slice(before);
  expect(effects).toHaveLength(1);
  return effects[0];
}

/** Runs an effect that must take a hold, and hands back its cleanup, which afterEach runs too. */
function runHolding(asked: AskedEffect): () => void {
  const cleanup = asked.effect();
  if (typeof cleanup !== "function") throw new Error("the effect with a limit returned no cleanup");
  releases.push(cleanup);
  return cleanup;
}

describe("session holds", () => {
  it("counts holds, and each release counts once", () => {
    expect(sessionHoldLimit()).toBeNull();
    const first = take(3_600_000);
    const second = take(3_600_000);
    expect(sessionHoldLimit()).toBe(3_600_000);
    first();
    first();
    expect(sessionHoldLimit()).toBe(3_600_000);
    second();
    expect(sessionHoldLimit()).toBeNull();
  });

  // Each hold is an entry of its own. A release that went by the limit's value would take every
  // hold of that limit with it; here the later hold goes first.
  it("two holds of the same limit: releasing one leaves the other", () => {
    const first = take(16_200_000);
    const second = take(16_200_000);
    second();
    expect(sessionHoldLimit()).toBe(16_200_000);
    second();
    expect(sessionHoldLimit()).toBe(16_200_000);
    first();
    expect(sessionHoldLimit()).toBeNull();
  });

  it("tells each subscriber about every hold and release until it unsubscribes", () => {
    // What the listener sees when it is told: the holds have already changed.
    const seen: (number | null)[] = [];
    const listener = jest.fn(() => {
      seen.push(sessionHoldLimit());
    });
    const other = jest.fn();
    const stop = listen(subscribeSessionHolds(listener));
    const stopOther = listen(subscribeSessionHolds(other));
    // The same function a second time is a subscriber of its own, which the first stop leaves.
    const stopAgain = listen(subscribeSessionHolds(other));
    const release = take(3_600_000);
    expect(listener).toHaveBeenCalledTimes(1);
    release();
    expect(listener).toHaveBeenCalledTimes(2);
    release();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([3_600_000, null]);
    stop();
    stopOther();
    take(3_600_000);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(5);
    stopAgain();
    take(3_600_000);
    expect(other).toHaveBeenCalledTimes(5);
  });

  it("each hold carries its limit, and the longest one taken counts", () => {
    // What a subscriber reads at each step: it is told once the holds have changed.
    const seen: (number | null)[] = [];
    listen(subscribeSessionHolds(() => {
      seen.push(sessionHoldLimit());
    }));
    const hour = take(3_600_000);
    const long = take(16_200_000);
    expect(sessionHoldLimit()).toBe(16_200_000);
    long();
    expect(sessionHoldLimit()).toBe(3_600_000);
    hour();
    expect(sessionHoldLimit()).toBeNull();
    expect(seen).toEqual([3_600_000, 16_200_000, 3_600_000, null]);
    // The other order: in the one above, the last limit taken is also the longest at every step.
    const longFirst = take(16_200_000);
    const hourOnTop = take(3_600_000);
    expect(sessionHoldLimit()).toBe(16_200_000);
    hourOnTop();
    expect(sessionHoldLimit()).toBe(16_200_000);
    longFirst();
    expect(sessionHoldLimit()).toBeNull();
    expect(seen.slice(4)).toEqual([16_200_000, 16_200_000, 16_200_000, null]);
  });

  it("refuses a limit that is not a positive, finite number", () => {
    const listener = jest.fn();
    listen(subscribeSessionHolds(listener));
    // The string is a number's digits: a check that turned its argument into a number first would
    // let it in.
    const refused: readonly unknown[] = [Number.NaN, 0, -1, Number.POSITIVE_INFINITY, "3600000"];
    const outcomes = refused.map((limit) => {
      const named = `${typeof limit} ${String(limit)}`;
      try {
        releases.push(holdSession(limit as number));
        return `${named}: taken`;
      } catch (error) {
        return `${named}: ${error instanceof TypeError ? "TypeError" : "another error"}, limit ${String(sessionHoldLimit())}`;
      }
    });
    expect(outcomes).toEqual([
      "number NaN: TypeError, limit null",
      "number 0: TypeError, limit null",
      "number -1: TypeError, limit null",
      "number Infinity: TypeError, limit null",
      "string 3600000: TypeError, limit null",
    ]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("useSessionHold holds while it has a limit and releases in its cleanup, keyed on the limit alone", () => {
    const paused = effectFor(3_600_000);
    const long = effectFor(16_200_000);
    const none = effectFor(null);
    // toStrictEqual, since toEqual matches a missing item to an undefined one.
    expect(paused.deps).toStrictEqual([3_600_000]);
    expect(long.deps).toStrictEqual([16_200_000]);
    expect(none.deps).toStrictEqual([null]);
    const cleanup = runHolding(paused);
    expect(sessionHoldLimit()).toBe(3_600_000);
    cleanup();
    expect(sessionHoldLimit()).toBeNull();
    expect(none.effect()).toBeUndefined();
    expect(sessionHoldLimit()).toBeNull();
    // Pause, as React runs a changed dependency: the old effect's cleanup, then the new effect.
    const endLong = runHolding(long);
    expect(sessionHoldLimit()).toBe(16_200_000);
    endLong();
    const endPaused = runHolding(paused);
    expect(sessionHoldLimit()).toBe(3_600_000);
    endPaused();
    expect(sessionHoldLimit()).toBeNull();
  });

  it("reported input reaches each subscriber until it unsubscribes", () => {
    const listener = jest.fn();
    const other = jest.fn();
    const holdsListener = jest.fn();
    const stop = listen(subscribeSessionInput(listener));
    // The same function a second time is a subscriber of its own, which the first stop leaves.
    const stopAgain = listen(subscribeSessionInput(listener));
    const stopOther = listen(subscribeSessionInput(other));
    listen(subscribeSessionHolds(holdsListener));
    reportSessionInput();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(1);
    stop();
    stop();
    reportSessionInput();
    expect(listener).toHaveBeenCalledTimes(3);
    expect(other).toHaveBeenCalledTimes(2);
    // Input and holds are told apart: neither's subscribers hear the other.
    expect(holdsListener).not.toHaveBeenCalled();
    take(3_600_000)();
    expect(holdsListener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(3);
    stopAgain();
    stopOther();
    reportSessionInput();
    expect(listener).toHaveBeenCalledTimes(3);
    expect(other).toHaveBeenCalledTimes(2);
  });

  it("watchSessionInput counts a mouse button, a key and a touch in the given window as input, passively, and nothing else", () => {
    // A stand-in for the floating window that writes down each listener it is given. It has no
    // removeEventListener: the listeners live and die with that window.
    const target = { addEventListener: jest.fn() };
    const heard = jest.fn();
    const holdsListener = jest.fn();
    listen(subscribeSessionInput(heard));
    listen(subscribeSessionHolds(holdsListener));
    watchSessionInput(target);
    const added = target.addEventListener.mock.calls;
    expect(added.map(([type]) => type)).toEqual(["mousedown", "keydown", "touchstart"]);
    expect(added.map(([, , options]) => options)).toStrictEqual([{ passive: true }, { passive: true }, { passive: true }]);
    expect(heard).not.toHaveBeenCalled();
    added.forEach(([type, handler], index) => {
      (handler as (event: { readonly type: string }) => void)({ type });
      expect(heard).toHaveBeenCalledTimes(index + 1);
    });
    expect(holdsListener).not.toHaveBeenCalled();
  });
});
