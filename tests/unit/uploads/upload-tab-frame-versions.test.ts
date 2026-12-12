// The Upload video tab's frame for a new version of the lesson's ready video (plan task E2e): the same box as U5, drawn
// as E3 while the version is made, as E4's Failed for someone who may edit after one failed, and as U5 with E4's Done
// after a switch this tab saw to a shorter version; and E3 at once after an ask from this tab, until a read sent since.
// Only a ready live video with no pending upload is drawn so, where U5 was picked before. The statuses are built as the
// uploads provider keeps them, all made up: nothing calls the network.
import type { LessonEntry, LessonStatus, LiveVideo, NewVersion, PendingUpload, UploadEntry, UploadsState, WentLive } from "@/lib/uploads/types";
import {
  liveVideoFrame, renderSinceOf, statusHasVideo, uploadTabFrame, uploadUnderWay, videoTabFor, type FrameInput, type UploadCard,
} from "@/lib/uploads/upload-tab-frame";

const T = Date.UTC(2026, 11, 8, 12, 0, 0);
/** When this tab asked for a new version: a minute after T. */
const R = T + 60_000;
const LESSON = "intro-course-lesson-1";
/** The live video. */
const ASSET = "2d3e4f50-6172-4c83-9d94-e5f607182930";
/** A new upload for the lesson. */
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const ELSEWHERE = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
const UNFOLLOWED = "1c2d3e4f-5061-4b72-8c83-d4e5f6071829";

// upload-tab-frame.test.ts's small builders, with a new upload as another asset than the live video.
const entry = (over: Partial<UploadEntry> = {}): UploadEntry => ({
  assetId: OTHER_ASSET, lessonId: LESSON, fileName: "lecture-v2.mp4", sizeBytes: 3000, source: "file", state: "sending", uploadedBytes: 0,
  startBytes: 0, failure: null, done: [], startedAt: T, uploadedAt: null, ...over,
});
const pending = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  assetId: OTHER_ASSET, status: "processing", renderStatus: "submitted", error: null, source: "file", fileName: "lecture-v2.mp4",
  sizeBytes: 3000, uploadedBytes: 3000, createdAt: "2026-12-08T11:59:00.000Z", expired: false, mine: true, ...over,
});
/** A new version of the live video, being made, asked for two minutes before T. */
const version = (over: Partial<NewVersion> = {}): NewVersion => ({ renderStatus: "submitted", keptMs: 577_000, createdAt: "2026-12-08T11:58:00.000Z", ...over });
const live = (over: Partial<LiveVideo> = {}): LiveVideo => ({
  status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 602_000, assetId: ASSET, newVersion: null, edited: false, canEdit: true,
  captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null, ...over,
});
const statusOf = (waiting: PendingUpload | null, shown: LiveVideo | null = null): LessonStatus =>
  ({ lesson: { title: "Week 1", courseTitle: "Intro" }, live: shown, pending: waiting });
/** The lesson as the provider holds it: its status, from a read sent at sentAt, with the key a switch this tab saw leaves only when given. */
const read = (status: LessonStatus | null, sentAt: number | null = T, wentLive?: WentLive): LessonEntry => ({
  status, sentAt, nextReadAt: (sentAt ?? T) + 5000, missing: sentAt !== null && status === null, ...(wentLive === undefined ? {} : { wentLive }),
});
/** A read showing the live video as given and nothing pending. */
const showing = (shown: Partial<LiveVideo>, sentAt: number = T, wentLive?: WentLive): LessonEntry => read(statusOf(null, live(shown)), sentAt, wentLive);

const BASE: FrameInput = {
  allowUploads: true, card: null, preparing: false, saving: false, savedLesson: true, entries: [], lesson: read(statusOf(null)), renderSince: null,
};
const frame = (over: Partial<FrameInput>) => uploadTabFrame({ ...BASE, ...over });
const CHOOSE = { kind: "choose", waiting: false, openUploads: null };
const BOX = { assetId: ASSET, fileName: "lecture.mp4", durationMs: 602_000, canEdit: true };
const U5 = { kind: "ready", ...BOX, done: null };
const MAKING = { kind: "versionMaking", ...BOX, keptMs: 577_000, startedAt: T - 120_000 };
const FAILED = { kind: "versionFailed", ...BOX };

describe("the Upload video tab's frame for a new version of its ready video", () => {
  it("a ready video with a version being made draws E3, not U5", () => {
    for (const renderStatus of ["queued", "submitted"] as const) {
      expect([renderStatus, frame({ lesson: showing({ newVersion: version({ renderStatus }) }) })]).toEqual([renderStatus, MAKING]);
    }
    // E3 shows to every manager: its switched-off Replace video is for them too.
    expect(frame({ lesson: showing({ newVersion: version(), canEdit: false }) })).toEqual({ ...MAKING, canEdit: false });
    // A createdAt that doesn't parse leaves the start unknown.
    expect(frame({ lesson: showing({ newVersion: version({ createdAt: "soon" }) }) })).toEqual({ ...MAKING, startedAt: null });
    expect(frame({ lesson: showing({}) })).toEqual(U5);
  });

  it("the ready box carries editWaits from the live video, only as true, in each of its three frames (the TK design's T13)", () => {
    // A trimmed take's live video while its full-length copy is made: Edit video waits, so the box says so.
    expect(frame({ lesson: showing({ editWaits: true }) })).toEqual({ ...U5, editWaits: true });
    expect(frame({ lesson: showing({ newVersion: version(), editWaits: true }) })).toEqual({ ...MAKING, editWaits: true });
    expect(frame({ lesson: showing({ newVersion: version({ renderStatus: "error" }), editWaits: true }) })).toEqual({ ...FAILED, editWaits: true });
    expect(liveVideoFrame(live({ editWaits: true }), null, null)).toEqual({ ...U5, editWaits: true });
    // Without it, the box has no such key at all, as before (D14), so every older pin of a frame stands.
    for (const shown of [{}, { newVersion: version() }, { newVersion: version({ renderStatus: "error" }) }]) {
      expect([shown, Object.hasOwn(frame({ lesson: showing(shown) }), "editWaits")]).toEqual([shown, false]);
    }
  });

  it("a failed version is drawn as Failed only for someone who may edit; anyone else keeps U5", () => {
    for (const renderStatus of ["error", "canceled"] as const) {
      expect([renderStatus, frame({ lesson: showing({ newVersion: version({ renderStatus }) }) })]).toEqual([renderStatus, FAILED]);
      // Try again is theirs alone (the renders route answers anyone else 404), and no frame words a failed version for a
      // manager who can't: the video learners see is ready.
      expect([renderStatus, frame({ lesson: showing({ newVersion: version({ renderStatus }), canEdit: false }) })]).toEqual([renderStatus, { ...U5, canEdit: false }]);
    }
  });

  it("Done shows only when this page saw the switch and the new version is shorter", () => {
    const SAW: WentLive = { beforeMs: 602_000 };
    expect(frame({ lesson: showing({ durationMs: 577_000, edited: true }, T, SAW) }))
      .toEqual({ kind: "ready", ...BOX, durationMs: 577_000, done: { afterMs: 577_000, beforeMs: 602_000 } });
    // No wentLive key: a reload, or someone who didn't watch the switch.
    expect(frame({ lesson: showing({ durationMs: 577_000, edited: true }) })).toEqual({ ...U5, durationMs: 577_000 });
    // No entry at all, as the Record tab's frame may call the exported rule (Q6): no switch was seen, so no Done.
    expect(liveVideoFrame(live({ durationMs: 577_000, edited: true }), null, null)).toEqual({ ...U5, durationMs: 577_000 });
    // Not shorter by the clock, in whole seconds, or no length to compare: "9:37, down from 9:37" would say nothing.
    const notShorter: ReadonlyArray<readonly [name: string, afterMs: number | null, beforeMs: number]> = [
      ["the same length", 602_000, 602_000],
      ["longer", 700_000, 602_000],
      ["shorter by less than the clock shows", 602_400, 602_900],
      ["a length that isn't known", null, 602_000],
    ];
    expect(notShorter.map(([name, afterMs, beforeMs]) => [name, frame({ lesson: showing({ durationMs: afterMs, edited: true }, T, { beforeMs }) })]))
      .toEqual(notShorter.map(([name, afterMs]) => [name, { ...U5, durationMs: afterMs }]));
    // The edge: one second less by the clock is Done, "10:01, down from 10:02".
    expect(frame({ lesson: showing({ durationMs: 601_999, edited: true }, T, SAW) })).toEqual({ ...U5, durationMs: 601_999, done: { afterMs: 601_999, beforeMs: 602_000 } });
    // A wentLive still on the entry while a version is made, or after one failed for someone who may edit: E3 or Failed, which carry no done.
    expect(frame({ lesson: showing({ newVersion: version() }, T, SAW) })).toEqual(MAKING);
    expect(frame({ lesson: showing({ newVersion: version({ renderStatus: "error" }) }, T, SAW) })).toEqual(FAILED);
  });

  it("a version this tab asked for draws E3 at once, from the request, until a read sent since", () => {
    const bridged = { ...MAKING, keptMs: null, startedAt: R };
    // The read was sent before the answer, so it shows the video as it was: no new version yet, or the old failed one,
    // whose Try again mustn't be pressed twice and whose length may be another edit's.
    expect(frame({ lesson: showing({}, R - 1), renderSince: R })).toEqual(bridged);
    expect(frame({ lesson: showing({ newVersion: version({ renderStatus: "error" }) }, R - 1), renderSince: R })).toEqual(bridged);
    // A read sent at the request or after decides; while the render is followed, E3 keeps the request as its start.
    expect(frame({ lesson: showing({ newVersion: version() }, R), renderSince: R })).toEqual({ ...bridged, keptMs: 577_000 });
    expect(frame({ lesson: showing({ newVersion: version({ renderStatus: "error" }) }, R), renderSince: R })).toEqual(FAILED);
    expect(frame({ lesson: showing({}, R), renderSince: R })).toEqual(U5);
    // With nothing followed, a version being made starts at its createdAt.
    expect(frame({ lesson: showing({ newVersion: version() }, R), renderSince: null })).toEqual(MAKING);
    // Beside a pending upload processing, Try again's render is U4's, as before: the bridge is the ready box's alone.
    expect(frame({ lesson: read(statusOf(pending(), live({ newVersion: version() })), R - 1), renderSince: R })).toEqual({
      kind: "processing", step: "processing", assetId: OTHER_ASSET, fileName: "lecture-v2.mp4", sizeBytes: 3000, startedAt: R, sent: false, canRemove: true,
      replacing: true,
    });
  });

  it("the new frames are picked only for a ready live video with no pending upload", () => {
    // Green from the start: it holds the order while the ready line changes. With a version being made, each still wins.
    const making = live({ newVersion: version() });
    const withVersion = (waiting: PendingUpload | null = null, sentAt: number | null = T): LessonEntry => read(statusOf(waiting, making), sentAt);
    const notVideo: UploadCard = { kind: "refused", refusal: { kind: "not_video" } };
    const sending = entry();
    const finished = entry({ state: "uploaded", uploadedBytes: 3000, uploadedAt: T + 2000 });
    expect(frame({ allowUploads: false, lesson: withVersion() })).toEqual({ kind: "off" });
    expect(frame({ card: notVideo, lesson: withVersion() })).toEqual({ kind: "card", card: notVideo, waiting: false });
    expect(frame({ entries: [sending], lesson: withVersion() })).toEqual({ kind: "uploading", upload: sending });
    expect(frame({ entries: [finished], lesson: withVersion(null, T + 1999) })).toEqual({
      kind: "processing", step: "uploaded", assetId: OTHER_ASSET, fileName: "lecture-v2.mp4", sizeBytes: 3000, startedAt: T + 2000, sent: true, canRemove: true,
      replacing: true,
    });
    const failedUpload = pending({ status: "failed", renderStatus: "error", error: "The video couldn't be sent for processing. Try again." });
    const tooLong = pending({ status: "rejected", renderStatus: "error", error: "The video is longer than the allowed length. Upload a shorter video." });
    expect([frame({ lesson: withVersion(pending()) }), frame({ lesson: withVersion(failedUpload) }), frame({ lesson: withVersion(tooLong) })].map(({ kind }) => kind))
      .toEqual(["processing", "failed", "tooLong"]);
    expect(frame({ lesson: withVersion(null, null) })).toEqual({ ...CHOOSE, waiting: true });
    // A pending upload still taking parts beside it is U1, as today; so is a live video that isn't ready, with a queued version.
    expect(frame({ lesson: withVersion(pending({ status: "uploading", uploadedBytes: 1380 })) })).toEqual(CHOOSE);
    expect(frame({ lesson: read(statusOf(null, live({ status: "processing", newVersion: version({ renderStatus: "queued" }) }))) })).toEqual(CHOOSE);
    // A stop a switch paused draws nothing of its own (3.2d4b), and the upload it paused is still pending: U1, never E3.
    const paused = entry({
      state: "stopped", uploadedBytes: 2000, done: [{ partNumber: 1, etag: "0a1b2c3d", size: 1380 }],
      failure: { kind: "stopped", why: "paused", reason: null, retryAfterMs: null },
    });
    expect(frame({ entries: [paused], lesson: withVersion(pending({ status: "uploading", uploadedBytes: 1380 })) })).toEqual(CHOOSE);
  });

  it("renderSinceOf reads the live video's followed render only when no upload is pending, by own key", () => {
    const renders: UploadsState["renders"] = {
      [ASSET]: { lessonId: LESSON, requestedAt: T }, [OTHER_ASSET]: { lessonId: LESSON, requestedAt: T + 5 },
      [ELSEWHERE]: { lessonId: "intro-course-lesson-2", requestedAt: T + 9 },
    };
    const stateOf = (status: LessonStatus): UploadsState => ({ uploads: {}, lessons: { [LESSON]: read(status) }, watching: {}, pausedUntil: 0, renders });
    const since = (waiting: PendingUpload | null, shown: LiveVideo | null): number | null => renderSinceOf(stateOf(statusOf(waiting, shown)), LESSON);
    // A new version of the live video, with no upload pending.
    expect(since(null, live())).toBe(T);
    // A pending upload's own render, as before; and an unfollowed pending upload is never timed by the live video's follow.
    expect(since(pending(), live())).toBe(T + 5);
    expect(since(pending({ assetId: UNFOLLOWED }), live())).toBeNull();
    // A live video followed for another lesson, and a read with neither.
    expect([since(null, live({ assetId: ELSEWHERE })), since(null, null)]).toEqual([null, null]);
    // A lesson with no read, and ids that name something on the prototype.
    const shown = stateOf(statusOf(null, live()));
    expect(["intro-course-lesson-3", "constructor", "__proto__"].map((id) => renderSinceOf(shown, id))).toEqual([null, null, null]);
  });

  it("a version being made or failed is not a video on its way", () => {
    // Green from the start: U7's publish row keeps counting the live video, and a version changes nothing a save sends.
    const under = (lesson: LessonEntry, renderSince: number | null = null): boolean =>
      uploadUnderWay({ allowUploads: true, savedLesson: true, entries: [], lesson, renderSince });
    const statuses = [statusOf(null, live({ newVersion: version() })), statusOf(null, live({ newVersion: version({ renderStatus: "error" }) })), statusOf(null, live())];
    expect([under(read(statuses[0])), under(read(statuses[1])), under(read(statuses[2], R - 1), R), under(read(statuses[2]))]).toEqual([false, false, false, false]);
    // The tab a reopened lesson follows is still the live video's source, and each is still a video.
    expect(statuses.map((status) => videoTabFor(null, status))).toEqual(["upload", "upload", "upload"]);
    expect(videoTabFor(null, statusOf(null, live({ source: "recording", newVersion: version() })))).toBe("edit");
    expect(statuses.map((status) => statusHasVideo(status))).toEqual([true, true, true]);
  });
});
