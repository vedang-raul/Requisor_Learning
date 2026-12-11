// The Record tab's words for the lesson's recording (plan task 3.3b), from the approved recorder mock
// (requisor-lecture-video-1119b: R2's and R3's lesson boxes, and R1's note on a course that is still an unsaved AI
// draft), so the tab renders strings that are tested here. Two are named compositions, which the product owner may
// veto: C-R10 heads a ready recording with "Recording" and no date, and C-R11 words the stale card's next step. Every
// other word the tab shows is the Upload video tab's own (upload-words.ts, and for the ready recording's box
// version-words.ts and the removal card's in video-removal.ts) or the Captions area's. Apostrophes are straight, as
// the mock writes them. The separator and "Record again" come from the recorder's words (take-words.ts), so this file
// holds no character past ASCII.
import { DOT, TAKE_FRAME } from "@/lib/uploads/take-words";
import { dayText } from "@/lib/uploads/upload-words";

/** R2's and R3's lesson boxes (recorder.html:485, :488, :642), and the off state's button and line (:423). */
export const RECORDING_FRAME = Object.freeze({
  head: "Recording",
  fromRecorder: "Uploading from the recorder tab",
  carryOn: "You can carry on with this lesson. Don't close the recorder tab until it finishes.",
  recordAgain: TAKE_FRAME.recordAgain,
  open: "Open the recorder",
  off: "Save this course draft before recording a video.",
});

/** C-R11: the second line of the card for a course changed in another tab, where there is no file to choose again. */
export const RECORD_STALE_BODY = "Reload it, then open the recorder again.";

/**
 * R2's and R3's head: "Recording", the separator and the day the take started, in local time, as dayText writes it.
 * A date that doesn't read gives "Recording" alone.
 */
export function recordingHead(createdAt: string): string {
  const at = Date.parse(createdAt);
  return Number.isNaN(at) ? RECORDING_FRAME.head : `${RECORDING_FRAME.head}${DOT}${dayText(at)}`;
}
