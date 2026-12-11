// Every word of the editor's frames E1 and E2 (plan task E2c, decision 11), quoted from the approved
// mock editor.html (Open Design project requisor-lecture-video-1119b, outside the repo; the test
// holds the literals), each with its line there. The forms no frame draws follow the listed
// defaults, which the product owner may veto: each mark button shows its own time; a cut reads
// "N s" however long; the length line leaves out a part that counts nothing and writes "1 section
// cut"; a time of an hour or more reads h:mm:ss. Apostrophes are straight, as the mock writes them.
// The middle dot, U+00B7, is written once as an escape, in DOT, and every other place uses DOT, so
// the file stays ASCII. The Pauses group's state lines and Cut this part's limit line (P7) come from
// the approved pauses states mock (Open Design project 'Requisor: removing pauses, the states (9 Dec)'),
// each with its state there, and its ellipsis, U+2026, is written once as an escape, like DOT. Since the
// save mock of 11 Dec (Open Design project requisor-feedback-1211, editor-save.html) the make box's
// heading, its sentence and its button are gone: the button is Save new version, in the save bar, whose
// words and Cut this part's line for marks too close (S5) are quoted from that mock, each with its frame
// and its line there, as are the better trim's (its S3): the handles, the typed times and their nudges,
// and Set start here and Set end here. The earlier nudge's minus sign, U+2212 (the mock's &minus;), is
// written once as an escape, like the ellipsis, so it never reads as a hyphen. The sliders' labels,
// startAtLine's and endAtLine's, went with the sliders (S3).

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
  save: "Save new version", // S1, editor-save.html:564
  saveWhy: "Trim, cut or remove pauses to make a new version.", // S1, editor-save.html:559
  keepsNothing: "This edit keeps nothing. Bring back or undo a cut to make a new version.", // S1's notes, editor-save.html:715
  goBack: "Go back to the original", // 454
  limit: "You can make 10 new versions of this video a day.", // 456
  trim: "Trim", // 461 (348)
  trimHelp: "Drag the handles on the timeline, or type a time.", // S3, editor-save.html:880
  startAt: "Start at", // S3, editor-save.html:882
  endAt: "End at", // S3, editor-save.html:891
  nudgeEarlier: "\u2212" + "0.1 s", // S3, editor-save.html:884, :893
  nudgeLater: "+0.1 s", // S3, editor-save.html:886, :895
  startEarlier: "Start 0.1 second earlier", // S3, editor-save.html:884
  startLater: "Start 0.1 second later", // S3, editor-save.html:886
  endEarlier: "End 0.1 second earlier", // S3, editor-save.html:893
  endLater: "End 0.1 second later", // S3, editor-save.html:895
  setStartHere: "Set start here", // S3, editor-save.html:887
  setEndHere: "Set end here", // S3, editor-save.html:896
  cutOut: "Cut out a section", // 466 (353)
  cutHelp: "Play or drag to where the part starts and mark it. Do the same where it ends, then cut it.", // 467 (354)
  markStart: "Mark start", // 469 (356)
  markEnd: "Mark end", // 470 (357)
  cutThisPart: "Cut this part", // 473 (360)
  bringBack: "Bring back", // 476 (363)
  undo: "Undo", // 477
  cutNew: "new", // 477
  selected: "Selected", // 328
  cutAtLimit: "Cutting this part would split the video into too many pieces. Bring back or undo a cut to make room.", // P7 (O6)
  cutTooShort: "Play or drag to where the part ends and mark it again: a cut must be at least half a second long.", // S5, editor-save.html:1105
});

/** Frame E1's own words. Nothing draws them until the wave that builds frame E1. */
export const TAKE_WORDS = Object.freeze({
  playOriginal: "Play raw take", // 335
  useHeading: "Use this edit", // 338
  useText: "The whole take is uploaded and the edited version is made from it, so nothing you cut is lost: you can bring it back later. Learners only see the edited version.", // 339
  use: "Use this edit for the lesson", // 341
});

/**
 * The Pauses group's fixed words, the same in both frames, then its state lines, each with its state
 * in the pauses states mock. Nothing draws them until the pauses wave.
 */
export const PAUSE_WORDS = Object.freeze({
  legend: "Pauses", // 481 (367)
  remove: "Remove pauses and dead air", // 482 (368)
  sensitivity: "Pause sensitivity", // 484 (370)
  listening: "Listening for pauses\u2026", // P2
  makeHeld: "Ready once the pauses are found. To make it now without removing pauses, untick the box.", // P2 (O1)
  longVideo: "On a long video this can take a few minutes. You can keep editing.", // P2 (O2)
  noneFound: "No pauses found at this sensitivity.", // P4
  shortestStay: "The shortest stay in, so the video isn't split into too many pieces.", // P5
  noRoom: "None can be cut, because the video already has as many pieces as it can hold.", // P5's notes
  retryFirst: "Couldn't read the video's sound to find pauses. Tick the box to try again. You can still trim and cut.", // P3
  retryStayed: "Couldn't read the video's sound, so the pauses stay as they were. Move the slider to try again.", // P3
  noRetryFirst: "This video's sound can't be read here, so pauses can't be removed. You can still trim and cut.", // P3
  noRetryStayed: "This video's sound can't be read here, so the pauses stay as they were. You can still trim and cut.", // P3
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

// "1 pause" or "14 pauses": the count with its word, the singular for 1.
const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

// "14 pauses cut" and "2 sections cut", each left out when it counts 0: the length line's parts and the summary's.
const cutCounts = (pauses: number, sections: number): readonly string[] => [
  ...(pauses > 0 ? [`${counted(pauses, "pause", "pauses")} cut`] : []),
  ...(sections > 0 ? [`${counted(sections, "section", "sections")} cut`] : []),
];

/**
 * "New version runs 9:37 of the original 12:41, DOT, 14 pauses cut, DOT, 2 sections cut" for a
 * lesson (442) and "Edit runs 10:02 ..." for a take (332). A part that counts 0 is left out with
 * its DOT.
 */
export function lengthLine(source: "take" | "lesson", keptSeconds: number, originalSeconds: number, pauses: number, sections: number): string {
  const runs = source === "lesson" ? "New version runs" : "Edit runs";
  return [`${runs} ${editorClock(keptSeconds)} of the original ${editorClock(originalSeconds)}`, ...cutCounts(pauses, sections)].join(DOT);
}

/**
 * The save bar's summary of what Save new version makes, in the order it reads: "Start 0:05, DOT, End
 * 2:20, DOT, New length 2:15" (the save mock's S2, editor-save.html:740), with the pauses and the
 * sections cut between, counted as the length line counts them: "Start 0:04, DOT, End 12:31, DOT, 14
 * pauses cut, DOT, 2 sections cut, DOT, New length 9:37" (S2's notes, :811). A part that counts 0 is
 * left out with its DOT; the times are the clock's whole seconds, as the length line's are.
 */
export function summaryLine(trimStart: number, trimEnd: number, pauses: number, sections: number, keptSeconds: number): string {
  return [`Start ${editorClock(trimStart)}`, `End ${editorClock(trimEnd)}`, ...cutCounts(pauses, sections), `New length ${editorClock(keptSeconds)}`].join(DOT);
}

// The time cut pauses take away: each takes at least 0.25 s, so it reads at least 0:01, never 0:00,
// as a cut's row reads at least 1 s (review S4 of PTd-w).
const takenAway = (seconds: number): string => editorClock(Math.max(1, seconds));

/**
 * The found line once the pauses are found (O4): "14 pauses found, 1:32 in all." (483) for 2 or
 * more, "1 pause found, 0:08 in all." for one and PAUSE_WORDS.noneFound for none (P4). The time
 * reads at least 0:01.
 */
export function pausesFoundLine(count: number, seconds: number): string {
  return count === 0 ? PAUSE_WORDS.noneFound : `${counted(count, "pause", "pauses")} found, ${takenAway(seconds)} in all.`;
}

/**
 * The found line when the 100-part budget keeps some back (O5): every pause that could be cut, then
 * how many of the longest are cut and the time they take away, "132 pauses found. The 98 longest are
 * cut, 6:55 in all." (P5). With none cut, the zero-room case, only the count is left: "38 pauses
 * found." (P5's notes). The mock draws neither singular form, so each is a default the product owner
 * may veto: one cut reads "The longest is cut", and one pause with none cut "1 pause found.".
 */
export function pausesCutLine(found: number, cut: number, seconds: number): string {
  const all = `${counted(found, "pause", "pauses")} found.`;
  if (cut === 0) return all;
  const longest = cut === 1 ? "The longest is cut" : `The ${cut} longest are cut`;
  return `${all} ${longest}, ${takenAway(seconds)} in all.`;
}

/**
 * The line when the sound can't be read to find pauses (P3, O3): "retry" for a failure worth trying
 * again, "noRetry" for a sound that can't be read here; stayed is false on a first open and true on a
 * reopened version, whose stored pauses stay as they were.
 */
export function pausesFailedLine(kind: "retry" | "noRetry", stayed: boolean): string {
  if (kind === "retry") return stayed ? PAUSE_WORDS.retryStayed : PAUSE_WORDS.retryFirst;
  return stayed ? PAUSE_WORDS.noRetryStayed : PAUSE_WORDS.noRetryFirst;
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
