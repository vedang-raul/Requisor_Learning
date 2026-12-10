// Asking before a lesson's uploaded video goes (plan task 3.2d4a; the approved 3.2d4 mock, frames 2 and 3): the words
// of Remove's box and of the card that stands in for U5 until the save, and the rules the lesson wizard reads once per
// render: where Remove shows, whether learners can watch the video now, whether a published lesson then needs another
// video, and whether a chosen Remove still stands. The words are written out here as the mock writes them, never read
// from the module. Statuses are built as the uploads provider keeps them, all made up: nothing calls the network.
// 3.2d4b adds the switch: which lessons a click on another source's tab asks about, its box (the mock's frame 1), what
// a click does, and the upload a save that removed the video leaves for the provider to discard.
import type { VideoTab } from "@/lib/courses/lesson-video";
import type { StopReason } from "@/lib/media/upload-answers";
import type { LessonEntry, LessonStatus, LiveVideo, PendingUpload, UploadEntry } from "@/lib/uploads/types";
import {
  removeQuestion, removingLines, standingRemoval, tabPick, unfinishedUpload, uploadedVideoOf, REMOVAL_WORDS, type UploadedVideo, type UploadedVideoInput,
  type VideoRemoval,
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
const stoppedEntry = (why: "network" | "signed_out" | "locked" | "paused", reason: StopReason | null, over: Partial<UploadEntry> = {}): UploadEntry => entry({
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
const live = (over: Partial<LiveVideo> = {}): LiveVideo => ({
  status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 2_538_000, assetId: "2d3e4f50-6172-4c83-9d94-e5f607182930", newVersion: null,
  edited: false, canEdit: true, captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null, ...over,
});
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
const each = (rows: ReadonlyArray<readonly [name: string, over: Over]>, fact: "ready" | "learnersWatch" | "needsAnother" | "has") =>
  rows.map(([name, over]) => [name, video(over)[fact]]);
const all = (rows: ReadonlyArray<readonly [name: string, over: Over]>, answer: boolean) => rows.map(([name]) => [name, answer]);

// U6 g's and U6 b's uploads, as the status read gives them.
const FAILED = pending({ status: "failed", renderStatus: "error", error: "The video couldn't be sent for processing. Try again." });
const TOO_LONG = pending({ status: "rejected", renderStatus: "error", error: "The video is longer than the allowed length. Upload a shorter video." });
const NOT_READY_LIVE = read(statusOf(null, live({ status: "processing" })));

/** What a tab click reads of the lesson's video, made by hand. */
const clicked = (has: boolean, learnersWatch = false): Pick<UploadedVideo, "has" | "learnersWatch" | "ownTab"> => ({ has, learnersWatch, ownTab: null });
const REMOVALS: readonly (VideoRemoval | null)[] = [null, "remove", "switch"];
/** The tabs of another source, with the switch's titles as the mock writes them (mock:391, :398, :402, :406). */
const SWITCHES: ReadonlyArray<readonly [tab: VideoTab, title: string]> = [
  ["youtube", "Switch to a YouTube link?"],
  ["ai", "Switch to an AI video?"],
  ["text", "Switch to a text lesson?"],
  ["code", "Switch to a code tutorial?"],
];

describe("asking before a lesson's uploaded video goes", () => {
  it("the words are the approved mock's, frozen", () => {
    expect(REMOVAL_WORDS).toEqual({
      removed: "The video is removed when you save.",
      untilThen: "Until then, learners still see it.",
      toSave: "To save, add another video or move the lesson to drafts.",
      keep: "Keep the video",
      removeTitle: "Remove this video?",
      removeConfirm: "Remove video",
      switchConfirm: "Switch",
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
    // U5's box while a new version of the video is made (E3), after one failed for someone who may edit (E4), and from an
    // ask in this tab until a read sent since (plan task E2e): Remove shows there too, and a chosen Remove stands.
    const versioned = (renderStatus: "submitted" | "error") => live({ newVersion: { renderStatus, keptMs: 2_400_000, createdAt: "2026-12-05T11:58:00.000Z" } });
    const boxes: ReadonlyArray<readonly [name: string, over: Over]> = [
      ["a new version being made", { lesson: read(statusOf(null, versioned("submitted"))) }],
      ["a failed new version, for someone who may edit", { lesson: read(statusOf(null, versioned("error"))) }],
      ["a new version this tab asked for, before a read since", { lesson: read(statusOf(null, live()), T + 59_999), renderSince: T + 60_000 }],
    ];
    expect(each(boxes, "ready")).toEqual(all(boxes, true));
    expect(boxes.map(([name, over]) => [name, standingRemoval("remove", video(over))])).toEqual(boxes.map(([name]) => [name, "remove"]));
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
      expect([over, none]).toEqual([over, { ready: false, learnersWatch: false, needsAnother: false, has: false, ownTab: null }]);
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

  it("the lesson has an uploaded video while one is live or on its way: uploading, processing or stopped", () => {
    const nothing = read(statusOf(null));
    /** A read showing the lesson's pending upload still taking parts: by default this tab's file, the tutor's own. */
    const takingParts = (over: Partial<PendingUpload> = {}) => read(statusOf(pending({ status: "uploading", uploadedBytes: 1380, ...over })));
    // Read before the stopped run began, so the stop stands, and showing nothing pending: only the stop says a video is coming.
    const beforeTheRun = read(statusOf(null), T - 1);
    // Every row but the first three is over a read with no live video.
    const yes: ReadonlyArray<readonly [name: string, over: Over]> = [
      ["a ready live video", {}],
      ["a live video beside a failed pending upload", { lesson: read(statusOf(FAILED, live())) }],
      ["a live video that isn't ready", { lesson: NOT_READY_LIVE }],
      ["this tab's upload sending", { entries: [entry()], lesson: nothing }],
      ["a pending upload uploaded", { lesson: read(statusOf(pending({ status: "uploaded" }))) }],
      ["a pending upload processing", { lesson: read(statusOf(pending())) }],
      ["this tab's finished upload no read has shown yet", { entries: [entry({ state: "uploaded", uploadedBytes: 3000, uploadedAt: T + 2000 })], lesson: read(statusOf(null), T + 1999) }],
      ["a Try again's followed render", { lesson: read(statusOf(FAILED), T), renderSince: T + 1 }],
      ["a network stop, the read still showing its upload uploading", { entries: [stoppedEntry("network", "offline")], lesson: takingParts() }],
      ["a sign-out stop, the read still showing its upload uploading", { entries: [stoppedEntry("signed_out", "signed_out")], lesson: takingParts() }],
      ["a network stop no read since its run began has shown", { entries: [stoppedEntry("network", "offline")], lesson: beforeTheRun }],
      ["the tutor's own take uploading from the recorder's tab", { lesson: takingParts({ source: "recording", fileName: "pricing-bread-recording.webm" }) }],
      // The main session's ruling of 8 Dec: an unexpired pending upload still taking parts counts, whoever sends it, as the
      // status can't tell one another tab still sends from one it left, and the save would delete either.
      ["another tab's unfinished file upload, still uploading", { lesson: takingParts() }],
      ["another tutor's take, awaiting its first part", { lesson: read(statusOf(pending({ status: "awaiting_upload", uploadedBytes: 0, source: "recording", mine: false }))) }],
      // So a paused or locked stop counts while the read shows its upload still taking parts (another tab holds the lock).
      ["a paused stop, the read still showing its upload uploading", { entries: [stoppedEntry("paused", null)], lesson: takingParts() }],
      ["a locked stop, the read still showing its upload uploading", { entries: [stoppedEntry("locked", null, { done: [] })], lesson: takingParts() }],
    ];
    expect(each(yes, "has")).toEqual(all(yes, true));
    const no: ReadonlyArray<readonly [name: string, over: Over]> = [
      ["nothing", { lesson: nothing }],
      ["a failed pending upload alone", { lesson: read(statusOf(FAILED)) }],
      ["a too-long one alone", { lesson: read(statusOf(TOO_LONG)) }],
      ["a refused entry alone", { entries: [refusedEntry("replaced")], lesson: nothing }],
      ["an expired recording", { lesson: takingParts({ source: "recording", expired: true }) }],
      ["an expired file upload", { lesson: takingParts({ expired: true }) }],
      // A paused or locked stop draws nothing of its own, so with no read showing its upload, nothing says it is coming.
      ["a paused stop no read since its run began has shown", { entries: [stoppedEntry("paused", null)], lesson: beforeTheRun }],
      ["a locked stop no read since its run began has shown", { entries: [stoppedEntry("locked", null, { done: [] })], lesson: beforeTheRun }],
      ["a lesson never saved", { saved: null, lesson: null }],
      ["lecture video off, over a ready live video", { uploadOn: false }],
      ["a course that takes no uploads, over a ready live video", { allowUploads: false }],
    ];
    expect(each(no, "has")).toEqual(all(no, false));
  });

  it.each(SWITCHES)("the switch's box: Switch to and the tab, Remove's message without the published line, in the primary style: %s", (tab, title) => {
    const box = { title, confirm: "Switch", cancel: "Keep the video", danger: false };
    expect(tabPick(tab, null, clicked(true, true))).toEqual({ kind: "ask", question: { ...box, message: "The video is removed when you save. Until then, learners still see it." } });
    expect(tabPick(tab, null, clicked(true))).toEqual({ kind: "ask", question: { ...box, message: "The video is removed when you save." } });
    // Never the published line (mock:420), even on a published video lesson that would need another video.
    expect([video().needsAnother, tabPick(tab, null, video())]).toEqual([true, { kind: "ask", question: { ...box, message: "The video is removed when you save. Until then, learners still see it." } }]);
  });

  it("a tab click asks only for another source's tab, on a lesson with an uploaded video, with no removal marked", () => {
    const picks = SWITCHES.flatMap(([tab]) => REMOVALS.flatMap((removal) => [true, false].map((has) => ({ tab, removal, has, kind: tabPick(tab, removal, clicked(has)).kind }))));
    expect(picks.filter((pick) => pick.kind === "ask")).toEqual(SWITCHES.map(([tab]) => ({ tab, removal: null, has: true, kind: "ask" })));
    // Asked once: with a Remove or a switch marked, every other click just opens the tab.
    expect(picks.filter((pick) => pick.kind !== "ask").map(({ kind }) => kind)).toEqual(Array.from({ length: 20 }, () => "open"));
    expect(Object.isFrozen(tabPick("youtube", null, clicked(false)))).toBe(true);
  });

  it("coming back to Upload video or Record undoes a switch, never a Remove", () => {
    for (const tab of ["upload", "edit"] as const) {
      for (const has of [true, false]) {
        const picks = REMOVALS.map((removal) => tabPick(tab, removal, clicked(has)));
        expect([tab, has, picks]).toEqual([tab, has, [{ kind: "open" }, { kind: "open" }, { kind: "undo" }]]);
        expect([tab, has, picks.map((pick) => Object.isFrozen(pick))]).toEqual([tab, has, [true, true, true]]);
      }
    }
  });

  it("a text or code lesson's own tab opens without a question, and marks nothing", () => {
    // The main session's ruling of 8 Dec: on a lesson saved as a text lesson, Text lesson holds the content it already has,
    // so a click there switches nothing; likewise Code tutorial on a lesson saved as a code tutorial.
    const textLesson = video({ saved: { ...SAVED, format: "reading" } });
    const codeLesson = video({ saved: { ...SAVED, format: "code-tutorial" } });
    expect([textLesson.has, textLesson.ownTab, codeLesson.has, codeLesson.ownTab]).toEqual([true, "text", true, "code"]);
    expect([tabPick("text", null, textLesson), tabPick("code", null, codeLesson)]).toEqual([{ kind: "open" }, { kind: "open" }]);
    // Another source's tab still asks on each, and both ask on a video lesson.
    expect([tabPick("code", null, textLesson).kind, tabPick("youtube", null, textLesson).kind, tabPick("text", null, codeLesson).kind]).toEqual(["ask", "ask", "ask"]);
    expect([tabPick("text", null, video()).kind, tabPick("code", null, video()).kind]).toEqual(["ask", "ask"]);
    // A video lesson, one saved with no format, and one never saved have no tab of their own.
    expect([video().ownTab, video({ saved: {} }).ownTab, video({ saved: null }).ownTab]).toEqual([null, null, null]);
  });

  it("unfinishedUpload names this tab's newest upload only while it has not finished", () => {
    const unfinished = [entry(), stoppedEntry("network", "offline"), stoppedEntry("paused", null)];
    expect(unfinished.map((one) => unfinishedUpload([one]))).toEqual([ASSET, ASSET, ASSET]);
    const ended = [entry({ state: "uploaded", uploadedBytes: 3000, uploadedAt: T }), refusedEntry("replaced"), entry({ state: "canceled" })];
    expect([...ended.map((one) => unfinishedUpload([one])), unfinishedUpload([])]).toEqual([null, null, null, null]);
    // The newest decides between two.
    const olderSending = entry({ assetId: OTHER_ASSET, startedAt: T - 1000 });
    expect(unfinishedUpload([olderSending, entry({ state: "canceled" })])).toBeNull();
    expect(unfinishedUpload([entry({ state: "uploaded", uploadedAt: T, startedAt: T - 1000 }), entry({ assetId: OTHER_ASSET })])).toBe(OTHER_ASSET);
  });
});
