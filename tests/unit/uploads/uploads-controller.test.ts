// The uploads controller (plan task 3.2a, decision 9): what the provider in the app shell runs for
// a tutor or an admin. It reads the lesson status for each lesson that needs it, loads the
// uploader on the first start, runs each upload in the background and follows it to go-live. Its
// timers are the global setTimeout and clearTimeout and its clock is Date.now(), so these tests
// run on Jest's fake timers and count the live ones. fetch is a stand-in that writes down each
// call and, as fetch does, rejects once its signal aborts. The runner is a stand-in too: the test
// settles each upload and holds the hooks it was given; run-upload.test.ts covers the real one.
// 3.2d1 adds Retry, which runs a stopped upload's kept job again from the parts the server holds,
// Cancel upload's DELETE, which the controller sends before it aborts the run, and OK on an end card.
// 3.2e-F1: Retry also hands the run the parts S3 holds that no call reported.
import type { PartRecord } from "@/lib/media/parts";
import { createUpload as realCreateUpload } from "@/lib/uploads/run-upload";
import type { CreateRefusal, CreateResult, PendingUpload, RunOutcome, RunUpload, StartResult } from "@/lib/uploads/types";
import { CREATE_LIMIT_MS, createUploadsController, PROGRESS_MS, READ_LIMIT_MS } from "@/lib/uploads/uploads-controller";
import { POLL_MS } from "@/lib/uploads/uploads-store";
import {
  ASSET, FILE, JOB, LESSON, LESSON_PATH, LOCKS, NOT_STARTED, OTHER_ASSET, OTHER_LESSON, OTHER_PATH, OTHER_UPLOAD_PATH, PART, PENDING, SIZE, STOPPED,
  T, THIRD_LESSON, UPLOAD_PATH, createdFor, holdDeletes, settle, setUp, statusWith, type Answer,
} from "./fixtures/controller";

beforeEach(() => {
  jest.useFakeTimers({ now: T });
});

afterEach(() => {
  jest.useRealTimers();
});

describe("the uploads controller", () => {
  it("does nothing until a lesson is watched or an upload starts", async () => {
    const { controller, net, loadRunner } = setUp();
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(60_000);
    expect([net.calls.length, loadRunner.mock.calls.length, jest.getTimerCount()]).toEqual([0, 0, 0]);
    expect(controller.getSnapshot()).toEqual({ uploads: {}, lessons: {}, watching: {}, pausedUntil: 0, renders: {} });
    expect([READ_LIMIT_MS, PROGRESS_MS]).toEqual([20_000, 250]);
    controller.dispose();
  });

  it("reads a watched lesson at once, then every 5 seconds, until the last unwatch", async () => {
    const { controller, net } = setUp();
    const unwatch = controller.watchLesson(LESSON);
    await settle();
    expect(net.urls()).toEqual([LESSON_PATH]);
    expect(controller.getSnapshot().lessons[LESSON]).toEqual({ status: statusWith(null), sentAt: T, nextReadAt: T + POLL_MS, missing: false });
    await jest.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(net.calls).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(net.calls).toHaveLength(2);
    // A second watcher adds no read, and the reads go on until the last one leaves.
    const second = controller.watchLesson(LESSON);
    await settle();
    expect(net.calls).toHaveLength(2);
    unwatch();
    // An unwatch counts once, however often it is called.
    unwatch();
    expect(controller.getSnapshot().watching).toEqual({ [LESSON]: 1 });
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect(net.calls).toHaveLength(3);
    second();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(net.calls).toHaveLength(3);
    expect(jest.getTimerCount()).toBe(0);
    controller.dispose();
  });

  it("encodes the lesson id, and ignores ids the path refuses", async () => {
    const { controller, net, loadRunner, createUpload } = setUp();
    controller.watchLesson("a b/c");
    await settle();
    expect(net.urls()).toEqual(["/api/media/lessons/a%20b%2Fc/"]);
    const before = controller.getSnapshot();
    // A lone surrogate, built from its code so this file stays ASCII: encodeURIComponent throws a URIError for it.
    const refused = ["", ".", "..", String.fromCharCode(0xd800)];
    const unwatches = refused.map((lessonId) => controller.watchLesson(lessonId));
    for (const unwatch of unwatches) unwatch();
    expect(controller.getSnapshot()).toBe(before);
    const starts = await Promise.all(refused.map((lessonId) => controller.start({ ...JOB, lessonId })));
    expect(starts).toEqual(refused.map(() => NOT_STARTED));
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect(net.urls()).toEqual(["/api/media/lessons/a%20b%2Fc/", "/api/media/lessons/a%20b%2Fc/"]);
    expect([loadRunner.mock.calls.length, createUpload.mock.calls.length]).toEqual([0, 0]);
    controller.dispose();
  });

  it("never sends a second read for a lesson while one is on its way", async () => {
    const { controller, net } = setUp({ answer: () => null });
    controller.watchLesson(LESSON);
    await settle();
    expect(net.calls).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(19_000);
    expect(net.calls).toHaveLength(1);
    net.held[0](Response.json(statusWith(null)));
    await settle();
    expect(controller.getSnapshot().lessons[LESSON]).toEqual({ status: statusWith(null), sentAt: T, nextReadAt: T + 19_000 + POLL_MS, missing: false });
    await jest.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(net.calls).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(net.calls).toHaveLength(2);
    controller.dispose();
  });

  it("reads a lesson that falls due while another lesson's read is on its way, and sends that one no second read", async () => {
    const { controller, net } = setUp({ answer: () => null });
    controller.watchLesson(LESSON);
    await settle();
    await jest.advanceTimersByTimeAsync(1000);
    controller.watchLesson(OTHER_LESSON);
    await settle();
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_PATH]);
    // Neither is sent again while it is on its way, up to the first one's time limit.
    await jest.advanceTimersByTimeAsync(READ_LIMIT_MS - 1001);
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_PATH]);
    controller.dispose();
  });

  it("keeps the next lesson's read on time while another lesson's read hangs", async () => {
    let hang = false;
    const { controller, net } = setUp({ answer: (url) => (hang && url === LESSON_PATH ? null : Response.json(statusWith(null))) });
    controller.watchLesson(LESSON);
    await settle();
    await jest.advanceTimersByTimeAsync(1000);
    controller.watchLesson(OTHER_LESSON);
    await settle();
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_PATH]);
    // The first lesson's next read, 5 seconds after its first, hangs; the other's is still due a second later.
    hang = true;
    await jest.advanceTimersByTimeAsync(POLL_MS - 1000);
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_PATH, LESSON_PATH]);
    await jest.advanceTimersByTimeAsync(999);
    expect(net.calls).toHaveLength(3);
    await jest.advanceTimersByTimeAsync(1);
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_PATH, LESSON_PATH, OTHER_PATH]);
    controller.dispose();
  });

  it("gives up on a read not answered within 20 seconds, keeps the last good status, and reads the lesson again 5 seconds later", async () => {
    let hold = false;
    const { controller, net } = setUp({ answer: () => (hold ? null : Response.json(statusWith(PENDING))) });
    controller.watchLesson(LESSON);
    await settle();
    hold = true;
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect(net.calls).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    expect([net.calls.length, net.calls[1].init.signal?.aborted]).toEqual([2, false]);
    await jest.advanceTimersByTimeAsync(1);
    expect(net.calls[1].init.signal?.aborted).toBe(true);
    expect(controller.getSnapshot().lessons[LESSON]).toEqual({
      status: statusWith(PENDING), sentAt: T, nextReadAt: T + POLL_MS + READ_LIMIT_MS + POLL_MS, missing: false,
    });
    hold = false;
    await jest.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(net.calls).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(net.calls).toHaveLength(3);
    controller.dispose();
  });

  it("waits out a 429 for every lesson", async () => {
    let answer = (): Response => Response.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": "7" } });
    const { controller, net } = setUp({ answer: () => answer() });
    controller.watchLesson(LESSON);
    controller.watchLesson(OTHER_LESSON);
    await settle();
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_PATH]);
    expect(controller.getSnapshot().pausedUntil).toBe(T + 7000);
    await jest.advanceTimersByTimeAsync(6999);
    expect(net.calls).toHaveLength(2);
    // A wait that doesn't read holds every read for 60 seconds.
    answer = () => new Response("Too many requests.", { status: 429, headers: { "Retry-After": "soon" } });
    await jest.advanceTimersByTimeAsync(1);
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_PATH, LESSON_PATH, OTHER_PATH]);
    expect(controller.getSnapshot().pausedUntil).toBe(T + 7000 + 60_000);
    answer = () => Response.json(statusWith(null));
    await jest.advanceTimersByTimeAsync(59_999);
    expect(net.calls).toHaveLength(4);
    await jest.advanceTimersByTimeAsync(1);
    expect(net.calls).toHaveLength(6);
    controller.dispose();
  });

  it("keeps a lesson's reads going after a 429 that leaves the pause as it was", async () => {
    const tooMany = (seconds: string): Response =>
      Response.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": seconds } });
    const { controller, net } = setUp({ answer: () => null });
    controller.watchLesson(LESSON);
    const unwatchOther = controller.watchLesson(OTHER_LESSON);
    await settle();
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_PATH]);
    // The other lesson's 429 pauses every read for 60 s. Unwatched, it leaves no read due but the
    // first lesson's, which is still on its way.
    net.held[1](tooMany("60"));
    await settle();
    unwatchOther();
    // The first lesson's 429 asks for less than the pause has left, so the state stays as it was;
    // its next read still gets the one timer, for when the pause ends.
    net.held[0](tooMany("7"));
    await settle();
    expect([controller.getSnapshot().pausedUntil, jest.getTimerCount()]).toEqual([T + 60_000, 1]);
    await jest.advanceTimersByTimeAsync(59_999);
    expect(net.calls).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_PATH, LESSON_PATH]);
    controller.dispose();
  });

  it("keeps the last good status through a failed read, and marks a missing lesson", async () => {
    const answers: Answer[] = [
      Response.json(statusWith(PENDING)),
      Response.json({ error: "Lecture video is not available right now." }, { status: 500 }),
      new TypeError("Failed to fetch"),
      Response.json({ error: "Unauthorized" }, { status: 401 }),
      new Response("<html></html>", { status: 200 }),
      Response.json({ error: "No such lesson." }, { status: 404 }),
      Response.json(statusWith(null)),
    ];
    const { controller, net } = setUp({ answer: () => answers.shift() ?? null });
    controller.watchLesson(LESSON);
    await settle();
    for (let failed = 1; failed <= 4; failed += 1) {
      await jest.advanceTimersByTimeAsync(POLL_MS);
      expect([failed, controller.getSnapshot().lessons[LESSON]])
        .toEqual([failed, { status: statusWith(PENDING), sentAt: T, nextReadAt: T + (failed + 1) * POLL_MS, missing: false }]);
    }
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect(controller.getSnapshot().lessons[LESSON]).toEqual({ status: null, sentAt: T + 5 * POLL_MS, nextReadAt: T + 6 * POLL_MS, missing: true });
    // Still watched, so still read: the wizard watches a lesson before its first save makes it.
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect(net.calls).toHaveLength(7);
    expect(controller.getSnapshot().lessons[LESSON]).toMatchObject({ status: statusWith(null), missing: false });
    controller.dispose();
  });

  it("loads the uploader once, at the first start", async () => {
    const { controller, loadRunner } = setUp();
    controller.watchLesson(LESSON);
    await settle();
    expect(loadRunner).not.toHaveBeenCalled();
    await expect(controller.start(JOB)).resolves.toEqual({ ok: true, assetId: ASSET });
    await expect(controller.start({ ...JOB, lessonId: OTHER_LESSON })).resolves.toEqual({ ok: true, assetId: OTHER_ASSET });
    expect(loadRunner).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("a failed load starts nothing, and the next start loads again", async () => {
    const { controller, loadRunner, createUpload, net } = setUp();
    loadRunner.mockImplementationOnce(() => Promise.reject(new Error("Loading chunk failed.")));
    const before = controller.getSnapshot();
    await expect(controller.start(JOB)).resolves.toEqual(NOT_STARTED);
    expect(controller.getSnapshot()).toBe(before);
    expect(createUpload).not.toHaveBeenCalled();
    await settle();
    expect([net.calls.length, jest.getTimerCount()]).toEqual([0, 0]);
    await expect(controller.start(JOB)).resolves.toEqual({ ok: true, assetId: ASSET });
    expect(loadRunner).toHaveBeenCalledTimes(2);
    controller.dispose();

    // Two starts that meet the same failed load both start nothing, and the next start loads again.
    const both = setUp();
    both.loadRunner.mockImplementationOnce(() => Promise.reject(new Error("Loading chunk failed.")));
    await expect(Promise.all([both.controller.start(JOB), both.controller.start(JOB)])).resolves.toEqual([NOT_STARTED, NOT_STARTED]);
    expect(both.loadRunner).toHaveBeenCalledTimes(1);
    await expect(both.controller.start(JOB)).resolves.toEqual({ ok: true, assetId: ASSET });
    expect(both.loadRunner).toHaveBeenCalledTimes(2);
    both.controller.dispose();
  });

  it("a refused create holds nothing and hands the refusal back", async () => {
    const { controller, createUpload, sendUpload, net } = setUp();
    const refusal: CreateRefusal = {
      httpStatus: 409, error: "You already have 3 uploads in progress. Finish or cancel one first.", code: "too_many_uploads",
      retryAfterMs: null, extra: { lessons: [{ title: "Week 2", courseTitle: "Intro" }] },
    };
    createUpload.mockResolvedValueOnce({ ok: false, refusal });
    const before = controller.getSnapshot();
    const result = await controller.start(JOB);
    expect(result).toEqual({ ok: false, refusal });
    expect(result.ok ? null : result.refusal).toBe(refusal);
    expect(controller.getSnapshot()).toBe(before);
    expect(sendUpload).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(60_000);
    expect([net.calls.length, jest.getTimerCount()]).toEqual([0, 0]);
    controller.dispose();
  });

  it("gives up on a create that doesn't answer within 20 seconds", async () => {
    // The real create call, on a fetch that never answers, so only the time limit can end it.
    const { controller, createUpload, sendUpload, net } = setUp({ answer: () => null });
    createUpload.mockImplementationOnce(realCreateUpload);
    const before = controller.getSnapshot();
    const results: StartResult[] = [];
    void controller.start(JOB).then((result) => results.push(result));
    await settle();
    expect(net.urls()).toEqual(["/api/media/uploads/"]);
    const { signal } = createUpload.mock.calls[0][1];
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(19_999);
    expect([signal.aborted, results]).toEqual([false, []]);
    await jest.advanceTimersByTimeAsync(1);
    // The abort ends the fetch, which run-upload answers as no answer: status 0 and its fixed words.
    expect(signal.aborted).toBe(true);
    expect(results).toEqual([{
      ok: false, refusal: { httpStatus: 0, error: "The upload could not be started.", code: null, retryAfterMs: null, extra: {} },
    }]);
    expect(controller.getSnapshot()).toBe(before);
    expect(sendUpload).not.toHaveBeenCalled();
    expect([jest.getTimerCount(), CREATE_LIMIT_MS]).toEqual([0, 20_000]);
    controller.dispose();

    // A create that answers in time ends its limit, so the limit never aborts the upload that shares its signal.
    const prompt = setUp();
    await prompt.controller.start(JOB);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(prompt.sends[0].hooks.signal.aborted).toBe(false);
    prompt.controller.dispose();

    // A create still out when the controller goes takes its limit with it.
    const held = setUp();
    held.createUpload.mockImplementationOnce(() => new Promise<CreateResult>(() => undefined));
    void held.controller.start(JOB);
    await settle();
    expect(jest.getTimerCount()).toBe(1);
    held.controller.dispose();
    expect(jest.getTimerCount()).toBe(0);
  });

  it("runs an upload in the background and follows it to go-live", async () => {
    let pending: PendingUpload | null = { ...PENDING, status: "uploading", renderStatus: null, uploadedBytes: 0 };
    const { controller, net, sends } = setUp({ answer: () => Response.json(statusWith(pending)) });
    await expect(controller.start(JOB)).resolves.toEqual({ ok: true, assetId: ASSET });
    // start answered once the create did, with the upload still running.
    expect(sends).toHaveLength(1);
    expect(controller.getSnapshot().uploads[ASSET]).toEqual({
      assetId: ASSET, lessonId: LESSON, fileName: "lecture.mp4", sizeBytes: SIZE, source: "file", state: "sending", uploadedBytes: 0,
      startBytes: 0, failure: null, done: [], startedAt: T, uploadedAt: null,
    });
    // Its lesson is read while it sends, though nothing watches it.
    await settle();
    expect(net.urls()).toEqual([LESSON_PATH]);
    await jest.advanceTimersByTimeAsync(2000);
    pending = { ...PENDING, status: "processing", renderStatus: "submitted" };
    sends[0].end({ kind: "uploaded" });
    await settle();
    // Read at once when it finishes, then every 5 seconds while the render runs.
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "uploaded", uploadedBytes: SIZE, uploadedAt: T + 2000 });
    expect(net.calls).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect(net.calls).toHaveLength(3);
    pending = { ...PENDING, status: "ready", renderStatus: "complete" };
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect(net.calls).toHaveLength(4);
    expect(controller.getSnapshot().lessons[LESSON].status?.pending?.status).toBe("ready");
    // Live: no more reads, and no timer.
    await jest.advanceTimersByTimeAsync(60_000);
    expect([net.calls.length, jest.getTimerCount()]).toEqual([4, 0]);
    controller.dispose();
  });

  it("hands the runner the job, the locks, a fetch, a signal and a progress callback", async () => {
    const { controller, deps, createUpload, sends } = setUp();
    await controller.start(JOB);
    expect(createUpload).toHaveBeenCalledTimes(1);
    const [job, io] = createUpload.mock.calls[0];
    expect(job).toBe(JOB);
    expect(io.fetch).toBe(deps.fetch);
    expect(io.signal).toBeInstanceOf(AbortSignal);
    expect(io.signal.aborted).toBe(false);
    expect(sends).toHaveLength(1);
    const [{ created, job: sentJob, hooks, done }] = sends;
    expect(created).toEqual(createdFor(ASSET));
    expect(sentJob).toBe(JOB);
    // A new upload: the server holds no part yet.
    expect(done).toEqual([]);
    expect(Object.keys(hooks).sort()).toEqual(["fetch", "locks", "onProgress", "signal"]);
    expect(hooks.fetch).toBe(deps.fetch);
    expect(hooks.locks).toBe(LOCKS);
    expect(hooks.signal).toBeInstanceOf(AbortSignal);
    expect(hooks.signal.aborted).toBe(false);
    expect(typeof hooks.onProgress).toBe("function");
    controller.dispose();
    // A browser with no Web Locks hands on null.
    const bare = setUp({ locks: null });
    await bare.controller.start(JOB);
    expect(bare.sends[0].hooks.locks).toBeNull();
    bare.controller.dispose();
  });

  it("merges progress: at most one change per upload every 250 ms, with the newest applied when each window ends and before the finish", async () => {
    const { controller, sends } = setUp();
    await controller.start(JOB);
    // The lesson's first read; after it only the timer for the next read is live.
    await settle();
    const quiet = jest.getTimerCount();
    const seen: number[] = [];
    controller.subscribe(() => seen.push(controller.getSnapshot().uploads[ASSET].uploadedBytes));
    const { onProgress } = sends[0].hooks;
    onProgress(100);
    expect(seen).toEqual([100]);
    expect(jest.getTimerCount()).toBe(quiet + 1);
    await jest.advanceTimersByTimeAsync(50);
    onProgress(200);
    await jest.advanceTimersByTimeAsync(50);
    onProgress(300);
    await jest.advanceTimersByTimeAsync(100);
    onProgress(400);
    await jest.advanceTimersByTimeAsync(49);
    expect(seen).toEqual([100]);
    await jest.advanceTimersByTimeAsync(1);
    expect(seen).toEqual([100, 400]);
    expect(jest.getTimerCount()).toBe(quiet + 1);
    // A quiet window sets no new timer.
    await jest.advanceTimersByTimeAsync(PROGRESS_MS);
    expect(seen).toEqual([100, 400]);
    expect(jest.getTimerCount()).toBe(quiet);
    // The next report is applied at once; one held when the run ends is applied before the finish.
    onProgress(500);
    await jest.advanceTimersByTimeAsync(100);
    onProgress(600);
    expect(seen).toEqual([100, 400, 500]);
    sends[0].end(STOPPED);
    await settle();
    expect(seen).toEqual([100, 400, 500, 600, 600]);
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "stopped", uploadedBytes: 600 });
    // Its lesson is no longer read and no progress timer is left; a late report changes nothing.
    expect(jest.getTimerCount()).toBe(0);
    onProgress(700);
    // It opens no window either, so no timer.
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(PROGRESS_MS);
    expect([seen.length, jest.getTimerCount()]).toEqual([5, 0]);
    controller.dispose();

    // Two uploads keep their own windows.
    const two = setUp();
    await two.controller.start(JOB);
    await two.controller.start({ ...JOB, lessonId: OTHER_LESSON });
    const bytes = (): readonly number[] => [ASSET, OTHER_ASSET].map((assetId) => two.controller.getSnapshot().uploads[assetId].uploadedBytes);
    const [first, second] = two.sends;
    first.hooks.onProgress(100);
    second.hooks.onProgress(200);
    expect(bytes()).toEqual([100, 200]);
    first.hooks.onProgress(150);
    second.hooks.onProgress(250);
    expect(bytes()).toEqual([100, 200]);
    await jest.advanceTimersByTimeAsync(PROGRESS_MS);
    expect(bytes()).toEqual([150, 250]);
    two.controller.dispose();
  });

  it("a rejected sendUpload ends the upload as refused, unexpected, not stopped", async () => {
    const { controller, sends } = setUp();
    await controller.start(JOB);
    sends[0].hooks.onProgress(1200);
    sends[0].fail(new TypeError("upload.blob must be a Blob of upload.sizeBytes bytes"));
    await settle();
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({
      state: "refused", uploadedBytes: 1200, failure: { kind: "refused", reason: "unexpected", rejectReason: null, httpStatus: null }, done: [],
    });
    controller.dispose();
  });

  it("dispose stops everything, leaves no timer once the aborted reads settle, and ignores late answers", async () => {
    const { controller, net, sends, createUpload, loadRunner } = setUp({ answer: () => null });
    controller.watchLesson(LESSON);
    await controller.start({ ...JOB, lessonId: OTHER_LESSON });
    await settle();
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_PATH]);
    // An open progress window, and a second start whose create is still out.
    sends[0].hooks.onProgress(100);
    let answerCreate: (result: CreateResult) => void = () => undefined;
    createUpload.mockImplementationOnce(() => new Promise<CreateResult>((resolve) => {
      answerCreate = resolve;
    }));
    const late = controller.start({ ...JOB, lessonId: THIRD_LESSON });
    await settle();
    expect(createUpload).toHaveBeenCalledTimes(2);
    const createSignal = createUpload.mock.calls[1][1].signal;
    const listener = jest.fn();
    controller.subscribe(listener);
    const snapshot = controller.getSnapshot();
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    controller.dispose();
    // The reads, the upload and the create are all aborted.
    expect(net.calls.map((call) => call.init.signal?.aborted)).toEqual([true, true]);
    expect([sends[0].hooks.signal.aborted, createSignal.aborted]).toEqual([true, true]);
    await settle();
    expect(jest.getTimerCount()).toBe(0);
    // Late answers change nothing and tell no one.
    sends[0].hooks.onProgress(200);
    // A progress report opens no window after dispose, so no timer.
    expect(jest.getTimerCount()).toBe(0);
    sends[0].end({ kind: "uploaded" });
    answerCreate({ ok: true, created: createdFor(OTHER_ASSET) });
    await expect(late).resolves.toEqual(NOT_STARTED);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(listener).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toBe(snapshot);
    expect(jest.getTimerCount()).toBe(0);
    // Afterwards start refuses without loading, and a watch does nothing.
    const loads = loadRunner.mock.calls.length;
    await expect(controller.start(JOB)).resolves.toEqual(NOT_STARTED);
    expect(loadRunner).toHaveBeenCalledTimes(loads);
    controller.watchLesson(THIRD_LESSON)();
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect([controller.getSnapshot() === snapshot, net.calls.length, jest.getTimerCount()]).toEqual([true, 2, 0]);
    controller.dispose();

    // A start whose uploader was still loading when the controller went starts nothing.
    const loading = setUp();
    let finishLoad: (runner: RunUpload) => void = () => undefined;
    loading.loadRunner.mockImplementationOnce(() => new Promise<RunUpload>((resolve) => {
      finishLoad = resolve;
    }));
    const waiting = loading.controller.start(JOB);
    loading.controller.dispose();
    finishLoad(loading.runner);
    await expect(waiting).resolves.toEqual(NOT_STARTED);
    expect(loading.createUpload).not.toHaveBeenCalled();

    // A report after dispose from an upload with no window open opens none, so it sets no timer.
    const quiet = setUp();
    await quiet.controller.start(JOB);
    quiet.controller.dispose();
    await settle();
    quiet.sends[0].hooks.onProgress(100);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("a controller made and disposed at once, as Strict Mode does, leaves nothing running", async () => {
    const first = setUp();
    first.controller.dispose();
    expect(jest.getTimerCount()).toBe(0);
    // Disposed before any start, it loads nothing for a start.
    await expect(first.controller.start(JOB)).resolves.toEqual(NOT_STARTED);
    expect(first.loadRunner).not.toHaveBeenCalled();
    // React's second mount makes another from the same dependencies, which works as the only one would.
    const second = createUploadsController(first.deps);
    second.watchLesson(LESSON);
    await settle();
    expect(first.net.urls()).toEqual([LESSON_PATH]);
    expect(second.getSnapshot().lessons[LESSON].status).toEqual(statusWith(null));
    second.dispose();
    expect(jest.getTimerCount()).toBe(0);
  });

  it("tells subscribers about each change, keeps one snapshot between changes, and stops after unsubscribe", async () => {
    const { controller, sends } = setUp();
    const listener = jest.fn();
    const unsubscribe = controller.subscribe(listener);
    const first = controller.getSnapshot();
    expect(controller.getSnapshot()).toBe(first);
    const unwatch = controller.watchLesson(LESSON);
    expect(listener).toHaveBeenCalledTimes(1);
    const watching = controller.getSnapshot();
    expect(watching).not.toBe(first);
    expect(controller.getSnapshot()).toBe(watching);
    await settle();
    expect(listener).toHaveBeenCalledTimes(2);
    await controller.start(JOB);
    expect(listener).toHaveBeenCalledTimes(3);
    // A report of the bytes the upload already has changes nothing, so it tells no one.
    const held = controller.getSnapshot();
    sends[0].hooks.onProgress(0);
    expect([listener.mock.calls.length, controller.getSnapshot() === held]).toEqual([3, true]);
    unsubscribe();
    unwatch();
    sends[0].end(STOPPED);
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect(listener).toHaveBeenCalledTimes(3);
    controller.dispose();
  });

  it("Retry resends the same job and file with the done parts", async () => {
    const { controller, sends, createUpload, loadRunner } = setUp();
    await controller.start(JOB);
    await settle();
    sends[0].hooks.onProgress(1500);
    sends[0].end({ kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [PART] });
    await settle();
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "stopped", uploadedBytes: 1500, done: [PART] });
    await jest.advanceTimersByTimeAsync(3000);
    expect(controller.retry(ASSET)).toBe(true);
    // No new create and no new pick: the same created upload, job and file, carrying on from the part the server holds.
    expect([loadRunner.mock.calls.length, createUpload.mock.calls.length, sends.length]).toEqual([1, 1, 2]);
    const [first, second] = sends;
    expect([second.created === first.created, second.job === JOB, second.job.file === FILE]).toEqual([true, true, true]);
    expect(second.done).toEqual([PART]);
    // A signal of its own, as every run has.
    expect([second.hooks.signal === first.hooks.signal, second.hooks.signal.aborted]).toEqual([false, false]);
    // Sending again from the part's bytes, timed from the Retry.
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "sending", failure: null, startBytes: 1000, uploadedBytes: 1000, startedAt: T + 3000 });
    // Its progress and its end reach the store as a first run's do.
    second.hooks.onProgress(2000);
    expect(controller.getSnapshot().uploads[ASSET].uploadedBytes).toBe(2000);
    second.end({ kind: "uploaded" });
    await settle();
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "uploaded", uploadedBytes: SIZE });
    controller.dispose();

    // A sign-out's stop is retried the same way.
    const signedOut = setUp();
    await signedOut.controller.start(JOB);
    signedOut.sends[0].end({ kind: "stopped", why: "signed_out", reason: "signed_out", retryAfterMs: null, done: [] });
    await settle();
    expect(signedOut.controller.retry(ASSET)).toBe(true);
    expect([signedOut.sends.length, signedOut.sends[1].done]).toEqual([2, []]);
    signedOut.controller.dispose();
  });

  it("(f) The layers: Retry hands the run the stop's unreported parts, which the entry keeps until then", async () => {
    const { controller, sends, runner } = setUp();
    await controller.start(JOB);
    const calls = jest.mocked(runner.sendUpload).mock.calls;
    // A new upload's first run: S3 holds no part yet.
    expect(calls[0][4]).toEqual([]);
    const second: PartRecord = { partNumber: 2, etag: "4e5f6a7b", size: 1000 };
    sends[0].end({ kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [PART], unreported: [second] });
    await settle();
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "stopped", done: [PART], unreported: [second] });
    expect(controller.retry(ASSET)).toBe(true);
    // The Retry's run gets both lists, so it reports part 2 rather than sending it again. The entry holds none while
    // the run sends, and the bar starts from done's bytes alone (decision 6); the time left counts from both lists'
    // bytes, which the run counts from its first report.
    expect([sends[1].done, calls[1][4]]).toEqual([[PART], [second]]);
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "sending", startBytes: 2000, uploadedBytes: 1000, unreported: [] });
    controller.dispose();
    // A stop that leaves the list out, which means none, hands the run an empty one.
    const bare = setUp();
    await bare.controller.start(JOB);
    bare.sends[0].end(STOPPED);
    await settle();
    expect(bare.controller.retry(ASSET)).toBe(true);
    expect(jest.mocked(bare.runner.sendUpload).mock.calls[1][4]).toEqual([]);
    bare.controller.dispose();
  });

  it("Cancel upload and dispose stop a Retry's run, not the stopped one before it", async () => {
    // Cancel after a Retry: once the DELETE went through, the run the Retry started stops sending.
    const cancelled = setUp();
    await cancelled.controller.start(JOB);
    cancelled.sends[0].end(STOPPED);
    await settle();
    expect(cancelled.controller.retry(ASSET)).toBe(true);
    await expect(cancelled.controller.discard(ASSET, LESSON)).resolves.toBe("discarded");
    expect([cancelled.controller.getSnapshot().uploads[ASSET].state, cancelled.sends[1].hooks.signal.aborted]).toEqual(["canceled", true]);
    cancelled.controller.dispose();
    // dispose, at a sign-out or a new owner, aborts a Retry's run that still sends.
    const disposed = setUp();
    await disposed.controller.start(JOB);
    disposed.sends[0].end(STOPPED);
    await settle();
    expect(disposed.controller.retry(ASSET)).toBe(true);
    disposed.controller.dispose();
    expect(disposed.sends[1].hooks.signal.aborted).toBe(true);
  });

  it("only a stopped upload keeps its job", async () => {
    const network: RunOutcome = { kind: "stopped", why: "network", reason: "server_error", retryAfterMs: null, done: [] };
    /** A controller whose first upload ended as given. */
    const endedWith = async (outcome: RunOutcome) => {
      const run = setUp();
      await run.controller.start(JOB);
      run.sends[0].end(outcome);
      await settle();
      return run;
    };
    // Uploaded, refused, canceled, or a stop on another tab's lock: nothing to retry.
    const ends: readonly RunOutcome[] = [
      { kind: "uploaded" },
      { kind: "refused", reason: "replaced", rejectReason: null, httpStatus: 409, done: [] },
      { kind: "canceled", done: [] },
      { kind: "stopped", why: "locked", reason: null, retryAfterMs: null, done: [] },
    ];
    for (const outcome of ends) {
      const run = await endedWith(outcome);
      expect([outcome.kind, run.controller.retry(ASSET), run.sends.length]).toEqual([outcome.kind, false, 1]);
      run.controller.dispose();
    }
    // A network stop keeps it, until OK drops it, or a new start for the lesson does.
    const dismissed = await endedWith(network);
    dismissed.controller.dismiss(ASSET);
    expect(dismissed.controller.retry(ASSET)).toBe(false);
    dismissed.controller.dispose();
    const same = await endedWith(network);
    await same.controller.start(JOB);
    expect([same.controller.retry(ASSET), same.sends.length]).toEqual([false, 2]);
    same.controller.dispose();
    // A start for another lesson leaves it.
    const other = await endedWith(network);
    await other.controller.start({ ...JOB, lessonId: OTHER_LESSON });
    expect(other.controller.retry(ASSET)).toBe(true);
    other.controller.dispose();
    // A new start for the lesson leaves an upload that still sends its job too, so its Cancel still stops its run.
    const both = setUp();
    await both.controller.start(JOB);
    await both.controller.start(JOB);
    await expect(both.controller.discard(ASSET, LESSON)).resolves.toBe("discarded");
    expect([both.sends[0].hooks.signal.aborted, both.sends[1].hooks.signal.aborted]).toEqual([true, false]);
    both.controller.dispose();
    // Nothing to retry: an upload still sending, a second Retry while the first runs, an id never sent, or a disposed controller.
    const live = setUp();
    await live.controller.start(JOB);
    expect(live.controller.retry(ASSET)).toBe(false);
    live.controller.dispose();
    const twice = await endedWith(network);
    expect([twice.controller.retry(ASSET), twice.controller.retry(ASSET), twice.controller.retry(OTHER_ASSET)]).toEqual([true, false, false]);
    expect(twice.sends).toHaveLength(2);
    twice.controller.dispose();
    const disposed = await endedWith(network);
    disposed.controller.dispose();
    expect([disposed.controller.retry(ASSET), disposed.sends.length]).toEqual([false, 1]);
  });

  it("OK drops an end card from the store and tells subscribers", async () => {
    // U6 l and C5 offer only OK, so an OK that left the entry would leave the tutor on the card.
    const cards: ReadonlyArray<readonly [card: string, outcome: RunOutcome]> = [
      ["U6 l", { kind: "refused", reason: "replaced", rejectReason: null, httpStatus: 409, done: [] }],
      ["C5", { kind: "refused", reason: "forbidden", rejectReason: null, httpStatus: 403, done: [] }],
    ];
    for (const [card, outcome] of cards) {
      const { controller, sends } = setUp();
      await controller.start(JOB);
      sends[0].end(outcome);
      await settle();
      const listener = jest.fn();
      controller.subscribe(listener);
      controller.dismiss(ASSET);
      expect([card, controller.getSnapshot().uploads, listener.mock.calls.length]).toEqual([card, {}, 1]);
      controller.dispose();
    }
  });

  it("Cancel sends the DELETE first and aborts only once discarded", async () => {
    const answers: ReadonlyArray<readonly [label: string, answer: () => Response | Error, result: string]> = [
      ["200", () => Response.json({ status: "deleting" }), "discarded"],
      ["404, already gone", () => Response.json({ error: "No such upload." }, { status: 404 }), "discarded"],
      ["409 live", () => Response.json({ error: "This video is live on a lesson and can't be cancelled.", code: "live" }, { status: 409 }), "live"],
      ["401", () => Response.json({ error: "Unauthorized" }, { status: 401 }), "signed_out"],
      ["no answer", () => new TypeError("Failed to fetch"), "failed"],
    ];
    for (const [label, answer, expected] of answers) {
      const { controller, net, sends } = setUp({ answer: holdDeletes });
      controller.watchLesson(LESSON);
      await settle();
      await controller.start(JOB);
      await settle();
      const reads = net.calls.length;
      const result = controller.discard(ASSET, LESSON);
      await settle();
      // The DELETE goes first, and while it is out the upload still runs.
      expect([label, net.urls().slice(reads), net.calls[reads].init.method]).toEqual([label, [UPLOAD_PATH], "DELETE"]);
      expect([label, sends[0].hooks.signal.aborted, controller.getSnapshot().uploads[ASSET].state]).toEqual([label, false, "sending"]);
      const answered = answer();
      if (answered instanceof Error) net.heldFails[0](answered);
      else net.held[0](answered);
      await expect(result).resolves.toBe(expected);
      await settle();
      const { state } = controller.getSnapshot().uploads[ASSET];
      if (expected === "discarded") {
        // Canceled, so nothing is left to retry; the run aborted, and the lesson read at once.
        expect([label, state, sends[0].hooks.signal.aborted, controller.retry(ASSET), net.urls().slice(reads)]).toEqual([label, "canceled", true, false, [UPLOAD_PATH, LESSON_PATH]]);
      } else {
        // Refused: only the red line changes, and the upload runs on.
        expect([label, state, sends[0].hooks.signal.aborted, net.urls().slice(reads)]).toEqual([label, "sending", false, [UPLOAD_PATH]]);
        sends[0].hooks.onProgress(900);
        expect(controller.getSnapshot().uploads[ASSET].uploadedBytes).toBe(900);
      }
      controller.dispose();
    }

    // U6 d's Cancel: a stopped upload is discarded, so nothing is left to retry.
    const stopped = setUp();
    await stopped.controller.start(JOB);
    stopped.sends[0].end({ kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [PART] });
    await settle();
    await expect(stopped.controller.discard(ASSET, LESSON)).resolves.toBe("discarded");
    expect([stopped.controller.getSnapshot().uploads[ASSET].state, stopped.controller.retry(ASSET)]).toEqual(["canceled", false]);
    // An id the path refuses, or a lesson id the status path refuses, sends nothing.
    const sent = stopped.net.calls.length;
    await expect(stopped.controller.discard("not-a-uuid", LESSON)).resolves.toBe("failed");
    await expect(stopped.controller.discard(ASSET, "")).resolves.toBe("failed");
    expect(stopped.net.calls).toHaveLength(sent);
    stopped.controller.dispose();
  });

  it("a run that ends during the DELETE shows canceled, not replaced", async () => {
    const { controller, net, sends } = setUp({ answer: holdDeletes });
    await controller.start(JOB);
    await settle();
    const states: string[] = [];
    controller.subscribe(() => states.push(controller.getSnapshot().uploads[ASSET].state));
    const result = controller.discard(ASSET, LESSON);
    await settle();
    // The DELETE moves the upload on, so its run ends with 409 replaced while the DELETE is out: that end is held.
    sends[0].end({ kind: "refused", reason: "replaced", rejectReason: null, httpStatus: 409, done: [] });
    await settle();
    expect(controller.getSnapshot().uploads[ASSET].state).toBe("sending");
    net.held[0](Response.json({ status: "deleting" }));
    await expect(result).resolves.toBe("discarded");
    await settle();
    // U6 l never showed: the upload went from sending to canceled.
    expect([states.includes("refused"), controller.getSnapshot().uploads[ASSET].state]).toEqual([false, "canceled"]);
    controller.dispose();

    // A refused DELETE lets the held end through: here a stop, whose job stays for Retry.
    const refused = setUp({ answer: holdDeletes });
    await refused.controller.start(JOB);
    await settle();
    const answer = refused.controller.discard(ASSET, LESSON);
    await settle();
    refused.sends[0].end({ kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [PART] });
    await settle();
    expect(refused.controller.getSnapshot().uploads[ASSET].state).toBe("sending");
    refused.net.held[0](Response.json({ error: "Unauthorized" }, { status: 401 }));
    await expect(answer).resolves.toBe("signed_out");
    expect(refused.controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "stopped", done: [PART] });
    expect(refused.controller.retry(ASSET)).toBe(true);
    // A second Cancel, refused too, leaves the Retry's run sending: the first DELETE's held end is spent.
    const again = refused.controller.discard(ASSET, LESSON);
    await settle();
    refused.net.held[1](Response.json({ error: "Unauthorized" }, { status: 401 }));
    await expect(again).resolves.toBe("signed_out");
    expect(refused.controller.getSnapshot().uploads[ASSET].state).toBe("sending");
    refused.controller.dispose();

    // While a Cancel's DELETE is out, a stopped upload doesn't restart under it; once the DELETE is refused, it retries.
    const waiting = setUp({ answer: holdDeletes });
    await waiting.controller.start(JOB);
    waiting.sends[0].end({ kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [] });
    await settle();
    const pending = waiting.controller.discard(ASSET, LESSON);
    await settle();
    expect(waiting.controller.retry(ASSET)).toBe(false);
    waiting.net.heldFails[0](new TypeError("Failed to fetch"));
    await expect(pending).resolves.toBe("failed");
    expect([waiting.controller.retry(ASSET), waiting.sends.length]).toEqual([true, 2]);
    waiting.controller.dispose();
  });

  it("an unanswered DELETE over a run that ended replaced shows canceled, not U6 l", async () => {
    const { controller, sends } = setUp({ answer: holdDeletes });
    await controller.start(JOB);
    await settle();
    const states: string[] = [];
    controller.subscribe(() => states.push(controller.getSnapshot().uploads[ASSET].state));
    const result = controller.discard(ASSET, LESSON);
    await settle();
    // The route saves the discard before it waits on storage, so the run meets 409 replaced; the DELETE's
    // own answer then misses its 20 s limit. The replaced end is the DELETE's doing, not a newer video.
    sends[0].end({ kind: "refused", reason: "replaced", rejectReason: null, httpStatus: 409, done: [] });
    await settle();
    await jest.advanceTimersByTimeAsync(READ_LIMIT_MS);
    await expect(result).resolves.toBe("discarded");
    await settle();
    expect([states.includes("refused"), controller.getSnapshot().uploads[ASSET].state]).toEqual([false, "canceled"]);
    controller.dispose();

    // A stop held under an unanswered DELETE still shows as a stop: only a replaced end reads as the DELETE's own.
    const stopped = setUp({ answer: holdDeletes });
    await stopped.controller.start(JOB);
    await settle();
    const answer = stopped.controller.discard(ASSET, LESSON);
    await settle();
    stopped.sends[0].end({ kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [] });
    await settle();
    await jest.advanceTimersByTimeAsync(READ_LIMIT_MS);
    await expect(answer).resolves.toBe("failed");
    expect(stopped.controller.getSnapshot().uploads[ASSET].state).toBe("stopped");
    stopped.controller.dispose();

    // Any other refusal held under an unanswered DELETE isn't the DELETE's doing, so its card shows.
    const forbidden = setUp({ answer: holdDeletes });
    await forbidden.controller.start(JOB);
    await settle();
    const lost = forbidden.controller.discard(ASSET, LESSON);
    await settle();
    forbidden.sends[0].end({ kind: "refused", reason: "forbidden", rejectReason: null, httpStatus: 403, done: [] });
    await settle();
    await jest.advanceTimersByTimeAsync(READ_LIMIT_MS);
    await expect(lost).resolves.toBe("failed");
    expect(forbidden.controller.getSnapshot().uploads[ASSET].state).toBe("refused");
    forbidden.controller.dispose();

    // After a refused DELETE (401), the DELETE never ran, so a held replaced end came from elsewhere: U6 l shows.
    const refused = setUp({ answer: holdDeletes });
    await refused.controller.start(JOB);
    await settle();
    const no = refused.controller.discard(ASSET, LESSON);
    await settle();
    refused.sends[0].end({ kind: "refused", reason: "replaced", rejectReason: null, httpStatus: 409, done: [] });
    await settle();
    refused.net.held[0](Response.json({ error: "Unauthorized" }, { status: 401 }));
    await expect(no).resolves.toBe("signed_out");
    expect(refused.controller.getSnapshot().uploads[ASSET].state).toBe("refused");
    refused.controller.dispose();
  });

  it("dispose aborts a DELETE in flight", async () => {
    const { controller, net, sends } = setUp({ answer: holdDeletes });
    await controller.start(JOB);
    await settle();
    const result = controller.discard(ASSET, LESSON);
    await settle();
    const [deletion] = net.calls.filter((call) => call.url === UPLOAD_PATH);
    const listener = jest.fn();
    controller.subscribe(listener);
    const snapshot = controller.getSnapshot();
    controller.dispose();
    expect([deletion.init.signal?.aborted, sends[0].hooks.signal.aborted]).toEqual([true, true]);
    await expect(result).resolves.toBe("failed");
    await settle();
    // Nothing changes, no one is told, and no timer is left: the DELETE's limit went with it.
    expect([listener.mock.calls.length, controller.getSnapshot() === snapshot, jest.getTimerCount()]).toEqual([0, true, 0]);
    // A late end of the run changes nothing, and neither do Cancel, Retry or OK now.
    sends[0].end({ kind: "canceled", done: [] });
    await settle();
    await expect(controller.discard(ASSET, LESSON)).resolves.toBe("failed");
    controller.dismiss(ASSET);
    expect([controller.retry(ASSET), controller.getSnapshot() === snapshot, net.calls.filter((call) => call.url === UPLOAD_PATH).length]).toEqual([false, true, 1]);
  });

  it("discarding an asset this tab never sent sends one DELETE, then the lesson is read", async () => {
    const { controller, net, loadRunner } = setUp();
    controller.watchLesson(LESSON);
    await settle();
    expect(net.urls()).toEqual([LESSON_PATH]);
    await expect(controller.discard(OTHER_ASSET, LESSON)).resolves.toBe("discarded");
    await settle();
    // One DELETE, then the lesson read at once; no uploader loaded and no entry made.
    expect(net.urls()).toEqual([LESSON_PATH, OTHER_UPLOAD_PATH, LESSON_PATH]);
    expect(net.calls[1].init.method).toBe("DELETE");
    expect([loadRunner.mock.calls.length, controller.getSnapshot().uploads]).toEqual([0, {}]);
    controller.dispose();
  });

  it("sends one DELETE at a time for an upload, and gives one up after 20 seconds", async () => {
    const { controller, net, sends } = setUp({ answer: holdDeletes });
    await controller.start(JOB);
    await settle();
    const deletes = (): number => net.calls.filter((call) => call.url === UPLOAD_PATH).length;
    // A second Cancel while the first is out sends nothing more and gets the same answer.
    const first = controller.discard(ASSET, LESSON);
    const second = controller.discard(ASSET, LESSON);
    await settle();
    expect(deletes()).toBe(1);
    await jest.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    expect(net.calls.find((call) => call.url === UPLOAD_PATH)?.init.signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await expect(Promise.all([first, second])).resolves.toEqual(["failed", "failed"]);
    // Unanswered, the upload runs on, and a later Cancel sends a new DELETE.
    expect([sends[0].hooks.signal.aborted, controller.getSnapshot().uploads[ASSET].state]).toEqual([false, "sending"]);
    void controller.discard(ASSET, LESSON);
    await settle();
    expect(deletes()).toBe(2);
    controller.dispose();
  });

  it("calls fetch as a plain function", async () => {
    const asked: string[] = [];
    // As the window's fetch does, it throws when called on any object.
    const plainFetch = function (this: unknown, url: string): Promise<Response> {
      if (this !== undefined) throw new TypeError("Illegal invocation");
      asked.push(url);
      return Promise.resolve(Response.json(statusWith(null)));
    };
    const controller = createUploadsController({ fetch: plainFetch, loadRunner: () => Promise.reject(new Error("unused")), locks: null });
    controller.watchLesson(LESSON);
    await settle();
    await jest.advanceTimersByTimeAsync(POLL_MS);
    expect(asked).toEqual([LESSON_PATH, LESSON_PATH]);
    expect(controller.getSnapshot().lessons[LESSON]).toEqual({ status: statusWith(null), sentAt: T + POLL_MS, nextReadAt: T + 2 * POLL_MS, missing: false });
    controller.dispose();
  });
});
