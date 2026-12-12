// What the recorder shows after Stop with lecture video on (plan task 3.3a): the lesson's find from its own status
// reads, when it watches the lesson, whether a read sent since Stop has answered (S12), the frame in decision 13's
// order, what Use this take replaces and whether it asks U6 m first (S4, S5), when the take is at risk (decision 6),
// and the recorder's state after a press and after each outcome (decision 7). 3.3c adds R4 for a stop on the
// connection, the server or a sign-out, with the share Retry carries on from as the Upload tab works it out; the
// stopped frame's yield to a read sent since the run started, which the recorder keeps once it shows the server holds
// the take; the card for a take over a cap; and Cancel upload's red line. Lessons, statuses and uploads are made up,
// and the store is 3.2a's real one, driven by hand: nothing calls the network.
import type { PartRecord } from "@/lib/media/parts";
import type { StopReason } from "@/lib/media/upload-answers";
import type { TakeOutcome } from "@/lib/uploads/start-take";
import {
  freshSince, lessonFind, serverSide, takeAfter, takeAfterCancel, takeAsksFirst, takeAtRisk, takeFrame, takeHeldNow, takeHold, takePressed, takeReplaces,
  takeUpload, takeUploaded, watchingLesson, FIND_LIMIT_MS, NO_TAKE, type LessonFind, type TakeCard, type TakeFrame, type TakeFrameInput, type TakeState,
} from "@/lib/uploads/take-frame";
import { TAKE_CANCEL_SIGNED_OUT, TAKE_START_REFUSED } from "@/lib/uploads/take-words";
import type {
  CreateRefusal, DiscardResult, LessonEntry, LessonStatus, LiveVideo, PendingUpload, UploadEntry, UploadsEvent, UploadsState,
} from "@/lib/uploads/types";
import { lessonEntryOf, uploadTabFrame, type UploadTabFrame } from "@/lib/uploads/upload-tab-frame";
import { DISCARD_REFUSED } from "@/lib/uploads/upload-words";
import { applyUploadsEvent, emptyUploads } from "@/lib/uploads/uploads-store";

const T = Date.UTC(2026, 11, 5, 12, 0, 0);
const LESSON = "intro-course-1764936000000";
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const OTHER_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const ENDED_ASSET = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
const TITLES = { title: "Supply chains basics", courseTitle: "Operations 101" };
const LINK_TITLE = "Pricing bread";
const LINES = ["You already have 3 unfinished uploads: in Demand planning, Inventory basics and Course welcome.", "Let one finish, or cancel or discard one, then try again."];
const CAP_LINES = ["This video is 43 minutes long.", "Videos can be up to 30 minutes. Trim it in your editing app, or split it into two lessons."];

const live = (over: Partial<LiveVideo> = {}): LiveVideo => ({
  status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 2_538_000, assetId: "2d3e4f50-6172-4c83-9d94-e5f607182930", newVersion: null,
  edited: false, canEdit: true, captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null, ...over,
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
const stopped = (why: "network" | "signed_out" | "locked" | "paused"): UploadEntry =>
  upload({ state: "stopped", failure: { kind: "stopped", why, reason: why === "network" || why === "signed_out" ? "offline" : null, retryAfterMs: null } });
/** The parts the server holds: one 1380-byte part of the take's 3000 bytes (46%), or every part (100%). */
const ONE_PART: readonly PartRecord[] = [{ partNumber: 1, etag: "0a1b2c3d", size: 1380 }];
const EVERY_PART: readonly PartRecord[] = [...ONE_PART, { partNumber: 2, etag: "1b2c3d4e", size: 1380 }, { partNumber: 3, etag: "2c3d4e5f", size: 240 }];
/** The take's upload stopped as given, with 2000 of its 3000 bytes sent and the given parts held by the server. */
const stoppedBy = (why: "network" | "signed_out", reason: StopReason, done: readonly PartRecord[] = ONE_PART, over: Partial<UploadEntry> = {}): UploadEntry =>
  upload({ state: "stopped", uploadedBytes: 2000, done, failure: { kind: "stopped", why, reason, retryAfterMs: null }, ...over });

/** The store after each event, from empty. */
const storeAfter = (events: readonly UploadsEvent[]): UploadsState => events.reduce(applyUploadsEvent, emptyUploads());
const watched: UploadsEvent = { type: "watched", lessonId: LESSON };
const answeredAt = (sentAt: number, status: LessonStatus | null): UploadsEvent =>
  ({ type: "read", lessonId: LESSON, sentAt, at: sentAt + 300, result: status === null ? { kind: "missing" } : { kind: "ok", status } });
const failedAt = (at: number): UploadsEvent => ({ type: "read_failed", lessonId: LESSON, at });
/** The lesson as the recorder tab's provider holds it after the events. */
const entryAfter = (events: readonly UploadsEvent[]): LessonEntry | null => lessonEntryOf(storeAfter(events), LESSON);
/** The lesson after one read, sent at sentAt, answered with the status, or a 404 for null. */
const readAt = (sentAt: number, status: LessonStatus | null): LessonEntry | null => entryAfter([watched, answeredAt(sentAt, status)]);

const FINDING: LessonFind = { kind: "finding" };
const MISSING: LessonFind = { kind: "missing" };
const FOUND: LessonFind = { kind: "found", status: statusOf(null) };
const BASE: TakeFrameInput = { card: null, upload: null, find: FOUND, starting: false, fresh: true, linkTitle: LINK_TITLE, lesson: null, held: false };
const frame = (over: Partial<TakeFrameInput>) => takeFrame({ ...BASE, ...over });
const CONFLICT: TakeCard = { kind: "conflict", otherAssetId: OTHER_ASSET };
const TOO_MANY: TakeCard = { kind: "too_many", lines: LINES };
const OVER_CAP: TakeCard = { kind: "over_cap", lines: CAP_LINES };
const refusal = (httpStatus: number, error: string): CreateRefusal => ({ httpStatus, error, code: null, retryAfterMs: null, extra: {} });
/** The recorder's take state, as no press has left it unless given. */
const state = (over: Partial<TakeState> = {}): TakeState => ({ assetId: null, card: null, refusal: null, held: false, cancelRefusal: null, ...over });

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
    // The read the lesson was found by predates the take: busy, and no words (C-R7). Since TK's T12, R1 also says whether
    // a press is out (pressing), changed on purpose: this wait is no press, so the trim still works through it.
    const before = entryAfter([watched, answeredAt(T + 1000, statusOf(null))]);
    expect(choose(before)).toEqual({ kind: "choose", find: { kind: "found", status: statusOf(null) }, busy: true, pressing: false });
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
      stopped("locked"),
    ];
    const everyUpload = [null, upload(), uploaded, refused("replaced"), canceled, stopped("network"), stopped("signed_out"), ...ends];
    // 1. A card beats any entry: R2's first card, U6 f's, or a take over a cap.
    expect(everyUpload.map((entry) => frame({ card: CONFLICT, upload: entry }))).toEqual(everyUpload.map(() => ({ kind: "conflict", otherAssetId: OTHER_ASSET })));
    expect(everyUpload.map((entry) => frame({ card: TOO_MANY, upload: entry }))).toEqual(everyUpload.map(() => ({ kind: "too_many", lines: LINES })));
    expect(everyUpload.map((entry) => frame({ card: OVER_CAP, upload: entry }))).toEqual(everyUpload.map(() => ({ kind: "over_cap", lines: CAP_LINES })));
    // 2. The take sending: R2, to the lesson the read found, or to the link's title when it hasn't been found.
    expect(frame({ upload: upload() })).toEqual({ kind: "uploading", upload: upload(), title: TITLES.title });
    expect([FINDING, MISSING].map((find) => frame({ upload: upload(), find }))).toEqual([FINDING, MISSING].map(() => ({ kind: "uploading", upload: upload(), title: LINK_TITLE })));
    // 3. Uploaded: R3.
    expect(frame({ upload: uploaded })).toEqual({ kind: "uploaded", title: TITLES.title });
    expect(frame({ upload: uploaded, find: MISSING })).toEqual({ kind: "uploaded", title: LINK_TITLE });
    // 4. Refused because a newer video replaced it: R2's second card.
    expect(frame({ upload: refused("replaced") })).toEqual({ kind: "replaced" });
    // 5. Any other refusal and a locked stop: the ended card (C-R4), naming the upload that ended, which Try again replaces
    // when the latest read names none, busy while its press is out. A stop on the connection or a sign-out is R4 (below).
    expect(ends.map((entry) => frame({ upload: entry }))).toEqual(ends.map(() => ({ kind: "ended", assetId: ASSET, busy: false })));
    expect(frame({ upload: refused("not_found"), starting: true })).toEqual({ kind: "ended", assetId: ASSET, busy: true });
    // 6. Canceled, or no upload: R1 with the lesson's find, busy while a press is out or, once found, until a read since Stop answers.
    // pressing (TK's T12) joined each R1 on purpose: false wherever no press is out.
    expect(frame({ upload: canceled })).toEqual({ kind: "choose", find: FOUND, busy: false, pressing: false });
    expect(frame({})).toEqual({ kind: "choose", find: FOUND, busy: false, pressing: false });
    expect([frame({ starting: true }), frame({ fresh: false })].map((shown) => shown.kind === "choose" && shown.busy)).toEqual([true, true]);
    // Being found or not found isn't busy: its button is off for that reason instead.
    expect([FINDING, MISSING].map((find) => frame({ find, fresh: false }))).toEqual([FINDING, MISSING].map((find) => ({ kind: "choose", find, busy: false, pressing: false })));
    expect(frame({ find: MISSING, starting: true })).toEqual({ kind: "choose", find: MISSING, busy: true, pressing: true });
  });

  it("R1 says whether a press is out, which the trim waits for (TK, D16); waiting for a read since Stop is no press", () => {
    // Pressing is the press alone: its question or its create hasn't answered. The trim then waits, since the press read
    // the trim as it started, and a change made meanwhile would never reach the upload.
    const pressingOf = (over: Partial<TakeFrameInput>): readonly unknown[] => {
      const shown = frame(over);
      return shown.kind === "choose" ? [shown.busy, shown.pressing] : [shown.kind];
    };
    expect([{}, { starting: true }, { fresh: false }, { fresh: false, starting: true }].map(pressingOf)).toEqual([[false, false], [true, true], [true, false], [true, true]]);
    // Whatever the lesson's find: being found, or not found, with a press out or none.
    expect([FINDING, MISSING].flatMap((find) => [false, true].map((starting) => pressingOf({ find, starting, fresh: false }))))
      .toEqual([[false, false], [true, true], [false, false], [true, true]]);
    // Only R1 says it: a press out over another frame is that frame's busy, as before.
    expect([frame({ starting: true, upload: refused("not_found") }), frame({ starting: true, upload: upload() })].map((shown) => "pressing" in shown)).toEqual([false, false]);
  });

  it("a stop on the connection, the server or a sign-out gives R4 with what the server holds; a locked stop stays the ended card", () => {
    // R4 says what the Upload tab says of the same stop (U6 d, U6 e): its why, a stop the server caused (C1's line) and the
    // done parts' share Retry carries on from, for each reason a stop gives, with no part, one part or every part held.
    const stops: ReadonlyArray<readonly ["network" | "signed_out", StopReason, boolean]> = [
      ["network", "offline", false], ["network", "server_error", true], ["network", "rate_limited", true], ["signed_out", "signed_out", false],
    ];
    const held = [[], ONE_PART, EVERY_PART];
    const entries = stops.flatMap(([why, reason]) => held.map((done) => stoppedBy(why, reason, done)));
    const shownOf = (shown: TakeFrame | UploadTabFrame) => (shown.kind === "stopped" ? { why: shown.why, server: shown.server, percent: shown.percent } : shown.kind);
    const tab = (entry: UploadEntry) => uploadTabFrame({
      allowUploads: true, card: null, preparing: false, saving: false, savedLesson: true, entries: [entry], lesson: null, renderSince: null,
    });
    expect(entries.map((entry) => shownOf(frame({ upload: entry })))).toEqual(entries.map((entry) => shownOf(tab(entry))));
    expect(entries.map((entry) => shownOf(frame({ upload: entry })))).toEqual(stops.flatMap(([why, , server]) => [0, 46, 100].map((percent) => ({ why, server, percent }))));
    // The percent is what the server holds, from the done parts: one 1380-byte part of 3000 reads 46, though 2000 bytes were sent (66).
    expect(frame({ upload: stoppedBy("network", "offline") })).toEqual({ kind: "stopped", assetId: ASSET, why: "network", server: false, percent: 46, busy: false });
    // While Retry's fallback press is out (C-R16), R4's Retry waits, as the ended card's Try again does.
    expect(frame({ upload: stoppedBy("network", "offline"), starting: true })).toEqual({ kind: "stopped", assetId: ASSET, why: "network", server: false, percent: 46, busy: true });
    // A locked stop is another tab's run, and a paused one the wizard's (the recorder never pauses): the ended card (C-R4), as in 3.3a.
    expect([stopped("locked"), stopped("paused")].map((entry) => frame({ upload: entry }))).toEqual([0, 1].map(() => ({ kind: "ended", assetId: ASSET, busy: false })));
  });

  it("a stopped take yields to a read sent since its run started", () => {
    const stop = stoppedBy("network", "offline");
    const R4: TakeFrame = { kind: "stopped", assetId: ASSET, why: "network", server: false, percent: 46, busy: false };
    const R3: TakeFrame = { kind: "uploaded", title: TITLES.title };
    const ENDED: TakeFrame = { kind: "ended", assetId: ASSET, busy: false };
    const REPLACED: TakeFrame = { kind: "replaced" };
    const retried = stoppedBy("network", "offline", ONE_PART, { startedAt: T + 60_000 });
    type Row = readonly [name: string, upload: UploadEntry, lesson: LessonEntry | null, held: boolean, shown: TakeFrame];
    const rows: readonly Row[] = [
      // No read since the run started, whatever an older one shows: R4.
      ["no read", stop, null, false, R4],
      ["a read sent before, nothing pending", stop, readAt(T - 1, statusOf(null)), false, R4],
      ["a read sent before, processing", stop, readAt(T - 1, statusOf(pending())), false, R4],
      // A read sent since (at the very moment it started, too) shows the take's upload still taking parts: R4.
      ["awaiting_upload", stop, readAt(T, statusOf(pending({ status: "awaiting_upload" }))), false, R4],
      ["uploading", stop, readAt(T, statusOf(pending({ status: "uploading" }))), false, R4],
      // Uploaded or processing: the server holds the whole take, though complete's answer never came back: R3.
      ["uploaded", stop, readAt(T, statusOf(pending({ status: "uploaded" }))), false, R3],
      ["processing", stop, readAt(T, statusOf(pending())), false, R3],
      // The server moved on: another upload pending, none, the lesson missing, or the take's own failed or was rejected.
      ["another asset", stop, readAt(T, statusOf(pending({ assetId: OTHER_ASSET, status: "uploading" }))), false, ENDED],
      ["nothing pending", stop, readAt(T, statusOf(null, live())), false, ENDED],
      ["a 404", stop, readAt(T, null), false, ENDED],
      ["failed", stop, readAt(T, statusOf(pending({ status: "failed" }))), false, ENDED],
      ["rejected", stop, readAt(T, statusOf(pending({ status: "rejected" }))), false, ENDED],
      // Go-live clears the pending upload, so once a read showed the take held, the kept flag holds R3 whatever video a
      // later read shows live; without it, a later read with another video live is the ended card.
      ["held, then nothing pending", stop, readAt(T + 5000, statusOf(null, live())), true, R3],
      ["not held, then nothing pending", stop, readAt(T + 5000, statusOf(null, live())), false, ENDED],
      // A read since that names the take as the live video: go-live attached it, so the server holds it, whatever is
      // pending now (3.3c review R1). A read sent before the run started still changes nothing.
      ["the take live, nothing pending", stop, readAt(T + 5000, statusOf(null, live({ assetId: ASSET }))), false, R3],
      ["the take live, another upload pending", stop, readAt(T + 5000, statusOf(pending({ assetId: OTHER_ASSET, status: "uploading" }), live({ assetId: ASSET }))), false, R3],
      ["the take live, a read sent before", stop, readAt(T - 1, statusOf(null, live({ assetId: ASSET }))), false, R4],
      // A wrong_state refusal (a Retry pressed in the seconds before a read lands) reads the status the same way.
      ["wrong_state, processing", refused("wrong_state"), readAt(T, statusOf(pending())), false, R3],
      ["wrong_state, no read since", refused("wrong_state"), readAt(T - 1, statusOf(pending())), false, ENDED],
      ["wrong_state, no read", refused("wrong_state"), null, false, ENDED],
      // A Retry answered 409 replaced once go-live attached the take reads the status too: the take live is R3, and
      // another video live, or no read since the run started, the replaced card as before (3.3c review R1).
      ["replaced, the take live", refused("replaced"), readAt(T, statusOf(null, live({ assetId: ASSET }))), false, R3],
      ["replaced, another video live", refused("replaced"), readAt(T, statusOf(null, live())), false, REPLACED],
      ["replaced, no read since", refused("replaced"), readAt(T - 1, statusOf(null, live({ assetId: ASSET }))), false, REPLACED],
      // After a Retry the run started again, so a read sent before it changes nothing.
      ["retried, a read sent before, nothing pending", retried, readAt(T + 59_999, statusOf(null)), false, R4],
      ["retried, a read sent before, processing", retried, readAt(T + 59_999, statusOf(pending())), false, R4],
    ];
    expect(rows.map(([name, entry, lesson, held]) => [name, frame({ upload: entry, lesson, held })])).toEqual(rows.map(([name, , , , shown]) => [name, shown]));
    // The warning follows: off on every R3 row, on on every R4 and ended row.
    const risk = ([, entry, lesson, held]: Row) => takeAtRisk({ lectureVideoOn: true, stopped: true, hasTake: true, upload: entry, lesson, held });
    expect(rows.map((row) => [row[0], risk(row)])).toEqual(rows.map(([name, , , , shown]) => [name, shown !== R3]));
    // A sending or canceled upload is R2 or R1 with the take, whatever the flag or the read says.
    const holding = readAt(T, statusOf(pending()));
    expect(frame({ upload: upload(), lesson: holding, held: true })).toEqual({ kind: "uploading", upload: upload(), title: TITLES.title });
    // pressing (TK's T12) joined R1 on purpose: no press is out here.
    expect(frame({ upload: upload({ state: "canceled" }), lesson: holding, held: true })).toEqual({ kind: "choose", find: FOUND, busy: false, pressing: false });
    expect([null, upload(), upload({ state: "canceled" })].map((entry) => takeUploaded({ upload: entry, lesson: holding, held: true }))).toEqual([false, false, false]);
    // What a read says of the take's upload: nothing until one sent since its run started has answered.
    const sides: ReadonlyArray<readonly [LessonEntry | null, ReturnType<typeof serverSide>]> = [
      [null, null], [entryAfter([watched]), null], [readAt(T - 1, statusOf(pending())), null],
      [readAt(T, statusOf(pending({ status: "awaiting_upload" }))), "open"], [readAt(T, statusOf(pending({ status: "uploading" }))), "open"],
      [readAt(T, statusOf(pending({ status: "uploading", expired: true }))), "open"],
      [readAt(T, statusOf(pending({ status: "uploaded" }))), "held"], [readAt(T, statusOf(pending())), "held"],
      ...(["failed", "rejected", "quarantined", "deleting"] as const).map((status) => [readAt(T, statusOf(pending({ status }))), "moved"] as const),
      [readAt(T, statusOf(pending({ assetId: OTHER_ASSET }))), "moved"], [readAt(T, statusOf(null)), "moved"], [readAt(T, null), "moved"],
      // The take as the live video is held, whatever is pending; another live video is not (3.3c review R1).
      [readAt(T, statusOf(null, live({ assetId: ASSET }))), "held"], [readAt(T, statusOf(pending({ assetId: OTHER_ASSET }), live({ assetId: ASSET }))), "held"],
      [readAt(T, statusOf(null, live())), "moved"], [readAt(T - 1, statusOf(null, live({ assetId: ASSET }))), null],
    ];
    expect(sides.map(([lesson]) => serverSide(stop, lesson))).toEqual(sides.map(([, side]) => side));
    // What the recorder keeps as held: a stop on the connection or a sign-out, or a wrong_state or replaced refusal, that a
    // read since shows held: the take pending past its parts, or the take as the live video.
    const held = [stop, stoppedBy("signed_out", "signed_out"), refused("wrong_state"), refused("replaced")];
    expect(held.map((entry) => takeHeldNow(entry, holding))).toEqual([true, true, true, true]);
    const takeLive = readAt(T, statusOf(null, live({ assetId: ASSET })));
    expect(held.map((entry) => takeHeldNow(entry, takeLive))).toEqual([true, true, true, true]);
    const never = [null, upload(), upload({ state: "uploaded", uploadedAt: T }), upload({ state: "canceled" }), stopped("locked"), refused("not_found")];
    expect(never.map((entry) => takeHeldNow(entry, holding))).toEqual(never.map(() => false));
    const notHeld = [null, readAt(T - 1, statusOf(pending())), readAt(T, statusOf(pending({ status: "uploading" }))), readAt(T, statusOf(null))];
    expect(notHeld.map((lesson) => takeHeldNow(stop, lesson))).toEqual(notHeld.map(() => false));
    // Kept until the next start: the very same state once kept, so the effect that keeps it renders nothing new.
    const before = state({ assetId: ASSET });
    const kept = takeHold(before);
    expect([kept, before]).toEqual([state({ assetId: ASSET, held: true }), state({ assetId: ASSET })]);
    expect(takeHold(kept)).toBe(kept);
  });

  it("takeUpload reads the take's upload by its own key only", () => {
    const takes = storeAfter([{ type: "started", upload: { assetId: ASSET, lessonId: LESSON, fileName: "take.webm", sizeBytes: 3000, source: "recording" }, at: T }]);
    expect(takeUpload(takes, ASSET)).toMatchObject({ assetId: ASSET, state: "sending", source: "recording" });
    // No start yet, another asset, or a key on Object's prototype: nothing.
    expect([takeUpload(takes, null), takeUpload(takes, OTHER_ASSET), takeUpload(takes, "constructor")]).toEqual([null, null, null]);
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
    const risk = (over: Partial<Parameters<typeof takeAtRisk>[0]>) =>
      takeAtRisk({ lectureVideoOn: true, stopped: true, hasTake: true, upload: null, lesson: null, held: false, ...over });
    // After Stop with a take not yet uploaded: before Use this take, while it sends, or after it stopped, was refused or canceled.
    const atRisk = [null, upload(), stopped("network"), refused("not_found"), upload({ state: "canceled" })];
    expect(atRisk.map((entry) => risk({ upload: entry }))).toEqual(atRisk.map(() => true));
    // Uploaded: the server has it. (A stop a read since shows held is uploaded too: see the yield's test.)
    expect(risk({ upload: upload({ state: "uploaded", uploadedAt: T }) })).toBe(false);
    // Never with lecture video off, with no take, or before Stop.
    expect([risk({ lectureVideoOn: false }), risk({ hasTake: false }), risk({ stopped: false })]).toEqual([false, false, false]);
  });

  it("a press clears the last card and red line, and each outcome leaves the take's upload, a card or a red line", () => {
    expect(NO_TAKE).toEqual({ assetId: null, card: null, refusal: null, held: false, cancelRefusal: null });
    expect(Object.isFrozen(NO_TAKE)).toBe(true);
    // A press, or a card's button that starts again, first drops the last card and both red lines, as prepareUpload does;
    // what the server was seen to hold stays with the take's upload.
    const shown = state({ assetId: ENDED_ASSET, card: TOO_MANY, refusal: TAKE_START_REFUSED.failed, held: true, cancelRefusal: DISCARD_REFUSED.failed });
    expect(takePressed(shown)).toEqual(state({ assetId: ENDED_ASSET, held: true }));
    const after = (outcome: TakeOutcome, given: TakeState = state({ assetId: ENDED_ASSET })) => takeAfter(given, outcome);
    // Started: the new upload is the take's, and R2 follows it; nothing of the last one's stays.
    expect(after({ kind: "started", assetId: ASSET }, shown)).toEqual(state({ assetId: ASSET }));
    // A card: R2's first card, U6 f's, or a take over a cap (C-R15), over whatever the take's last upload shows.
    expect(after({ kind: "conflict", otherAssetId: OTHER_ASSET })).toEqual(state({ assetId: ENDED_ASSET, card: CONFLICT }));
    expect(after({ kind: "too_many", lines: LINES })).toEqual(state({ assetId: ENDED_ASSET, card: TOO_MANY }));
    expect(after({ kind: "over_cap", lines: CAP_LINES })).toEqual(state({ assetId: ENDED_ASSET, card: OVER_CAP }));
    // A refused start: C-R3's red line, the take's last upload kept, so the ended card or R4 stays up with the line under it.
    expect(after({ kind: "start_failed", refusal: refusal(503, "Lecture video is switched off.") }))
      .toEqual(state({ assetId: ENDED_ASSET, refusal: "Lecture video is switched off." }));
    expect(after({ kind: "start_failed", refusal: null })).toEqual(state({ assetId: ENDED_ASSET, refusal: TAKE_START_REFUSED.noAnswer }));
    // Keep the current video: back to R1 with the take.
    expect(after({ kind: "kept" }, state({ assetId: ENDED_ASSET, card: CONFLICT, refusal: TAKE_START_REFUSED.failed }))).toEqual(NO_TAKE);
    // A recorder closed meanwhile changes nothing.
    expect(after({ kind: "closed" }, shown)).toBe(shown);
  });

  it("Cancel upload's answer keeps its red line apart from a start's, and a refused cancel keeps the take's upload", () => {
    // Discarded: the store turns the take's upload canceled, which draws R1 with the take, so only the cancel's red line changes.
    expect(takeAfterCancel(state({ assetId: ASSET, cancelRefusal: DISCARD_REFUSED.failed }), "discarded")).toEqual(state({ assetId: ASSET }));
    // Refused: C9's line for each answer (C-R14), but a sign-out's is the take's own (Y26: the take is only in this tab, so
    // a new tab would lose it), and nothing else changes, so the take's upload carries on.
    const given = state({ assetId: ASSET, refusal: TAKE_START_REFUSED.failed, held: true });
    const answers: readonly Exclude<DiscardResult, "discarded">[] = ["live", "signed_out", "failed"];
    const lineFor = (answer: (typeof answers)[number]): string => (answer === "signed_out" ? TAKE_CANCEL_SIGNED_OUT : DISCARD_REFUSED[answer]);
    expect(answers.map((answer) => takeAfterCancel(given, answer))).toEqual(answers.map((answer) => ({ ...given, cancelRefusal: lineFor(answer) })));
    expect(new Set(answers.map((answer) => DISCARD_REFUSED[answer])).size).toBe(answers.length);
    expect(given).toEqual(state({ assetId: ASSET, refusal: TAKE_START_REFUSED.failed, held: true }));
  });
});
