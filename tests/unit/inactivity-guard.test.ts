// The inactivity guard in the app shell (plan task 3.4), with its effects run by hand. Jest runs
// in node, with no DOM, and a server render runs no effect, so a stand-in useEffect writes down
// each effect and its dependency list, and the tests run them as React does once the guard is on
// the page (hls-player-effect.test.ts does the same). A stand-in useRef hands back the same object
// at each call position across one test's renders, as React does for a mounted component. The
// window and the document are stand-ins that write down their listeners, with a localStorage over
// a variable. The uploads state comes from 3.2a's own store, and the session holds are the real
// module. What the controller does with each input is inactivity.test.ts's.
import { createElement, type DependencyList, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getSession, signOut } from "next-auth/react";
import { InactivityGuard } from "@/components/layout/inactivity-guard";
import type { Uploads } from "@/components/layout/uploads-provider";
import { holdSession } from "@/lib/session/session-holds";
import type { UploadsEvent, UploadsState } from "@/lib/uploads/types";
import { applyUploadsEvent, emptyUploads } from "@/lib/uploads/uploads-store";

type AskedEffect = { readonly effect: EffectCallback; readonly deps?: DependencyList };
type Cleanup = ReturnType<EffectCallback>;

// Each effect the guard asks React for, in order, and the objects its useRef calls hand back.
const mockEffects: AskedEffect[] = [];
const mockRefs: { current: unknown }[] = [];
let mockRefAt = 0;
jest.mock("react", () => ({
  ...jest.requireActual<typeof import("react")>("react"),
  useEffect: (effect: EffectCallback, deps?: DependencyList): void => {
    mockEffects.push({ effect, deps });
  },
  useRef: (initial: unknown): { current: unknown } => {
    const at = mockRefAt;
    mockRefAt += 1;
    if (at === mockRefs.length) mockRefs.push({ current: initial });
    return mockRefs[at];
  },
}));

jest.mock("next-auth/react", () => ({
  getSession: jest.fn(async () => null),
  signOut: jest.fn(async () => undefined),
}));

// Only the state is read, so the stand-in has nothing else.
let mockUploads: Pick<Uploads, "state"> | null = null;
jest.mock("@/components/layout/uploads-provider", () => ({ useUploads: () => mockUploads }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Saturday 5 December 2026, 09:00:00 UTC.
const START = Date.UTC(2026, 11, 5, 9, 0, 0);
const BUSY = "requisor-session-busy-at";
const EVENTS = ["mousemove", "mousedown", "keydown", "scroll", "touchstart"];

// One upload from this tab, through 3.2a's store: sending at 10% and 20%, then uploaded.
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const SENDING_10 = applyUploadsEvent(
  applyUploadsEvent(emptyUploads(), {
    type: "started",
    upload: { assetId: ASSET, lessonId: "intro-course-lesson-1", fileName: "lecture.mp4", sizeBytes: 1000, source: "file" },
    at: START,
  } satisfies UploadsEvent),
  { type: "progressed", assetId: ASSET, uploadedBytes: 100 } satisfies UploadsEvent,
);
const SENDING_20 = applyUploadsEvent(SENDING_10, { type: "progressed", assetId: ASSET, uploadedBytes: 200 } satisfies UploadsEvent);
const UPLOADED = applyUploadsEvent(SENDING_20, {
  type: "finished",
  assetId: ASSET,
  outcome: { kind: "uploaded" },
  at: START + 2 * HOUR,
} satisfies UploadsEvent);

const sessionRead = jest.mocked(getSession);
const sessionEnd = jest.mocked(signOut);

type Page = {
  readonly window: { addEventListener: jest.Mock; removeEventListener: jest.Mock; readonly localStorage: Storage };
  readonly document: { addEventListener: jest.Mock; removeEventListener: jest.Mock };
  readonly setItem: jest.Mock;
  readonly storage: () => Readonly<Record<string, string>>;
  readonly store: (key: string, value: string) => void;
};

const realWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const realDocument = Object.getOwnPropertyDescriptor(globalThis, "document");

/** A stand-in window and document; with blocked, reading window.localStorage throws, as a browser that blocks storage does. */
function stubPage(blocked = false): Page {
  let storage: Readonly<Record<string, string>> = {};
  const setItem = jest.fn((key: string, value: string): void => {
    storage = { ...storage, [key]: value };
  });
  const localStorage = { getItem: (key: string): string | null => storage[key] ?? null, setItem } as unknown as Storage;
  const page: Page = {
    window: {
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      get localStorage(): Storage {
        if (blocked) throw new Error("The operation is insecure.");
        return localStorage;
      },
    },
    document: { addEventListener: jest.fn(), removeEventListener: jest.fn() },
    setItem,
    storage: () => storage,
    store: (key, value) => {
      storage = { ...storage, [key]: value };
    },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: page.window });
  Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: page.document });
  return page;
}

function restore(name: "window" | "document", descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else Reflect.deleteProperty(globalThis, name);
}

/** Renders the guard as a server would, with its markup and the effects it asked for on the way. */
function render(): { readonly markup: string; readonly effects: readonly AskedEffect[] } {
  mockRefAt = 0;
  const before = mockEffects.length;
  const markup = renderToStaticMarkup(createElement(InactivityGuard));
  return { markup, effects: mockEffects.slice(before) };
}

/** Whether React would run the effect again on the next render: it compares each dependency with Object.is. */
function rerunsFor(before: DependencyList | undefined, after: DependencyList | undefined): boolean {
  if (before === undefined || after === undefined || before.length !== after.length) return true;
  return before.some((dependency, index) => !Object.is(dependency, after[index]));
}

function runCleanups(cleanups: readonly Cleanup[]): void {
  cleanups.forEach((cleanup) => {
    if (typeof cleanup === "function") cleanup();
  });
}

// The cleanups of every guard still mounted, so afterEach can unmount one a failed test left.
const mounted = new Set<() => void>();

type Mounted = {
  /** Renders again and runs the effects whose deps changed, as React does; says which ran. */
  readonly rerender: () => readonly boolean[];
  readonly unmount: () => void;
};

/** Renders the guard and runs its effects in order, as React does once it is on the page. */
function mount(): Mounted {
  let effects = render().effects;
  let cleanups: readonly Cleanup[] = effects.map(({ effect }) => effect());
  const unmount = (): void => {
    if (!mounted.delete(unmount)) return;
    runCleanups(cleanups);
  };
  mounted.add(unmount);
  return {
    rerender: () => {
      const next = render().effects;
      const reran = next.map((asked, index) => rerunsFor(effects[index]?.deps, asked.deps));
      runCleanups(cleanups.filter((_, index) => reran[index]));
      cleanups = next.map((asked, index) => (reran[index] ? asked.effect() : cleanups[index]));
      effects = next;
      return reran;
    },
    unmount,
  };
}

// Every hold a test takes, released after it even when it fails, since the module's count
// outlives the test.
const releases: (() => void)[] = [];
function hold(): () => void {
  const release = holdSession();
  releases.push(release);
  return release;
}

/** Moves the clock to the given time after START, running every timer due by then on the way. */
function advanceTo(offset: number): void {
  jest.advanceTimersByTime(START + offset - Date.now());
}

let page: Page;

beforeEach(() => {
  jest.useFakeTimers({ now: START });
  jest.clearAllMocks();
  mockRefs.splice(0);
  mockUploads = null;
  page = stubPage();
});

afterEach(() => {
  [...mounted].forEach((unmount) => unmount());
  releases.splice(0).forEach((release) => release());
  restore("window", realWindow);
  restore("document", realDocument);
  jest.useRealTimers();
});

describe("InactivityGuard", () => {
  it("renders nothing", () => {
    expect(render().markup).toBe("");
  });

  it("listens for the five window events and visibilitychange, passively, through one handler, and removes them in its cleanup", () => {
    const guard = mount();
    const added = [...page.window.addEventListener.mock.calls, ...page.document.addEventListener.mock.calls];
    expect(page.window.addEventListener.mock.calls.map(([type]) => type)).toEqual(EVENTS);
    expect(page.document.addEventListener.mock.calls.map(([type]) => type)).toEqual(["visibilitychange"]);
    expect(added.map(([, , listenerOptions]) => listenerOptions)).toEqual(Array.from({ length: 6 }, () => ({ passive: true })));
    const handlers = new Set(added.map(([, handler]) => handler));
    expect(handlers.size).toBe(1);
    expect(page.window.removeEventListener).not.toHaveBeenCalled();
    guard.unmount();
    const removed = [...page.window.removeEventListener.mock.calls, ...page.document.removeEventListener.mock.calls];
    expect(removed.map(([type]) => type)).toEqual([...EVENTS, "visibilitychange"]);
    expect(removed.every(([, handler]) => handlers.has(handler))).toBe(true);
  });

  it("signs out to / an hour after mounting with no activity, and not before", () => {
    mount();
    // A mount with no upload writes no stamp, so a page load makes no other tab wait.
    expect(page.setItem).not.toHaveBeenCalled();
    advanceTo(HOUR - 1);
    expect(sessionEnd).not.toHaveBeenCalled();
    advanceTo(HOUR);
    expect(sessionEnd.mock.calls).toStrictEqual([[{ callbackUrl: "/" }]]);
  });

  // A day-old stamp is in storage, as in any browser that has uploaded or recorded before: the
  // event must still decide.
  describe("any of those events starts the hour again", () => {
    it.each([...EVENTS, "visibilitychange"])("%s", (type) => {
      page.store(BUSY, String(START - 24 * HOUR));
      mount();
      const target = type === "visibilitychange" ? page.document : page.window;
      const handler = target.addEventListener.mock.calls.find(([added]) => added === type)?.[1] as (() => void) | undefined;
      if (handler === undefined) throw new Error(`the guard doesn't listen for ${type}`);
      advanceTo(30 * MINUTE);
      handler();
      advanceTo(90 * MINUTE - 1);
      expect(sessionEnd).not.toHaveBeenCalled();
      advanceTo(90 * MINUTE);
      expect(sessionEnd).toHaveBeenCalledTimes(1);
    });
  });

  it("leaves no timer and never signs out after its cleanup", () => {
    mount().unmount();
    expect(jest.getTimerCount()).toBe(0);
    advanceTo(3 * HOUR);
    expect(sessionEnd).not.toHaveBeenCalled();
  });

  it("Strict Mode's mount, cleanup and mount again leaves one timer and one set of listeners", () => {
    const { effects } = render();
    runCleanups(effects.map(({ effect }) => effect()));
    const again = effects.map(({ effect }) => effect());
    const unmount = (): void => {
      if (mounted.delete(unmount)) runCleanups(again);
    };
    mounted.add(unmount);
    expect(jest.getTimerCount()).toBe(1);
    expect(page.window.addEventListener.mock.calls.length + page.document.addEventListener.mock.calls.length).toBe(12);
    expect(page.window.removeEventListener.mock.calls.length + page.document.removeEventListener.mock.calls.length).toBe(6);
    advanceTo(HOUR - 1);
    expect(sessionEnd).not.toHaveBeenCalled();
    advanceTo(HOUR);
    expect(sessionEnd).toHaveBeenCalledTimes(1);
  });

  it("asks for a second effect, keyed only on whether this tab is sending an upload", () => {
    const secondDeps = (state: UploadsState | null): DependencyList | undefined => {
      mockUploads = state === null ? null : { state };
      const { effects } = render();
      expect(effects).toHaveLength(2);
      return effects[1].deps;
    };
    const none = secondDeps(null);
    const empty = secondDeps(emptyUploads());
    const at10 = secondDeps(SENDING_10);
    const at20 = secondDeps(SENDING_20);
    const uploaded = secondDeps(UPLOADED);
    // toStrictEqual, since toEqual matches a missing item to an undefined one.
    expect({ none, empty, at10 }).toStrictEqual({ none: [false], empty: [false], at10: [true] });
    expect(at20).toStrictEqual([true]);
    expect(rerunsFor(at10, at20)).toBe(false);
    expect(uploaded).toStrictEqual([false]);
    expect(rerunsFor(at20, uploaded)).toBe(true);
  });

  it("while this tab sends an upload, renews the session at once and every 10 minutes without a broadcast, stamps the time, and never signs out", () => {
    mockUploads = { state: SENDING_10 };
    mount();
    expect(sessionRead.mock.calls).toStrictEqual([[{ broadcast: false }]]);
    expect(page.setItem.mock.calls).toStrictEqual([[BUSY, String(START)]]);
    advanceTo(3 * HOUR);
    expect(sessionRead.mock.calls).toStrictEqual(Array.from({ length: 19 }, () => [{ broadcast: false }]));
    expect(page.storage()).toEqual({ [BUSY]: String(START + 3 * HOUR) });
    expect(sessionEnd).not.toHaveBeenCalled();
  });

  it("an upload that finishes counts as activity: the renewals stop and the hour starts then", () => {
    mockUploads = { state: SENDING_10 };
    const guard = mount();
    advanceTo(2 * HOUR);
    expect(sessionEnd).not.toHaveBeenCalled();
    const renewals = sessionRead.mock.calls.length;
    mockUploads = { state: UPLOADED };
    expect(guard.rerender()).toEqual([false, true]);
    advanceTo(3 * HOUR - 1);
    expect(sessionEnd).not.toHaveBeenCalled();
    advanceTo(3 * HOUR);
    expect(sessionEnd).toHaveBeenCalledTimes(1);
    expect(sessionRead).toHaveBeenCalledTimes(renewals);
  });

  // The renewals come at 5, 15 ... 75 minutes, so the release at 78 is off their beat: only the
  // release itself can start the hour that ends at 138.
  it("a session hold taken after mounting, as the recorder takes, keeps the session alive, and its release counts as activity", () => {
    mount();
    advanceTo(5 * MINUTE);
    const release = hold();
    expect(sessionRead.mock.calls).toStrictEqual([[{ broadcast: false }]]);
    advanceTo(78 * MINUTE);
    release();
    advanceTo(138 * MINUTE - 1);
    expect(sessionEnd).not.toHaveBeenCalled();
    advanceTo(138 * MINUTE);
    expect(sessionEnd).toHaveBeenCalledTimes(1);
  });

  it("waits for another tab's busy stamp before signing out", () => {
    mount();
    advanceTo(30 * MINUTE);
    page.store(BUSY, String(START + 30 * MINUTE));
    advanceTo(HOUR);
    expect(sessionEnd).not.toHaveBeenCalled();
    advanceTo(90 * MINUTE - 1);
    expect(sessionEnd).not.toHaveBeenCalled();
    advanceTo(90 * MINUTE);
    expect(sessionEnd).toHaveBeenCalledTimes(1);
  });

  // The upload ends off the renewals' 10-minute beat, at 25 minutes, so the hour after it is told
  // apart from the hour after the last renewal.
  it("renews and signs out as usual when the browser blocks localStorage", () => {
    page = stubPage(true);
    mockUploads = { state: SENDING_10 };
    let guard: Mounted | undefined;
    expect(() => {
      guard = mount();
    }).not.toThrow();
    expect(sessionRead).toHaveBeenCalledTimes(1);
    expect(() => advanceTo(25 * MINUTE)).not.toThrow();
    mockUploads = { state: UPLOADED };
    expect(() => guard?.rerender()).not.toThrow();
    expect(() => advanceTo(85 * MINUTE - 1)).not.toThrow();
    expect(sessionEnd).not.toHaveBeenCalled();
    expect(() => advanceTo(85 * MINUTE)).not.toThrow();
    expect(sessionEnd).toHaveBeenCalledTimes(1);
  });
});
