// What the Upload video tab shows (plan task 3.2b2, decision 6), picked in a fixed order from the
// tab's own state, this tab's uploads for the wizard's lesson and the lesson's status as the uploads
// provider last read it. Beside it: the tab a reopened lesson follows, the duration filled from the
// video, U4's steps, whether a lesson already has a video for U6 m to ask about, and whether a first
// video is on its way for U7's publish row (plan task 3.2c). Jest renders no page, so the rules live
// here. 3.2d1 draws this tab's stopped upload (U6 d, U6 e) and how a refused one ended (U6 h, U6 l and
// the composed cards), and names the upload an end card's pick replaces. 3.2d2 draws a failed video (U6 g),
// one found too long while processing (U6 b), a Try again's render until a read since (U4) and U6 k's card,
// says who may Remove an upload in U4 (C23), and asks U6 m only when learners would switch (S1). A pending
// upload still taking parts falls through to U1 until 3.2d3 draws it. 3.3a counts the tutor's own take uploading
// from the recorder tab as on its way for the publish row, though this tab still draws U1 for it, and splits
// lessonHasVideo into its saved and status halves for the recorder. 3.2d4: a stop a switch paused draws nothing of its
// own, as the wizard carries it on before the tab shows again, and pendingTakingParts says whether the lesson's
// pending upload is still taking parts, whoever sends it. E2e draws a ready video's box while a new version of it is
// made (E3) and after one failed or went live (E4), and bridges an ask from this tab until a read since.
import type { AssetStatus } from "@/lib/media/types";
import type { ChooseOutcome } from "@/lib/uploads/choose-video";
import type { LessonEntry, LessonStatus, LiveVideo, PendingUpload, UploadEntry, UploadFailure, UploadsState } from "@/lib/uploads/types";
import { PROCESSING_FRAME, uploadedPercent } from "@/lib/uploads/upload-words";
import { versionBeingMade } from "@/lib/uploads/uploads-store";
import type { Lesson } from "@/lib/types";
import { isPlaceholder } from "@/lib/utils";

/** The pick outcomes the tab draws as cards: U6 a, b and c, U6 j and its variant, U6 f, and U6 k (3.2d2). */
export type UploadCard = Extract<ChooseOutcome, { readonly kind: "refused" | "draft_failed" | "too_many" | "conflict" }>;

export type ProcessingStep = "uploaded" | "processing";

/** How this tab's refused upload ended, by the card it shows: U6 l, U6 h, then the composed cards C3, C7, C4, C5 and C6. */
export type UploadEnd = "replaced" | "wrong_file" | "rejected" | "expired" | "gone" | "not_allowed" | "other";

/** E4's Done: the live video's length now, and before its new version went live, as this tab's provider saw the switch. */
export type VersionDone = { readonly afterMs: number; readonly beforeMs: number };

/**
 * What a ready live video's box always carries: the video's id, for Edit video and Try again, its name and length, and
 * whether this person may edit it; and editWaits, only while Edit video waits for a trimmed take's full-length copy
 * (the TK design's T13).
 */
type LiveBox = {
  readonly assetId: string;
  readonly fileName: string | null;
  readonly durationMs: number | null;
  readonly canEdit: boolean;
  readonly editWaits?: true;
};

export type UploadTabFrame =
  /** U6 i: the course is an unsaved AI draft, so uploads are off. */
  | { readonly kind: "off" }
  /** U6 a, b, c, j or k, whose picks wait as U1's do. */
  | { readonly kind: "card"; readonly card: Exclude<UploadCard, { readonly kind: "too_many" }>; readonly waiting: boolean }
  /** U1, waiting while nothing should start, with U6 f's lines above the drop zone after a too_many refusal. */
  | { readonly kind: "choose"; readonly waiting: boolean; readonly openUploads: readonly string[] | null }
  /** U2. */
  | { readonly kind: "uploading"; readonly upload: UploadEntry }
  /**
   * U4; startedAt is when Try again's render was asked for while the provider follows it, else when this tab's
   * upload of the video finished, and null for one it didn't send. sent: this tab's upload of it finished, so the
   * length the wizard holds is that file's; a render followed for a video sent elsewhere knows none. canRemove shows
   * Remove: only for the upload's owner, or the tab that sent it, as the DELETE answers anyone else's upload as
   * missing (C23). replacing: a ready live video stays the lesson's until this one is ready (U5b's case).
   */
  | {
      readonly kind: "processing";
      readonly step: ProcessingStep;
      readonly assetId: string;
      readonly fileName: string | null;
      readonly sizeBytes: number | null;
      readonly startedAt: number | null;
      readonly sent: boolean;
      readonly canRemove: boolean;
      readonly replacing: boolean;
    }
  /** U6 g: the lesson's pending upload failed to process. */
  | { readonly kind: "failed"; readonly assetId: string; readonly fileName: string | null; readonly sizeBytes: number | null }
  /** U6 b after processing: the pending upload was found longer than the cap while it processed. */
  | { readonly kind: "tooLong"; readonly assetId: string; readonly fileName: string | null }
  /** U5. done is E4's Done, only after a switch this tab's provider saw to a shorter version. */
  | (LiveBox & { readonly kind: "ready"; readonly done: VersionDone | null })
  /**
   * E3: a new version of the ready video is being made. keptMs is the length it will have, null until a read sent
   * since it was asked for shows it. startedAt is when it was asked for: this tab's own request while the provider
   * follows it, else the read's createdAt, and null when that doesn't parse.
   */
  | (LiveBox & { readonly kind: "versionMaking"; readonly keptMs: number | null; readonly startedAt: number | null })
  /** E4's Failed: the newest version couldn't be made. Only for someone who may edit, who alone can try again. */
  | (LiveBox & { readonly kind: "versionFailed" })
  /**
   * U6 d, or U6 e for a sign-out: this tab's upload stopped, with server set for a server's stop (C1's
   * line). percent is what the server holds, the done parts' share, which is where Retry carries on from.
   */
  | {
      readonly kind: "stopped";
      readonly assetId: string;
      readonly fileName: string;
      readonly sizeBytes: number;
      readonly why: "network" | "signed_out";
      readonly server: boolean;
      readonly percent: number;
    }
  /** An end card: how this tab's upload ended refused. Its picks wait as U1's do. */
  | { readonly kind: "ended"; readonly assetId: string; readonly fileName: string; readonly end: UploadEnd; readonly waiting: boolean };

/** The box of a ready live video: U5, E3 or E4's Failed, as this tab and the Record tab's ready recording draw it. */
export type LiveVideoFrame = Extract<UploadTabFrame, { readonly kind: "ready" | "versionMaking" | "versionFailed" }>;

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
  /**
   * When the render this tab asked for was asked for, while the provider follows it (renderSinceOf): Try again's for
   * the lesson's pending upload, or with none pending a new version of its live video; null for none.
   */
  readonly renderSince: number | null;
};

const OFF: UploadTabFrame = Object.freeze({ kind: "off" });
// The pending statuses of an upload still taking parts.
const UNFINISHED: ReadonlySet<AssetStatus> = new Set<AssetStatus>(["awaiting_upload", "uploading"]);

/** The upload started last, or null; the first of a tie. */
export const newestUpload = (entries: readonly UploadEntry[]): UploadEntry | null =>
  entries.reduce<UploadEntry | null>((newest, entry) => (newest === null || entry.startedAt > newest.startedAt ? entry : newest), null);

/** Whether a read sent at or after the moment answered: 3.2a's rule for a read that has seen an upload's end. */
const readSince = (lesson: LessonEntry | null, at: number | null): boolean =>
  lesson !== null && lesson.sentAt !== null && at !== null && lesson.sentAt >= at;

/** The end card a refusal shows (plan 1091's map), or null for wrong_state, which has the status read again instead. */
function endOf(failure: Extract<UploadFailure, { readonly kind: "refused" }>): UploadEnd | null {
  switch (failure.reason) {
    case "replaced":
      return "replaced";
    case "rejected":
      return failure.rejectReason === "wrong_file_type" ? "wrong_file" : "rejected";
    case "expired":
      return "expired";
    case "upload_gone":
      return "gone";
    case "forbidden":
      return "not_allowed";
    case "wrong_state":
      return null;
    default:
      // not_found, storage_refused, etag_missing and unexpected (C6).
      return "other";
  }
}

/**
 * Whether a read sent since the stopped run began shows the server has moved on (decision 10): the upload
 * uploaded or further along (complete's answer was lost), another upload pending, none, or the lesson
 * missing. Retry would only repeat what the server did, or meet replaced. A read sent before the run began
 * changes nothing, as the store reads one against an upload's end (hasSettled, uploads-store.ts).
 */
function movedOn(entry: UploadEntry, lesson: LessonEntry | null): boolean {
  if (lesson === null || !readSince(lesson, entry.startedAt)) return false;
  const pending = lesson.status?.pending ?? null;
  return pending === null || pending.assetId !== entry.assetId || !UNFINISHED.has(pending.status);
}

/**
 * The frame this tab's newest upload for the lesson draws itself, before the status: U2 while it sends,
 * U6 d or U6 e while a network or sign-out stop stands, an end card once refused. Null, to go on to the
 * status, for an upload uploaded or canceled, a locked stop (decision 4) and a wrong_state refusal, and for a
 * stop a switch paused (3.2d4), as the wizard carries it on before the tab shows again.
 */
function ownFrame(newest: UploadEntry | null, lesson: LessonEntry | null, waiting: boolean): UploadTabFrame | null {
  if (newest === null) return null;
  if (newest.state === "sending") return { kind: "uploading", upload: newest };
  const { assetId, fileName, sizeBytes, failure } = newest;
  if (failure?.kind === "stopped" && (failure.why === "network" || failure.why === "signed_out") && !movedOn(newest, lesson)) {
    // The done parts' share, so "Retry carries on from 46%" matches what the server holds (decision 6).
    const held = newest.done.reduce((sum, part) => sum + part.size, 0);
    const server = failure.reason === "server_error" || failure.reason === "rate_limited";
    return { kind: "stopped", assetId, fileName, sizeBytes, why: failure.why, server, percent: uploadedPercent({ sizeBytes, uploadedBytes: held }) };
  }
  const end = failure?.kind === "refused" ? endOf(failure) : null;
  return end === null ? null : { kind: "ended", assetId, fileName, end, waiting };
}

/** U4 for the lesson's pending upload, timed from a Try again's render the provider follows, else from this tab's own upload of it. */
function processingOf(
  pending: PendingUpload, step: ProcessingStep, entries: readonly UploadEntry[], renderSince: number | null, replacing: boolean,
): UploadTabFrame {
  const mine = entries.find((entry) => entry.assetId === pending.assetId);
  const sentAt = mine?.uploadedAt ?? null;
  return {
    kind: "processing", step, assetId: pending.assetId, fileName: pending.fileName, sizeBytes: pending.sizeBytes,
    startedAt: renderSince ?? sentAt, sent: sentAt !== null, canRemove: pending.mine || mine !== undefined, replacing,
  };
}

/** A time the status read sent, as a number; null for one that doesn't parse. */
function timeOf(iso: string): number | null {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
}

/**
 * E4's Done: only after a switch this tab's provider saw (the entry's wentLive, which the store drops once a read
 * shows the video changed again), and only when the new version is shorter by the clock, in whole seconds, as
 * "down from" says (editor.html:566): two lengths that read the same would say "9:37, down from 9:37".
 */
function doneOf(durationMs: number | null, lesson: LessonEntry | null): VersionDone | null {
  const beforeMs = lesson?.wentLive?.beforeMs ?? null;
  if (durationMs === null || beforeMs === null) return null;
  return Math.floor(durationMs / 1000) < Math.floor(beforeMs / 1000) ? { afterMs: durationMs, beforeMs } : null;
}

/**
 * The box of a ready live video with no pending upload (plan task E2e): E3 while a new version is made, E4's
 * Failed for someone who may edit, else U5, with E4's Done after a switch this tab saw. Exported so that the Record
 * tab's frame (record-tab-frame.ts) draws a ready recording by this rule, never a copy of it (Q6).
 */
export function liveVideoFrame(live: LiveVideo, lesson: LessonEntry | null, renderSince: number | null): LiveVideoFrame {
  const { assetId, fileName, durationMs, canEdit, newVersion } = live;
  // editWaits only as true, so a box with no wait has no such key, as before (D14).
  const box = { assetId, fileName, durationMs, canEdit, ...(live.editWaits === true ? { editWaits: true as const } : {}) };
  // A version this tab asked for, until a read sent since: E3 at once, timed from the request, as Try again's
  // render shows U4 (3.2d2), so the Failed card's Try again can't be pressed twice. The status is from before
  // the ask, so the new version's length isn't known yet.
  if (renderSince !== null && !readSince(lesson, renderSince)) return { kind: "versionMaking", ...box, keptMs: null, startedAt: renderSince };
  if (newVersion !== null && versionBeingMade(live)) {
    return { kind: "versionMaking", ...box, keptMs: newVersion.keptMs, startedAt: renderSince ?? timeOf(newVersion.createdAt) };
  }
  // Failed shows only to someone who may edit: Try again is theirs alone (the renders route answers anyone else
  // 404), and no frame words a failed version for a manager who can't.
  if (newVersion !== null && canEdit) return { kind: "versionFailed", ...box };
  return { kind: "ready", ...box, done: doneOf(durationMs, lesson) };
}

/** The tab's frame, in decision 6's order, with 3.2d2's frames after the finished check, and E2e's three for a ready live video. */
export function uploadTabFrame({ allowUploads, card, preparing, saving, savedLesson, entries, lesson, renderSince }: FrameInput): UploadTabFrame {
  if (!allowUploads) return OFF;
  // A saved lesson waits for its first status read, so a drop can't slip past a video it hasn't shown yet.
  const unread = savedLesson && (lesson === null || lesson.sentAt === null);
  // A pick waits, on U1 and on a card's buttons alike, while the tab prepares one or the page saves, so it
  // can't send a draft beside another save from this tab, and on a saved lesson while its first read is out.
  const waiting = preparing || saving || unread;
  if (card !== null) {
    return card.kind === "too_many" ? { kind: "choose", waiting, openUploads: card.lines } : { kind: "card", card, waiting };
  }
  const own = ownFrame(newestUpload(entries), lesson, waiting);
  if (own !== null) return own;
  const live = lesson?.status?.live ?? null;
  const replacing = live !== null && live.status === "ready";
  const finished = newestUpload(entries.filter((entry) => entry.state === "uploaded" && !readSince(lesson, entry.uploadedAt)));
  if (finished !== null) {
    const { assetId, fileName, sizeBytes, uploadedAt } = finished;
    return { kind: "processing", step: "uploaded", assetId, fileName, sizeBytes, startedAt: uploadedAt, sent: true, canRemove: true, replacing };
  }
  const pending = lesson?.status?.pending ?? null;
  // Try again's render, until a read sent since it was asked for: U4 at processing, from the request (decision 3).
  if (pending !== null && renderSince !== null && !readSince(lesson, renderSince)) {
    return processingOf(pending, "processing", entries, renderSince, replacing);
  }
  if (unread) return { kind: "choose", waiting: true, openUploads: null };
  if (pending !== null && (pending.status === "uploaded" || pending.status === "processing")) {
    return processingOf(pending, pending.status, entries, renderSince, replacing);
  }
  if (pending?.status === "failed") return { kind: "failed", assetId: pending.assetId, fileName: pending.fileName, sizeBytes: pending.sizeBytes };
  // Only duration_over_cap moves a processing upload to rejected (state.ts:54); a rejection by the file check
  // made no render, so it has no error.
  if (pending?.status === "rejected" && pending.error !== null) return { kind: "tooLong", assetId: pending.assetId, fileName: pending.fileName };
  if (live !== null && replacing && pending === null) return liveVideoFrame(live, lesson, renderSince);
  return { kind: "choose", waiting, openUploads: null };
}

/**
 * The tutor's own take still taking parts from the recorder's tab (plan task 3.3a, decision 2): a pending recording,
 * theirs, awaiting_upload or uploading, and not past its 3 days. Another tutor's reads as missing (the product
 * owner's Q10 ruling), and the recorder's tab holds the take's entry, so this tab knows it only from the status read.
 * The Record tab's frame draws R2's box by it too (plan task 3.3b, record-tab-frame.ts), so the tab and the publish
 * row can't disagree.
 */
export function recordingOnItsWay(status: LessonStatus | null): boolean {
  const pending = status?.pending ?? null;
  return pending !== null && pending.source === "recording" && pending.mine && UNFINISHED.has(pending.status) && !pending.expired;
}

/**
 * Whether the lesson's pending upload is still taking parts and inside its 3 days, whoever sends it: this tab, another
 * tab or the recorder's (plan task 3.2d4, the main session's ruling of 8 Dec). The status can't tell an upload another
 * tab still sends from one it left, and a save that removes the video deletes either, so a switch asks about both.
 */
export function pendingTakingParts(status: LessonStatus | null): boolean {
  const pending = status?.pending ?? null;
  return pending !== null && UNFINISHED.has(pending.status) && !pending.expired;
}

/**
 * Whether a video is on its way, for U7's publish row: the tab would show U2 or U4, or the tutor's own take is
 * uploading from the recorder's tab (3.3a), which the tab draws as U1 all the same. The tab's own state (a card, a
 * pick preparing, a save) hides no upload, so the frame is read without it.
 */
export function uploadUnderWay(input: Pick<FrameInput, "allowUploads" | "savedLesson" | "entries" | "lesson" | "renderSince">): boolean {
  // This tab's refused or canceled upload draws only its own end card, or nothing: whether the lesson has a
  // video on its way is the answer beneath it, such as the upload that replaced this tab's from elsewhere.
  const entries = input.entries.filter((entry) => entry.state !== "refused" && entry.state !== "canceled");
  const { kind } = uploadTabFrame({ ...input, entries, card: null, preparing: false, saving: false });
  return kind === "uploading" || kind === "processing" || (input.allowUploads && recordingOnItsWay(input.lesson?.status ?? null));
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

/**
 * The upload an end card's pick replaces (S4): this tab's newest upload for the lesson when it ended refused
 * with a card, so the create moves it on rather than meeting 409 upload_exists. Read from the uploads alone,
 * so a card from that pick (U6 a, b or c) over the end card leaves its next pick replacing too. Null for a
 * plain pick, so a newer upload from elsewhere is never replaced silently.
 */
export function replacesOf(entries: readonly UploadEntry[]): string | null {
  const newest = newestUpload(entries);
  return newest?.failure?.kind === "refused" && endOf(newest.failure) !== null ? newest.assetId : null;
}

/** The card a pick's outcome leaves, or null for one the tab draws otherwise. */
export function cardOf(outcome: ChooseOutcome): UploadCard | null {
  return outcome.kind === "refused" || outcome.kind === "draft_failed" || outcome.kind === "too_many" || outcome.kind === "conflict" ? outcome : null;
}

/** What the provider knows of the lesson, read by own key only, so an id such as "constructor" finds nothing. */
export const lessonEntryOf = (state: UploadsState, lessonId: string): LessonEntry | null =>
  (Object.hasOwn(state.lessons, lessonId) ? state.lessons[lessonId] : null);

/** This tab's uploads for the lesson. */
export const uploadsOf = (state: UploadsState, lessonId: string): readonly UploadEntry[] =>
  Object.values(state.uploads).filter((upload) => upload.lessonId === lessonId);

/**
 * When the render this tab asked for, which the provider follows, was asked for, or null for none: Try again's for
 * the lesson's pending upload (3.2d2) or, with no upload pending, a new version of its live video (plan task E2e),
 * each as the lesson's last read shows it. Read by that asset's own key, so an upload another tab put in its
 * place before the read is drawn as the status draws it, never as the render's U4.
 */
export function renderSinceOf(state: UploadsState, lessonId: string): number | null {
  const status = lessonEntryOf(state, lessonId)?.status ?? null;
  const assetId = status?.pending?.assetId ?? status?.live?.assetId ?? null;
  const render = assetId !== null && Object.hasOwn(state.renders, assetId) ? state.renders[assetId] : null;
  return render !== null && render.lessonId === lessonId ? render.requestedAt : null;
}

/** The saved half of lessonHasVideo: a saved video lesson with a YouTube link (learners see none on a text or code lesson). */
export function savedYoutubeVideo(saved: Pick<Lesson, "format" | "youtubeId"> | null): boolean {
  return saved !== null && isVideoFormat(saved.format) && !isPlaceholder(saved.youtubeId);
}

/**
 * The status half of lessonHasVideo: any live video, or a pending upload that is uploaded or processing, which goes
 * live once ready. Not one still taking parts, for which U6 k asks instead, nor a failed, rejected or expired one,
 * which never goes live.
 */
export function statusHasVideo(status: LessonStatus | null): boolean {
  const pending = status?.pending ?? null;
  return (status?.live ?? null) !== null || pending?.status === "uploaded" || pending?.status === "processing";
}

/**
 * Whether a pick would replace a video learners would switch from, so U6 m asks first (S1): either half. A
 * never-saved lesson never asks. Split in two for the recorder (plan task 3.3a, decision 3), which gets the saved
 * half from the lesson tab's brief and reads the status half itself.
 */
export function lessonHasVideo(saved: Pick<Lesson, "format" | "youtubeId"> | null, status: LessonStatus | null): boolean {
  return saved !== null && (savedYoutubeVideo(saved) || statusHasVideo(status));
}
