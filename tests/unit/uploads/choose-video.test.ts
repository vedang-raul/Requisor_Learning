// What a pick in the Upload video tab does (plan task 3.2b2, decision 3 and override 4): the
// browser's checks, then the length read, then U6 m's question for a lesson that already has a
// video, then the draft save for a never-saved lesson, then the start. Each step waits for the one
// before it, and nothing goes on once the wizard has closed. The steps are stand-ins that write down
// each call, so the order is checked as a list. 3.2d1: an end card's pick names the upload it replaces.
// 3.2d2: a create refused because another upload waits gives U6 k's conflict, holding the chosen file, and
// "Replace it with this file" starts with it, replacing that upload, without reading or asking again.
import type { LessonSaveOutcome } from "@/lib/courses/course-save";
import { chooseVideo, replaceOther, retryChosen, type ChooseDeps } from "@/lib/uploads/choose-video";
import type { CreateRefusal, StartJob, StartResult } from "@/lib/uploads/types";
import { openUploadsLines, START_REFUSED } from "@/lib/uploads/upload-words";
import type { LectureVideoLimits } from "@/lib/uploads/video-file";

/** Small caps, so a file over the size cap needs only a few bytes. */
const LIMITS: LectureVideoLimits = Object.freeze({ maxUploadBytes: 5000, maxDurationSeconds: 1800 });
const LESSON = "intro-course-lesson-1764936000000";
const ASSET = "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607";
const ENDED_ASSET = "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968";
const OTHER_ASSET = "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718";
const OTHER_STARTED = "2026-12-05T10:42:00.000Z";
const SECONDS = 1500;
const FILE = new File([new Uint8Array(3000)], "lecture.mp4", { type: "video/mp4" });
const LESSONS = [
  { title: "Demand planning", courseTitle: "Supply chains" },
  { title: "Inventory basics", courseTitle: "Supply chains" },
  { title: "Course welcome", courseTitle: "Operations" },
];

const refusal = (httpStatus: number, error: string, code: string | null = null, extra: Record<string, unknown> = {}): CreateRefusal =>
  ({ httpStatus, error, code, retryAfterMs: null, extra });

/** Stand-ins for every step, each writing down its call; the wizard is open until close() is called. */
function setUp(over: Partial<ChooseDeps> = {}) {
  const calls: string[] = [];
  let open = true;
  const close = (): void => {
    open = false;
  };
  const readSeconds = jest.fn(async (_file: File): Promise<number | null> => {
    calls.push("read");
    return SECONDS;
  });
  const onLength = jest.fn((seconds: number | null): void => {
    calls.push(`length ${seconds}`);
  });
  const askReplace = jest.fn(async (): Promise<boolean> => {
    calls.push("ask");
    return true;
  });
  const saveDraft = jest.fn(async (seconds: number | null): Promise<LessonSaveOutcome> => {
    calls.push(`save ${seconds}`);
    return "saved";
  });
  const start = jest.fn(async (_job: StartJob): Promise<StartResult> => {
    calls.push("start");
    return { ok: true, assetId: ASSET };
  });
  const deps: ChooseDeps = {
    limits: LIMITS, lessonId: LESSON, readSeconds, onLength, isOpen: () => open, askReplace: null, saveDraft, start, replaces: null, ...over,
  };
  return { deps, calls, close, readSeconds, onLength, askReplace, saveDraft, start };
}

describe("choosing a video", () => {
  it("refuses a file the browser can't use, and saves and starts nothing (U6 a, c)", async () => {
    const big = LIMITS.maxUploadBytes + 1;
    const refused: ReadonlyArray<readonly [File, unknown]> = [
      [new File(["notes"], "notes.txt", { type: "text/plain" }), { kind: "not_video" }],
      [new File(["clip"], "clip.avi", { type: "video/x-msvideo" }), { kind: "not_video" }],
      [new File([], "empty.mp4", { type: "video/mp4" }), { kind: "not_video" }],
      [new File([new Uint8Array(big)], "big.mov", { type: "video/quicktime" }), { kind: "too_big", sizeBytes: big }],
    ];
    for (const [file, why] of refused) {
      const run = setUp();
      await expect(chooseVideo(file, run.deps)).resolves.toEqual({ kind: "refused", refusal: why });
      expect(run.calls).toEqual([]);
    }
    // Exactly the cap goes on to the length read.
    const atCap = setUp();
    await chooseVideo(new File([new Uint8Array(LIMITS.maxUploadBytes)], "cap.webm", { type: "video/webm" }), atCap.deps);
    expect(atCap.calls[0]).toBe("read");
  });

  it("refuses a stated length over the cap before saving (U6 b)", async () => {
    const tooLong = setUp();
    tooLong.readSeconds.mockImplementationOnce(async () => {
      tooLong.calls.push("read");
      return 1800.6;
    });
    await expect(chooseVideo(FILE, tooLong.deps)).resolves.toEqual({ kind: "refused", refusal: { kind: "too_long", seconds: 1800.6 } });
    expect(tooLong.calls).toEqual(["read"]);
    // A length the file doesn't state goes on, and so does one within the half-second the server allows.
    for (const seconds of [null, 1800.5]) {
      const run = setUp();
      run.readSeconds.mockImplementationOnce(async () => seconds);
      await expect(chooseVideo(FILE, run.deps)).resolves.toEqual({ kind: "started", assetId: ASSET });
      expect(run.calls).toEqual([`length ${seconds}`, `save ${seconds}`, "start"]);
    }
  });

  it("saves a never-saved lesson as a draft, then starts with its made-once id", async () => {
    const run = setUp();
    await expect(chooseVideo(FILE, run.deps)).resolves.toEqual({ kind: "started", assetId: ASSET });
    expect(run.calls).toEqual(["read", `length ${SECONDS}`, `save ${SECONDS}`, "start"]);
    expect(run.readSeconds.mock.calls[0][0]).toBe(FILE);
    expect(run.start.mock.calls).toEqual([[{ lessonId: LESSON, file: FILE, container: "mp4", source: "file", replaces: null }]]);
    expect(run.start.mock.calls[0][0].file).toBe(FILE);
    // The container comes from the name first, then from the type.
    const containers: ReadonlyArray<readonly [File, string]> = [
      [new File(["v"], "Week 3.MOV", { type: "" }), "mov"],
      [new File(["v"], "recording", { type: "video/x-matroska" }), "mkv"],
      [new File(["v"], "clip.webm", { type: "video/mp4" }), "webm"],
    ];
    for (const [file, container] of containers) {
      const each = setUp();
      await chooseVideo(file, each.deps);
      expect(each.start.mock.calls[0][0]).toEqual({ lessonId: LESSON, file, container, source: "file", replaces: null });
    }
  });

  it("starts a saved lesson's upload without saving", async () => {
    const run = setUp({ saveDraft: null });
    await expect(chooseVideo(FILE, run.deps)).resolves.toEqual({ kind: "started", assetId: ASSET });
    expect(run.calls).toEqual(["read", `length ${SECONDS}`, "start"]);
  });

  it("a failed draft starts nothing and says whether the course was stale (U6 j)", async () => {
    for (const [saved, stale] of [["failed", false], ["stale", true]] as const) {
      const run = setUp();
      run.saveDraft.mockResolvedValueOnce(saved);
      await expect(chooseVideo(FILE, run.deps)).resolves.toEqual({ kind: "draft_failed", stale, seconds: SECONDS });
      expect(run.start).not.toHaveBeenCalled();
    }
  });

  it("stops when the wizard closed while it waited", async () => {
    // During the length read: no fill, no save, no start.
    const reading = setUp();
    reading.readSeconds.mockImplementationOnce(async () => {
      reading.close();
      return SECONDS;
    });
    await expect(chooseVideo(FILE, reading.deps)).resolves.toEqual({ kind: "closed" });
    expect(reading.calls).toEqual([]);
    // During U6 m's question: nothing saved, even after a yes.
    const asking = setUp();
    asking.askReplace.mockImplementationOnce(async () => {
      asking.close();
      return true;
    });
    await expect(chooseVideo(FILE, { ...asking.deps, askReplace: asking.askReplace })).resolves.toEqual({ kind: "closed" });
    expect(asking.calls).toEqual(["read"]);
    // During the draft save: no start, though the save went through.
    const saving = setUp();
    saving.saveDraft.mockImplementationOnce(async () => {
      saving.close();
      return "saved";
    });
    await expect(chooseVideo(FILE, saving.deps)).resolves.toEqual({ kind: "closed" });
    expect(saving.start).not.toHaveBeenCalled();
    // During the create: the upload runs on in the provider, and the closed wizard is told nothing more.
    const starting = setUp();
    starting.start.mockImplementationOnce(async () => {
      starting.close();
      return { ok: true, assetId: ASSET };
    });
    await expect(chooseVideo(FILE, starting.deps)).resolves.toEqual({ kind: "closed" });
    // Try again stops the same way.
    const retrying = setUp();
    retrying.saveDraft.mockImplementationOnce(async () => {
      retrying.close();
      return "saved";
    });
    await expect(retryChosen({ file: FILE, seconds: SECONDS }, retrying.deps)).resolves.toEqual({ kind: "closed" });
    expect(retrying.start).not.toHaveBeenCalled();
  });

  it("gives U6 f's lines for too_many_uploads, and otherwise uses the server's words or the fixed words", async () => {
    const tooMany = "You already have 3 uploads in progress. Finish or cancel one first.";
    const outcomes: ReadonlyArray<readonly [StartResult, unknown]> = [
      [{ ok: false, refusal: refusal(409, tooMany, "too_many_uploads", { lessons: LESSONS }) }, { kind: "too_many", lines: openUploadsLines(LESSONS) }],
      // Lessons that don't read give the words, never an empty card.
      [{ ok: false, refusal: refusal(409, tooMany, "too_many_uploads", { lessons: [] }) }, { kind: "start_failed", message: START_REFUSED.tooMany }],
      [{ ok: false, refusal: refusal(409, tooMany, "too_many_uploads") }, { kind: "start_failed", message: START_REFUSED.tooMany }],
      // Lessons beside another code draw no U6 f.
      [{ ok: false, refusal: refusal(409, "This lesson already has an upload in progress.", "upload_exists", { lessons: LESSONS }) }, { kind: "start_failed", message: START_REFUSED.inProgress }],
      [{ ok: false, refusal: refusal(401, "Unauthorized") }, { kind: "start_failed", message: START_REFUSED.signedOut }],
      [{ ok: false, refusal: refusal(503, "Lecture video is switched off.") }, { kind: "start_failed", message: "Lecture video is switched off." }],
      [{ ok: false, refusal: refusal(0, "The upload could not be started.") }, { kind: "start_failed", message: START_REFUSED.noAnswer }],
      // No refusal: the provider couldn't start (no uploader, or it had gone).
      [{ ok: false, refusal: null }, { kind: "start_failed", message: START_REFUSED.noAnswer }],
    ];
    expect(openUploadsLines(LESSONS)).not.toBeNull();
    for (const [result, outcome] of outcomes) {
      const run = setUp();
      run.start.mockResolvedValueOnce(result);
      await expect(chooseVideo(FILE, run.deps)).resolves.toEqual(outcome);
    }
  });

  it("Try again saves and starts with the same file and length without reading it again", async () => {
    const run = setUp({ askReplace: jest.fn(async () => true) });
    await expect(retryChosen({ file: FILE, seconds: SECONDS }, run.deps)).resolves.toEqual({ kind: "started", assetId: ASSET });
    expect(run.calls).toEqual([`save ${SECONDS}`, "start"]);
    expect(run.start.mock.calls).toEqual([[{ lessonId: LESSON, file: FILE, container: "mp4", source: "file", replaces: null }]]);
    // No read, no second fill, and no second question: the tutor answered it before the first try.
    expect([run.readSeconds, run.onLength, run.deps.askReplace].map((fn) => (fn as jest.Mock).mock.calls.length)).toEqual([0, 0, 0]);
    // A length the file didn't state stays unknown, and a stale course is the variant again.
    const unknown = setUp();
    unknown.saveDraft.mockResolvedValueOnce("stale");
    await expect(retryChosen({ file: FILE, seconds: null }, unknown.deps)).resolves.toEqual({ kind: "draft_failed", stale: true, seconds: null });
    expect([unknown.saveDraft.mock.calls, unknown.start.mock.calls]).toEqual([[[null]], []]);
    // A file the checks refuse is refused here too, so a held file can't skip them.
    const refused = setUp();
    await expect(retryChosen({ file: new File(["x"], "notes.txt"), seconds: null }, refused.deps)).resolves.toEqual({ kind: "refused", refusal: { kind: "not_video" } });
    expect(refused.calls).toEqual([]);
  });

  it("a replacement sends replaces", async () => {
    // An end card's pick names the upload that ended, so the create replaces it instead of meeting 409 upload_exists.
    const replacing = setUp({ replaces: ENDED_ASSET, saveDraft: null });
    await expect(chooseVideo(FILE, replacing.deps)).resolves.toEqual({ kind: "started", assetId: ASSET });
    expect(replacing.start.mock.calls).toEqual([[{ lessonId: LESSON, file: FILE, container: "mp4", source: "file", replaces: ENDED_ASSET }]]);
    // Try again carries it too.
    const again = setUp({ replaces: ENDED_ASSET });
    await retryChosen({ file: FILE, seconds: SECONDS }, again.deps);
    expect(again.start.mock.calls[0][0].replaces).toBe(ENDED_ASSET);
    // A plain pick names none, so a newer upload from elsewhere is never replaced silently.
    const plain = setUp();
    await chooseVideo(FILE, plain.deps);
    expect(plain.start.mock.calls[0][0].replaces).toBeNull();
  });

  it("upload_exists gives the conflict; malformed extra keeps the line", async () => {
    // The route's refusal (uploads/route.ts:89-94): the waiting upload's id and start, whoever's it is.
    const extra = { assetId: OTHER_ASSET, status: "uploading", source: "file", createdAt: OTHER_STARTED, mine: false };
    const exists = (fields: Record<string, unknown>): StartResult =>
      ({ ok: false, refusal: refusal(409, "This lesson already has an upload in progress.", "upload_exists", fields) });
    const conflict = { kind: "conflict", other: { assetId: OTHER_ASSET, createdAt: OTHER_STARTED }, chosen: { file: FILE, seconds: SECONDS } };
    const run = setUp();
    run.start.mockResolvedValueOnce(exists(extra));
    const outcome = await chooseVideo(FILE, run.deps);
    expect(outcome).toEqual(conflict);
    // The very file chosen, for "Replace it with this file".
    expect(outcome.kind === "conflict" && outcome.chosen.file).toBe(FILE);
    // Try again's start gets it too.
    const again = setUp();
    again.start.mockResolvedValueOnce(exists({ ...extra, mine: true }));
    await expect(retryChosen({ file: FILE, seconds: null }, again.deps)).resolves.toEqual({ ...conflict, chosen: { file: FILE, seconds: null } });
    // An id that isn't a canonical UUID, or a start that isn't toISOString's form, or neither: the line, as before.
    const malformed: readonly Record<string, unknown>[] = [
      { ...extra, assetId: "not-a-uuid" }, { ...extra, assetId: OTHER_ASSET.toUpperCase() }, { ...extra, assetId: undefined },
      { ...extra, createdAt: "2026-12-05 10:42" }, { ...extra, createdAt: 1764931320000 }, { ...extra, createdAt: undefined }, {},
    ];
    for (const fields of malformed) {
      const each = setUp();
      each.start.mockResolvedValueOnce(exists(fields));
      await expect(chooseVideo(FILE, each.deps)).resolves.toEqual({ kind: "start_failed", message: START_REFUSED.inProgress });
    }
    // Not every 409: another code beside the same fields gives its own words.
    const other = setUp();
    other.start.mockResolvedValueOnce({ ok: false, refusal: refusal(409, "No.", "replaced", extra) });
    await expect(chooseVideo(FILE, other.deps)).resolves.toEqual({ kind: "start_failed", message: START_REFUSED.failed });
  });

  it("replaceOther starts with replaces and asks nothing", async () => {
    // U6 k's "Replace it with this file": the file the conflict held, replacing the upload that waits, with no
    // second length read, fill or question (k asked already), whatever the wizard's own pick would send.
    const run = setUp({ askReplace: jest.fn(async () => true), replaces: ENDED_ASSET, saveDraft: null });
    await expect(replaceOther({ file: FILE, seconds: SECONDS }, OTHER_ASSET, run.deps)).resolves.toEqual({ kind: "started", assetId: ASSET });
    expect(run.start.mock.calls).toEqual([[{ lessonId: LESSON, file: FILE, container: "mp4", source: "file", replaces: OTHER_ASSET }]]);
    expect([run.readSeconds, run.onLength, run.deps.askReplace].map((fn) => (fn as jest.Mock).mock.calls.length)).toEqual([0, 0, 0]);
    // A second 409 shows k again, for the newer upload.
    const newer = "77777777-7777-4777-8777-777777777777";
    const twice = setUp({ saveDraft: null });
    twice.start.mockResolvedValueOnce({ ok: false, refusal: refusal(409, "In progress.", "upload_exists", { assetId: newer, createdAt: OTHER_STARTED }) });
    await expect(replaceOther({ file: FILE, seconds: SECONDS }, OTHER_ASSET, twice.deps)).resolves.toEqual({
      kind: "conflict", other: { assetId: newer, createdAt: OTHER_STARTED }, chosen: { file: FILE, seconds: SECONDS },
    });
    // The browser's checks still hold, and a closed wizard is told nothing more.
    const refused = setUp();
    await expect(replaceOther({ file: new File(["x"], "notes.txt"), seconds: null }, OTHER_ASSET, refused.deps)).resolves.toEqual({ kind: "refused", refusal: { kind: "not_video" } });
    expect(refused.calls).toEqual([]);
    const closing = setUp({ saveDraft: null });
    closing.start.mockImplementationOnce(async () => {
      closing.close();
      return { ok: true, assetId: ASSET };
    });
    await expect(replaceOther({ file: FILE, seconds: SECONDS }, OTHER_ASSET, closing.deps)).resolves.toEqual({ kind: "closed" });
  });

  it("asks before replacing a lesson's video, only when the wizard says it has one (U6 m)", async () => {
    // Without the question, nothing is asked.
    const quiet = setUp();
    await chooseVideo(FILE, quiet.deps);
    expect(quiet.askReplace).not.toHaveBeenCalled();
    // After the checks and the length read, and before the fill, the save and the start.
    const yes = setUp();
    await expect(chooseVideo(FILE, { ...yes.deps, askReplace: yes.askReplace })).resolves.toEqual({ kind: "started", assetId: ASSET });
    expect(yes.calls).toEqual(["read", "ask", `length ${SECONDS}`, `save ${SECONDS}`, "start"]);
    expect(yes.start.mock.calls).toEqual([[{ lessonId: LESSON, file: FILE, container: "mp4", source: "file", replaces: null }]]);
    // "Keep the current video": nothing filled, saved or started.
    const no = setUp();
    no.askReplace.mockResolvedValueOnce(false);
    await expect(chooseVideo(FILE, { ...no.deps, askReplace: no.askReplace })).resolves.toEqual({ kind: "kept" });
    expect(no.calls).toEqual(["read"]);
    expect([no.onLength, no.saveDraft, no.start].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 0]);
    // A file or a length the browser refuses is refused without asking.
    const badFile = setUp();
    await expect(chooseVideo(new File(["x"], "notes.txt"), { ...badFile.deps, askReplace: badFile.askReplace })).resolves.toEqual({ kind: "refused", refusal: { kind: "not_video" } });
    const badLength = setUp();
    badLength.readSeconds.mockImplementationOnce(async () => 7200);
    await expect(chooseVideo(FILE, { ...badLength.deps, askReplace: badLength.askReplace })).resolves.toEqual({ kind: "refused", refusal: { kind: "too_long", seconds: 7200 } });
    expect([badFile.askReplace, badLength.askReplace].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
  });
});
