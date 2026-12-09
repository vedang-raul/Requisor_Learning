// The leave warning in the uploads provider (plan task 3.5): the provider's one effect, which makes
// and disposes the controller, also starts the warning on the page's window and stops it in the same
// cleanup, so the warning lives exactly as long as the controller. The setup is 3.2a's provider
// test's: Jest runs in node, with no DOM, and a server render runs no effect, so a stand-in useEffect
// writes down each effect and its dependency list, and the test calls the effect and its cleanup
// itself, as React does once the shell is on the page; react-dom/server ignores the setState they
// make. The store gives a user the test sets, and the controller is the fixture's hand-driven store
// with spies for the rest. Node has no window, so the test puts the fixture's stand-in there only
// after the render and before the effect runs: a render that read window, even with a guard, finds
// none. React running the effect, and a browser's own dialog, first happen in a browser (3.2e).
import * as React from "react";
import { createElement, type DependencyList, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { browserLeaveTarget, UploadsProvider } from "@/components/layout/uploads-provider";
import type { UserState } from "@/lib/types";
import type { UploadsController } from "@/lib/uploads/types";
import { createUploadsController } from "@/lib/uploads/uploads-controller";
import { ASSET, finished, makeLeaveTarget, makeUploadSource, OTHER_ASSET, started, type UploadsByHand } from "./fixtures/leave-warning";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };

// Each effect the provider asks React for, in order.
const mockEffects: AskedEffect[] = [];
jest.mock("react", () => ({
  ...jest.requireActual<typeof import("react")>("react"),
  useEffect: (effect: EffectCallback, deps?: DependencyList): void => {
    mockEffects.push({ effect, deps });
  },
}));

// The signed-in user, as the store gives it.
const mockSession: { user: UserState | null } = { user: null };
jest.mock("@/lib/store", () => ({ useStore: () => ({ state: { user: mockSession.user } }) }));

// Each test hands the effect a controller of its own.
jest.mock("@/lib/uploads/uploads-controller", () => ({ createUploadsController: jest.fn() }));

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const made = jest.mocked(createUploadsController);
const TUTOR: UserState = { id: 7, name: "Ada", email: "ada@example.edu", role: "tutor" };

/** A controller over the fixture's hand-driven store, with spies for the rest. */
const controllerOver = (source: UploadsByHand): UploadsController => ({
  subscribe: source.subscribe, getSnapshot: source.getSnapshot, start: jest.fn(), watchLesson: jest.fn(), retry: jest.fn(), discard: jest.fn(),
  dismiss: jest.fn(), retryRender: jest.fn(), makeVersion: jest.fn(), pause: jest.fn(), resume: jest.fn(), dispose: jest.fn(),
});

/** Renders the provider as a server would, and gives the one effect it asked for: the owner effect. */
function ownerEffect(): AskedEffect {
  const before = mockEffects.length;
  renderToStaticMarkup(createElement(UploadsProvider, null, createElement("p", null, "page")));
  const effects = mockEffects.slice(before);
  expect(effects).toHaveLength(1);
  return effects[0];
}

/** Puts a stand-in window on globalThis. The undo puts back the saved descriptor, or deletes the key when there was none. */
function stubWindow(value: unknown): () => void {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value });
  return () => {
    if (saved === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.defineProperty(globalThis, "window", saved);
  };
}

beforeEach(() => {
  made.mockReset();
  mockSession.user = null;
});

describe("UploadsProvider's leave warning, with its effect run by hand", () => {
  it("keeps the leave warning on the page's window while its controller sends, and takes it away in the cleanup that disposes", () => {
    mockSession.user = TUTOR;
    const source = makeUploadSource();
    const controller = controllerOver(source);
    made.mockReturnValue(controller);
    const { effect, deps } = ownerEffect();
    expect(deps).toEqual([7]);
    const page = makeLeaveTarget();
    const restore = stubWindow(page.target);
    try {
      const cleanup = effect();
      expect(made).toHaveBeenCalledTimes(1);
      expect(page.listenerCount()).toBe(0);
      source.apply(started(ASSET));
      expect(page.listenerCount()).toBe(1);
      source.apply(finished(ASSET, { kind: "uploaded" }));
      expect(page.listenerCount()).toBe(0);
      source.apply(started(OTHER_ASSET));
      expect(page.listenerCount()).toBe(1);
      expect(controller.dispose).not.toHaveBeenCalled();
      if (typeof cleanup !== "function") throw new Error("the effect returned no cleanup");
      cleanup();
      expect([page.listenerCount(), source.subscriberCount()]).toEqual([0, 0]);
      expect(controller.dispose).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("browserLeaveTarget gives the page's window, or null where there is none", () => {
    expect(browserLeaveTarget()).toBeNull();
    const page = makeLeaveTarget();
    const restore = stubWindow(page.target);
    try {
      expect(browserLeaveTarget()).toBe(page.target);
    } finally {
      restore();
    }
    expect(browserLeaveTarget()).toBeNull();
  });
});
