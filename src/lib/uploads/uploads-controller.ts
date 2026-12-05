import { requestLessonStatus, statusPath } from "@/lib/uploads/lesson-status";
import { applyUploadsEvent, emptyUploads, lessonsToRead, nextReadAt } from "@/lib/uploads/uploads-store";
import type {
  CreateResult, Created, LessonRead, RunHooks, RunOutcome, RunUpload, StartJob, StartResult, UploadsController, UploadsDependencies,
  UploadsEvent, UploadsState,
} from "@/lib/uploads/types";

// The uploads provider's controller (plan task 3.2a, decision 9). It reads the lesson status for
// each lesson that needs it, loads the uploader at the first start, runs each upload in the
// background and follows it to go-live. Timers are the global setTimeout and clearTimeout and
// times come from Date.now(), so tests can run it on fake timers. Once disposed, apply ignores
// every event, so a late answer changes nothing and tells no one; start also checks after each of
// its awaits, since it would otherwise go on to create or send.

/** How long a status read may take, its body included, before it counts as failed. */
export const READ_LIMIT_MS = 20_000;
/**
 * The shortest gap between two applied progress reports of one upload. 3.1 doesn't throttle, and
 * XHR reports about every 50 ms per PUT, so 3 PUTs would re-render every useUploads user about 60
 * times a second.
 */
export const PROGRESS_MS = 250;
/**
 * How long the create call may go unanswered before start gives up (plan task 3.2b2, decision 5), so
 * the Upload tab never waits for good. The limit aborts the start's own controller, which run-upload
 * answers as no answer: status 0 and its fixed words. It ends when the create settles, so it never
 * touches the upload that shares the controller.
 */
export const CREATE_LIMIT_MS = 20_000;

// Frozen, as they are handed out to every caller.
const NOT_STARTED: StartResult = Object.freeze({ ok: false, refusal: null });
const NOTHING = (): void => undefined;
// uploadParts rejects only on bad arguments (3.1's step 4): a fault on this side that Retry would meet again.
const UNEXPECTED: RunOutcome = Object.freeze({
  kind: "refused", reason: "unexpected", rejectReason: null, httpStatus: null, done: Object.freeze([]),
});

/** One upload's open progress window: the newest report not yet applied, and the timer that ends the window. */
type ProgressWindow = { readonly held: number | null; readonly timer: ReturnType<typeof setTimeout> };

/** Whether statusPath takes the id: it throws a TypeError for "", "." and "..", and encodeURIComponent a URIError for a lone surrogate. */
function accepts(lessonId: string): boolean {
  try {
    statusPath(lessonId);
    return true;
  } catch {
    return false;
  }
}

/** The store event for a read's result; sentAt is when the read was sent, at when it answered. */
function eventFor(lessonId: string, sentAt: number, at: number, result: LessonRead): UploadsEvent {
  switch (result.kind) {
    case "ok":
    case "missing":
      return { type: "read", lessonId, sentAt, at, result };
    case "limited":
      return { type: "limited", at, waitMs: result.waitMs };
    case "failed":
      return { type: "read_failed", lessonId, at };
  }
}

/** Makes a controller. Making one starts nothing, so Strict Mode's extra make-and-dispose costs nothing. */
export function createUploadsController(deps: UploadsDependencies): UploadsController {
  // Taken out, so fetch is called as a plain function: browsers throw "Illegal invocation" for deps.fetch(...).
  const { fetch: fetchFn, loadRunner, locks } = deps;
  const listeners = new Set<() => void>();
  // The lessons with a read on its way, so none gets a second.
  const inFlight = new Set<string>();
  const windows = new Map<string, ProgressWindow>();
  // Every read gets this signal; each start has its own controller, for its create and its upload.
  const life = new AbortController();
  const jobs = new Set<AbortController>();
  // Each create's time limit, while its create is out.
  const createLimits = new Set<ReturnType<typeof setTimeout>>();
  let state: UploadsState = emptyUploads();
  let runner: Promise<RunUpload> | null = null;
  let scheduleTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function apply(event: UploadsEvent): void {
    if (disposed) return;
    const next = applyUploadsEvent(state, event);
    if (next !== state) {
      state = next;
      for (const listener of [...listeners]) listener();
    }
    // Always, since what is due depends on the reads in flight as well as on the state.
    schedule();
  }

  /** One timer, for the next due read. */
  function schedule(): void {
    clearTimeout(scheduleTimer);
    const at = nextReadAt(state, inFlight);
    scheduleTimer = at === null ? undefined : setTimeout(pump, Math.max(0, at - Date.now()));
  }

  function pump(): void {
    const now = Date.now();
    for (const lessonId of lessonsToRead(state, now, inFlight)) send(lessonId, now);
    schedule();
  }

  function send(lessonId: string, sentAt: number): void {
    inFlight.add(lessonId);
    // requestLessonStatus never rejects: every fault comes back as failed.
    void requestLessonStatus(lessonId, life.signal, fetchFn, READ_LIMIT_MS).then((result) => {
      inFlight.delete(lessonId);
      apply(eventFor(lessonId, sentAt, Date.now(), result));
    });
  }

  function watchLesson(lessonId: string): () => void {
    // Once disposed, apply ignores the watch and its unwatch alike.
    if (!accepts(lessonId)) return NOTHING;
    apply({ type: "watched", lessonId });
    let watching = true;
    // Counts once, however often it is called, so one caller can't end another's watch.
    return () => {
      if (!watching) return;
      watching = false;
      apply({ type: "unwatched", lessonId });
    };
  }

  function openWindow(assetId: string): void {
    windows.set(assetId, { held: null, timer: setTimeout(() => closeWindow(assetId), PROGRESS_MS) });
  }

  // Runs only while its window is open: every close, flush and dispose clears the timer as the window goes.
  function closeWindow(assetId: string): void {
    const { held } = windows.get(assetId) as ProgressWindow;
    windows.delete(assetId);
    if (held === null) return;
    apply({ type: "progressed", assetId, uploadedBytes: held });
    openWindow(assetId);
  }

  /** A report with no window open is applied at once and opens one; in an open window it only replaces the held one. */
  function report(assetId: string, uploadedBytes: number): void {
    if (disposed) return;
    const open = windows.get(assetId);
    if (open === undefined) {
      apply({ type: "progressed", assetId, uploadedBytes });
      openWindow(assetId);
    } else {
      windows.set(assetId, { ...open, held: uploadedBytes });
    }
  }

  /** Ends the upload's window as its run ends, applying a held report, so the finish never drops the newest one. */
  function flushProgress(assetId: string): void {
    const open = windows.get(assetId);
    if (open === undefined) return;
    clearTimeout(open.timer);
    windows.delete(assetId);
    if (open.held !== null) apply({ type: "progressed", assetId, uploadedBytes: open.held });
  }

  /** The uploader's module, loaded once; a failed load is dropped, so the next start tries again. */
  async function loadRunnerOnce(): Promise<RunUpload | null> {
    const loading = runner ?? loadRunner();
    runner = loading;
    try {
      return await loading;
    } catch {
      // Another start may have begun a new load since; that one stays.
      if (runner === loading) runner = null;
      return null;
    }
  }

  async function follow(run: RunUpload, created: Created, job: StartJob, control: AbortController): Promise<void> {
    const { assetId } = created;
    let running = true;
    const hooks: RunHooks = {
      fetch: fetchFn,
      signal: control.signal,
      locks,
      // A report after the end would open a progress window for an upload that has finished.
      onProgress: (uploadedBytes) => {
        if (running) report(assetId, uploadedBytes);
      },
    };
    let outcome: RunOutcome;
    try {
      outcome = await run.sendUpload(created, job, hooks);
    } catch {
      outcome = UNEXPECTED;
    }
    running = false;
    jobs.delete(control);
    flushProgress(assetId);
    apply({ type: "finished", assetId, outcome, at: Date.now() });
  }

  /** Resolves once the create call answers; the upload then runs in the background. A refused create holds nothing. */
  async function start(job: StartJob): Promise<StartResult> {
    if (disposed || !accepts(job.lessonId)) return NOT_STARTED;
    const run = await loadRunnerOnce();
    if (run === null || disposed) return NOT_STARTED;
    const control = new AbortController();
    jobs.add(control);
    const limit = setTimeout(() => control.abort(), CREATE_LIMIT_MS);
    createLimits.add(limit);
    let result: CreateResult;
    try {
      result = await run.createUpload(job, { fetch: fetchFn, signal: control.signal });
    } finally {
      clearTimeout(limit);
      createLimits.delete(limit);
    }
    if (disposed) return NOT_STARTED;
    if (!result.ok) {
      jobs.delete(control);
      return { ok: false, refusal: result.refusal };
    }
    const { created } = result;
    const upload = { assetId: created.assetId, lessonId: job.lessonId, fileName: job.file.name, sizeBytes: job.file.size, source: job.source };
    apply({ type: "started", upload, at: Date.now() });
    void follow(run, created, job, control);
    return { ok: true, assetId: created.assetId };
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  /** Clears every timer and aborts every read, create and upload, which releases each read's limit timer. */
  function dispose(): void {
    disposed = true;
    clearTimeout(scheduleTimer);
    for (const open of windows.values()) clearTimeout(open.timer);
    for (const limit of createLimits) clearTimeout(limit);
    life.abort();
    for (const control of jobs) control.abort();
  }

  return Object.freeze({ subscribe, getSnapshot: () => state, start, watchLesson, dispose });
}
