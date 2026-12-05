// The part uploader's app calls (plan task 3.1): callRoute's tries and the pause between them,
// split from part-uploader.ts to keep each file small. part-uploader.test.ts drives both through
// whole uploads; these tests reach what a whole upload can't: a run that has ended before a call
// or a pause starts, and an answer that comes back after the run ended.
import type { FetchFn } from "@/lib/media/upload-answers";
import { callRoute, pause } from "@/lib/media/upload-calls";
import { bareTimers, json, PARTS_URL, refused } from "./fixtures/part-uploader";

/** A fetch that writes down each call and answers with the next response the test gives it. */
function answering() {
  const calls: { readonly url: string; readonly init: RequestInit }[] = [];
  const answers: ((response: Response) => void)[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push({ url, init });
    // It ignores the signal, as a fetch whose answer was already on its way would.
    return new Promise<Response>((resolve) => answers.push(resolve));
  };
  return { fetchFn, calls, answer: (response: Response): void => answers.splice(0, 1).forEach((resolve) => resolve(response)) };
}

/** What a promise settled with, read without waiting: undefined while it is out. */
function resultOf<T>(promise: Promise<T>): () => T | undefined {
  let result: T | undefined;
  void promise.then((settled) => {
    result = settled;
  });
  return () => result;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(0);
});

afterEach(() => {
  jest.useRealTimers();
});

describe("upload-calls", () => {
  it("pause waits its time on the caller's timers, and ends at once on an abort", async () => {
    const run = new AbortController();
    const added = jest.spyOn(run.signal, "addEventListener");
    const removed = jest.spyOn(run.signal, "removeEventListener");
    const waited = resultOf(pause(bareTimers(), 500, run.signal).then(() => Date.now()));
    await jest.advanceTimersByTimeAsync(499);
    expect(waited()).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    // Its listener comes off the run's signal once the time has passed.
    expect([waited(), jest.getTimerCount()]).toEqual([500, 0]);
    expect(removed.mock.calls).toStrictEqual([["abort", added.mock.calls[0][1]]]);
    // An abort ends a pause at once, and its timer and its listener come off.
    const cut = resultOf(pause(bareTimers(), 500, run.signal).then(() => Date.now()));
    expect(jest.getTimerCount()).toBe(1);
    run.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect([cut(), jest.getTimerCount()]).toEqual([500, 0]);
    expect(removed.mock.calls).toStrictEqual(added.mock.calls);
    // A pause on a signal that has already aborted sets no timer at all.
    const late = resultOf(pause(bareTimers(), 500, run.signal).then(() => Date.now()));
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(0);
    expect(late()).toBe(500);
  });

  it("callRoute sends nothing once the run has ended, and stops between tries when it ends", async () => {
    const ended = new AbortController();
    ended.abort();
    const early = answering();
    const before = resultOf(callRoute({ fetchFn: early.fetchFn, timers: bareTimers(), random: () => 0, signal: ended.signal }, PARTS_URL, "{}"));
    await jest.advanceTimersByTimeAsync(0);
    expect([before(), early.calls]).toEqual([{ kind: "ended" }, []]);
    // A 503, then the run ends during the pause: no second try, and no timer left.
    const run = new AbortController();
    const between = answering();
    const result = resultOf(callRoute({ fetchFn: between.fetchFn, timers: bareTimers(), random: () => 0, signal: run.signal }, PARTS_URL, "{}"));
    between.answer(refused(503));
    await jest.advanceTimersByTimeAsync(250);
    expect([result(), between.calls.length, jest.getTimerCount()]).toEqual([undefined, 1, 1]);
    run.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect([result(), between.calls.length, jest.getTimerCount()]).toEqual([{ kind: "ended" }, 1, 0]);
  });

  it("callRoute drops an answer that comes back after the run ended", async () => {
    const run = new AbortController();
    const late = answering();
    const result = resultOf(callRoute({ fetchFn: late.fetchFn, timers: bareTimers(), random: () => 0, signal: run.signal }, PARTS_URL, "{}"));
    run.abort();
    // The call's own signal aborted with the run's, but this fetch answers anyway. Until it has,
    // the call stays out, so the run can't end while a request is still running.
    expect(late.calls[0].init.signal?.aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(0);
    expect(result()).toBeUndefined();
    late.answer(json(200, { parts: [] }));
    await jest.advanceTimersByTimeAsync(0);
    expect([result(), late.calls.length, jest.getTimerCount()]).toEqual([{ kind: "ended" }, 1, 0]);
  });
});
