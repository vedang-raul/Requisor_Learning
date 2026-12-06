// What "Use this take for the lesson" does (plan task 3.3a, decision 7): U6 m's question for a lesson that already
// has a video, then the start, from the recorder tab's own uploads provider (S1), as a recording, then the create's
// answer mapped to what the recorder draws: R2's conflict card for another upload that waits, U6 f's lines at the
// limit of 3, or the red line. Nothing starts after a "Keep the current video", and a recorder closed meanwhile is
// told nothing. Each step is handed in, so the recorder keeps its state, and this module names neither a page nor
// the uploader, as chooseVideo does for a file (choose-video.ts).
import { isUuid } from "@/lib/media/keys";
import type { CreateRefusal, StartJob, StartResult } from "@/lib/uploads/types";
import { openUploadsLines } from "@/lib/uploads/upload-words";
import { containerOf } from "@/lib/uploads/video-file";

/** The take the recorder made at Stop: its file and its length on the recorder's clock. */
export type Take = { readonly file: File; readonly seconds: number };

/** The recorder's part in a press. */
export type TakeDeps = {
  /** The lesson the recorder's link names. */
  readonly lessonId: string;
  /** U6 m's question, for a lesson that already has a video; true to replace it. Null once a card has asked. */
  readonly askReplace: (() => Promise<boolean>) | null;
  /** The pending upload this take replaces (S5), or null. */
  readonly replaces: string | null;
  /** Whether the recorder is still open, asked after each wait. */
  readonly isOpen: () => boolean;
  readonly start: (job: StartJob) => Promise<StartResult>;
};

export type TakeOutcome =
  | { readonly kind: "kept" }
  | { readonly kind: "started"; readonly assetId: string }
  /** R2's first card: another upload for the lesson waits, which the card's Use this take replaces. */
  | { readonly kind: "conflict"; readonly otherAssetId: string }
  /** U6 f's lines, at the limit of 3 unfinished uploads. */
  | { readonly kind: "too_many"; readonly lines: readonly string[] }
  /** The red line's refusal; null for a start the provider couldn't make at all. */
  | { readonly kind: "start_failed"; readonly refusal: CreateRefusal | null }
  | { readonly kind: "closed" };

// Frozen, as they are handed out to every caller.
const KEPT: TakeOutcome = Object.freeze({ kind: "kept" });
const CLOSED: TakeOutcome = Object.freeze({ kind: "closed" });
const NOT_STARTED: TakeOutcome = Object.freeze({ kind: "start_failed", refusal: null });

/**
 * A refused create: R2's conflict card for an upload_exists that names the waiting upload by an id of its own the
 * card's Use this take can send, U6 f's lines when the route named the lessons holding the open uploads, else the
 * red line's refusal.
 */
function refusedTake(refusal: CreateRefusal | null): TakeOutcome {
  if (refusal?.code === "upload_exists" && Object.hasOwn(refusal.extra, "assetId")) {
    const { assetId } = refusal.extra;
    if (isUuid(assetId)) return { kind: "conflict", otherAssetId: assetId };
  }
  const lines = refusal?.code === "too_many_uploads" ? openUploadsLines(refusal.extra.lessons) : null;
  return lines === null ? { kind: "start_failed", refusal } : { kind: "too_many", lines };
}

/** A press of Use this take, or a card's button that starts again. */
export async function startTake(take: Take, deps: TakeDeps): Promise<TakeOutcome> {
  // The recorder names every take .mp4 or .webm (video-recorder.tsx's onstop), so this can't miss; if it did, nothing starts.
  const container = containerOf(take.file.name, take.file.type);
  if (container === null) return NOT_STARTED;
  if (deps.askReplace !== null) {
    const replace = await deps.askReplace();
    if (!deps.isOpen()) return CLOSED;
    if (!replace) return KEPT;
  }
  const result = await deps.start({ lessonId: deps.lessonId, file: take.file, container, source: "recording", replaces: deps.replaces });
  // A start that went through runs on in the provider; a closed recorder is told nothing more.
  if (!deps.isOpen()) return CLOSED;
  return result.ok ? { kind: "started", assetId: result.assetId } : refusedTake(result.refusal);
}
