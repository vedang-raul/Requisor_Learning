// What the Upload video tab shows (plan task 3.2b2, decision 6), picked in a fixed order from the
// tab's own state, this tab's uploads for the wizard's lesson and the lesson's status as the uploads
// provider last read it. Beside it: the tab a reopened lesson follows, the duration filled from the
// video, U4's steps, whether a lesson already has a video for U6 m to ask about, and whether a first
// video is on its way for U7's publish row (plan task 3.2c). Jest renders no page, so the rules live
// here. 3.2d's states (stopped, failed, rejected, started elsewhere) fall through to U1 until 3.2d
// draws them.
import type { ChooseOutcome } from "@/lib/uploads/choose-video";
import type { LessonEntry, LessonStatus, UploadEntry, UploadsState } from "@/lib/uploads/types";
import { PROCESSING_FRAME } from "@/lib/uploads/upload-words";
import type { Lesson } from "@/lib/types";
import { isPlaceholder } from "@/lib/utils";

/** The pick outcomes the tab draws as cards: U6 a, b and c, U6 j and its variant, and U6 f. */
export type UploadCard = Extract<ChooseOutcome, { readonly kind: "refused" | "draft_failed" | "too_many" }>;

export type ProcessingStep = "uploaded" | "processing";

export type UploadTabFrame =
  /** U6 i: the course is an unsaved AI draft, so uploads are off. */
  | { readonly kind: "off" }
  /** U6 a, b, c or j, whose picks wait as U1's do. */
  | { readonly kind: "card"; readonly card: Exclude<UploadCard, { readonly kind: "too_many" }>; readonly waiting: boolean }
  /** U1, waiting while nothing should start, with U6 f's lines above the drop zone after a too_many refusal. */
  | { readonly kind: "choose"; readonly waiting: boolean; readonly openUploads: readonly string[] | null }
  /** U2. */
  | { readonly kind: "uploading"; readonly upload: UploadEntry }
  /** U4; startedAt is when this tab's upload of the video finished, null for one it didn't send. */
  | {
      readonly kind: "processing";
      readonly step: ProcessingStep;
      readonly fileName: string | null;
      readonly sizeBytes: number | null;
      readonly startedAt: number | null;
    }
  /** U5. */
  | { readonly kind: "ready"; readonly fileName: string | null; readonly durationMs: number | null };

export type FrameInput = {
  readonly allowUploads: boolean;
  readonly card: UploadCard | null;
  /** From a pick until its start answers. */
  readonly preparing: boolean;
  /** The page is saving, so a pick mustn't start a draft save beside it. */
  readonly saving: boolean;
  /** Whether the lesson exists: saved before the wizard opened, or by the wizard itself. */
  readonly savedLesson: boolean;
  /** This tab's uploads for the wizard's lesson. */
  readonly entries: readonly UploadEntry[];
  readonly lesson: LessonEntry | null;
};

const OFF: UploadTabFrame = Object.freeze({ kind: "off" });

/** The upload started last, or null; the first of a tie. */
export const newestUpload = (entries: readonly UploadEntry[]): UploadEntry | null =>
  entries.reduce<UploadEntry | null>((newest, entry) => (newest === null || entry.startedAt > newest.startedAt ? entry : newest), null);

/** Whether a read sent at or after the moment answered: 3.2a's rule for a read that has seen an upload's end. */
const readSince = (lesson: LessonEntry | null, at: number | null): boolean =>
  lesson !== null && lesson.sentAt !== null && at !== null && lesson.sentAt >= at;

/** The tab's frame, in decision 6's order. */
export function uploadTabFrame({ allowUploads, card, preparing, saving, savedLesson, entries, lesson }: FrameInput): UploadTabFrame {
  if (!allowUploads) return OFF;
  // A saved lesson waits for its first status read, so a drop can't slip past a video it hasn't shown yet.
  const unread = savedLesson && (lesson === null || lesson.sentAt === null);
  // A pick waits, on U1 and on a card's buttons alike, while the tab prepares one or the page saves, so it
  // can't send a draft beside another save from this tab, and on a saved lesson while its first read is out.
  const waiting = preparing || saving || unread;
  if (card !== null) {
    return card.kind === "too_many" ? { kind: "choose", waiting, openUploads: card.lines } : { kind: "card", card, waiting };
  }
  const sending = newestUpload(entries.filter((entry) => entry.state === "sending"));
  if (sending !== null) return { kind: "uploading", upload: sending };
  const finished = newestUpload(entries.filter((entry) => entry.state === "uploaded" && !readSince(lesson, entry.uploadedAt)));
  if (finished !== null) {
    return { kind: "processing", step: "uploaded", fileName: finished.fileName, sizeBytes: finished.sizeBytes, startedAt: finished.uploadedAt };
  }
  if (unread) return { kind: "choose", waiting: true, openUploads: null };
  const pending = lesson?.status?.pending ?? null;
  if (pending !== null && (pending.status === "uploaded" || pending.status === "processing")) {
    const mine = entries.find((entry) => entry.assetId === pending.assetId);
    return { kind: "processing", step: pending.status, fileName: pending.fileName, sizeBytes: pending.sizeBytes, startedAt: mine?.uploadedAt ?? null };
  }
  const live = lesson?.status?.live ?? null;
  if (live !== null && live.status === "ready" && pending === null) return { kind: "ready", fileName: live.fileName, durationMs: live.durationMs };
  return { kind: "choose", waiting, openUploads: null };
}

/**
 * Whether a video is on its way, for U7's publish row: the tab would show U2 or U4. The tab's own state
 * (a card, a pick preparing, a save) hides no upload, so the frame is read without it.
 */
export function uploadUnderWay(input: Pick<FrameInput, "allowUploads" | "savedLesson" | "entries" | "lesson">): boolean {
  const { kind } = uploadTabFrame({ ...input, card: null, preparing: false, saving: false });
  return kind === "uploading" || kind === "processing";
}

export type StepState = "done" | "active" | "todo";

/** U4's steps, each with its state; the short "uploaded" state is still checking the file. */
export function processingSteps(step: ProcessingStep): readonly { readonly label: string; readonly state: StepState }[] {
  const current = step === "uploaded" ? 1 : 2;
  return PROCESSING_FRAME.steps.map((label, index) => ({ label, state: index < current ? "done" : index === current ? "active" : "todo" }));
}

const isVideoFormat = (format: Lesson["format"]): boolean => format !== "reading" && format !== "code-tutorial";

/**
 * The step-2 tab a reopened lesson follows: Upload for a file or for this tab's upload still sending,
 * Record for a recording. The pending upload beats the live video, and either beats this tab's
 * finished upload. A text or code lesson follows too, as its saves keep its text until its upload is
 * ready (3.2c); no source keeps today's tab.
 */
export function videoTabFor(entry: UploadEntry | null, status: LessonStatus | null): "upload" | "edit" | null {
  if (entry !== null && entry.state === "sending") return "upload";
  const source = status?.pending?.source ?? status?.live?.source ?? entry?.source ?? null;
  return source === "file" ? "upload" : source === "recording" ? "edit" : null;
}

/** The duration field filled from the video: the nearest minute, 1 to 1440, unless the tutor typed one or the length is unknown. */
export function filledDuration(text: string, touched: boolean, seconds: number | null): string {
  if (touched || seconds === null || !Number.isFinite(seconds)) return text;
  return String(Math.min(1440, Math.max(1, Math.round(seconds / 60))));
}

/** The card a pick's outcome leaves, or null for one the tab draws otherwise. */
export function cardOf(outcome: ChooseOutcome): UploadCard | null {
  return outcome.kind === "refused" || outcome.kind === "draft_failed" || outcome.kind === "too_many" ? outcome : null;
}

/** What the provider knows of the lesson, read by own key only, so an id such as "constructor" finds nothing. */
export const lessonEntryOf = (state: UploadsState, lessonId: string): LessonEntry | null =>
  (Object.hasOwn(state.lessons, lessonId) ? state.lessons[lessonId] : null);

/** This tab's uploads for the lesson. */
export const uploadsOf = (state: UploadsState, lessonId: string): readonly UploadEntry[] =>
  Object.values(state.uploads).filter((upload) => upload.lessonId === lessonId);

/**
 * Whether a pick would replace a video, so U6 m asks first: a saved video lesson with a YouTube link
 * (learners see none on a text or code lesson), or any live video or pending upload the status shows.
 * A never-saved lesson never asks.
 */
export function lessonHasVideo(saved: Pick<Lesson, "format" | "youtubeId"> | null, status: LessonStatus | null): boolean {
  if (saved === null) return false;
  if (isVideoFormat(saved.format) && !isPlaceholder(saved.youtubeId)) return true;
  return (status?.live ?? null) !== null || (status?.pending ?? null) !== null;
}
