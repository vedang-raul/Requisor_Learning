// The recorder's words for a take with lecture video on (plan task 3.3a), from the approved recorder mock
// (requisor-lecture-video-1119b: R1 and its two variants, R2 and its cards, R3, the first screen and R1's notes),
// with the named compositions C-R3 and C-R4 for what the mock doesn't draw. 3.3c adds R4's second line and R1's
// two questions, which C-R2 splits into a title and a message. Y26 gives R4 its own lines for a sign-out (C-R12) and
// rewords C-R3's, so neither sends the tutor to a new tab. TK adds the trim's legend and Reset, and its three lines
// (the trim mock of 11 Dec, Open Design project requisor-feedback-1211, recorder-trim.html), with times on the
// editor's clock. Apostrophes are straight, as the mock writes them; the two characters past ASCII are written in the
// source as escapes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SAVE_CARDS } from "@/lib/captions/caption-editor-words";
import type { CreateRefusal } from "@/lib/uploads/types";
import { ENDED_CARD, retryLine, SIGNED_OUT_LINES, START_REFUSED } from "@/lib/uploads/upload-words";
import {
  CLOSE_QUESTION, DOT, learnersSeeLine, lessonLine, r4Line, takeStartRefusalLine, trimLine, trimmedOnFinishLine, uploadedTo, uploadingTo,
  RECORD_AGAIN_QUESTION, TAKE_CONFLICT_CARD, TAKE_ENDED_CARD, TAKE_CANCEL_SIGNED_OUT, TAKE_FRAME, TAKE_REPLACED_CARD, TAKE_SIGNED_OUT_LINES,
  TAKE_START_REFUSED, TAKE_TRIM, TAKE_TRY_AGAIN,
} from "@/lib/uploads/take-words";
import { editorClock } from "@/lib/video/editor-words";

const MIDDLE_DOT = String.fromCharCode(0x00b7);
const ELLIPSIS = String.fromCharCode(0x2026);
const WORDS_FILE = join(__dirname, "..", "..", "..", "src", "lib", "uploads", "take-words.ts");

const refusal = (httpStatus: number, error: string, code: string | null = null, extra: Record<string, unknown> = {}): CreateRefusal =>
  ({ httpStatus, error, code, retryAfterMs: null, extra });

/** Every string the module hands out, so one check covers them all. */
const allWords = (): readonly string[] => [
  ...Object.values(TAKE_FRAME), ...Object.values(TAKE_CONFLICT_CARD), ...Object.values(TAKE_REPLACED_CARD), ...Object.values(TAKE_ENDED_CARD),
  ...Object.values(TAKE_START_REFUSED), ...Object.values(RECORD_AGAIN_QUESTION), ...Object.values(CLOSE_QUESTION), TAKE_TRY_AGAIN, DOT,
  ...TAKE_SIGNED_OUT_LINES, TAKE_CANCEL_SIGNED_OUT, lessonLine("a", "b"), uploadingTo("a"), uploadedTo("a"), r4Line(38),
  ...Object.values(TAKE_TRIM), trimLine(4, 751), trimmedOnFinishLine(4, 751), learnersSeeLine(4, 751),
];

describe("the recorder's words for a take", () => {
  it("R1, R2, R3, the first screen and the recorder's cards in the approved words", () => {
    expect(TAKE_FRAME).toEqual({
      // R1 (recorder.html:332-356).
      yourRecording: "Your recording",
      putInLesson: "Put it in your lesson",
      use: "Use this take for the lesson",
      uploadsFromTab: "It uploads from this tab, so keep the tab open until it finishes.",
      back: "Back to the lesson",
      recordAgain: "Record again",
      downloadCopy: "Download a copy",
      onlyHere: "Your recording only exists in this tab until it's uploaded.",
      // The first screen (:369, :373), the long recording (:428) and the lesson that can't be found (:401).
      firstScreen: "The recording stays in this tab until you use it for the lesson or download a copy.",
      longRecording: "This is a long recording: stop and use it for the lesson soon. Until then, it is kept in your browser's memory.",
      findingLesson: `Getting the lesson ready${ELLIPSIS}`,
      noLesson: "This lesson isn't saved yet, so a take can't be added to it. You can still record and download a copy.",
      // R2 (:460) and R3 (:598, :603, :606).
      keepOpen: "Keep this tab open until the upload finishes. Closing it stops the upload, and the recording is lost.",
      preparing: "It's being prepared for learners now. You can close this tab: the video appears in the lesson once it's ready.",
      closeTab: "Close this tab",
      closeYourself: "If this tab doesn't close, close it yourself.",
    });
    // "<lesson> DOT <course>" (:342), "Uploading to <lesson>" (:453) and "Uploaded to <lesson>." (:597).
    expect(DOT).toBe(` ${MIDDLE_DOT} `);
    expect(lessonLine("Supply chains basics", "Operations 101")).toBe(`Supply chains basics ${MIDDLE_DOT} Operations 101`);
    expect(uploadingTo("Supply chains basics")).toBe("Uploading to Supply chains basics");
    expect(uploadedTo("Supply chains basics")).toBe("Uploaded to Supply chains basics.");
    // R2's cards (:510-563).
    expect(TAKE_CONFLICT_CARD).toEqual({
      title: "This lesson got another video while you recorded.", question: "Use this take instead?", use: "Use this take", keep: "Keep the other one",
    });
    expect(TAKE_REPLACED_CARD).toEqual({ title: "A newer video was added to this lesson, so this take wasn't used." });
    // C-R4: 3.2d1's C6 first line, accepted with Q9, then R4's second sentence (:672); and R2's Try again (:557).
    expect(TAKE_ENDED_CARD).toEqual({ title: ENDED_CARD.title, body: "Your recording is still here: keep this tab open until it's uploaded, or download a copy." });
    expect(TAKE_ENDED_CARD.title).toBe("The upload stopped because of a problem.");
    expect(TAKE_TRY_AGAIN).toBe("Try again");
    // Frozen, so no caller can change the words another reads; straight apostrophes only.
    const frozen = [TAKE_FRAME, TAKE_CONFLICT_CARD, TAKE_REPLACED_CARD, TAKE_ENDED_CARD, TAKE_START_REFUSED, RECORD_AGAIN_QUESTION, CLOSE_QUESTION];
    expect(frozen.map((words) => Object.isFrozen(words))).toEqual(frozen.map(() => true));
    expect(allWords().filter((words) => /[\u2018\u2019\u201c\u201d]/.test(words))).toEqual([]);
  });

  it("R4's lines and the questions in the approved words", () => {
    // R4's second line (recorder.html:672): where Retry carries on from, then C-R4's sentence, as the ended card has it.
    expect(r4Line(38)).toBe("Retry carries on from 38%. Your recording is still here: keep this tab open until it's uploaded, or download a copy.");
    expect(r4Line(0)).toBe(`${retryLine(0)} ${TAKE_ENDED_CARD.body}`);
    // C-R12 (Y26): a sign-out reads the take's own two lines, frozen. Getting a session back ends this page and the
    // recording with it, so they put R4's Download a copy first, where U6 e's would have the tutor choose a file.
    expect(TAKE_SIGNED_OUT_LINES).toEqual([
      "You were signed out, so the upload stopped.",
      "Download a copy now: leaving this tab, or opening the app in another one, ends this page, and the recording with it. Then sign in again and add the copy on the lesson's Upload video tab.",
    ]);
    expect(Object.isFrozen(TAKE_SIGNED_OUT_LINES)).toBe(true);
    // C-R2: R1's two notes (:425, :426), split into a title and a message as U6 m is, so each reads as the mock's whole sentence.
    expect(`${RECORD_AGAIN_QUESTION.title} ${RECORD_AGAIN_QUESTION.message}`).toBe("Record again? This take hasn't been uploaded and will be lost.");
    expect(`${CLOSE_QUESTION.title} ${CLOSE_QUESTION.message}`).toBe("Close the recorder? This take hasn't been uploaded and will be lost.");
    // The confirm labels: today's Record again question's "Discard", and the first screen's X button's "Close the recorder".
    expect(RECORD_AGAIN_QUESTION).toEqual({ title: "Record again?", message: "This take hasn't been uploaded and will be lost.", confirm: "Discard" });
    expect(CLOSE_QUESTION).toEqual({ title: "Close the recorder?", message: "This take hasn't been uploaded and will be lost.", confirm: "Close the recorder" });
    expect([RECORD_AGAIN_QUESTION, CLOSE_QUESTION].map((words) => Object.isFrozen(words))).toEqual([true, true]);
  });

  it("a refused start reads the Upload tab's line with the take's next step", () => {
    // C-R3: the Upload tab's red-line words, where a take's next step differs from choosing the file again.
    const noAnswer = "The upload couldn't reach the server, so it didn't start. Check your connection, then try again.";
    const fileRefused = "The server couldn't take this file, so the upload didn't start. You can still download a copy.";
    const failed = "The upload couldn't start because of a problem on the server. Wait a minute, then try again.";
    // Y26: a sign-out's line says to download a copy first, since getting a session back ends this page and the recording with it.
    const signedOut = "You were signed out, so the upload didn't start. Download a copy now: leaving this tab, or opening the app in another one, ends this page, and the recording with it. Then sign in again and add the copy on the lesson's Upload video tab.";
    const cases: ReadonlyArray<readonly [string, CreateRefusal | null, string]> = [
      ["no refusal", null, noAnswer],
      ["status 0", refusal(0, ""), noAnswer],
      ["400", refusal(400, "Bad request"), fileRefused],
      ["401", refusal(401, "Unauthorized"), signedOut],
      ["403", refusal(403, "Forbidden"), START_REFUSED.notAllowed],
      ["404", refusal(404, "Not found"), "This lesson couldn't be found, so the upload didn't start. You can still download a copy."],
      ["413", refusal(413, "Payload too large"), fileRefused],
      ["429", refusal(429, "Too many requests"), "Too many uploads were started just now, so this one didn't start. Wait a minute, then try again."],
      ["409, another code", refusal(409, "Conflict", "wrong_state"), failed],
      ["upload_exists, bad extra", refusal(409, "Conflict", "upload_exists", { assetId: "not-a-uuid" }), START_REFUSED.inProgress],
      ["too_many_uploads, bad lessons", refusal(409, "Conflict", "too_many_uploads", { lessons: "three" }), START_REFUSED.tooMany],
      ["503, not available here", refusal(503, "Lecture video is not available on this server."), "Lecture video is not available on this server."],
      ["503, switched off", refusal(503, "Lecture video is switched off."), "Lecture video is switched off."],
      ["503, not right now", refusal(503, "Lecture video is not available right now."), "Lecture video is not available right now."],
      ["503, other text", refusal(503, "Service Unavailable"), failed],
      ["500", refusal(500, "Internal Server Error"), failed],
      ["502", refusal(502, ""), failed],
      // A server line is shown as sent only from the server's own fault statuses.
      ["400 with a server line", refusal(400, "Lecture video is switched off."), fileRefused],
    ];
    expect(cases.map(([name, given]) => [name, takeStartRefusalLine(given)])).toEqual(cases.map(([name, , line]) => [name, line]));
    expect(TAKE_START_REFUSED).toEqual({
      signedOut, noAnswer, tooOften: "Too many uploads were started just now, so this one didn't start. Wait a minute, then try again.",
      lessonGone: "This lesson couldn't be found, so the upload didn't start. You can still download a copy.", fileRefused, failed,
    });
  });

  it("TK's trim words: the legend, Reset and the three lines, in the approved words, times on the editor's clock", () => {
    // The trim mock of 11 Dec (recorder-trim.html): the legend and Reset (R1, :377), R2's line under Use this take
    // once something is trimmed (:396), and R3 a's line under the progress row and R3 b's in the green box (:411, :412).
    expect(TAKE_TRIM).toEqual({ legend: "Trim before upload", reset: "Reset" });
    expect(Object.isFrozen(TAKE_TRIM)).toBe(true);
    expect(trimLine(4, 751)).toBe("Uploads the whole take. Learners see it from 0:04 to 12:31. You can trim it again later in the lesson.");
    expect(trimmedOnFinishLine(4, 751)).toBe("When the upload finishes, the trimmed version is made: learners see it from 0:04 to 12:31.");
    expect(learnersSeeLine(4, 751)).toBe("Learners see it from 0:04 to 12:31.");
    // The times are editorClock's whole seconds, rounded as it rounds them, and h:mm:ss from an hour on; the time
    // boxes keep tenths.
    expect([learnersSeeLine(4.4, 750.6), learnersSeeLine(0, 3725)]).toEqual(["Learners see it from 0:04 to 12:31.", "Learners see it from 0:00 to 1:02:05."]);
    const times: ReadonlyArray<readonly [number, number]> = [[4.031, 750.5], [59.5, 3599.5], [0, 14_400]];
    const clocked = (start: number, end: number): string => `from ${editorClock(start)} to ${editorClock(end)}.`;
    for (const [start, end] of times) {
      expect([trimLine(start, end), trimmedOnFinishLine(start, end), learnersSeeLine(start, end)].map((line) => line.includes(clocked(start, end))))
        .toEqual([true, true, true]);
    }
  });

  it("Y26's signed-out lines never send the tutor to a new tab or say to come back", () => {
    // A new tab's first session read makes this tab read its own again, find none and leave for the landing page, so a
    // stopped upload's file, a take held in memory and the caption editor's changes are gone before the tutor could come
    // back. C-R3's line must not say to try again either: the take goes with the page unless a copy was downloaded.
    const lines = [
      ...SIGNED_OUT_LINES, ...TAKE_SIGNED_OUT_LINES, TAKE_START_REFUSED.signedOut, TAKE_CANCEL_SIGNED_OUT, SAVE_CARDS.signed_out.title,
      SAVE_CARDS.signed_out.body,
    ];
    expect(lines.filter((line) => /new tab|come back/i.test(line))).toEqual([]);
    expect([TAKE_START_REFUSED.signedOut, TAKE_CANCEL_SIGNED_OUT].filter((line) => /try again/i.test(line))).toEqual([]);
    // R2's refused cancel for a sign-out (C-R14): the take is only in this tab, so a copy comes first there too.
    expect(TAKE_CANCEL_SIGNED_OUT).toBe("You were signed out, so the upload wasn't cancelled. Download a copy now: leaving this tab, or opening the app in another one, ends this page, and the recording with it. Then sign in again and add the copy on the lesson's Upload video tab.");
  });

  it("the file holds U+00B7 and U+2026 only as escapes", () => {
    const bytes = readFileSync(WORDS_FILE);
    expect([...bytes].filter((byte) => byte > 127 || byte === 13)).toEqual([]);
    const text = bytes.toString("latin1");
    expect([text.split("\\u00b7").length - 1, text.split("\\u2026").length - 1]).toEqual([1, 1]);
    // While the strings hold the characters themselves.
    const beyond = (line: string): readonly number[] => [...line].map((character) => character.codePointAt(0) ?? 0).filter((code) => code > 127);
    expect([beyond(DOT), beyond(TAKE_FRAME.findingLesson)]).toEqual([[0xb7], [0x2026]]);
  });
});
