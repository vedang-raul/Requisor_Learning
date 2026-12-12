// What the recorder shows after Stop with lecture video on (plan task 3.3a), from its own state, the take's upload in
// its tab's uploads provider and the lesson as that provider last read it. The recorder finds its lesson through its
// own status reads (decision 4), reads it until it is found and again from Stop, and Use this take decides only from
// a read sent since Stop (S12): whether to ask U6 m first (S4) and which pending upload the take replaces (S5). The
// frame is picked in decision 13's order, and the state after each press and outcome is worked out here too, so
// VideoRecorder's handlers stay a few thin lines. Jest renders no recorder, so the rules live here. 3.3c draws R4 for
// a stop on the connection, the server or a sign-out, with the share Retry carries on from; yields it to a read sent
// since the run started, which the recorder keeps once it shows the server holds the take (pending past its parts, or
// as the live video once go-live has cleared the pending upload); draws a take over a cap as a card (C-R15); and keeps
// Cancel upload's red line apart (C-R14).
import type { AssetStatus } from "@/lib/media/types";
import type { TakeOutcome } from "@/lib/uploads/start-take";
import { takeStartRefusalLine, TAKE_CANCEL_SIGNED_OUT } from "@/lib/uploads/take-words";
import type { DiscardResult, LessonEntry, LessonStatus, UploadEntry, UploadFailure, UploadsState } from "@/lib/uploads/types";
import { statusHasVideo } from "@/lib/uploads/upload-tab-frame";
import { uploadedPercent, DISCARD_REFUSED } from "@/lib/uploads/upload-words";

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
// The pending statuses of an upload the server holds whole, which the Upload tab draws as U4 (upload-tab-frame.ts).
const HELD: ReadonlySet<AssetStatus> = new Set<AssetStatus>(["uploaded", "processing"]);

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

/** A press's outcome the recorder draws as a card: R2's first card, U6 f's lines, or U6 b's or U6 c's for a take over a cap (C-R15). */
export type TakeCard =
  | { readonly kind: "conflict"; readonly otherAssetId: string }
  | { readonly kind: "too_many"; readonly lines: readonly string[] }
  | { readonly kind: "over_cap"; readonly lines: readonly string[] };

export type TakeFrame =
  /**
   * R1: the lesson's find, and busy while a press is out or, once found, until a read since Stop answers (C-R7);
   * pressing while a press is out alone, which the take's trim waits for (board row TK, D16), since the press read the
   * trim as it started.
   */
  | { readonly kind: "choose"; readonly find: LessonFind; readonly busy: boolean; readonly pressing: boolean }
  /** R2's first card: another upload for the lesson waits; its Use this take replaces it. */
  | { readonly kind: "conflict"; readonly otherAssetId: string }
  /** R2's third card: U6 f's lines; its Try again repeats the press. */
  | { readonly kind: "too_many"; readonly lines: readonly string[] }
  /** C-R15: a take over a cap, refused before anything started; Download a copy is all it offers. */
  | { readonly kind: "over_cap"; readonly lines: readonly string[] }
  /** R2: the take sending, to the lesson the read found, or the link's title until one has. */
  | { readonly kind: "uploading"; readonly upload: UploadEntry; readonly title: string }
  /** R3. */
  | { readonly kind: "uploaded"; readonly title: string }
  /** R2's second card: a newer video replaced the take's upload. */
  | { readonly kind: "replaced" }
  /**
   * R4: the take's upload stopped on the connection, the server or a sign-out. server words a stop the server caused
   * (C-R13), and percent is the share the server holds, which Retry carries on from; busy while Retry's fallback press is out.
   */
  | {
      readonly kind: "stopped";
      readonly assetId: string;
      readonly why: "network" | "signed_out";
      readonly server: boolean;
      readonly percent: number;
      readonly busy: boolean;
    }
  /**
   * C-R4: any other end. Try again starts a new upload, decided from the latest read as Use this take is: it replaces
   * the upload that read names (takeReplaces), else this one, after U6 m when the lesson has a video (takeAsksFirst);
   * it waits while its press is out.
   */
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
  /** The lesson as this tab's provider last read it, which a stopped take yields to (serverSide). */
  readonly lesson: LessonEntry | null;
  /** A read since the take's run started once showed the server holding its upload (takeHeldNow; TakeState's held). */
  readonly held: boolean;
};

/** A stop Retry carries on from: on the connection, or a sign-out. A locked stop is another tab's run, and a paused one the wizard's. */
type RetryStop = Extract<UploadFailure, { readonly kind: "stopped" }> & { readonly why: "network" | "signed_out" };

const isRetryStop = (failure: UploadFailure | null): failure is RetryStop =>
  failure?.kind === "stopped" && (failure.why === "network" || failure.why === "signed_out");

/**
 * An end the server may have outrun: a stop Retry carries on from; a wrong_state refusal, which 3.2d1 sends on to the
 * status and which a Retry pressed just as the run finished meets; or a replaced refusal, which a Retry meets once
 * go-live has attached the take (3.3c review R1). Each can leave the server holding the whole take.
 */
const mayBeHeld = (failure: UploadFailure | null): boolean =>
  isRetryStop(failure) || (failure?.kind === "refused" && (failure.reason === "wrong_state" || failure.reason === "replaced"));

/** What a read sent since the take's run started says of its upload (serverSide). */
export type ServerSide = "held" | "open" | "moved";

/**
 * What the lesson's read says of the take's upload: held when the live video is this one, since go-live attaches the
 * take and clears the pending upload (3.3c review R1), or when its pending upload is this one, uploaded or processing;
 * open when it is this one still taking parts; moved for anything else: another upload pending, none, the lesson
 * missing (a 404 leaves no status), or this one failed, rejected or deleting. The pending part is read as 3.2d1's yield
 * reads it for a file (upload-tab-frame.ts). Null until a read sent at or after the run's start has answered: an older
 * one changes nothing.
 */
export function serverSide(upload: UploadEntry, lesson: LessonEntry | null): ServerSide | null {
  if (lesson === null || !freshSince(lesson, upload.startedAt)) return null;
  if (lesson.status?.live?.assetId === upload.assetId) return "held";
  const pending = lesson.status?.pending ?? null;
  if (pending === null || pending.assetId !== upload.assetId) return "moved";
  if (HELD.has(pending.status)) return "held";
  return UNFINISHED.has(pending.status) ? "open" : "moved";
}

/** Whether a read since the take's run started shows the server holding its upload, though the run ended short of complete's answer. */
export const takeHeldNow = (upload: UploadEntry | null, lesson: LessonEntry | null): boolean =>
  upload !== null && mayBeHeld(upload.failure) && serverSide(upload, lesson) === "held";

/**
 * Whether the take is uploaded: its run said so, or it ended short of complete's answer while the server holds it, as
 * a read since shows now (the take pending past its parts, or the live video), or did once (held, which the recorder
 * keeps). Never for an upload sending, canceled or none.
 */
export function takeUploaded({ upload, lesson, held }: {
  readonly upload: UploadEntry | null;
  readonly lesson: LessonEntry | null;
  readonly held: boolean;
}): boolean {
  if (upload === null) return false;
  return upload.state === "uploaded" || (mayBeHeld(upload.failure) && (held || serverSide(upload, lesson) === "held"));
}

/**
 * R4 for the take's stopped upload, with what the server holds worked out as the Upload tab works it out for U6 d: the
 * done parts' share, so "Retry carries on from 46%" matches the parts the server keeps, and server for a stop it caused.
 */
function stoppedFrame(upload: UploadEntry, failure: RetryStop, busy: boolean): TakeFrame {
  const heldBytes = upload.done.reduce((sum, part) => sum + part.size, 0);
  const server = failure.reason === "server_error" || failure.reason === "rate_limited";
  return { kind: "stopped", assetId: upload.assetId, why: failure.why, server, percent: uploadedPercent({ sizeBytes: upload.sizeBytes, uploadedBytes: heldBytes }), busy };
}

/**
 * The recorder's frame after Stop, in decision 13's order with 3.3c's R4: a card, R2, R3 (the server's word too), the
 * replaced card, R4 until a read since shows the server moved on, the ended card, then R1.
 */
export function takeFrame({ card, upload, find, starting, fresh, linkTitle, lesson, held }: TakeFrameInput): TakeFrame {
  // A card is drawn as it is: R2's first card, U6 f's or the cap's, over whatever the take's last upload shows.
  if (card !== null) return card;
  const title = find.kind === "found" ? find.status.lesson.title : linkTitle;
  if (upload?.state === "sending") return { kind: "uploading", upload, title };
  if (takeUploaded({ upload, lesson, held })) return { kind: "uploaded", title };
  if (upload === null || upload.failure === null) return { kind: "choose", find, busy: starting || (find.kind === "found" && !fresh), pressing: starting };
  const { failure } = upload;
  if (failure.kind === "refused" && failure.reason === "replaced") return { kind: "replaced" };
  // Retry would only repeat what the server did, or meet replaced, once a read since shows it moved on (3.2d1's decision 10).
  if (isRetryStop(failure) && serverSide(upload, lesson) !== "moved") return stoppedFrame(upload, failure, starting);
  // Every other refusal, a locked stop, and a stop the server moved on from.
  return { kind: "ended", assetId: upload.assetId, busy: starting };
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

/**
 * Whether the take would be lost with the tab, so the browser asks before it closes (decision 6), and Record again and
 * Back to the lesson ask first (C-R2): from Stop until it is uploaded (takeUploaded), with lecture video on.
 */
export function takeAtRisk({ lectureVideoOn, stopped, hasTake, upload, lesson, held }: {
  readonly lectureVideoOn: boolean;
  readonly stopped: boolean;
  readonly hasTake: boolean;
  readonly upload: UploadEntry | null;
  readonly lesson: LessonEntry | null;
  readonly held: boolean;
}): boolean {
  return lectureVideoOn && stopped && hasTake && !takeUploaded({ upload, lesson, held });
}

/**
 * What the recorder keeps of a take's presses: the asset of its last start, the card a press left, the red line, whether
 * a read since its run started showed the server holding it (takeHold), and Cancel upload's red line (C-R14).
 */
export type TakeState = {
  readonly assetId: string | null;
  readonly card: TakeCard | null;
  readonly refusal: string | null;
  readonly held: boolean;
  readonly cancelRefusal: string | null;
};

/** No press yet, or after Record again, Keep the current video or Keep the other one: R1 with the take. */
export const NO_TAKE: TakeState = Object.freeze({ assetId: null, card: null, refusal: null, held: false, cancelRefusal: null });

/** A press, or a card's button that starts again: the last card and both red lines go first, as the Upload tab's pick does. */
export const takePressed = (state: TakeState): TakeState => ({ ...state, card: null, refusal: null, cancelRefusal: null });

/** A read since the take's run started shows the server holding it (takeHeldNow): kept, as go-live then clears the pending upload. */
export const takeHold = (state: TakeState): TakeState => (state.held ? state : { ...state, held: true });

/**
 * The state after a press's outcome (decision 7). A start makes its upload the take's, with nothing of the last one's. A
 * card or a red line keeps the last start's upload, so after a refused Try again or Retry the ended card or R4 stays
 * up, with the red line under it. Keep the current video goes back to R1 with the take. A closed recorder changes
 * nothing.
 */
export function takeAfter(state: TakeState, outcome: TakeOutcome): TakeState {
  switch (outcome.kind) {
    case "started":
      return { ...NO_TAKE, assetId: outcome.assetId };
    case "conflict":
      return { ...state, card: { kind: "conflict", otherAssetId: outcome.otherAssetId }, refusal: null };
    case "too_many":
      return { ...state, card: { kind: "too_many", lines: outcome.lines }, refusal: null };
    case "over_cap":
      return { ...state, card: { kind: "over_cap", lines: outcome.lines }, refusal: null };
    case "start_failed":
      return { ...state, card: null, refusal: takeStartRefusalLine(outcome.refusal) };
    case "kept":
      return NO_TAKE;
    case "closed":
      return state;
  }
}

/**
 * The state after Cancel upload's answer. Discarded: the store turns the take's upload canceled, which draws R1 with the
 * take, so only the cancel's red line goes. Refused: C9's line for the answer (C-R14), but a sign-out's is the take's own
 * (Y26), since the take is only in this tab; the take's upload carries on.
 */
export const takeAfterCancel = (state: TakeState, answer: DiscardResult): TakeState =>
  ({ ...state, cancelRefusal: answer === "discarded" ? null : answer === "signed_out" ? TAKE_CANCEL_SIGNED_OUT : DISCARD_REFUSED[answer] });
