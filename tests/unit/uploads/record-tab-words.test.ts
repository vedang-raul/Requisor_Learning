// The Record tab's words for the lesson's recording (plan task 3.3b), from the approved recorder mock
// (requisor-lecture-video-1119b: R2's and R3's lesson boxes, and R1's note on a course that is still an unsaved AI
// draft), with the named compositions C-R10 and C-R11 for what the mock doesn't draw. Apostrophes are straight, as
// the mock writes them. The separator comes from the recorder's words, so the file itself stays ASCII with no escape.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { recordingHead, RECORD_STALE_BODY, RECORDING_FRAME } from "@/lib/uploads/record-tab-words";
import { DOT, TAKE_FRAME } from "@/lib/uploads/take-words";
import { dayText, COURSE_CHANGED_CARD, NOT_SAVED_FRAME } from "@/lib/uploads/upload-words";

const MIDDLE_DOT = String.fromCharCode(0x00b7);
const WORDS_FILE = join(__dirname, "..", "..", "..", "src", "lib", "uploads", "record-tab-words.ts");
/** A curly quote of either kind, built from its code so this file stays ASCII too. */
const CURLY = new RegExp(`[${[0x2018, 0x2019, 0x201c, 0x201d].map((code) => String.fromCharCode(code)).join("")}]`);
/** toISOString's form, which the status read sends, for a time on 19 November 2026 in this machine's own zone. */
const onTheDay = (hours: number, minutes: number): string => new Date(2026, 10, 19, hours, minutes).toISOString();
/** The codes past ASCII in a line. */
const beyond = (line: string): readonly number[] => [...line].map((character) => character.codePointAt(0) ?? 0).filter((code) => code > 127);

describe("the Record tab's words for the lesson's recording", () => {
  it("the Record tab's words, as approved", () => {
    expect(RECORDING_FRAME).toEqual({
      // R2's lesson box (recorder.html:485, :488). "Recording" alone heads a ready recording too (C-R10).
      head: "Recording",
      fromRecorder: "Uploading from the recorder tab",
      carryOn: "You can carry on with this lesson. Don't close the recorder tab until it finishes.",
      // R3's lesson box (:642).
      recordAgain: "Record again",
      // A course that is still an unsaved AI draft (:423), drawn as C-R17.
      open: "Open the recorder",
      off: "Save this course draft before recording a video.",
    });
    // Record again is the recorder's own word for it, so the two tabs can't drift apart.
    expect(RECORDING_FRAME.recordAgain).toBe(TAKE_FRAME.recordAgain);
    // The off line says recording: it isn't the Upload tab's hint, which says uploading.
    expect(RECORDING_FRAME.off).not.toBe(NOT_SAVED_FRAME.hint);
    // C-R11: the stale card's next step on the Record tab, where there is no file to choose again.
    expect(RECORD_STALE_BODY).toBe("Reload it, then open the recorder again.");
    expect(RECORD_STALE_BODY).not.toBe(COURSE_CHANGED_CARD.body);
    // Frozen, so no caller can change the words another reads; straight apostrophes only.
    expect(Object.isFrozen(RECORDING_FRAME)).toBe(true);
    expect([...Object.values(RECORDING_FRAME), RECORD_STALE_BODY].filter((words) => CURLY.test(words))).toEqual([]);
  });

  it("recordingHead names the local day the take started", () => {
    // "Recording", the mock's separator and the day (recorder.html:485, :630).
    expect(recordingHead(onTheDay(12, 0))).toBe(`Recording ${MIDDLE_DOT} Nov 19`);
    // The tutor's own day, not the UTC day: the first and the last half hour of it read the same.
    expect([recordingHead(onTheDay(0, 30)), recordingHead(onTheDay(23, 30))]).toEqual([`Recording ${MIDDLE_DOT} Nov 19`, `Recording ${MIDDLE_DOT} Nov 19`]);
    // 3.2d2's dayText, called and not rewritten.
    for (const createdAt of [onTheDay(12, 0), onTheDay(0, 30), onTheDay(23, 30)]) {
      expect(recordingHead(createdAt)).toBe(`${RECORDING_FRAME.head}${DOT}${dayText(Date.parse(createdAt))}`);
    }
    // A date that doesn't read gives the head alone, and never throws.
    expect([recordingHead(""), recordingHead("not a date")]).toEqual(["Recording", "Recording"]);
  });

  it("the file is ASCII with no escape of its own", () => {
    const bytes = readFileSync(WORDS_FILE);
    expect([...bytes].filter((byte) => byte > 127 || byte === 13)).toEqual([]);
    expect(bytes.toString("latin1")).not.toContain("\\u");
    // The head still holds the separator's character, which take-words.ts writes as an escape.
    expect(beyond(recordingHead(onTheDay(12, 0)))).toEqual([0xb7]);
    expect(beyond(RECORDING_FRAME.head)).toEqual([]);
  });
});
