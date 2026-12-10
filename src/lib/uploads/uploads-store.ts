import type { AssetStatus } from "@/lib/media/types";
import type { UserState } from "@/lib/types";
import type {
  FollowedRender, LessonEntry, LessonStatus, LiveVideo, NewVersion, RunOutcome, UploadEntry, UploadFailure, UploadsEvent, UploadsState, WentLive,
} from "@/lib/uploads/types";

// The uploads provider's store (plan task 3.2a, decision 8): pure and immutable. Every change
// makes new objects, and an event that changes nothing hands back the very same state, so
// useSyncExternalStore renders only on a real change. Entries are read by own key only, as
// state.ts:115-116 does, so a lesson id such as "constructor" never finds Object's. 3.2d1 adds a
// Retry's restart, Cancel upload's discard, OK on an end card, and a lesson read at once. 3.2d2 follows
// a Try again's render, reading its lesson until a read sent since the request shows it settled. E2d
// follows a new version of the live video the same way, until a read shows none being made, and keeps
// the length the video had before a new version this tab saw go live. 3.2e-F1 keeps a stop's or an
// abort's unreported parts beside done, for a Retry or a resume to hand on, until a run starts or a Cancel.

/** How often each lesson is read at most (the status route's comment, route.ts:24). */
export const POLL_MS = 5_000;
/** The longest a 429 pauses the reads: the route limiter's window (route.ts:25). */
export const LIMIT_WAIT_MS = 60_000;

const EMPTY: UploadsState = Object.freeze({
  uploads: Object.freeze({}), lessons: Object.freeze({}), watching: Object.freeze({}), pausedUntil: 0, renders: Object.freeze({}),
});
// A lesson nothing has read yet is due at once.
const NEW_LESSON: LessonEntry = Object.freeze({ status: null, sentAt: null, nextReadAt: 0, missing: false });
// The pending statuses of an upload the render hasn't settled yet; any other means it has (types.ts:41-51).
const WAITING: ReadonlySet<AssetStatus> = new Set<AssetStatus>(["awaiting_upload", "uploading", "uploaded", "processing"]);
// The statuses of a new version still being made; error and canceled are one that failed (frame E4).
const MAKING: ReadonlySet<NewVersion["renderStatus"]> = new Set<NewVersion["renderStatus"]>(["queued", "submitted"]);

const own = <V>(record: Readonly<Record<string, V>>, key: string): V | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/** Nothing held, read or paused. */
export function emptyUploads(): UploadsState {
  return EMPTY;
}

const withUpload = (state: UploadsState, entry: UploadEntry): UploadsState =>
  ({ ...state, uploads: { ...state.uploads, [entry.assetId]: entry } });

const withLesson = (state: UploadsState, lessonId: string, change: Partial<LessonEntry>): UploadsState =>
  ({ ...state, lessons: { ...state.lessons, [lessonId]: { ...(own(state.lessons, lessonId) ?? NEW_LESSON), ...change } } });

/** The lesson read at once, as an uploaded upload's is: the next read is due now. */
const dueNow = (state: UploadsState, lessonId: string, at: number): UploadsState => withLesson(state, lessonId, { nextReadAt: at });

/** A refused or canceled upload, which OK or a new start for its lesson drops. Only a refusal other than wrong_state draws an end card. */
const isEnded = (entry: UploadEntry): boolean => entry.state === "refused" || entry.state === "canceled";

/** A new upload sends from 0 bytes. The lesson's refused and canceled uploads go, and any end card with them (decision 5). */
function started(state: UploadsState, event: Extract<UploadsEvent, { type: "started" }>): UploadsState {
  const { upload, at } = event;
  if (own(state.uploads, upload.assetId) !== undefined) return state;
  const kept = Object.fromEntries(Object.entries(state.uploads).filter(([, entry]) => entry.lessonId !== upload.lessonId || !isEnded(entry)));
  return withUpload({ ...state, uploads: kept }, {
    assetId: upload.assetId, lessonId: upload.lessonId, fileName: upload.fileName, sizeBytes: upload.sizeBytes, source: upload.source,
    state: "sending", uploadedBytes: 0, startBytes: 0, failure: null, done: [], startedAt: at, uploadedAt: null,
  });
}

/**
 * Retry: a stopped upload sends again, from the bytes of the parts the server holds, timed from the Retry. The run
 * counts the unreported parts too from its first report, so its start does, and the time left (U2, R2) counts only
 * what it sends. Any other is left as it is.
 */
function restarted(state: UploadsState, event: Extract<UploadsEvent, { type: "restarted" }>): UploadsState {
  const entry = own(state.uploads, event.assetId);
  if (entry?.state !== "stopped") return state;
  const held = entry.done.reduce((sum, part) => sum + part.size, 0);
  const onS3 = (entry.unreported ?? []).reduce((sum, part) => sum + part.size, held);
  // The controller hands the run the stop's unreported parts, which the run reports first, so the entry keeps none.
  return withUpload(state, {
    ...entry, state: "sending", failure: null, startBytes: onS3, uploadedBytes: held, startedAt: event.at, unreported: [],
  });
}

/**
 * Cancel upload's DELETE went through: an upload held here becomes canceled, and the lesson is read
 * at once. An upload sent from elsewhere has no entry, so only its lesson is read (U4's Remove, U3's Discard).
 */
function discarded(state: UploadsState, event: Extract<UploadsEvent, { type: "discarded" }>): UploadsState {
  const entry = own(state.uploads, event.assetId);
  const canceled = entry === undefined ? state : withUpload(state, { ...entry, state: "canceled", failure: null, unreported: [] });
  return dueNow(canceled, event.lessonId, event.at);
}

/**
 * A render this tab asked for went through, Try again's (plan task 3.2d2, decision 2) or a new version's (E2d): it
 * is followed from the request, and its lesson read at once.
 */
function renderRequested(state: UploadsState, { assetId, lessonId, at }: Extract<UploadsEvent, { type: "render_requested" }>): UploadsState {
  return dueNow({ ...state, renders: { ...state.renders, [assetId]: { lessonId, requestedAt: at } } }, lessonId, at);
}

/** OK on an end card drops a refused or canceled upload; any other is left as it is. */
function dismissed(state: UploadsState, assetId: string): UploadsState {
  const entry = own(state.uploads, assetId);
  if (entry === undefined || !isEnded(entry)) return state;
  return { ...state, uploads: Object.fromEntries(Object.entries(state.uploads).filter(([key]) => key !== assetId)) };
}

/**
 * Progress for a sending upload, floored and held within its size. A figure below the last is
 * taken as it is: 3.1's uploadedBytes counts the bytes of PUTs in flight, so it dips when one fails.
 */
function progressed(state: UploadsState, event: Extract<UploadsEvent, { type: "progressed" }>): UploadsState {
  const entry = own(state.uploads, event.assetId);
  if (entry?.state !== "sending" || Number.isNaN(event.uploadedBytes)) return state;
  const uploadedBytes = Math.min(entry.sizeBytes, Math.max(0, Math.floor(event.uploadedBytes)));
  return uploadedBytes === entry.uploadedBytes ? state : withUpload(state, { ...entry, uploadedBytes });
}

const failureOf = (outcome: Exclude<RunOutcome, { kind: "uploaded" | "canceled" }>): UploadFailure =>
  outcome.kind === "refused"
    ? { kind: "refused", reason: outcome.reason, rejectReason: outcome.rejectReason, httpStatus: outcome.httpStatus }
    : { kind: "stopped", why: outcome.why, reason: outcome.reason, retryAfterMs: outcome.retryAfterMs };

/**
 * The end of a sending upload. An uploaded one has its lesson read at once, to follow the render to
 * go-live; so does a wrong_state refusal, which draws no card, so the status shows where it got to.
 */
function finished(state: UploadsState, event: Extract<UploadsEvent, { type: "finished" }>): UploadsState {
  const { assetId, outcome, at } = event;
  const entry = own(state.uploads, assetId);
  if (entry?.state !== "sending") return state;
  if (outcome.kind === "uploaded") {
    const uploaded = withUpload(state, { ...entry, state: "uploaded", uploadedBytes: entry.sizeBytes, uploadedAt: at });
    return dueNow(uploaded, entry.lessonId, at);
  }
  const failure = outcome.kind === "canceled" ? null : failureOf(outcome);
  // A stop and an abort keep the parts S3 holds that the server isn't known to have, for a Retry or a resume to
  // report rather than send again; a refusal, which nothing carries on, keeps none.
  const unreported = outcome.kind === "refused" ? [] : outcome.unreported;
  const ended = withUpload(state, { ...entry, state: outcome.kind, failure, done: outcome.done, unreported });
  return outcome.kind === "refused" && outcome.reason === "wrong_state" ? dueNow(ended, entry.lessonId, at) : ended;
}

function watched(state: UploadsState, lessonId: string): UploadsState {
  const counted = { ...state, watching: { ...state.watching, [lessonId]: (own(state.watching, lessonId) ?? 0) + 1 } };
  return own(state.lessons, lessonId) === undefined ? withLesson(counted, lessonId, {}) : counted;
}

function unwatched(state: UploadsState, lessonId: string): UploadsState {
  const count = own(state.watching, lessonId);
  if (count === undefined) return state;
  if (count > 1) return { ...state, watching: { ...state.watching, [lessonId]: count - 1 } };
  return { ...state, watching: Object.fromEntries(Object.entries(state.watching).filter(([key]) => key !== lessonId)) };
}

/**
 * Whether a new version of the lesson's live video is still being made (frame E3): the video is ready and its
 * new version queued or submitted. Exported, so the Upload tab's frame reads the store's own rule.
 */
export function versionBeingMade(live: LiveVideo | null): boolean {
  return live !== null && live.status === "ready" && live.newVersion !== null && MAKING.has(live.newVersion.renderStatus);
}

/**
 * The length the live video had before a new version this tab saw go live, or null. Seen: the last status
 * kept showed the video with a version being made, and this one shows the same video ready with none. Kept
 * while later reads show the video as the switch left it. A new length with no version seen being made is a
 * switch the tab missed, so nothing is kept for it.
 */
function wentLiveAfter(before: LessonEntry, status: LessonStatus | null): WentLive | null {
  const was = before.status?.live ?? null;
  const now = status?.live ?? null;
  if (was === null || now === null || now.assetId !== was.assetId || now.status !== "ready" || now.newVersion !== null) return null;
  if (versionBeingMade(was)) return was.durationMs === null ? null : { beforeMs: was.durationMs };
  const kept = before.wentLive ?? null;
  return kept !== null && was.durationMs === now.durationMs ? kept : null;
}

/**
 * A read. The lesson keeps the length its live video had before a new version this tab saw go live, and the
 * lesson's followed renders the read shows settled are dropped, so their lesson is no longer read for them.
 */
function read(state: UploadsState, event: Extract<UploadsEvent, { type: "read" }>): UploadsState {
  const { lessonId, sentAt, at, result } = event;
  const status = result.kind === "ok" ? result.status : null;
  const wentLive = wentLiveAfter(own(state.lessons, lessonId) ?? NEW_LESSON, status);
  // Built whole, so a length this read no longer bears out leaves no key behind.
  const lesson: LessonEntry = {
    status, sentAt, nextReadAt: at + POLL_MS, missing: result.kind === "missing", ...(wentLive === null ? {} : { wentLive }),
  };
  const next: UploadsState = { ...state, lessons: { ...state.lessons, [lessonId]: lesson } };
  const settled = (assetId: string, render: FollowedRender): boolean =>
    render.lessonId === lessonId && renderSettled(lesson, assetId, render.requestedAt);
  const following = Object.entries(next.renders).filter(([assetId, render]) => !settled(assetId, render));
  return following.length === Object.keys(next.renders).length ? next : { ...next, renders: Object.fromEntries(following) };
}

/** A 429 pauses every read for its wait, held to 5 to 60 seconds; 60 when it doesn't read. A pause is never shortened. */
function limited(state: UploadsState, event: Extract<UploadsEvent, { type: "limited" }>): UploadsState {
  const waitMs = Math.min(LIMIT_WAIT_MS, Math.max(POLL_MS, event.waitMs ?? LIMIT_WAIT_MS));
  const pausedUntil = Math.max(state.pausedUntil, event.at + waitMs);
  return pausedUntil === state.pausedUntil ? state : { ...state, pausedUntil };
}

/** The state after the event: a new object when anything changed, the very same one otherwise. */
export function applyUploadsEvent(state: UploadsState, event: UploadsEvent): UploadsState {
  switch (event.type) {
    case "started":
      return started(state, event);
    case "progressed":
      return progressed(state, event);
    case "finished":
      return finished(state, event);
    case "watched":
      return watched(state, event.lessonId);
    case "unwatched":
      return unwatched(state, event.lessonId);
    case "read":
      return read(state, event);
    case "read_failed":
      return withLesson(state, event.lessonId, { nextReadAt: event.at + POLL_MS });
    case "limited":
      return limited(state, event);
    case "restarted":
      return restarted(state, event);
    case "discarded":
      return discarded(state, event);
    case "dismissed":
      return dismissed(state, event.assetId);
    case "due":
      return dueNow(state, event.lessonId, event.at);
    case "render_requested":
      return renderRequested(state, event);
  }
}

/**
 * Whether the asset's render has settled: a read sent at or after the moment (the upload's finish, or the request
 * of a render this tab asked for: Try again's or a new version's) shows no pending upload, another asset's, a
 * status past processing, or the lesson missing.
 * A read sent before that can show no pending upload yet, or the failure Try again answered, and in dev the
 * read is what brings the render up to date (route.ts:1-7), so stopping early would leave the video never going live.
 */
function settledSince(lesson: LessonEntry | undefined, assetId: string, since: number): boolean {
  if (lesson === undefined || lesson.sentAt === null || lesson.sentAt < since) return false;
  const pending = lesson.status?.pending ?? null;
  return lesson.missing || pending === null || pending.assetId !== assetId || !WAITING.has(pending.status);
}

/**
 * Whether a render this tab asked for has settled. As the lesson's pending upload it settles as an uploaded
 * upload does. As the lesson's live video it is a new version, and it settles once a read sent since shows
 * none being made: it went live, or it failed. In dev that read is also what makes it live, so stopping while
 * one is being made would leave learners on the old version.
 */
function renderSettled(lesson: LessonEntry, assetId: string, since: number): boolean {
  if (!settledSince(lesson, assetId, since)) return false;
  const live = lesson.status?.live ?? null;
  return live === null || live.assetId !== assetId || !versionBeingMade(live);
}

const hasSettled = (state: UploadsState, upload: UploadEntry): boolean =>
  upload.uploadedAt !== null && settledSince(own(state.lessons, upload.lessonId), upload.assetId, upload.uploadedAt);

const needsRead = (state: UploadsState, upload: UploadEntry): boolean =>
  upload.state === "sending" || (upload.state === "uploaded" && !hasSettled(state, upload));

/**
 * Every lesson that needs reading, once each: the watched ones, then those of uploads still sending or settling,
 * then those of the renders this tab asked for (Try again's, or a new version), which a settling read drops.
 */
function lessonsNeeded(state: UploadsState): readonly string[] {
  const uploading = Object.values(state.uploads).filter((upload) => needsRead(state, upload)).map((upload) => upload.lessonId);
  const following = Object.values(state.renders).map((render) => render.lessonId);
  return [...new Set([...Object.keys(state.watching), ...uploading, ...following])];
}

const dueAt = (state: UploadsState, lessonId: string): number => own(state.lessons, lessonId)?.nextReadAt ?? 0;

/** The lessons to read now: due, not paused by a 429, and with no read on its way. */
export function lessonsToRead(state: UploadsState, now: number, inFlight: ReadonlySet<string>): readonly string[] {
  if (now < state.pausedUntil) return [];
  return lessonsNeeded(state).filter((lessonId) => !inFlight.has(lessonId) && dueAt(state, lessonId) <= now);
}

/** When the next read is due, no earlier than a 429's pause ends; null when nothing needs reading but what is on its way. */
export function nextReadAt(state: UploadsState, inFlight: ReadonlySet<string>): number | null {
  const due = lessonsNeeded(state).filter((lessonId) => !inFlight.has(lessonId)).map((lessonId) => dueAt(state, lessonId));
  return due.length === 0 ? null : Math.max(state.pausedUntil, Math.min(...due));
}

/**
 * Whose uploads the provider runs: the user's id for a tutor or an admin (super admins are admins,
 * roles.ts:56) whose id is a positive safe integer, the server's own rule (access.ts:21). Null for
 * anyone else, and with no one signed in.
 */
export function uploadsOwnerOf(user: UserState | null): number | null {
  if (user === null || (user.role !== "tutor" && user.role !== "admin")) return null;
  return Number.isSafeInteger(user.id) && user.id > 0 ? user.id : null;
}
