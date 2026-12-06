// What the recorder shows after Stop with lecture video on (plan task 3.3a), from its own state, the take's upload in
// its tab's uploads provider and the lesson as that provider last read it. The recorder finds its lesson through its
// own status reads (decision 4), reads it until it is found and again from Stop, and Use this take decides only from
// a read sent since Stop (S12): whether to ask U6 m first (S4) and which pending upload the take replaces (S5). The
// frame is picked in decision 13's order, and the state after each press and outcome is worked out here too, so
// VideoRecorder's handlers stay a few thin lines. Jest renders no recorder, so the rules live here.
import type { AssetStatus } from "@/lib/media/types";
import type { TakeOutcome } from "@/lib/uploads/start-take";
import { takeStartRefusalLine } from "@/lib/uploads/take-words";
import type { LessonEntry, LessonStatus, UploadEntry, UploadsState } from "@/lib/uploads/types";
import { statusHasVideo } from "@/lib/uploads/upload-tab-frame";

/** How long the recorder looks for its lesson, from its first watch, before it says the lesson can't be found. */
export const FIND_LIMIT_MS = 10_000;

/** Whether the recorder has found its lesson: a read answered 200, it is still looking, or it can't be found. */
export type LessonFind =
  | { readonly kind: "finding" }
  | { readonly kind: "found"; readonly status: LessonStatus }
  | { readonly kind: "missing" };

const FINDING: LessonFind = Object.freeze({ kind: "finding" });
const MISSING: LessonFind = Object.freeze({ kind: "missing" });

// The pending statuses of an upload still taking parts.
const UNFINISHED: ReadonlySet<AssetStatus> = new Set<AssetStatus>(["awaiting_upload", "uploading"]);
// The pending statuses a take names as the upload it replaces: uploaded or processing after U6 m, failed (it blocks
// the create) and rejected (harmless). Never quarantined, nor one still taking parts unless past its 3 days.
const REPLACED: ReadonlySet<AssetStatus> = new Set<AssetStatus>(["uploaded", "processing", "failed", "rejected"]);

/**
 * The lesson's find: found once the last read that answered was a 200, with the lesson's titles and status; can't be
 * found at once with no lesson in the link, or once 10 seconds have passed since the first watch without one. A 404
 * leaves the status empty (uploads-store.ts), so a lesson deleted after it was found is looked for again; a failed
 * read leaves the last answer as it was.
 */
export function lessonFind(lessonId: string, entry: LessonEntry | null, watchedAt: number | null, now: number): LessonFind {
  if (lessonId === "") return MISSING;
  const status = entry === null || entry.missing ? null : entry.status;
  if (status !== null) return { kind: "found", status };
  return watchedAt !== null && now - watchedAt >= FIND_LIMIT_MS ? MISSING : FINDING;
}

/**
 * Whether the recorder watches its lesson: with lecture video on and a lesson in the link, until it is found, so a
 * lesson saved later is still found, and again from Stop. Not while a found lesson's take records: an hour's take
 * would cost 720 reads.
 */
export function watchingLesson({ lectureVideoOn, lessonId, afterStop, found }: {
  readonly lectureVideoOn: boolean;
  readonly lessonId: string;
  readonly afterStop: boolean;
  readonly found: boolean;
}): boolean {
  return lectureVideoOn && lessonId !== "" && (!found || afterStop);
}

/** Whether a read sent at or after Stop has answered (S12): a failed read leaves sentAt as it was. */
export const freshSince = (entry: LessonEntry | null, stoppedAt: number | null): boolean =>
  entry !== null && entry.sentAt !== null && stoppedAt !== null && entry.sentAt >= stoppedAt;

/** A press's outcome the recorder draws as a card: R2's first card, or U6 f's lines. */
export type TakeCard = { readonly kind: "conflict"; readonly otherAssetId: string } | { readonly kind: "too_many"; readonly lines: readonly string[] };

export type TakeFrame =
  /** R1: the lesson's find, and busy while a press is out or, once found, until a read since Stop answers (C-R7). */
  | { readonly kind: "choose"; readonly find: LessonFind; readonly busy: boolean }
  /** R2's first card: another upload for the lesson waits; its Use this take replaces it. */
  | { readonly kind: "conflict"; readonly otherAssetId: string }
  /** R2's third card: U6 f's lines; its Try again repeats the press. */
  | { readonly kind: "too_many"; readonly lines: readonly string[] }
  /** R2: the take sending, to the lesson the read found, or the link's title until one has. */
  | { readonly kind: "uploading"; readonly upload: UploadEntry; readonly title: string }
  /** R3. */
  | { readonly kind: "uploaded"; readonly title: string }
  /** R2's second card: a newer video replaced the take's upload. */
  | { readonly kind: "replaced" }
  /** C-R4: any other end; Try again starts a new upload replacing this one, and waits while its press is out. */
  | { readonly kind: "ended"; readonly assetId: string; readonly busy: boolean };

export type TakeFrameInput = {
  readonly card: TakeCard | null;
  /** The take's upload in this tab's provider, by the asset id of the last start, or null. */
  readonly upload: UploadEntry | null;
  readonly find: LessonFind;
  /** A press is out: its question or its create hasn't answered. */
  readonly starting: boolean;
  /** A read sent since Stop has answered (freshSince). */
  readonly fresh: boolean;
  /** The link's title, for a lesson no read has found. */
  readonly linkTitle: string;
};

/** The recorder's frame after Stop, in decision 13's order: a card, the take's upload, then R1. */
export function takeFrame({ card, upload, find, starting, fresh, linkTitle }: TakeFrameInput): TakeFrame {
  // A card is drawn as it is: R2's first card or U6 f's, over whatever the take's last upload shows.
  if (card !== null) return card;
  const title = find.kind === "found" ? find.status.lesson.title : linkTitle;
  if (upload?.state === "sending") return { kind: "uploading", upload, title };
  if (upload?.state === "uploaded") return { kind: "uploaded", title };
  if (upload?.failure?.kind === "refused" && upload.failure.reason === "replaced") return { kind: "replaced" };
  // In 3.3a every other refusal and every stop is the ended card; 3.3c gives a stop R4 and Retry.
  if (upload !== null && upload.failure !== null) return { kind: "ended", assetId: upload.assetId, busy: starting };
  return { kind: "choose", find, busy: starting || (find.kind === "found" && !fresh) };
}

/** The take's upload in this tab's provider, by own key only, so an id such as "constructor" finds nothing. */
export const takeUpload = (state: UploadsState, assetId: string | null): UploadEntry | null =>
  (assetId !== null && Object.hasOwn(state.uploads, assetId) ? state.uploads[assetId] : null);

/**
 * The pending upload a take replaces (S5), from a read since Stop: uploaded or processing (after U6 m), failed or
 * rejected, or one still taking parts past its 3 days. Null for one still taking parts, which only R2's conflict
 * card replaces, so a running upload is never replaced silently; for a quarantined one; and for none.
 */
export function takeReplaces(status: LessonStatus | null): string | null {
  const pending = status?.pending ?? null;
  if (pending === null) return null;
  return REPLACED.has(pending.status) || (UNFINISHED.has(pending.status) && pending.expired) ? pending.assetId : null;
}

/**
 * Whether Use this take asks U6 m first (S4): the lesson as saved has a YouTube video, which the lesson tab's brief
 * says, as the status says nothing of YouTube; or the read since Stop counts a video, by 3.2d2's rule.
 */
export const takeAsksFirst = (savedYoutube: boolean, status: LessonStatus | null): boolean => savedYoutube || statusHasVideo(status);

/** Whether the take would be lost with the tab, so the browser asks before it closes (decision 6): from Stop until it is uploaded, with lecture video on. */
export function takeAtRisk({ lectureVideoOn, stopped, hasTake, upload }: {
  readonly lectureVideoOn: boolean;
  readonly stopped: boolean;
  readonly hasTake: boolean;
  readonly upload: UploadEntry | null;
}): boolean {
  return lectureVideoOn && stopped && hasTake && upload?.state !== "uploaded";
}

/** What the recorder keeps of a take's presses: the asset of its last start, the card a press left, and the red line. */
export type TakeState = { readonly assetId: string | null; readonly card: TakeCard | null; readonly refusal: string | null };

/** No press yet, or after Record again, Keep the current video or Keep the other one: R1 with the take. */
export const NO_TAKE: TakeState = Object.freeze({ assetId: null, card: null, refusal: null });

/** A press, or a card's button that starts again: the last card and red line go first, as the Upload tab's pick does. */
export const takePressed = (state: TakeState): TakeState => ({ ...state, card: null, refusal: null });

/**
 * The state after a press's outcome (decision 7). A start makes its upload the take's. A card or a red line keeps the
 * last start's upload, so the ended card's Try again still replaces it after a refused retry. Keep the current video
 * goes back to R1, never to an end card whose Try again would replace without asking. A closed recorder changes nothing.
 */
export function takeAfter(state: TakeState, outcome: TakeOutcome): TakeState {
  switch (outcome.kind) {
    case "started":
      return { assetId: outcome.assetId, card: null, refusal: null };
    case "conflict":
      return { ...state, card: { kind: "conflict", otherAssetId: outcome.otherAssetId }, refusal: null };
    case "too_many":
      return { ...state, card: { kind: "too_many", lines: outcome.lines }, refusal: null };
    case "start_failed":
      return { ...state, card: null, refusal: takeStartRefusalLine(outcome.refusal) };
    case "kept":
      return NO_TAKE;
    case "closed":
      return state;
  }
}
