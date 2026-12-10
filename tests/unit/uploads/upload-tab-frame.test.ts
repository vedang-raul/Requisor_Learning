// What the Upload video tab shows (plan task 3.2b2, decision 6): one frame, picked in a fixed order
// from the tab's own state, this tab's uploads for the wizard's lesson and the lesson's status as the
// uploads provider last read it. The helpers beside it choose the tab a reopened lesson follows,
// fill the duration from the video, mark U4's steps and say whether U6 m's question is needed, and
// whether a first video is on its way for the publish row (plan task 3.2c). 3.2d1 draws this tab's
// stopped upload (U6 d, U6 e) until a read since shows the server has moved on, and how a refused one
// ended (U6 h, U6 l and the composed cards), whose pick replaces it. 3.2d2 draws a failed video (U6 g), one
// found too long while processing (U6 b), a Try again's render until a read since (U4), U6 k's card, U4's
// Remove for the upload's owner only, and asks U6 m only when learners would switch. 3.3a counts the tutor's own take
// uploading from the recorder tab as on its way, and splits lessonHasVideo into its saved and status halves. 3.3b
// exports that take's rule, recordingOnItsWay, for the Record tab's frame.
import type { StopReason } from "@/lib/media/upload-answers";
import type { ChooseOutcome } from "@/lib/uploads/choose-video";
import type { LessonEntry, LessonStatus, LiveVideo, PendingUpload, UploadEntry, UploadsState } from "@/lib/uploads/types";
import type { Lesson } from "@/lib/types";
import {
  cardOf, filledDuration, lessonEntryOf, lessonHasVideo, newestUpload, processingSteps, recordingOnItsWay, renderSinceOf, replacesOf, savedYoutubeVideo,
  statusHasVideo, uploadTabFrame, uploadUnderWay, uploadsOf, videoTabFor, type FrameInput, type UploadCard,
} from "@/lib/uploads/upload-tab-frame";

const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const LESSON = "intro-course-lesson-1";
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const ELLIPSIS = String.fromCharCode(0x2026);

const entry = (over: Partial<UploadEntry> = {}): UploadEntry => ({
  assetId: ASSET, lessonId: LESSON, fileName: "lecture.mp4", sizeBytes: 3000, source: "file", state: "sending", uploadedBytes: 0,
  startBytes: 0, failure: null, done: [], startedAt: T, uploadedAt: null, ...over,
});
/** This tab's upload, stopped as given, with 1380 of its 3000 bytes held by the server (46%) and 2000 sent. */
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

const NOT_VIDEO: UploadCard = { kind: "refused", refusal: { kind: "not_video" } };
const DRAFT_FAILED: UploadCard = { kind: "draft_failed", stale: false, seconds: 2538 };
const TOO_MANY: UploadCard = { kind: "too_many", lines: ["You already have 3 unfinished uploads: in Week 2.", "Let one finish, or cancel or discard one, then try again."] };
const BASE: FrameInput = {
  allowUploads: true, card: null, preparing: false, saving: false, savedLesson: true, entries: [], lesson: read(statusOf(null)), renderSince: null,
};
const frame = (over: Partial<FrameInput>) => uploadTabFrame({ ...BASE, ...over });
const CHOOSE = { kind: "choose", waiting: false, openUploads: null };
const WAITING = { ...CHOOSE, waiting: true };
/** U4 for the asset: by default the status's upload processing, its owner's, sent from elsewhere, with no live video beside it. */
const processingFrame = (over: Record<string, unknown> = {}) => ({
  kind: "processing", step: "processing", assetId: ASSET, fileName: "lecture.mp4", sizeBytes: 3000, startedAt: null, sent: false, canRemove: true, replacing: false,
  ...over,
});
// U6 g's and U6 b's uploads, as the status read gives them: the render's error, or the length check's.
const FAILED = pending({ status: "failed", renderStatus: "error", error: "The video couldn't be sent for processing. Try again." });
const TOO_LONG = pending({ status: "rejected", renderStatus: "error", error: "The video is longer than the allowed length. Upload a shorter video." });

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
    const atUploaded = processingFrame({ step: "uploaded", startedAt: T + 2000, sent: true });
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
    expect(frame({ lesson: read(statusOf(pending({ status: "uploaded" }))) })).toEqual({ ...atUploaded, startedAt: null, sent: false });
    expect(frame({ lesson: read(statusOf(pending({ fileName: null, sizeBytes: null }))) })).toEqual(processingFrame({ fileName: null, sizeBytes: null }));
    expect(frame({ entries: [uploaded], lesson: read(statusOf(pending()), T + 5000) })).toEqual({ ...atUploaded, step: "processing" });
    expect(frame({ entries: [entry({ assetId: OTHER_ASSET, state: "uploaded", uploadedAt: T })], lesson: read(statusOf(pending()), T + 5000) }))
      .toMatchObject({ kind: "processing", startedAt: null });
    expect(frame({ entries: [entry({ state: "stopped" })], lesson: read(statusOf(pending())) })).toMatchObject({ kind: "processing", startedAt: null });
    // A replacement processing beats the live video.
    expect(frame({ lesson: read(statusOf(pending(), live())) })).toMatchObject({ kind: "processing", step: "processing" });
    // 7. A ready live video with nothing pending: U5.
    const shown = live();
    expect(frame({ lesson: read(statusOf(null, shown)) }))
      .toEqual({ kind: "ready", assetId: shown.assetId, fileName: "lecture.mp4", durationMs: 2_538_000, canEdit: shown.canEdit, done: null });
    expect(frame({ lesson: read(statusOf(null, live({ fileName: null, durationMs: null }))) }))
      .toEqual({ kind: "ready", assetId: shown.assetId, fileName: null, durationMs: null, canEdit: shown.canEdit, done: null });
    // 8. Otherwise U1, waiting while the tab prepares a pick or while the page saves.
    expect(frame({})).toEqual(CHOOSE);
    expect(frame({ preparing: true })).toEqual(WAITING);
    expect(frame({ saving: true })).toEqual(WAITING);
    expect(frame({ savedLesson: false, lesson: read(null) })).toEqual(CHOOSE);
    // A pending upload still taking parts falls through to U1 until 3.2d3 draws it; so do one the file check rejected
    // (no error, Later), a quarantined one (Stage C) and a live video still processing, as an edit leaves its video
    // ready and E2e draws nothing for one that isn't.
    for (const status of ["awaiting_upload", "uploading", "rejected", "quarantined"] as const) {
      expect(frame({ lesson: read(statusOf(pending({ status }))) })).toEqual(CHOOSE);
    }
    expect(frame({ lesson: read(statusOf(null, live({ status: "processing" }))) })).toEqual(CHOOSE);
    // This tab's canceled upload goes on to the status.
    expect(frame({ entries: [entry({ state: "canceled" })] })).toEqual(CHOOSE);
  });

  it("a stopped upload shows U6 d or U6 e", () => {
    // The read sent as the run began shows the upload still taking parts, so the stop stands.
    const uploading = read(statusOf(pending({ status: "uploading", uploadedBytes: 1380 })));
    const shown = { kind: "stopped", assetId: ASSET, fileName: "lecture.mp4", sizeBytes: 3000, why: "network", server: false, percent: 46 };
    // U6 d: the connection dropped. The percent is what the server holds (the done parts), not what was sent (2000 bytes, 66%).
    expect(frame({ entries: [stoppedEntry("network", "offline")], lesson: uploading })).toEqual(shown);
    // U6 d with C1's line: the server failed, or asked for a pause.
    expect(frame({ entries: [stoppedEntry("network", "server_error")], lesson: uploading })).toEqual({ ...shown, server: true });
    expect(frame({ entries: [stoppedEntry("network", "rate_limited")], lesson: uploading })).toEqual({ ...shown, server: true });
    // U6 e: signed out.
    expect(frame({ entries: [stoppedEntry("signed_out", "signed_out")], lesson: uploading })).toEqual({ ...shown, why: "signed_out" });
    // Nothing held yet reads 0%.
    expect(frame({ entries: [stoppedEntry("network", "offline", { done: [] })], lesson: uploading })).toMatchObject({ kind: "stopped", percent: 0 });
    // With no read since the run began: a saved lesson whose first read hasn't answered, or a never-saved one.
    expect(frame({ entries: [stoppedEntry("network", "offline")], lesson: read(null, null) })).toEqual(shown);
    expect(frame({ entries: [stoppedEntry("network", "offline")], savedLesson: false, lesson: null })).toEqual(shown);
    // A stop on another tab's lock has no frame of its own: it goes on to the status, U1 here and U4 for a processing upload.
    expect(frame({ entries: [stoppedEntry("locked", null, { done: [] })], lesson: uploading })).toEqual(CHOOSE);
    expect(frame({ entries: [stoppedEntry("locked", null, { done: [] })], lesson: read(statusOf(pending())) })).toMatchObject({ kind: "processing" });
    // The newest upload decides: a newer one sending beats an older stop, and a stop beats an older one still
    // sending (which the tab can't start beside it, but the recorder may, 3.3). A card from a pick still comes first.
    const newer = entry({ assetId: OTHER_ASSET, startedAt: T + 1000 });
    expect(frame({ entries: [stoppedEntry("network", "offline"), newer], lesson: uploading })).toEqual({ kind: "uploading", upload: newer });
    const olderSending = entry({ assetId: OTHER_ASSET, startedAt: T - 60_000 });
    expect(frame({ entries: [olderSending, stoppedEntry("network", "offline")], lesson: uploading })).toEqual(shown);
    expect(frame({ card: NOT_VIDEO, entries: [stoppedEntry("network", "offline")], lesson: uploading })).toEqual({ kind: "card", card: NOT_VIDEO, waiting: false });
  });

  it("a stop a switch paused has no frame of its own", () => {
    // Plan task 3.2d4b: the wizard carries a paused upload on before the Upload tab shows again, so its stop draws no U6 d
    // and offers no Retry; it goes on to the status, as a locked stop does.
    const paused = stoppedEntry("paused", null);
    const uploading = read(statusOf(pending({ status: "uploading", uploadedBytes: 1380 })));
    expect(frame({ entries: [paused], lesson: uploading })).toEqual(CHOOSE);
    expect(frame({ entries: [paused], lesson: read(statusOf(pending())) })).toEqual(processingFrame());
    // Nor is it on its way for the publish row, as U6 d isn't.
    expect(uploadUnderWay({ allowUploads: true, savedLesson: true, entries: [paused], lesson: uploading, renderSince: null })).toBe(false);
  });

  it("a stopped upload yields to a read sent since it started", () => {
    const stopped = stoppedEntry("network", "offline");
    const under = (status: LessonStatus | null, sentAt: number) => frame({ entries: [stopped], lesson: read(status, sentAt) });
    // A read sent at or after the run began that shows it still taking parts: the stop stands.
    for (const status of ["awaiting_upload", "uploading"] as const) {
      expect(under(statusOf(pending({ status })), T)).toMatchObject({ kind: "stopped" });
      expect(under(statusOf(pending({ status })), T + 9000)).toMatchObject({ kind: "stopped" });
    }
    // One that shows it uploaded or further along (complete's answer was lost), another upload, none, or the lesson
    // missing: the status's frame, as today. Retry would only repeat what the server did, or meet replaced.
    expect(under(statusOf(pending({ status: "uploaded" })), T)).toEqual(processingFrame({ step: "uploaded" }));
    expect(under(statusOf(pending()), T)).toMatchObject({ kind: "processing", step: "processing" });
    expect(under(statusOf(FAILED), T)).toMatchObject({ kind: "failed" });
    for (const status of ["rejected", "ready", "quarantined"] as const) expect(under(statusOf(pending({ status })), T)).toEqual(CHOOSE);
    expect(under(statusOf(pending({ assetId: OTHER_ASSET, status: "uploading" })), T)).toEqual(CHOOSE);
    expect(under(statusOf(pending({ assetId: OTHER_ASSET })), T)).toMatchObject({ kind: "processing" });
    expect(under(statusOf(null), T)).toEqual(CHOOSE);
    expect(under(statusOf(null, live()), T)).toMatchObject({ kind: "ready" });
    expect(under(null, T)).toEqual(CHOOSE);
    // A read sent before the run began changes nothing, whatever it shows.
    for (const status of [statusOf(pending()), statusOf(null), statusOf(pending({ assetId: OTHER_ASSET })), null]) {
      expect(under(status, T - 1)).toMatchObject({ kind: "stopped" });
    }
    // A Retry's run begins at the Retry, so a read sent before it doesn't count once that run stops.
    const retried = stoppedEntry("network", "offline", { startedAt: T + 60_000 });
    expect(frame({ entries: [retried], lesson: read(statusOf(null), T + 59_999) })).toMatchObject({ kind: "stopped" });
    expect(frame({ entries: [retried], lesson: read(statusOf(null), T + 60_000) })).toEqual(CHOOSE);
    // A sign-out's stop yields the same way.
    const signedOut = stoppedEntry("signed_out", "signed_out");
    expect(frame({ entries: [signedOut], lesson: read(statusOf(null), T) })).toEqual(CHOOSE);
    expect(frame({ entries: [signedOut], lesson: read(statusOf(null), T - 1) })).toMatchObject({ kind: "stopped", why: "signed_out" });
  });

  it("a refused upload shows its end", () => {
    const rows: ReadonlyArray<readonly [reason: StopReason, rejectReason: string | null, end: string]> = [
      ["replaced", null, "replaced"],
      ["rejected", "wrong_file_type", "wrong_file"],
      ["rejected", "too_many_parts", "rejected"],
      ["rejected", null, "rejected"],
      ["expired", null, "expired"],
      ["upload_gone", null, "gone"],
      ["forbidden", null, "not_allowed"],
      ["not_found", null, "other"],
      ["storage_refused", null, "other"],
      ["etag_missing", null, "other"],
      ["unexpected", null, "other"],
    ];
    expect(rows.map(([reason, rejectReason]) => frame({ entries: [refusedEntry(reason, rejectReason)] })))
      .toEqual(rows.map(([, , end]) => ({ kind: "ended", assetId: ASSET, fileName: "lecture.mp4", end, waiting: false })));
    // wrong_state draws no card: the store has the lesson read at once, and the status decides.
    expect(frame({ entries: [refusedEntry("wrong_state")] })).toEqual(CHOOSE);
    expect(frame({ entries: [refusedEntry("wrong_state")], lesson: read(statusOf(pending())) })).toMatchObject({ kind: "processing" });
    // An end card stays whatever the status shows, until OK or a new start drops it.
    expect(frame({ entries: [refusedEntry("expired")], lesson: read(statusOf(null, live()), T + 5000) })).toMatchObject({ kind: "ended", end: "expired" });
    // Its picks wait as U1's do: while a pick prepares, the page saves, or a saved lesson's first read is out.
    for (const over of [{ saving: true }, { preparing: true }, { lesson: read(null, null) }]) {
      expect(frame({ entries: [refusedEntry("upload_gone")], ...over })).toMatchObject({ kind: "ended", waiting: true });
    }
    // The newest decides: a newer upload sending beats it, it beats an older one still sending, and a card from a
    // pick still comes first.
    const newer = entry({ assetId: OTHER_ASSET, startedAt: T + 1000 });
    expect(frame({ entries: [refusedEntry("replaced"), newer] })).toEqual({ kind: "uploading", upload: newer });
    expect(frame({ entries: [entry({ assetId: OTHER_ASSET, startedAt: T - 60_000 }), refusedEntry("upload_gone")] })).toMatchObject({ kind: "ended", end: "gone" });
    expect(frame({ card: NOT_VIDEO, entries: [refusedEntry("upload_gone")] })).toEqual({ kind: "card", card: NOT_VIDEO, waiting: false });
  });

  it("replacesOf names this tab's ended upload, for an end card's pick to replace", () => {
    // Every end card's upload: its pick replaces it, so the create never meets 409 upload_exists (S4). Read from the
    // uploads alone, so a card from that pick (U6 a, b or c) over the end card doesn't turn it into a plain pick.
    for (const reason of ["replaced", "rejected", "expired", "upload_gone", "forbidden", "not_found", "storage_refused", "etag_missing", "unexpected"] as const) {
      expect([reason, replacesOf([refusedEntry(reason)])]).toEqual([reason, ASSET]);
    }
    // A plain pick sends null: no upload, a wrong_state refusal (no card), or this tab's newest upload in any other state.
    expect(replacesOf([])).toBeNull();
    expect(replacesOf([refusedEntry("wrong_state")])).toBeNull();
    for (const state of ["sending", "stopped", "uploaded", "canceled"] as const) expect(replacesOf([entry({ state })])).toBeNull();
    // Only the newest decides.
    expect(replacesOf([refusedEntry("upload_gone"), entry({ assetId: OTHER_ASSET, state: "uploaded", startedAt: T + 1000 })])).toBeNull();
    expect(replacesOf([entry({ assetId: OTHER_ASSET, state: "uploaded", startedAt: T - 1000 }), refusedEntry("upload_gone")])).toBe(ASSET);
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
    const BASE_UNDER = { allowUploads: true, savedLesson: true, entries: [], lesson: read(statusOf(null)), renderSince: null };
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
    // Nor this tab's stopped upload (U6 d or U6 e), or any end card (U6 h, U6 l and the composed cards C3 to C7).
    const stillUploading = read(statusOf(pending({ status: "uploading" })));
    for (const stopped of [stoppedEntry("network", "offline"), stoppedEntry("signed_out", "signed_out")]) {
      expect([frame({ entries: [stopped], lesson: stillUploading }).kind, under({ entries: [stopped], lesson: stillUploading })]).toEqual(["stopped", false]);
    }
    const ends: ReadonlyArray<readonly [StopReason, string | null]> = [
      ["rejected", "wrong_file_type"], ["replaced", null], ["rejected", null], ["upload_gone", null], ["forbidden", null], ["not_found", null], ["expired", null],
    ];
    for (const [reason, rejectReason] of ends) {
      const ended = refusedEntry(reason, rejectReason);
      expect([reason, frame({ entries: [ended] }).kind, under({ entries: [ended] })]).toEqual([reason, "ended", false]);
    }
    // An end card covers only this tab's own upload: when the read shows another upload on its way (such as
    // the one that replaced this tab's, from another tab or the recorder), that one counts (U7's R5 note).
    const othersProcessing = read(statusOf(pending({ assetId: OTHER_ASSET })));
    for (const [reason, rejectReason] of ends) {
      const ended = refusedEntry(reason, rejectReason);
      expect([reason, under({ entries: [ended], lesson: othersProcessing })]).toEqual([reason, true]);
    }
    expect(under({ entries: [entry({ state: "canceled" })], lesson: othersProcessing })).toBe(true);
    // A Try again's render on a failed first video, until a read since answers: U4, so the publish row waits (3.2d2).
    const failedRead = read(statusOf(FAILED), T);
    expect([frame({ lesson: failedRead, renderSince: T + 1 }).kind, under({ lesson: failedRead, renderSince: T + 1 })]).toEqual(["processing", true]);
    // Not U6 g, a failed video, or U6 b, one found too long: neither goes live.
    expect([frame({ lesson: failedRead }).kind, under({ lesson: failedRead })]).toEqual(["failed", false]);
    expect([frame({ lesson: read(statusOf(TOO_LONG)) }).kind, under({ lesson: read(statusOf(TOO_LONG)) })]).toEqual(["tooLong", false]);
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

  it("uploadUnderWay counts the tutor's own take uploading from the recorder tab", () => {
    // The take uploads through the recorder tab's own provider (plan task 3.3a, decision 2), so this tab holds no entry
    // for it: the lesson's status read is all it has. The board's note: a pending take from the recorder's window counts.
    const BASE_UNDER = { allowUploads: true, savedLesson: true, entries: [], lesson: read(statusOf(null)), renderSince: null };
    const under = (over: Partial<FrameInput>) => uploadUnderWay({ ...BASE_UNDER, ...over });
    const take = (over: Partial<PendingUpload> = {}): LessonEntry =>
      read(statusOf(pending({ source: "recording", fileName: "pricing-bread-recording.webm", status: "uploading", uploadedBytes: 1200, ...over })));
    for (const status of ["awaiting_upload", "uploading"] as const) {
      expect([status, under({ lesson: take({ status }) })]).toEqual([status, true]);
      // The Upload tab still draws U1 for it (3.2d's S2): only the publish row counts it.
      expect([status, frame({ lesson: take({ status }) })]).toEqual([status, CHOOSE]);
    }
    // Not another tutor's take, which the product owner's Q10 ruling reads as missing, nor one past its 3 days; the tab draws
    // U1 for both too. Nor a file still taking parts (unchanged), a take that failed, was rejected or is quarantined, or any
    // take with uploads off.
    const others: ReadonlyArray<readonly [string, LessonEntry]> = [
      ["another tutor's", take({ mine: false })],
      ["expired, uploading", take({ expired: true })],
      ["expired, awaiting_upload", take({ status: "awaiting_upload", expired: true })],
    ];
    expect(others.map(([name, lesson]) => [name, under({ lesson }), frame({ lesson })])).toEqual(others.map(([name]) => [name, false, CHOOSE]));
    const notOnItsWay: ReadonlyArray<readonly [string, LessonEntry]> = [
      ["a file's", take({ source: "file", fileName: "lecture.mp4" })],
      ["failed", take({ status: "failed" })],
      ["rejected", take({ status: "rejected" })],
      ["quarantined", take({ status: "quarantined" })],
    ];
    expect(notOnItsWay.map(([name, lesson]) => [name, under({ lesson })])).toEqual(notOnItsWay.map(([name]) => [name, false]));
    expect(under({ allowUploads: false, lesson: take() })).toBe(false);
  });

  it("recordingOnItsWay is the tutor's own take, still taking parts, inside its 3 days", () => {
    // Exported for the Record tab's frame (plan task 3.3b), which draws R2's box by the very rule the publish row counts a
    // take by. It reads the status alone: a pending recording, the tutor's own, awaiting_upload or uploading, not expired.
    const take = (over: Partial<PendingUpload> = {}): LessonStatus =>
      statusOf(pending({ source: "recording", fileName: "pricing-bread-recording.webm", status: "uploading", uploadedBytes: 1200, ...over }));
    expect([recordingOnItsWay(take()), recordingOnItsWay(take({ status: "awaiting_upload", uploadedBytes: 0 }))]).toEqual([true, true]);
    // Beside a live video too: the take is what is on its way.
    expect(recordingOnItsWay(statusOf(pending({ source: "recording", status: "uploading" }), live()))).toBe(true);
    const others: ReadonlyArray<readonly [string, LessonStatus | null]> = [
      ["another tutor's", take({ mine: false })],
      ["past its 3 days, uploading", take({ expired: true })],
      ["past its 3 days, awaiting_upload", take({ status: "awaiting_upload", expired: true })],
      ["a file's", take({ source: "file", fileName: "lecture.mp4" })],
      ["uploaded", take({ status: "uploaded" })],
      ["processing", take({ status: "processing" })],
      ["failed", take({ status: "failed" })],
      ["rejected", take({ status: "rejected" })],
      ["quarantined", take({ status: "quarantined" })],
      ["nothing pending", statusOf(null)],
      ["a live recording alone", statusOf(null, live({ source: "recording" }))],
      ["no read", null],
    ];
    expect(others.map(([name, status]) => [name, recordingOnItsWay(status)])).toEqual(others.map(([name]) => [name, false]));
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
    // U6 k's conflict is a card, whose Replace it with this file waits as U1's picks do (3.2d2).
    const conflict: ChooseOutcome = {
      kind: "conflict", other: { assetId: OTHER_ASSET, createdAt: "2026-12-05T10:42:00.000Z" }, chosen: { file: new File(["v"], "lecture.mp4"), seconds: 2538 },
    };
    expect(cardOf(conflict)).toBe(conflict);
    const card = cardOf(conflict) as UploadCard;
    expect([frame({ card }), frame({ card, preparing: true })]).toEqual([{ kind: "card", card: conflict, waiting: false }, { kind: "card", card: conflict, waiting: true }]);
  });

  it("reads the wizard's lesson and its uploads by own key only", () => {
    const mine = entry();
    const state: UploadsState = {
      uploads: { [ASSET]: mine, [OTHER_ASSET]: entry({ assetId: OTHER_ASSET, lessonId: "intro-course-lesson-2" }) },
      lessons: { [LESSON]: read(statusOf(null)) },
      watching: {},
      pausedUntil: 0,
      renders: {},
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
    // The render the provider follows for the lesson's pending upload, as its last read shows it (3.2d2), or with none
    // pending for its live video (a new version, plan task E2e).
    const elsewhere = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
    const renders: UploadsState["renders"] = {
      [ASSET]: { lessonId: LESSON, requestedAt: T }, [OTHER_ASSET]: { lessonId: LESSON, requestedAt: T + 5 },
      [elsewhere]: { lessonId: "intro-course-lesson-2", requestedAt: T + 9 },
    };
    const showing = (waiting: PendingUpload | null): number | null => renderSinceOf({ ...state, renders, lessons: { [LESSON]: read(statusOf(waiting)) } }, LESSON);
    expect([showing(pending()), showing(pending({ assetId: OTHER_ASSET }))]).toEqual([T, T + 5]);
    // None when the read shows neither a pending upload nor a live video, one no render is followed for, or one followed
    // for another lesson; nor for a lesson with no read, or with nothing followed.
    const unfollowed = "1c2d3e4f-5061-4b72-8c83-d4e5f6071829";
    expect([showing(null), showing(pending({ assetId: unfollowed })), showing(pending({ assetId: elsewhere }))]).toEqual([null, null, null]);
    expect([renderSinceOf({ ...state, renders }, "intro-course-lesson-3"), renderSinceOf(state, LESSON)]).toEqual([null, null]);
    // So a read sent before Try again's answer that shows another upload in its place, which another tab started
    // meanwhile, draws that upload as the status does, never as the render's U4.
    const replacedMeanwhile = read(statusOf(pending({ assetId: OTHER_ASSET, status: "uploading" })), T + 59_000);
    const meanwhile: UploadsState = { ...state, renders: { [ASSET]: { lessonId: LESSON, requestedAt: T + 60_000 } }, lessons: { [LESSON]: replacedMeanwhile } };
    expect(frame({ lesson: replacedMeanwhile, renderSince: renderSinceOf(meanwhile, LESSON) })).toEqual(CHOOSE);
  });

  it("failed, too-long (U6 b) and followed-render frames; processing carries assetId and canRemove", () => {
    // U6 g: the pending upload failed to process, whoever sent it, over a live video too.
    const shownFailed = { kind: "failed", assetId: ASSET, fileName: "lecture.mp4", sizeBytes: 3000 };
    expect(frame({ lesson: read(statusOf(FAILED)) })).toEqual(shownFailed);
    expect(frame({ lesson: read(statusOf({ ...FAILED, mine: false, fileName: null, sizeBytes: null }, live())) })).toEqual({ ...shownFailed, fileName: null, sizeBytes: null });
    // U6 b after processing: rejected with an error, which only duration_over_cap gives (state.ts:54).
    expect(frame({ lesson: read(statusOf(TOO_LONG)) })).toEqual({ kind: "tooLong", assetId: ASSET, fileName: "lecture.mp4" });
    expect(frame({ lesson: read(statusOf(TOO_LONG, live())) })).toMatchObject({ kind: "tooLong" });
    // A rejection with no error is the file check's (state.ts:50), which made no render: U1, with no reason (Later).
    expect(frame({ lesson: read(statusOf(pending({ status: "rejected" }))) })).toEqual(CHOOSE);
    // A card, this tab's own upload and an unread lesson come first, as for every status frame.
    expect(frame({ card: NOT_VIDEO, lesson: read(statusOf(FAILED)) })).toMatchObject({ kind: "card" });
    expect(frame({ entries: [entry()], lesson: read(statusOf(TOO_LONG)) })).toMatchObject({ kind: "uploading" });
    // So does this tab's upload that finished with no read since: a replacement chosen from U6 g or U6 b that finished
    // before any read showed it is U4 at "uploaded", never the failed or too-long upload it replaced.
    const replacement = entry({ assetId: OTHER_ASSET, state: "uploaded", uploadedBytes: 3000, uploadedAt: T + 2000 });
    for (const replaced of [FAILED, TOO_LONG]) {
      expect(frame({ entries: [replacement], lesson: read(statusOf(replaced), T + 1999) }))
        .toEqual(processingFrame({ assetId: OTHER_ASSET, step: "uploaded", startedAt: T + 2000, sent: true }));
    }
    // A followed render: until a read sent since Try again's request answers, U4 at processing from the request,
    // drawn from the read that showed the upload failed. Sent from elsewhere, it knows no length: the wizard's is
    // another file's (sent stays false).
    const R = T + 60_000;
    const atRender = processingFrame({ startedAt: R });
    expect(frame({ lesson: read(statusOf(FAILED), R - 1), renderSince: R })).toEqual(atRender);
    // Beside a ready live video too, which stays the lesson's until this one is ready (U5b's case).
    expect(frame({ lesson: read(statusOf(FAILED, live()), R - 1), renderSince: R })).toEqual({ ...atRender, replacing: true });
    // A read sent since decides; while the render is followed, U4 keeps the request as its start, and the length is
    // known only for an upload this tab sent.
    const sentEarlier = entry({ state: "uploaded", uploadedAt: T + 2000 });
    expect(frame({ lesson: read(statusOf(pending()), R), renderSince: R })).toEqual(atRender);
    expect(frame({ entries: [sentEarlier], lesson: read(statusOf(pending()), R), renderSince: R })).toEqual({ ...atRender, sent: true });
    expect(frame({ entries: [sentEarlier], lesson: read(statusOf(FAILED), R - 1), renderSince: R })).toEqual({ ...atRender, sent: true });
    expect(frame({ lesson: read(statusOf(FAILED), R), renderSince: R })).toEqual(shownFailed);
    expect(frame({ lesson: read(statusOf(null, live()), R), renderSince: R })).toMatchObject({ kind: "ready" });
    // With no pending upload in the read it would be drawn from, nothing shows it.
    expect(frame({ lesson: read(statusOf(null), R - 1), renderSince: R })).toEqual(CHOOSE);
    // canRemove: the upload's owner, or the tab that sent it; never another tutor's, whose DELETE answers 404 (C23).
    expect(frame({ lesson: read(statusOf(pending({ mine: false }))) })).toEqual(processingFrame({ canRemove: false }));
    expect(frame({ entries: [sentEarlier], lesson: read(statusOf(pending({ mine: false })), T + 5000) })).toEqual(processingFrame({ startedAt: T + 2000, sent: true }));
    expect(frame({ lesson: read(statusOf({ ...FAILED, mine: false }), R - 1), renderSince: R })).toEqual({ ...atRender, canRemove: false });
    expect(frame({ entries: [entry({ state: "uploaded", uploadedAt: T })], lesson: read(null, null) })).toMatchObject({ kind: "processing", canRemove: true });
    // replacing: a ready live video stays the lesson's until this one is ready (U5b's case), beside this tab's upload too.
    expect(frame({ lesson: read(statusOf(pending(), live())) })).toEqual(processingFrame({ replacing: true }));
    expect(frame({ lesson: read(statusOf(pending(), live({ status: "processing" }))) })).toEqual(processingFrame());
    expect(frame({ entries: [sentEarlier], lesson: read(statusOf(null, live()), T + 1999) }))
      .toEqual(processingFrame({ step: "uploaded", startedAt: T + 2000, sent: true, replacing: true }));
    // sent: only this tab's finished upload of the asset; its stopped one, whose complete's answer was lost, knows none.
    expect(frame({ entries: [stoppedEntry("network", "offline")], lesson: read(statusOf(pending())) })).toEqual(processingFrame());
  });

  it("lessonHasVideo counts only what learners would switch from", () => {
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
    // A live video counts, whatever its state.
    expect(lessonHasVideo(placeholder, statusOf(null, live()))).toBe(true);
    expect(lessonHasVideo({ format: "reading", youtubeId: "" }, statusOf(null, live({ status: "processing" })))).toBe(true);
    // So does a pending upload that is uploaded or processing, which goes live once ready (S1).
    for (const status of ["uploaded", "processing"] as const) expect([status, lessonHasVideo(placeholder, statusOf(pending({ status })))]).toEqual([status, true]);
    // Not one still taking parts (U6 k asks then), nor a failed, rejected or expired one: none goes live, so no one switches.
    for (const status of ["awaiting_upload", "uploading", "failed", "rejected"] as const) {
      expect([status, lessonHasVideo(placeholder, statusOf(pending({ status })))]).toEqual([status, false]);
    }
    expect(lessonHasVideo(placeholder, statusOf(pending({ status: "uploading", expired: true })))).toBe(false);
    // A saved YouTube video still counts beside any of them, as a live one does.
    expect(lessonHasVideo(youtube, statusOf(FAILED))).toBe(true);
    expect(lessonHasVideo(placeholder, statusOf(FAILED, live()))).toBe(true);
  });

  it("savedYoutubeVideo and statusHasVideo are lessonHasVideo's two halves", () => {
    // Split for the recorder (plan task 3.3a, decision 3): the lesson tab hands it the saved half through the brief, and the
    // recorder reads the status half from its own reads. Each half's answers are pinned, then lessonHasVideo against both.
    const saves: ReadonlyArray<readonly [string, Pick<Lesson, "format" | "youtubeId"> | null, boolean]> = [
      ["never saved", null, false],
      ["YouTube", { format: "video", youtubeId: "dQw4w9WgXcQ" }, true],
      ["YouTube, no format", { format: undefined, youtubeId: "dQw4w9WgXcQ" }, true],
      ["placeholder", { format: "video", youtubeId: "REPLACE_ME" }, false],
      ["no id", { format: "video", youtubeId: "" }, false],
      ["reading", { format: "reading", youtubeId: "dQw4w9WgXcQ" }, false],
      ["code", { format: "code-tutorial", youtubeId: "dQw4w9WgXcQ" }, false],
    ];
    const statuses: ReadonlyArray<readonly [string, LessonStatus | null, boolean]> = [
      ["no read", null, false],
      ["nothing", statusOf(null), false],
      ["live, ready", statusOf(null, live()), true],
      ["live, processing", statusOf(null, live({ status: "processing" })), true],
      ["awaiting_upload", statusOf(pending({ status: "awaiting_upload" })), false],
      ["uploading", statusOf(pending({ status: "uploading" })), false],
      ["uploaded", statusOf(pending({ status: "uploaded" })), true],
      ["processing", statusOf(pending({ status: "processing" })), true],
      ["failed", statusOf(FAILED), false],
      ["rejected", statusOf(TOO_LONG), false],
      ["expired", statusOf(pending({ status: "uploading", expired: true })), false],
      ["failed beside live", statusOf(FAILED, live()), true],
    ];
    expect(saves.map(([name, saved]) => [name, savedYoutubeVideo(saved)])).toEqual(saves.map(([name, , has]) => [name, has]));
    expect(statuses.map(([name, status]) => [name, statusHasVideo(status)])).toEqual(statuses.map(([name, , has]) => [name, has]));
    const rows = saves.flatMap(([savedName, saved, savedHas]) => statuses.map(([statusName, status, statusHas]) =>
      [`${savedName} / ${statusName}`, lessonHasVideo(saved, status), saved !== null && (savedHas || statusHas)] as const));
    expect(rows.filter(([, has, wanted]) => has !== wanted)).toEqual([]);
    expect(rows).toHaveLength(84);
  });
});
