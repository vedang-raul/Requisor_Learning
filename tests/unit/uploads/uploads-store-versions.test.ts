// A new version of a lesson's live video, in the uploads store (plan task E2d). A version asked for from this tab
// is a render the store follows by its asset id, as Try again's is (plan task 3.2d2), until a read sent since the
// answer shows none being made: it went live, or it failed. In dev that read is also what makes the version live,
// so the lesson is read every 5 seconds until then, wizard open or closed. A read that shows the version gone live
// keeps the length the video had before, for frame E4's Done, while later reads show the video as the switch left
// it. The builders copy uploads-store.test.ts's, and every state and event handed in is deep-frozen first, so a
// change made in place throws instead of passing.
import type { CaptionFile, LessonStatus, LiveVideo, NewVersion, PendingUpload, RunOutcome, UploadsEvent, UploadsState } from "@/lib/uploads/types";
import { applyUploadsEvent, emptyUploads, lessonsToRead, nextReadAt, POLL_MS, versionBeingMade } from "@/lib/uploads/uploads-store";

const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const LESSON = "intro-course-lesson-1";
const OTHER_LESSON = "intro-course-lesson-2";
const SIZE = 1000;
// Friday 4 December 2026, 12:00:00 UTC.
const T = Date.UTC(2026, 11, 4, 12, 0, 0);
// When the renders route answered that the new version started.
const R = T + 1000;
const NONE: ReadonlySet<string> = new Set<string>();
const KEPT = { beforeMs: 602_000 };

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

type ReadResult = Extract<UploadsEvent, { type: "read" }>["result"];

const started = (assetId = ASSET, lessonId = LESSON, at = T): UploadsEvent =>
  ({ type: "started", upload: { assetId, lessonId, fileName: "lecture.mp4", sizeBytes: SIZE, source: "file" }, at });
const finished = (outcome: RunOutcome, at: number, assetId = ASSET): UploadsEvent => ({ type: "finished", assetId, outcome, at });
const watched = (lessonId = LESSON): UploadsEvent => ({ type: "watched", lessonId });
const unwatched = (lessonId = LESSON): UploadsEvent => ({ type: "unwatched", lessonId });
const readAs = (result: ReadResult, sentAt: number, at = sentAt + 100, lessonId = LESSON): UploadsEvent =>
  ({ type: "read", lessonId, sentAt, at, result });
const readOk = (status: LessonStatus, sentAt: number, at = sentAt + 100, lessonId = LESSON): UploadsEvent =>
  readAs({ kind: "ok", status }, sentAt, at, lessonId);
const readMissing = (sentAt: number, at = sentAt + 100): UploadsEvent => readAs({ kind: "missing" }, sentAt, at);
const readFailed = (at: number, lessonId = LESSON): UploadsEvent => ({ type: "read_failed", lessonId, at });
const due = (at: number, lessonId = LESSON): UploadsEvent => ({ type: "due", lessonId, at });
const renderRequested = (at: number, assetId = ASSET, lessonId = LESSON): UploadsEvent => ({ type: "render_requested", assetId, lessonId, at });
const ok = (status: LessonStatus): ReadResult => ({ kind: "ok", status });

const UPLOADED: RunOutcome = { kind: "uploaded" };
const PENDING: PendingUpload = {
  assetId: ASSET, status: "processing", renderStatus: "submitted", error: null, source: "file", fileName: "lecture.mp4",
  sizeBytes: SIZE, uploadedBytes: SIZE, createdAt: "2026-12-04T11:59:00.000Z", expired: false, mine: true,
};
// U6 g: the lesson's pending upload, failed to process.
const FAILED_PENDING: PendingUpload = { ...PENDING, status: "failed", renderStatus: "error", error: "The video couldn't be sent for processing. Try again." };
const ENGLISH: CaptionFile = { language: "en", label: "English", cueCount: 812, updatedAt: "2026-12-04T11:00:00.000Z", revision: "0123456789abcdef", source: "upload" };
const SPANISH: CaptionFile = { language: "es-419", label: "Spanish (Latin America)", cueCount: 798, updatedAt: "2026-12-04T11:30:00.000Z", revision: "fedcba9876543210", source: "upload" };

/** The lesson's live video, ready with no new version: 10:02, the frame's own length. */
const LIVE: LiveVideo = {
  status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 602_000, assetId: ASSET, newVersion: null, edited: false, canEdit: true,
  captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null,
};
/** A new version keeping 9:37, asked for a second after noon. */
const version = (renderStatus: NewVersion["renderStatus"]): NewVersion => ({ renderStatus, keptMs: 577_000, createdAt: "2026-12-04T12:00:01.000Z" });
const statusOf = (live: LiveVideo | null, pending: PendingUpload | null = null): LessonStatus =>
  ({ lesson: { title: "Week 1", courseTitle: "Intro" }, live, pending });
const making = (renderStatus: NewVersion["renderStatus"] = "submitted"): LessonStatus => statusOf({ ...LIVE, newVersion: version(renderStatus) });
/**
 * The live video once its new version is live: the same video, an edit, at the new length. The switch changes its
 * caption part too, since the route then lists the edit's render with no length; wentLive never reads that part.
 */
const liveAfter = (durationMs = 577_000): LiveVideo =>
  ({ ...LIVE, durationMs, edited: true, captions: [ENGLISH], captionLengthMs: null, canChangeCaptions: true });
const nowLive = (durationMs = 577_000): LessonStatus => statusOf(liveAfter(durationMs));

const hasWentLive = (state: UploadsState): boolean => Object.hasOwn(state.lessons[LESSON], "wentLive");

/** A watched lesson that saw its new version queued, then submitted, then live: V4's end. */
const sawItGoLive = (): UploadsState =>
  applyAll(emptyUploads(), watched(), readOk(making("queued"), T), readOk(making(), T + 5000), readOk(nowLive(), T + 10_000));

describe("a new version in the uploads store (plan task E2d)", () => {
  it("a version asked for is followed until a read sent since shows it live or failed", () => {
    // The lesson read once with its video ready, then the wizard closed: nothing reads it.
    const before = applyAll(emptyUploads(), watched(), readOk(statusOf(LIVE), T), unwatched());
    expect(nextReadAt(before, NONE)).toBeNull();
    // The renders route answered that the version started: it is followed from then, and the lesson read at once.
    const following = apply(before, renderRequested(R));
    expect(following.renders).toEqual({ [ASSET]: { lessonId: LESSON, requestedAt: R } });
    expect(lessonsToRead(following, R, NONE)).toEqual([LESSON]);
    // Until a read shows none being made, the lesson is read every 5 seconds, watched or not; once settled, nothing reads it.
    const rows: ReadonlyArray<readonly [label: string, result: ReadResult, settled: boolean]> = [
      ["the version queued", ok(making("queued")), false],
      ["the version submitted", ok(making("submitted")), false],
      ["being made, beside another video's upload pending", ok(statusOf({ ...LIVE, newVersion: version("submitted") }, { ...PENDING, assetId: OTHER_ASSET })), false],
      ["no new version: it is live", ok(nowLive()), true],
      ["the version failed", ok(making("error")), true],
      ["the version canceled", ok(making("canceled")), true],
      ["the video no longer ready", ok(statusOf({ ...LIVE, status: "quarantined", newVersion: version("submitted") })), true],
      ["another video live in its place", ok(statusOf({ ...LIVE, assetId: OTHER_ASSET, newVersion: version("submitted") })), true],
      ["no live video", ok(statusOf(null)), true],
      ["the lesson missing", { kind: "missing" }, true],
    ];
    const reached = rows.map(([label, result]) => {
      const after = apply(following, readAs(result, R));
      return [label, after.renders, nextReadAt(after, NONE)];
    });
    expect(reached).toEqual(rows.map(([label, , settled]) => [label, settled ? {} : following.renders, settled ? null : R + 100 + POLL_MS]));
    // A read sent before the answer changes nothing, though it shows no new version; another lesson's read leaves it too.
    const early = apply(following, readOk(statusOf(LIVE), R - 1, R + 100));
    expect([early.renders === following.renders, nextReadAt(early, NONE)]).toEqual([true, R + 100 + POLL_MS]);
    expect(apply(following, readOk(statusOf(null), R, R + 100, OTHER_LESSON)).renders).toBe(following.renders);
  });

  it("a followed render that is the lesson's pending upload settles as before, also once it is the live video", () => {
    // Try again on U6 g's failed upload, then a read sent at the answer.
    const following = applyAll(emptyUploads(), watched(), readOk(statusOf(null, FAILED_PENDING), T), unwatched(), renderRequested(R));
    const makingElsewhere: LiveVideo = { ...LIVE, assetId: OTHER_ASSET, newVersion: version("submitted") };
    const rows: ReadonlyArray<readonly [label: string, status: LessonStatus, settled: boolean]> = [
      ["pending, processing", statusOf(null, PENDING), false],
      ["pending, failed", statusOf(null, FAILED_PENDING), true],
      ["pending, processing, beside another live video with a version being made", statusOf(makingElsewhere, PENDING), false],
      ["pending, failed, beside that same live video", statusOf(makingElsewhere, FAILED_PENDING), true],
      ["no pending upload, and the asset live and ready with no new version", statusOf(LIVE), true],
    ];
    expect(rows.map(([label, status]) => [label, apply(following, readOk(status, R)).renders]))
      .toEqual(rows.map(([label, , settled]) => [label, settled ? {} : following.renders]));
  });

  it("an uploaded upload settles as before: a version made of its video later brings no reads back", () => {
    const U = T + 1000;
    const uploaded = applyAll(emptyUploads(), started(), finished(UPLOADED, U));
    expect(lessonsToRead(uploaded, U, NONE)).toEqual([LESSON]);
    // A read sent at the finish shows the upload live with a version being made, which this tab never asked for.
    const after = apply(uploaded, readOk(making(), U));
    expect([after.renders, nextReadAt(after, NONE)]).toEqual([{}, null]);
  });

  it("a lesson whose new version goes live keeps the length it had before", () => {
    const queued = applyAll(emptyUploads(), watched(), readOk(making("queued"), T));
    const submitted = apply(queued, readOk(making(), T + 5000));
    expect([hasWentLive(queued), hasWentLive(submitted)]).toEqual([false, false]);
    const live = apply(submitted, readOk(nowLive(), T + 10_000));
    expect(live.lessons[LESSON]).toEqual({ status: nowLive(), sentAt: T + 10_000, nextReadAt: T + 10_100 + POLL_MS, missing: false, wentLive: KEPT });
    // The same straight from queued.
    expect(apply(queued, readOk(nowLive(), T + 5000)).lessons[LESSON])
      .toEqual({ status: nowLive(), sentAt: T + 5000, nextReadAt: T + 5100 + POLL_MS, missing: false, wentLive: KEPT });
    // A new version that is longer, or the same length, is kept too: what to draw then is the frame's.
    expect([700_000, 602_000].map((length) => apply(submitted, readOk(nowLive(length), T + 10_000)).lessons[LESSON].wentLive)).toEqual([KEPT, KEPT]);
  });

  it("the length stays while later reads show the video as the switch left it, through a failed read, a read at once and an unwatch", () => {
    const live = sawItGoLive();
    const later: ReadonlyArray<readonly [label: string, event: UploadsEvent]> = [
      ["the same read again", readOk(nowLive(), T + 15_000)],
      ["a failed read", readFailed(T + 20_000)],
      ["a read at once", due(T + 20_100)],
      ["an unwatch", unwatched()],
      ["a watch", watched()],
      // The caption part changes on its own, while the video stays as it was.
      ["a caption file added", readOk(statusOf({ ...liveAfter(), captions: [ENGLISH, SPANISH] }), T + 25_000)],
      ["every caption file removed", readOk(statusOf({ ...liveAfter(), captions: [] }), T + 30_000)],
      ["no caption part", readOk(statusOf({ ...liveAfter(), captions: null, captionLengthMs: null, canChangeCaptions: null }), T + 35_000)],
      ["no leave to change them", readOk(statusOf({ ...liveAfter(), canChangeCaptions: false }), T + 40_000)],
    ];
    expect(later.map(([label, event]) => [label, apply(live, event).lessons[LESSON].wentLive])).toEqual(later.map(([label]) => [label, KEPT]));
    // And one after another.
    expect(applyAll(live, ...later.map(([, event]) => event)).lessons[LESSON].wentLive).toEqual(KEPT);
  });

  it("the length goes with any read that shows the video changed again, leaving no key", () => {
    const live = sawItGoLive();
    expect(live.lessons[LESSON].wentLive).toEqual(KEPT);
    const rows: ReadonlyArray<readonly [label: string, event: UploadsEvent]> = [
      ["a new version being made", readOk(statusOf({ ...liveAfter(), newVersion: version("submitted") }), T + 15_000)],
      ["a failed new version", readOk(statusOf({ ...liveAfter(), newVersion: version("error") }), T + 15_000)],
      ["a new length with no version seen being made", readOk(nowLive(500_000), T + 15_000)],
      ["another video live, of the same length", readOk(statusOf({ ...liveAfter(), assetId: OTHER_ASSET }), T + 15_000)],
      ["no live video", readOk(statusOf(null), T + 15_000)],
      ["the lesson missing", readMissing(T + 15_000)],
      ["the same video no longer ready", readOk(statusOf({ ...liveAfter(), status: "quarantined" }), T + 15_000)],
    ];
    expect(rows.map(([label, event]) => [label, hasWentLive(apply(live, event))])).toEqual(rows.map(([label]) => [label, false]));
  });

  it("no length is kept for a switch the tab did not see", () => {
    const rows: ReadonlyArray<readonly [label: string, results: readonly ReadResult[]]> = [
      ["the lesson's first read, which shows no new version", [ok(nowLive())]],
      ["a status with no new version, then a new length", [ok(statusOf(LIVE)), ok(nowLive())]],
      ["a failed new version, then none", [ok(making("error")), ok(nowLive())]],
      ["another video with a version being made, then this one live", [ok(statusOf({ ...LIVE, assetId: OTHER_ASSET, newVersion: version("submitted") })), ok(nowLive())]],
      ["being made, then a 404, then live", [ok(making()), { kind: "missing" }, ok(nowLive())]],
      ["being made with the length unknown, then live", [ok(statusOf({ ...LIVE, durationMs: null, newVersion: version("submitted") })), ok(nowLive())]],
      ["a video not ready with a queued version, then ready with none", [ok(statusOf({ ...LIVE, status: "processing", newVersion: version("queued") })), ok(nowLive())]],
      ["being made, then the same video not ready with no new version", [ok(making()), ok(statusOf({ ...liveAfter(), status: "quarantined" }))]],
    ];
    const after = (results: readonly ReadResult[]): UploadsState =>
      results.reduce((state, result, index) => apply(state, readAs(result, T + index * POLL_MS)), apply(emptyUploads(), watched()));
    expect(rows.map(([label, results]) => [label, hasWentLive(after(results))])).toEqual(rows.map(([label]) => [label, false]));
  });

  it("versionBeingMade is true only for a ready video whose new version is queued or submitted", () => {
    const lives: ReadonlyArray<readonly [label: string, live: LiveVideo | null, made: boolean]> = [
      ["no live video", null, false],
      ["no new version", LIVE, false],
      ["queued", { ...LIVE, newVersion: version("queued") }, true],
      ["submitted", { ...LIVE, newVersion: version("submitted") }, true],
      ["failed", { ...LIVE, newVersion: version("error") }, false],
      ["canceled", { ...LIVE, newVersion: version("canceled") }, false],
      ["quarantined, with a version submitted", { ...LIVE, status: "quarantined", newVersion: version("submitted") }, false],
      ["processing, with a version queued", { ...LIVE, status: "processing", newVersion: version("queued") }, false],
    ];
    expect(lives.map(([label, live]) => [label, versionBeingMade(deepFreeze(live))])).toEqual(lives.map(([label, , made]) => [label, made]));
  });

  it("never changes what it is given", () => {
    const events: readonly UploadsEvent[] = [
      watched(), readOk(statusOf(LIVE), T), unwatched(), renderRequested(R), readOk(making("queued"), R), readOk(making(), R + 5000),
      readOk(statusOf({ ...LIVE, newVersion: version("submitted") }, { ...PENDING, assetId: OTHER_ASSET }), R + 10_000),
      readOk(nowLive(), R + 15_000), readOk(nowLive(), R + 20_000), readFailed(R + 25_000), due(R + 25_100), watched(), unwatched(),
      readOk(statusOf({ ...liveAfter(), captions: [] }), R + 30_000), readOk(statusOf({ ...liveAfter(), newVersion: version("error") }), R + 35_000),
      readMissing(R + 40_000), readOk(statusOf(null, FAILED_PENDING), R + 45_000), renderRequested(R + 46_000),
      readOk(statusOf(LIVE, PENDING), R + 46_000), started(OTHER_ASSET), finished(UPLOADED, R + 50_000, OTHER_ASSET),
      readOk(statusOf({ ...LIVE, assetId: OTHER_ASSET, newVersion: version("submitted") }), R + 50_000), readOk(nowLive(500_000), R + 55_000),
      readOk(statusOf(null), R + 60_000, R + 60_100, OTHER_LESSON),
    ];
    let state = emptyUploads();
    for (const event of events) {
      const before = JSON.stringify(state);
      const next = apply(state, event);
      expect(JSON.stringify(state)).toBe(before);
      state = next;
    }
    const frozen = deepFreeze(state);
    expect(() => [lessonsToRead(frozen, R + 120_000, NONE), nextReadAt(frozen, NONE)]).not.toThrow();
  });
});
