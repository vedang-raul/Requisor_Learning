// What a pick in the Upload video tab does (plan task 3.2b2, decision 3): the browser's checks, then
// the length read, then U6 m's question for a lesson that already has a video, then the draft save
// for a never-saved lesson, then the start. Nothing is saved before the file and its length pass, and
// nothing is saved or started after a "Keep the current video". Each step is handed in, so the wizard
// keeps its state and its own saves, and this module names neither the page nor the uploader. Plan task
// 3.2d2: a create refused because another upload for the lesson waits gives U6 k's conflict, holding the
// chosen file, and its "Replace it with this file" starts that file, replacing the waiting upload.
import type { LessonSaveOutcome } from "@/lib/courses/course-save";
import { isUuid } from "@/lib/media/keys";
import type { Container } from "@/lib/media/types";
import { isIsoTime } from "@/lib/uploads/lesson-status";
import type { CreateRefusal, StartJob, StartResult } from "@/lib/uploads/types";
import { openUploadsLines, startRefusalLine } from "@/lib/uploads/upload-words";
import { containerOf, fileRefusal, lengthRefusal, type FileRefusal, type LectureVideoLimits, type VideoRefusal } from "@/lib/uploads/video-file";

/** A file that passed the checks, with the length it states, as Try again holds it. */
export type ChosenVideo = { readonly file: File; readonly seconds: number | null };

/** The wizard's part in a pick. */
export type ChooseDeps = {
  readonly limits: LectureVideoLimits;
  /** The wizard's lesson id, made once when it opened. */
  readonly lessonId: string;
  readonly readSeconds: (file: File) => Promise<number | null>;
  /** Told the length once the file is to be uploaded, so the wizard can fill the duration. */
  readonly onLength: (seconds: number | null) => void;
  /** Whether the wizard is still open, asked after each wait. */
  readonly isOpen: () => boolean;
  /** U6 m's question, for a lesson that already has a video; true to replace it. */
  readonly askReplace: (() => Promise<boolean>) | null;
  /** The automatic save, for a never-saved lesson only. */
  readonly saveDraft: ((seconds: number | null) => Promise<LessonSaveOutcome>) | null;
  readonly start: (job: StartJob) => Promise<StartResult>;
  /**
   * The pending upload this pick replaces (S4): an end card's ended upload (plan task 3.2d1), the upload a
   * replacement's pick or U6 k's card names (3.2d2), or null for a plain pick.
   */
  readonly replaces: string | null;
};

export type ChooseOutcome =
  | { readonly kind: "refused"; readonly refusal: VideoRefusal }
  | { readonly kind: "kept" }
  | { readonly kind: "draft_failed"; readonly stale: boolean; readonly seconds: number | null }
  | { readonly kind: "too_many"; readonly lines: readonly string[] }
  /** U6 k: another upload for the lesson waits, started at createdAt; the chosen file is held for "Replace it with this file". */
  | { readonly kind: "conflict"; readonly other: { readonly assetId: string; readonly createdAt: string }; readonly chosen: ChosenVideo }
  | { readonly kind: "start_failed"; readonly message: string }
  | { readonly kind: "started"; readonly assetId: string }
  | { readonly kind: "closed" };

// Frozen, as they are handed out to every caller.
const KEPT: ChooseOutcome = Object.freeze({ kind: "kept" });
const CLOSED: ChooseOutcome = Object.freeze({ kind: "closed" });
const NOT_VIDEO: FileRefusal = Object.freeze({ kind: "not_video" });

/** The container the upload names, or why the browser refuses the file. */
function checked(file: File, limits: LectureVideoLimits): { readonly container: Container } | { readonly refusal: FileRefusal } {
  const container = containerOf(file.name, file.type);
  if (container === null) return { refusal: NOT_VIDEO };
  const refusal = fileRefusal(file, limits);
  return refusal === null ? { container } : { refusal };
}

/**
 * A refused create: U6 k for an upload_exists that names the waiting upload's id and start (decision 7), U6 f's
 * lines when the route named the lessons holding the open uploads, else the red line's words.
 */
function refusedStart(refusal: CreateRefusal | null, chosen: ChosenVideo): ChooseOutcome {
  if (refusal?.code === "upload_exists") {
    const { assetId, createdAt } = refusal.extra;
    if (isUuid(assetId) && isIsoTime(createdAt)) return { kind: "conflict", other: { assetId, createdAt }, chosen };
  }
  const lines = refusal?.code === "too_many_uploads" ? openUploadsLines(refusal.extra.lessons) : null;
  return lines === null ? { kind: "start_failed", message: startRefusalLine(refusal) } : { kind: "too_many", lines };
}

/** The draft save a never-saved lesson needs, then the start, replacing only the upload the wizard names. */
async function saveAndStart(chosen: ChosenVideo, container: Container, deps: ChooseDeps): Promise<ChooseOutcome> {
  const { file, seconds } = chosen;
  if (deps.saveDraft !== null) {
    const saved = await deps.saveDraft(seconds);
    if (!deps.isOpen()) return CLOSED;
    if (saved !== "saved") return { kind: "draft_failed", stale: saved === "stale", seconds };
  }
  const result = await deps.start({ lessonId: deps.lessonId, file, container, source: "file", replaces: deps.replaces });
  // A start that went through runs on in the provider; a closed wizard is told nothing more.
  if (!deps.isOpen()) return CLOSED;
  return result.ok ? { kind: "started", assetId: result.assetId } : refusedStart(result.refusal, chosen);
}

/** A file the tutor picked or dropped. */
export async function chooseVideo(file: File, deps: ChooseDeps): Promise<ChooseOutcome> {
  const check = checked(file, deps.limits);
  if ("refusal" in check) return { kind: "refused", refusal: check.refusal };
  const seconds = await deps.readSeconds(file);
  if (!deps.isOpen()) return CLOSED;
  const tooLong = lengthRefusal(seconds, deps.limits);
  if (tooLong !== null) return { kind: "refused", refusal: tooLong };
  if (deps.askReplace !== null) {
    const replace = await deps.askReplace();
    if (!deps.isOpen()) return CLOSED;
    if (!replace) return KEPT;
  }
  deps.onLength(seconds);
  return saveAndStart({ file, seconds }, check.container, deps);
}

/** U6 j's Try again: the file and length a failed draft save left, with no second read and no second question. */
export async function retryChosen(chosen: ChosenVideo, deps: ChooseDeps): Promise<ChooseOutcome> {
  const check = checked(chosen.file, deps.limits);
  if ("refusal" in check) return { kind: "refused", refusal: check.refusal };
  return saveAndStart(chosen, check.container, deps);
}

/** U6 k's "Replace it with this file": the file the card holds, replacing the upload that waits, with no length read and no U6 m (k asked). */
export async function replaceOther(chosen: ChosenVideo, otherAssetId: string, deps: ChooseDeps): Promise<ChooseOutcome> {
  return retryChosen(chosen, { ...deps, replaces: otherAssetId });
}
