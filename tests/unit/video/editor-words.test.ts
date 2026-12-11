// The editor's words (plan task E2c, decisions 11 and 12). Every word of frames E1 and E2 comes from
// editor-words.ts. The mock they are quoted from (editor.html in the Open Design project
// requisor-lecture-video-1119b) is outside the repo, so this test holds the literals, each with its
// line in that file: changing a word means changing it here too, on purpose. The Pauses group's
// state lines and Cut this part's limit line (P7) are quoted the same way from the approved pauses
// states mock (Open Design project 'Requisor: removing pauses, the states (9 Dec)'), each with its
// state there. The save bar's words and Cut this part's line for marks too close are quoted from the
// save mock of 11 Dec (Open Design project requisor-feedback-1211, editor-save.html), each with its
// frame and its line there, and so are the better trim's words (its S3). The middle dot, the ellipsis
// and the trim's minus sign are built from their codes, so this file stays ASCII.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as words from "@/lib/video/editor-words";
import {
  cutLinkLabel, cutName, cutRowText, DOT, EDITOR_WORDS, editorClock, lengthLine, markLabel, PAUSE_WORDS,
  pausesCutLine, pausesFailedLine, pausesFoundLine, summaryLine, TAKE_WORDS, timelineLabel, titlePart, uploadsLine,
} from "@/lib/video/editor-words";
import { LESSON_TITLE } from "./fixtures/editor-frames";

const MIDDLE_DOT = String.fromCharCode(0x00b7);
const ELLIPSIS = String.fromCharCode(0x2026);
// The save mock's &minus; (S3), U+2212, not a hyphen.
const MINUS = String.fromCharCode(0x2212);
const D = ` ${MIDDLE_DOT} `;
const WORDS_FILE = join(__dirname, "..", "..", "..", "src", "lib", "video", "editor-words.ts");

// Frame E2's fixed words, with frame E1's line in brackets for the same word. The save mock changed this pin on
// purpose (its S1 Words line): the make box's heading, makeHeading ("Make the new version", 450), and its sentence,
// makeText ("The new version is made from your original video with these cuts. ...", 451), are gone with the box,
// and its button, make ("Make the new version", 453), is now save, in the save bar with Go back and the day's limit.
// Its S3 changed it again on purpose: the trim's eleven words came with the handles, the typed times and their nudges
// (S3's Words line, editor-save.html:923). The sliders' labels, "Start at 0:04" and "End at 12:31" (462, 463), were
// startAtLine's and endAtLine's, not this list's, and went with the sliders.
const MOCK_EDITOR_WORDS = {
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
  nudgeEarlier: `${MINUS}0.1 s`, // S3, editor-save.html:884, :893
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
};

// Frame E1's own words.
const MOCK_TAKE_WORDS = {
  playOriginal: "Play raw take", // 335
  useHeading: "Use this edit", // 338
  useText: "The whole take is uploaded and the edited version is made from it, so nothing you cut is lost: you can bring it back later. Learners only see the edited version.", // 339
  use: "Use this edit for the lesson", // 341
};

// The Pauses group's fixed words, the same in both frames, then its state lines, each with its state
// in the pauses states mock.
const MOCK_PAUSE_WORDS = {
  legend: "Pauses", // 481 (367)
  remove: "Remove pauses and dead air", // 482 (368)
  sensitivity: "Pause sensitivity", // 484 (370)
  listening: `Listening for pauses${ELLIPSIS}`, // P2
  makeHeld: "Ready once the pauses are found. To make it now without removing pauses, untick the box.", // P2 (O1)
  longVideo: "On a long video this can take a few minutes. You can keep editing.", // P2 (O2)
  noneFound: "No pauses found at this sensitivity.", // P4
  shortestStay: "The shortest stay in, so the video isn't split into too many pieces.", // P5
  noRoom: "None can be cut, because the video already has as many pieces as it can hold.", // P5's notes
  retryFirst: "Couldn't read the video's sound to find pauses. Tick the box to try again. You can still trim and cut.", // P3
  retryStayed: "Couldn't read the video's sound, so the pauses stay as they were. Move the slider to try again.", // P3
  noRetryFirst: "This video's sound can't be read here, so pauses can't be removed. You can still trim and cut.", // P3
  noRetryStayed: "This video's sound can't be read here, so the pauses stay as they were. You can still trim and cut.", // P3
};

const FRAME_E2_LABEL = { // 415
  source: "lesson" as const, originalSeconds: 761, selection: null, playhead: 357.67, keptSeconds: 576.919,
  cuts: [{ place: 1, start: 192, end: 245 }, { place: 2, start: 520, end: 545 }],
};
const FRAME_E1_LABEL = { // 307
  source: "take" as const, originalSeconds: 761, selection: { start: 520, end: 545 }, playhead: 545, keptSeconds: 601.919,
  cuts: [{ place: 1, start: 192, end: 245 }],
};

describe("the editor's words", () => {
  it("frame E2's fixed words, character for character", () => {
    expect(EDITOR_WORDS).toEqual(MOCK_EDITOR_WORDS);
    // 25 before the save mock: its three make box words went, and its four new words came (S1, S1's notes, S5).
    // Then 26, until its S3's eleven came: the help line, Start at and End at, the two nudges and the four names a
    // screen reader reads for them, and Set start here and Set end here.
    expect(Object.keys(EDITOR_WORDS)).toHaveLength(37);
    expect(["makeHeading", "makeText", "make"].filter((key) => key in EDITOR_WORDS)).toEqual([]);
  });

  it("the save bar's summary, as the save mock writes it, counted as the length line counts", () => {
    expect(summaryLine(5, 140, 0, 0, 135)).toBe(`Start 0:05${D}End 2:20${D}New length 2:15`); // S2, editor-save.html:740
    expect(summaryLine(4, 751, 14, 2, 576.919)) // S2's notes, editor-save.html:811
      .toBe(`Start 0:04${D}End 12:31${D}14 pauses cut${D}2 sections cut${D}New length 9:37`);
    // The forms no frame draws follow the length line's: the singular for 1, and a part that counts 0 left out with its DOT.
    expect(summaryLine(0, 100, 1, 1, 90)).toBe(`Start 0:00${D}End 1:40${D}1 pause cut${D}1 section cut${D}New length 1:30`);
    expect(summaryLine(0, 100, 0, 3, 70)).toBe(`Start 0:00${D}End 1:40${D}3 sections cut${D}New length 1:10`);
    expect(summaryLine(0, 100, 2, 0, 95)).toBe(`Start 0:00${D}End 1:40${D}2 pauses cut${D}New length 1:35`);
    // The times are the clock's, as the length line's: whole seconds, h:mm:ss from an hour.
    expect(summaryLine(3600.4, 7322, 0, 0, 3721.6)).toBe(`Start 1:00:00${D}End 2:02:02${D}New length 1:02:02`);
  });

  it("frame E1's own words, and the Pauses group's", () => {
    expect(TAKE_WORDS).toEqual(MOCK_TAKE_WORDS);
    expect(PAUSE_WORDS).toEqual(MOCK_PAUSE_WORDS);
  });

  it("the lines with numbers in them, as the two frames write them", () => {
    expect(lengthLine("take", 601.919, 761, 14, 1)).toBe(`Edit runs 10:02 of the original 12:41${D}14 pauses cut${D}1 section cut`); // 332
    expect(lengthLine("lesson", 576.919, 761, 14, 2)).toBe(`New version runs 9:37 of the original 12:41${D}14 pauses cut${D}2 sections cut`); // 442
    expect([markLabel("start", 520), markLabel("end", 545)]).toEqual([`Mark start${D}8:40`, `Mark end${D}9:05`]); // 356, 357
    expect([markLabel("start", null), markLabel("end", null)]).toEqual(["Mark start", "Mark end"]); // 469, 470
    // The sliders' labels, "Start at 0:04" and "End at 12:31" (462, 463), went with the sliders on purpose (the save
    // mock's S3): its rows say "Start at" and "End at" with the time in its own box, in tenths (trim-input.ts).
    expect(["startAtLine", "endAtLine"].filter((name) => name in words)).toEqual([]);
    expect(cutName(1)).toBe("Cut 1"); // 437
    expect(cutRowText(1, 192, 245)).toBe(`Cut 1${D}3:12 to 4:05${D}53 s`); // 476
    expect(cutRowText(2, 520, 545)).toBe(`Cut 2${D}8:40 to 9:05${D}25 s`); // 477
    expect([cutLinkLabel("bringBack", 1), cutLinkLabel("undo", 2)]).toEqual(["Bring back cut 1", "Undo cut 2"]); // 476, 477
    expect(pausesFoundLine(14, 92.081)).toBe("14 pauses found, 1:32 in all."); // 483
    expect(uploadsLine("284 MB")).toBe("Uploads 284 MB from this tab."); // 342
    expect(titlePart(LESSON_TITLE)).toBe(`${MIDDLE_DOT} Supply chains basics`); // 398
  });

  it("the timeline's label, as each frame writes it", () => {
    expect(timelineLabel(FRAME_E2_LABEL))
      .toBe("Timeline, 12:41 in all: Cut 1 from 3:12 to 4:05, Cut 2 from 8:40 to 9:05, playhead at 5:58. New version length 9:37.");
    expect(timelineLabel(FRAME_E1_LABEL))
      .toBe("Timeline, 12:41 in all: Cut 1 from 3:12 to 4:05, a selection from 8:40 to 9:05, playhead at 9:05. Edited length 10:02.");
    expect(timelineLabel({ source: "lesson", originalSeconds: 761, cuts: [], selection: null, playhead: 0, keptSeconds: 761 }))
      .toBe("Timeline, 12:41 in all: playhead at 0:00. New version length 12:41.");
  });

  it("the forms no frame draws follow the listed defaults", () => {
    expect(lengthLine("lesson", 761, 761, 0, 0)).toBe("New version runs 12:41 of the original 12:41");
    expect(lengthLine("lesson", 700, 761, 0, 2)).toBe(`New version runs 11:40 of the original 12:41${D}2 sections cut`);
    expect(lengthLine("lesson", 700, 761, 1, 1)).toBe(`New version runs 11:40 of the original 12:41${D}1 pause cut${D}1 section cut`);
    expect(cutRowText(3, 100, 190)).toBe(`Cut 3${D}1:40 to 3:10${D}90 s`);
    expect([titlePart(""), titlePart("  ")]).toEqual(["", ""]);
  });

  it("the clock rounds to the nearest second, as today's editor does, and reads h:mm:ss from an hour", () => {
    const times = [576.919, 601.919, 92.081, 59.5, 0.4, -3, NaN, 3723, 14400];
    expect(times.map((seconds) => [seconds, editorClock(seconds)])).toEqual([
      [576.919, "9:37"], [601.919, "10:02"], [92.081, "1:32"], [59.5, "1:00"], [0.4, "0:00"], [-3, "0:00"], [NaN, "0:00"],
      [3723, "1:02:03"], [14400, "4:00:00"],
    ]);
  });

  it("a cut's seconds are the difference of the two times shown, and at least 1", () => {
    expect(cutRowText(1, 192.4, 244.6)).toBe(`Cut 1${D}3:12 to 4:05${D}53 s`);
    expect(cutRowText(1, 10.5, 11)).toBe(`Cut 1${D}0:11 to 0:11${D}1 s`);
  });

  it("the found line's 0 and 1 forms (O4)", () => {
    expect([pausesFoundLine(0, 0), pausesFoundLine(1, 8), pausesFoundLine(14, 92.081)])
      .toEqual([MOCK_PAUSE_WORDS.noneFound, "1 pause found, 0:08 in all.", "14 pauses found, 1:32 in all."]); // P4, P4, 483
  });

  it("the budget's line (O5)", () => {
    expect(pausesCutLine(132, 98, 415)).toBe("132 pauses found. The 98 longest are cut, 6:55 in all."); // P5
    // The mock draws neither singular form, "The longest is cut" or "1 pause found.": each is a default the
    // product owner may veto (pausesCutLine's doc). "38 pauses found." is the zero-room example in P5's notes.
    expect(pausesCutLine(2, 1, 3.28)).toBe("2 pauses found. The longest is cut, 0:03 in all.");
    // A cut pause takes away at least 0.25 s, so the time reads at least 0:01, never 0:00, as a cut's row reads at
    // least 1 s (review S4 of PTd-w). Both found lines.
    expect([pausesFoundLine(1, 0.3), pausesCutLine(2, 1, 0.3)]).toEqual(["1 pause found, 0:01 in all.", "2 pauses found. The longest is cut, 0:01 in all."]);
    expect([pausesCutLine(38, 0, 0), pausesCutLine(1, 0, 0)]).toEqual(["38 pauses found.", "1 pause found."]);
  });

  it("the four failure lines (O3)", () => {
    const lines = [pausesFailedLine("retry", false), pausesFailedLine("retry", true), pausesFailedLine("noRetry", false), pausesFailedLine("noRetry", true)];
    expect(lines).toEqual([MOCK_PAUSE_WORDS.retryFirst, MOCK_PAUSE_WORDS.retryStayed, MOCK_PAUSE_WORDS.noRetryFirst, MOCK_PAUSE_WORDS.noRetryStayed]);
  });

  it("the file holds U+00B7, U+2026 and U+2212 only as one escape each, with no byte past ASCII and no CR", () => {
    const bytes = readFileSync(WORDS_FILE);
    expect([...bytes].filter((byte) => byte > 127 || byte === 13)).toEqual([]);
    const text = bytes.toString("latin1");
    expect(["\\u00b7", "\\u2026", "\\u2212"].map((escape) => text.split(escape).length - 1)).toEqual([1, 1, 1]);
    // While the strings hold the characters themselves.
    expect(DOT).toBe(D);
    expect(Array.from(DOT, (character) => character.codePointAt(0))).toEqual([0x20, 0xb7, 0x20]);
    expect(PAUSE_WORDS.listening.endsWith(ELLIPSIS)).toBe(true);
    // The earlier nudge starts with the minus sign itself, U+2212, not a hyphen (0x2d).
    expect(Array.from(EDITOR_WORDS.nudgeEarlier, (character) => character.codePointAt(0))).toEqual([0x2212, 0x30, 0x2e, 0x31, 0x20, 0x73]);
  });

  it("every list of words is frozen, with straight apostrophes only", () => {
    expect([EDITOR_WORDS, TAKE_WORDS, PAUSE_WORDS].map((words) => Object.isFrozen(words))).toEqual([true, true, true]);
    const words = [...Object.values(EDITOR_WORDS), ...Object.values(TAKE_WORDS), ...Object.values(PAUSE_WORDS)];
    const curly = [0x2018, 0x2019, 0x201c, 0x201d].map((code) => String.fromCharCode(code));
    expect(words.filter((word) => curly.some((mark) => word.includes(mark)))).toEqual([]);
    // In the order the lists hold them. Strict, so a word missing from a list cannot pass as undefined. makeText,
    // the make box's sentence ("it's ready"), left the list with the box (the save mock's S1); no new word has one.
    expect(words.filter((word) => word.includes("'"))).toStrictEqual([
      EDITOR_WORDS.banner, PAUSE_WORDS.shortestStay, PAUSE_WORDS.retryFirst, PAUSE_WORDS.retryStayed,
      PAUSE_WORDS.noRetryFirst, PAUSE_WORDS.noRetryStayed,
    ]);
  });
});
