// What "Use this take for the lesson" does (plan task 3.3a, decision 7): U6 m's question for a lesson that already
// has a video, then the start, from the recorder tab's own uploads provider (S1), as a recording, then the create's
// answer mapped to what the recorder draws: R2's conflict card for another upload that waits, U6 f's lines at the
// limit of 3, or the red line. Nothing starts after a "Keep the current video", and a recorder closed meanwhile is
// told nothing. Each step is handed in, so the recorder keeps its state, and this module names neither a page nor
// the uploader, as chooseVideo does for a file (choose-video.ts). 3.3c checks the take against the caps first, as the
// Upload tab checks a file, so a take over one is told U6 c's or U6 b's lines before U6 m asks anything (C-R15).
// The TK design's T11 puts the take's trim on the start, read at the press; a trim never lets an over-cap take through,
// as the whole take is uploaded and must be within the cap (D7).
import { isUuid } from "@/lib/media/keys";
import type { TakeTrim } from "@/lib/media/take-trim";
import type { CreateRefusal, StartJob, StartResult } from "@/lib/uploads/types";
import { openUploadsLines, tooBigLines, tooLongLines } from "@/lib/uploads/upload-words";
import { containerOf, fileRefusal, lengthRefusal, type LectureVideoLimits } from "@/lib/uploads/video-file";

/** The take the recorder made at Stop: its file and its length on the recorder's clock. */
export type Take = { readonly file: File; readonly seconds: number };

/** The recorder's part in a press. */
export type TakeDeps = {
  /** The lesson the recorder's link names. */
  readonly lessonId: string;
  /** The caps the server set, which the recorder's page hands it with lecture video on. */
  readonly limits: LectureVideoLimits;
  /** U6 m's question, for a lesson that already has a video; true to replace it. Null once a card has asked. */
  readonly askReplace: (() => Promise<boolean>) | null;
  /** The pending upload this take replaces (S5), or null. */
  readonly replaces: string | null;
  /** The take's trim from R1, read at the press, or null for a take not trimmed: only a set trim goes on the start. */
  readonly trim: TakeTrim | null;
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
  /** U6 c's lines for a take over the size cap, else U6 b's for one over the length cap (C-R15); nothing started. */
  | { readonly kind: "over_cap"; readonly lines: readonly string[] }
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

/**
 * A take over a cap, by the Upload tab's checks (video-file.ts), the size first: U6 c's lines, else U6 b's from the
 * length on the recorder's clock. An empty take, which onstop never makes, starts nothing. Null for a take within both.
 */
function overCap(take: Take, limits: LectureVideoLimits): TakeOutcome | null {
  const file = fileRefusal(take.file, limits);
  if (file !== null) return file.kind === "too_big" ? { kind: "over_cap", lines: tooBigLines(file.sizeBytes, limits) } : NOT_STARTED;
  const length = lengthRefusal(take.seconds, limits);
  return length === null ? null : { kind: "over_cap", lines: tooLongLines(length.seconds, limits) };
}

/**
 * Whether the press refuses the take by the caps before it asks or starts anything: over the size cap or the length
 * cap (C-R15), or an empty take, which onstop never makes. R1 opens no trim for such a take (take-trim-state.ts), as a
 * trim can't rescue it: the whole take uploads and must be within the caps (D7).
 */
export const takeOverCap = (take: Take, limits: LectureVideoLimits): boolean => overCap(take, limits) !== null;

/** A press of Use this take, or a card's button that starts again. */
export async function startTake(take: Take, deps: TakeDeps): Promise<TakeOutcome> {
  // The recorder names every take .mp4 or .webm (video-recorder.tsx's onstop), so this can't miss; if it did, nothing starts.
  const container = containerOf(take.file.name, take.file.type);
  if (container === null) return NOT_STARTED;
  const capped = overCap(take, deps.limits);
  if (capped !== null) return capped;
  if (deps.askReplace !== null) {
    const replace = await deps.askReplace();
    if (!deps.isOpen()) return CLOSED;
    if (!replace) return KEPT;
  }
  const job: StartJob = { lessonId: deps.lessonId, file: take.file, container, source: "recording", replaces: deps.replaces };
  const result = await deps.start(deps.trim === null ? job : { ...job, trim: deps.trim });
  // A start that went through runs on in the provider; a closed recorder is told nothing more.
  if (!deps.isOpen()) return CLOSED;
  return result.ok ? { kind: "started", assetId: result.assetId } : refusedTake(result.refusal);
}
