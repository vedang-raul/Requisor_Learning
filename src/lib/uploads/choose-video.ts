// What a pick in the Upload video tab does (plan task 3.2b2, decision 3): the browser's checks, then
// the length read, then U6 m's question for a lesson that already has a video, then the draft save
// for a never-saved lesson, then the start. Nothing is saved before the file and its length pass, and
// nothing is saved or started after a "Keep the current video". Each step is handed in, so the wizard
// keeps its state and its own saves, and this module names neither the page nor the uploader.
import type { LessonSaveOutcome } from "@/lib/courses/course-save";
import type { Container } from "@/lib/media/types";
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
};

export type ChooseOutcome =
  | { readonly kind: "refused"; readonly refusal: VideoRefusal }
  | { readonly kind: "kept" }
  | { readonly kind: "draft_failed"; readonly stale: boolean; readonly seconds: number | null }
  | { readonly kind: "too_many"; readonly lines: readonly string[] }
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

/** A refused create: U6 f's lines when the route named the lessons holding the open uploads, else the red line's words. */
function refusedStart(refusal: CreateRefusal | null): ChooseOutcome {
  const lines = refusal?.code === "too_many_uploads" ? openUploadsLines(refusal.extra.lessons) : null;
  return lines === null ? { kind: "start_failed", message: startRefusalLine(refusal) } : { kind: "too_many", lines };
}

/** The draft save a never-saved lesson needs, then the start. replaces stays null until 3.2d's Replace. */
async function saveAndStart({ file, seconds }: ChosenVideo, container: Container, deps: ChooseDeps): Promise<ChooseOutcome> {
  if (deps.saveDraft !== null) {
    const saved = await deps.saveDraft(seconds);
    if (!deps.isOpen()) return CLOSED;
    if (saved !== "saved") return { kind: "draft_failed", stale: saved === "stale", seconds };
  }
  const result = await deps.start({ lessonId: deps.lessonId, file, container, source: "file", replaces: null });
  // A start that went through runs on in the provider; a closed wizard is told nothing more.
  if (!deps.isOpen()) return CLOSED;
  return result.ok ? { kind: "started", assetId: result.assetId } : refusedStart(result.refusal);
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
