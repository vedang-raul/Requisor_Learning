// Asking before a lesson's uploaded video goes (plan task 3.2d4): the approved mock's words for Remove's box and for
// the card that stands in for U5 until the save, and the rules the lesson wizard reads once per render: where Remove
// shows, whether learners can watch the video now, whether a published lesson then needs another video, and whether
// a chosen removal still stands. Jest renders no page, so the rules live here. Nothing here reaches the server: the
// save does, with the removeVideo that lesson-video.ts has it send.
import type { Lesson } from "@/lib/types";
import type { LessonEntry, UploadEntry } from "@/lib/uploads/types";
import { uploadTabFrame } from "@/lib/uploads/upload-tab-frame";
import { isLessonLive } from "@/lib/utils";

/** How the save comes to remove the video: Remove on U5, or (3.2d4b) a confirmed switch to another source's tab. */
export type VideoRemoval = "remove" | "switch";

/** A question for the app's confirm box, Cancel first. */
export type RemovalQuestion = { readonly title: string; readonly message: string; readonly confirm: string; readonly cancel: string; readonly danger: boolean };

export type UploadedVideo = {
  /** The Upload tab would draw U5: a ready live video with nothing on its way. Remove shows there, and a chosen Remove stands only while it does. */
  readonly ready: boolean;
  /** Learners can watch the uploaded video now (the mock's Question 3). */
  readonly learnersWatch: boolean;
  /** A published video lesson: once its video is removed, Save changes needs another video, or Move to drafts. */
  readonly needsAnother: boolean;
};

export type UploadedVideoInput = {
  /** The lesson as saved, or null for one never saved. */
  readonly saved: Pick<Lesson, "format" | "published" | "publishAt"> | null;
  readonly coursePublished: boolean;
  /** Lecture video is on and the uploads provider is ready: the wizard's uploadOn. */
  readonly uploadOn: boolean;
  readonly allowUploads: boolean;
  readonly entries: readonly UploadEntry[];
  readonly lesson: LessonEntry | null;
  readonly renderSince: number | null;
  /** Date.now() from the wizard's render, for a scheduled lesson's go-live time. */
  readonly now: number;
};

export const REMOVAL_WORDS = Object.freeze({
  removed: "The video is removed when you save.",
  untilThen: "Until then, learners still see it.",
  toSave: "To save, add another video or move the lesson to drafts.",
  keep: "Keep the video",
  removeTitle: "Remove this video?",
  removeConfirm: "Remove video",
});

// With lecture video off, or in a course that takes no uploads, the wizard knows of no uploaded video.
const NO_VIDEO: UploadedVideo = Object.freeze({ ready: false, learnersWatch: false, needsAnother: false });

/** The lesson's uploaded video as the Upload video tab knows it: what Remove, its box and its card go by. */
export function uploadedVideoOf(input: UploadedVideoInput): UploadedVideo {
  const { saved, coursePublished, uploadOn, allowUploads, lesson, renderSince, now } = input;
  if (!uploadOn || !allowUploads) return NO_VIDEO;
  // uploadUnderWay's own rule: this tab's refused or canceled upload draws only its end card, or nothing, and the
  // video is the answer beneath it.
  const entries = input.entries.filter((entry) => entry.state !== "refused" && entry.state !== "canceled");
  // The tab's own state (a card, a pick preparing, a save) hides no video, so the frame is read without it.
  const { kind } = uploadTabFrame({ allowUploads, savedLesson: saved !== null, entries, lesson, renderSince, card: null, preparing: false, saving: false });
  const live = lesson?.status?.live ?? null;
  // A lesson with no format is a video lesson.
  const videoLesson = saved !== null && saved.format !== "reading" && saved.format !== "code-tutorial";
  const published = saved !== null && saved.published !== false;
  const lessonLive = saved !== null && isLessonLive(saved, now);
  return {
    ready: kind === "ready",
    learnersWatch: videoLesson && lessonLive && coursePublished && live !== null && live.status === "ready",
    needsAnother: videoLesson && published,
  };
}

/**
 * The removal that still stands. A chosen Remove is for the video U5 shows: once the tab would no longer draw U5
 * (another video is on its way, or the video has gone), it lapses, so a save doesn't remove a video the wizard has
 * seen turn up since. Two cases are left (plan task 3.2d4's decision 11, Later): the answer comes from the last
 * status read that answered, whatever its age, so a video that read hasn't shown is still removed; and the mark
 * keeps nothing of the video it was chosen for, so it stands for one that took its place between two reads. A
 * switch stands whatever the tab would draw.
 */
export function standingRemoval(removal: VideoRemoval | null, video: Pick<UploadedVideo, "ready">): VideoRemoval | null {
  return removal === "remove" && !video.ready ? null : removal;
}

/** What the save does, and that learners still see the video until then, said only when they can watch it now. */
const messageOf = (learnersWatch: boolean): string => (learnersWatch ? `${REMOVAL_WORDS.removed} ${REMOVAL_WORDS.untilThen}` : REMOVAL_WORDS.removed);

/** Remove's box, in the danger style (the mock's frame 2): it says only what is true of this lesson. */
export function removeQuestion({ learnersWatch, needsAnother }: Pick<UploadedVideo, "learnersWatch" | "needsAnother">): RemovalQuestion {
  // The confirm box keeps a line break (whitespace-pre-line), so the published lesson's line starts its own.
  const message = needsAnother ? `${messageOf(learnersWatch)}\n${REMOVAL_WORDS.toSave}` : messageOf(learnersWatch);
  return { title: REMOVAL_WORDS.removeTitle, message, confirm: REMOVAL_WORDS.removeConfirm, cancel: REMOVAL_WORDS.keep, danger: true };
}

/** The lines of the card that stands in for U5 after Remove (the mock's frame 3): the box's message, a line each. */
export function removingLines({ learnersWatch, needsAnother }: Pick<UploadedVideo, "learnersWatch" | "needsAnother">): readonly string[] {
  return [REMOVAL_WORDS.removed, ...(learnersWatch ? [REMOVAL_WORDS.untilThen] : []), ...(needsAnother ? [REMOVAL_WORDS.toSave] : [])];
}
