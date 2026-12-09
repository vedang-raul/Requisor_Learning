// The uploads provider in the app shell (plan task 3.2a, decisions 2 and 10), with its one effect
// run by hand. Jest runs in node, with no DOM, and a server render runs no effect, so a stand-in
// useEffect writes down each effect and its dependency list, and the tests call the effect and its
// cleanup themselves, as React does once the shell is on the page; react-dom/server ignores the
// setState they make. A server render also never subscribes and renders once, so what only a
// browser would do with the provider's state, its subscription and its memo is read from what the
// hooks are handed: each setter writes down what it gets before React's own ignores it, and
// useSyncExternalStore and useMemo write down their arguments. The rest of React stays real. The
// store, the controller and the uploader's module are stand-ins: the store gives a user and a
// workspace mode the test sets, each controller has a dispose spy, and the uploader's module sets
// a flag when it loads. ts-jest compiles import() to a require that runs only when loadRunner is
// called, so the flag shows whether anything loaded it. React running the effect, and the
// bundler's separate chunk, first happen in a browser (3.2e).
import * as React from "react";
import {
  createElement, type DependencyList, type Dispatch, type EffectCallback, type ReactElement, type ReactNode, type SetStateAction,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { browserUploadsDependencies, UploadsContext, UploadsProvider, useUploads } from "@/components/layout/uploads-provider";
import type { UserState } from "@/lib/types";
import type { UploadsController, UploadsDependencies, UploadsState } from "@/lib/uploads/types";
import { createUploadsController } from "@/lib/uploads/uploads-controller";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
/** What useUploads handed useSyncExternalStore. */
type StoreHookCall = {
  readonly subscribe: (onChange: () => void) => () => void;
  readonly getSnapshot: () => unknown;
  readonly getServerSnapshot: (() => unknown) | undefined;
};

// Each effect the provider asks React for, in order.
const mockEffects: AskedEffect[] = [];
// What each state setter is handed, in order: the provider's one state is its controller.
const mockSetStates: unknown[] = [];
// What each useSyncExternalStore call and each useMemo call is handed, in order.
const mockStoreHooks: StoreHookCall[] = [];
const mockMemoDeps: DependencyList[] = [];
jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    useEffect: (effect: EffectCallback, deps?: DependencyList): void => {
      mockEffects.push({ effect, deps });
    },
    useState: <S>(initial: S | (() => S)): [S, Dispatch<SetStateAction<S>>] => {
      const [value, setValue] = actual.useState<S>(initial);
      const setter = (next: SetStateAction<S>): void => {
        mockSetStates.push(next);
        setValue(next);
      };
      return [value, setter];
    },
    useSyncExternalStore: <T>(subscribe: (onChange: () => void) => () => void, getSnapshot: () => T, getServerSnapshot?: () => T): T => {
      mockStoreHooks.push({ subscribe, getSnapshot, getServerSnapshot });
      return actual.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
    },
    useMemo: <T>(factory: () => T, deps: DependencyList): T => {
      mockMemoDeps.push(deps);
      return actual.useMemo(factory, deps);
    },
  };
});

// The signed-in user and the workspace mode, as the store gives them.
const mockSession: { user: UserState | null; workspaceMode: "tutor" | "student" } = { user: null, workspaceMode: "tutor" };
jest.mock("@/lib/store", () => ({
  useStore: () => ({ state: { user: mockSession.user }, workspaceMode: mockSession.workspaceMode }),
}));

// Each controller the provider makes, with a dispose spy.
jest.mock("@/lib/uploads/uploads-controller", () => ({
  createUploadsController: jest.fn(() => ({
    subscribe: jest.fn(() => () => undefined),
    getSnapshot: jest.fn(() => null),
    start: jest.fn(),
    watchLesson: jest.fn(),
    retry: jest.fn(),
    discard: jest.fn(),
    dismiss: jest.fn(),
    retryRender: jest.fn(),
    makeVersion: jest.fn(),
    pause: jest.fn(),
    resume: jest.fn(),
    dispose: jest.fn(),
  })),
}));

// Set when the uploader's module loads.
let mockRunUploadLoaded = false;
jest.mock("@/lib/uploads/run-upload", () => {
  mockRunUploadLoaded = true;
  return { createUpload: jest.fn(), sendUpload: jest.fn() };
});

// Jest compiles JSX with the classic runtime, which looks React up globally.
(globalThis as { React?: typeof React }).React = React;

const made = jest.mocked(createUploadsController);
const PAGE = createElement("p", null, "page");

const person = (role: UserState["role"], id = 7): UserState => ({ id, name: "Ada", email: "ada@example.edu", role });

/** Renders the provider as a server would, with the markup and the effects it asked for. */
function render(children: ReactNode = PAGE): { readonly markup: string; readonly effects: readonly AskedEffect[] } {
  const before = mockEffects.length;
  const markup = renderToStaticMarkup(createElement(UploadsProvider, null, children));
  return { markup, effects: mockEffects.slice(before) };
}

/** The one effect a render asks for. */
function onlyEffect(): AskedEffect {
  const { effects } = render();
  expect(effects).toHaveLength(1);
  return effects[0];
}

/** Calls the provider as a function inside a server render, so its hooks run, and keeps the element it returns. */
function probe(): ReactElement<{ value: unknown; children: ReactNode }> {
  let element: ReactElement<{ value: unknown; children: ReactNode }> | undefined;
  const Probe = (): ReactElement => {
    element = UploadsProvider({ children: PAGE }) as ReactElement<{ value: unknown; children: ReactNode }>;
    return element;
  };
  renderToStaticMarkup(createElement(Probe));
  if (element === undefined) throw new Error("the probe never rendered the provider");
  return element;
}

/** Whether React would run the effect again on the next render: it compares each dependency with Object.is. */
function rerunsFor(before: DependencyList | undefined, after: DependencyList | undefined): boolean {
  if (before === undefined || after === undefined || before.length !== after.length) return true;
  return before.some((dependency, index) => !Object.is(dependency, after[index]));
}

/** The controller the effect made last, as the stand-in returned it. */
const lastMade = (): UploadsController => made.mock.results[made.mock.results.length - 1].value as UploadsController;

/** The last thing a hook was handed. */
function lastOf<T>(calls: readonly T[]): T {
  if (calls.length === 0) throw new Error("the hook was never called");
  return calls[calls.length - 1];
}

/** A controller of the test's own, as a later owner's effect would make. */
const otherController = (): UploadsController => ({
  subscribe: jest.fn(), getSnapshot: jest.fn(), start: jest.fn(), watchLesson: jest.fn(), retry: jest.fn(), discard: jest.fn(), dismiss: jest.fn(),
  retryRender: jest.fn(), makeVersion: jest.fn(), pause: jest.fn(), resume: jest.fn(), dispose: jest.fn(),
});

beforeEach(() => {
  made.mockClear();
  mockSetStates.splice(0);
  mockStoreHooks.splice(0);
  mockMemoDeps.splice(0);
  mockSession.user = null;
  mockSession.workspaceMode = "tutor";
});

describe("UploadsProvider, with its effect run by hand", () => {
  it("makes no controller for a learner or with no one signed in", () => {
    for (const user of [person("employee"), null]) {
      mockSession.user = user;
      const { effect, deps } = onlyEffect();
      expect(deps).toEqual([null]);
      expect(effect()).toBeUndefined();
    }
    expect(made).not.toHaveBeenCalled();
    expect(mockSetStates).toEqual([]);
  });

  it("makes one controller for a tutor or an admin, in the student view too, and disposes it in the cleanup", () => {
    const cases: ReadonlyArray<readonly [UserState, "tutor" | "student"]> = [
      [person("tutor"), "tutor"], [person("tutor"), "student"], [person("admin"), "tutor"],
    ];
    for (const [user, mode] of cases) {
      made.mockClear();
      mockSetStates.splice(0);
      mockSession.user = user;
      mockSession.workspaceMode = mode;
      const { effect, deps } = onlyEffect();
      expect(deps).toEqual([7]);
      const cleanup = effect();
      expect(made).toHaveBeenCalledTimes(1);
      const [dependencies] = made.mock.calls[0];
      expect([typeof dependencies.fetch, typeof dependencies.loadRunner]).toEqual(["function", "function"]);
      const controller = lastMade();
      // The effect puts its controller in the context, which useUploads reads.
      expect(mockSetStates).toHaveLength(1);
      expect(mockSetStates[0]).toBe(controller);
      expect(controller.dispose).not.toHaveBeenCalled();
      if (typeof cleanup !== "function") throw new Error("the effect returned no cleanup");
      cleanup();
      expect(controller.dispose).toHaveBeenCalledTimes(1);
      expect(made).toHaveBeenCalledTimes(1);
      // The cleanup takes its own controller out of the context, and leaves one a later effect put there.
      expect(mockSetStates).toHaveLength(2);
      const takeOut = mockSetStates[1];
      if (typeof takeOut !== "function") throw new Error("the cleanup handed React no updater");
      const newer = otherController();
      expect(takeOut(controller)).toBeNull();
      expect(takeOut(newer)).toBe(newer);
      expect(takeOut(null)).toBeNull();
    }
  });

  it("keys the controller on the owner alone", () => {
    mockSession.user = person("tutor", 7);
    const first = onlyEffect().deps;
    mockSession.user = person("admin", 7);
    const asAdmin = onlyEffect().deps;
    mockSession.user = { ...person("tutor", 7), name: "Ada L." };
    const newObject = onlyEffect().deps;
    mockSession.workspaceMode = "student";
    const studentView = onlyEffect().deps;
    mockSession.user = person("tutor", 8);
    const other = onlyEffect().deps;
    expect(first).toEqual([7]);
    expect([rerunsFor(first, asAdmin), rerunsFor(first, newObject), rerunsFor(first, studentView)]).toEqual([false, false, false]);
    expect(other).toEqual([8]);
    expect(rerunsFor(first, other)).toBe(true);
  });

  it("always returns the context provider around its children", () => {
    for (const user of [person("employee"), person("tutor")]) {
      mockSession.user = user;
      const element = probe();
      expect(element.type).toBe(UploadsContext.Provider);
      // No React key, as on AppShell's wrapper: one that changes with the owner would remount Shell
      // and reset its sign-out memory (app-shell.tsx:39-47).
      expect(element.key).toBeNull();
      // Before the effect has run, as on the server, the value is null for both.
      expect(element.props.value).toBeNull();
      expect(element.props.children).toBe(PAGE);
      expect(render().markup).toBe("<p>page</p>");
    }
  });

  it("useUploads gives the controller's state inside the provider and null outside", () => {
    const state: UploadsState = { uploads: {}, lessons: {}, watching: { "intro-course-lesson-1": 1 }, pausedUntil: 0, renders: {} };
    const controller: UploadsController = {
      subscribe: () => () => undefined, getSnapshot: () => state, start: jest.fn(), watchLesson: jest.fn(), retry: jest.fn(), discard: jest.fn(),
      dismiss: jest.fn(), retryRender: jest.fn(), makeVersion: jest.fn(), pause: jest.fn(), resume: jest.fn(), dispose: jest.fn(),
    };
    let seen: unknown = "not rendered";
    const Probe = (): null => {
      seen = useUploads();
      return null;
    };
    renderToStaticMarkup(createElement(Probe));
    expect(seen).toBeNull();
    // With no controller the store hook still runs, since a hook can't be skipped: its subscribe
    // holds nothing, and its snapshot is null on the client and on the server alike.
    const outside = lastOf(mockStoreHooks);
    expect(outside.getServerSnapshot).toBe(outside.getSnapshot);
    expect(outside.getSnapshot()).toBeNull();
    const unsubscribe = outside.subscribe(() => undefined);
    expect([typeof unsubscribe, unsubscribe()]).toEqual(["function", undefined]);
    renderToStaticMarkup(createElement(UploadsContext.Provider, { value: controller }, createElement(Probe)));
    const uploads = seen as {
      state: unknown; start: unknown; watchLesson: unknown; retry: unknown; discard: unknown; dismiss: unknown; retryRender: unknown; makeVersion: unknown;
      pause: unknown; resume: unknown;
    };
    // Retry, Cancel upload and OK reach the controller's own functions (plan task 3.2d1), and so do Try again (3.2d2), Make
    // the new version (E2d) and a switch's pause and resume (3.2d4).
    expect(Object.keys(uploads))
      .toEqual(["state", "start", "watchLesson", "retry", "discard", "dismiss", "retryRender", "makeVersion", "pause", "resume"]);
    expect(uploads.retryRender).toBe(controller.retryRender);
    expect(uploads.makeVersion).toBe(controller.makeVersion);
    expect([uploads.pause === controller.pause, uploads.resume === controller.resume]).toEqual([true, true]);
    expect([uploads.state === state, uploads.start === controller.start, uploads.watchLesson === controller.watchLesson]).toEqual([true, true, true]);
    expect([uploads.retry === controller.retry, uploads.discard === controller.discard, uploads.dismiss === controller.dismiss]).toEqual([true, true, true]);
    // A browser subscribes to the controller and reads its snapshot after the first render, which a
    // server render never does, so what the hook was handed is checked instead.
    const inside = lastOf(mockStoreHooks);
    expect([inside.subscribe === controller.subscribe, inside.getSnapshot === controller.getSnapshot, inside.getServerSnapshot === controller.getSnapshot])
      .toEqual([true, true, true]);
    // One object per controller and state, so a caller can list it in effect deps: a new state gives a new object.
    const deps = lastOf(mockMemoDeps);
    expect(deps).toHaveLength(2);
    expect([deps[0] === controller, deps[1] === state]).toEqual([true, true]);
    // A tutor's provider before its effect has made the controller, as a server renders it: null too.
    mockSession.user = person("tutor");
    seen = "not rendered";
    render(createElement(Probe));
    expect(seen).toBeNull();
  });

  it("loads run-upload only when loadRunner is called", async () => {
    mockSession.user = person("tutor");
    const cleanup = onlyEffect().effect();
    const [dependencies] = made.mock.calls[0];
    expect(mockRunUploadLoaded).toBe(false);
    browserUploadsDependencies();
    // import() requires the module a microtask later, so let those run before looking.
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockRunUploadLoaded).toBe(false);
    const runner = await dependencies.loadRunner();
    expect(mockRunUploadLoaded).toBe(true);
    expect(runner.createUpload).toBe(jest.requireMock<{ createUpload: unknown }>("@/lib/uploads/run-upload").createUpload);
    if (typeof cleanup === "function") cleanup();
  });

  it("wraps fetch and passes navigator.locks or null", async () => {
    // Node 24 has a real navigator.locks and Node 20 no navigator at all, so each case sets its own.
    const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const locks = { request: jest.fn(), query: jest.fn() };
    const locksWith = (navigator: unknown): UploadsDependencies["locks"] => {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: navigator });
      return browserUploadsDependencies().locks;
    };
    try {
      expect(locksWith({ locks })).toBe(locks);
      expect(locksWith({})).toBeNull();
      expect(locksWith(undefined)).toBeNull();
    } finally {
      if (original === undefined) delete (globalThis as { navigator?: unknown }).navigator;
      else Object.defineProperty(globalThis, "navigator", original);
    }
    const response = Response.json({});
    const globalFetch = jest.spyOn(globalThis, "fetch").mockResolvedValue(response);
    try {
      const wrapped = browserUploadsDependencies().fetch;
      expect(wrapped === globalThis.fetch).toBe(false);
      const init: RequestInit = { method: "GET", cache: "no-store" };
      // Called as a method of another object, as a careless caller might, it still calls fetch bare.
      const holder = { fetch: wrapped };
      await expect(holder.fetch("/api/media/lessons/intro-course-lesson-1/", init)).resolves.toBe(response);
      expect(globalFetch.mock.calls).toEqual([["/api/media/lessons/intro-course-lesson-1/", init]]);
      expect(globalFetch.mock.contexts).toEqual([undefined]);
    } finally {
      globalFetch.mockRestore();
    }
  });
});
