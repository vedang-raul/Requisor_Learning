// The stand-ins the uploads controller's tests share (plan task 3.2a; moved here in plan task 3.2d2, so
// uploads-controller.test.ts and uploads-controller-render.test.ts use one copy). fetch writes down each call,
// answers it as the test says and, as fetch does, rejects once its signal aborts; the runner answers each create
// with the next asset id and holds each upload, with the hooks it was given, until the test ends it. Each test
// file runs Jest's fake timers itself, so settle() lets promise callbacks run without moving the clock.
import type { PartRecord } from "@/lib/media/parts";
import type {
  CreateResult, Created, FetchFn, LessonStatus, PendingUpload, RunHooks, RunOutcome, RunUpload, StartJob, UploadsDependencies,
} from "@/lib/uploads/types";
import { createUploadsController } from "@/lib/uploads/uploads-controller";

export const LESSON = "intro-course-lesson-1";
export const OTHER_LESSON = "intro-course-lesson-2";
export const THIRD_LESSON = "intro-course-lesson-3";
export const LESSON_PATH = "/api/media/lessons/intro-course-lesson-1/";
export const OTHER_PATH = "/api/media/lessons/intro-course-lesson-2/";
export const ASSETS: readonly string[] = [
  "3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607", "8e7d6c5b-4a39-4281-9f0e-1d2c3b4a5968", "0b1c2d3e-4f50-4a61-8b72-c3d4e5f60718",
];
export const [ASSET, OTHER_ASSET] = ASSETS;
// Friday 4 December 2026, 12:00:00 UTC.
export const T = Date.UTC(2026, 11, 4, 12, 0, 0);
export const SIZE = 3000;
export const FILE = new File([new Uint8Array(SIZE)], "lecture.mp4", { type: "video/mp4" });
export const JOB: StartJob = { lessonId: LESSON, file: FILE, container: "mp4", source: "file", replaces: null };
export const LOCKS = { request: jest.fn(), query: jest.fn() } as unknown as LockManager;

export const PENDING: PendingUpload = {
  assetId: ASSET, status: "processing", renderStatus: "submitted", error: null, source: "file", fileName: "lecture.mp4",
  sizeBytes: SIZE, uploadedBytes: SIZE, createdAt: "2026-12-04T11:59:00.000Z", expired: false, mine: true,
};
export const statusWith = (pending: PendingUpload | null): LessonStatus =>
  ({ lesson: { title: "Week 1", courseTitle: "Intro" }, live: null, pending });
export const createdFor = (assetId: string): Created => ({ assetId, partSize: 16 * 1024 * 1024, maxParts: 10_000, partCount: 1 });
export const NOT_STARTED = { ok: false, refusal: null };
export const STOPPED: RunOutcome = { kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [] };
export const UPLOAD_PATH = `/api/media/uploads/${ASSET}/`;
export const OTHER_UPLOAD_PATH = `/api/media/uploads/${OTHER_ASSET}/`;
export const PART: PartRecord = { partNumber: 1, etag: "0a1b2c3d", size: 1000 };
/** Reads answer at once with no pending upload; an upload's DELETE waits until the test answers it. */
export const holdDeletes = (url: string): Answer => (url.startsWith("/api/media/uploads/") ? null : Response.json(statusWith(null)));

export type FetchCall = { readonly url: string; readonly init: RequestInit };
/** What a read gets: a Response, an error to reject with, or null to hold it until the test answers it. */
export type Answer = Response | Error | null;

/** A stand-in for fetch: it writes down each call, answers it as the test says, and rejects once its signal aborts. */
export function fakeFetch(answer: (url: string) => Answer) {
  const calls: FetchCall[] = [];
  const held: Array<(response: Response) => void> = [];
  // The same held calls, to end with no answer instead.
  const heldFails: Array<(error: Error) => void> = [];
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
      if (answered === null) {
        held.push(resolve);
        heldFails.push(reject);
      } else if (answered instanceof Error) reject(answered);
      else resolve(answered);
    });
  };
  return { fetchFn, calls, held, heldFails, urls: (): readonly string[] => calls.map((call) => call.url) };
}

/** One upload the stand-in runner was handed, which the test ends. */
export type Send = {
  readonly created: Created;
  readonly job: StartJob;
  readonly hooks: RunHooks;
  readonly done: readonly PartRecord[];
  readonly end: (outcome: RunOutcome) => void;
  readonly fail: (error: unknown) => void;
};

/** A stand-in runner: each create answers with the next asset id, and each upload waits for the test. */
export function fakeRunner() {
  const sends: Send[] = [];
  let next = 0;
  const createUpload = jest.fn(async (_job: StartJob, _io: { fetch: FetchFn; signal: AbortSignal }): Promise<CreateResult> => {
    const assetId = ASSETS[next];
    next += 1;
    return { ok: true, created: createdFor(assetId) };
  });
  const sendUpload = jest.fn((created: Created, job: StartJob, hooks: RunHooks, done: readonly PartRecord[]) => new Promise<RunOutcome>((resolve, reject) => {
    sends.push({ created, job, hooks, done, end: resolve, fail: reject });
  }));
  const runner: RunUpload = { createUpload, sendUpload };
  return { runner, createUpload, sendUpload, sends };
}

export type SetUp = { readonly answer?: (url: string) => Answer; readonly locks?: LockManager | null };

export function setUp({ answer = () => Response.json(statusWith(null)), locks = LOCKS }: SetUp = {}) {
  const net = fakeFetch(answer);
  const run = fakeRunner();
  const loadRunner = jest.fn((): Promise<RunUpload> => Promise.resolve(run.runner));
  const deps: UploadsDependencies = { fetch: net.fetchFn, loadRunner, locks };
  const controller = createUploadsController(deps);
  return { controller, deps, net, loadRunner, ...run };
}

/** Lets every promise callback run without moving the clock. */
export const settle = (): Promise<void> => jest.advanceTimersByTimeAsync(0);
