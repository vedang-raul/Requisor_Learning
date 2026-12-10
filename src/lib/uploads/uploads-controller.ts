import { isUuid } from "@/lib/media/keys";
import type { PartRecord } from "@/lib/media/parts";
import {
  RENDER_CONFLICTS, requestRender, type EditRequestBody, type EmptyRequestBody, type RenderOutcome, type RenderRequestBody,
} from "@/lib/media/render-request";
import { limitTo, rendersPath, requestLessonStatus, statusPath } from "@/lib/uploads/lesson-status";
import { requestDiscard } from "@/lib/uploads/upload-requests";
import { applyUploadsEvent, emptyUploads, lessonsToRead, nextReadAt } from "@/lib/uploads/uploads-store";
import type {
  CreateResult, Created, DiscardResult, LessonRead, RunHooks, RunOutcome, RunUpload, StartJob, StartResult, UploadEntry, UploadsController,
  UploadsDependencies, UploadsEvent, UploadsState,
} from "@/lib/uploads/types";

// The uploads provider's controller (plan task 3.2a, decision 9). It reads the lesson status for
// each lesson that needs it, loads the uploader at the first start, runs each upload in the
// background and follows it to go-live. Timers are the global setTimeout and clearTimeout and
// times come from Date.now(), so tests can run it on fake timers. Once disposed, apply ignores
// every event, so a late answer changes nothing and tells no one; start also checks after each of
// its awaits, since it would otherwise go on to create or send. Plan task 3.2d1: each upload's job
// is kept while it sends or stays stopped, so Retry runs it again from the parts the server holds
// with no new create or pick; Cancel upload sends the DELETE first and stops the upload only once
// it went through; and OK drops an end card. Plan task 3.2d2: Try again posts {} to a failed video's
// renders route, and a render that started is followed until a read since shows it settled. Plan task
// 3.2d4: a switch to another source pauses a lesson's sending upload, with no DELETE and its job kept,
// and resume carries it on from the parts the server holds. Plan task E2d: Make the new version posts an
// edit's kept parts to the live video's renders route, and the version is followed as Try again's render is.
// 3.2e-F1: Retry and resume also hand the run the parts S3 holds that no call reported, so it reports them
// rather than sending them again.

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
// No parts on hand: a new upload's first run, or a stop that carried no unreported list.
const NO_PARTS: readonly PartRecord[] = Object.freeze([]);
// uploadParts rejects only on bad arguments (3.1's step 4): a fault on this side that Retry would meet again.
const UNEXPECTED: RunOutcome = Object.freeze({
  kind: "refused", reason: "unexpected", rejectReason: null, httpStatus: null, done: Object.freeze([]),
});
// Try again's body: the empty JSON object the renders route takes (renders/route.ts:62-69).
const EMPTY_BODY: EmptyRequestBody = Object.freeze({});
const NOT_SENT: RenderOutcome = Object.freeze({ kind: "aborted" });
const NO_ANSWER: RenderOutcome = Object.freeze({ kind: "offline" });
/** How a run a pause aborted shows: a stop, which keeps its job, with the parts the server holds and those S3 holds that it lacks. */
const pausedStop = (done: readonly PartRecord[], unreported: readonly PartRecord[] | undefined): RunOutcome =>
  ({ kind: "stopped", why: "paused", reason: null, retryAfterMs: null, done, unreported });

/** One upload's open progress window: the newest report not yet applied, and the timer that ends the window. */
type ProgressWindow = { readonly held: number | null; readonly timer: ReturnType<typeof setTimeout> };
/** What a Retry runs again without a new create or pick (decision 1), and the controller of the upload's latest run. */
type Job = { readonly run: RunUpload; readonly created: Created; readonly job: StartJob; readonly control: AbortController };
/** How a run ended, and when. */
type RunEnd = { readonly outcome: RunOutcome; readonly at: number };

/**
 * Whether Retry carries an upload on: only after a network or sign-out stop. Only a stopped entry holds a
 * stop as its failure (uploads-store.ts). A locked stop goes on to the status (decision 4).
 */
function retryable(entry: UploadEntry | undefined): entry is UploadEntry {
  const failure = entry?.failure;
  return failure?.kind === "stopped" && (failure.why === "network" || failure.why === "signed_out");
}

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
  // Every read and DELETE gets this signal; each start has its own controller, for its create and its
  // upload, and each Retry one for its run.
  const life = new AbortController();
  const jobs = new Set<AbortController>();
  // Each upload's job, by asset id, from its start while it sends or stays stopped.
  const kept = new Map<string, Job>();
  // Each upload's Cancel while its DELETE is out, one at a time, and the end its run reached meanwhile.
  const discards = new Map<string, Promise<DiscardResult>>();
  const heldEnds = new Map<string, RunEnd>();
  // Each upload a pause holds (plan task 3.2d4), by asset id: "pausing" from pause until its aborted run ends, then
  // "paused"; "resuming" when resume came first, so the run starts again as it ends. An upload a Cancel or a save
  // discards leaves this map at once, so nothing carries it on later.
  const pauses = new Map<string, "pausing" | "paused" | "resuming">();
  // Each create's time limit, while its create is out.
  const createLimits = new Set<ReturnType<typeof setTimeout>>();
  let state: UploadsState = emptyUploads();
  let runner: Promise<RunUpload> | null = null;
  let scheduleTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  /** This tab's upload, by own key only. */
  const entryOf = (assetId: string): UploadEntry | undefined => (Object.hasOwn(state.uploads, assetId) ? state.uploads[assetId] : undefined);
  /** This tab's uploads for the lesson. */
  const lessonUploads = (lessonId: string): readonly UploadEntry[] => Object.values(state.uploads).filter((entry) => entry.lessonId === lessonId);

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

  /** A run's end shows, and its job stays only for a stop, which Retry may carry on. */
  function settle(assetId: string, { outcome, at }: RunEnd): void {
    if (outcome.kind !== "stopped") kept.delete(assetId);
    apply({ type: "finished", assetId, outcome, at });
  }

  async function follow(
    run: RunUpload, created: Created, job: StartJob, control: AbortController, done: readonly PartRecord[], unreported: readonly PartRecord[],
  ): Promise<void> {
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
      outcome = await run.sendUpload(created, job, hooks, done, unreported);
    } catch {
      outcome = UNEXPECTED;
    }
    running = false;
    jobs.delete(control);
    flushProgress(assetId);
    // A pause's abort ends the run as canceled: that end shows as a paused stop, which keeps the job for resume. A run
    // that ended its own way under a pause keeps its own end.
    const mark = pauses.get(assetId);
    const paused = mark !== undefined && outcome.kind === "canceled";
    if (paused) pauses.set(assetId, "paused");
    else pauses.delete(assetId);
    const end: RunEnd = {
      outcome: outcome.kind === "canceled" && paused ? pausedStop(outcome.done, outcome.unreported) : outcome, at: Date.now(),
    };
    // While a Cancel's DELETE is out, its answer decides: the DELETE itself can end the run with 409
    // replaced, which must not flash U6 l before the upload shows as canceled.
    if (discards.has(assetId)) heldEnds.set(assetId, end);
    else settle(assetId, end);
    // Resume came while the abort was landing, so the upload carries on at once.
    if (paused && mark === "resuming") resumeOne(assetId);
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
    // A new upload for the lesson takes over from its stopped ones, so their jobs go (decision 1); one whose
    // run is still out keeps its job, so its Cancel can still stop it.
    for (const [assetId, held] of kept) {
      if (held.job.lessonId === job.lessonId && !jobs.has(held.control)) kept.delete(assetId);
    }
    kept.set(created.assetId, { run, created, job, control });
    void follow(run, created, job, control, NO_PARTS, NO_PARTS);
    return { ok: true, assetId: created.assetId };
  }

  /**
   * A stopped upload's kept job runs again on a new signal, from the parts the server holds, with those S3 holds that
   * it lacks to report first. entry is read before the restart, which clears the entry's unreported.
   */
  function restart(entry: UploadEntry, held: Job): void {
    const control = new AbortController();
    jobs.add(control);
    kept.set(entry.assetId, { ...held, control });
    apply({ type: "restarted", assetId: entry.assetId, at: Date.now() });
    void follow(held.run, held.created, held.job, control, entry.done, entry.unreported ?? NO_PARTS);
  }

  /** Retry: a stopped upload's kept job runs again on a new signal, from the parts the server holds. False when there is nothing to carry on. */
  function retry(assetId: string): boolean {
    const entry = entryOf(assetId);
    const held = kept.get(assetId);
    if (!retryable(entry) || held === undefined || discards.has(assetId)) return false;
    restart(entry, held);
    return true;
  }

  /**
   * Pauses the lesson's uploads that are sending (plan task 3.2d4): each run is aborted, with no DELETE, and its job
   * kept. Nothing for an upload that isn't sending, or one a Cancel's DELETE is out for, which is that DELETE's to end.
   */
  function pause(lessonId: string): void {
    if (disposed) return;
    for (const { assetId, state: sendState } of lessonUploads(lessonId)) {
      const held = kept.get(assetId);
      if (sendState !== "sending" || held === undefined || discards.has(assetId)) continue;
      pauses.set(assetId, "pausing");
      held.control.abort();
    }
  }

  /** Carries on one upload a pause holds: its mark goes, and its kept job runs again. */
  function resumeOne(assetId: string): void {
    pauses.delete(assetId);
    const entry = entryOf(assetId);
    const held = kept.get(assetId);
    if (entry !== undefined && entry.state === "stopped" && held !== undefined) restart(entry, held);
  }

  /** Carries on the lesson's uploads a pause holds; one whose abort is still landing starts again as its run ends. */
  function resume(lessonId: string): void {
    if (disposed) return;
    for (const { assetId } of lessonUploads(lessonId)) {
      const mark = pauses.get(assetId);
      if (mark === "pausing") pauses.set(assetId, "resuming");
      else if (mark === "paused") resumeOne(assetId);
    }
  }

  /**
   * Cancel upload: the DELETE first. Once it went through, or the upload was gone already, the upload is
   * canceled, its run aborted and its job dropped, and the lesson read at once. Refused, nothing changes
   * here but an end its run reached meanwhile, which shows then; the caller says why. An upload this tab
   * never sent works the same, with no job or run to stop. A second Cancel while one is out gets its answer.
   */
  function discard(assetId: string, lessonId: string): Promise<DiscardResult> {
    const out = discards.get(assetId);
    if (out !== undefined) return out;
    if (disposed || !accepts(lessonId)) return Promise.resolve("failed");
    // A discarded upload is no longer a pause's to carry on, whatever the DELETE answers.
    pauses.delete(assetId);
    const answer = sendDiscard(assetId, lessonId);
    discards.set(assetId, answer);
    return answer;
  }

  async function sendDiscard(assetId: string, lessonId: string): Promise<DiscardResult> {
    // requestDiscard never rejects: every fault comes back as failed.
    const answer = await requestDiscard(assetId, life.signal, fetchFn, READ_LIMIT_MS);
    discards.delete(assetId);
    const held = heldEnds.get(assetId);
    heldEnds.delete(assetId);
    // An unanswered DELETE may still have gone through: the route saves the discard before it waits on
    // storage, and the run then meets 409 replaced. So a replaced end held under it is the DELETE's own
    // doing, not a newer video. After a 401 or 409 live the DELETE never ran, and U6 l stays true.
    const lostButDone = answer === "failed" && held?.outcome.kind === "refused" && held.outcome.reason === "replaced";
    if (answer === "discarded" || answer === "gone" || lostButDone) {
      apply({ type: "discarded", assetId, lessonId, at: Date.now() });
      kept.get(assetId)?.control.abort();
      kept.delete(assetId);
      return "discarded";
    }
    if (held !== undefined) settle(assetId, held);
    return answer;
  }

  /**
   * One POST to the asset's renders route, for Try again and for Make the new version: the body as given, on a
   * signal of its own under the read's time limit, which a dispose aborts too. A render that started is followed
   * until a read since shows it settled, and a refusal that means the status has moved on has the lesson read at
   * once; the caller words the rest. A disposed controller or a bad id sends nothing; no answer within the limit
   * is no answer, as offline is.
   */
  async function askForRender(assetId: string, lessonId: string, body: RenderRequestBody): Promise<RenderOutcome> {
    if (disposed || !isUuid(assetId) || !accepts(lessonId)) return NOT_SENT;
    const limit = limitTo(READ_LIMIT_MS, life.signal);
    let outcome: RenderOutcome;
    try {
      // requestRender never rejects: every fault comes back as an outcome.
      outcome = await requestRender(rendersPath(assetId), body, limit.signal, fetchFn);
    } finally {
      limit.release();
    }
    if (outcome.kind === "aborted") return disposed ? outcome : NO_ANSWER;
    if (outcome.kind === "started") apply({ type: "render_requested", assetId, lessonId, at: Date.now() });
    // The video has moved on, so the status shows what it is now once read (3.2d2, decision 4).
    if (outcome.kind === "refused" && RENDER_CONFLICTS.includes(outcome.reason)) apply({ type: "due", lessonId, at: Date.now() });
    return outcome;
  }

  /** Try again on a failed video, or on the live video's failed new version: {} to its renders route. */
  function retryRender(assetId: string, lessonId: string): Promise<RenderOutcome> {
    return askForRender(assetId, lessonId, EMPTY_BODY);
  }

  /**
   * Make the new version: the kept parts to the live video's renders route. Nothing in the body is checked here:
   * the route checks it, and the span rules stay out of the shell chunk. A job that couldn't start has left a
   * failed version behind, so the lesson is read at once while the tab watches it, and the tab shows it.
   */
  async function makeVersion(assetId: string, lessonId: string, body: EditRequestBody): Promise<RenderOutcome> {
    const outcome = await askForRender(assetId, lessonId, body);
    if (outcome.kind === "failed") apply({ type: "due", lessonId, at: Date.now() });
    return outcome;
  }

  /** OK on an end card: the card goes, and any job its upload kept with it. */
  function dismiss(assetId: string): void {
    kept.delete(assetId);
    apply({ type: "dismissed", assetId });
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  /** Clears every timer and aborts every read, DELETE, render request, create and upload, which releases each one's limit timer. */
  function dispose(): void {
    disposed = true;
    clearTimeout(scheduleTimer);
    for (const open of windows.values()) clearTimeout(open.timer);
    for (const limit of createLimits) clearTimeout(limit);
    life.abort();
    for (const control of jobs) control.abort();
    kept.clear();
    pauses.clear();
  }

  return Object.freeze({
    subscribe, getSnapshot: () => state, start, watchLesson, retry, discard, dismiss, retryRender, makeVersion, pause, resume, dispose,
  });
}
