// The words of a new version of a lesson's uploaded video in the wizard's video box (plan task E2e), from the approved
// mocks: U5's Edit video (upload.html:677), E3 while the version is made (editor.html:523-529) and E4's Done, Failed
// and Daily limit cards (editor.html:566, 580-583, 597-598). Beside them, the one thing a version call's answer leaves
// the box to say: the day's limit, for the video it was for, until the time its wait ends. The words are written out
// here as the mocks write them; the middle dot and the ellipsis are built from their codes, so this file stays ASCII.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RENDER_CONFLICTS, type RenderOutcome } from "@/lib/media/render-request";
import { tryAgainLine, whenText } from "@/lib/uploads/upload-words";
import {
  doneLine, makingLengthLine, makingLine, standingLimitLines, versionLimitLines, versionLimitOf, EDIT_WAITS_LINE, VERSION_BUTTONS, VERSION_FAILED,
  VERSION_MAKING,
} from "@/lib/uploads/version-words";

const WORDS_FILE = join(__dirname, "..", "..", "..", "src", "lib", "uploads", "version-words.ts");
const DOT = String.fromCharCode(0xb7);
const ELLIPSIS = String.fromCharCode(0x2026);
const CURLY_QUOTES: readonly string[] = [0x2018, 0x2019, 0x201c, 0x201d].map((code) => String.fromCharCode(code));
const T = Date.UTC(2026, 11, 8, 12, 0, 0);
const NOW = T + 205_000;
const ASSET = "2d3e4f50-6172-4c83-9d94-e5f607182930";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const LIMIT_TITLE = "You've made 10 new versions of this video in the last 24 hours.";

/** A time in the tutor's local time, as upload-words.test.ts builds it, so the clock reads the same in any time zone. */
const at = (month: number, day: number, hours: number, minutes: number): number => new Date(2026, month, day, hours, minutes).getTime();
const refused = (reason: Extract<RenderOutcome, { kind: "refused" }>["reason"], httpStatus: number): RenderOutcome => ({ kind: "refused", reason, httpStatus });

describe("the words of a new version in the wizard's video box", () => {
  it("E3's and E4's words are the approved frames', character for character", () => {
    expect(VERSION_BUTTONS).toEqual({ edit: "Edit video" });
    expect(VERSION_MAKING).toEqual({
      chip: "Making a new version",
      step: `Making the new version${ELLIPSIS}`,
      learnersStill: "Learners still see the current version.",
      carriesOn: "You can close this page: it carries on.",
    });
    expect(makingLengthLine(602_000, 577_000)).toBe(`10:02 now ${DOT} 9:37 after the edit`);
    expect(makingLine(T - 120_000, T)).toBe("Learners still see the current version. Started 2 minutes ago. You can close this page: it carries on.");
    expect(doneLine(577_000, 602_000)).toBe("The new version is live: 9:37, down from 10:02.");
    expect(VERSION_FAILED).toEqual({
      title: "Couldn't make the new version.",
      body: "Learners still see the current one. Try again in a few minutes.",
      tryAgain: "Try again",
    });
    expect(versionLimitLines(at(11, 9, 14, 14), at(11, 8, 14, 30))).toEqual([
      LIMIT_TITLE,
      "That's the most for one day. You can make another tomorrow at 2:14 pm.",
    ]);
    // Frozen, and straight apostrophes throughout, as the mocks write them.
    expect([VERSION_BUTTONS, VERSION_MAKING, VERSION_FAILED].map((words) => Object.isFrozen(words))).toEqual([true, true, true]);
    const words = JSON.stringify([
      VERSION_BUTTONS, VERSION_MAKING, VERSION_FAILED, makingLengthLine(602_000, 577_000), makingLine(T - 120_000, T), doneLine(577_000, 602_000),
      versionLimitLines(at(11, 9, 14, 14), at(11, 8, 14, 30)),
    ]);
    expect(CURLY_QUOTES.filter((quote) => words.includes(quote))).toEqual([]);
  });

  it("the owner's line while Edit video waits for the whole take's copy, word for word (11 Dec, answer 2a; the TK design's T13)", () => {
    expect(EDIT_WAITS_LINE).toBe("Getting the whole take ready for editing, usually a few minutes.");
    expect([...EDIT_WAITS_LINE].every((character) => (character.codePointAt(0) ?? 0) < 128)).toBe(true);
  });

  it("E3's lines leave out what isn't known, and write an hour or more as h:mm:ss", () => {
    // Until a read shows the new version, its length isn't known: the line is U5's, the length alone; with none, no line.
    expect(makingLengthLine(602_000, null)).toBe("10:02");
    expect([makingLengthLine(null, 577_000), makingLengthLine(null, null)]).toEqual(["", ""]);
    expect(makingLengthLine(3_723_000, 3_600_000)).toBe(`1:02:03 now ${DOT} 1:00:00 after the edit`);
    // With no start, the started sentence is left out, with one space between the two that stay.
    expect(makingLine(null, T)).toBe("Learners still see the current version. You can close this page: it carries on.");
    // U4's started sentence: at least a minute, so a start 10 seconds ago and one the server's clock put 30 seconds
    // ahead both read one minute; past an hour it still counts minutes, as the mock writes it.
    const started = (startedAt: number): string => makingLine(startedAt, T);
    const line = (minutes: string): string => `Learners still see the current version. Started ${minutes} ago. You can close this page: it carries on.`;
    expect([started(T - 10_000), started(T + 30_000), started(T - 61 * 60_000)]).toEqual([line("1 minute"), line("1 minute"), line("61 minutes")]);
    expect(doneLine(3_600_000, 3_723_000)).toBe("The new version is live: 1:00:00, down from 1:02:03.");
  });

  it("the Daily limit card says when the next version can be made: today, tomorrow or a date, at the minute the wait ends", () => {
    const second = (until: number, now: number): string => versionLimitLines(until, now)[1];
    const card = (when: string): string => `That's the most for one day. You can make another ${when}.`;
    expect(second(at(11, 8, 14, 14), at(11, 8, 9, 0))).toBe(card("today at 2:14 pm"));
    // The end goes up to the next whole minute, so the minute named never comes before the wait ends; one on the minute keeps it.
    const now = at(11, 8, 14, 30);
    expect([second(at(11, 9, 14, 13) + 1, now), second(at(11, 9, 14, 14), now)]).toEqual([card("tomorrow at 2:14 pm"), card("tomorrow at 2:14 pm")]);
    // From 20 seconds before midnight, a 24-hour wait taken up to the minute lands past tomorrow: C12's date.
    const lateNight = at(11, 8, 23, 59) + 40_000;
    expect(second(lateNight + 24 * 3_600_000, lateNight)).toBe(card("on Dec 10 at 12:00 am"));
    // whenText is the tail of C12 too (Try again's red line): one rule for both, rounding included.
    const halfPast = at(11, 8, 13, 13) + 30_000;
    const waits = [45_000, 13 * 3_600_000, 13 * 24 * 3_600_000];
    expect(waits.map((wait) => whenText(halfPast + wait, halfPast))).toEqual(["today at 1:15 pm", "tomorrow at 2:14 am", "on Dec 21 at 1:14 pm"]);
    expect(waits.map((retryAfterMs) => tryAgainLine({ kind: "rate_limited", retryAfterMs }, halfPast)))
      .toEqual(waits.map((wait) => `You can try again ${whenText(halfPast + wait, halfPast)}.`));
  });

  it("a version call's answer leaves only the day's limit to say, with the video it was for and the time its wait ends", () => {
    expect(versionLimitOf({ kind: "version_limit", retryAfterMs: 7_200_000 }, ASSET, NOW)).toEqual({ assetId: ASSET, until: NOW + 7_200_000 });
    const silent: readonly RenderOutcome[] = [
      // A limit whose wait doesn't read: the card would have no time to name, so the Failed card stays.
      { kind: "version_limit", retryAfterMs: null },
      // The app's limiter and the retry's own count are not the day's limit.
      { kind: "rate_limited", retryAfterMs: 30_000 }, { kind: "rate_limited", retryAfterMs: null },
      { kind: "started" }, { kind: "failed" }, { kind: "aborted" }, { kind: "offline" },
      refused("signed_out", 401), refused("forbidden", 403), refused("not_found", 404), refused("invalid", 400), refused("too_large", 413),
      refused("off", 503), refused("unexpected", 500),
      ...RENDER_CONFLICTS.map((reason) => refused(reason, 409)),
    ];
    expect(silent.map((outcome) => [outcome, versionLimitOf(outcome, ASSET, NOW)])).toEqual(silent.map((outcome) => [outcome, null]));
    expect(silent).toHaveLength(18);
  });

  it("the limit stands for its own video until its time comes", () => {
    const until = NOW + 3_600_000;
    const limit = { assetId: ASSET, until };
    expect(standingLimitLines(limit, ASSET, until - 1)).toEqual(versionLimitLines(until, until - 1));
    expect(standingLimitLines(limit, ASSET, until - 1)?.[0]).toBe(LIMIT_TITLE);
    // At its own time and after it, for another video, and with no limit kept: the Failed card is back.
    expect([standingLimitLines(limit, ASSET, until), standingLimitLines(limit, ASSET, until + 1), standingLimitLines(limit, OTHER_ASSET, until - 1)])
      .toEqual([null, null, null]);
    expect(standingLimitLines(null, ASSET, until - 1)).toBeNull();
  });

  it("the file holds U+00B7 and U+2026 only as escapes", () => {
    const bytes = readFileSync(WORDS_FILE);
    expect([...bytes].filter((byte) => byte > 127 || byte === 13)).toEqual([]);
    const text = bytes.toString("latin1");
    expect([text.split("\\u00b7").length - 1, text.split("\\u2026").length - 1]).toEqual([1, 1]);
    // While the strings hold the characters themselves.
    const beyond = (line: string): readonly number[] => [...line].map((character) => character.codePointAt(0) ?? 0).filter((code) => code > 127);
    expect([beyond(makingLengthLine(1000, 1000)), beyond(VERSION_MAKING.step)]).toEqual([[0xb7], [0x2026]]);
  });
});
