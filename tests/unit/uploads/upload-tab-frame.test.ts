// What the Upload video tab shows (plan task 3.2b2, decision 6): one frame, picked in a fixed order
// from the tab's own state, this tab's uploads for the wizard's lesson and the lesson's status as the
// uploads provider last read it. The helpers beside it choose the tab a reopened lesson follows,
// fill the duration from the video, mark U4's steps and say whether U6 m's question is needed, and
// whether a first video is on its way for the publish row (plan task 3.2c).
import type { ChooseOutcome } from "@/lib/uploads/choose-video";
import type { LessonEntry, LessonStatus, LiveVideo, PendingUpload, UploadEntry, UploadsState } from "@/lib/uploads/types";
import {
  cardOf, filledDuration, lessonEntryOf, lessonHasVideo, newestUpload, processingSteps, uploadTabFrame, uploadUnderWay, uploadsOf, videoTabFor,
  type FrameInput, type UploadCard,
} from "@/lib/uploads/upload-tab-frame";

const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const LESSON = "intro-course-lesson-1";
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const ELLIPSIS = String.fromCharCode(0x2026);

const entry = (over: Partial<UploadEntry> = {}): UploadEntry => ({
  assetId: ASSET, lessonId: LESSON, fileName: "lecture.mp4", sizeBytes: 3000, source: "file", state: "sending", uploadedBytes: 0,
  failure: null, done: [], startedAt: T, uploadedAt: null, ...over,
});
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

const NOT_VIDEO: UploadCard = { kind: "refused", refusal: { kind: "not_video" } };
const DRAFT_FAILED: UploadCard = { kind: "draft_failed", stale: false, seconds: 2538 };
const TOO_MANY: UploadCard = { kind: "too_many", lines: ["You already have 3 unfinished uploads: in Week 2.", "Let one finish, or cancel or discard one, then try again."] };
const BASE: FrameInput = { allowUploads: true, card: null, preparing: false, saving: false, savedLesson: true, entries: [], lesson: read(statusOf(null)) };
const frame = (over: Partial<FrameInput>) => uploadTabFrame({ ...BASE, ...over });
const CHOOSE = { kind: "choose", waiting: false, openUploads: null };
const WAITING = { ...CHOOSE, waiting: true };

describe("the Upload video tab's frame", () => {
  it("picks the tab's frame in order", () => {
    const sending = entry();
    const uploaded = entry({ state: "uploaded", uploadedBytes: 3000, uploadedAt: T + 2000 });
    // 1. U6 i comes first: over a card, an upload and a status.
    expect(frame({ allowUploads: false, card: NOT_VIDEO, entries: [sending], lesson: read(statusOf(pending())) })).toEqual({ kind: "off" });
    // 2. A card, over this tab's upload and the status; a too_many card is U1 with U6 f above the drop zone.
    expect(frame({ card: NOT_VIDEO, entries: [sending], lesson: read(statusOf(pending())) })).toEqual({ kind: "card", card: NOT_VIDEO, waiting: false });
    expect(frame({ card: DRAFT_FAILED })).toEqual({ kind: "card", card: DRAFT_FAILED, waiting: false });
    // A card's picks wait as U1's do: while the page saves, so Try again or another file can't send a
    // draft beside the page's own save, and on a saved lesson until its first status read answers.
    expect(frame({ card: DRAFT_FAILED, saving: true })).toEqual({ kind: "card", card: DRAFT_FAILED, waiting: true });
    expect(frame({ card: NOT_VIDEO, preparing: true })).toEqual({ kind: "card", card: NOT_VIDEO, waiting: true });
    expect(frame({ card: NOT_VIDEO, lesson: read(null, null) })).toEqual({ kind: "card", card: NOT_VIDEO, waiting: true });
    expect(frame({ card: NOT_VIDEO, savedLesson: false, lesson: null })).toEqual({ kind: "card", card: NOT_VIDEO, waiting: false });
    expect(frame({ card: TOO_MANY })).toEqual({ ...CHOOSE, openUploads: TOO_MANY.kind === "too_many" ? TOO_MANY.lines : null });
    expect(frame({ card: TOO_MANY, saving: true })).toMatchObject({ kind: "choose", waiting: true });
    expect(frame({ card: TOO_MANY, lesson: read(null, null) })).toMatchObject({ kind: "choose", waiting: true });
    // 3. The newest upload still sending, over the status.
    const older = entry({ assetId: OTHER_ASSET, startedAt: T - 60_000 });
    expect(frame({ entries: [sending, older], lesson: read(statusOf(pending())) })).toEqual({ kind: "uploading", upload: sending });
    expect(frame({ entries: [older, sending] })).toEqual({ kind: "uploading", upload: sending });
    // And over a saved lesson whose first read hasn't answered: a new lesson's draft saved while its 404
    // reads were out, or failing, shows its upload's progress, not U1 waiting.
    expect(frame({ entries: [sending], lesson: read(null, null) })).toEqual({ kind: "uploading", upload: sending });
    expect(frame({ entries: [sending], lesson: null })).toEqual({ kind: "uploading", upload: sending });
    // 4. Finished uploading with no read sent since: U4 at "uploaded", from the entry, before any status shows it.
    const atUploaded = { kind: "processing", step: "uploaded", fileName: "lecture.mp4", sizeBytes: 3000, startedAt: T + 2000 };
    expect(frame({ entries: [uploaded], lesson: read(statusOf(null), T + 1999) })).toEqual(atUploaded);
    expect(frame({ entries: [uploaded], lesson: read(null, null) })).toEqual(atUploaded);
    expect(frame({ entries: [uploaded], lesson: null })).toEqual(atUploaded);
    // A read sent at or after the upload finished settles it: the status decides from then on.
    expect(frame({ entries: [uploaded], lesson: read(statusOf(pending()), T + 2000) })).toEqual({ ...atUploaded, step: "processing" });
    expect(frame({ entries: [uploaded], lesson: read(statusOf(null, live()), T + 2000) })).toMatchObject({ kind: "ready" });
    // 5. A saved lesson whose status no read has answered yet waits, so a drop can't slip past a video it hasn't shown.
    expect(frame({ lesson: read(null, null) })).toEqual(WAITING);
    expect(frame({ lesson: null })).toEqual(WAITING);
    // A never-saved lesson doesn't wait: its reads answer 404 until the draft is saved.
    expect(frame({ savedLesson: false, lesson: null })).toEqual(CHOOSE);
    // 6. An upload the server has, uploaded or processing: U4 at that step. It started when this tab's
    // upload of it finished; one this tab didn't send shows no start, and no name or size it doesn't know.
    expect(frame({ lesson: read(statusOf(pending({ status: "uploaded" }))) })).toEqual({ ...atUploaded, startedAt: null });
    expect(frame({ lesson: read(statusOf(pending({ fileName: null, sizeBytes: null }))) }))
      .toEqual({ kind: "processing", step: "processing", fileName: null, sizeBytes: null, startedAt: null });
    expect(frame({ entries: [uploaded], lesson: read(statusOf(pending()), T + 5000) })).toEqual({ ...atUploaded, step: "processing" });
    expect(frame({ entries: [entry({ assetId: OTHER_ASSET, state: "uploaded", uploadedAt: T })], lesson: read(statusOf(pending()), T + 5000) }))
      .toMatchObject({ kind: "processing", startedAt: null });
    expect(frame({ entries: [entry({ state: "stopped" })], lesson: read(statusOf(pending())) })).toMatchObject({ kind: "processing", startedAt: null });
    // A replacement processing beats the live video.
    expect(frame({ lesson: read(statusOf(pending(), live())) })).toMatchObject({ kind: "processing", step: "processing" });
    // 7. A ready live video with nothing pending: U5.
    expect(frame({ lesson: read(statusOf(null, live())) })).toEqual({ kind: "ready", fileName: "lecture.mp4", durationMs: 2_538_000 });
    expect(frame({ lesson: read(statusOf(null, live({ fileName: null, durationMs: null }))) })).toEqual({ kind: "ready", fileName: null, durationMs: null });
    // 8. Otherwise U1, waiting while the tab prepares a pick or while the page saves.
    expect(frame({})).toEqual(CHOOSE);
    expect(frame({ preparing: true })).toEqual(WAITING);
    expect(frame({ saving: true })).toEqual(WAITING);
    expect(frame({ savedLesson: false, lesson: read(null) })).toEqual(CHOOSE);
    // 3.2d's states fall through to U1 until 3.2d.
    for (const status of ["awaiting_upload", "uploading", "failed", "rejected", "quarantined"] as const) {
      expect(frame({ lesson: read(statusOf(pending({ status }))) })).toEqual(CHOOSE);
    }
    expect(frame({ lesson: read(statusOf(pending({ status: "failed" }), live())) })).toEqual(CHOOSE);
    expect(frame({ lesson: read(statusOf(null, live({ status: "processing" }))) })).toEqual(CHOOSE);
    for (const state of ["stopped", "refused", "canceled"] as const) expect(frame({ entries: [entry({ state })] })).toEqual(CHOOSE);
  });

  it("videoTabFor follows the video's source for every lesson, text and code included", () => {
    // 3.2c's saves keep a text or code lesson's text until its upload is ready, so the tab follows the
    // source for every lesson: it reads this tab's newest upload and the status, and no format.
    expect(videoTabFor.length).toBe(2);
    // A file goes to the Upload tab, a recording to Record.
    expect(videoTabFor(null, statusOf(pending()))).toBe("upload");
    expect(videoTabFor(null, statusOf(null, live()))).toBe("upload");
    expect(videoTabFor(null, statusOf(pending({ source: "recording" })))).toBe("edit");
    expect(videoTabFor(null, statusOf(null, live({ source: "recording" })))).toBe("edit");
    // The pending upload beats the live video.
    expect(videoTabFor(null, statusOf(pending({ source: "recording" }), live()))).toBe("edit");
    expect(videoTabFor(null, statusOf(pending(), live({ source: "recording" })))).toBe("upload");
    // This tab's upload still sending shows on the Upload tab, whatever its source; a finished one counts
    // only when the status names no source.
    expect(videoTabFor(entry({ source: "recording" }), statusOf(null, live({ source: "recording" })))).toBe("upload");
    expect(videoTabFor(entry({ state: "uploaded", uploadedAt: T, source: "recording" }), null)).toBe("edit");
    expect(videoTabFor(entry({ state: "uploaded", uploadedAt: T }), statusOf(null, live({ source: "recording" })))).toBe("edit");
    // A text or code lesson follows too: a format passed as 3.2b2 passed it changes nothing.
    const withFormat = videoTabFor as (...args: readonly unknown[]) => unknown;
    expect(withFormat(entry(), statusOf(pending()), "reading")).toBe("upload");
    expect(withFormat(null, statusOf(null, live({ source: "recording" })), "code-tutorial")).toBe("edit");
    // With no source, the tab follows the format as it does today.
    expect(videoTabFor(null, statusOf(null))).toBeNull();
    expect(videoTabFor(null, null)).toBeNull();
  });

  it("uploadUnderWay is true while the tab would show U2 or U4", () => {
    const BASE_UNDER = { allowUploads: true, savedLesson: true, entries: [], lesson: read(statusOf(null)) };
    const under = (over: Partial<FrameInput>) => uploadUnderWay({ ...BASE_UNDER, ...over });
    const uploaded = entry({ state: "uploaded", uploadedBytes: 3000, uploadedAt: T + 2000 });
    // U2: this tab's upload while it still sends, which U7's note counts as on its way, over an unread
    // lesson too (a new lesson's draft saved while its 404 reads were out).
    expect(under({ entries: [entry()] })).toBe(true);
    expect(under({ entries: [entry()], lesson: read(null, null) })).toBe(true);
    // U4: this tab's upload sent, with no read since; or an upload the server has, uploaded or processing,
    // beside a live video too (lessonVideoSave keeps that video counting).
    expect(under({ entries: [uploaded], lesson: read(statusOf(null), T + 1999) })).toBe(true);
    expect(under({ entries: [uploaded], lesson: null })).toBe(true);
    expect(under({ lesson: read(statusOf(pending({ status: "uploaded" }))) })).toBe(true);
    expect(under({ lesson: read(statusOf(pending())) })).toBe(true);
    expect(under({ lesson: read(statusOf(pending(), live())) })).toBe(true);
    // Not on its way: an upload still waiting for its parts, which the tab draws as U1 until 3.2d, whether
    // another tab sent it or it stopped; a failed or refused one; this tab's stopped, refused or canceled one.
    for (const status of ["awaiting_upload", "uploading", "failed", "rejected"] as const) expect(under({ lesson: read(statusOf(pending({ status }))) })).toBe(false);
    for (const state of ["stopped", "refused", "canceled"] as const) expect(under({ entries: [entry({ state })] })).toBe(false);
    // Nor a live ready video (U5), a saved lesson no read has answered (U1 waiting), nothing at all, or uploads off (U6 i).
    expect(under({ lesson: read(statusOf(null, live())) })).toBe(false);
    expect(under({ lesson: read(null, null) })).toBe(false);
    expect(under({ lesson: null })).toBe(false);
    expect(under({})).toBe(false);
    expect(under({ allowUploads: false, entries: [entry()], lesson: read(statusOf(pending())) })).toBe(false);
    // The tab's own card doesn't hide an upload on its way: a card in the input changes nothing.
    const withCard: FrameInput = { ...BASE_UNDER, card: NOT_VIDEO, preparing: false, saving: false, entries: [entry()] };
    const cardOverProcessing: FrameInput = { ...withCard, card: DRAFT_FAILED, entries: [], lesson: read(statusOf(pending())) };
    expect([uploadUnderWay(withCard), uploadUnderWay(cardOverProcessing)]).toEqual([true, true]);
  });

  it("filledDuration fills from the video unless the tutor typed", () => {
    // To the nearest minute, from 1 to 1440.
    expect(filledDuration("20", false, 2538)).toBe("42");
    expect(filledDuration("20", false, 2550)).toBe("43");
    expect(filledDuration("20", false, 29)).toBe("1");
    expect(filledDuration("20", false, 0)).toBe("1");
    expect(filledDuration("20", false, 200_000)).toBe("1440");
    // A typed duration, or no length to fill from, leaves the text as it is.
    expect(filledDuration("35", true, 2538)).toBe("35");
    expect(filledDuration("35", false, null)).toBe("35");
    expect(filledDuration("35", false, Number.NaN)).toBe("35");
    expect(filledDuration("35", false, Number.POSITIVE_INFINITY)).toBe("35");
  });

  it("processingSteps marks the current step", () => {
    const labels = ["Uploaded", "File checked", `Preparing it for learners${ELLIPSIS}`, "Ready to watch"];
    const steps = (states: readonly string[]) => labels.map((label, index) => ({ label, state: states[index] }));
    expect(processingSteps("processing")).toEqual(steps(["done", "done", "active", "todo"]));
    // The short "uploaded" state, before the complete call moves the upload to processing.
    expect(processingSteps("uploaded")).toEqual(steps(["done", "active", "todo", "todo"]));
  });

  it("keeps only the outcomes the tab draws as cards", () => {
    const started: ChooseOutcome = { kind: "started", assetId: ASSET };
    expect([NOT_VIDEO, DRAFT_FAILED, TOO_MANY].map((card) => cardOf(card))).toEqual([NOT_VIDEO, DRAFT_FAILED, TOO_MANY]);
    expect(cardOf(NOT_VIDEO)).toBe(NOT_VIDEO);
    const none: readonly ChooseOutcome[] = [started, { kind: "kept" }, { kind: "closed" }, { kind: "start_failed", message: "No." }];
    expect(none.map((outcome) => cardOf(outcome))).toEqual([null, null, null, null]);
  });

  it("reads the wizard's lesson and its uploads by own key only", () => {
    const mine = entry();
    const state: UploadsState = {
      uploads: { [ASSET]: mine, [OTHER_ASSET]: entry({ assetId: OTHER_ASSET, lessonId: "intro-course-lesson-2" }) },
      lessons: { [LESSON]: read(statusOf(null)) },
      watching: {},
      pausedUntil: 0,
    };
    expect(uploadsOf(state, LESSON)).toEqual([mine]);
    expect(uploadsOf(state, "intro-course-lesson-3")).toEqual([]);
    expect(lessonEntryOf(state, LESSON)).toBe(state.lessons[LESSON]);
    // An id that names something on the prototype finds nothing.
    expect(["intro-course-lesson-3", "constructor", "toString", "__proto__"].map((id) => lessonEntryOf(state, id))).toEqual([null, null, null, null]);
    // The newest by start, the first of a tie, or none.
    const older = entry({ assetId: OTHER_ASSET, startedAt: T - 1 });
    expect(newestUpload([older, mine])).toBe(mine);
    expect(newestUpload([mine, older])).toBe(mine);
    expect(newestUpload([mine, entry({ assetId: OTHER_ASSET })])).toBe(mine);
    expect(newestUpload([])).toBeNull();
  });

  it("lessonHasVideo: a saved lesson with a YouTube video, a live video or a pending upload (U6 m)", () => {
    const youtube = { format: "video", youtubeId: "dQw4w9WgXcQ" } as const;
    const placeholder = { format: "video", youtubeId: "REPLACE_ME" } as const;
    // A never-saved lesson never asks.
    expect(lessonHasVideo(null, statusOf(pending(), live()))).toBe(false);
    expect(lessonHasVideo(youtube, null)).toBe(true);
    expect(lessonHasVideo({ format: undefined, youtubeId: "dQw4w9WgXcQ" }, statusOf(null))).toBe(true);
    expect(lessonHasVideo(placeholder, statusOf(null))).toBe(false);
    expect(lessonHasVideo({ format: "video", youtubeId: "" }, null)).toBe(false);
    // Learners see no YouTube video on a text or code lesson.
    expect(lessonHasVideo({ format: "reading", youtubeId: "dQw4w9WgXcQ" }, null)).toBe(false);
    expect(lessonHasVideo({ format: "code-tutorial", youtubeId: "dQw4w9WgXcQ" }, statusOf(null))).toBe(false);
    // Any live video or pending upload counts, whatever its state.
    expect(lessonHasVideo(placeholder, statusOf(null, live()))).toBe(true);
    expect(lessonHasVideo(placeholder, statusOf(pending({ status: "failed" })))).toBe(true);
    expect(lessonHasVideo({ format: "reading", youtubeId: "" }, statusOf(null, live({ status: "processing" })))).toBe(true);
  });
});
