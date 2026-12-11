// What the lesson wizard's Record tab shows with lecture video on (plan task 3.3b): one frame, picked in a fixed order
// from the course, the card a failed draft save left and the lesson's status as the uploads provider last read it.
// The take uploads from the recorder's own tab, so this tab holds no entry for it: the status read, which the wizard
// asks for while step 2 or 5 shows, is all it has (the recorder's channel stays Later). R2's box follows the very rule
// the publish row counts a take by, recordingOnItsWay, called and never copied, so the tab and the row can't disagree.
// Whatever has no approved frame on this tab leaves the launcher: another tutor's unfinished take (C-R8), an expired
// take, any file, and a failed, rejected or quarantined recording (Later 3.3-L6). Beside the frame: the share of the
// take the server holds, for R2's bar, and the card the opener's draft save leaves. Jest renders no page, so the
// rules live here. Since the owner's ask of 10 Dec (a trim for recorded video), a ready recording is the Upload tab's
// box for a ready live video, by that tab's own rule (liveVideoFrame), as frames E3 and C1 b draw it on this tab.
import type { LessonSaveOutcome } from "@/lib/courses/course-save";
import type { LessonEntry } from "@/lib/uploads/types";
import { liveVideoFrame, recordingOnItsWay, type LiveVideoFrame, type ProcessingStep } from "@/lib/uploads/upload-tab-frame";
import { uploadedPercent } from "@/lib/uploads/upload-words";

/** What a draft save that failed as the recorder opened leaves for the tab's card: stale when the course changed in another tab. */
export type RecordCard = { readonly stale: boolean };

export type RecordTabFrame =
  /** Nothing of the lesson's to draw here, so RecordStudio draws its launcher. */
  | { readonly kind: "launcher" }
  /** C-R17: the course is an unsaved AI draft, so the recorder is off. */
  | { readonly kind: "off" }
  /** U6 j on the Record tab, or its variant when stale (C-R11). */
  | { readonly kind: "card"; readonly stale: boolean }
  /** R2's box: the tutor's own take, still uploading from the recorder's tab, with what the server holds of it. */
  | { readonly kind: "take"; readonly createdAt: string; readonly sizeBytes: number | null; readonly uploadedBytes: number }
  /**
   * R3's box, U4 for a recording. canRemove shows Remove: only for the recording's owner, as the DELETE answers anyone
   * else's upload as missing (C23). replacing: a ready live video stays the lesson's until this one is ready.
   */
  | {
      readonly kind: "processing";
      readonly step: ProcessingStep;
      readonly assetId: string;
      readonly createdAt: string;
      readonly sizeBytes: number | null;
      readonly canRemove: boolean;
      readonly replacing: boolean;
    }
  /**
   * U5 for a recording (C-R10), or its box while a new version is made (E3) or after one failed (E4): the Upload tab's
   * box for a ready live video, with the video's id for Edit video and whether this person may edit it.
   */
  | LiveVideoFrame;

export type RecordFrameInput = {
  readonly allowUploads: boolean;
  /** Whether the lesson exists: saved before the wizard opened, or by the wizard itself. */
  readonly savedLesson: boolean;
  /** What the opener's last draft save left, or null. */
  readonly card: RecordCard | null;
  readonly lesson: LessonEntry | null;
  /** When the render the wizard asked for was asked for, while the provider follows it (renderSinceOf), as the Upload tab's frame takes it; null for none. */
  readonly renderSince: number | null;
};

const LAUNCHER: RecordTabFrame = Object.freeze({ kind: "launcher" });
const OFF: RecordTabFrame = Object.freeze({ kind: "off" });

/** The tab's frame: off, the card, R2's box, R3's box, the ready recording, and the launcher for anything else. */
export function recordTabFrame({ allowUploads, savedLesson, card, lesson, renderSince }: RecordFrameInput): RecordTabFrame {
  if (!allowUploads) return OFF;
  // Only while the lesson is still unsaved. Once a pick on the Upload tab or a full save has made it, the card's Try
  // again would do nothing, as the opener saves a draft for a never-saved lesson only, so the status decides instead.
  if (card !== null && !savedLesson) return { kind: "card", stale: card.stale };
  // The store clears the status on a 404 (uploads-store.ts, read), so the publish row, which has no missing test, finds
  // no take there either. Missing wins over any status beside it all the same.
  const status = lesson === null || lesson.missing ? null : lesson.status;
  const pending = status?.pending ?? null;
  const live = status?.live ?? null;
  if (pending !== null && recordingOnItsWay(status)) {
    return { kind: "take", createdAt: pending.createdAt, sizeBytes: pending.sizeBytes, uploadedBytes: pending.uploadedBytes };
  }
  if (pending !== null && pending.source === "recording" && (pending.status === "uploaded" || pending.status === "processing")) {
    return {
      kind: "processing", step: pending.status, assetId: pending.assetId, createdAt: pending.createdAt, sizeBytes: pending.sizeBytes,
      canRemove: pending.mine, replacing: live !== null && live.status === "ready",
    };
  }
  // The Upload tab's own rule for the box, called and never copied (Q6): E3, E4's Failed, or U5 with E4's Done.
  if (pending === null && live !== null && live.source === "recording" && live.status === "ready") return liveVideoFrame(live, lesson, renderSince);
  return LAUNCHER;
}

/**
 * The share of the take the server holds, in whole percent, for R2's bar. None while the read has no size to divide
 * by: the status sends the size apart from what is held, as null until it is known. Floored as the Upload tab's bar
 * is, and never past 100, so the bar can't run ahead of what the server recorded.
 */
export function takePercent(sizeBytes: number | null, uploadedBytes: number): number | null {
  if (sizeBytes === null || sizeBytes <= 0) return null;
  return Math.min(100, uploadedPercent({ sizeBytes, uploadedBytes }));
}

/** What the opener's draft save leaves for the card: nothing once it saved, else U6 j's card, stale for a course changed in another tab. */
export function recordCardOf(outcome: LessonSaveOutcome): RecordCard | null {
  return outcome === "saved" ? null : { stale: outcome === "stale" };
}
