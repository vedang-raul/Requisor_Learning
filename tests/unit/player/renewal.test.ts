// When the lesson player renews its playback session (plan task 4.2.5, decision D2). The module
// takes the clocks as plain numbers, so these tests hand it readings instead of faking Date,
// performance or timers: wall is epoch milliseconds, as Date.now() gives, and mono a monotonic
// reading, as performance.now() gives, which counts from the page's load.
import { PLAYBACK_TTL_SECONDS } from "@/lib/media/rules";
import {
  isDue, isExpired, rearmClock, remainingMs, renewalClock, renewalDelayMs, type ClockReading,
} from "@/lib/player/renewal";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
// The server's clock as its answer's Date header gives it.
const SERVER_NOW = Date.parse("2026-12-03T17:00:00.000Z");

// Frozen, so a function that wrote into a reading it was given would throw.
const reading = (wall: number, mono: number): ClockReading => Object.freeze({ wall, mono });
// A reading the given milliseconds after another, on both clocks.
const after = (at: ClockReading, ms: number): ClockReading => reading(at.wall + ms, at.mono + ms);
// When the answer arrived, on a computer whose wall clock agrees with the server's.
const ANSWERED = reading(SERVER_NOW, 4_321.5);
// A token's expiresAt as the session route writes it, new Date(exp).toISOString().
const expiresIn = (seconds: number): string => new Date(SERVER_NOW + seconds * SECOND).toISOString();

describe("session renewal", () => {
  // The plan's three, and 90 s, where half the time left is the lead: with the 30 s floor, a fixed
  // one-minute lead would still renew a 60 s session at 30 s, but a 90 s one at 30 s, not 45.
  it.each([[600, 540], [60, 30], [900, 840], [90, 45]])("renews a %i s session at %i s", (lasts, renewsAt) => {
    expect(renewalDelayMs(lasts * SECOND)).toBe(renewsAt * SECOND);
    const clock = renewalClock(expiresIn(lasts), SERVER_NOW, ANSWERED);
    expect(isDue(clock, after(ANSWERED, renewsAt * SECOND - 1))).toBe(false);
    expect(isDue(clock, after(ANSWERED, renewsAt * SECOND))).toBe(true);
  });

  // A slow clock too: counting from whichever clock is earlier would pass the fast one alone, but
  // give the slow one 5 minutes more than the token has, renewing 4 minutes after its links stop.
  it.each([["15 minutes fast", 15 * MINUTE], ["5 minutes slow", -5 * MINUTE]])(
    "uses the server's Date, not a client clock that is %s",
    (_wrong, skew) => {
      const skewed = reading(SERVER_NOW + skew, ANSWERED.mono);
      expect(remainingMs(expiresIn(600), SERVER_NOW, skewed.wall)).toBe(600 * SECOND);
      expect(renewalClock(expiresIn(600), SERVER_NOW, skewed)).toEqual({
        due: after(skewed, 540 * SECOND),
        expires: after(skewed, 600 * SECOND),
      });
    },
  );

  it("uses the client clock when there is no Date header", () => {
    // This computer's clock runs 5 minutes ahead of the server's, so it sees 300 s of the 600.
    const ahead = reading(SERVER_NOW + 5 * MINUTE, ANSWERED.mono);
    expect(remainingMs(expiresIn(600), null, ahead.wall)).toBe(300 * SECOND);
    expect(renewalClock(expiresIn(600), null, ahead)).toEqual({
      due: after(ahead, 240 * SECOND),
      expires: after(ahead, 300 * SECOND),
    });
    // A Date header that didn't parse counts as none.
    expect(remainingMs(expiresIn(600), Number.NaN, ahead.wall)).toBe(300 * SECOND);
  });

  it("never renews sooner than 30 s", () => {
    // Expired, ending as the answer arrives, and two that don't parse.
    const dues = [expiresIn(-120), expiresIn(0), "not a date", ""]
      .map((expiresAt) => renewalClock(expiresAt, SERVER_NOW, ANSWERED).due);
    const floor = after(ANSWERED, 30 * SECOND);
    expect(dues).toEqual([floor, floor, floor, floor]);
    const delays = Array.from({ length: 901 }, (_, seconds) => renewalDelayMs(seconds * SECOND));
    expect(Math.min(...delays)).toBe(30 * SECOND);
    expect(renewalDelayMs(-MINUTE)).toBe(30 * SECOND);
    expect(renewalDelayMs(Number.NaN)).toBe(30 * SECOND);
  });

  // While the computer sleeps, the monotonic clock can stop: here it stopped 5 s in.
  it("is due when the wall clock passes, even if the monotonic clock hasn't", () => {
    const clock = renewalClock(expiresIn(600), SERVER_NOW, ANSWERED);
    const slept = (wallElapsed: number): ClockReading => reading(ANSWERED.wall + wallElapsed, ANSWERED.mono + 5 * SECOND);
    expect(isDue(clock, slept(540 * SECOND - 1))).toBe(false);
    expect(isDue(clock, slept(540 * SECOND))).toBe(true);
  });

  // Setting the clock back leaves the wall clock behind the monotonic one: here by an hour.
  it("is due when the monotonic clock passes, even if the wall clock hasn't", () => {
    const clock = renewalClock(expiresIn(600), SERVER_NOW, ANSWERED);
    const setBack = (elapsed: number): ClockReading => reading(ANSWERED.wall + elapsed - 60 * MINUTE, ANSWERED.mono + elapsed);
    expect(isDue(clock, setBack(540 * SECOND - 1))).toBe(false);
    expect(isDue(clock, setBack(540 * SECOND))).toBe(true);
  });

  // The server's token check counts a token as spent at exp itself (playback-token.ts).
  it("is expired at expiresAt, not before", () => {
    const expiresAt = expiresIn(600);
    const clock = renewalClock(expiresAt, SERVER_NOW, ANSWERED);
    const lasts = Date.parse(expiresAt) - SERVER_NOW;
    expect(isExpired(clock, after(ANSWERED, lasts - 1))).toBe(false);
    expect(isExpired(clock, after(ANSWERED, lasts))).toBe(true);
    // As with the renewal, either clock reaching it is enough.
    expect(isExpired(clock, reading(ANSWERED.wall + lasts, ANSWERED.mono))).toBe(true);
    expect(isExpired(clock, reading(ANSWERED.wall, ANSWERED.mono + lasts))).toBe(true);
    // One already past when the answer arrives has expired at once, and so has one that doesn't
    // parse, which has no time left at all.
    expect(isExpired(renewalClock(expiresIn(-1), SERVER_NOW, ANSWERED), ANSWERED)).toBe(true);
    expect(remainingMs("not a date", SERVER_NOW, SERVER_NOW)).toBe(0);
    expect(isExpired(renewalClock("not a date", SERVER_NOW, ANSWERED), ANSWERED)).toBe(true);
  });

  it("sets the next try 30 s on after a failed background renewal", () => {
    const clock = Object.freeze(renewalClock(expiresIn(600), SERVER_NOW, ANSWERED));
    const failed = after(ANSWERED, 545 * SECOND);
    const rearmed = rearmClock(clock, failed);
    expect(isDue(rearmed, after(failed, 30 * SECOND - 1))).toBe(false);
    expect(isDue(rearmed, after(failed, 30 * SECOND))).toBe(true);
    // The links still run out when they did, and the clock it was given stays as it was, as React state must.
    expect(rearmed.expires).toEqual(clock.expires);
    expect(clock).toEqual(renewalClock(expiresIn(600), SERVER_NOW, ANSWERED));
    // 30 s on even past the expiry: if the links run out first, the refusal path asks again (D3).
    const late = after(ANSWERED, 590 * SECOND);
    expect(rearmClock(clock, late).due).toEqual(after(late, 30 * SECOND));
  });

  // D2 holds R to 0 to 900 s, the longest token the server issues, so no renewal waits past 840 s.
  it("holds the time left between 0 and 900 s", () => {
    expect(remainingMs(expiresIn(3_600), SERVER_NOW, SERVER_NOW)).toBe(900 * SECOND);
    expect(remainingMs(expiresIn(-30), SERVER_NOW, SERVER_NOW)).toBe(0);
    expect(renewalDelayMs(3_600 * SECOND)).toBe(840 * SECOND);
    expect(renewalClock(expiresIn(3_600), SERVER_NOW, ANSWERED)).toEqual({
      due: after(ANSWERED, 840 * SECOND),
      expires: after(ANSWERED, 900 * SECOND),
    });
  });

  // Board note (7): a fixed one-minute lead would meet the server's shortest token and renew at
  // once, in a loop. The player keeps its own copy of the longest token, since it takes nothing
  // from the server's core, so this also fails if the server's range moves without it.
  it("renews every token the server can issue no sooner than 30 s and at least 30 s before it runs out", () => {
    const { min, max } = PLAYBACK_TTL_SECONDS;
    const lifetimes = Array.from({ length: max - min + 1 }, (_, i) => (min + i) * SECOND);
    const outside = lifetimes.filter((lasts) => {
      const delay = renewalDelayMs(lasts);
      return delay < 30 * SECOND || lasts - delay < 30 * SECOND;
    });
    expect(outside).toEqual([]);
    // The copy must equal the server's longest token, whichever way that moves: a token that long
    // keeps all its time, and one a second longer is held to it.
    expect(remainingMs(expiresIn(max), SERVER_NOW, SERVER_NOW)).toBe(max * SECOND);
    expect(remainingMs(expiresIn(max + 1), SERVER_NOW, SERVER_NOW)).toBe(max * SECOND);
  });
});
