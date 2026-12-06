// The session holds (plan task 3.4): a count of what in this tab keeps the session alive, such as
// the recorder while a take is recording or paused, and the hook that holds it while it is active.
// Jest runs in node, with no DOM, and a server render runs no effect, so a stand-in useEffect
// writes down each effect and its dependency list, and the tests run them as React does once the
// component is on the page (hls-player-effect.test.ts does the same). The module's count lives as
// long as the test file, so every hold a test takes is released after it, even when it fails.
import { createElement, type DependencyList, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { holdSession, isSessionHeld, subscribeSessionHolds, useSessionHold } from "@/lib/session/session-holds";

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

/** Takes a hold that the test releases, or afterEach does. */
function take(): () => void {
  const release = holdSession();
  releases.push(release);
  return release;
}

afterEach(() => {
  releases.splice(0).forEach((release) => release());
});

function Probe({ active }: { readonly active: boolean }): null {
  useSessionHold(active);
  return null;
}

/** The one effect a render of the probe asks for. */
function effectFor(active: boolean): AskedEffect {
  const before = mockEffects.length;
  renderToStaticMarkup(createElement(Probe, { active }));
  const effects = mockEffects.slice(before);
  expect(effects).toHaveLength(1);
  return effects[0];
}

describe("session holds", () => {
  it("counts holds, and each release counts once", () => {
    expect(isSessionHeld()).toBe(false);
    const first = take();
    const second = take();
    expect(isSessionHeld()).toBe(true);
    first();
    first();
    expect(isSessionHeld()).toBe(true);
    second();
    expect(isSessionHeld()).toBe(false);
  });

  it("tells each subscriber about every hold and release until it unsubscribes", () => {
    // What the listener sees when it is told: the count has already changed.
    const seen: boolean[] = [];
    const listener = jest.fn(() => {
      seen.push(isSessionHeld());
    });
    const other = jest.fn();
    const stop = subscribeSessionHolds(listener);
    const stopOther = subscribeSessionHolds(other);
    // The same function a second time is a subscriber of its own, which the first stop leaves.
    const stopAgain = subscribeSessionHolds(other);
    const release = take();
    expect(listener).toHaveBeenCalledTimes(1);
    release();
    expect(listener).toHaveBeenCalledTimes(2);
    release();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([true, false]);
    stop();
    stopOther();
    take();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(5);
    stopAgain();
    take();
    expect(other).toHaveBeenCalledTimes(5);
  });

  it("useSessionHold holds while active and releases in its cleanup, keyed on active alone", () => {
    const active = effectFor(true);
    const inactive = effectFor(false);
    // toStrictEqual, since toEqual matches a missing item to an undefined one.
    expect(active.deps).toStrictEqual([true]);
    expect(inactive.deps).toStrictEqual([false]);
    const cleanup = active.effect();
    if (typeof cleanup !== "function") throw new Error("the active effect returned no cleanup");
    releases.push(cleanup);
    expect(isSessionHeld()).toBe(true);
    cleanup();
    expect(isSessionHeld()).toBe(false);
    expect(inactive.effect()).toBeUndefined();
    expect(isSessionHeld()).toBe(false);
  });
});
