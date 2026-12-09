// What the recorder shows after Stop with lecture video on (plan task 3.3a): the lesson's find from its own status
// reads, when it watches the lesson, whether a read sent since Stop has answered (S12), the frame in decision 13's
// order, what Use this take replaces and whether it asks U6 m first (S4, S5), when the take is at risk (decision 6),
// and the recorder's state after a press and after each outcome (decision 7). Lessons, statuses and uploads are
// made up, and the store is 3.2a's real one, driven by hand: nothing calls the network.
import type { StopReason } from "@/lib/media/upload-answers";
import type { TakeOutcome } from "@/lib/uploads/start-take";
import {
  freshSince, lessonFind, takeAfter, takeAsksFirst, takeAtRisk, takeFrame, takePressed, takeReplaces, takeUpload, watchingLesson, FIND_LIMIT_MS,
  NO_TAKE, type LessonFind, type TakeCard, type TakeFrameInput, type TakeState,
} from "@/lib/uploads/take-frame";
import { TAKE_START_REFUSED } from "@/lib/uploads/take-words";
import type { CreateRefusal, LessonEntry, LessonStatus, LiveVideo, PendingUpload, UploadEntry, UploadsEvent, UploadsState } from "@/lib/uploads/types";
import { lessonEntryOf } from "@/lib/uploads/upload-tab-frame";
import { applyUploadsEvent, emptyUploads } from "@/lib/uploads/uploads-store";

const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const LESSON = "intro-course-1764936000000";
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const ENDED_ASSET = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
const TITLES = { title: "Supply chains basics", courseTitle: "Operations 101" };
const LINK_TITLE = "Pricing bread";
const LINES = ["You already have 3 unfinished uploads: in Demand planning, Inventory basics and Course welcome.", "Let one finish, or cancel or discard one, then try again."];

const live = (over: Partial<LiveVideo> = {}): LiveVideo => ({
  status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 2_538_000, assetId: "2d3e4f50-6172-4c83-9d94-e5f607182930", newVersion: null,
  edited: false, canEdit: true, captions: null, captionLengthMs: null, canChangeCaptions: null, ...over,
});
const pending = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  assetId: ASSET, status: "processing", renderStatus: "submitted", error: null, source: "file", fileName: "lecture.mp4",
  sizeBytes: 3000, uploadedBytes: 3000, createdAt: "2026-12-05T11:59:00.000Z", expired: false, mine: true, ...over,
});
const statusOf = (waiting: PendingUpload | null, shown: LiveVideo | null = null): LessonStatus => ({ lesson: TITLES, live: shown, pending: waiting });
/** The take's upload in this tab's provider, sending by default. Every entry carries startBytes. */
const upload = (over: Partial<UploadEntry> = {}): UploadEntry => ({
  assetId: ASSET, lessonId: LESSON, fileName: "pricing-bread-recording.webm", sizeBytes: 3000, source: "recording", state: "sending", uploadedBytes: 0,
  startBytes: 0, failure: null, done: [], startedAt: T, uploadedAt: null, ...over,
});
const refused = (reason: StopReason): UploadEntry =>
  upload({ state: "refused", failure: { kind: "refused", reason, rejectReason: null, httpStatus: 409 } });
const stopped = (why: "network" | "signed_out" | "locked"): UploadEntry =>
  upload({ state: "stopped", failure: { kind: "stopped", why, reason: why === "locked" ? null : "offline", retryAfterMs: null } });

/** The store after each event, from empty. */
const storeAfter = (events: readonly UploadsEvent[]): UploadsState => events.reduce(applyUploadsEvent, emptyUploads());
const watched: UploadsEvent = { type: "watched", lessonId: LESSON };
const answeredAt = (sentAt: number, status: LessonStatus | null): UploadsEvent =>
  ({ type: "read", lessonId: LESSON, sentAt, at: sentAt + 300, result: status === null ? { kind: "missing" } : { kind: "ok", status } });
const failedAt = (at: number): UploadsEvent => ({ type: "read_failed", lessonId: LESSON, at });
/** The lesson as the recorder tab's provider holds it after the events. */
const entryAfter = (events: readonly UploadsEvent[]): LessonEntry | null => lessonEntryOf(storeAfter(events), LESSON);

const FINDING: LessonFind = { kind: "finding" };
const MISSING: LessonFind = { kind: "missing" };
const FOUND: LessonFind = { kind: "found", status: statusOf(null) };
const BASE: TakeFrameInput = { card: null, upload: null, find: FOUND, starting: false, fresh: true, linkTitle: LINK_TITLE };
const frame = (over: Partial<TakeFrameInput>) => takeFrame({ ...BASE, ...over });
const CONFLICT: TakeCard = { kind: "conflict", otherAssetId: OTHER_ASSET };
const TOO_MANY: TakeCard = { kind: "too_many", lines: LINES };
const refusal = (httpStatus: number, error: string): CreateRefusal => ({ httpStatus, error, code: null, retryAfterMs: null, extra: {} });

describe("the recorder's take", () => {
  it("lessonFind: found on a 200; can't be found at once with no lesson id, or once the 10-second window passes without a 200", () => {
    expect(FIND_LIMIT_MS).toBe(10_000);
    // No lesson in the link: can't be found at once, whatever the reads, with or without a watch.
    expect([lessonFind("", null, null, T), lessonFind("", null, T, T), lessonFind("", entryAfter([watched, answeredAt(T, statusOf(null))]), T, T)])
      .toEqual([MISSING, MISSING, MISSING]);
    // Before the watch starts, the window hasn't begun.
    expect(lessonFind(LESSON, null, null, T + 60_000)).toEqual(FINDING);
    // A 200 finds it, with the lesson's titles and status, inside the window or long after it.
    const ok = entryAfter([watched, answeredAt(T + 1000, statusOf(null, live()))]);
    expect(lessonFind(LESSON, ok, T, T + 1300)).toEqual({ kind: "found", status: statusOf(null, live()) });
    expect(lessonFind(LESSON, ok, T, T + 60_000)).toMatchObject({ kind: "found", status: { lesson: TITLES } });
    // No read yet, failed reads, or 404s while the draft saves: still being found until the window ends, then not found,
    // from exactly 10 seconds after the watch began.
    const waits: ReadonlyArray<readonly [string, LessonEntry | null]> = [
      ["no read yet", entryAfter([watched])],
      ["no entry", null],
      ["failed reads", entryAfter([watched, failedAt(T + 5000), failedAt(T + 9000)])],
      ["404s", entryAfter([watched, answeredAt(T, null), answeredAt(T + 5000, null)])],
    ];
    const at = (now: number) => waits.map(([name, entry]) => [name, lessonFind(LESSON, entry, T, now)]);
    expect(at(T + FIND_LIMIT_MS - 1)).toEqual(waits.map(([name]) => [name, FINDING]));
    expect(at(T + FIND_LIMIT_MS)).toEqual(waits.map(([name]) => [name, MISSING]));
    // A 404 then a 200, as when the lesson tab's draft save lands: found.
    const saved = entryAfter([watched, answeredAt(T, null), answeredAt(T + 5000, statusOf(null))]);
    expect(lessonFind(LESSON, saved, T, T + 5300)).toEqual({ kind: "found", status: statusOf(null) });
    expect(lessonFind(LESSON, saved, T, T + 20_000)).toMatchObject({ kind: "found" });
    // A 404 after a 200: the lesson is gone. Inside the window it is still being looked for; at or after it, not found.
    const gone = (sentAt: number) => entryAfter([watched, answeredAt(T, statusOf(null)), answeredAt(sentAt, null)]);
    expect(lessonFind(LESSON, gone(T + 5000), T, T + 5300)).toEqual(FINDING);
    expect(lessonFind(LESSON, gone(T + FIND_LIMIT_MS), T, T + FIND_LIMIT_MS + 300)).toEqual(MISSING);
    // A failed read after a 200 leaves the lesson found: the store keeps the last answer.
    expect(lessonFind(LESSON, entryAfter([watched, answeredAt(T, statusOf(null)), failedAt(T + 5000)]), T, T + 60_000)).toMatchObject({ kind: "found" });
  });

  it("the recorder watches its lesson until it is found, and again from Stop", () => {
    const watching = (over: Partial<Parameters<typeof watchingLesson>[0]>) =>
      watchingLesson({ lectureVideoOn: true, lessonId: LESSON, afterStop: false, found: false, ...over });
    const phases = [false, true].flatMap((afterStop) => [false, true].map((found) => ({ afterStop, found })));
    // Never with lecture video off, or with no lesson in the link.
    expect(phases.map((phase) => watching({ ...phase, lectureVideoOn: false }))).toEqual([false, false, false, false]);
    expect(phases.map((phase) => watching({ ...phase, lessonId: "" }))).toEqual([false, false, false, false]);
    // Until it is found, whatever the phase, so a lesson saved later is still found.
    expect([watching({ found: false }), watching({ found: false, afterStop: true })]).toEqual([true, true]);
    // Once found, not while the take records (an hour's take would cost 720 reads), and again from Stop.
    expect([watching({ found: true }), watching({ found: true, afterStop: true })]).toEqual([false, true]);
  });

  it("Use this take waits for a read sent since Stop", () => {
    const stoppedAt = T + 60_000;
    const choose = (entry: LessonEntry | null) =>
      frame({ find: lessonFind(LESSON, entry, T, stoppedAt + 3000), fresh: freshSince(entry, stoppedAt) });
    // The read the lesson was found by predates the take: busy, and no words (C-R7).
    const before = entryAfter([watched, answeredAt(T + 1000, statusOf(null))]);
    expect(choose(before)).toEqual({ kind: "choose", find: { kind: "found", status: statusOf(null) }, busy: true });
    // A read sent at Stop, or after, has answered: on.
    expect(choose(entryAfter([watched, answeredAt(T + 1000, statusOf(null)), answeredAt(stoppedAt, statusOf(null))]))).toMatchObject({ busy: false });
    expect(choose(entryAfter([watched, answeredAt(T + 1000, statusOf(null)), answeredAt(stoppedAt + 1, statusOf(null))]))).toMatchObject({ busy: false });
    // One sent a moment before Stop doesn't count, and a failed read leaves sentAt as it was: still busy.
    expect(choose(entryAfter([watched, answeredAt(stoppedAt - 1, statusOf(null))]))).toMatchObject({ busy: true });
    expect(choose(entryAfter([watched, answeredAt(T + 1000, statusOf(null)), failedAt(stoppedAt + 5000)]))).toMatchObject({ busy: true });
    // Nothing read, or no Stop yet: nothing fresh.
    expect([freshSince(null, stoppedAt), freshSince(entryAfter([watched]), stoppedAt), freshSince(before, null)]).toEqual([false, false, false]);
  });

  it("takeFrame picks the card, R2, R3, the replaced card, the ended card or R1, in that order", () => {
    const uploaded = upload({ state: "uploaded", uploadedBytes: 3000, uploadedAt: T + 9000 });
    const canceled = upload({ state: "canceled" });
    const ends: readonly UploadEntry[] = [
      ...(["rejected", "expired", "upload_gone", "forbidden", "not_found", "wrong_state", "storage_refused", "unexpected"] as const).map(refused),
      stopped("network"), stopped("signed_out"), stopped("locked"),
    ];
    const everyUpload = [null, upload(), uploaded, refused("replaced"), canceled, ...ends];
    // 1. A card beats any entry: R2's first card, or U6 f's.
    expect(everyUpload.map((entry) => frame({ card: CONFLICT, upload: entry }))).toEqual(everyUpload.map(() => ({ kind: "conflict", otherAssetId: OTHER_ASSET })));
    expect(everyUpload.map((entry) => frame({ card: TOO_MANY, upload: entry }))).toEqual(everyUpload.map(() => ({ kind: "too_many", lines: LINES })));
    // 2. The take sending: R2, to the lesson the read found, or to the link's title when it hasn't been found.
    expect(frame({ upload: upload() })).toEqual({ kind: "uploading", upload: upload(), title: TITLES.title });
    expect([FINDING, MISSING].map((find) => frame({ upload: upload(), find }))).toEqual([FINDING, MISSING].map(() => ({ kind: "uploading", upload: upload(), title: LINK_TITLE })));
    // 3. Uploaded: R3.
    expect(frame({ upload: uploaded })).toEqual({ kind: "uploaded", title: TITLES.title });
    expect(frame({ upload: uploaded, find: MISSING })).toEqual({ kind: "uploaded", title: LINK_TITLE });
    // 4. Refused because a newer video replaced it: R2's second card.
    expect(frame({ upload: refused("replaced") })).toEqual({ kind: "replaced" });
    // 5. Any other refusal and every stop: the ended card (C-R4), naming the upload Try again replaces, busy while its press is out.
    expect(ends.map((entry) => frame({ upload: entry }))).toEqual(ends.map(() => ({ kind: "ended", assetId: ASSET, busy: false })));
    expect(frame({ upload: stopped("network"), starting: true })).toEqual({ kind: "ended", assetId: ASSET, busy: true });
    // 6. Canceled, or no upload: R1 with the lesson's find, busy while a press is out or, once found, until a read since Stop answers.
    expect(frame({ upload: canceled })).toEqual({ kind: "choose", find: FOUND, busy: false });
    expect(frame({})).toEqual({ kind: "choose", find: FOUND, busy: false });
    expect([frame({ starting: true }), frame({ fresh: false })].map((shown) => shown.kind === "choose" && shown.busy)).toEqual([true, true]);
    // Being found or not found isn't busy: its button is off for that reason instead.
    expect([FINDING, MISSING].map((find) => frame({ find, fresh: false }))).toEqual([FINDING, MISSING].map((find) => ({ kind: "choose", find, busy: false })));
    expect(frame({ find: MISSING, starting: true })).toEqual({ kind: "choose", find: MISSING, busy: true });
  });

  it("takeUpload reads the take's upload by its own key only", () => {
    const state = storeAfter([{ type: "started", upload: { assetId: ASSET, lessonId: LESSON, fileName: "take.webm", sizeBytes: 3000, source: "recording" }, at: T }]);
    expect(takeUpload(state, ASSET)).toMatchObject({ assetId: ASSET, state: "sending", source: "recording" });
    // No start yet, another asset, or a key on Object's prototype: nothing.
    expect([takeUpload(state, null), takeUpload(state, OTHER_ASSET), takeUpload(state, "constructor")]).toEqual([null, null, null]);
  });

  it("takeReplaces names the pending upload only past uploading, or expired", () => {
    expect([takeReplaces(null), takeReplaces(statusOf(null)), takeReplaces(statusOf(null, live()))]).toEqual([null, null, null]);
    // Uploaded or processing (after U6 m), failed (it blocks) or rejected (harmless): named.
    const named = ["uploaded", "processing", "failed", "rejected"] as const;
    expect(named.map((status) => [status, takeReplaces(statusOf(pending({ status })))])).toEqual(named.map((status) => [status, ASSET]));
    // Still taking parts: replaced only through R2's conflict card, never silently, unless past its 3 days.
    const unfinished = ["awaiting_upload", "uploading"] as const;
    expect(unfinished.map((status) => [status, takeReplaces(statusOf(pending({ status })))])).toEqual(unfinished.map((status) => [status, null]));
    expect(unfinished.map((status) => [status, takeReplaces(statusOf(pending({ status, expired: true })))])).toEqual(unfinished.map((status) => [status, ASSET]));
    // Quarantined: never named.
    expect(takeReplaces(statusOf(pending({ status: "quarantined" })))).toBeNull();
  });

  it("takeAsksFirst: a saved YouTube video, or what 3.2d2's rule counts", () => {
    // The brief's flag alone asks: the status says nothing about YouTube.
    expect([takeAsksFirst(true, null), takeAsksFirst(true, statusOf(null)), takeAsksFirst(true, statusOf(pending({ status: "uploading" })))]).toEqual([true, true, true]);
    // A live video, or a pending upload that is uploaded or processing.
    const asks = [statusOf(null, live()), statusOf(null, live({ status: "processing" })), statusOf(pending({ status: "uploaded" })), statusOf(pending())];
    expect(asks.map((status) => takeAsksFirst(false, status))).toEqual([true, true, true, true]);
    // Not an unfinished upload (R2's conflict card asks then), a failed, rejected or expired one, or nothing.
    const quiet = [
      null, statusOf(null), statusOf(pending({ status: "awaiting_upload" })), statusOf(pending({ status: "uploading" })), statusOf(pending({ status: "failed" })),
      statusOf(pending({ status: "rejected" })), statusOf(pending({ status: "uploading", expired: true })),
    ];
    expect(quiet.map((status) => takeAsksFirst(false, status))).toEqual(quiet.map(() => false));
  });

  it("takeAtRisk: from Stop until the take is uploaded, with lecture video on", () => {
    const risk = (over: Partial<Parameters<typeof takeAtRisk>[0]>) => takeAtRisk({ lectureVideoOn: true, stopped: true, hasTake: true, upload: null, ...over });
    // After Stop with a take not yet uploaded: before Use this take, while it sends, or after it stopped, was refused or canceled.
    const atRisk = [null, upload(), stopped("network"), refused("not_found"), upload({ state: "canceled" })];
    expect(atRisk.map((entry) => risk({ upload: entry }))).toEqual(atRisk.map(() => true));
    // Uploaded: the server has it.
    expect(risk({ upload: upload({ state: "uploaded", uploadedAt: T }) })).toBe(false);
    // Never with lecture video off, with no take, or before Stop.
    expect([risk({ lectureVideoOn: false }), risk({ hasTake: false }), risk({ stopped: false })]).toEqual([false, false, false]);
  });

  it("a press clears the last card and red line, and each outcome leaves the take's upload, a card or a red line", () => {
    expect(NO_TAKE).toEqual({ assetId: null, card: null, refusal: null });
    expect(Object.isFrozen(NO_TAKE)).toBe(true);
    // A press, or a card's button that starts again, first drops the last card and red line, as prepareUpload does.
    const shown: TakeState = { assetId: ENDED_ASSET, card: TOO_MANY, refusal: TAKE_START_REFUSED.failed };
    expect(takePressed(shown)).toEqual({ assetId: ENDED_ASSET, card: null, refusal: null });
    const after = (outcome: TakeOutcome, state: TakeState = { assetId: ENDED_ASSET, card: null, refusal: null }) => takeAfter(state, outcome);
    // Started: the new upload is the take's, and R2 follows it.
    expect(after({ kind: "started", assetId: ASSET })).toEqual({ assetId: ASSET, card: null, refusal: null });
    // A card: R2's first card, or U6 f's, over whatever the take's last upload shows.
    expect(after({ kind: "conflict", otherAssetId: OTHER_ASSET })).toEqual({ assetId: ENDED_ASSET, card: CONFLICT, refusal: null });
    expect(after({ kind: "too_many", lines: LINES })).toEqual({ assetId: ENDED_ASSET, card: TOO_MANY, refusal: null });
    // A refused start: C-R3's red line, the take's last upload kept, so the ended card's Try again still replaces it.
    expect(after({ kind: "start_failed", refusal: refusal(503, "Lecture video is switched off.") }))
      .toEqual({ assetId: ENDED_ASSET, card: null, refusal: "Lecture video is switched off." });
    expect(after({ kind: "start_failed", refusal: null })).toEqual({ assetId: ENDED_ASSET, card: null, refusal: TAKE_START_REFUSED.noAnswer });
    // Keep the current video: back to R1 with the take, never to an end card whose Try again would replace without asking.
    expect(after({ kind: "kept" }, { assetId: ENDED_ASSET, card: CONFLICT, refusal: TAKE_START_REFUSED.failed })).toEqual(NO_TAKE);
    // A recorder closed meanwhile changes nothing.
    expect(after({ kind: "closed" }, shown)).toBe(shown);
  });
});
