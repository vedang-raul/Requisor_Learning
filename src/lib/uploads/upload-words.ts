// The Upload video tab's words (plan task 3.2b1, decision 10), from the approved upload mock, so the tab
// 3.2b2 draws renders strings that are tested here: U1's limits line, U2's file and progress lines, U6 b's,
// c's and f's lines, and the frames' fixed lines. Sizes use binary units labelled MB and GB, as the
// recorder writes them. A refused size or length rounds up and a cap rounds down, so a refused file never
// reads as within the cap. Apostrophes are straight, as the mock writes them. 3.2b2 adds U4's started
// line, U6 m's question, and the words for a start the server refused with no card of its own. 3.2c adds
// U4's and U5's lines for what learners keep. 3.2d1 adds U2's Cancel upload, U6 d, e, h and l, and the
// composed cards and lines C1 to C9 for how this tab's upload ended, which the product owner may veto;
// and U2's time left counts only the bytes sent since the run began, so it stays right after a Retry.
// 3.2d2 adds U6 g, U6 k with its hand-built clock (C16, C17), U6 b after processing (C18), Try again's red
// lines (C10 to C15), U4's and U5's buttons, and U5b's line and Cancel for U4 beside a ready live video.
import { formatClock } from "@/lib/courses/transcript";
import { RENDER_CONFLICTS, type RenderOutcome } from "@/lib/media/render-request";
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

/** U6 b's second line: the cap, and what to do. */
const tooLongNextLine = (limits: LectureVideoLimits): string =>
  `Videos can be up to ${capLengthText(limits.maxDurationSeconds)}. Trim it in your editing app, or split it into two lessons.`;

/** U6 b: a video whose stated length is over the cap. */
export const tooLongLines = (seconds: number, limits: LectureVideoLimits): readonly string[] => [
  `This video is ${videoLengthText(seconds)} long.`,
  tooLongNextLine(limits),
];

/**
 * U6 b after processing found the video too long (plan task 3.2d2, decision 9): the status read sends no
 * length, so C18's first line names the cap, as U1's line writes it, before U6 b's second line.
 */
export const tooLongAfterLines = (limits: LectureVideoLimits): readonly string[] => [
  `This video is longer than ${capLengthText(limits.maxDurationSeconds)}.`,
  tooLongNextLine(limits),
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

/** An upload under way, as the progress line reads it. startBytes is what the run began with: 0 when left out, as for a first run. */
export type UploadProgress = { readonly sizeBytes: number; readonly uploadedBytes: number; readonly startedAt: number; readonly startBytes?: number };

/**
 * How far the upload has got, in whole percent, for the progress line and U2's progress bar. Floored,
 * so it reads 100 only when all is sent, and worked out as bytes times 100 over the size, which is
 * exact for whole bytes (the ratio times 100 reads 29 of 100 as 28.999...).
 */
export const uploadedPercent = ({ sizeBytes, uploadedBytes }: Pick<UploadProgress, "sizeBytes" | "uploadedBytes">): number =>
  Math.floor((uploadedBytes * 100) / sizeBytes);

/**
 * U2: how far the upload has got, with uploadedPercent's percent. The time left comes from this run's speed
 * so far (U2's note), counting only the bytes sent since it began, so a Retry's held parts don't make it
 * look fast; to the nearest minute and at least one. It shows only after 5 seconds and once bytes have gone
 * up in this run, when that speed means something. Once every byte is sent it shows no time left: the run
 * may still be finishing (the complete call).
 */
export function progressLine({ sizeBytes, uploadedBytes, startedAt, startBytes = 0 }: UploadProgress, now: number): string {
  const line = `${uploadedPercent({ sizeBytes, uploadedBytes })}%${DOT}${sizeText(uploadedBytes)} of ${sizeText(sizeBytes)}`;
  const elapsed = now - startedAt;
  const sent = uploadedBytes - startBytes;
  if (elapsed < TIME_LEFT_AFTER_MS || sent <= 0 || uploadedBytes >= sizeBytes) return line;
  const minutesLeft = Math.max(1, Math.round(((sizeBytes - uploadedBytes) * elapsed) / sent / 60_000));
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
  cancel: "Cancel upload",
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

/** U6 d: this tab's upload stopped, in U2's box, with Retry and U2's Cancel upload. C1 words a stop the server caused. */
export const STOPPED_FRAME = Object.freeze({
  chip: "Stopped",
  progressLabel: UPLOADING_FRAME.progressLabel,
  connection: "The upload stopped because the connection dropped.",
  server: "The upload stopped because of a problem on the server.",
  retry: "Retry",
  cancel: UPLOADING_FRAME.cancel,
});

/** U6 d's second line: where Retry carries on from, the share of the upload the server holds. */
export const retryLine = (percent: number): string => `Retry carries on from ${percent}%.`;

/**
 * U6 e, drawn in U6 d's box with Retry only (C2): a Cancel's DELETE would be refused while signed out. Getting a
 * session back ends this page and the file it held (Y26), so the second line sends the tutor to choose the file
 * again on the lesson, and names no share to carry on from.
 */
export const SIGNED_OUT_LINES: readonly string[] = Object.freeze([
  "You were signed out, so the upload stopped.",
  "Sign in again, then choose the file again on this lesson. The upload starts from the beginning.",
]);

/** U6 l: another tab, another browser or the recorder put a newer video on the lesson. */
export const REPLACED_CARD = Object.freeze({
  title: "This upload stopped because a newer video was added to this lesson, from another tab, another browser or the recorder.",
  ok: "OK",
});

// What U6 h calls the video each extension names: the mock's MP4, and C8's other three. A Map, so a name
// such as "x.constructor" finds nothing on the prototype.
const CONTAINER_WORDS: ReadonlyMap<string, string> = new Map([["mp4", "an MP4 video"], ["mov", "a MOV video"], ["webm", "a WebM video"], ["mkv", "an MKV video"]]);

/**
 * U6 h: the server's check found the file isn't the video its name says. The extension is read from the
 * name as containerOf reads it (video-file.ts) and shown as it is written; C8 words a name with none of
 * the four.
 */
export function wrongFileLines(fileName: string): readonly string[] {
  const dot = fileName.lastIndexOf(".");
  const extension = dot > 0 ? fileName.slice(dot + 1) : "";
  const named = CONTAINER_WORDS.get(extension.toLowerCase());
  return [
    "This file isn't the video it says it is.",
    named === undefined
      ? "Its contents aren't the kind of video its name says, so it was removed. Choose the original file."
      : `It's named .${extension}, but its contents aren't ${named}, so it was removed. Choose the original file.`,
  ];
}

/** C3: the server rejected the upload for a reason other than its type. */
export const REJECTED_CARD = Object.freeze({ title: "The server refused this upload, so it was removed.", body: "Choose the file again to start over.", choose: "Choose file" });

/** C4: storage no longer holds the upload; the first line is the route's own (complete/route.ts:126). */
export const GONE_CARD = Object.freeze({ title: "This upload is no longer in storage.", body: "Choose the file again to start over.", choose: "Choose file" });

/** C5: the tutor may no longer upload for this lesson. */
export const NOT_ALLOWED_CARD = Object.freeze({
  title: "You can no longer upload for this lesson, so the upload stopped.",
  body: "Ask your university's admin to check your access.",
  ok: "OK",
});

/** C6: any other end: the lesson or the upload missing, storage refusing a part, or a fault on either side. */
export const ENDED_CARD = Object.freeze({ title: "The upload stopped because of a problem.", body: "Choose the file again to start over.", choose: "Choose file" });

/** C7: this tab's run met the 3-day limit, in U3's expired words, as an amber card. */
export const EXPIRED_CARD = Object.freeze({ title: "This upload started more than 3 days ago and can't carry on.", body: "Choose the file again.", choose: "Choose file" });

/** C9: Cancel upload refused, in the wizard's red line, keyed by the controller's answer. */
export const DISCARD_REFUSED = Object.freeze({
  live: "This video is already live, so it can't be cancelled.",
  signed_out: "You were signed out, so the upload wasn't cancelled. Sign in again in a new tab, then try again.",
  failed: "Couldn't cancel the upload just now. Check your connection, then try again.",
});

/** U4's and U5's buttons (plan task 3.2d2). */
export const VIDEO_BUTTONS = Object.freeze({ replace: "Replace video", remove: "Remove" });

/**
 * U5b's line and its Cancel, which U4 shows for an uploaded-video lesson beside its ready live video while U5b
 * waits (decision 10, the product owner's ruling): Remove would read as removing the live video.
 */
export const REPLACEMENT_FRAME = Object.freeze({ switches: "Learners switch to the new video when it's ready.", cancel: "Cancel" });

/** U6 g: the video failed to process, in its box, with Try again first. */
export const FAILED_FRAME = Object.freeze({
  chip: "Failed",
  title: "Couldn't prepare this video.",
  body: "Try again. If it fails again, export it from your editing app as an MP4 and upload that.",
  tryAgain: "Try again",
  chooseAnother: "Choose another file",
});

/** U6 k's buttons; its line is conflictLine's. */
export const CONFLICT_CARD = Object.freeze({ replace: "Replace it with this file", keep: "Keep the other one" });

const MONTHS: readonly string[] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A time of day as the mocks write it, built by hand (decision 8): hours 1 to 12, minutes padded, am or pm, in local time. */
export function clockText(at: number): string {
  const date = new Date(at);
  const hours = date.getHours();
  return `${hours % 12 === 0 ? 12 : hours % 12}:${String(date.getMinutes()).padStart(2, "0")} ${hours < 12 ? "am" : "pm"}`;
}

/** A day as the mocks write it, "Nov 18", in local time. */
export function dayText(at: number): string {
  const date = new Date(at);
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/** Whether two times fall on the same day in local time. */
const sameDay = (one: number, other: number): boolean => new Date(one).toDateString() === new Date(other).toDateString();

/** The day after the given time's, at the same time, in local time. */
function nextDay(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, date.getHours(), date.getMinutes()).getTime();
}

/** U6 k: when the other upload started, with C16's am or pm, and C17's date when that wasn't today. */
export function conflictLine(createdAt: string, now: number): string {
  const at = Date.parse(createdAt);
  const day = sameDay(at, now) ? "" : `on ${dayText(at)} `;
  return `Another upload for this lesson started ${day}at ${clockText(at)}, in another tab, another browser or the recorder.`;
}

/** C10, C11, C13, C14 and C15: Try again refused, in the wizard's red line (decision 4). C12 is waitLine's. */
export const TRY_AGAIN_REFUSED = Object.freeze({
  notAllowed: "You can no longer upload for this lesson, so it wasn't tried again. Ask your university's admin to check your access.",
  signedOut: "You were signed out, so the video wasn't tried again. Sign in again in a new tab, then press Try again.",
  tooOften: "Too many tries just now. Wait a minute, then press Try again.",
  noAnswer: "Couldn't reach the server, so the video wasn't tried again. Check your connection, then press Try again.",
  failed: "The video couldn't be tried again because of a problem on the server. Wait a minute, then press Try again.",
});

/**
 * When a wait ends, as E4's Daily limit line writes it (editor.html:598, "tomorrow at 2:14 pm"): "today at" on the
 * same day, and C12's "on Nov 18 at" past tomorrow. The end goes up to the next whole minute, so the minute named
 * never comes before the wait ends. Exported for that card's own line (version-words.ts, plan task E2e).
 */
export function whenText(end: number, now: number): string {
  const until = Math.ceil(end / 60_000) * 60_000;
  const day = sameDay(until, now) ? "today" : sameDay(until, nextDay(now)) ? "tomorrow" : `on ${dayText(until)}`;
  return `${day} at ${clockText(until)}`;
}

/** C12: when Try again may go again, in E4's form, for the route's limiter and plan 1083's daily limit. */
const waitLine = (end: number, now: number): string => `You can try again ${whenText(end, now)}.`;

/**
 * Try again's red line, or null when the tab says it: a render that started (U4) or whose job couldn't start
 * (U6 g again), a 409 the status read the controller makes at once shows, a call the provider gave up as it
 * went away, or the daily limit of new versions, which has a card of its own.
 */
export function tryAgainLine(outcome: RenderOutcome, now: number): string | null {
  switch (outcome.kind) {
    case "started":
    case "failed":
    case "aborted":
    // The daily limit of new versions has a card of its own (editor.html:597-598), which the version's box words in
    // E2e; a failed first upload's Try again never gets this answer.
    case "version_limit":
      return null;
    case "offline":
      return TRY_AGAIN_REFUSED.noAnswer;
    case "rate_limited":
      return outcome.retryAfterMs === null ? TRY_AGAIN_REFUSED.tooOften : waitLine(now + outcome.retryAfterMs, now);
    case "refused":
      if (RENDER_CONFLICTS.includes(outcome.reason)) return null;
      if (outcome.reason === "forbidden") return TRY_AGAIN_REFUSED.notAllowed;
      return outcome.reason === "signed_out" ? TRY_AGAIN_REFUSED.signedOut : TRY_AGAIN_REFUSED.failed;
  }
}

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
