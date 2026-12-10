// The pause in the uploads controller (plan task 3.2d4b, decision 15): a confirmed switch to another source pauses the
// lesson's sending upload, with no DELETE and its job kept, and coming back carries it on from the parts the server
// holds. The stand-ins are the controller tests' own, shared through fixtures/controller.ts, and the clock is Jest's.
// The stand-in runner does not end a run when its signal aborts: each test ends it as run-upload would, canceled with
// the parts the server holds. 3.2e-F1: the paused stop keeps the parts S3 holds that no call reported, and resume hands
// them to the run.
import type { PartRecord } from "@/lib/media/parts";
import { anyUploadSending } from "@/lib/uploads/leave-warning";
import type { RunOutcome } from "@/lib/uploads/types";
import { ASSET, FILE, JOB, LESSON, OTHER_ASSET, OTHER_LESSON, PART, STOPPED, T, holdDeletes, settle, setUp } from "./fixtures/controller";

/** How run-upload ends an aborted run: canceled, with the parts the server holds. */
const ABORTED: RunOutcome = { kind: "canceled", done: [PART] };
const PAUSED_STOP = { kind: "stopped", why: "paused", reason: null, retryAfterMs: null };
const isUploadPath = (url: string): boolean => url.startsWith("/api/media/uploads/");

/** A controller whose one upload for LESSON was paused, and whose aborted run has ended. */
async function pausedUpload(options?: Parameters<typeof setUp>[0]) {
  const run = setUp(options);
  await run.controller.start(JOB);
  await settle();
  run.sends[0].hooks.onProgress(1500);
  run.controller.pause(LESSON);
  run.sends[0].end(ABORTED);
  await settle();
  return run;
}

beforeEach(() => {
  jest.useFakeTimers({ now: T });
});

afterEach(() => {
  jest.useRealTimers();
});

describe("pausing and resuming a lesson's upload, in the uploads controller", () => {
  it("pause aborts the lesson's sending upload with no DELETE, and its end shows as a paused stop that keeps the parts", async () => {
    const { controller, net, sends } = setUp();
    await controller.start(JOB);
    await settle();
    sends[0].hooks.onProgress(1500);
    controller.pause(LESSON);
    // The run is aborted at once; the entry sends until the run ends, and nothing tells the server.
    expect([sends[0].hooks.signal.aborted, controller.getSnapshot().uploads[ASSET].state]).toEqual([true, "sending"]);
    expect(net.urls().filter(isUploadPath)).toEqual([]);
    sends[0].end(ABORTED);
    await settle();
    const entry = controller.getSnapshot().uploads[ASSET];
    expect(entry).toMatchObject({ state: "stopped", done: [PART], uploadedBytes: 1500 });
    expect(entry.failure).toEqual(PAUSED_STOP);
    // A paused upload is not sending, so neither the leave warning nor the session hold sees it, and Retry is not its button.
    expect([anyUploadSending(controller.getSnapshot()), controller.retry(ASSET), sends.length]).toEqual([false, false, 1]);
    expect(net.urls().filter(isUploadPath)).toEqual([]);
    controller.dispose();
  });

  it("resume carries a paused upload on from the parts the server holds, with no new create or pick", async () => {
    const { controller, sends, createUpload } = await pausedUpload();
    await jest.advanceTimersByTimeAsync(3000);
    controller.resume(LESSON);
    expect(sends).toHaveLength(2);
    const [first, second] = sends;
    // The same created upload, job and file, carrying on from the part the server holds, on a signal of its own.
    expect([second.created === first.created, second.job === first.job, second.job.file === FILE]).toEqual([true, true, true]);
    expect(second.done).toEqual([PART]);
    expect([second.hooks.signal === first.hooks.signal, second.hooks.signal.aborted]).toEqual([false, false]);
    // Sending again from the part's bytes, timed from the resume.
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "sending", failure: null, startBytes: 1000, uploadedBytes: 1000, startedAt: T + 3000 });
    expect(createUpload).toHaveBeenCalledTimes(1);
    second.end({ kind: "uploaded" });
    await settle();
    expect(controller.getSnapshot().uploads[ASSET].state).toBe("uploaded");
    controller.dispose();
  });

  it("(f) The layers: a paused stop keeps the aborted run's unreported parts, and resume hands them to the run", async () => {
    const { controller, sends, runner } = setUp();
    await controller.start(JOB);
    await settle();
    controller.pause(LESSON);
    // run-upload ends the aborted run canceled, with both lists.
    const second: PartRecord = { partNumber: 2, etag: "4e5f6a7b", size: 1000 };
    sends[0].end({ kind: "canceled", done: [PART], unreported: [second] });
    await settle();
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "stopped", failure: PAUSED_STOP, done: [PART], unreported: [second] });
    controller.resume(LESSON);
    // The resumed run gets both, so it reports part 2 rather than sending it again. Its bar starts from the server's
    // share, and its time left from both lists' bytes, which the run counts from its first report.
    const calls = jest.mocked(runner.sendUpload).mock.calls;
    expect([sends.length, sends[1].done, calls[1][4]]).toEqual([2, [PART], [second]]);
    expect(controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "sending", startBytes: 2000, uploadedBytes: 1000, unreported: [] });
    controller.dispose();
  });

  it("a second switch pauses the resumed run, not the one before it, and coming back again carries it on", async () => {
    const { controller, sends } = await pausedUpload();
    controller.resume(LESSON);
    controller.pause(LESSON);
    expect([sends[0].hooks.signal.aborted, sends[1].hooks.signal.aborted]).toEqual([true, true]);
    sends[1].end(ABORTED);
    await settle();
    expect(controller.getSnapshot().uploads[ASSET].failure).toEqual(PAUSED_STOP);
    controller.resume(LESSON);
    expect([sends.length, sends[2].done]).toEqual([3, [PART]]);
    sends[2].end({ kind: "uploaded" });
    await settle();
    expect(controller.getSnapshot().uploads[ASSET].state).toBe("uploaded");
    controller.dispose();
  });

  it("a paused upload a newer one for the lesson took over from stays paused, as its job went with the newer start", async () => {
    const { controller, sends, createUpload } = await pausedUpload();
    await controller.start(JOB);
    await settle();
    controller.resume(LESSON);
    // A new upload for the lesson drops its stopped ones' jobs (decision 1), so resume has nothing to carry on.
    const { uploads } = controller.getSnapshot();
    expect([sends.length, createUpload.mock.calls.length, uploads[ASSET].failure, uploads[OTHER_ASSET].state]).toEqual([2, 2, PAUSED_STOP, "sending"]);
    controller.dispose();
  });

  it("resume before the pause's abort has landed carries the upload on as its run ends, never two runs at once", async () => {
    const { controller, sends } = setUp();
    await controller.start(JOB);
    await settle();
    controller.pause(LESSON);
    controller.resume(LESSON);
    expect(sends).toHaveLength(1);
    sends[0].end(ABORTED);
    await settle();
    expect([sends.length, sends[1]?.done]).toEqual([2, [PART]]);
    expect(controller.getSnapshot().uploads[ASSET].state).toBe("sending");
    controller.dispose();

    // Paused again before the run ended: the latest word stands, so the end leaves the upload paused.
    const again = setUp();
    await again.controller.start(JOB);
    await settle();
    again.controller.pause(LESSON);
    again.controller.resume(LESSON);
    again.controller.pause(LESSON);
    again.sends[0].end(ABORTED);
    await settle();
    expect([again.controller.getSnapshot().uploads[ASSET].failure, again.sends.length]).toEqual([PAUSED_STOP, 1]);
    again.controller.dispose();
  });

  it("pause and resume touch only the named lesson, and only an upload that is sending or that a pause holds", async () => {
    const two = setUp();
    await two.controller.start(JOB);
    await two.controller.start({ ...JOB, lessonId: OTHER_LESSON });
    await settle();
    two.controller.pause(OTHER_LESSON);
    expect([two.sends[0].hooks.signal.aborted, two.sends[1].hooks.signal.aborted]).toEqual([false, true]);
    // Both paused, then one lesson resumed: only that lesson's upload carries on.
    two.controller.pause(LESSON);
    two.sends[0].end(ABORTED);
    two.sends[1].end(ABORTED);
    await settle();
    two.controller.resume(OTHER_LESSON);
    expect([two.sends.map((send) => send.job.lessonId), two.controller.getSnapshot().uploads[ASSET].failure]).toEqual([[LESSON, OTHER_LESSON, OTHER_LESSON], PAUSED_STOP]);
    two.controller.dispose();

    // A network stop is Retry's to carry on, not resume's.
    const stopped = setUp();
    await stopped.controller.start(JOB);
    stopped.sends[0].end(STOPPED);
    await settle();
    stopped.controller.resume(LESSON);
    expect([stopped.sends.length, stopped.controller.getSnapshot().uploads[ASSET].failure]).toEqual([1, { kind: "stopped", why: "network", reason: "offline", retryAfterMs: null }]);
    stopped.controller.dispose();

    // An upload that has ended, or stopped on its own, has no run to abort, so a pause changes nothing.
    const ends: readonly RunOutcome[] = [
      { kind: "uploaded" },
      { kind: "refused", reason: "replaced", rejectReason: null, httpStatus: 409, done: [] },
      { kind: "canceled", done: [] },
      STOPPED,
    ];
    for (const outcome of ends) {
      const run = setUp();
      await run.controller.start(JOB);
      run.sends[0].end(outcome);
      await settle();
      const before = run.controller.getSnapshot();
      run.controller.pause(LESSON);
      run.controller.resume(LESSON);
      expect([outcome.kind, run.sends[0].hooks.signal.aborted, run.controller.getSnapshot() === before, run.sends.length]).toEqual([outcome.kind, false, true, 1]);
      run.controller.dispose();
    }

    // A lesson with no uploads, and a resume with nothing paused, do nothing.
    const idle = setUp();
    const empty = idle.controller.getSnapshot();
    idle.controller.pause(LESSON);
    idle.controller.resume(LESSON);
    expect(idle.controller.getSnapshot()).toBe(empty);
    await idle.controller.start(JOB);
    await settle();
    idle.controller.resume(LESSON);
    expect([idle.sends.length, idle.sends[0].hooks.signal.aborted, idle.controller.getSnapshot().uploads[ASSET].state]).toEqual([1, false, "sending"]);
    idle.controller.dispose();
  });

  it.each<readonly [name: string, outcome: RunOutcome]>([
    ["uploaded", { kind: "uploaded" }],
    ["refused as replaced", { kind: "refused", reason: "replaced", rejectReason: null, httpStatus: 409, done: [] }],
    ["a network stop", { kind: "stopped", why: "network", reason: "offline", retryAfterMs: null, done: [PART] }],
  ])("a run that ends its own way under a pause keeps that end: %s", async (_name, outcome) => {
    // The same upload and end, with no pause, for what the end shows.
    const plain = setUp();
    await plain.controller.start(JOB);
    await settle();
    plain.sends[0].end(outcome);
    await settle();
    const { controller, sends } = setUp();
    await controller.start(JOB);
    await settle();
    controller.pause(LESSON);
    sends[0].end(outcome);
    await settle();
    expect(controller.getSnapshot().uploads[ASSET]).toEqual(plain.controller.getSnapshot().uploads[ASSET]);
    controller.resume(LESSON);
    expect(sends).toHaveLength(1);
    plain.controller.dispose();
    controller.dispose();
  });

  it("an upload a save discards is no longer a pause's to carry on, whatever the DELETE answers", async () => {
    // Paused, then discarded: no resume while the DELETE is out, nor once it went through.
    const held = await pausedUpload({ answer: holdDeletes });
    const result = held.controller.discard(ASSET, LESSON);
    await settle();
    held.controller.resume(LESSON);
    expect(held.sends).toHaveLength(1);
    held.net.held[0](Response.json({ status: "deleting" }));
    await expect(result).resolves.toBe("discarded");
    await settle();
    held.controller.resume(LESSON);
    expect([held.controller.getSnapshot().uploads[ASSET].state, held.sends.length]).toEqual(["canceled", 1]);
    held.controller.dispose();

    // Paused, then a DELETE that fails: the upload stays a paused stop, and nothing carries it on.
    const failed = await pausedUpload({ answer: holdDeletes });
    const refused = failed.controller.discard(ASSET, LESSON);
    await settle();
    failed.net.held[0](Response.json({ error: "Something went wrong." }, { status: 500 }));
    await expect(refused).resolves.toBe("failed");
    failed.controller.resume(LESSON);
    expect([failed.controller.getSnapshot().uploads[ASSET].failure, failed.sends.length]).toEqual([PAUSED_STOP, 1]);
    failed.controller.dispose();

    // Paused, then discarded before the run ended: the canceled end is held, and a 200 shows canceled, never a paused stop.
    const early = setUp({ answer: holdDeletes });
    await early.controller.start(JOB);
    await settle();
    const states: string[] = [];
    early.controller.subscribe(() => states.push(early.controller.getSnapshot().uploads[ASSET].state));
    early.controller.pause(LESSON);
    const discarded = early.controller.discard(ASSET, LESSON);
    await settle();
    early.sends[0].end(ABORTED);
    await settle();
    expect(early.controller.getSnapshot().uploads[ASSET].state).toBe("sending");
    early.net.held[0](Response.json({ status: "deleting" }));
    await expect(discarded).resolves.toBe("discarded");
    await settle();
    expect([states.includes("stopped"), early.controller.getSnapshot().uploads[ASSET].state, early.sends.length]).toEqual([false, "canceled", 1]);
    early.controller.dispose();

    // The same, with a DELETE that fails: the held end settles as the canceled run it is, and nothing carries it on later.
    const lost = setUp({ answer: holdDeletes });
    await lost.controller.start(JOB);
    await settle();
    lost.controller.pause(LESSON);
    const unanswered = lost.controller.discard(ASSET, LESSON);
    await settle();
    lost.sends[0].end(ABORTED);
    await settle();
    lost.net.held[0](Response.json({ error: "Something went wrong." }, { status: 500 }));
    await expect(unanswered).resolves.toBe("failed");
    expect(lost.controller.getSnapshot().uploads[ASSET]).toMatchObject({ state: "canceled", failure: null, done: [PART] });
    lost.controller.resume(LESSON);
    expect([lost.sends.length, lost.controller.retry(ASSET)]).toEqual([1, false]);
    lost.controller.dispose();
  });

  it("a pause changes nothing while a Cancel's DELETE is out", async () => {
    const { controller, net, sends } = setUp({ answer: holdDeletes });
    await controller.start(JOB);
    await settle();
    const result = controller.discard(ASSET, LESSON);
    await settle();
    controller.pause(LESSON);
    expect(sends[0].hooks.signal.aborted).toBe(false);
    net.held[0](Response.json({ status: "deleting" }));
    await expect(result).resolves.toBe("discarded");
    await settle();
    expect([sends[0].hooks.signal.aborted, controller.getSnapshot().uploads[ASSET].state]).toEqual([true, "canceled"]);
    // The run's own end then changes nothing: it was never paused.
    sends[0].end(ABORTED);
    await settle();
    controller.resume(LESSON);
    expect([controller.getSnapshot().uploads[ASSET].state, sends.length]).toEqual(["canceled", 1]);
    controller.dispose();
  });

  it("a disposed controller pauses and resumes nothing", async () => {
    const { controller, sends } = await pausedUpload();
    controller.dispose();
    const snapshot = controller.getSnapshot();
    expect(() => {
      controller.pause(LESSON);
      controller.resume(LESSON);
    }).not.toThrow();
    expect([sends.length, controller.getSnapshot() === snapshot]).toEqual([1, true]);

    // A pause, then a dispose: the run's end changes nothing, and a resume starts nothing.
    const paused = setUp();
    await paused.controller.start(JOB);
    await settle();
    paused.controller.pause(LESSON);
    paused.controller.resume(LESSON);
    paused.controller.dispose();
    const before = paused.controller.getSnapshot();
    paused.sends[0].end(ABORTED);
    await settle();
    paused.controller.resume(LESSON);
    expect([paused.controller.getSnapshot() === before, paused.sends.length]).toEqual([true, 1]);
  });
});
