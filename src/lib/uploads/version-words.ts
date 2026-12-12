// The words of a new version of a lesson's uploaded video, in the wizard's video box (plan task E2e), from the
// approved mocks, so the tab draws strings that are tested here: U5's Edit video (upload.html:677), E3 while the
// version is made (editor.html:523-529) and E4's Done, Failed and Daily limit cards (editor.html:566, 580-583,
// 597-598). Beside them, the one thing a version call's answer leaves this box to say: the day's limit. Lengths
// read as the tab's own do (formatClock: h:mm:ss from an hour). Apostrophes are straight, as the mock writes
// them; the middle dot and the ellipsis are written as escapes, so the file stays ASCII.
import { formatClock } from "@/lib/courses/transcript";
import type { RenderOutcome } from "@/lib/media/render-request";
import { startedLine, whenText } from "@/lib/uploads/upload-words";

/** The mock's separator between the parts of a line. */
const DOT = " \u00b7 ";

const clock = (ms: number): string => formatClock(ms / 1000);

/** U5's Edit video (upload.html:677), which E3 draws switched off (editor.html:533). */
export const VERSION_BUTTONS = Object.freeze({ edit: "Edit video" });

/**
 * Under the buttons while Edit video waits for the full-length copy of a take trimmed in the recorder, on the Record
 * and Upload video tabs: the owner's answer of 11 Dec (2a) to the state the trim mock left to draw (the TK design's
 * section 5, items 1 and 2: a copy that can't be made yet shows the same line while the server tries again).
 */
export const EDIT_WAITS_LINE = "Getting the whole take ready for editing, usually a few minutes.";

/** E3: its chip (editor.html:523), its step (:527) and the two fixed sentences of its line (:529). */
export const VERSION_MAKING = Object.freeze({
  chip: "Making a new version",
  step: "Making the new version\u2026",
  learnersStill: "Learners still see the current version.",
  carriesOn: "You can close this page: it carries on.",
});

/**
 * E3's length line (editor.html:524): the live length now, and the length after the edit. Until a read shows the
 * new version its length isn't known, and the line is U5's, the length alone; with no length there is no line.
 */
export function makingLengthLine(durationMs: number | null, keptMs: number | null): string {
  if (durationMs === null) return "";
  return keptMs === null ? clock(durationMs) : `${clock(durationMs)} now${DOT}${clock(keptMs)} after the edit`;
}

/** E3's line under its step (editor.html:529), with U4's started sentence between its two, left out when the start isn't known. */
export const makingLine = (startedAt: number | null, now: number): string =>
  [VERSION_MAKING.learnersStill, startedAt === null ? "" : startedLine(startedAt, now), VERSION_MAKING.carriesOn].filter(Boolean).join(" ");

/** E4's Done (editor.html:566). The frame hands it only a shorter version, as "down from" says. */
export const doneLine = (afterMs: number, beforeMs: number): string =>
  `The new version is live: ${clock(afterMs)}, down from ${clock(beforeMs)}.`;

/** E4's Failed (editor.html:580, 581 and 583). */
export const VERSION_FAILED = Object.freeze({
  title: "Couldn't make the new version.",
  body: "Learners still see the current one. Try again in a few minutes.",
  tryAgain: "Try again",
});

/** E4's Daily limit (editor.html:597-598), with when the next version can be made, in whenText's words. */
export const versionLimitLines = (until: number, now: number): readonly string[] => [
  "You've made 10 new versions of this video in the last 24 hours.",
  `That's the most for one day. You can make another ${whenText(until, now)}.`,
];

/** A day's limit a version call met: the video it was for, and when its wait ends. */
export type VersionLimit = { readonly assetId: string; readonly until: number };

/**
 * What a version call's answer leaves the wizard's box to say: only the day's limit, and only when the answer says
 * how long it lasts, since the card names the time. Null for every other answer: a version that started or whose
 * job couldn't start, and a video that has moved on, show in the box by themselves, and any other call that made
 * nothing leaves E4's Failed card as it is (the product owner's defaults for the states no frame draws).
 */
export function versionLimitOf(outcome: RenderOutcome, assetId: string, now: number): VersionLimit | null {
  return outcome.kind === "version_limit" && outcome.retryAfterMs !== null ? { assetId, until: now + outcome.retryAfterMs } : null;
}

/** The Daily limit card's lines while a limit met for this video still stands: null with none, for another video, or once its time has come. */
export function standingLimitLines(limit: VersionLimit | null, assetId: string, now: number): readonly string[] | null {
  return limit !== null && limit.assetId === assetId && now < limit.until ? versionLimitLines(limit.until, now) : null;
}
