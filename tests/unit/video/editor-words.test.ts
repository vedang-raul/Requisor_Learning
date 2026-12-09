// The editor's words (plan task E2c, decisions 11 and 12). Every word of frames E1 and E2 comes from
// editor-words.ts. The mock they are quoted from (editor.html in the Open Design project
// requisor-lecture-video-1119b) is outside the repo, so this test holds the literals, each with its
// line in that file: changing a word means changing it here too, on purpose. The middle dot is
// built from its code, so this file stays ASCII.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cutLinkLabel, cutName, cutRowText, DOT, EDITOR_WORDS, editorClock, endAtLine, lengthLine, markLabel, PAUSE_WORDS,
  pausesFoundLine, startAtLine, TAKE_WORDS, timelineLabel, titlePart, uploadsLine,
} from "@/lib/video/editor-words";
import { LESSON_TITLE } from "./fixtures/editor-frames";

const MIDDLE_DOT = String.fromCharCode(0x00b7);
const D = ` ${MIDDLE_DOT} `;
const WORDS_FILE = join(__dirname, "..", "..", "..", "src", "lib", "video", "editor-words.ts");

// Frame E2's fixed words, with frame E1's line in brackets for the same word.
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
};

// Frame E1's own words.
const MOCK_TAKE_WORDS = {
  playOriginal: "Play raw take", // 335
  useHeading: "Use this edit", // 338
  useText: "The whole take is uploaded and the edited version is made from it, so nothing you cut is lost: you can bring it back later. Learners only see the edited version.", // 339
  use: "Use this edit for the lesson", // 341
};

// The Pauses group's fixed words, the same in both frames.
const MOCK_PAUSE_WORDS = {
  legend: "Pauses", // 481 (367)
  remove: "Remove pauses and dead air", // 482 (368)
  sensitivity: "Pause sensitivity", // 484 (370)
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
    expect(Object.keys(EDITOR_WORDS)).toHaveLength(24);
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
    expect([startAtLine(4), endAtLine(751)]).toEqual(["Start at 0:04", "End at 12:31"]); // 462, 463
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

  it("no frame draws none or one pause found, so that line stops short", () => {
    expect([pausesFoundLine(0, 0), pausesFoundLine(1, 2.5)]).toEqual([null, null]);
  });

  it("the file holds U+00B7 only as one escape, with no byte past ASCII and no CR", () => {
    const bytes = readFileSync(WORDS_FILE);
    expect([...bytes].filter((byte) => byte > 127 || byte === 13)).toEqual([]);
    expect(bytes.toString("latin1").split("\\u00b7").length - 1).toBe(1);
    // While the strings hold the character itself.
    expect(DOT).toBe(D);
    expect(Array.from(DOT, (character) => character.codePointAt(0))).toEqual([0x20, 0xb7, 0x20]);
  });

  it("every list of words is frozen, with straight apostrophes only", () => {
    expect([EDITOR_WORDS, TAKE_WORDS, PAUSE_WORDS].map((words) => Object.isFrozen(words))).toEqual([true, true, true]);
    const words = [...Object.values(EDITOR_WORDS), ...Object.values(TAKE_WORDS), ...Object.values(PAUSE_WORDS)];
    const curly = [0x2018, 0x2019, 0x201c, 0x201d].map((code) => String.fromCharCode(code));
    expect(words.filter((word) => curly.some((mark) => word.includes(mark)))).toEqual([]);
    expect(words.filter((word) => word.includes("'"))).toEqual([EDITOR_WORDS.banner, EDITOR_WORDS.makeText]);
  });
});
