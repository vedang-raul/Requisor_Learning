// The uploads provider's store (plan task 3.2a, decision 8): pure and immutable. It hands back the
// very same object for an event that changes nothing, so useSyncExternalStore renders only on a
// real change. Every state and event handed in is deep-frozen first, so a change made in place
// throws instead of passing. 3.2d1 adds a Retry's restart, Cancel upload's discard, OK on an end
// card, a lesson read at once, and a new start dropping the lesson's ended uploads. 3.2d2 follows a
// Try again's render until a read sent since the request shows it settled. 3.2e-F1 keeps a stop's or
// an abort's unreported parts beside done, until a run starts or the upload is cancelled.
import type { PartRecord } from "@/lib/media/parts";
import type { UserState } from "@/lib/types";
import type { LessonStatus, PendingUpload, RunOutcome, UploadsEvent, UploadsState } from "@/lib/uploads/types";
import { progressLine } from "@/lib/uploads/upload-words";
import {
  applyUploadsEvent, emptyUploads, lessonsToRead, LIMIT_WAIT_MS, nextReadAt, POLL_MS, uploadsOwnerOf,
} from "@/lib/uploads/uploads-store";

const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const THIRD_ASSET = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
const LESSON = "intro-course-lesson-1";
const OTHER_LESSON = "intro-course-lesson-2";
const SIZE = 1000;
// Friday 4 December 2026, 12:00:00 UTC.
const T = Date.UTC(2026, 11, 4, 12, 0, 0);
const NONE: ReadonlySet<string> = new Set<string>();

const PART_1: PartRecord = { partNumber: 1, etag: "0a1b2c3d", size: 600 };
const PART_2: PartRecord = { partNumber: 2, etag: "4e5f6a7b", size: 400 };

/** Freezes a value and everything in it, so any write into it throws in strict mode. */
function deepFreeze<V>(value: V): V {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const apply = (state: UploadsState, event: UploadsEvent): UploadsState => applyUploadsEvent(deepFreeze(state), deepFreeze(event));
const applyAll = (state: UploadsState, ...events: readonly UploadsEvent[]): UploadsState => events.reduce(apply, state);

const started = (assetId = ASSET, lessonId = LESSON, at = T): UploadsEvent =>
  ({ type: "started", upload: { assetId, lessonId, fileName: "lecture.mp4", sizeBytes: SIZE, source: "file" }, at });
const progressed = (uploadedBytes: number, assetId = ASSET): UploadsEvent => ({ type: "progressed", assetId, uploadedBytes });
const finished = (outcome: RunOutcome, at = T + 1000, assetId = ASSET): UploadsEvent => ({ type: "finished", assetId, outcome, at });
const watched = (lessonId = LESSON): UploadsEvent => ({ type: "watched", lessonId });
const unwatched = (lessonId = LESSON): UploadsEvent => ({ type: "unwatched", lessonId });
const readOk = (status: LessonStatus, sentAt: number, at = sentAt + 100, lessonId = LESSON): UploadsEvent =>
  ({ type: "read", lessonId, sentAt, at, result: { kind: "ok", status } });
const readMissing = (sentAt: number, at = sentAt + 100, lessonId = LESSON): UploadsEvent =>
  ({ type: "read", lessonId, sentAt, at, result: { kind: "missing" } });
const readFailed = (at: number, lessonId = LESSON): UploadsEvent => ({ type: "read_failed", lessonId, at });
const limited = (at: number, waitMs: number | null): UploadsEvent => ({ type: "limited", at, waitMs });

const PENDING: PendingUpload = {
  assetId: ASSET, status: "processing", renderStatus: "submitted", error: null, source: "file", fileName: "lecture.mp4",
  sizeBytes: SIZE, uploadedBytes: SIZE, createdAt: "2026-12-04T11:59:00.000Z", expired: false, mine: true,
};
const statusWith = (pending: PendingUpload | null): LessonStatus =>
  ({ lesson: { title: "Week 1", courseTitle: "Intro" }, live: null, pending });

const UPLOADED: RunOutcome = { kind: "uploaded" };
const REFUSED: RunOutcome = { kind: "refused", reason: "forbidden", rejectReason: "too_long", httpStatus: 403, done: [PART_1] };
const STOPPED: RunOutcome = { kind: "stopped", why: "network", reason: "rate_limited", retryAfterMs: 7000, done: [PART_1, PART_2] };
const CANCELED: RunOutcome = { kind: "canceled", done: [PART_2] };
// The connection dropped with part 1 held: Retry carries on from its 600 bytes.
const OFFLINE: RunOutcome = { kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [PART_1] };
// The same stop with part 2 stored too, which no call reported.
const OFFLINE_UNREPORTED: RunOutcome = { kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [PART_1], unreported: [PART_2] };
const WRONG_STATE: RunOutcome = { kind: "refused", reason: "wrong_state", rejectReason: null, httpStatus: 409, done: [] };

const restarted = (at: number, assetId = ASSET): UploadsEvent => ({ type: "restarted", assetId, at });
const discarded = (at: number, assetId = ASSET, lessonId = LESSON): UploadsEvent => ({ type: "discarded", assetId, lessonId, at });
const dismissed = (assetId = ASSET): UploadsEvent => ({ type: "dismissed", assetId });
const due = (at: number, lessonId = LESSON): UploadsEvent => ({ type: "due", lessonId, at });
const renderRequested = (at: number, assetId = ASSET, lessonId = LESSON): UploadsEvent => ({ type: "render_requested", assetId, lessonId, at });
// U6 g: the lesson's pending upload, failed to process.
const FAILED_PENDING: PendingUpload = { ...PENDING, status: "failed", renderStatus: "error", error: "The video couldn't be sent for processing. Try again." };

const sending = (): UploadsState => apply(emptyUploads(), started());

describe("the uploads store", () => {
  it("starts with nothing held, read or paused", () => {
    expect(emptyUploads()).toEqual({ uploads: {}, lessons: {}, watching: {}, pausedUntil: 0, renders: {} });
    expect(lessonsToRead(emptyUploads(), T, NONE)).toEqual([]);
    expect(nextReadAt(emptyUploads(), NONE)).toBeNull();
    expect([POLL_MS, LIMIT_WAIT_MS]).toEqual([5000, 60_000]);
  });

  it("holds a started upload as sending, once", () => {
    const state = sending();
    expect(state.uploads).toEqual({
      [ASSET]: {
        assetId: ASSET, lessonId: LESSON, fileName: "lecture.mp4", sizeBytes: SIZE, source: "file", state: "sending", uploadedBytes: 0,
        startBytes: 0, failure: null, done: [], startedAt: T, uploadedAt: null,
      },
    });
    // Starting nothing new: the asset is held already, whatever the event says.
    expect(apply(state, started(ASSET, OTHER_LESSON, T + 5))).toBe(state);
  });

  it("moves progress only for a sending upload, in whole bytes within its size, and takes a dip", () => {
    const bytesAfter = (state: UploadsState, value: number): number => apply(state, progressed(value)).uploads[ASSET].uploadedBytes;
    const state = apply(sending(), progressed(300));
    expect([-5, 2.7, SIZE + 1, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY].map((value) => bytesAfter(state, value)))
      .toEqual([0, 2, SIZE, 0, SIZE]);
    // 3.1 counts the bytes of PUTs in flight, so the figure falls back when a try fails.
    expect(applyAll(sending(), progressed(600), progressed(400)).uploads[ASSET].uploadedBytes).toBe(400);
    // The same figure, a figure that isn't a number, an unknown upload and a finished one change nothing.
    expect(apply(state, progressed(300))).toBe(state);
    expect(apply(state, progressed(Number.NaN))).toBe(state);
    expect(apply(state, progressed(500, OTHER_ASSET))).toBe(state);
    const ended = apply(state, finished(STOPPED));
    expect(apply(ended, progressed(900))).toBe(ended);
  });

  it("an uploaded upload holds all its bytes, and its lesson is read at once", () => {
    const state = applyAll(sending(), progressed(300), finished(UPLOADED, T + 1000));
    expect(state.uploads[ASSET]).toMatchObject({ state: "uploaded", uploadedBytes: SIZE, failure: null, done: [], uploadedAt: T + 1000 });
    expect(state.lessons[LESSON]).toEqual({ status: null, sentAt: null, nextReadAt: T + 1000, missing: false });
    expect(lessonsToRead(state, T + 1000, NONE)).toEqual([LESSON]);
    // A lesson read 4 seconds ago is read again at once, keeping what it knew.
    const read = applyAll(sending(), readOk(statusWith(PENDING), T - 4100), finished(UPLOADED, T));
    expect(read.lessons[LESSON]).toEqual({ status: statusWith(PENDING), sentAt: T - 4100, nextReadAt: T, missing: false });
  });

  it("keeps why an upload ended, and the parts the server holds", () => {
    const base = apply(sending(), progressed(450));
    const entry = (outcome: RunOutcome) => apply(base, finished(outcome)).uploads[ASSET];
    expect(entry(REFUSED)).toMatchObject({
      state: "refused", uploadedBytes: 450, failure: { kind: "refused", reason: "forbidden", rejectReason: "too_long", httpStatus: 403 },
      done: [PART_1], uploadedAt: null,
    });
    expect(entry(STOPPED)).toMatchObject({
      state: "stopped", failure: { kind: "stopped", why: "network", reason: "rate_limited", retryAfterMs: 7000 }, done: [PART_1, PART_2],
    });
    expect(entry(CANCELED)).toMatchObject({ state: "canceled", failure: null, done: [PART_2] });
    // The failure holds the outcome's fields less its done, nothing more.
    expect(entry(REFUSED).failure).toStrictEqual({ kind: "refused", reason: "forbidden", rejectReason: "too_long", httpStatus: 403 });
    expect(entry(STOPPED).failure).toStrictEqual({ kind: "stopped", why: "network", reason: "rate_limited", retryAfterMs: 7000 });
    const locked: RunOutcome = { kind: "stopped", why: "locked", reason: null, retryAfterMs: null, done: [] };
    expect(entry(locked)).toMatchObject({ state: "stopped", failure: { kind: "stopped", why: "locked", reason: null, retryAfterMs: null }, done: [] });
  });

  it("ignores a finish for an upload that isn't sending", () => {
    const empty = emptyUploads();
    expect(apply(empty, finished(UPLOADED))).toBe(empty);
    const state = apply(sending(), finished(STOPPED));
    for (const outcome of [UPLOADED, REFUSED, STOPPED, CANCELED]) expect(apply(state, finished(outcome, T + 9000))).toBe(state);
    const uploaded = apply(sending(), finished(UPLOADED, T + 1000));
    expect(apply(uploaded, finished(UPLOADED, T + 9000))).toBe(uploaded);
  });

  it("counts watchers per lesson", () => {
    const once = apply(emptyUploads(), watched());
    const twice = apply(once, watched());
    expect(once.watching).toEqual({ [LESSON]: 1 });
    expect(twice.watching).toEqual({ [LESSON]: 2 });
    // A first watch makes the lesson due at once.
    expect(once.lessons[LESSON]).toEqual({ status: null, sentAt: null, nextReadAt: 0, missing: false });
    expect(lessonsToRead(once, T, NONE)).toEqual([LESSON]);
    const down = apply(twice, unwatched());
    expect(down.watching).toEqual({ [LESSON]: 1 });
    const gone = apply(down, unwatched());
    expect(gone.watching).toEqual({});
    expect(Object.hasOwn(gone.watching, LESSON)).toBe(false);
    // Never below 0.
    expect(apply(gone, unwatched())).toBe(gone);
    // The lesson keeps what it knew, and a later watch doesn't make it due early.
    const read = applyAll(once, readOk(statusWith(null), T), unwatched(), watched());
    expect(read.lessons[LESSON]).toEqual({ status: statusWith(null), sentAt: T, nextReadAt: T + 100 + POLL_MS, missing: false });
    expect(lessonsToRead(read, T + 100, NONE)).toEqual([]);
    // Entries are read by own key only, so a lesson id such as "constructor" never finds Object's.
    const odd = apply(emptyUploads(), { type: "watched", lessonId: "constructor" });
    expect(odd.watching).toEqual({ constructor: 1 });
    expect([Object.hasOwn(odd.lessons, "constructor"), odd.lessons["constructor"]])
      .toEqual([true, { status: null, sentAt: null, nextReadAt: 0, missing: false }]);
  });

  it("a read keeps the status and when it was sent, and the next is due 5 seconds later", () => {
    const state = applyAll(emptyUploads(), watched(), readOk(statusWith(PENDING), T, T + 300));
    expect(state.lessons[LESSON]).toEqual({ status: statusWith(PENDING), sentAt: T, nextReadAt: T + 300 + POLL_MS, missing: false });
    // A read for a lesson the store had no entry for makes one.
    expect(apply(emptyUploads(), readOk(statusWith(null), T, T + 300, OTHER_LESSON)).lessons[OTHER_LESSON])
      .toEqual({ status: statusWith(null), sentAt: T, nextReadAt: T + 300 + POLL_MS, missing: false });
  });

  it("a 404 marks the lesson missing; a failed read keeps the last good status", () => {
    const good = applyAll(emptyUploads(), watched(), readOk(statusWith(PENDING), T));
    const failed = apply(good, readFailed(T + 5200));
    expect(failed.lessons[LESSON]).toEqual({ status: statusWith(PENDING), sentAt: T, nextReadAt: T + 5200 + POLL_MS, missing: false });
    const missing = apply(failed, readMissing(T + 10_200, T + 10_300));
    expect(missing.lessons[LESSON]).toEqual({ status: null, sentAt: T + 10_200, nextReadAt: T + 10_300 + POLL_MS, missing: true });
    // A watched lesson that is missing is still read: the wizard watches a lesson before its first save.
    expect(lessonsToRead(missing, T + 10_300 + POLL_MS, NONE)).toEqual([LESSON]);
    const back = apply(missing, readOk(statusWith(null), T + 15_300));
    expect(back.lessons[LESSON]).toMatchObject({ status: statusWith(null), missing: false });
    // A failed read of a lesson with no entry makes one, due 5 seconds on.
    expect(apply(emptyUploads(), readFailed(T, OTHER_LESSON)).lessons[OTHER_LESSON])
      .toEqual({ status: null, sentAt: null, nextReadAt: T + POLL_MS, missing: false });
  });

  it("a 429 pauses every read for 5 to 60 seconds and never shortens a pause", () => {
    const pausedFor = (waitMs: number | null): number => apply(emptyUploads(), limited(T, waitMs)).pausedUntil - T;
    expect([1000, 30_000, 120_000, null, 0].map(pausedFor)).toEqual([5000, 30_000, 60_000, 60_000, 5000]);
    const long = apply(emptyUploads(), limited(T, null));
    expect(apply(long, limited(T + 1000, 1000))).toBe(long);
    expect(apply(long, limited(T, 60_000))).toBe(long);
    // A later, longer one moves it on.
    expect(apply(long, limited(T + 2000, 60_000)).pausedUntil).toBe(T + 62_000);
  });

  it("reads watched lessons and lessons with a sending upload once due, never while paused or on its way", () => {
    const state = applyAll(
      emptyUploads(),
      watched(LESSON),
      started(ASSET, OTHER_LESSON),
      // A second upload on the watched lesson: still one read.
      started(THIRD_ASSET, LESSON),
      // A stopped upload's lesson, not watched: never read.
      started(OTHER_ASSET, "intro-course-lesson-3"),
      finished(STOPPED, T + 10, OTHER_ASSET),
    );
    expect(lessonsToRead(state, T, NONE)).toEqual([LESSON, OTHER_LESSON]);
    expect(lessonsToRead(state, T, new Set([LESSON]))).toEqual([OTHER_LESSON]);
    expect(lessonsToRead(state, T, new Set([LESSON, OTHER_LESSON]))).toEqual([]);
    const read = applyAll(state, readOk(statusWith(null), T, T + 100), readOk(statusWith(PENDING), T, T + 100, OTHER_LESSON));
    expect(lessonsToRead(read, T + 100 + POLL_MS - 1, NONE)).toEqual([]);
    expect(lessonsToRead(read, T + 100 + POLL_MS, NONE)).toEqual([LESSON, OTHER_LESSON]);
    const paused = apply(read, limited(T + 200, 30_000));
    expect(lessonsToRead(paused, T + 30_199, NONE)).toEqual([]);
    expect(lessonsToRead(paused, T + 30_200, NONE)).toEqual([LESSON, OTHER_LESSON]);
  });

  it("reads an uploaded upload's lesson until a read sent after it finished shows it settled", () => {
    const U = T + 1000;
    const uploaded = applyAll(emptyUploads(), started(), finished(UPLOADED, U));
    const stillRead = (state: UploadsState): boolean => lessonsToRead(state, U + 60_000, NONE).includes(LESSON);
    const ok = (pending: PendingUpload | null) => ({ kind: "ok", status: statusWith(pending) }) as const;
    const rows: ReadonlyArray<readonly [label: string, result: Extract<UploadsEvent, { type: "read" }>["result"], settled: boolean]> = [
      ["no pending upload", ok(null), true],
      ["another asset's pending upload", ok({ ...PENDING, assetId: OTHER_ASSET }), true],
      ...(["awaiting_upload", "uploading", "uploaded", "processing"] as const)
        .map((status) => [status, ok({ ...PENDING, status }), false] as const),
      ...(["ready", "failed", "rejected", "quarantined", "deleting", "deleted"] as const)
        .map((status) => [status, ok({ ...PENDING, status }), true] as const),
      ["the lesson missing", { kind: "missing" }, true],
    ];
    expect(rows.map(([label, result]) => [label, stillRead(apply(uploaded, { type: "read", lessonId: LESSON, sentAt: U, at: U + 100, result }))]))
      .toEqual(rows.map(([label, , settled]) => [label, !settled]));
    // Sent before the upload finished, an answer that looks settled doesn't count.
    expect(stillRead(apply(uploaded, readOk(statusWith(null), U - 1, U + 100)))).toBe(true);
    expect(stillRead(apply(uploaded, readMissing(U - 1, U + 100)))).toBe(true);
    // Settled, and nothing else to read: no next read.
    expect(nextReadAt(apply(uploaded, readOk(statusWith(null), U, U + 100)), NONE)).toBeNull();
    // Still processing: read every 5 seconds.
    expect(nextReadAt(apply(uploaded, readOk(statusWith(PENDING), U, U + 100)), NONE)).toBe(U + 100 + POLL_MS);
  });

  it("reads a stopped, refused or canceled upload's lesson only while watched", () => {
    for (const outcome of [STOPPED, REFUSED, CANCELED]) {
      const ended = applyAll(emptyUploads(), started(), finished(outcome));
      expect(lessonsToRead(ended, T + 60_000, NONE)).toEqual([]);
      expect(nextReadAt(ended, NONE)).toBeNull();
      expect(lessonsToRead(apply(ended, watched()), T + 60_000, NONE)).toEqual([LESSON]);
    }
  });

  it("restarted carries on from the done parts", () => {
    const stopped = applyAll(sending(), progressed(800), finished(OFFLINE, T + 1000));
    const again = apply(stopped, restarted(T + 9000));
    // Sending again, with no failure, from the 600 bytes the server holds, and timed from the Retry.
    expect(again.uploads[ASSET]).toEqual({
      ...stopped.uploads[ASSET], state: "sending", failure: null, startBytes: 600, uploadedBytes: 600, startedAt: T + 9000, unreported: [],
    });
    // The parts stay, for the next run to carry on from, and the lesson is read while it sends again.
    expect(again.uploads[ASSET].done).toEqual([PART_1]);
    expect(lessonsToRead(again, T + 9000, NONE)).toEqual([LESSON]);
    // Only a stopped upload restarts: an uploaded, refused, canceled or sending one, or one not held, stays as it is.
    for (const outcome of [UPLOADED, REFUSED, CANCELED]) {
      const ended = apply(sending(), finished(outcome));
      expect(apply(ended, restarted(T + 9000))).toBe(ended);
    }
    const live = sending();
    expect(apply(live, restarted(T + 9000))).toBe(live);
    expect(apply(stopped, restarted(T + 9000, OTHER_ASSET))).toBe(stopped);
  });

  it("discarded cancels and reads the lesson at once", () => {
    const watchedAndRead = (state: UploadsState): UploadsState => applyAll(state, watched(), readOk(statusWith(PENDING), T, T + 100));
    // Cancel upload in U2 or U6 d, and U4's Remove (3.2d2): any upload this tab holds becomes canceled.
    const bases = [sending(), apply(sending(), finished(OFFLINE)), apply(sending(), finished(UPLOADED)), apply(sending(), finished(REFUSED))];
    for (const base of bases) {
      const before = watchedAndRead(base);
      const after = apply(before, discarded(T + 2000));
      expect(after.uploads[ASSET]).toEqual({ ...before.uploads[ASSET], state: "canceled", failure: null, unreported: [] });
      // The lesson is read at once, so the tab shows what the server holds after the DELETE.
      expect(after.lessons[LESSON]).toEqual({ ...before.lessons[LESSON], nextReadAt: T + 2000 });
      expect(lessonsToRead(after, T + 2000, NONE)).toEqual([LESSON]);
    }
    // A canceled upload is no longer followed: an uploaded one's unwatched lesson stops being read.
    const followed = applyAll(emptyUploads(), started(), finished(UPLOADED, T + 1000));
    expect(nextReadAt(followed, NONE)).toBe(T + 1000);
    expect(nextReadAt(apply(followed, discarded(T + 2000)), NONE)).toBeNull();
  });

  it("(f) The layers: the store keeps unreported with done at a stop or an abort, and clears it when a run starts or the upload is cancelled", () => {
    // A stop and an abort keep the parts S3 holds that the server isn't known to have beside done, for a Retry or a
    // resume to hand on.
    const kept = applyAll(sending(), progressed(800), finished(OFFLINE_UNREPORTED, T + 1000));
    expect(kept.uploads[ASSET]).toMatchObject({ state: "stopped", uploadedBytes: 800, done: [PART_1], unreported: [PART_2] });
    const aborted: RunOutcome = { kind: "canceled", done: [PART_2], unreported: [PART_1] };
    expect(apply(sending(), finished(aborted)).uploads[ASSET]).toMatchObject({ state: "canceled", done: [PART_2], unreported: [PART_1] });
    // A new upload has none, and a refusal, which nothing carries on, keeps none.
    expect([sending().uploads[ASSET].unreported, apply(sending(), finished(REFUSED)).uploads[ASSET].unreported]).toEqual([undefined, []]);
    // A Retry's run starts with none, as the controller hands the list to the run, which reports it first. The bar
    // still starts from done's bytes alone, the server's share (decision 6), while the run's own start counts part 2's
    // bytes too, as its first report will. An upload that completes holds none.
    const again = apply(kept, restarted(T + 9000));
    expect(again.uploads[ASSET]).toMatchObject({ state: "sending", startBytes: 1000, uploadedBytes: 600, done: [PART_1], unreported: [] });
    expect(apply(again, finished(UPLOADED, T + 9500)).uploads[ASSET]).toMatchObject({ state: "uploaded", unreported: [] });
    // Cancel upload clears it.
    expect(apply(kept, discarded(T + 2000)).uploads[ASSET]).toMatchObject({ state: "canceled", done: [PART_1], unreported: [] });
  });

  it("after a Retry that hands on unreported parts, U2's time left counts only the bytes the run sends", () => {
    // A 10 000-byte file stops with part 1 recorded and part 2 unreported. The Retry's run counts both from its first
    // report, so 5 seconds on nothing new has gone up and no time shows. A minute on it has sent 500 bytes: 8500 left at
    // that speed is 17 minutes, where counting part 2 as sent would say 9.
    const upload = { assetId: ASSET, lessonId: LESSON, fileName: "lecture.mp4", sizeBytes: 10_000, source: "file" } as const;
    const retried = applyAll(emptyUploads(), { type: "started", upload, at: T }, finished(OFFLINE_UNREPORTED), restarted(T + 9000), progressed(1000));
    expect(progressLine(retried.uploads[ASSET], T + 14_000)).toMatch(/^10% .* 1 MB of 1 MB$/);
    expect(progressLine(apply(retried, progressed(1500)).uploads[ASSET], T + 69_000)).toMatch(/^15% .* about 17 minutes left$/);
  });

  it("discarded for an asset with no entry only makes the lesson due", () => {
    // U4's Remove of an upload another tab sent (3.2d2), or U3's Discard (3.2d3): no entry is made.
    const before = applyAll(emptyUploads(), watched(), readOk(statusWith(PENDING), T, T + 100));
    const after = apply(before, discarded(T + 2000, OTHER_ASSET));
    expect(after.uploads).toEqual({});
    expect(after.lessons[LESSON]).toEqual({ ...before.lessons[LESSON], nextReadAt: T + 2000 });
    expect(lessonsToRead(after, T + 2000, NONE)).toEqual([LESSON]);
  });

  it("due reads at once", () => {
    const before = applyAll(emptyUploads(), watched(), readOk(statusWith(null), T, T + 100));
    expect(lessonsToRead(before, T + 200, NONE)).toEqual([]);
    const after = apply(before, due(T + 200));
    expect(after.lessons[LESSON]).toEqual({ ...before.lessons[LESSON], nextReadAt: T + 200 });
    expect(lessonsToRead(after, T + 200, NONE)).toEqual([LESSON]);
    // A lesson the store had no entry for gets one, due then.
    expect(apply(emptyUploads(), due(T, OTHER_LESSON)).lessons[OTHER_LESSON]).toEqual({ status: null, sentAt: null, nextReadAt: T, missing: false });
  });

  it("dismissed drops an ended entry; a start drops only the lesson's ended entries", () => {
    // OK on an end card drops its upload, so the tab goes on to the status: a refused or canceled one only.
    for (const outcome of [REFUSED, CANCELED]) expect(apply(apply(sending(), finished(outcome)), dismissed()).uploads).toEqual({});
    // A sending, stopped or uploaded upload, or one not held, stays as it is.
    for (const state of [sending(), apply(sending(), finished(STOPPED)), apply(sending(), finished(UPLOADED))]) {
      expect(apply(state, dismissed())).toBe(state);
    }
    const ended = apply(sending(), finished(REFUSED));
    expect(apply(ended, dismissed(OTHER_ASSET))).toBe(ended);
    // A new start for the lesson drops its refused and canceled uploads, so their cards go. Its stopped,
    // uploaded and sending ones stay, and so does another lesson's refused one.
    const [refusedId, canceledId, stoppedId, uploadedId, sendingId, otherId, newId] = [
      "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333",
      "44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555", "66666666-6666-4666-8666-666666666666",
      "77777777-7777-4777-8777-777777777777",
    ];
    const before = applyAll(
      emptyUploads(),
      started(refusedId), finished(REFUSED, T + 1, refusedId),
      started(canceledId), finished(CANCELED, T + 1, canceledId),
      started(stoppedId), finished(STOPPED, T + 1, stoppedId),
      started(uploadedId), finished(UPLOADED, T + 1, uploadedId),
      started(sendingId),
      started(otherId, OTHER_LESSON), finished(REFUSED, T + 1, otherId),
    );
    const after = apply(before, started(newId, LESSON, T + 5000));
    expect(Object.keys(after.uploads).sort()).toEqual([stoppedId, uploadedId, sendingId, otherId, newId].sort());
    for (const id of [stoppedId, uploadedId, sendingId, otherId]) expect(after.uploads[id]).toBe(before.uploads[id]);
  });

  it("a wrong_state refusal reads the lesson at once", () => {
    // The upload takes no more parts: it gets no card, and the status, read at once, shows where it got to.
    const before = applyAll(sending(), watched(), readOk(statusWith(null), T, T + 100));
    const after = apply(before, finished(WRONG_STATE, T + 2000));
    expect(after.uploads[ASSET]).toMatchObject({ state: "refused", failure: { kind: "refused", reason: "wrong_state" } });
    expect(after.lessons[LESSON]).toEqual({ ...before.lessons[LESSON], nextReadAt: T + 2000 });
    expect(lessonsToRead(after, T + 2000, NONE)).toEqual([LESSON]);
    // Any other refusal leaves the next read as it was.
    expect(apply(before, finished(REFUSED, T + 2000)).lessons[LESSON]).toEqual(before.lessons[LESSON]);
  });

  it("a requested render is followed until a read since settles it", () => {
    const R = T + 1000;
    // U6 g's lesson, read once and no longer watched (the wizard closed): nothing reads it.
    const before = applyAll(emptyUploads(), watched(), readOk(statusWith(FAILED_PENDING), T, T + 100), unwatched());
    expect(nextReadAt(before, NONE)).toBeNull();
    // Try again went through: the render is followed from the request, and the lesson read at once.
    const following = apply(before, renderRequested(R));
    expect(following.renders).toEqual({ [ASSET]: { lessonId: LESSON, requestedAt: R } });
    expect(following.lessons[LESSON]).toEqual({ ...before.lessons[LESSON], nextReadAt: R });
    expect(lessonsToRead(following, R, NONE)).toEqual([LESSON]);
    // A read sent at or after the request settles it by the uploaded rule: no pending upload, another asset's,
    // a status past processing (a failed retry included), or the lesson missing. Until then it is read every
    // 5 seconds, watched or not; once settled, nothing reads it.
    const ok = (pending: PendingUpload | null) => ({ kind: "ok", status: statusWith(pending) }) as const;
    const rows: ReadonlyArray<readonly [label: string, result: Extract<UploadsEvent, { type: "read" }>["result"], settled: boolean]> = [
      ...(["awaiting_upload", "uploading", "uploaded", "processing"] as const).map((status) => [status, ok({ ...PENDING, status }), false] as const),
      ...(["ready", "failed", "rejected", "quarantined", "deleting", "deleted"] as const).map((status) => [status, ok({ ...PENDING, status }), true] as const),
      ["no pending upload", ok(null), true],
      ["another asset's pending upload", ok({ ...PENDING, assetId: OTHER_ASSET }), true],
      ["the lesson missing", { kind: "missing" }, true],
    ];
    for (const [label, result, settled] of rows) {
      const after = apply(following, { type: "read", lessonId: LESSON, sentAt: R, at: R + 100, result });
      expect([label, after.renders, nextReadAt(after, NONE)]).toEqual([label, settled ? {} : following.renders, settled ? null : R + 100 + POLL_MS]);
    }
    // A read sent before the request changes nothing, though it shows the upload failed; another lesson's read leaves it too.
    const early = apply(following, readOk(statusWith(FAILED_PENDING), R - 1, R + 100));
    expect([early.renders === following.renders, nextReadAt(early, NONE)]).toEqual([true, R + 100 + POLL_MS]);
    expect(apply(following, readOk(statusWith(null), R, R + 100, OTHER_LESSON)).renders).toBe(following.renders);
    // A second Try again for the asset is followed from its own request.
    expect(apply(following, renderRequested(R + 9000)).renders).toEqual({ [ASSET]: { lessonId: LESSON, requestedAt: R + 9000 } });
  });

  it("gives when the next read is due, or null", () => {
    expect(nextReadAt(emptyUploads(), NONE)).toBeNull();
    const one = apply(emptyUploads(), watched());
    expect(nextReadAt(one, NONE)).toBe(0);
    const read = apply(one, readOk(statusWith(null), T, T + 100));
    expect(nextReadAt(read, NONE)).toBe(T + 100 + POLL_MS);
    const two = applyAll(read, watched(OTHER_LESSON), readOk(statusWith(null), T, T + 50, OTHER_LESSON));
    expect(nextReadAt(two, NONE)).toBe(T + 50 + POLL_MS);
    expect(nextReadAt(two, new Set([OTHER_LESSON]))).toBe(T + 100 + POLL_MS);
    expect(nextReadAt(two, new Set([LESSON, OTHER_LESSON]))).toBeNull();
    // A pause that ends after every due read moves the next read to its end; one that ends before doesn't.
    expect(nextReadAt(apply(two, limited(T + 200, 60_000)), NONE)).toBe(T + 60_200);
    expect(nextReadAt(apply(two, limited(T - 10_000, 5000)), NONE)).toBe(T + 50 + POLL_MS);
    // A sending upload's lesson, never read yet, is due at once.
    expect(nextReadAt(sending(), NONE)).toBe(0);
  });

  it("gives the owner only for a tutor or an admin with a positive whole id", () => {
    const user = (role: UserState["role"], id: number): UserState => deepFreeze({ id, name: "Ada", email: "ada@example.edu", role });
    expect([uploadsOwnerOf(user("tutor", 7)), uploadsOwnerOf(user("admin", 7))]).toEqual([7, 7]);
    expect(uploadsOwnerOf(user("employee", 7))).toBeNull();
    expect(uploadsOwnerOf(null)).toBeNull();
    for (const id of [Number.NaN, 0, -1, 1.5, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect([id, uploadsOwnerOf(user("tutor", id)), uploadsOwnerOf(user("admin", id))]).toEqual([id, null, null]);
    }
  });

  it("never changes what it is given", () => {
    const events: readonly UploadsEvent[] = [
      started(), progressed(300), watched(), watched(OTHER_LESSON), readOk(statusWith(PENDING), T), readMissing(T + 10, T + 20, OTHER_LESSON),
      readFailed(T + 30), limited(T + 40, 7000), unwatched(OTHER_LESSON), finished(UPLOADED), started(OTHER_ASSET),
      progressed(200, OTHER_ASSET), finished(STOPPED, T + 2000, OTHER_ASSET), restarted(T + 2100, OTHER_ASSET),
      finished(WRONG_STATE, T + 2200, OTHER_ASSET), started(THIRD_ASSET), finished(CANCELED, T + 3000, THIRD_ASSET),
      discarded(T + 3100, THIRD_ASSET), dismissed(THIRD_ASSET), due(T + 3200), renderRequested(T + 3300, OTHER_ASSET),
      readOk(statusWith(null), T + 3400), unwatched(), unwatched(),
    ];
    let state = emptyUploads();
    for (const event of events) {
      const before = JSON.stringify(state);
      const next = apply(state, event);
      expect(JSON.stringify(state)).toBe(before);
      state = next;
    }
    const frozen = deepFreeze(state);
    expect(() => [lessonsToRead(frozen, T + 60_000, NONE), nextReadAt(frozen, NONE)]).not.toThrow();
  });
});
