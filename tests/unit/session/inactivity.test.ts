// The inactivity guard's rules (plan task 3.4), run against Jest's fake timers, which Date follows.
// The controller reaches the world only through what it is handed: here the clock and the timers
// are Jest's, the shared stamp is a variable behind two mock functions, the session read and the
// sign-out are mock functions, and the session holds are a stand-in with a held flag and a
// listener list. The browser's side, the real holds module and next-auth's calls are
// inactivity-guard.test.ts's. Times are written out rather than taken from the module's
// constants, so a changed constant fails here instead of moving the expectations with it.
import { createInactivityGuard, readBusyStamp, type GuardDependencies } from "@/lib/session/inactivity";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Saturday 5 December 2026, 09:00:00 UTC.
const START = Date.UTC(2026, 11, 5, 9, 0, 0);

/** A stand-in for the session holds: a held flag, and the listeners told when it is set. */
function makeHolds(initiallyHeld: boolean) {
  let held = initiallyHeld;
  let listeners: readonly (() => void)[] = [];
  return {
    subscribe(listener: () => void): () => void {
      listeners = [...listeners, listener];
      return () => {
        listeners = listeners.filter((each) => each !== listener);
      };
    },
    isHeld: (): boolean => held,
    /** Sets the flag and tells every listener, as a hold or a release does. */
    set(next: boolean): void {
      held = next;
      listeners.forEach((listener) => listener());
    },
    /** Sets the flag and tells no one. */
    quietly(next: boolean): void {
      held = next;
    },
    listeners: (): readonly (() => void)[] => listeners,
  };
}

type Options = {
  readonly held?: boolean;
  readonly stamp?: string | null;
  /** Storage, the session read and the sign-out all throw, as a blocked browser API does. */
  readonly failing?: boolean;
  readonly setTimer?: GuardDependencies["setTimer"];
};

function setup({ held = false, stamp = null, failing = false, setTimer }: Options = {}) {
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
    isHeld: holds.isHeld,
  };
  const guard = createInactivityGuard(deps);
  const setStamp = (value: string | null): void => {
    stored = value;
  };
  return { guard, holds, readShared, writeShared, refresh, signOut, setStamp };
}

/** Moves the clock to the given time after START, running every timer due by then on the way. */
function advanceTo(offset: number): void {
  jest.advanceTimersByTime(START + offset - Date.now());
}

beforeEach(() => {
  jest.useFakeTimers({ now: START });
});

afterEach(() => {
  jest.useRealTimers();
});

describe("createInactivityGuard", () => {
  it("signs out once, an hour after it starts with no activity, and leaves no timer", () => {
    const { signOut } = setup();
    advanceTo(HOUR - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(HOUR);
    expect(signOut).toHaveBeenCalledTimes(1);
    advanceTo(4 * HOUR);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  // A day-old stamp is in storage, as in any browser that has uploaded or recorded before: nothing
  // ever removes it, and this tab's later activity must still decide.
  it("activity starts the hour again, with one timer however often it comes", () => {
    const { guard, signOut } = setup({ stamp: String(START - 24 * HOUR) });
    advanceTo(30 * MINUTE);
    guard.activity();
    Array.from({ length: 100 }).forEach(() => guard.activity());
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(90 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(90 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("activity after a sign-out starts a new hour", () => {
    const { guard, signOut } = setup();
    advanceTo(HOUR);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    advanceTo(HOUR + 5 * MINUTE);
    guard.activity();
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(2 * HOUR + 5 * MINUTE - 1);
    expect(signOut).toHaveBeenCalledTimes(1);
    advanceTo(2 * HOUR + 5 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(2);
  });

  it("while uploading, renews at once and every 10 minutes, stamps the time each time, and never signs out", () => {
    const { guard, refresh, writeShared, signOut } = setup();
    guard.setUploading(true);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(writeShared.mock.calls).toEqual([[String(START)]]);
    advanceTo(10 * MINUTE - 1);
    expect(refresh).toHaveBeenCalledTimes(1);
    advanceTo(10 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(2);
    advanceTo(3 * HOUR);
    expect(refresh).toHaveBeenCalledTimes(19);
    // One stamp with each renewal, holding that renewal's time.
    expect(writeShared.mock.calls).toEqual(Array.from({ length: 19 }, (_, index) => [String(START + index * 10 * MINUTE)]));
    expect(signOut).not.toHaveBeenCalled();
  });

  it("the end of uploading counts as activity: one last stamp, no more renewals, and the hour starts then", () => {
    const { guard, refresh, writeShared, signOut } = setup();
    guard.setUploading(true);
    advanceTo(2 * HOUR);
    const renewals = refresh.mock.calls.length;
    const stamps = writeShared.mock.calls.length;
    expect(jest.getTimerCount()).toBe(2);
    guard.setUploading(false);
    // A renewal at 2 h has just stamped the same time, so the count shows the end's own stamp.
    expect(writeShared.mock.calls.slice(stamps)).toEqual([[String(START + 2 * HOUR)]]);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(3 * HOUR - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(3 * HOUR);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(renewals);
  });

  it("a session hold counts like uploading, from the hold to its release", () => {
    const { holds, refresh, signOut } = setup();
    holds.set(true);
    advanceTo(70 * MINUTE);
    holds.set(false);
    expect(refresh).toHaveBeenCalledTimes(8);
    advanceTo(130 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(130 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(8);
  });

  it("a hold already taken when the guard starts makes it busy at once", () => {
    const { refresh, writeShared } = setup({ held: true });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(writeShared.mock.calls).toEqual([[String(START)]]);
    expect(jest.getTimerCount()).toBe(2);
  });

  it("stays busy until both uploading and the hold have ended, and repeats change nothing", () => {
    const { guard, holds, refresh, writeShared } = setup();
    // A repeated false, before anything is busy, is no end of busy: no stamp.
    guard.setUploading(false);
    holds.set(false);
    expect(writeShared).not.toHaveBeenCalled();
    guard.setUploading(true);
    guard.setUploading(true);
    holds.set(true);
    holds.set(true);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(2);
    guard.setUploading(false);
    advanceTo(10 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(2);
    holds.set(false);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(HOUR);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("waits until an hour after another tab's latest stamp, re-arming for exactly the time left", () => {
    const { setStamp, signOut } = setup();
    advanceTo(30 * MINUTE);
    setStamp(String(START + 30 * MINUTE));
    advanceTo(HOUR);
    expect(signOut).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(90 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(90 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  describe("readBusyStamp takes only whole digits no later than now", () => {
    // Sixteen digits that are no later than now, so only the length refuses them.
    it.each<[label: string, value: string | null]>([
      ["null", null],
      ["an empty string", ""],
      ["letters", "abc"],
      ["a decimal", "12.5"],
      ["a leading space", " 1"],
      ["a minus sign", "-1"],
      ["an exponent", "1e3"],
      ["hex", "0x1"],
      ["sixteen digits", "0000000000000001"],
      ["a time after now", String(START + 1)],
    ])("%s gives null", (_label, value) => {
      expect(readBusyStamp(value, START)).toBeNull();
    });

    it.each<[label: string, value: string, expected: number]>([
      ["zero", "0", 0],
      ["fifteen digits", "000000000000001", 1],
      ["a time before now", String(START - 1), START - 1],
      ["now", String(START), START],
    ])("%s gives its own number", (_label, value, expected) => {
      expect(readBusyStamp(value, START)).toBe(expected);
    });

    it.each<[label: string, value: string]>([
      ["a future stamp", String(START + 2 * HOUR)],
      ["soon", "soon"],
    ])("through the guard, %s in storage still signs out at 60 min", (_label, value) => {
      const { signOut } = setup({ stamp: value });
      advanceTo(HOUR - 1);
      expect(signOut).not.toHaveBeenCalled();
      advanceTo(HOUR);
      expect(signOut).toHaveBeenCalledTimes(1);
    });
  });

  // The upload ends off the renewals' 10-minute beat, and storage can't be read, so only the
  // end's own last activity can start the hour at 25 minutes.
  it("storage, refresh and sign-out that throw change nothing else", () => {
    const { guard, readShared, writeShared, refresh, signOut } = setup({ failing: true });
    expect(() => guard.setUploading(true)).not.toThrow();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(writeShared).toHaveBeenCalledTimes(1);
    expect(() => advanceTo(10 * MINUTE - 1)).not.toThrow();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(() => advanceTo(10 * MINUTE)).not.toThrow();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(() => advanceTo(25 * MINUTE)).not.toThrow();
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(() => guard.setUploading(false)).not.toThrow();
    expect(writeShared).toHaveBeenCalledTimes(4);
    expect(() => advanceTo(85 * MINUTE - 1)).not.toThrow();
    expect(readShared).toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(() => advanceTo(85 * MINUTE)).not.toThrow();
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    advanceTo(90 * MINUTE);
    guard.activity();
    expect(jest.getTimerCount()).toBe(1);
    expect(() => advanceTo(150 * MINUTE)).not.toThrow();
    expect(signOut).toHaveBeenCalledTimes(2);
  });

  // Busy through each source in turn: a late call that changes nothing while the other source
  // keeps the tab busy would show nothing, so each one meets a state where it would act.
  it("dispose clears both timers, unsubscribes and ignores every later call", () => {
    (["uploading", "held"] as const).forEach((source) => {
      const timerRuns: (() => void)[] = [];
      const { guard, holds, refresh, writeShared, signOut } = setup({
        setTimer: (run, ms) => {
          timerRuns.push(run);
          return setTimeout(run, ms);
        },
      });
      if (source === "uploading") guard.setUploading(true);
      else holds.set(true);
      const [listener] = holds.listeners();
      expect(jest.getTimerCount()).toBe(2);
      guard.dispose();
      expect(jest.getTimerCount()).toBe(0);
      expect(holds.listeners()).toEqual([]);
      guard.activity();
      guard.setUploading(false);
      guard.setUploading(true);
      holds.quietly(false);
      listener();
      holds.quietly(true);
      listener();
      // Counted before the clock moves: a timer armed by a late call would fire into its own
      // check and leave nothing behind by the end.
      const timersAfterCalls = jest.getTimerCount();
      jest.advanceTimersByTime(3 * HOUR);
      // A timer that fires late, after dispose has cleared it.
      timerRuns.forEach((run) => run());
      expect({
        source,
        timersAfterCalls,
        timers: jest.getTimerCount(),
        refreshes: refresh.mock.calls.length,
        stamps: writeShared.mock.calls.length,
        signOuts: signOut.mock.calls.length,
      }).toEqual({ source, timersAfterCalls: 0, timers: 0, refreshes: 1, stamps: 1, signOuts: 0 });
    });
  });

  // next-auth's sign-out can fail offline and leave the page, with no idle timer. A take started
  // and stopped from the floating controls brings this tab no input, so only the release is left
  // to start the next hour.
  it("the end of busy after a sign-out that left the page starts a new hour", () => {
    const { holds, signOut } = setup();
    advanceTo(HOUR);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    advanceTo(65 * MINUTE);
    holds.set(true);
    advanceTo(70 * MINUTE);
    holds.set(false);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(130 * MINUTE - 1);
    expect(signOut).toHaveBeenCalledTimes(1);
    advanceTo(130 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(2);
  });

  // The timers run on the browser's steady clock, but the hour is counted in Date.now(), which a
  // clock set back moves and the timers don't (jest.setSystemTime does the same). The clock moves
  // here, so the times are counted from now with advanceTimersByTime, not from START.
  it("a clock set back after the last input puts off the sign-out by an hour at most", () => {
    const { guard, signOut } = setup();
    advanceTo(50 * MINUTE);
    guard.activity();
    jest.advanceTimersByTime(5 * MINUTE);
    jest.setSystemTime(Date.now() - 24 * HOUR);
    // Just short of 110 minutes after the start, an hour after the input: no sign-out sooner.
    jest.advanceTimersByTime(55 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    // 170 minutes after the start: an hour late at most.
    jest.advanceTimersByTime(60 * MINUTE + 1);
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
