// What the lesson wizard's Record tab shows with lecture video on (plan task 3.3b): one frame, picked in a fixed
// order from the course, the card a failed draft save left and the lesson's status as the uploads provider last read
// it. The take uploads from the recorder's own tab, so this tab holds no entry for it: the status read is all it has.
// R2's box follows the very rule the publish row counts a take by (recordingOnItsWay), so the two can't disagree.
// Beside the frame: the share of the take the server holds, for R2's bar, and the card the opener's draft save leaves.
// Since the owner's ask of 10 Dec (a trim for recorded video), a ready recording is the Upload tab's own box for a ready
// live video (liveVideoFrame): U5 with the video's id and whether this person may edit it, E3 and E4.
import type { LessonSaveOutcome } from "@/lib/courses/course-save";
import type { AssetStatus } from "@/lib/media/types";
import { recordCardOf, recordTabFrame, takePercent, type RecordCard, type RecordFrameInput } from "@/lib/uploads/record-tab-frame";
import type { LessonEntry, LessonStatus, LiveVideo, NewVersion, PendingUpload } from "@/lib/uploads/types";
import { liveVideoFrame, recordingOnItsWay, uploadUnderWay } from "@/lib/uploads/upload-tab-frame";

const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const MIB = 1024 ** 2;
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
/** The lesson's live recording: another asset than the take. */
const LIVE_ASSET = "2d3e4f50-6172-4c83-9d94-e5f607182930";
const CREATED = "2026-12-05T11:59:00.000Z";
/** When a new version of the live recording was asked for: two minutes before T. */
const ASKED = "2026-12-05T11:58:00.000Z";

/** The lesson's pending upload as the status read gives it: by default the tutor's own take, still uploading, with 108 of its 284 MB held. */
const take = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  assetId: ASSET, status: "uploading", renderStatus: null, error: null, source: "recording", fileName: "pricing-bread-recording.webm",
  sizeBytes: 284 * MIB, uploadedBytes: 108 * MIB, createdAt: CREATED, expired: false, mine: true, ...over,
});
const live = (over: Partial<LiveVideo> = {}): LiveVideo => ({
  status: "ready", source: "recording", fileName: "pricing-bread-recording.webm", durationMs: 761_000, assetId: LIVE_ASSET,
  newVersion: null, edited: false, canEdit: true, captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null, ...over,
});
/** A new version of the live recording, being made, as the status read gives it. */
const version = (over: Partial<NewVersion> = {}): NewVersion => ({ renderStatus: "submitted", keptMs: 736_000, createdAt: ASKED, ...over });
const statusOf = (waiting: PendingUpload | null, shown: LiveVideo | null = null): LessonStatus =>
  ({ lesson: { title: "Pricing bread", courseTitle: "Intro" }, live: shown, pending: waiting });
/** The lesson as the provider holds it: its status, from a read sent at sentAt (null before any answered). */
const read = (status: LessonStatus | null, sentAt: number | null = T): LessonEntry =>
  ({ status, sentAt, nextReadAt: (sentAt ?? T) + 5000, missing: sentAt !== null && status === null });

const BASE: RecordFrameInput = { allowUploads: true, savedLesson: true, card: null, lesson: read(statusOf(null)), renderSince: null };
const frame = (over: Partial<RecordFrameInput>) => recordTabFrame({ ...BASE, ...over });
const LAUNCHER = { kind: "launcher" };
/** What a ready live recording's box always carries, as the Upload tab's rule gives it: the video's id, name and length, and whether this person may edit it. */
const READY_BOX = { assetId: LIVE_ASSET, fileName: "pricing-bread-recording.webm", durationMs: 761_000, canEdit: true };
const READY = { kind: "ready", ...READY_BOX, done: null };
const FAILED_CARD: RecordCard = { stale: false };
const STALE_CARD: RecordCard = { stale: true };

describe("the Record tab's frame", () => {
  it("recordTabFrame draws the lesson's recording on the Record tab, in order", () => {
    const uploading = read(statusOf(take()));
    // 1. Off comes first, in a course that is still an unsaved AI draft: over a card and over a take.
    expect(frame({ allowUploads: false })).toEqual({ kind: "off" });
    expect(frame({ allowUploads: false, savedLesson: false, card: FAILED_CARD, lesson: uploading })).toEqual({ kind: "off" });
    // 2. The card a failed draft save left, with its stale flag, while the lesson is still unsaved: over whatever was read.
    expect(frame({ savedLesson: false, card: FAILED_CARD, lesson: read(null) })).toEqual({ kind: "card", stale: false });
    expect(frame({ savedLesson: false, card: STALE_CARD, lesson: null })).toEqual({ kind: "card", stale: true });
    expect(frame({ savedLesson: false, card: FAILED_CARD, lesson: uploading })).toEqual({ kind: "card", stale: false });
    // Once a pick on the Upload tab or a full save made the lesson, the same card gives what the status gives: its Try
    // again would do nothing, as the opener saves a draft for a never-saved lesson only.
    expect(frame({ savedLesson: true, card: FAILED_CARD })).toEqual(LAUNCHER);
    expect(frame({ savedLesson: true, card: STALE_CARD })).toEqual(LAUNCHER);
    expect(frame({ savedLesson: true, card: FAILED_CARD, lesson: uploading })).toMatchObject({ kind: "take" });
    // 3. R2's box: the tutor's own take still taking parts, with what the server holds, beside a ready live video too.
    const shownTake = { kind: "take", createdAt: CREATED, sizeBytes: 284 * MIB, uploadedBytes: 108 * MIB };
    expect(frame({ lesson: uploading })).toEqual(shownTake);
    expect(frame({ lesson: read(statusOf(take({ status: "awaiting_upload", uploadedBytes: 0 }))) })).toEqual({ ...shownTake, uploadedBytes: 0 });
    expect(frame({ lesson: read(statusOf(take({ sizeBytes: null }))) })).toEqual({ ...shownTake, sizeBytes: null });
    expect(frame({ lesson: read(statusOf(take(), live())) })).toEqual(shownTake);
    expect(frame({ lesson: read(statusOf(take(), live({ source: "file" }))) })).toEqual(shownTake);
    // 4. R3's box: the recording uploaded, then processing, whoever sent it. Remove is for its owner only (C23), and
    // it is replacing only beside a ready live video, which stays the lesson's until this one is ready.
    const processing = take({ status: "processing", renderStatus: "submitted", uploadedBytes: 284 * MIB });
    const shownProcessing = { kind: "processing", step: "processing", assetId: ASSET, createdAt: CREATED, sizeBytes: 284 * MIB, canRemove: true, replacing: false };
    expect(frame({ lesson: read(statusOf(take({ status: "uploaded", uploadedBytes: 284 * MIB }))) })).toEqual({ ...shownProcessing, step: "uploaded" });
    expect(frame({ lesson: read(statusOf(processing)) })).toEqual(shownProcessing);
    expect(frame({ lesson: read(statusOf({ ...processing, sizeBytes: null })) })).toEqual({ ...shownProcessing, sizeBytes: null });
    expect(frame({ lesson: read(statusOf({ ...processing, mine: false })) })).toEqual({ ...shownProcessing, canRemove: false });
    expect(frame({ lesson: read(statusOf({ ...processing, status: "uploaded", mine: false })) })).toEqual({ ...shownProcessing, step: "uploaded", canRemove: false });
    expect(frame({ lesson: read(statusOf(processing, live())) })).toEqual({ ...shownProcessing, replacing: true });
    expect(frame({ lesson: read(statusOf(processing, live({ source: "file" }))) })).toEqual({ ...shownProcessing, replacing: true });
    expect(frame({ lesson: read(statusOf(processing, live({ status: "processing" }))) })).toEqual(shownProcessing);
    // 5. U5 for a recording: a ready live recording with nothing pending, with its length when the read has one. Changed
    // on purpose for the owner's ask of 10 Dec (a trim for recorded video): this frame was { kind, durationMs } alone
    // (C-R10), which left the box no video id for Edit video and no word of a new version (frame C-R10's gap). It is now
    // the Upload tab's box for a ready live video, as frames E3 and C1 b draw the Record tab's ready card.
    expect(frame({ lesson: read(statusOf(null, live())) })).toEqual(READY);
    expect(frame({ lesson: read(statusOf(null, live({ durationMs: null }))) })).toEqual({ ...READY, durationMs: null });
    // A never-saved lesson with no card reads the same: the status decides.
    expect(frame({ savedLesson: false, lesson: read(statusOf(null, live())) })).toEqual(READY);
    // 6. Otherwise the launcher: nothing here has an approved frame on the Record tab (C-R8; Later 3.3-L6).
    const failed = take({ status: "failed", renderStatus: "error", error: "The video couldn't be sent for processing. Try again." });
    const launchers: ReadonlyArray<readonly [string, LessonEntry | null]> = [
      ["another tutor's take, uploading", read(statusOf(take({ mine: false })))],
      ["another tutor's take, awaiting_upload", read(statusOf(take({ mine: false, status: "awaiting_upload" })))],
      ["an expired take, uploading", read(statusOf(take({ expired: true })))],
      ["an expired take, awaiting_upload", read(statusOf(take({ status: "awaiting_upload", expired: true })))],
      ["a file, awaiting_upload", read(statusOf(take({ source: "file", status: "awaiting_upload" })))],
      ["a file, uploading", read(statusOf(take({ source: "file" })))],
      ["a file, uploaded", read(statusOf(take({ source: "file", status: "uploaded" })))],
      ["a file, processing", read(statusOf(take({ source: "file", status: "processing" })))],
      ["a recording that failed", read(statusOf(failed))],
      ["a recording rejected, with an error", read(statusOf(take({ status: "rejected", renderStatus: "error", error: "The video is longer than the allowed length. Upload a shorter video." })))],
      ["a recording rejected, with no error", read(statusOf(take({ status: "rejected" })))],
      ["a recording quarantined", read(statusOf(take({ status: "quarantined" })))],
      ["a ready live file", read(statusOf(null, live({ source: "file" })))],
      ["a live recording that isn't ready", read(statusOf(null, live({ status: "processing" })))],
      ["a ready live recording beside a file processing", read(statusOf(take({ source: "file", status: "processing" }), live()))],
      ["a ready live recording beside a recording that failed", read(statusOf(failed, live()))],
      ["a ready live recording beside another tutor's take", read(statusOf(take({ mine: false }), live()))],
      ["nothing", read(statusOf(null))],
      ["a 404", read(null)],
      ["missing, with a take left beside it", { ...uploading, missing: true }],
      ["missing, with a ready recording left beside it", { ...read(statusOf(null, live())), missing: true }],
      ["a read not yet answered", read(null, null)],
      ["no entry", null],
    ];
    expect(launchers.map(([name, lesson]) => [name, frame({ lesson })])).toEqual(launchers.map(([name]) => [name, LAUNCHER]));
  });

  it("a ready recording is drawn by the Upload tab's own rule: E3 while a version is made, E4's Failed and Done", () => {
    /** The frame for the live recording as given, with nothing pending, from a read sent at sentAt. */
    const shown = (over: Partial<LiveVideo>, renderSince: number | null = null, sentAt: number = T) =>
      frame({ lesson: read(statusOf(null, live(over)), sentAt), renderSince });
    // E3 (editor.html:521-530) while a new version is made, whoever asked for it, timed from when it was asked for.
    const MAKING = { kind: "versionMaking", ...READY_BOX, keptMs: 736_000, startedAt: Date.parse(ASKED) };
    for (const renderStatus of ["queued", "submitted"] as const) {
      expect([renderStatus, shown({ newVersion: version({ renderStatus }) })]).toEqual([renderStatus, MAKING]);
    }
    // At once after a version this wizard asked for, until a read sent since shows it: the read is from before the ask,
    // so the new length isn't known yet, and the Failed card's Try again can't be pressed twice.
    expect(shown({}, T + 60_000)).toEqual({ ...MAKING, keptMs: null, startedAt: T + 60_000 });
    expect(shown({}, T + 60_000, T + 60_000)).toEqual(READY);
    // E4's Failed, only for someone who may edit: its Try again is theirs alone (the renders route answers anyone else 404).
    for (const renderStatus of ["error", "canceled"] as const) {
      expect([renderStatus, shown({ newVersion: version({ renderStatus }) })]).toEqual([renderStatus, { kind: "versionFailed", ...READY_BOX }]);
      expect([renderStatus, shown({ newVersion: version({ renderStatus }), canEdit: false })]).toEqual([renderStatus, { ...READY, canEdit: false }]);
    }
    // A tutor who may not edit the recording gets canEdit false, so the box draws no Edit video for them; E3 shows to
    // every manager, as on the Upload tab.
    expect(shown({ canEdit: false })).toEqual({ ...READY, canEdit: false });
    expect(shown({ newVersion: version(), canEdit: false })).toEqual({ ...MAKING, canEdit: false });
    // E4's Done, after a switch this wizard's provider saw to a shorter version.
    const switched: LessonEntry = { ...read(statusOf(null, live({ durationMs: 736_000, edited: true }))), wentLive: { beforeMs: 761_000 } };
    expect(frame({ lesson: switched })).toEqual({ ...READY, durationMs: 736_000, done: { afterMs: 736_000, beforeMs: 761_000 } });
    // The very rule, called and never copied (Q6): for each of these, the frame is liveVideoFrame's own answer.
    const rows: ReadonlyArray<readonly [name: string, video: LiveVideo, lesson: LessonEntry, renderSince: number | null]> = [
      ["ready", live(), read(statusOf(null, live())), null],
      ["making", live({ newVersion: version() }), read(statusOf(null, live({ newVersion: version() }))), null],
      ["asked here", live(), read(statusOf(null, live())), T + 60_000],
      ["failed", live({ newVersion: version({ renderStatus: "error" }) }), read(statusOf(null, live({ newVersion: version({ renderStatus: "error" }) }))), null],
      ["switched", live({ durationMs: 736_000, edited: true }), switched, null],
    ];
    expect(rows.map(([name, , lesson, renderSince]) => [name, frame({ lesson, renderSince })]))
      .toEqual(rows.map(([name, video, lesson, renderSince]) => [name, liveVideoFrame(video, lesson, renderSince)]));
    // A version asked for reaches only the ready recording's box: R2's box beside it, R3's box, the card and the
    // launcher read as before, as a pending upload beats the live video.
    const asked = T + 60_000;
    expect(frame({ lesson: read(statusOf(take(), live())), renderSince: asked })).toMatchObject({ kind: "take" });
    expect(frame({ lesson: read(statusOf(take({ status: "processing" }), live())), renderSince: asked })).toMatchObject({ kind: "processing", replacing: true });
    expect(frame({ savedLesson: false, card: FAILED_CARD, lesson: read(statusOf(null, live())), renderSince: asked })).toEqual({ kind: "card", stale: false });
    expect(frame({ lesson: read(statusOf(null, live({ source: "file" }))), renderSince: asked })).toEqual(LAUNCHER);
  });

  it("a ready recording whose full-length copy is still being made carries editWaits, by the Upload tab's own rule (the TK design's T13)", () => {
    expect(frame({ lesson: read(statusOf(null, live({ editWaits: true }))) })).toEqual({ ...READY, editWaits: true });
    expect(Object.hasOwn(frame({ lesson: read(statusOf(null, live())) }), "editWaits")).toBe(false);
  });

  it("the take is exactly the one the publish row counts", () => {
    // Over every source, owner, status and expiry: R2's box shows exactly when recordingOnItsWay says so, and the publish
    // row counts each such take as on its way (uploadUnderWay), so the tab never draws a take the row doesn't wait for.
    const STATUSES: readonly AssetStatus[] = ["awaiting_upload", "uploading", "uploaded", "processing", "ready", "failed", "rejected", "quarantined", "deleting", "deleted"];
    const rows = (["recording", "file"] as const).flatMap((source) => [true, false].flatMap((mine) => STATUSES.flatMap((status) => [false, true].map((expired) => {
      const lesson = read(statusOf(take({ source, mine, status, expired })));
      return {
        name: `${source}, ${mine ? "mine" : "another tutor's"}, ${status}${expired ? ", expired" : ""}`,
        drawn: frame({ lesson }).kind === "take",
        onItsWay: recordingOnItsWay(lesson.status),
        counted: uploadUnderWay({ allowUploads: true, savedLesson: true, entries: [], lesson, renderSince: null }),
      };
    }))));
    expect(rows).toHaveLength(80);
    expect(rows.filter((row) => row.drawn !== row.onItsWay).map((row) => row.name)).toEqual([]);
    expect(rows.filter((row) => row.drawn && !row.counted).map((row) => row.name)).toEqual([]);
    expect(rows.filter((row) => row.drawn).map((row) => row.name)).toEqual(["recording, mine, awaiting_upload", "recording, mine, uploading"]);
  });

  it("takePercent is the server's share, floored and held to 100, and none without a size", () => {
    // The status sends the size apart from what is held, as null until it is known, so the percent can't divide by it then;
    // nor by a size that isn't above 0, whose share would be no number at all, or one without end.
    expect([takePercent(null, 0), takePercent(null, 108 * MIB), takePercent(0, 0), takePercent(0, 4096), takePercent(-1, 0)]).toEqual([null, null, null, null, null]);
    expect(takePercent(284 * MIB, 108 * MIB)).toBe(38);
    // Floored, so it reads 100 only once the server holds it all; and never past 100, whatever the count says.
    expect([takePercent(1000, 0), takePercent(1000, 999), takePercent(1000, 1000)]).toEqual([0, 99, 100]);
    expect([takePercent(1000, 1001), takePercent(1000, 5000)]).toEqual([100, 100]);
  });

  it("recordCardOf keeps a failed draft save for the card", () => {
    const outcomes: readonly LessonSaveOutcome[] = ["saved", "failed", "stale"];
    expect(outcomes.map((outcome) => recordCardOf(outcome))).toEqual([null, { stale: false }, { stale: true }]);
  });
});
