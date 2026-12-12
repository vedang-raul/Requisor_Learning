// The recorder's words for a take with lecture video on (plan task 3.3a), from the approved recorder mock
// (requisor-lecture-video-1119b: R1 and its two variants, R2 and its cards, R3, the first screen and R1's
// notes), so the recorder renders strings that are tested here. Wordings the mock doesn't draw are named
// compositions, which the product owner may veto: C-R3 for a refused start's red line and C-R4 for a take's
// upload that ended any other way. 3.3c adds R4's second line and R1's two questions, which C-R2 splits into a
// title and a message as U6 m is; Y26 adds R4's lines for a sign-out (C-R12); the rest of R4's and R2's words are
// the Upload tab's own (upload-words.ts). TK adds the trim's legend and Reset and its three lines, from the trim mock
// of 11 Dec (Open Design project requisor-feedback-1211, recorder-trim.html), with times on the editor's clock; the
// trim's other words are the editor's (editor-words.ts).
// Apostrophes are straight, as the mock writes them; the middle dot and the ellipsis are written as escapes, so
// the file stays ASCII.
import type { CreateRefusal } from "@/lib/uploads/types";
import { ENDED_CARD, retryLine, startRefusalLine, START_REFUSED } from "@/lib/uploads/upload-words";
import { editorClock } from "@/lib/video/editor-words";

/** The mock's separator between the parts of a line. */
export const DOT = " \u00b7 ";

/** R1, R2's keep-open note, R3, the first screen, the long recording and the lesson that can't be found. */
export const TAKE_FRAME = Object.freeze({
  yourRecording: "Your recording",
  putInLesson: "Put it in your lesson",
  use: "Use this take for the lesson",
  uploadsFromTab: "It uploads from this tab, so keep the tab open until it finishes.",
  back: "Back to the lesson",
  recordAgain: "Record again",
  downloadCopy: "Download a copy",
  onlyHere: "Your recording only exists in this tab until it's uploaded.",
  firstScreen: "The recording stays in this tab until you use it for the lesson or download a copy.",
  longRecording: "This is a long recording: stop and use it for the lesson soon. Until then, it is kept in your browser's memory.",
  findingLesson: "Getting the lesson ready\u2026",
  noLesson: "This lesson isn't saved yet, so a take can't be added to it. You can still record and download a copy.",
  keepOpen: "Keep this tab open until the upload finishes. Closing it stops the upload, and the recording is lost.",
  preparing: "It's being prepared for learners now. You can close this tab: the video appears in the lesson once it's ready.",
  closeTab: "Close this tab",
  closeYourself: "If this tab doesn't close, close it yourself.",
});

/** R1's lesson line, from the server's titles: "<lesson> DOT <course>". */
export const lessonLine = (lesson: string, course: string): string => `${lesson}${DOT}${course}`;
/** R2's heading. */
export const uploadingTo = (title: string): string => `Uploading to ${title}`;
/** R3's first line. */
export const uploadedTo = (title: string): string => `Uploaded to ${title}.`;

/** The recorder's trim (TK): its legend (recorder-trim.html:377) and the button that puts both ends back (:377). */
export const TAKE_TRIM = Object.freeze({ legend: "Trim before upload", reset: "Reset" });

/**
 * R3 b's line in the green box once something is trimmed (recorder-trim.html:412), and the middle of R2's:
 * "Learners see it from 0:04 to 12:31." The times are editorClock's whole seconds; the time boxes keep tenths.
 */
export const learnersSeeLine = (start: number, end: number): string => `Learners see it from ${editorClock(start)} to ${editorClock(end)}.`;

/** R2's line under Use this take once something is trimmed (recorder-trim.html:396). */
export const trimLine = (start: number, end: number): string =>
  `Uploads the whole take. ${learnersSeeLine(start, end)} You can trim it again later in the lesson.`;

/** R3 a's line under the progress row once something is trimmed (recorder-trim.html:411). */
export const trimmedOnFinishLine = (start: number, end: number): string =>
  `When the upload finishes, the trimmed version is made: learners see it from ${editorClock(start)} to ${editorClock(end)}.`;

/** R2's first card: another upload for the lesson started while the tutor recorded. */
export const TAKE_CONFLICT_CARD = Object.freeze({
  title: "This lesson got another video while you recorded.",
  question: "Use this take instead?",
  use: "Use this take",
  keep: "Keep the other one",
});

/** R2's second card: a newer video replaced the take's upload. */
export const TAKE_REPLACED_CARD = Object.freeze({ title: "A newer video was added to this lesson, so this take wasn't used." });

/** C-R4: 3.2d1's C6 first line, accepted with Q9, then R4's second sentence. */
export const TAKE_ENDED_CARD = Object.freeze({
  title: ENDED_CARD.title,
  body: "Your recording is still here: keep this tab open until it's uploaded, or download a copy.",
});

/** R2's Try again, on the limit's card, and C-R4's. */
export const TAKE_TRY_AGAIN = "Try again";

/** R4's second line (recorder.html:672): where Retry carries on from, the share the server holds, then C-R4's sentence. */
export const r4Line = (percent: number): string => `${retryLine(percent)} ${TAKE_ENDED_CARD.body}`;

// What a signed-out take says to do (Y26), in R4's lines, C-R3's and R2's refused cancel: getting a session back, in this
// tab or a new one, ends this page and the recording with it, and so does coming back to this tab, whose session is read
// again when it shows (Y27). So a copy comes first, and the lesson's Upload video tab takes it after.
const KEEP_A_COPY =
  "Download a copy now: leaving this tab, or opening the app in another one, ends this page, and the recording with it. Then sign in again and add the copy on the lesson's Upload video tab.";

/** C-R12: R4's two lines for a sign-out, over R4's Retry and Download a copy; not U6 e's, which has the tutor choose a file. */
export const TAKE_SIGNED_OUT_LINES: readonly string[] = Object.freeze(["You were signed out, so the upload stopped.", KEEP_A_COPY]);

/**
 * C-R14 for a sign-out (Y26): R2's red line when Cancel upload's DELETE comes back signed out. The take is only in this tab,
 * so a copy comes first, as in R4 and C-R3; the Upload tab keeps C9's line, whose file is still on the tutor's disk.
 */
export const TAKE_CANCEL_SIGNED_OUT = `You were signed out, so the upload wasn't cancelled. ${KEEP_A_COPY}`;

// What both of R1's questions say of a take that isn't uploaded (recorder.html:425, :426).
const TAKE_LOST = "This take hasn't been uploaded and will be lost.";

/** C-R2: Record again's question while the take isn't uploaded, with today's confirm label. */
export const RECORD_AGAIN_QUESTION = Object.freeze({ title: "Record again?", message: TAKE_LOST, confirm: "Discard" });

/** C-R2: Back to the lesson's question while the take isn't uploaded, confirmed with the first screen's X button's label. */
export const CLOSE_QUESTION = Object.freeze({ title: "Close the recorder?", message: TAKE_LOST, confirm: "Close the recorder" });

/** C-R3: the Upload tab's red lines whose next step is to choose the file again or reload the page, with the take's instead. */
export const TAKE_START_REFUSED = Object.freeze({
  signedOut: `You were signed out, so the upload didn't start. ${KEEP_A_COPY}`,
  noAnswer: "The upload couldn't reach the server, so it didn't start. Check your connection, then try again.",
  tooOften: "Too many uploads were started just now, so this one didn't start. Wait a minute, then try again.",
  lessonGone: "This lesson couldn't be found, so the upload didn't start. You can still download a copy.",
  fileRefused: "The server couldn't take this file, so the upload didn't start. You can still download a copy.",
  failed: "The upload couldn't start because of a problem on the server. Wait a minute, then try again.",
});

// The take's line for each Upload tab line it replaces; a Map, so a server line such as "constructor" finds nothing.
const TAKE_LINES: ReadonlyMap<string, string> = new Map([
  [START_REFUSED.signedOut, TAKE_START_REFUSED.signedOut],
  [START_REFUSED.noAnswer, TAKE_START_REFUSED.noAnswer],
  [START_REFUSED.tooOften, TAKE_START_REFUSED.tooOften],
  [START_REFUSED.lessonGone, TAKE_START_REFUSED.lessonGone],
  [START_REFUSED.fileRefused, TAKE_START_REFUSED.fileRefused],
  [START_REFUSED.failed, TAKE_START_REFUSED.failed],
]);

/**
 * A refused start's red line under R1's buttons (C-R3): the line the Upload tab shows for the same answer, chosen by
 * its status there (startRefusalLine), so the two never disagree on what happened. Where that line says to choose the
 * file again or reload the page, the take's says to try again or download a copy; the rest, the server's own lines
 * among them, read as they are.
 */
export function takeStartRefusalLine(refusal: CreateRefusal | null): string {
  const line = startRefusalLine(refusal);
  return TAKE_LINES.get(line) ?? line;
}
