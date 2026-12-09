// Every word of the editor's frames E1 and E2 (plan task E2c, decision 11), quoted from the approved
// mock editor.html (Open Design project requisor-lecture-video-1119b, outside the repo; the test
// holds the literals), each with its line there. The forms no frame draws follow the listed
// defaults, which the product owner may veto: each mark button shows its own time; a cut reads
// "N s" however long; the length line leaves out a part that counts nothing and writes "1 section
// cut"; a time of an hour or more reads h:mm:ss. Apostrophes are straight, as the mock writes them.
// The middle dot, U+00B7, is written once as an escape, in DOT, and every other place uses DOT, so
// the file stays ASCII.

/** The mock's separator between the parts of a line. */
export const DOT = " \u00b7 ";

/** Frame E2's fixed words; the lines in brackets are frame E1's for the same word. */
export const EDITOR_WORDS = Object.freeze({
  heading: "Edit your video", // 398 (300)
  close: "Close", // 399 (301)
  banner: "You're editing the version learners see now. Your changes make a new version; learners keep seeing this one until the new one is ready.", // 404
  legendKept: "Kept", // 439 (330)
  legendGap: "Pause or trimmed end", // 439 (330)
  legendCut: "Section cut", // 439 (330)
  quality: "This preview is lower quality. Learners see the video in full quality.", // 443
  playEdit: "Play the edit", // 446 (334)
  playOriginal: "Play the original", // 447
  makeHeading: "Make the new version", // 450
  makeText: "The new version is made from your original video with these cuts. Learners keep seeing the current version until it's ready.", // 451
  make: "Make the new version", // 453
  goBack: "Go back to the original", // 454
  limit: "You can make 10 new versions of this video a day.", // 456
  trim: "Trim", // 461 (348)
  cutOut: "Cut out a section", // 466 (353)
  cutHelp: "Play or drag to where the part starts and mark it. Do the same where it ends, then cut it.", // 467 (354)
  markStart: "Mark start", // 469 (356)
  markEnd: "Mark end", // 470 (357)
  cutThisPart: "Cut this part", // 473 (360)
  bringBack: "Bring back", // 476 (363)
  undo: "Undo", // 477
  cutNew: "new", // 477
  selected: "Selected", // 328
});

/** Frame E1's own words. Nothing draws them until the wave that builds frame E1. */
export const TAKE_WORDS = Object.freeze({
  playOriginal: "Play raw take", // 335
  useHeading: "Use this edit", // 338
  useText: "The whole take is uploaded and the edited version is made from it, so nothing you cut is lost: you can bring it back later. Learners only see the edited version.", // 339
  use: "Use this edit for the lesson", // 341
});

/** The Pauses group's fixed words, the same in both frames. Nothing draws them until the pauses wave. */
export const PAUSE_WORDS = Object.freeze({
  legend: "Pauses", // 481 (367)
  remove: "Remove pauses and dead air", // 482 (368)
  sensitivity: "Pause sensitivity", // 484 (370)
});

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/**
 * A time as the editor writes it: rounded to the nearest whole second, as today's editor does
 * (video-editor.tsx:34-37), which the frames' own numbers need (decision 12); m:ss under an hour and
 * h:mm:ss from an hour. A time below 0 or not a finite number reads 0:00.
 */
export function editorClock(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  const minutes = Math.floor(whole / 60);
  const rest = twoDigits(whole % 60);
  return whole < 3600 ? `${minutes}:${rest}` : `${Math.floor(whole / 3600)}:${twoDigits(minutes % 60)}:${rest}`;
}

/** The heading's lesson part, "<DOT without its first space><title>" (398); "" for a blank title, which no frame draws. */
export function titlePart(title: string): string {
  return title.trim() === "" ? "" : `${DOT.slice(1)}${title}`;
}

/** "Start at 0:04" (462). */
export const startAtLine = (seconds: number): string => `Start at ${editorClock(seconds)}`;

/** "End at 12:31" (463). */
export const endAtLine = (seconds: number): string => `End at ${editorClock(seconds)}`;

/** "Mark start" and "Mark end" with no mark (469, 470); with one, its time after DOT (356, 357). */
export function markLabel(which: "start" | "end", seconds: number | null): string {
  const word = which === "start" ? EDITOR_WORDS.markStart : EDITOR_WORDS.markEnd;
  return seconds === null ? word : `${word}${DOT}${editorClock(seconds)}`;
}

/** "Cut 1" (437): a cut is named by its place in time order (decision 8). */
export const cutName = (place: number): string => `Cut ${place}`;

/**
 * "Cut 1, DOT, 3:12 to 4:05, DOT, 53 s" (476). The seconds are the difference of the two times
 * shown, so the row never disagrees with itself, and at least 1.
 */
export function cutRowText(place: number, start: number, end: number): string {
  const seconds = Math.max(1, Math.round(end) - Math.round(start));
  return `${cutName(place)}${DOT}${editorClock(start)} to ${editorClock(end)}${DOT}${seconds} s`;
}

/** The cut row's link's label: "Bring back cut 1" (476) and "Undo cut 2" (477). */
export function cutLinkLabel(link: "bringBack" | "undo", place: number): string {
  return `${link === "bringBack" ? EDITOR_WORDS.bringBack : EDITOR_WORDS.undo} cut ${place}`;
}

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many} cut`;

/**
 * "New version runs 9:37 of the original 12:41, DOT, 14 pauses cut, DOT, 2 sections cut" for a
 * lesson (442) and "Edit runs 10:02 ..." for a take (332). A part that counts 0 is left out with
 * its DOT.
 */
export function lengthLine(source: "take" | "lesson", keptSeconds: number, originalSeconds: number, pauses: number, sections: number): string {
  const runs = source === "lesson" ? "New version runs" : "Edit runs";
  const parts = [`${runs} ${editorClock(keptSeconds)} of the original ${editorClock(originalSeconds)}`];
  if (pauses > 0) parts.push(counted(pauses, "pause", "pauses"));
  if (sections > 0) parts.push(counted(sections, "section", "sections"));
  return parts.join(DOT);
}

/** "14 pauses found, 1:32 in all." (483) for 2 or more; null for 0 or 1, which no frame draws (needs_mock 7). */
export function pausesFoundLine(count: number, seconds: number): string | null {
  return count >= 2 ? `${count} pauses found, ${editorClock(seconds)} in all.` : null;
}

/** "Uploads 284 MB from this tab." (342). */
export const uploadsLine = (size: string): string => `Uploads ${size} from this tab.`;

/** What the timeline's text alternative names: the cuts by place, the marked part, the playhead and the kept length. */
export type TimelineLabelInput = {
  readonly source: "take" | "lesson";
  readonly originalSeconds: number;
  readonly cuts: ReadonlyArray<{ readonly place: number; readonly start: number; readonly end: number }>;
  readonly selection: { readonly start: number; readonly end: number } | null;
  readonly playhead: number;
  readonly keptSeconds: number;
};

/**
 * The timeline's text alternative, in the frames' own words (415 for a lesson, 307 for a take;
 * decision 15): each cut, then the marked part, then the playhead, then the kept length.
 */
export function timelineLabel(input: TimelineLabelInput): string {
  const span = (start: number, end: number): string => `from ${editorClock(start)} to ${editorClock(end)}`;
  const items = [
    ...input.cuts.map(({ place, start, end }) => `${cutName(place)} ${span(start, end)}`),
    ...(input.selection === null ? [] : [`a selection ${span(input.selection.start, input.selection.end)}`]),
    `playhead at ${editorClock(input.playhead)}`,
  ];
  const length = input.source === "lesson" ? "New version length" : "Edited length";
  return `Timeline, ${editorClock(input.originalSeconds)} in all: ${items.join(", ")}. ${length} ${editorClock(input.keptSeconds)}.`;
}
