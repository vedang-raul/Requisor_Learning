// Asking before a lesson's uploaded video goes (plan task 3.2d4): the approved mock's words for Remove's box and for
// the card that stands in for U5 until the save, and the rules the lesson wizard reads once per render: where Remove
// shows, whether learners can watch the video now, whether a published lesson then needs another video, and whether
// a chosen removal still stands. Jest renders no page, so the rules live here. Nothing here reaches the server: the
// save does, with the removeVideo that lesson-video.ts has it send. 3.2d4b adds the switch: which lessons a click on
// another source's tab asks about, its box (the mock's frame 1), what a click does, and the upload a save that removed
// the video leaves behind for the provider to discard.
import type { VideoTab } from "@/lib/courses/lesson-video";
import type { Lesson } from "@/lib/types";
import type { LessonEntry, UploadEntry } from "@/lib/uploads/types";
import { newestUpload, pendingTakingParts, uploadTabFrame, uploadUnderWay } from "@/lib/uploads/upload-tab-frame";
import { isLessonLive } from "@/lib/utils";

/** How the save comes to remove the video: Remove on U5, or (3.2d4b) a confirmed switch to another source's tab. */
export type VideoRemoval = "remove" | "switch";

/** A question for the app's confirm box, Cancel first. */
export type RemovalQuestion = { readonly title: string; readonly message: string; readonly confirm: string; readonly cancel: string; readonly danger: boolean };

export type UploadedVideo = {
  /**
   * The Upload tab would draw U5's box: a ready live video with nothing on its way, while a new version of it is made or
   * after one failed too (plan task E2e). Remove shows there, and a chosen Remove stands only while it does.
   */
  readonly ready: boolean;
  /** Learners can watch the uploaded video now (the mock's Question 3). */
  readonly learnersWatch: boolean;
  /** A published video lesson: once its video is removed, Save changes needs another video, or Move to drafts. */
  readonly needsAnother: boolean;
  /** The lesson has an uploaded video, live or on its way: uploading, processing or stopped (the mock, frame 1). */
  readonly has: boolean;
  /**
   * The tab of the text or code the lesson is saved with, where a click switches nothing (the main session's ruling of
   * 8 Dec): text for a text lesson, code for a code tutorial; null for a video lesson or one never saved.
   */
  readonly ownTab: "text" | "code" | null;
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
  switchConfirm: "Switch",
});

/** The tabs of another source: a click on one asks first on a lesson with an uploaded video. */
type SwitchTab = Exclude<VideoTab, "upload" | "edit">;
const SWITCH_TITLES: Readonly<Record<SwitchTab, string>> = Object.freeze({
  youtube: "Switch to a YouTube link?",
  ai: "Switch to an AI video?",
  text: "Switch to a text lesson?",
  code: "Switch to a code tutorial?",
});

// With lecture video off, or in a course that takes no uploads, the wizard knows of no uploaded video.
const NO_VIDEO: UploadedVideo = Object.freeze({ ready: false, learnersWatch: false, needsAnother: false, has: false, ownTab: null });

/** The tab of the text or code a lesson is saved with; null for a video lesson (no format is one) or one never saved. */
function ownTabOf(saved: UploadedVideoInput["saved"]): UploadedVideo["ownTab"] {
  if (saved?.format === "reading") return "text";
  return saved?.format === "code-tutorial" ? "code" : null;
}

/** The lesson's uploaded video as the Upload video tab knows it: what Remove, its box and its card go by. */
export function uploadedVideoOf(input: UploadedVideoInput): UploadedVideo {
  const { saved, coursePublished, uploadOn, allowUploads, lesson, renderSince, now } = input;
  if (!uploadOn || !allowUploads) return NO_VIDEO;
  // uploadUnderWay's own rule: this tab's refused or canceled upload draws only its end card, or nothing, and the
  // video is the answer beneath it.
  const entries = input.entries.filter((entry) => entry.state !== "refused" && entry.state !== "canceled");
  // The tab's own state (a card, a pick preparing, a save) hides no video, so the frame is read without it.
  const shown = { allowUploads, savedLesson: saved !== null, entries, lesson, renderSince };
  const { kind } = uploadTabFrame({ ...shown, card: null, preparing: false, saving: false });
  const live = lesson?.status?.live ?? null;
  // A lesson with no format is a video lesson.
  const videoLesson = saved !== null && saved.format !== "reading" && saved.format !== "code-tutorial";
  const published = saved !== null && saved.published !== false;
  const lessonLive = saved !== null && isLessonLive(saved, now);
  return {
    ready: kind === "ready" || kind === "versionMaking" || kind === "versionFailed",
    learnersWatch: videoLesson && lessonLive && coursePublished && live !== null && live.status === "ready",
    needsAnother: videoLesson && published,
    // Live, or on its way: U2 or U4, U6 d or e, the tutor's own take from the recorder's tab, and (the main session's
    // ruling of 8 Dec) any pending upload still taking parts, whoever sends it.
    has: live !== null || kind === "stopped" || uploadUnderWay(shown) || pendingTakingParts(lesson?.status ?? null),
    ownTab: ownTabOf(saved),
  };
}

/**
 * The removal that still stands. A chosen Remove is for the video U5's box shows (U5, or E3 and E4's Failed for the
 * same video, plan task E2e): once the tab would no longer draw that box (another video is on its way, or the video
 * has gone), it lapses, so a save doesn't remove a video the wizard has seen turn up since. Two cases are left
 * (plan task 3.2d4's decision 11, Later): the answer comes from the last status read that answered, whatever its
 * age, so a video that read hasn't shown is still removed; and the mark keeps nothing of the video it was chosen
 * for, so it stands for one that took its place between two reads. A switch stands whatever the tab would draw.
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

/**
 * The switch's box (the mock's frame 1), in the primary style: Remove's message, never the published line, as a
 * switch brings its own content and Save changes refuses an empty tab with its own message.
 */
function switchQuestion(tab: SwitchTab, { learnersWatch }: Pick<UploadedVideo, "learnersWatch">): RemovalQuestion {
  return { title: SWITCH_TITLES[tab], message: messageOf(learnersWatch), confirm: REMOVAL_WORDS.switchConfirm, cancel: REMOVAL_WORDS.keep, danger: false };
}

/** What a click on a step-2 tab does. */
export type TabPick =
  /** Open the tab; nothing else. */
  | { readonly kind: "open" }
  /** Upload video or Record after a switch: the switch is undone, and a paused upload carries on. */
  | { readonly kind: "undo" }
  /** Another source's tab on a lesson with an uploaded video: ask first. */
  | { readonly kind: "ask"; readonly question: RemovalQuestion };

const OPEN: TabPick = Object.freeze({ kind: "open" });
const UNDO: TabPick = Object.freeze({ kind: "undo" });

/**
 * What a click on a tab does. Upload video and Record never ask, as they replace each other; coming back to either
 * undoes a switch, never a Remove. Another source's tab asks once, on a lesson with an uploaded video and no removal
 * marked, but a text or code lesson's own tab switches nothing, so it never asks.
 */
export function tabPick(tab: VideoTab, removal: VideoRemoval | null, video: Pick<UploadedVideo, "has" | "learnersWatch" | "ownTab">): TabPick {
  if (tab === "upload" || tab === "edit") return removal === "switch" ? UNDO : OPEN;
  return removal === null && video.has && tab !== video.ownTab ? { kind: "ask", question: switchQuestion(tab, video) } : OPEN;
}

/**
 * The upload a save that removed the video leaves behind, for the provider to discard: this tab's newest upload for
 * the lesson while it is still sending or stopped (a switch paused it, or it stopped on its own); null otherwise.
 */
export function unfinishedUpload(entries: readonly UploadEntry[]): string | null {
  const newest = newestUpload(entries);
  return newest !== null && (newest.state === "sending" || newest.state === "stopped") ? newest.assetId : null;
}
