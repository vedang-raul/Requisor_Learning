// The Upload video tab's words (plan task 3.2b1, decision 10), from the approved upload mock, so the tab
// 3.2b2 draws renders strings that are tested here: U1's limits line, U2's file and progress lines, U6 b's,
// c's and f's lines, and the frames' fixed lines. Sizes use binary units labelled MB and GB, as the
// recorder writes them. A refused size or length rounds up and a cap rounds down, so a refused file never
// reads as within the cap. Apostrophes are straight, as the mock writes them.
import { formatClock } from "@/lib/courses/transcript";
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
 * U2: how far the upload has got. The percent is floored, so it reads 100% only when all is sent, and
 * worked out as bytes times 100 over the size, which is exact for whole bytes (the ratio times 100 reads
 * 29 of 100 as 28.999...). The time left comes from the speed so far (U2's note), to the nearest minute
 * and at least one, and shows only after 5 seconds and once bytes have gone up, when that speed means
 * something. Once every byte is sent it shows no time left: the run may still be finishing (the complete call).
 */
export function progressLine({ sizeBytes, uploadedBytes, startedAt }: UploadProgress, now: number): string {
  const line = `${Math.floor((uploadedBytes * 100) / sizeBytes)}%${DOT}${sizeText(uploadedBytes)} of ${sizeText(sizeBytes)}`;
  const elapsed = now - startedAt;
  if (elapsed < TIME_LEFT_AFTER_MS || uploadedBytes <= 0 || uploadedBytes >= sizeBytes) return line;
  const minutesLeft = Math.max(1, Math.round(((sizeBytes - uploadedBytes) * elapsed) / uploadedBytes / 60_000));
  return `${line}${DOT}about ${plural(minutesLeft, "minute")} left`;
}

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
