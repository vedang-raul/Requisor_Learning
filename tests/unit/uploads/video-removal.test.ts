// Asking before a lesson's uploaded video goes (plan task 3.2d4a; the approved 3.2d4 mock, frames 2 and 3): the words
// of Remove's box and of the card that stands in for U5 until the save, and the rules the lesson wizard reads once per
// render: where Remove shows, whether learners can watch the video now, whether a published lesson then needs another
// video, and whether a chosen Remove still stands. The words are written out here as the mock writes them, never read
// from the module. Statuses are built as the uploads provider keeps them, all made up: nothing calls the network.
import type { StopReason } from "@/lib/media/upload-answers";
import type { LessonEntry, LessonStatus, LiveVideo, PendingUpload, UploadEntry } from "@/lib/uploads/types";
import {
  removeQuestion, removingLines, standingRemoval, uploadedVideoOf, REMOVAL_WORDS, type UploadedVideoInput,
} from "@/lib/uploads/video-removal";

const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const LESSON = "intro-course-lesson-1";
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";

const REMOVED = "The video is removed when you save.";
const UNTIL_THEN = "Until then, learners still see it.";
const TO_SAVE = "To save, add another video or move the lesson to drafts.";

// upload-tab-frame.test.ts's small builders, copied so this file stands alone.
const entry = (over: Partial<UploadEntry> = {}): UploadEntry => ({
  assetId: ASSET, lessonId: LESSON, fileName: "lecture.mp4", sizeBytes: 3000, source: "file", state: "sending", uploadedBytes: 0,
  startBytes: 0, failure: null, done: [], startedAt: T, uploadedAt: null, ...over,
});
/** This tab's upload, stopped as given, with 1380 of its 3000 bytes held by the server and 2000 sent. */
const stoppedEntry = (why: "network" | "signed_out" | "locked", reason: StopReason | null, over: Partial<UploadEntry> = {}): UploadEntry => entry({
  state: "stopped", uploadedBytes: 2000, done: [{ partNumber: 1, etag: "0a1b2c3d", size: 1380 }],
  failure: { kind: "stopped", why, reason, retryAfterMs: null }, ...over,
});
/** This tab's upload, refused as given. */
const refusedEntry = (reason: StopReason, rejectReason: string | null = null, over: Partial<UploadEntry> = {}): UploadEntry =>
  entry({ state: "refused", failure: { kind: "refused", reason, rejectReason, httpStatus: 409 }, ...over });
const pending = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  assetId: ASSET, status: "processing", renderStatus: "submitted", error: null, source: "file", fileName: "lecture.mp4",
  sizeBytes: 3000, uploadedBytes: 3000, createdAt: "2026-12-05T11:59:00.000Z", expired: false, mine: true, ...over,
});
const live = (over: Partial<LiveVideo> = {}): LiveVideo => ({ status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 2_538_000, ...over });
const statusOf = (waiting: PendingUpload | null, shown: LiveVideo | null = null): LessonStatus =>
  ({ lesson: { title: "Week 1", courseTitle: "Intro" }, live: shown, pending: waiting });
/** The lesson as the provider holds it: its status, from a read sent at sentAt (null before any answered). */
const read = (status: LessonStatus | null, sentAt: number | null = T): LessonEntry =>
  ({ status, sentAt, nextReadAt: (sentAt ?? T) + 5000, missing: sentAt !== null && status === null });

type Saved = NonNullable<UploadedVideoInput["saved"]>;
type Over = Partial<UploadedVideoInput>;
/** A published video lesson, as saved. */
const SAVED: Saved = { format: "video", published: true };
/** A go-live time one minute after the wizard's render. */
const MINUTE_LATER = new Date(T + 60_000).toISOString();
/** A published video lesson in a published course, with lecture video on: a ready live video and nothing on its way. */
const BASE: UploadedVideoInput = {
  saved: SAVED, coursePublished: true, uploadOn: true, allowUploads: true, entries: [], lesson: read(statusOf(null, live())), renderSince: null, now: T,
};
const video = (over: Over = {}) => uploadedVideoOf({ ...BASE, ...over });
/** Each named case's answer for one fact, so a failure names the case. */
const each = (rows: ReadonlyArray<readonly [name: string, over: Over]>, fact: "ready" | "learnersWatch" | "needsAnother") =>
  rows.map(([name, over]) => [name, video(over)[fact]]);
const all = (rows: ReadonlyArray<readonly [name: string, over: Over]>, answer: boolean) => rows.map(([name]) => [name, answer]);

// U6 g's upload, as the status read gives it.
const FAILED = pending({ status: "failed", renderStatus: "error", error: "The video couldn't be sent for processing. Try again." });
const NOT_READY_LIVE = read(statusOf(null, live({ status: "processing" })));

describe("asking before a lesson's uploaded video goes", () => {
  it("the words are the approved mock's, frozen", () => {
    expect(REMOVAL_WORDS).toEqual({
      removed: "The video is removed when you save.",
      untilThen: "Until then, learners still see it.",
      toSave: "To save, add another video or move the lesson to drafts.",
      keep: "Keep the video",
      removeTitle: "Remove this video?",
      removeConfirm: "Remove video",
    });
    expect(Object.isFrozen(REMOVAL_WORDS)).toBe(true);
  });

  it.each([
    // The published lesson's box (mock:434): the published line starts a new line, which the confirm box keeps.
    [true, true, "The video is removed when you save. Until then, learners still see it.\nTo save, add another video or move the lesson to drafts."],
    // A draft's (mock:438).
    [false, false, "The video is removed when you save."],
    // A published lesson learners can't watch now: scheduled, or in a draft course.
    [false, true, "The video is removed when you save.\nTo save, add another video or move the lesson to drafts."],
    // uploadedVideoOf never gives this pair, as learners watch only a published video lesson; each sentence still
    // follows its own rule.
    [true, false, "The video is removed when you save. Until then, learners still see it."],
  ])("Remove's box says only what is true, in the danger style: learners watch %s, needs another %s", (learnersWatch, needsAnother, message) => {
    expect(removeQuestion({ learnersWatch, needsAnother })).toEqual({
      title: "Remove this video?", message, confirm: "Remove video", cancel: "Keep the video", danger: true,
    });
  });

  it("the card after Remove repeats the message, a line each", () => {
    // The mock's order (mock:495-497).
    expect(removingLines({ learnersWatch: true, needsAnother: true })).toEqual([REMOVED, UNTIL_THEN, TO_SAVE]);
    // A draft's card (mock:525).
    expect(removingLines({ learnersWatch: false, needsAnother: false })).toEqual([REMOVED]);
    expect(removingLines({ learnersWatch: false, needsAnother: true })).toEqual([REMOVED, TO_SAVE]);
    expect(removingLines({ learnersWatch: true, needsAnother: false })).toEqual([REMOVED, UNTIL_THEN]);
  });

  it("U5 is where Remove shows, and where a chosen Remove stands", () => {
    expect(video().ready).toBe(true);
    const uploading = pending({ status: "uploading", uploadedBytes: 1380 });
    const rows: ReadonlyArray<readonly [name: string, over: Over]> = [
      ["a replacement processing beside the live video", { lesson: read(statusOf(pending(), live())) }],
      ["this tab's upload sending", { entries: [entry()] }],
      ["this tab's network stop, the read still showing its upload uploading beside the live video", {
        entries: [stoppedEntry("network", "offline")], lesson: read(statusOf(uploading, live())),
      }],
      ["a failed pending upload beside the live video", { lesson: read(statusOf(FAILED, live())) }],
      // Another video on its way that this tab draws no frame for (the main session's ruling of 8 Dec): the tutor's own
      // take from the recorder's tab, and a file another tab is still sending.
      ["the tutor's own take uploading from the recorder's tab", { lesson: read(statusOf(pending({ status: "uploading", source: "recording", uploadedBytes: 1380 }), live())) }],
      ["another tab's unfinished file upload", { lesson: read(statusOf(pending({ status: "awaiting_upload", uploadedBytes: 0, mine: false }), live())) }],
      ["no live video", { lesson: read(statusOf(null)) }],
      ["a live video that isn't ready", { lesson: NOT_READY_LIVE }],
      ["a saved lesson whose first read hasn't answered", { lesson: read(null, null) }],
      ["a saved lesson the provider has not read at all", { lesson: null }],
      ["a read that found the lesson missing", { lesson: read(null) }],
    ];
    expect(each(rows, "ready")).toEqual(all(rows, false));
    // A stop the read has moved past draws nothing of its own (upload-tab-frame.ts, movedOn), so U5 shows again.
    expect(video({ entries: [stoppedEntry("network", "offline")] }).ready).toBe(true);
  });

  it("this tab's ended upload never hides the video beneath it", () => {
    // A refused upload draws its end card over the status, and a canceled one draws nothing: the video is still there.
    const rows: ReadonlyArray<readonly [name: string, over: Over]> = [
      ["a refused newest upload", { entries: [refusedEntry("replaced")] }],
      ["a canceled newest upload", { entries: [entry({ state: "canceled" })] }],
    ];
    expect(each(rows, "ready")).toEqual(all(rows, true));
    // Nor an upload beneath it: one this tab is still sending, under a newer one it canceled, is on its way all the same.
    const older = entry({ startedAt: T - 1000 });
    expect(video({ entries: [older, entry({ assetId: OTHER_ASSET, state: "canceled" })] }).ready).toBe(false);
  });

  it("learners watch the video only on a live video lesson in a published course, with its video ready", () => {
    expect(video().learnersWatch).toBe(true);
    // A lesson saved with no format is a video lesson, and one with no published flag is published.
    expect(video({ saved: {} }).learnersWatch).toBe(true);
    const rows: ReadonlyArray<readonly [name: string, over: Over]> = [
      ["a draft lesson", { saved: { ...SAVED, published: false } }],
      ["a lesson that goes live a minute from now", { saved: { ...SAVED, publishAt: MINUTE_LATER } }],
      ["a draft course", { coursePublished: false }],
      ["a text lesson", { saved: { ...SAVED, format: "reading" } }],
      ["a code tutorial", { saved: { ...SAVED, format: "code-tutorial" } }],
      ["a live video that isn't ready", { lesson: NOT_READY_LIVE }],
      ["no live video, but one processing", { lesson: read(statusOf(pending())) }],
      ["a lesson never saved", { saved: null }],
    ];
    expect(each(rows, "learnersWatch")).toEqual(all(rows, false));
    // Once that minute has come, the scheduled lesson is live.
    expect(video({ saved: { ...SAVED, publishAt: MINUTE_LATER }, now: T + 60_000 }).learnersWatch).toBe(true);
  });

  it("only a published video lesson needs another video once its video is removed", () => {
    const published: ReadonlyArray<readonly [name: string, over: Over]> = [
      ["the published lesson", {}],
      ["a scheduled lesson", { saved: { ...SAVED, publishAt: MINUTE_LATER } }],
      ["a lesson in a draft course", { coursePublished: false }],
      ["a lesson saved with no format or published flag", { saved: {} }],
    ];
    expect(each(published, "needsAnother")).toEqual(all(published, true));
    // A draft saves with no video, and a text or code lesson still saves with its text.
    const others: ReadonlyArray<readonly [name: string, over: Over]> = [
      ["a draft lesson", { saved: { ...SAVED, published: false } }],
      ["a published reading lesson", { saved: { ...SAVED, format: "reading" } }],
      ["a published code tutorial", { saved: { ...SAVED, format: "code-tutorial" } }],
      ["a lesson never saved", { saved: null }],
    ];
    expect(each(others, "needsAnother")).toEqual(all(others, false));
  });

  it("with lecture video off, or in a course that takes no uploads, there is no uploaded video", () => {
    for (const over of [{ uploadOn: false }, { allowUploads: false }]) {
      const none = video(over);
      expect([over, none]).toEqual([over, { ready: false, learnersWatch: false, needsAnother: false }]);
      expect([over, Object.isFrozen(none)]).toEqual([over, true]);
    }
  });

  it("a chosen Remove stands only while the tab would draw U5; a switch stands whatever it draws", () => {
    expect(standingRemoval("remove", { ready: true })).toBe("remove");
    // Another video is on its way, or the video has gone: the save must not remove what came since.
    expect(standingRemoval("remove", { ready: false })).toBeNull();
    expect([true, false].map((ready) => standingRemoval(null, { ready }))).toEqual([null, null]);
    expect([true, false].map((ready) => standingRemoval("switch", { ready }))).toEqual(["switch", "switch"]);
  });
});
