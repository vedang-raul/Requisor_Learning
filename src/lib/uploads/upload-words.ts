// The Upload video tab's words (plan task 3.2b1, decision 10), from the approved upload mock, so the tab
// 3.2b2 draws renders strings that are tested here: U1's limits line, U2's file and progress lines, U6 b's,
// c's and f's lines, and the frames' fixed lines. Sizes use binary units labelled MB and GB, as the
// recorder writes them. A refused size or length rounds up and a cap rounds down, so a refused file never
// reads as within the cap. Apostrophes are straight, as the mock writes them. 3.2b2 adds U4's started
// line, U6 m's question, and the words for a start the server refused with no card of its own. 3.2c adds
// U4's and U5's lines for what learners keep.
import { formatClock } from "@/lib/courses/transcript";
import type { CreateRefusal } from "@/lib/uploads/types";
import type { LectureVideoLimits } from "@/lib/uploads/video-file";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
/** The mock's separator between the parts of a line. */
const DOT = " \u00b7 ";
/** The time left shows once the speed so far means something. */
const TIME_LEFT_AFTER_MS = 5000;

type Round = (value: number) => number;

/** Whole MB, at least 1 for a file with anything in it, until they reach 1024; then GB in tenths, without a trailing ".0". */
function sizeWith(bytes: number, round: Round): string {
  if (bytes === 0) return "0 MB";
  const mb = round(bytes / MIB);
  if (mb < 1024) return `${Math.max(1, mb)} MB`;
  const tenths = round((bytes / GIB) * 10);
  return `${tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1)} GB`;
}

/** A size to the nearest unit: a file's, or how much of it has gone up. */
export const sizeText = (bytes: number): string => sizeWith(bytes, Math.round);
/** A refused file's size, rounded up, so 16 GB and a byte reads "16.1 GB", not the cap. */
export const refusedSizeText = (bytes: number): string => sizeWith(bytes, Math.ceil);
/** A size cap, rounded down, so it never reads as more than the server allows. */
export const capSizeText = (bytes: number): string => sizeWith(bytes, Math.floor);

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Whole minutes as hours and minutes, leaving out a zero part: "4 hours", "30 minutes", "5 hours 12 minutes". */
function lengthWords(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return [hours > 0 ? plural(hours, "hour") : "", minutes > 0 ? plural(minutes, "minute") : ""].filter(Boolean).join(" ");
}

/** A video's length, rounded up to the minute, so a video past the cap never reads as the cap. */
export const videoLengthText = (seconds: number): string => lengthWords(Math.ceil(seconds / 60));
/** A duration cap, rounded down to the minute, and at least one. */
export const capLengthText = (seconds: number): string => lengthWords(Math.max(1, Math.floor(seconds / 60)));

/** U1: what the tab takes, from the server's caps, so the dev account's 30 minutes reads as such. */
export const limitsLine = (limits: LectureVideoLimits): string =>
  `MP4, MOV, WebM or MKV, up to ${capLengthText(limits.maxDurationSeconds)} and ${capSizeText(limits.maxUploadBytes)}.`;

/** U6 b: a video whose stated length is over the cap. */
export const tooLongLines = (seconds: number, limits: LectureVideoLimits): readonly string[] => [
  `This video is ${videoLengthText(seconds)} long.`,
  `Videos can be up to ${capLengthText(limits.maxDurationSeconds)}. Trim it in your editing app, or split it into two lessons.`,
];

/** U6 c: a file over the size cap. */
export const tooBigLines = (bytes: number, limits: LectureVideoLimits): readonly string[] => [
  `This file is ${refusedSizeText(bytes)}.`,
  `Files can be up to ${capSizeText(limits.maxUploadBytes)}. Export it again at a lower quality, or split it into two lessons.`,
];

/** U2: the chosen file's size and length, leaving out what isn't known, such as a length the file doesn't state. */
export function fileLine(sizeBytes: number | null, seconds: number | null): string {
  const size = sizeBytes === null ? "" : sizeText(sizeBytes);
  const length = seconds === null || !Number.isFinite(seconds) ? "" : formatClock(seconds);
  return [size, length].filter(Boolean).join(DOT);
}

/** An upload under way, as the progress line reads it. */
export type UploadProgress = { readonly sizeBytes: number; readonly uploadedBytes: number; readonly startedAt: number };

/**
 * How far the upload has got, in whole percent, for the progress line and U2's progress bar. Floored,
 * so it reads 100 only when all is sent, and worked out as bytes times 100 over the size, which is
 * exact for whole bytes (the ratio times 100 reads 29 of 100 as 28.999...).
 */
export const uploadedPercent = ({ sizeBytes, uploadedBytes }: Pick<UploadProgress, "sizeBytes" | "uploadedBytes">): number =>
  Math.floor((uploadedBytes * 100) / sizeBytes);

/**
 * U2: how far the upload has got, with uploadedPercent's percent. The time left comes from the speed so
 * far (U2's note), to the nearest minute and at least one, and shows only after 5 seconds and once bytes
 * have gone up, when that speed means something. Once every byte is sent it shows no time left: the run
 * may still be finishing (the complete call).
 */
export function progressLine({ sizeBytes, uploadedBytes, startedAt }: UploadProgress, now: number): string {
  const line = `${uploadedPercent({ sizeBytes, uploadedBytes })}%${DOT}${sizeText(uploadedBytes)} of ${sizeText(sizeBytes)}`;
  const elapsed = now - startedAt;
  if (elapsed < TIME_LEFT_AFTER_MS || uploadedBytes <= 0 || uploadedBytes >= sizeBytes) return line;
  const minutesLeft = Math.max(1, Math.round(((sizeBytes - uploadedBytes) * elapsed) / uploadedBytes / 60_000));
  return `${line}${DOT}about ${plural(minutesLeft, "minute")} left`;
}

/** U4: when processing started, from when this tab's upload finished, in whole minutes and at least one, as the mock writes it, past an hour too. */
export const startedLine = (startedAt: number, now: number): string =>
  `Started ${plural(Math.max(1, Math.floor((now - startedAt) / 60_000)), "minute")} ago.`;

const hasTitle = (value: unknown): value is { readonly title: string } =>
  typeof value === "object" && value !== null && typeof (value as { readonly title?: unknown }).title === "string";

/**
 * U6 f: the lessons holding the open uploads, from the route's refusal. The route refuses only at its
 * limit of 3, so the plural is the only form. Anything that isn't a non-empty list of lessons with
 * titles gives null, and the tab says what it would say for any other refusal.
 */
export function openUploadsLines(lessons: unknown): readonly string[] | null {
  if (!Array.isArray(lessons) || lessons.length === 0 || !lessons.every(hasTitle)) return null;
  const titles = lessons.map(({ title }) => title);
  const named = titles.length === 1 ? titles[0] : `${titles.slice(0, -1).join(", ")} and ${titles[titles.length - 1]}`;
  return [`You already have ${titles.length} unfinished uploads: in ${named}.`, "Let one finish, or cancel or discard one, then try again."];
}

// The frames' fixed lines, frozen so no caller can change the words another reads.

/** U1: the tab before a file is chosen. */
export const CHOOSE_FRAME = Object.freeze({
  tab: "Upload video",
  intro: "Paste a YouTube link, upload a video, record one here, generate one with AI, write a text lesson, or write a live Python tutorial. You only need one.",
  dropHere: "Drag a video file here",
  or: "or",
  choose: "Choose a video file",
  privacy: "Only people who can open this lesson can watch it. It isn't posted on YouTube or anywhere public.",
});

/** U2: the upload under way. */
export const UPLOADING_FRAME = Object.freeze({
  chip: "Uploading",
  progressLabel: "Upload progress",
  draftMade: "This lesson was saved as a draft, so the video can be added to it.",
  keepOpen: "Keep this tab open until the upload finishes. You can carry on with the other steps while it runs.",
});

/** U4: the server preparing the video; each step is read out after its state. */
export const PROCESSING_FRAME = Object.freeze({
  chip: "Processing",
  steps: Object.freeze(["Uploaded", "File checked", "Preparing it for learners\u2026", "Ready to watch"]),
  done: "Done: ",
  inProgress: "In progress: ",
  notStarted: "Not started: ",
  takesAWhile: "Long videos take a while. You can save the lesson and close this page: processing carries on, and the video shows here when it's ready.",
});

/** U5: the video ready. */
export const READY_FRAME = Object.freeze({ chip: "Ready", whenPublished: "Learners can watch it once the lesson is published." });

/**
 * What learners keep until a first uploaded video is ready (decision 23): a YouTube or a text or code
 * lesson's line in U4, and in U5 the line asking for the save that switches a text or code lesson.
 */
export const KEPT_FRAME = Object.freeze({
  youtube: "Learners keep the current YouTube video until this video is ready.",
  text: "Learners keep the current text until this video is ready. Then save the lesson again to switch it to video.",
  ready: "Ready. Save the lesson to switch it to video.",
});

/** U6 a: a file that isn't a usable video. */
export const NOT_VIDEO_CARD = Object.freeze({ title: "This file isn't a video that can be used.", body: "Choose an MP4, MOV, WebM or MKV file.", chooseAnother: "Choose another file" });

/** U6 f: the line under its two lines when the refused upload's lesson was new. */
export const OPEN_UPLOADS_DRAFT_LINE = "This lesson was saved as a draft.";

/** U6 i: a course that is still an unsaved AI draft, where uploads are off. */
export const NOT_SAVED_FRAME = Object.freeze({ choose: "Choose a video file", hint: "Save this course draft before uploading a video." });

/** U6 j: the draft the upload needs couldn't be saved. */
export const DRAFT_FAILED_CARD = Object.freeze({
  title: "Couldn't save the lesson as a draft.",
  body: "The video needs a saved lesson, so the upload hasn't started. Check your connection and try again.",
  tryAgain: "Try again",
  chooseAnother: "Choose another file",
});

/** U6 j's variant: the draft's save found the course changed in another tab (the course save's 409). */
export const COURSE_CHANGED_CARD = Object.freeze({ title: "This course was changed in another tab.", body: "Reload it, then choose the file again.", reload: "Reload course" });

/** U6 m: asked before a file replaces a lesson's video, as the app's confirm box, Cancel first. */
export const REPLACE_QUESTION = Object.freeze({
  title: "Replace the current video?",
  message: "Learners switch to the new one when it's ready, even if you close the lesson without saving.",
  cancel: "Keep the current video",
  confirm: "Replace",
});

/**
 * A start the server refused with no card of its own, in the wizard's red line. Chosen by the answer's
 * status, so a person never reads requireAccess's bare "Unauthorized" or "Forbidden", or a code. Each
 * says what happened and what to do next (U6's rule). New words, which the product owner may veto.
 */
export const START_REFUSED = Object.freeze({
  signedOut: "You were signed out, so the upload didn't start. Sign in again in a new tab, then choose the file again.",
  notAllowed: "Your account can't upload videos, so the upload didn't start. Ask your university's admin to check your access.",
  noAnswer: "The upload couldn't reach the server, so it didn't start. Check your connection, then choose the file again.",
  tooOften: "Too many uploads were started just now, so this one didn't start. Wait a minute, then choose the file again.",
  lessonGone: "This lesson couldn't be found, so the upload didn't start. Reload the page, then try again.",
  inProgress: "This lesson already has an unfinished upload, so this one didn't start. Let that upload finish, then try again.",
  tooMany: "You already have too many unfinished uploads, so this one didn't start. Let one finish, or cancel or discard one, then try again.",
  fileRefused: "The server couldn't take this file, so the upload didn't start. Choose another file.",
  failed: "The upload couldn't start because of a problem on the server. Wait a minute, then choose the file again.",
});

/**
 * The server's own lines written for people, shown as they come: the dev guard's and the settings' 503s
 * and the failures' "not available right now" (route-gates.ts). Any other text gets START_REFUSED's words.
 */
const SERVER_WORDS: ReadonlySet<string> = new Set([
  "Lecture video is not available on this server.",
  "Lecture video is switched off.",
  "Lecture video is not available right now.",
]);

/** The red line for a refused start. A null refusal is a start the provider couldn't make at all. */
export function startRefusalLine(refusal: CreateRefusal | null): string {
  if (refusal === null || refusal.httpStatus === 0) return START_REFUSED.noAnswer;
  const { httpStatus, error, code } = refusal;
  if (httpStatus >= 500 && SERVER_WORDS.has(error)) return error;
  switch (httpStatus) {
    case 400:
    case 413:
      return START_REFUSED.fileRefused;
    case 401:
      return START_REFUSED.signedOut;
    case 403:
      return START_REFUSED.notAllowed;
    case 404:
      return START_REFUSED.lessonGone;
    case 409:
      return code === "too_many_uploads" ? START_REFUSED.tooMany : code === "upload_exists" ? START_REFUSED.inProgress : START_REFUSED.failed;
    case 429:
      return START_REFUSED.tooOften;
    default:
      return START_REFUSED.failed;
  }
}
