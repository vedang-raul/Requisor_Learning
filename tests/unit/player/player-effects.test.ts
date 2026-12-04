// The timers and requests behind the lesson player (plan task 4.2.13). Each of the container's
// effects (task 4.2.14) runs one helper here, which returns its cleanup, and each helper takes
// everything it touches as an argument. Jest runs in node, with no DOM, so these tests hand them
// stand-ins: timer functions on a clock of their own, a fetch that holds each request until the
// test answers it, a clock that reads what the test says, an EventTarget for the window, and plain
// objects for the document, the video and the frame. The session request is the real one, watched,
// and so is the re-read, with a fresh guard for each test, so a test sees what a helper handed
// them and what came back.
import { LESSON_DATA_CHANGED, guardedLessonReread, requestLessonReread, type LessonReread } from "@/lib/player/lesson-reread";
import { requestPlaybackSession, type FetchFn, type PlaybackSession, type SessionResult } from "@/lib/player/playback-session";
import {
  exitFullscreenFor,
  noteMediaChange,
  runSessionRequest,
  scheduleRenewal,
  scheduleSlowLine,
  startReread,
  watchVisibility,
  type HandledRefusal,
  type PlayerDispatch,
  type TimerFns,
  type VisibilityDocument,
} from "@/lib/player/player-effects";
import {
  initialPlayerState,
  playerReducer,
  viewOf,
  type PlayerAction,
  type PlayerPhase,
  type PlayerState,
  type SessionRequest,
} from "@/lib/player/player-state";
import { renewalClock, type ClockReading, type RenewalClock } from "@/lib/player/renewal";
import { PLAYLIST_SRC } from "./fixtures/fake-hls";

// The real session request, watched, so a test can wait for what it came back with.
jest.mock("@/lib/player/playback-session", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/playback-session")>("@/lib/player/playback-session");
  return { ...actual, requestPlaybackSession: jest.fn(actual.requestPlaybackSession) };
});

// requestLessonReread's guard lasts as long as the page, so in this file it would carry over from
// one test to the next. Each test gets a fresh one behind the same export instead, made by the
// module's own factory, and watched, so a test sees what startReread handed it and whether it sent.
let mockGuard: LessonReread;
jest.mock("@/lib/player/lesson-reread", () => {
  const actual = jest.requireActual<typeof import("@/lib/player/lesson-reread")>("@/lib/player/lesson-reread");
  return { ...actual, requestLessonReread: jest.fn((win: Pick<EventTarget, "dispatchEvent">, mono: number) => mockGuard(win, mono)) };
});

const sessionRequests = jest.mocked(requestPlaybackSession);
const rereads = jest.mocked(requestLessonReread);

beforeEach(() => {
  mockGuard = guardedLessonReread();
  sessionRequests.mockClear();
  rereads.mockClear();
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const LESSON = "lesson-1";
// The server's clock when the first answer left it, as its Date header gives it.
const SERVER_NOW = Date.parse("2026-12-03T17:00:00.000Z");

// Frozen, so a helper that wrote into a reading would throw.
const reading = (wall: number, mono: number): ClockReading => Object.freeze({ wall, mono });
// When the first answer arrived, on a computer whose wall clock agrees with the server's.
const OPENED = reading(SERVER_NOW, 4_000);
// A reading the given milliseconds after another, on both clocks.
const after = (ms: number, from: ClockReading = OPENED): ClockReading => reading(from.wall + ms, from.mono + ms);
// That answer's 600 s session renews 540 s after it arrived (renewal.ts).
const CLOCK: RenewalClock = renewalClock("2026-12-03T17:10:00.000Z", SERVER_NOW, OPENED);

/** A session as readPlaybackSession lets it through, and the route's answer that carries it. */
const SESSION: PlaybackSession = {
  src: PLAYLIST_SRC,
  poster: "/api/media/lessons/lesson-1/poster/",
  expiresAt: "2026-12-03T17:10:00.000Z",
  version: "0123456789abcdef",
};
const ROUTE_ANSWER = { ...SESSION, captions: [] };
const SESSION_OK: SessionResult = { kind: "ok", session: SESSION, serverNow: null };

// Every phase, once each: tsc fails here when PlayerPhase gains or loses one.
const PHASES = Object.keys({
  opening: true, idle: true, starting: true, watching: true, rereading: true, error: true,
} satisfies Record<PlayerPhase, true>) as readonly PlayerPhase[];

type SessionAnswer = Extract<PlayerAction, { readonly type: "session" }>;
type Dispatch = jest.Mock<void, [action: PlayerAction]>;

const dispatcher = (): Dispatch => jest.fn<void, [action: PlayerAction]>();
const dispatched = (dispatch: Dispatch): readonly PlayerAction[] => dispatch.mock.calls.map(([action]) => action);

/** A stand-in for the container's clock: it reads the reading given, until the test sets another. */
const clockAt = (at: ClockReading): jest.Mock<ClockReading, []> => jest.fn((): ClockReading => at);

type FakeTimers = {
  readonly setTimer: jest.Mock<number, [callback: () => void, ms: number]>;
  readonly clearTimer: jest.Mock<void, [id: number]>;
  /** Moves the clock on, firing each timer that comes due, as the browser does. */
  readonly advance: (ms: number) => void;
  /** How many timers are set and have neither fired nor been cleared. */
  readonly live: () => number;
};

/**
 * Stand-ins for the window's setTimeout and clearTimeout, on a clock of their own. Each is a
 * jest.fn, so a test sees the delays asked for and the object each call was made on.
 */
function fakeTimers(): FakeTimers {
  const live = new Map<number, { readonly due: number; readonly callback: () => void }>();
  let time = 0;
  let lastId = 0;
  const setTimer = jest.fn((callback: () => void, ms: number): number => {
    lastId += 1;
    live.set(lastId, { due: time + ms, callback });
    return lastId;
  });
  const clearTimer = jest.fn((id: number): void => {
    live.delete(id);
  });
  const advance = (ms: number): void => {
    time += ms;
    [...live].filter(([, timer]) => timer.due <= time).forEach(([id, { callback }]) => {
      live.delete(id);
      callback();
    });
  };
  return { setTimer, clearTimer, advance, live: () => live.size };
}

type HeldRequest = { readonly url: string; readonly init: RequestInit; readonly answer: (response: Response) => void };

/**
 * A stand-in for fetch that holds each request until the test answers it. Like the browser's
 * fetch, it rejects with the signal's reason once the signal aborts, unless it has answered already.
 */
function holdingFetch(): { readonly fetchFn: FetchFn; readonly held: readonly HeldRequest[] } {
  const held: HeldRequest[] = [];
  const fetchFn: FetchFn = (url, init) => new Promise<Response>((resolve, reject) => {
    held.push({ url, init, answer: resolve });
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });
  return { fetchFn, held };
}

/** Checks the helper asked for that many sessions: a failed expectation, not a throw, when it asked for fewer. */
const expectAsked = (count: number): void => expect(sessionRequests.mock.calls.length).toBeGreaterThanOrEqual(count);

/** What the watched session request at the index came back with, once it has. */
function answerOf(index: number): Promise<SessionResult> {
  expectAsked(index + 1);
  return sessionRequests.mock.results[index].value;
}

/** The signal the helper handed the session request at the index. */
function signalOf(index: number): AbortSignal {
  expectAsked(index + 1);
  return sessionRequests.mock.calls[index][1];
}

type Listener = (event: Event) => void;
type Listening = readonly [type: string, listener: Listener];

type FakeDocument = {
  readonly doc: VisibilityDocument;
  readonly add: jest.Mock<void, [type: string, listener: Listener]>;
  readonly remove: jest.Mock<void, [type: string, listener: Listener]>;
  /** The listeners on the document, in order. */
  readonly listening: () => readonly Listening[];
  /** Hides or shows the tab, firing visibilitychange as the browser does. */
  readonly turn: (state: DocumentVisibilityState) => void;
};

/** A stand-in for the page's document, with the tab in view, as when the player mounts. */
function fakeDocument(): FakeDocument {
  let visibilityState: DocumentVisibilityState = "visible";
  let listening: readonly Listening[] = [];
  const add = jest.fn((type: string, listener: Listener): void => {
    listening = [...listening, [type, listener]];
  });
  const remove = jest.fn((type: string, listener: Listener): void => {
    listening = listening.filter(([t, l]) => t !== type || l !== listener);
  });
  const doc = {
    get visibilityState(): DocumentVisibilityState {
      return visibilityState;
    },
    addEventListener: add,
    removeEventListener: remove,
  };
  const turn = (state: DocumentVisibilityState): void => {
    visibilityState = state;
    const event = new Event("visibilitychange");
    listening.filter(([type]) => type === "visibilitychange").forEach(([, listener]) => listener(event));
  };
  return { doc: doc as unknown as VisibilityDocument, add, remove, listening: () => listening, turn };
}

/** A stand-in window, and the store's events it carries, in order. */
function storeWindow(): { readonly win: EventTarget; readonly heard: readonly string[] } {
  const win = new EventTarget();
  const heard: string[] = [];
  win.addEventListener(LESSON_DATA_CHANGED, (event) => heard.push(event.type));
  return { win, heard };
}

type Page = {
  readonly doc: Document;
  readonly video: HTMLMediaElement;
  readonly frame: Pick<HTMLElement, "focus">;
  /** What was done to the page, in order: each full screen exit, and each focus with its options. */
  readonly log: readonly string[];
};

type PageSettings = {
  /**
   * What reports full screen: the document, through the standard names, or only through WebKit's,
   * as Safari before 16.4 does ("webkit"), or only the video, as iPhone's own video full screen does
   * (D7), or nothing, when the player is watched in the page.
   */
  readonly screen?: "document" | "webkit" | "video" | "none";
  /** Where focus is: on the page's body, nowhere, on a button or on the video. */
  readonly focus?: "body" | "nowhere" | "button" | "video";
};

/** A stand-in page with the player on it: the document, the video and the frame. */
function fakePage({ screen = "document", focus = "body" }: PageSettings = {}): Page {
  const log: string[] = [];
  const focusable = (name: string): { readonly nodeName: string; readonly focus: (options?: FocusOptions) => void } => ({
    nodeName: name.toUpperCase(),
    focus: (options) => {
      log.push(`${name}.focus(${JSON.stringify(options)})`);
    },
  });
  const video = {
    ...focusable("video"),
    webkitDisplayingFullscreen: screen === "video",
    webkitExitFullscreen: (): void => {
      log.push("video.webkitExitFullscreen");
    },
  };
  const body = { nodeName: "BODY" };
  const doc = {
    body,
    activeElement: { body, nowhere: null, button: focusable("button"), video }[focus],
    fullscreenElement: screen === "document" ? video : null,
    webkitFullscreenElement: screen === "webkit" ? video : null,
    exitFullscreen: (): Promise<void> => {
      log.push("document.exitFullscreen");
      return Promise.resolve();
    },
    webkitExitFullscreen: (): void => {
      log.push("document.webkitExitFullscreen");
    },
  };
  return { doc: doc as unknown as Document, video: video as unknown as HTMLMediaElement, frame: focusable("frame"), log };
}

const FOCUSED_VIDEO = 'video.focus({"preventScroll":true})';

describe("runSessionRequest", () => {
  it("runs the session request and dispatches its answer with the time", async () => {
    const { fetchFn, held } = holdingFetch();
    const now = clockAt(after(2 * SECOND));
    const dispatch = dispatcher();
    runSessionRequest({ request: { id: 3, reason: "renew" }, lessonId: LESSON, fetchFn, now, dispatch });
    // The real session request, for this lesson, with this fetch and a live signal of its own.
    expect(sessionRequests).toHaveBeenCalledTimes(1);
    const [[lessonId, signal, sentFetch]] = sessionRequests.mock.calls;
    expect(lessonId).toBe(LESSON);
    expect(sentFetch).toBe(fetchFn);
    expect(signal.aborted).toBe(false);
    expect(held.map(({ url }) => url)).toEqual(["/api/media/lessons/lesson-1/playback/"]);
    // Compared in a boolean: two signals look alike to toEqual, and Jest's diff can't print Node's signals.
    expect(held[0].init.signal === signal).toBe(true);
    // The clocks are read as the answer arrives, which is when the renewal counts from (D2).
    expect(now).not.toHaveBeenCalled();
    held[0].answer(Response.json(ROUTE_ANSWER));
    const result = await answerOf(0);
    expect(result).toEqual(SESSION_OK);
    expect(dispatched(dispatch)).toStrictEqual([{ type: "session", id: 3, result, at: after(2 * SECOND) }]);
    expect((dispatched(dispatch)[0] as SessionAnswer).result).toBe(result);
    expect(now).toHaveBeenCalledTimes(1);
    // Whatever the answer says goes on as it came, a refusal too: the reducer maps it (D3).
    const refused = holdingFetch();
    runSessionRequest({ request: { id: 4, reason: "refused" }, lessonId: LESSON, fetchFn: refused.fetchFn, now, dispatch });
    refused.held[0].answer(Response.json({ error: "Not found." }, { status: 404 }));
    await answerOf(1);
    expect(dispatched(dispatch)[1]).toStrictEqual({ type: "session", id: 4, result: { kind: "refused", status: 404 }, at: after(2 * SECOND) });
  });

  it("an aborted request dispatches nothing", async () => {
    const now = clockAt(after(SECOND));
    const dispatch = dispatcher();
    // Cleaned up while out: like the browser's, the stand-in fetch rejects, so it comes back failed.
    const out = holdingFetch();
    runSessionRequest({ request: { id: 1, reason: "open" }, lessonId: LESSON, fetchFn: out.fetchFn, now, dispatch })();
    expect(signalOf(0).aborted).toBe(true);
    await expect(answerOf(0)).resolves.toEqual({ kind: "failed" });
    // Answered just before the cleanup ran, but read after it: dropped too, however good.
    const answered = holdingFetch();
    const cleanup = runSessionRequest({ request: { id: 2, reason: "renew" }, lessonId: LESSON, fetchFn: answered.fetchFn, now, dispatch });
    answered.held[0].answer(Response.json(ROUTE_ANSWER));
    cleanup();
    await expect(answerOf(1)).resolves.toEqual(SESSION_OK);
    expect(dispatch).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
    // A failure the cleanup didn't cause still goes on: the reducer shows P4 a for it.
    const failing: FetchFn = () => Promise.reject(new TypeError("Failed to fetch"));
    runSessionRequest({ request: { id: 3, reason: "open" }, lessonId: LESSON, fetchFn: failing, now, dispatch });
    await answerOf(2);
    expect(dispatched(dispatch)).toStrictEqual([{ type: "session", id: 3, result: { kind: "failed" }, at: after(SECOND) }]);
  });
});

describe("scheduleRenewal", () => {
  it("schedules the renewal tick from the clock and clears it", () => {
    const { setTimer, clearTimer, advance, live } = fakeTimers();
    const now = clockAt(after(SECOND));
    const dispatch = dispatcher();
    scheduleRenewal({ clock: CLOCK, now, setTimer, clearTimer, dispatch });
    // Due 540 s after the answer, and read a second after it: one timer, for the 539 s left.
    expect(setTimer.mock.calls).toStrictEqual([[expect.any(Function), 539 * SECOND]]);
    advance(539 * SECOND - 1);
    expect(dispatch).not.toHaveBeenCalled();
    now.mockReturnValue(after(540 * SECOND));
    advance(1);
    expect(dispatched(dispatch)).toStrictEqual([{ type: "tick", at: after(540 * SECOND) }]);
    expect(live()).toBe(0);
    // Cleared before it fires, as when a new clock comes or the player unmounts: no tick comes.
    const cleanup = scheduleRenewal({ clock: CLOCK, now: clockAt(after(SECOND)), setTimer, clearTimer, dispatch });
    cleanup();
    expect(clearTimer.mock.calls).toStrictEqual([[setTimer.mock.results[1].value]]);
    advance(HOUR);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  // A tick that finds nothing due leaves the state as it was, so the clock stays and nothing would
  // set the timer again. Firefox runs a timeout early when the system's timer fires early, and a
  // browser that rounds its clocks can read short of the mark on a timer that fired on time.
  it("a timer that fires before the renewal is due sets itself again, and the cleanup clears the newest timer", () => {
    const { setTimer, clearTimer, advance, live } = fakeTimers();
    const now = clockAt(after(SECOND));
    const dispatch = dispatcher();
    scheduleRenewal({ clock: CLOCK, now, setTimer, clearTimer, dispatch });
    // It fires on time by its own clock, but the page's clocks read short of the mark, by 4 ms on the
    // wall clock and 2.5 ms on the monotonic one: no tick, and a timer for the time left on the
    // first clock to get there, rounded up.
    now.mockReturnValue(reading(CLOCK.due.wall - 4, CLOCK.due.mono - 2.5));
    advance(539 * SECOND);
    expect(dispatch).not.toHaveBeenCalled();
    expect(setTimer.mock.calls.map(([, ms]) => ms)).toEqual([539 * SECOND, 3]);
    // Due on the monotonic clock, though still short on the wall clock: either is enough, as for isDue.
    const due = reading(CLOCK.due.wall - 1, CLOCK.due.mono + 0.5);
    now.mockReturnValue(due);
    advance(3);
    expect(dispatched(dispatch)).toStrictEqual([{ type: "tick", at: due }]);
    expect(live()).toBe(0);
    // Past the mark on the wall clock but minutes short on the monotonic one, as after a sleep that
    // stopped the monotonic clock: the tick goes out, rather than a timer for the monotonic clock.
    const slept = clockAt(after(SECOND));
    scheduleRenewal({ clock: CLOCK, now: slept, setTimer, clearTimer, dispatch });
    const woke = reading(CLOCK.due.wall + 5 * MINUTE, CLOCK.due.mono - 4 * MINUTE);
    slept.mockReturnValue(woke);
    advance(539 * SECOND);
    expect(dispatched(dispatch)[1]).toStrictEqual({ type: "tick", at: woke });
    expect(live()).toBe(0);
    // Cleaned up once it has set itself again, as when a new clock comes: the newest timer is cleared.
    const early = clockAt(after(SECOND));
    const cleanup = scheduleRenewal({ clock: CLOCK, now: early, setTimer, clearTimer, dispatch });
    early.mockReturnValue(after(540 * SECOND - 1));
    advance(539 * SECOND);
    expect(setTimer.mock.calls.map(([, ms]) => ms)).toEqual([539 * SECOND, 3, 539 * SECOND, 539 * SECOND, 1]);
    cleanup();
    expect(clearTimer.mock.calls).toStrictEqual([[setTimer.mock.results[4].value]]);
    expect(live()).toBe(0);
    advance(HOUR);
    expect(dispatch).toHaveBeenCalledTimes(2);
    // A reading that isn't a number is never short of the mark, so no timer sets itself again without
    // end: the tick goes out, and the reducer finds nothing due in it.
    const broken = clockAt(after(SECOND));
    scheduleRenewal({ clock: CLOCK, now: broken, setTimer, clearTimer, dispatch });
    broken.mockReturnValue(reading(Number.NaN, Number.NaN));
    advance(539 * SECOND);
    expect(dispatched(dispatch)[2]).toStrictEqual({ type: "tick", at: reading(Number.NaN, Number.NaN) });
    expect(live()).toBe(0);
  });

  it("times the tick for whichever clock reaches the renewal first, in whole milliseconds within setTimeout's range", () => {
    const delayFor = (at: ClockReading, clock: RenewalClock = CLOCK): number => {
      const { setTimer, clearTimer } = fakeTimers();
      scheduleRenewal({ clock, now: clockAt(at), setTimer, clearTimer, dispatch: dispatcher() });
      expect(setTimer).toHaveBeenCalledTimes(1);
      return setTimer.mock.calls[0][1];
    };
    // The wall clock is 99 s ahead of the monotonic one, as after a sleep that stopped the monotonic clock.
    expect(delayFor(reading(OPENED.wall + 100 * SECOND, OPENED.mono + SECOND))).toBe(440 * SECOND);
    // The wall clock was set back an hour: the monotonic clock still counts 539 s.
    expect(delayFor(reading(OPENED.wall - HOUR, OPENED.mono + SECOND))).toBe(539 * SECOND);
    // Already due on one clock: at once, never a negative delay.
    expect(delayFor(reading(OPENED.wall + 600 * SECOND, OPENED.mono + SECOND))).toBe(0);
    // setTimeout drops a fraction, and would fire just before the renewal is due, so the delay rounds up.
    expect(delayFor(reading(OPENED.wall, OPENED.mono + 3.75))).toBe(539_997);
    // setTimeout keeps a delay in a signed 32-bit integer, and fires a longer one at once.
    expect(delayFor(OPENED, { due: after(30 * DAY), expires: after(31 * DAY) })).toBe(2_147_483_647);
  });
});

describe("watchVisibility", () => {
  it("dispatches a tick when the tab becomes visible", () => {
    const page = fakeDocument();
    const now = clockAt(after(5 * MINUTE));
    const dispatch = dispatcher();
    watchVisibility({ doc: page.doc, now, dispatch });
    page.turn("hidden");
    expect(dispatch).not.toHaveBeenCalled();
    page.turn("visible");
    expect(dispatched(dispatch)).toStrictEqual([{ type: "tick", at: after(5 * MINUTE) }]);
    // Each return to the tab reads the clocks afresh.
    now.mockReturnValue(after(20 * MINUTE));
    page.turn("hidden");
    page.turn("visible");
    expect(dispatched(dispatch)).toStrictEqual([{ type: "tick", at: after(5 * MINUTE) }, { type: "tick", at: after(20 * MINUTE) }]);
    expect(now).toHaveBeenCalledTimes(2);
  });

  it("its cleanup removes exactly its own listener, from the document", () => {
    const page = fakeDocument();
    // The store listens for the same event (store.tsx:312), and must go on hearing it.
    const storeListener = jest.fn();
    page.doc.addEventListener("visibilitychange", storeListener);
    const dispatch = dispatcher();
    const cleanup = watchVisibility({ doc: page.doc, now: clockAt(OPENED), dispatch });
    expect(page.add.mock.calls.map(([type]) => type)).toEqual(["visibilitychange", "visibilitychange"]);
    const [, [, ours]] = page.add.mock.calls;
    cleanup();
    // Added and removed with the same two arguments and no options: once would drop the listener
    // the first time the tab is hidden, and a capture flag the removal lacks would leave it in place.
    expect(page.add.mock.calls[1]).toStrictEqual(["visibilitychange", ours]);
    expect(page.remove.mock.calls).toStrictEqual([["visibilitychange", ours]]);
    // Called on the document: a browser's addEventListener throws on anything else.
    expect(page.add.mock.contexts[1]).toBe(page.doc);
    expect(page.remove.mock.contexts[0]).toBe(page.doc);
    page.turn("hidden");
    page.turn("visible");
    expect(dispatch).not.toHaveBeenCalled();
    expect(storeListener).toHaveBeenCalledTimes(2);
  });
});

describe("scheduleSlowLine", () => {
  it("shows the slow line after 10 s in a loading phase only", () => {
    for (const phase of ["opening", "starting", "rereading"] as const) {
      const { setTimer, clearTimer, advance } = fakeTimers();
      const dispatch = dispatcher();
      scheduleSlowLine({ phase, setTimer, clearTimer, dispatch });
      expect(setTimer.mock.calls).toStrictEqual([[expect.any(Function), 10 * SECOND]]);
      advance(10 * SECOND - 1);
      expect(dispatch).not.toHaveBeenCalled();
      advance(1);
      expect(dispatched(dispatch)).toStrictEqual([{ type: "slow" }]);
    }
    for (const phase of ["idle", "watching", "error"] as const) {
      const { setTimer, clearTimer, advance } = fakeTimers();
      const dispatch = dispatcher();
      expect(scheduleSlowLine({ phase, setTimer, clearTimer, dispatch })()).toBeUndefined();
      advance(HOUR);
      expect([setTimer.mock.calls, clearTimer.mock.calls, dispatch.mock.calls]).toEqual([[], [], []]);
    }
  });

  // player-state.ts keeps its own set of loading phases, unexported, so this pins the copy here to
  // what the state machine does with it: the phases P2 shows in, and the ones slow acts in.
  it("times the slow line in exactly the phases viewOf shows loading in, which slow acts in", () => {
    const stateIn = (phase: PlayerPhase): PlayerState => ({ ...initialPlayerState(), phase, error: phase === "error" ? "a" : null });
    const timed = PHASES.filter((phase) => {
      const { setTimer, clearTimer } = fakeTimers();
      scheduleSlowLine({ phase, setTimer, clearTimer, dispatch: dispatcher() });
      return setTimer.mock.calls.length > 0;
    });
    const loading = PHASES.filter((phase) => viewOf(stateIn(phase)).overlay.kind === "loading");
    const acted = PHASES.filter((phase) => playerReducer(stateIn(phase), { type: "slow" }).slow);
    expect(loading).toEqual(["opening", "starting", "rereading"]);
    expect(timed).toEqual(loading);
    expect(acted).toEqual(loading);
  });
});

describe("startReread", () => {
  it("startReread asks for the re-read and tells the parent once per refusal", () => {
    const { win, heard } = storeWindow();
    const handled: HandledRefusal = { current: null };
    const { setTimer, clearTimer } = fakeTimers();
    const order: unknown[] = [];
    win.addEventListener(LESSON_DATA_CHANGED, () => order.push(["re-read", handled.current]));
    const onRefused = jest.fn(() => {
      order.push(["parent told", heard.length]);
    });
    const now = clockAt(after(MINUTE));
    const reread = (rereadOf: number | null): (() => void) =>
      startReread({ rereadOf, handled, win, now, onRefused, setTimer, clearTimer, dispatch: dispatcher() });
    reread(2);
    // The ref first, so no run can ask twice for one refusal, then the re-read, then the parent.
    expect(order).toEqual([["re-read", 2], ["parent told", 1]]);
    expect(handled.current).toBe(2);
    // Through the module's guard, with the window and the monotonic reading.
    expect(rereads).toHaveBeenCalledTimes(1);
    expect(rereads.mock.calls[0][0]).toBe(win);
    expect(rereads.mock.calls[0][1]).toBe(after(MINUTE).mono);
    // The same refusal again, as on a later run for it: nothing more.
    reread(2);
    expect(heard).toEqual([LESSON_DATA_CHANGED]);
    expect(onRefused).toHaveBeenCalledTimes(1);
    // A new refusal, a minute on, asks once more.
    now.mockReturnValue(after(2 * MINUTE));
    reread(5);
    expect(heard).toEqual([LESSON_DATA_CHANGED, LESSON_DATA_CHANGED]);
    expect(onRefused).toHaveBeenCalledTimes(2);
    expect(handled.current).toBe(5);
    // Outside a re-read, nothing: no re-read, no timer, and the ref keeps the last refusal.
    expect(reread(null)()).toBeUndefined();
    expect(heard).toHaveLength(2);
    expect(onRefused).toHaveBeenCalledTimes(2);
    expect(handled.current).toBe(5);
    expect(setTimer).toHaveBeenCalledTimes(3);
    // onRefused is optional: without it, the re-read is asked for all the same.
    startReread({ rereadOf: 9, handled, win, now: clockAt(after(3 * MINUTE)), setTimer, clearTimer, dispatch: dispatcher() });
    expect(heard).toHaveLength(3);
    expect(handled.current).toBe(9);
  });

  it("a Strict Mode re-run dispatches the re-read once", () => {
    const { win, heard } = storeWindow();
    const handled: HandledRefusal = { current: null };
    const onRefused = jest.fn();
    const { setTimer, clearTimer, live } = fakeTimers();
    const run = (): (() => void) => startReread({ rereadOf: 1, handled, win, now: clockAt(OPENED), onRefused, setTimer, clearTimer, dispatch: dispatcher() });
    run()();
    run();
    expect(heard).toEqual([LESSON_DATA_CHANGED]);
    expect(onRefused).toHaveBeenCalledTimes(1);
    // The ref stops the second run before the guard, which never hears of it.
    expect(rereads).toHaveBeenCalledTimes(1);
    // The second run still ends the re-read: its timer is the one left.
    expect(live()).toBe(1);
  });

  it("startReread ends a re-read after 15 s, and its cleanup clears the timer", () => {
    const { setTimer, clearTimer, advance, live } = fakeTimers();
    const handled: HandledRefusal = { current: null };
    const { win } = storeWindow();
    const dispatch = dispatcher();
    const reread = (rereadOf: number): (() => void) => startReread({ rereadOf, handled, win, now: clockAt(OPENED), setTimer, clearTimer, dispatch });
    reread(1);
    expect(setTimer.mock.calls).toStrictEqual([[expect.any(Function), 15 * SECOND]]);
    advance(15 * SECOND - 1);
    expect(dispatch).not.toHaveBeenCalled();
    advance(1);
    expect(dispatched(dispatch)).toStrictEqual([{ type: "rereadTimeout" }]);
    // Cleaned up first, as when a fresh media object ends the re-read: no timeout comes.
    const cleanup = reread(2);
    cleanup();
    expect(clearTimer.mock.calls).toStrictEqual([[setTimer.mock.results[1].value]]);
    advance(HOUR);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(live()).toBe(0);
  });

  // Security review F2b, note 1: a remounted container starts with an empty ref and its first
  // request's id, so it asks again for its first refusal. The guard holds that reload back, but the
  // parent still hears of the refusal, and the re-read still ends.
  it("after a remount, the guard holds the reload back, yet the parent is told and the re-read ends after 15 s", () => {
    const { win, heard } = storeWindow();
    const onRefused = jest.fn();
    const { setTimer, clearTimer, advance } = fakeTimers();
    const dispatch = dispatcher();
    const now = clockAt(after(MINUTE));
    startReread({ rereadOf: 1, handled: { current: null }, win, now, onRefused, setTimer, clearTimer, dispatch })();
    now.mockReturnValue(after(MINUTE + 5 * SECOND));
    startReread({ rereadOf: 1, handled: { current: null }, win, now, onRefused, setTimer, clearTimer, dispatch });
    expect(rereads.mock.results.map(({ value }) => value)).toEqual([true, false]);
    expect(heard).toEqual([LESSON_DATA_CHANGED]);
    expect(onRefused).toHaveBeenCalledTimes(2);
    advance(15 * SECOND);
    expect(dispatched(dispatch)).toStrictEqual([{ type: "rereadTimeout" }]);
  });
});

describe("noteMediaChange", () => {
  it("noteMediaChange dispatches mediaChanged", () => {
    const dispatch = dispatcher();
    const cleanup = noteMediaChange({ dispatch });
    expect(dispatched(dispatch)).toStrictEqual([{ type: "mediaChanged" }]);
    // Nothing to clean up: the next fresh media object is a change of its own.
    expect(cleanup()).toBeUndefined();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

describe("exitFullscreenFor", () => {
  it("leaves full screen when the count goes up, and does nothing at 0", () => {
    const atMount = fakePage();
    expect(exitFullscreenFor({ count: 0, doc: atMount.doc, link: { media: atMount.video }, frame: atMount.frame })()).toBeUndefined();
    expect(atMount.log).toEqual([]);
    // Each new version adds one to the count (D7). Focus is on a button here, so it stays there.
    for (const count of [1, 2]) {
      const page = fakePage({ focus: "button" });
      exitFullscreenFor({ count, doc: page.doc, link: { media: page.video }, frame: page.frame });
      expect(page.log).toEqual(["document.exitFullscreen"]);
    }
    // iPhone's own video full screen answers only to the video, so this one is left through the link's video.
    const phone = fakePage({ screen: "video", focus: "button" });
    exitFullscreenFor({ count: 1, doc: phone.doc, link: { media: phone.video }, frame: phone.frame });
    expect(phone.log).toEqual(["video.webkitExitFullscreen"]);
  });

  it("after leaving full screen, focuses the video when focus is on the page", () => {
    for (const focus of ["body", "nowhere"] as const) {
      const page = fakePage({ focus });
      exitFullscreenFor({ count: 1, doc: page.doc, link: { media: page.video }, frame: page.frame });
      expect(page.log).toEqual(["document.exitFullscreen", FOCUSED_VIDEO]);
    }
  });

  // Every exit leaveFullscreen calls is a real one, not only the standard document's (D16, task
  // 4.2.13a): Safari before 16.4 reports full screen only through WebKit's names, and iPhone's own
  // video full screen only through the video, while the document reports none (D7).
  it("after WebKit's document exit or the video's own, focuses the video when focus is on the page", () => {
    const exits = { webkit: "document.webkitExitFullscreen", video: "video.webkitExitFullscreen" } as const;
    for (const screen of ["webkit", "video"] as const) {
      for (const focus of ["body", "nowhere"] as const) {
        const page = fakePage({ screen, focus });
        exitFullscreenFor({ count: 1, doc: page.doc, link: { media: page.video }, frame: page.frame });
        expect(page.log).toEqual([exits[screen], FOCUSED_VIDEO]);
      }
    }
  });

  it("leaves focus alone when it is elsewhere", () => {
    for (const focus of ["button", "video"] as const) {
      const page = fakePage({ focus });
      exitFullscreenFor({ count: 1, doc: page.doc, link: { media: page.video }, frame: page.frame });
      expect(page.log).toEqual(["document.exitFullscreen"]);
    }
  });

  // D16: focus moves only after a real exit (task 4.2.13a). A new version watched in the page drops
  // no focus, so focus on the page there is the learner's own, as a click on the lesson text puts it
  // there, and moving it would pull a screen reader away from the lesson to the video.
  it("leaves focus where it is for a new version watched in the page", () => {
    // Focus on the body, or nowhere, stays there: no exit and no focus call at all, with a video or
    // without one.
    for (const focus of ["body", "nowhere"] as const) {
      const page = fakePage({ screen: "none", focus });
      exitFullscreenFor({ count: 1, doc: page.doc, link: { media: page.video }, frame: page.frame });
      exitFullscreenFor({ count: 1, doc: page.doc, link: { media: null }, frame: page.frame });
      expect(page.log).toEqual([]);
    }
    // Focus the learner put on a button stays there, in the page as in full screen.
    const button = fakePage({ screen: "none", focus: "button" });
    exitFullscreenFor({ count: 1, doc: button.doc, link: { media: button.video }, frame: button.frame });
    expect(button.log).toEqual([]);
  });

  // As Dismiss does (task 4.2.14): with no video, the frame takes focus, so it isn't left on the page.
  it("focuses the frame when there is no video", () => {
    const page = fakePage();
    exitFullscreenFor({ count: 1, doc: page.doc, link: { media: null }, frame: page.frame });
    expect(page.log).toEqual(["document.exitFullscreen", 'frame.focus({"preventScroll":true})']);
    const bare = fakePage();
    expect(() => exitFullscreenFor({ count: 1, doc: bare.doc, link: { media: null }, frame: null })).not.toThrow();
    expect(bare.log).toEqual(["document.exitFullscreen"]);
  });
});

describe("every helper", () => {
  it("running a helper, cleaning up and running it again (Strict Mode) leaves one live timer or request", async () => {
    // The session request: the first run's is aborted, so only the second one's answer goes on.
    const { fetchFn, held } = holdingFetch();
    const answered = dispatcher();
    const request: SessionRequest = { id: 1, reason: "open" };
    const ask = (): (() => void) => runSessionRequest({ request, lessonId: LESSON, fetchFn, now: clockAt(OPENED), dispatch: answered });
    ask()();
    ask();
    expect([signalOf(0).aborted, signalOf(1).aborted]).toEqual([true, false]);
    held[1].answer(Response.json(ROUTE_ANSWER));
    await Promise.all([answerOf(0), answerOf(1)]);
    expect(dispatched(answered)).toStrictEqual([{ type: "session", id: 1, result: SESSION_OK, at: OPENED }]);

    // The timers: one is left, and it fires once.
    const twice = (run: (timers: TimerFns<number>, dispatch: PlayerDispatch) => () => void): readonly unknown[] => {
      const { setTimer, clearTimer, advance, live } = fakeTimers();
      const dispatch = dispatcher();
      run({ setTimer, clearTimer }, dispatch)();
      run({ setTimer, clearTimer }, dispatch);
      const left = live();
      advance(HOUR);
      return [left, dispatched(dispatch)];
    };
    // Read at the mark, so the timer's tick finds the renewal due when it fires.
    expect(twice((timers, dispatch) => scheduleRenewal({ clock: CLOCK, now: clockAt(CLOCK.due), ...timers, dispatch })))
      .toStrictEqual([1, [{ type: "tick", at: CLOCK.due }]]);
    expect(twice((timers, dispatch) => scheduleSlowLine({ phase: "opening", ...timers, dispatch }))).toStrictEqual([1, [{ type: "slow" }]]);
    const handled: HandledRefusal = { current: null };
    const { win } = storeWindow();
    expect(twice((timers, dispatch) => startReread({ rereadOf: 1, handled, win, now: clockAt(OPENED), ...timers, dispatch })))
      .toStrictEqual([1, [{ type: "rereadTimeout" }]]);

    // The listener: one is left, which ticks once each time the tab comes back.
    const page = fakeDocument();
    const watched = dispatcher();
    watchVisibility({ doc: page.doc, now: clockAt(OPENED), dispatch: watched })();
    watchVisibility({ doc: page.doc, now: clockAt(OPENED), dispatch: watched });
    expect(page.listening()).toHaveLength(1);
    page.turn("hidden");
    page.turn("visible");
    expect(dispatched(watched)).toStrictEqual([{ type: "tick", at: OPENED }]);
  });

  it("starts nothing without a request, a clock or a refusal, and its cleanup does nothing", () => {
    const { setTimer, clearTimer } = fakeTimers();
    const { fetchFn, held } = holdingFetch();
    const { win, heard } = storeWindow();
    const handled: HandledRefusal = { current: 3 };
    const onRefused = jest.fn();
    const now = clockAt(OPENED);
    const dispatch = dispatcher();
    const cleanups = [
      runSessionRequest({ request: null, lessonId: LESSON, fetchFn, now, dispatch }),
      scheduleRenewal({ clock: null, now, setTimer, clearTimer, dispatch }),
      startReread({ rereadOf: null, handled, win, now, onRefused, setTimer, clearTimer, dispatch }),
    ];
    expect(cleanups.map((cleanup) => cleanup())).toStrictEqual([undefined, undefined, undefined]);
    expect([sessionRequests.mock.calls, held, setTimer.mock.calls, clearTimer.mock.calls, heard]).toEqual([[], [], [], [], []]);
    expect([onRefused.mock.calls, now.mock.calls, dispatch.mock.calls]).toEqual([[], [], []]);
    expect(handled.current).toBe(3);
  });

  // The window's setTimeout and clearTimeout throw ("Illegal invocation") when called on any
  // object but the window, such as the helper's object of arguments, so each is called bare.
  it("calls the timer functions with no receiver, as the window's own must be called", () => {
    const { setTimer, clearTimer } = fakeTimers();
    const dispatch = dispatcher();
    scheduleRenewal({ clock: CLOCK, now: clockAt(OPENED), setTimer, clearTimer, dispatch })();
    scheduleSlowLine({ phase: "starting", setTimer, clearTimer, dispatch })();
    startReread({ rereadOf: 4, handled: { current: null }, win: storeWindow().win, now: clockAt(OPENED), setTimer, clearTimer, dispatch })();
    // toStrictEqual, since toEqual takes an empty list for a list of undefined.
    expect(setTimer.mock.contexts).toStrictEqual([undefined, undefined, undefined]);
    expect(clearTimer.mock.contexts).toStrictEqual([undefined, undefined, undefined]);
  });

  // The container hands over the window's own timer functions. Types only: Jest doesn't type-check
  // here (fact 15), so only npx tsc --noEmit -p . checks this line, failing if they stop fitting.
  it("takes the window's own setTimeout and clearTimeout (checked by tsc)", () => {
    type WindowTimers = { readonly setTimer: Window["setTimeout"]; readonly clearTimer: Window["clearTimeout"] };
    const fits: WindowTimers extends TimerFns<number> ? true : never = true;
    expect(fits).toBe(true);
  });
});
