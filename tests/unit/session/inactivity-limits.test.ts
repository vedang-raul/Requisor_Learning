// How long a session hold or an upload keeps the session (plan task 3.4-L3), run as
// inactivity.test.ts runs the guard's other rules and over the same setup (fixtures/guard.ts):
// Jest's fake timers, which Date follows, and a stand-in for the session holds that answers the
// longest limit taken, or null. A hold or an upload keeps the session only while input is recent:
// a paused take for 60 minutes after the last input, a recording or an upload for 4 hours 30
// minutes. Past its limit the guard reads and stamps nothing more, so the usual hour runs from the
// last renewal. Input is activity(). The tab being shown or hidden is visibility(): it starts the
// hour again and is no input, since a display that turns off fires it with nobody there. Times are
// written out rather than taken from the module's constants, so a changed constant fails here
// instead of moving the expectations with it.
import { MAX_DURATION_SECONDS } from "@/lib/media/rules";
import { LONG_HOLD_MS, PAUSED_HOLD_MS } from "@/lib/session/inactivity";
import { advanceTo, HOUR, MINUTE, setup, START } from "./fixtures/guard";

type Guarded = ReturnType<typeof setup>;

/**
 * What a spell with the long limit does when it starts at START and no input follows: 27
 * renewals, the last at 4 h 20 min, none at 4 h 30 min, and the sign-out at 5 h 20 min exactly.
 */
function expectLongLimit({ refresh, writeShared, signOut }: Pick<Guarded, "refresh" | "writeShared" | "signOut">): void {
  advanceTo(4 * HOUR + 20 * MINUTE - 1);
  expect(refresh).toHaveBeenCalledTimes(26);
  advanceTo(4 * HOUR + 20 * MINUTE);
  expect(refresh).toHaveBeenCalledTimes(27);
  advanceTo(4 * HOUR + 30 * MINUTE);
  expect(refresh).toHaveBeenCalledTimes(27);
  expect(jest.getTimerCount()).toBe(1);
  advanceTo(5 * HOUR + 20 * MINUTE - 1);
  expect(signOut).not.toHaveBeenCalled();
  advanceTo(5 * HOUR + 20 * MINUTE);
  expect(signOut).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(27);
  expect(writeShared).toHaveBeenCalledTimes(27);
  expect(jest.getTimerCount()).toBe(0);
}

beforeEach(() => {
  jest.useFakeTimers({ now: START });
});

afterEach(() => {
  jest.useRealTimers();
});

describe("how long a hold or an upload keeps the session", () => {
  // inactivity.ts imports nothing from the media rules, which the app shell would then carry on
  // every page, so the longest lecture is held to them here.
  it("the limits: a paused take an hour, a recording or an upload the longest lecture and half an hour more", () => {
    expect(PAUSED_HOLD_MS).toBe(3_600_000);
    expect(LONG_HOLD_MS).toBe(16_200_000);
    expect(LONG_HOLD_MS).toBe((MAX_DURATION_SECONDS + 30 * 60) * 1000);
  });

  it("a paused take's hold renews for an hour after the last input, then stops: the last renewal is at 50 minutes and the sign-out an hour after it", () => {
    const { holds, refresh, writeShared, signOut } = setup();
    holds.set(3_600_000);
    advanceTo(50 * MINUTE - 1);
    expect(refresh).toHaveBeenCalledTimes(5);
    advanceTo(50 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(6);
    // One stamp with each renewal, holding that renewal's time, and none after the last.
    const stamps = Array.from({ length: 6 }, (_, index) => [String(START + index * 10 * MINUTE)]);
    advanceTo(HOUR);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(writeShared.mock.calls).toEqual(stamps);
    // Only the hour's own timer is left, armed for what is left of the hour since 50 minutes.
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(110 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(110 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    advanceTo(6 * HOUR);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(writeShared.mock.calls).toEqual(stamps);
  });

  it("input during a hold moves its limit: the renewals go on for an hour after that input", () => {
    const { guard, holds, refresh, signOut } = setup();
    holds.set(3_600_000);
    advanceTo(45 * MINUTE);
    guard.activity();
    // Input while the guard keeps the session costs no session read of its own.
    expect(refresh).toHaveBeenCalledTimes(5);
    advanceTo(100 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(11);
    advanceTo(160 * MINUTE - 1);
    expect(refresh).toHaveBeenCalledTimes(11);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(160 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("input after the limit, before the sign-out, renews at once and the hold keeps the session again", () => {
    const { guard, holds, refresh, writeShared, signOut } = setup();
    holds.set(3_600_000);
    advanceTo(75 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(jest.getTimerCount()).toBe(1);
    guard.activity();
    expect(refresh).toHaveBeenCalledTimes(7);
    expect(writeShared.mock.calls.slice(6)).toEqual([[String(START + 75 * MINUTE)]]);
    expect(jest.getTimerCount()).toBe(2);
    // A second input finds the guard keeping the session again and reads nothing: a session read
    // for every mouse move would be a flood.
    guard.activity();
    expect(refresh).toHaveBeenCalledTimes(7);
    expect(jest.getTimerCount()).toBe(2);
    // The 10-minute rhythm runs from that input: 85, 95 ... 125 minutes. At 135 the hold lets go
    // again, and the sign-out comes an hour after the renewal at 125.
    advanceTo(85 * MINUTE - 1);
    expect(refresh).toHaveBeenCalledTimes(7);
    advanceTo(85 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(8);
    advanceTo(125 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(12);
    advanceTo(185 * MINUTE - 1);
    expect(refresh).toHaveBeenCalledTimes(12);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(185 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("an upload renews for 4 hours 30 minutes after the last input, then stops, and the tab signs out an hour after the last renewal", () => {
    const parts = setup();
    parts.guard.setUploading(true);
    expectLongLimit(parts);
  });

  // What input after the limit does for a hold above, for an upload: one line serves both, and it
  // must not look at which of the two asks.
  it("input after an upload's limit, before the sign-out, renews at once too", () => {
    const { guard, refresh, writeShared } = setup();
    guard.setUploading(true);
    advanceTo(4 * HOUR + 40 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(27);
    expect(jest.getTimerCount()).toBe(1);
    guard.activity();
    expect(refresh).toHaveBeenCalledTimes(28);
    expect(writeShared.mock.calls.slice(27)).toEqual([[String(START + 4 * HOUR + 40 * MINUTE)]]);
    expect(jest.getTimerCount()).toBe(2);
  });

  it("a long hold has the upload's limit", () => {
    const parts = setup();
    parts.holds.set(16_200_000);
    expectLongLimit(parts);
  });

  it("with an upload and a paused hold together, the longer limit counts", () => {
    const parts = setup();
    parts.holds.set(3_600_000);
    parts.guard.setUploading(true);
    expect(parts.refresh).toHaveBeenCalledTimes(1);
    expectLongLimit(parts);
  });

  it("a hold that asks for more than the longest limit gets the longest limit", () => {
    const parts = setup();
    // 24 hours.
    parts.holds.set(86_400_000);
    expectLongLimit(parts);
  });

  // The holds module refuses such a limit (session-holds.test.ts). The guard doesn't rely on that.
  it("a hold whose limit is not a positive number keeps nothing: the usual hour runs", () => {
    const limits: readonly number[] = [Number.NaN, 0, -1];
    limits.forEach((limit) => {
      const { holds, refresh, writeShared, signOut } = setup();
      holds.set(limit);
      const timers = jest.getTimerCount();
      jest.advanceTimersByTime(HOUR - 1);
      const early = signOut.mock.calls.length;
      jest.advanceTimersByTime(1);
      expect({
        limit: String(limit),
        timers,
        early,
        signOuts: signOut.mock.calls.length,
        refreshes: refresh.mock.calls.length,
        stamps: writeShared.mock.calls.length,
      }).toEqual({ limit: String(limit), timers: 1, early: 0, signOuts: 1, refreshes: 0, stamps: 0 });
    });
    // With the clock set back before the hold is taken, the time since the last input is below
    // zero, and so below a limit of zero too: the limit itself must be refused. The hour is then
    // counted from the moved clock, as after any clock set back, so it ends an hour late.
    limits.forEach((limit) => {
      const { holds, refresh, writeShared, signOut } = setup();
      jest.setSystemTime(Date.now() - 24 * HOUR);
      holds.set(limit);
      const timers = jest.getTimerCount();
      jest.advanceTimersByTime(2 * HOUR - 1);
      const early = signOut.mock.calls.length;
      jest.advanceTimersByTime(1);
      expect({
        limit: String(limit),
        timers,
        early,
        signOuts: signOut.mock.calls.length,
        refreshes: refresh.mock.calls.length,
        stamps: writeShared.mock.calls.length,
      }).toEqual({ limit: String(limit), timers: 1, early: 0, signOuts: 1, refreshes: 0, stamps: 0 });
    });
    // A guard that starts over such a hold, already taken: its start renews nothing for it either.
    limits.forEach((limit) => {
      const { refresh, writeShared, signOut } = setup({ held: limit });
      const timers = jest.getTimerCount();
      jest.advanceTimersByTime(HOUR - 1);
      const early = signOut.mock.calls.length;
      jest.advanceTimersByTime(1);
      expect({
        limit: String(limit),
        timers,
        early,
        signOuts: signOut.mock.calls.length,
        refreshes: refresh.mock.calls.length,
        stamps: writeShared.mock.calls.length,
      }).toEqual({ limit: String(limit), timers: 1, early: 0, signOuts: 1, refreshes: 0, stamps: 0 });
    });
  });

  it("the end of a busy spell that had passed its limit is not activity: no stamp, and the sign-out stays an hour after the last renewal", () => {
    const { holds, refresh, writeShared, signOut } = setup();
    holds.set(3_600_000);
    advanceTo(70 * MINUTE);
    expect(writeShared).toHaveBeenCalledTimes(6);
    holds.set(null);
    expect(writeShared).toHaveBeenCalledTimes(6);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(110 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(110 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(writeShared).toHaveBeenCalledTimes(6);
    // After that sign-out no timer is left. A hold whose hour of input passed long ago changes
    // nothing when it is taken or released: no second sign-out, no stamp and no timer.
    advanceTo(2 * HOUR);
    holds.set(3_600_000);
    holds.set(null);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(writeShared).toHaveBeenCalledTimes(6);
    expect(jest.getTimerCount()).toBe(0);
  });

  // The upload ends five minutes short of its limit and off the renewals' 10-minute beat, so the
  // hour after its end is told apart from the hour after the last renewal.
  it("the end of a busy spell inside its limit still counts as activity", () => {
    const { guard, refresh, writeShared, signOut } = setup();
    guard.setUploading(true);
    advanceTo(4 * HOUR + 25 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(27);
    guard.setUploading(false);
    expect(writeShared.mock.calls.slice(27)).toEqual([[String(START + 4 * HOUR + 25 * MINUTE)]]);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(5 * HOUR + 25 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(5 * HOUR + 25 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(27);
  });

  // The limit is "this long with no input", so a chain of uploads can't add up to more. The first
  // upload ends inside its limit. The second starts at 4 h 31 min, a minute past the limit, with
  // no input since the guard was made.
  it("a second upload with no input since counts from the last input, not from its own start", () => {
    const { guard, refresh, writeShared, signOut } = setup();
    guard.setUploading(true);
    advanceTo(4 * HOUR + 25 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(27);
    guard.setUploading(false);
    expect(writeShared).toHaveBeenCalledTimes(28);
    advanceTo(4 * HOUR + 31 * MINUTE);
    guard.setUploading(true);
    // It keeps nothing: no session read, no stamp and no renewal timer.
    expect(refresh).toHaveBeenCalledTimes(27);
    expect(writeShared).toHaveBeenCalledTimes(28);
    expect(jest.getTimerCount()).toBe(1);
    // The hour still runs from the first upload's end.
    advanceTo(5 * HOUR + 25 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(5 * HOUR + 25 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(27);
    expect(writeShared).toHaveBeenCalledTimes(28);
  });

  // An upload that starts inside the limit keeps what is left of it, not a whole limit of its own:
  // its renewals come at 30, 40 ... minutes, and the last is still the one at 4 h 20 min.
  it("an upload that starts half an hour after the last input counts from that input, not from its own start", () => {
    const { guard, refresh, signOut } = setup();
    advanceTo(30 * MINUTE);
    guard.setUploading(true);
    expect(refresh).toHaveBeenCalledTimes(1);
    advanceTo(4 * HOUR + 20 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(24);
    advanceTo(4 * HOUR + 30 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(24);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(5 * HOUR + 20 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(5 * HOUR + 20 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(24);
  });

  // An upload with one input at 5 minutes: its limit passes at 4 h 35 min, between the renewal at
  // 4 h 30 min and the one due at 4 h 40 min, so the renewal timer is still set when it ends.
  it("a busy spell that ends after its limit but before the next renewal tick is not activity either", () => {
    const { guard, refresh, writeShared, signOut } = setup();
    guard.setUploading(true);
    advanceTo(5 * MINUTE);
    guard.activity();
    advanceTo(4 * HOUR + 38 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(28);
    expect(writeShared).toHaveBeenCalledTimes(28);
    expect(jest.getTimerCount()).toBe(2);
    guard.setUploading(false);
    expect(refresh).toHaveBeenCalledTimes(28);
    expect(writeShared).toHaveBeenCalledTimes(28);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(5 * HOUR + 30 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(5 * HOUR + 30 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(28);
    expect(writeShared).toHaveBeenCalledTimes(28);
  });

  // The same for a hold. Taken at 5 minutes with no input since the guard was made, a paused
  // take's hour passes at 60 minutes, between the renewal at 55 and the one due at 65. The release
  // at 62 is off the hour's own timer too, which is next due at 2 h.
  it("a hold released after its limit but before the next renewal tick is not activity either", () => {
    const { holds, refresh, writeShared, signOut } = setup();
    advanceTo(5 * MINUTE);
    holds.set(3_600_000);
    advanceTo(62 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(writeShared).toHaveBeenCalledTimes(6);
    expect(jest.getTimerCount()).toBe(2);
    holds.set(null);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(writeShared).toHaveBeenCalledTimes(6);
    expect(jest.getTimerCount()).toBe(1);
    // An hour after the renewal at 55 minutes: not at 2 h, and not an hour after the release.
    advanceTo(115 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(115 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(writeShared).toHaveBeenCalledTimes(6);
  });

  // The upload ends inside its own limit, but the paused hold that is left passed its hour long
  // ago: nothing asks any more with a limit that still holds.
  it("when one of two askers ends and the other's limit has passed, the hour runs from the last renewal", () => {
    const { guard, holds, refresh, writeShared, signOut } = setup();
    guard.setUploading(true);
    holds.set(3_600_000);
    advanceTo(2 * HOUR + 5 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(13);
    expect(writeShared).toHaveBeenCalledTimes(13);
    guard.setUploading(false);
    expect(refresh).toHaveBeenCalledTimes(13);
    expect(writeShared).toHaveBeenCalledTimes(13);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(3 * HOUR - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(3 * HOUR);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(13);
    expect(writeShared).toHaveBeenCalledTimes(13);
  });

  // The same off the renewals' beat. Both start at 5 minutes, so the renewals come at 5, 15 ...
  // minutes, while the hour's own timer, armed a whole hour at a time, is next due at 3 h. Only
  // arming what is left of the hour when the upload ends gives 2 h 55 min.
  it("when one of two askers ends off the renewals' beat and the other's limit has passed, what is left of the hour is armed then", () => {
    const { guard, holds, refresh, writeShared, signOut } = setup();
    advanceTo(5 * MINUTE);
    guard.setUploading(true);
    holds.set(3_600_000);
    advanceTo(2 * HOUR + 2 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(12);
    guard.setUploading(false);
    expect(refresh).toHaveBeenCalledTimes(12);
    expect(writeShared).toHaveBeenCalledTimes(12);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(2 * HOUR + 55 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(2 * HOUR + 55 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(12);
    expect(writeShared).toHaveBeenCalledTimes(12);
  });

  // The recorder's Pause, with no input before it: React runs the old effect's cleanup and then
  // the new effect, so the holds tell the guard twice in one turn. The flip comes at 2 h 5 min,
  // off the renewals' beat, so the hour after it is told apart from the hour after a renewal.
  it("a hold that changes its limit by a release and a new hold in the same turn counts from the last input", () => {
    const { holds, refresh, writeShared, signOut } = setup();
    holds.set(16_200_000);
    advanceTo(2 * HOUR + 5 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(13);
    holds.set(null);
    holds.set(3_600_000);
    // The release, inside the long limit, is activity: its stamp, and the hour from it. The new
    // hold's hour since the last input ran out long ago, so it renews nothing.
    expect(writeShared.mock.calls.slice(13)).toEqual([[String(START + 2 * HOUR + 5 * MINUTE)]]);
    expect(refresh).toHaveBeenCalledTimes(13);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(3 * HOUR + 5 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(3 * HOUR + 5 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(13);
  });

  // The recorder's Pause as a person presses it: the press is input a moment before the click
  // flips the hold.
  it("a release and a new hold straight after an input renews once for the new hold", () => {
    const { guard, holds, refresh, writeShared, signOut } = setup();
    holds.set(16_200_000);
    advanceTo(2 * HOUR + 5 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(13);
    guard.activity();
    holds.set(null);
    holds.set(3_600_000);
    expect(refresh).toHaveBeenCalledTimes(14);
    // The release's stamp, then the renewal's.
    expect(writeShared).toHaveBeenCalledTimes(15);
    expect(jest.getTimerCount()).toBe(2);
    // The new hold keeps for its own hour from the press: renewals to 2 h 55 min, none at 3 h 5 min.
    advanceTo(2 * HOUR + 55 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(19);
    advanceTo(3 * HOUR + 55 * MINUTE - 1);
    expect(refresh).toHaveBeenCalledTimes(19);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(3 * HOUR + 55 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  // The timers run on the browser's steady clock, but the limit is counted in Date.now(), which a
  // clock set back moves and the timers don't (jest.setSystemTime does the same). The clock moves
  // here, so the times are counted from now with advanceTimersByTime, not from START.
  it("a clock set back after the last input puts off the limit by one limit at most", () => {
    const { holds, refresh, signOut } = setup();
    holds.set(3_600_000);
    advanceTo(55 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(6);
    jest.setSystemTime(Date.now() - 24 * HOUR);
    // 60 minutes after the start, where the limit was. The last input now reads as later than
    // now, so the hour is counted from this renewal instead.
    jest.advanceTimersByTime(5 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(7);
    // 110 minutes after the start: the last renewal inside that hour.
    jest.advanceTimersByTime(50 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(12);
    // 120 minutes: the hold lets go, one limit late at most.
    jest.advanceTimersByTime(10 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(12);
    // 170 minutes: an hour after the last renewal.
    jest.advanceTimersByTime(50 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(12);
  });

  // A computer that slept: the clock has jumped on and no timer ran meanwhile, which
  // jest.setSystemTime does too. The renewal due at 20 minutes is the first timer to run after it.
  it("waking long after the limit signs out at the first renewal that comes due, with no refresh and no stamp", () => {
    const { holds, refresh, writeShared, signOut } = setup();
    holds.set(3_600_000);
    advanceTo(15 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(2);
    jest.setSystemTime(Date.now() + 8 * HOUR);
    jest.advanceTimersByTime(5 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(writeShared).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  // The same sleep with an upload going, which fails as the computer wakes, before the renewal due
  // at 20 minutes runs: the upload's end finds the hour since the last renewal long over.
  it("an upload that ends after the computer slept past its limit signs out then, with no stamp", () => {
    const { guard, refresh, writeShared, signOut } = setup();
    guard.setUploading(true);
    advanceTo(15 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(2);
    jest.setSystemTime(Date.now() + 8 * HOUR);
    expect(signOut).not.toHaveBeenCalled();
    guard.setUploading(false);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(writeShared).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  // A sleep that stays inside the limit: at 59 minutes the clock jumps on two hours. A minute
  // later both timers come due together, and the hour's own, the older one, runs first. The last
  // renewal it could count from is over two hours old by then, but the tab still keeps the
  // session, so it waits another hour and the renewal goes ahead.
  it("the hour's own timer, running before a late renewal, does not sign out a tab that keeps the session", () => {
    const { holds, refresh, signOut } = setup();
    holds.set(16_200_000);
    advanceTo(59 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(6);
    jest.setSystemTime(Date.now() + 2 * HOUR);
    jest.advanceTimersByTime(MINUTE);
    expect(signOut).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(7);
    expect(jest.getTimerCount()).toBe(2);
  });

  it("dispose during a hold past its limit leaves no timer", () => {
    const { guard, holds, refresh, signOut } = setup();
    holds.set(3_600_000);
    advanceTo(70 * MINUTE);
    expect(jest.getTimerCount()).toBe(1);
    guard.dispose();
    expect(jest.getTimerCount()).toBe(0);
    advanceTo(6 * HOUR);
    expect(signOut).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(6);
  });

  it("the tab shown or hidden starts the hour again but is not input: it does not move a hold's limit", () => {
    const { guard, holds, refresh, signOut } = setup();
    holds.set(3_600_000);
    advanceTo(45 * MINUTE);
    guard.visibility();
    expect(jest.getTimerCount()).toBe(2);
    advanceTo(50 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(6);
    advanceTo(HOUR);
    expect(refresh).toHaveBeenCalledTimes(6);
    advanceTo(110 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(110 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(6);
  });

  // In the case above the renewal at 50 minutes comes after the tab was shown or hidden, and
  // starts the hour itself. Here it is shown or hidden at 55 minutes, after the last renewal and
  // before the hold lets go, so the hour runs from that moment: 5 minutes later.
  it("the tab shown or hidden while a hold keeps the session starts the hour again, and still does not move the limit", () => {
    const { guard, holds, refresh, signOut } = setup();
    holds.set(3_600_000);
    advanceTo(55 * MINUTE);
    guard.visibility();
    advanceTo(HOUR);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(115 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(115 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(6);
  });

  it("the tab shown or hidden after the limit does not revive the hold: no session read and no stamp, and the usual hour runs from it", () => {
    const { guard, holds, refresh, writeShared, signOut } = setup();
    holds.set(3_600_000);
    advanceTo(75 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(6);
    guard.visibility();
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(writeShared).toHaveBeenCalledTimes(6);
    expect(jest.getTimerCount()).toBe(1);
    // Without it the sign-out would come at 1 h 50 min, an hour after the last renewal.
    advanceTo(135 * MINUTE - 1);
    expect(signOut).not.toHaveBeenCalled();
    advanceTo(135 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(writeShared).toHaveBeenCalledTimes(6);
  });

  // A clock set back two hours makes the last input read as 50 minutes ahead, which is inside
  // any limit: the one state where a lapsed hold could be renewed with no new input.
  it("the tab shown or hidden never renews, even when a clock set back puts a lapsed hold inside its limit again", () => {
    const { guard, holds, refresh, writeShared } = setup();
    holds.set(3_600_000);
    advanceTo(70 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(6);
    jest.setSystemTime(Date.now() - 2 * HOUR);
    guard.visibility();
    expect(refresh).toHaveBeenCalledTimes(6);
    expect(writeShared).toHaveBeenCalledTimes(6);
    expect(jest.getTimerCount()).toBe(1);
    // Input does renew.
    guard.activity();
    expect(refresh).toHaveBeenCalledTimes(7);
  });

  it("the tab shown or hidden after a sign-out starts a new hour, with one timer however often it comes", () => {
    const { guard, signOut } = setup();
    advanceTo(HOUR);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    advanceTo(HOUR + 5 * MINUTE);
    guard.visibility();
    guard.visibility();
    expect(jest.getTimerCount()).toBe(1);
    advanceTo(2 * HOUR + 5 * MINUTE - 1);
    expect(signOut).toHaveBeenCalledTimes(1);
    advanceTo(2 * HOUR + 5 * MINUTE);
    expect(signOut).toHaveBeenCalledTimes(2);
  });
});
