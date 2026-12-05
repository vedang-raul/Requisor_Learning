// The uploads controller (plan task 3.2a, decision 9): what the provider in the app shell runs for
// a tutor or an admin. It reads the lesson status for each lesson that needs it, loads the
// uploader on the first start, runs each upload in the background and follows it to go-live. Its
// timers are the global setTimeout and clearTimeout and its clock is Date.now(), so these tests
// run on Jest's fake timers and count the live ones. fetch is a stand-in that writes down each
// call and, as fetch does, rejects once its signal aborts. The runner is a stand-in too: the test
// settles each upload and holds the hooks it was given; run-upload.test.ts covers the real one.
import { createUpload as realCreateUpload } from "@/lib/uploads/run-upload";
import type {
  CreateRefusal, CreateResult, Created, FetchFn, LessonStatus, PendingUpload, RunHooks, RunOutcome, RunUpload, StartJob,
  StartResult, UploadsDependencies,
} from "@/lib/uploads/types";
import { CREATE_LIMIT_MS, createUploadsController, PROGRESS_MS, READ_LIMIT_MS } from "@/lib/uploads/uploads-controller";
import { POLL_MS } from "@/lib/uploads/uploads-store";

const LESSON = "intro-course-lesson-1";
const OTHER_LESSON = "intro-course-lesson-2";
const THIRD_LESSON = "intro-course-lesson-3";
const LESSON_PATH = "/api/media/lessons/intro-course-lesson-1/";
const OTHER_PATH = "/api/media/lessons/intro-course-lesson-2/";
const ASSETS: readonly string[] = [
  "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607", "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968", "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718",
];
const [ASSET, OTHER_ASSET] = ASSETS;
// Friday 4 December 2026, 12:00:00 UTC.
const T = Date.UTC(2026, 11, 4, 12, 0, 0);
const SIZE = 3000;
const FILE = new File([new Uint8Array(SIZE)], "lecture.mp4", { type: "video/mp4" });
const JOB: StartJob = { lessonId: LESSON, file: FILE, container: "mp4", source: "file", replaces: null };
const LOCKS = { request: jest.fn(), query: jest.fn() } as unknown as LockManager;

const PENDING: PendingUpload = {
  assetId: ASSET, status: "processing", renderStatus: "submitted", error: null, source: "file", fileName: "lecture.mp4",
  sizeBytes: SIZE, uploadedBytes: SIZE, createdAt: "2026-12-04T11:59:00.000Z", expired: false, mine: true,
};
const statusWith = (pending: PendingUpload | null): LessonStatus =>
  ({ lesson: { title: "Week 1", courseTitle: "Intro" }, live: null, pending });
const createdFor = (assetId: string): Created => ({ assetId, partSize: 16 * 1024 * 1024, maxParts: 10_000, partCount: 1 });
const NOT_STARTED = { ok: false, refusal: null };
const STOPPED: RunOutcome = { kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [] };

type FetchCall = { readonly url: string; readonly init: RequestInit };
/** What a read gets: a Response, an error to reject with, or null to hold it until the test answers it. */
type Answer = Response | Error | null;

/** A stand-in for fetch: it writes down each call, answers it as the test says, and rejects once its signal aborts. */
function fakeFetch(answer: (url: string) => Answer) {
  const calls: FetchCall[] = [];
  const held: Array<(response: Response) => void> = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push({ url, init });
    return new Promise<Response>((resolve, reject) => {
      const { signal } = init;
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      signal?.addEventListener("abort", () => reject(signal.reason));
      const answered = answer(url);
      if (answered === null) held.push(resolve);
      else if (answered instanceof Error) reject(answered);
      else resolve(answered);
    });
  };
  return { fetchFn, calls, held, urls: (): readonly string[] => calls.map((call) => call.url) };
}

/** One upload the stand-in runner was handed, which the test ends. */
type Send = {
  readonly created: Created;
  readonly job: StartJob;
  readonly hooks: RunHooks;
  readonly end: (outcome: RunOutcome) => void;
  readonly fail: (error: unknown) => void;
};

/** A stand-in runner: each create answers with the next asset id, and each upload waits for the test. */
function fakeRunner() {
  const sends: Send[] = [];
  let next = 0;
  const createUpload = jest.fn(async (_job: StartJob, _io: { fetch: FetchFn; signal: AbortSignal }): Promise<CreateResult> => {
    const assetId = ASSETS[next];
    next += 1;
    return { ok: true, created: createdFor(assetId) };
  });
  const sendUpload = jest.fn((created: Created, job: StartJob, hooks: RunHooks) => new Promise<RunOutcome>((resolve, reject) => {
    sends.push({ created, job, hooks, end: resolve, fail: reject });
  }));
  const runner: RunUpload = { createUpload, sendUpload };
  return { runner, createUpload, sendUpload, sends };
}

type SetUp = { readonly answer?: (url: string) => Answer; readonly locks?: LockManager | null };

function setUp({ answer = () => Response.json(statusWith(null)), locks = LOCKS }: SetUp = {}) {
  const net = fakeFetch(answer);
  const run = fakeRunner();
  const loadRunner = jest.fn((): Promise<RunUpload> => Promise.resolve(run.runner));
  const deps: UploadsDependencies = { fetch: net.fetchFn, loadRunner, locks };
  const controller = createUploadsController(deps);
  return { controller, deps, net, loadRunner, ...run };
}

/** Lets every promise callback run without moving the clock. */
const settle = (): Promise<void> => jest.advanceTimersByTimeAsync(0);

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
    expect(controller.getSnapshot()).toEqual({ uploads: {}, lessons: {}, watching: {}, pausedUntil: 0 });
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
      failure: null, done: [], startedAt: T, uploadedAt: null,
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
    const [{ created, job: sentJob, hooks }] = sends;
    expect(created).toEqual(createdFor(ASSET));
    expect(sentJob).toBe(JOB);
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
