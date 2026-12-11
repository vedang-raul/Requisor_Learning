// The control bar's time (the owner's approved mock of 11 Dec, player-controls.html in the Open
// Design project requisor-feedback-1211, option B): the clock under the picture, "3:12 / 41:05",
// which reads 0:00 before the first play (P1), and the seek bar's spoken value, "3 minutes 12
// seconds of 41 minutes 5 seconds" (P2's Words line). The mock's own pairs are pinned below: each
// frame's seek bar holds the position in whole seconds as aria-valuenow, out of 2465 (41:05).
import { clockTime, spokenPosition, spokenTime, timeReadout } from "@/lib/player/bar-time";
import { formatClock } from "@/lib/courses/transcript";

const LENGTH = 2465; // the mock's lecture: 41:05

// Each frame's position, with its clock and its seek bar's aria-valuetext, as the mock draws them.
const MOCK_FRAMES: ReadonlyArray<readonly [frame: string, position: number, clock: string, spoken: string]> = [
  ["P2", 192, "3:12 / 41:05", "3 minutes 12 seconds of 41 minutes 5 seconds"],
  ["P3", 768, "12:48 / 41:05", "12 minutes 48 seconds of 41 minutes 5 seconds"],
  ["P5", 1290, "21:30 / 41:05", "21 minutes 30 seconds of 41 minutes 5 seconds"],
  ["P6 a", 422, "7:02 / 41:05", "7 minutes 2 seconds of 41 minutes 5 seconds"],
  ["P6 b", 424, "7:04 / 41:05", "7 minutes 4 seconds of 41 minutes 5 seconds"],
  ["P8", 1607, "26:47 / 41:05", "26 minutes 47 seconds of 41 minutes 5 seconds"],
];

const NOT_FINITE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

describe("clockTime", () => {
  it("shows minutes and seconds, and hours only from an hour on", () => {
    expect([0, 192, 2465, 3599, 3600, 3761, 36000].map(clockTime))
      .toEqual(["0:00", "3:12", "41:05", "59:59", "1:00:00", "1:02:41", "10:00:00"]);
  });

  // The element's times are fractions of a second; the clock shows the whole seconds that have passed.
  it("rounds down to the whole second", () => {
    expect([0.99, 59.99, 192.5, 3599.99].map(clockTime)).toEqual(["0:00", "0:59", "3:12", "59:59"]);
  });

  // NaN before the metadata is in, Infinity for a stream with no end.
  it.each(NOT_FINITE)("reads %p as 0:00", (seconds) => {
    expect(clockTime(seconds)).toBe("0:00");
  });

  it("reads a time before 0 as 0:00", () => {
    expect([-0.5, -1, -3600].map(clockTime)).toEqual(["0:00", "0:00", "0:00"]);
  });

  // One clock across the app: the upload, version and caption words read times the same way.
  it("reads a finite time as the app's own clock does", () => {
    const times = [0, 0.4, 1, 59, 60, 61, 599, 600, 3599, 3600, 3601, 86399, 86400, -2];
    expect(times.map(clockTime)).toEqual(times.map(formatClock));
  });
});

describe("timeReadout", () => {
  it.each(MOCK_FRAMES)("reads %s's clock", (_frame, position, clock) => {
    expect(timeReadout(position, LENGTH)).toBe(clock);
  });

  // P1: before the first play only the list of sizes is loaded, so the length isn't known yet.
  it("reads 0:00 before the first play, while the length is unknown", () => {
    expect(timeReadout(0, Number.NaN)).toBe("0:00");
  });

  it("shows the position alone while the length is unknown or isn't a length", () => {
    expect([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -5].map((length) => timeReadout(192, length)))
      .toEqual(["3:12", "3:12", "3:12", "3:12", "3:12"]);
  });

  it("shows hours for each time on its own", () => {
    expect([timeReadout(192, 3761), timeReadout(3761, 7200)]).toEqual(["3:12 / 1:02:41", "1:02:41 / 2:00:00"]);
  });

  it("never shows the position past the length", () => {
    expect([timeReadout(2466, LENGTH), timeReadout(2465.9, LENGTH)]).toEqual(["41:05 / 41:05", "41:05 / 41:05"]);
  });

  it.each(NOT_FINITE)("reads a position of %p as 0:00", (position) => {
    expect(timeReadout(position, LENGTH)).toBe("0:00 / 41:05");
  });
});

describe("spokenTime", () => {
  it("says the mock's times as its seek bars do", () => {
    expect([192, 768, 1290, 422, 424, 1607, LENGTH].map(spokenTime)).toEqual([
      "3 minutes 12 seconds", "12 minutes 48 seconds", "21 minutes 30 seconds", "7 minutes 2 seconds", "7 minutes 4 seconds",
      "26 minutes 47 seconds", "41 minutes 5 seconds",
    ]);
  });

  it("says 1 of each unit in the singular", () => {
    expect([1, 60, 61, 3600, 3661].map(spokenTime))
      .toEqual(["1 second", "1 minute", "1 minute 1 second", "1 hour", "1 hour 1 minute 1 second"]);
  });

  it("says hours from an hour on", () => {
    expect([3761, 7322, 36000].map(spokenTime)).toEqual(["1 hour 2 minutes 41 seconds", "2 hours 2 minutes 2 seconds", "10 hours"]);
  });

  // "1 minute", not "1 minute 0 seconds"; "1 hour 5 seconds", not "1 hour 0 minutes 5 seconds".
  it("leaves out a part that is 0", () => {
    expect([5, 120, 3605, 3660, 7200].map(spokenTime))
      .toEqual(["5 seconds", "2 minutes", "1 hour 5 seconds", "1 hour 1 minute", "2 hours"]);
  });

  it("says 0 seconds at the start", () => {
    expect([0, 0.99].map(spokenTime)).toEqual(["0 seconds", "0 seconds"]);
  });

  // The clock and the seek bar say the same second.
  it("rounds down to the whole second, as the clock does", () => {
    expect([192.99, 59.99].map(spokenTime)).toEqual(["3 minutes 12 seconds", "59 seconds"]);
    expect([192.99, 59.99].map(clockTime)).toEqual(["3:12", "0:59"]);
  });

  it.each([...NOT_FINITE, -1, -3600])("says %p as 0 seconds", (seconds) => {
    expect(spokenTime(seconds)).toBe("0 seconds");
  });
});

describe("spokenPosition", () => {
  it.each(MOCK_FRAMES)("says %s's seek bar as its aria-valuetext does", (_frame, position, _clock, spoken) => {
    expect(spokenPosition(position, LENGTH)).toBe(spoken);
  });

  it("says the start as 0 seconds of the length", () => {
    expect(spokenPosition(0, LENGTH)).toBe("0 seconds of 41 minutes 5 seconds");
  });

  it("says the position alone while the length is unknown or isn't a length", () => {
    expect([Number.NaN, Number.POSITIVE_INFINITY, 0, -5].map((length) => spokenPosition(192, length)))
      .toEqual(["3 minutes 12 seconds", "3 minutes 12 seconds", "3 minutes 12 seconds", "3 minutes 12 seconds"]);
    expect(spokenPosition(0, Number.NaN)).toBe("0 seconds");
  });

  it("never says a position past the length", () => {
    expect(spokenPosition(2470, LENGTH)).toBe("41 minutes 5 seconds of 41 minutes 5 seconds");
  });

  it.each(NOT_FINITE)("says a position of %p as 0 seconds", (position) => {
    expect(spokenPosition(position, LENGTH)).toBe("0 seconds of 41 minutes 5 seconds");
  });

  it("says hours where a time has them", () => {
    expect(spokenPosition(3761, 7200)).toBe("1 hour 2 minutes 41 seconds of 2 hours");
  });
});
