// uploadParts' unreported parts (plan task 3.2e-F1): a stop or an abort hands back, beside done, the parts S3
// holds that no call reported, so a Retry or a paused upload's resume reports them rather than sending them
// again. The harness, the stand-ins and the timing rules are part-uploader.test.ts's (fixtures/part-uploader-run.ts).
import { MAX_ATTEMPTS, uploadParts } from "@/lib/media/part-uploader";
import { type PartRecord } from "@/lib/media/parts";
import { isRefusalOf } from "./fixtures/errors";
import { FAILED, fakeLocks, json, refused, stored } from "./fixtures/part-uploader";
import {
  PART, COMPLETED, settle, advance, doneAt, reportOf, storedPut, storedBy, heldAt, stopped, listsOf, type Turn,
  inTurn, type Options, inputs, start, rejectionOf, numbersOf, range,
} from "./fixtures/part-uploader-run";

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("uploadParts' unreported parts (3.2e-F1)", () => {
  it("(a) Complete keeps failing", async () => {
    // A 2-part upload: S3 answers 200 for both PUTs, and complete fails on the network every try.
    const run = start({ parts: 2, onComplete: () => "network" });
    await advance(30_500);
    const held = storedBy(run.transport);
    expect(run.outcome()).toEqual(stopped("offline", { unreported: held }));
    expect(run.router.of("complete").map((call) => numbersOf(call, "reports"))).toEqual(Array.from({ length: MAX_ATTEMPTS }, () => [1, 2]));
    // A new run from that done and unreported sends no PUT and no parts call: the bar starts full, and complete
    // carries both reports.
    const retry = start({ parts: 2, ...listsOf(run.outcome()) });
    await settle();
    expect(retry.outcome()).toEqual(COMPLETED);
    const full = { uploadedBytes: 2 * PART, confirmedBytes: 2 * PART, sizeBytes: 2 * PART };
    expect([retry.transport.puts, retry.router.of("parts"), retry.events[0]]).toEqual([[], [], full]);
    expect(retry.router.of("complete").map((call) => call.body)).toEqual([{ reports: held }]);
  });

  it("(b) Stopped in the middle", async () => {
    // A 10-part upload whose part 10 fails on the network every try: the run stops as offline once S3 holds the
    // other nine, of which the second parts call reported only those stored before it went.
    const run = start({ parts: 10, respond: (put) => (put.partNumber === 10 ? FAILED : stored(put)) });
    await advance(30_500);
    const { done, unreported } = listsOf(run.outcome());
    expect(run.outcome()).toEqual(stopped("offline", { done, unreported }));
    // done is what that call reported, and unreported every other part S3 holds: none lost, none in both.
    expect([done.map((part) => part.partNumber), unreported.length > 0]).toEqual([numbersOf(run.router.of("parts")[1], "reports"), true]);
    const held = storedBy(run.transport);
    expect([held.length, [...done, ...unreported].sort((a, b) => a.partNumber - b.partNumber)]).toEqual([9, held]);
    // A Retry from there sends only part 10, and its first call reports the parts S3 holds that no call reported.
    const retry = start({ parts: 10, done, unreported });
    await settle();
    expect([retry.outcome(), retry.transport.puts.map((put) => put.partNumber)]).toEqual([COMPLETED, [10]]);
    expect(retry.router.of("parts").map((call) => call.body)).toEqual([{ reports: unreported, want: [10] }]);
  });

  it("(c) A failed parts call", async () => {
    // A 10-part upload whose second parts call, the first to carry reports, fails once S3 holds parts 1 to 8:
    // refused as signed out, with a 200 that isn't the signed parts, or on the network every try. The first two
    // are held until the PUTs still out have settled. Its reports land in unreported, not lost.
    const failing: ReadonlyArray<readonly [Response | null, number, string, number | null]> = [
      [refused(401), 0, "signed_out", 401], [json(200, { parts: [] }), 0, "unexpected", 200], [null, 30_500, "offline", null],
    ];
    for (const [answer, ms, reason, httpStatus] of failing) {
      const network = Array.from({ length: MAX_ATTEMPTS }, (): Turn => "network");
      const run = start({ parts: 10, onParts: answer === null ? inTurn("route", ...network) : inTurn("route", "hold") });
      await settle();
      if (answer !== null) run.router.of("parts")[1].answer(answer);
      await advance(ms);
      const held = storedBy(run.transport);
      expect([held.map((part) => part.partNumber), numbersOf(run.router.of("parts")[1], "reports").length > 0]).toEqual([range(1, 8), true]);
      expect(run.outcome()).toEqual(stopped(reason, { httpStatus, unreported: held }));
      // A new run from there sends only parts 9 and 10, and its first call reports the eight.
      const retry = start({ parts: 10, ...listsOf(run.outcome()) });
      await settle();
      expect([retry.outcome(), retry.transport.puts.map((put) => put.partNumber), numbersOf(retry.router.of("parts")[0], "reports")])
        .toEqual([COMPLETED, [9, 10], range(1, 8)]);
    }
  });

  it("(d) Bad input", async () => {
    // Checked as done is: an array of parts on the plan, at their planned sizes, listed once, with bare ETags. A list
    // that isn't an array gets its own whole message, which says what the list holds.
    const notArray = "upload.unreported must be an array of the parts S3 holds that no call reported";
    const rows: ReadonlyArray<readonly [unknown, string]> = [
      [{}, notArray], [null, notArray], [[heldAt(3)], "upload.unreported[0]"],
      [[{ ...heldAt(1), partNumber: 1.5 }], "upload.unreported[0]"], [[{ ...heldAt(1), partNumber: "1" }], "upload.unreported[0]"],
      [[heldAt(1, PART - 1)], "upload.unreported[0]"], [[null], "upload.unreported[0]"], [[heldAt(2), heldAt(2)], "upload.unreported[1]"],
      [[{ ...heldAt(1), etag: '"held-1"' }], "upload.unreported[0].etag"], [[{ ...heldAt(1), etag: "held 1" }], "upload.unreported[0].etag"],
      [[{ ...heldAt(1), etag: null }], "upload.unreported[0].etag"],
    ];
    for (const [unreported, field] of rows) {
      const pieces = inputs({ parts: 2 });
      const upload = { ...pieces.upload, unreported: unreported as readonly PartRecord[] };
      const error = await rejectionOf(uploadParts({ upload, routes: pieces.routes, env: pieces.env, signal: pieces.caller.signal }));
      const fits = field === notArray ? error instanceof TypeError && error.message === notArray : isRefusalOf(error, field);
      expect([field, fits]).toEqual([field, true]);
      expect([pieces.locks?.requests, pieces.router.calls, pieces.transport.puts, pieces.blob.slices]).toEqual([[], [], [], []]);
    }
    // A part in both lists counts as done, whatever its ETag: it isn't reported again. The other is reported by the
    // first call, and no PUT sends either.
    const both = start({ parts: 3, done: [doneAt(1)], unreported: [heldAt(3), { ...heldAt(1), etag: "other-1" }] });
    await settle();
    expect([both.outcome(), both.transport.puts.map((put) => put.partNumber)]).toEqual([COMPLETED, [2]]);
    expect(both.router.calls.map((call) => [call.route, call.body])).toEqual([
      ["parts", { reports: [heldAt(3)], want: [2] }], ["complete", { reports: both.transport.puts.map(reportOf) }],
    ]);
    // A run that ends before it starts hands both back as checked, each sorted: aborted before the lock, and stopped
    // by a lock request that fails.
    const given: Options = { parts: 3, done: [doneAt(1)], unreported: [heldAt(3), heldAt(1), heldAt(2)] };
    const early = start({ ...given, abortFirst: true });
    await settle();
    expect(early.outcome()).toEqual({ kind: "aborted", done: [doneAt(1)], unreported: [heldAt(2), heldAt(3)] });
    const failingLock = start({ ...given, locks: fakeLocks("failing") });
    await settle();
    expect(failingLock.outcome()).toEqual(stopped("unexpected", { done: [doneAt(1)], unreported: [heldAt(2), heldAt(3)] }));
  });

  it("(e) Abort", async () => {
    // Cancel, or a pause through the switch question, aborts the run while part 3's PUT is out: S3 holds parts 1
    // and 2, which no call has reported, and the aborted run hands them back.
    const run = start({ parts: 3, respond: (put) => (put.partNumber === 3 ? "hold" : stored(put)) });
    await settle();
    run.caller.abort();
    await settle();
    const held = storedBy(run.transport);
    expect([held.map((part) => part.partNumber), run.outcome()]).toEqual([[1, 2], { kind: "aborted", done: [], unreported: held }]);
    // The paused resume sends only part 3, and its first call reports the two.
    const resumed = start({ parts: 3, ...listsOf(run.outcome()) });
    await settle();
    expect([resumed.outcome(), resumed.transport.puts.map((put) => put.partNumber)]).toEqual([COMPLETED, [3]]);
    expect(resumed.router.of("parts").map((call) => call.body)).toEqual([{ reports: held, want: [3] }]);
    // Aborted again while that first call is out, a resumed run hands back the parts it was given.
    const again = start({ parts: 3, ...listsOf(run.outcome()), onParts: () => "hold" });
    await settle();
    again.caller.abort();
    await settle();
    expect([again.outcome(), again.transport.puts]).toEqual([{ kind: "aborted", done: [], unreported: held }, []]);
    // Aborted after a parts call recorded some: the server holds parts 12 and 11, given in that order, and the second
    // call reports the parts S3 stored before it went and answers 200. Part 7's first PUT fails, so S3 stores it after
    // 8 and 9, and the abort comes while part 10's PUT is out. Each list comes back sorted, with no part in both.
    const recorded = start({
      parts: 12, done: [doneAt(12), doneAt(11)],
      respond: (put) => (put.partNumber === 10 ? "hold" : put.partNumber === 7 && put.attempt === 1 ? FAILED : stored(put)),
    });
    await advance(500);
    recorded.caller.abort();
    await settle();
    const reported = (recorded.router.of("parts")[1].body as { readonly reports: readonly PartRecord[] }).reports;
    const numbers = new Set(reported.map((part) => part.partNumber));
    const storeOrder = recorded.transport.puts.filter(storedPut).map((put) => put.partNumber);
    expect([storeOrder, reported.length > 0]).toEqual([[1, 2, 3, 4, 5, 6, 8, 9, 7], true]);
    const unreported = storedBy(recorded.transport).filter((part) => !numbers.has(part.partNumber));
    expect(recorded.outcome()).toEqual({ kind: "aborted", done: [...reported, doneAt(11), doneAt(12)], unreported });
  });

  it("a stale unreported list only makes the next call fail as it does today, with no PUT", async () => {
    // The server replaced or cancelled the upload after the stop. The next run's first call carries the list: a
    // parts call while a part is left to send, complete when none is. Either is refused as a first call with no
    // list is ("refusals stop at once" above), and nothing goes to S3.
    const ends: ReadonlyArray<readonly [() => Response, string, number]> = [
      [() => refused(409, "replaced"), "replaced", 409], [() => refused(409, "upload_gone"), "upload_gone", 409], [() => refused(404), "not_found", 404],
    ];
    for (const [answer, reason, httpStatus] of ends) {
      const left = start({ parts: 2, unreported: [heldAt(1)], onParts: answer });
      await settle();
      expect(left.outcome()).toEqual(stopped(reason, { httpStatus, unreported: [heldAt(1)] }));
      expect([left.transport.puts, left.router.calls.map((call) => [call.route, call.body])]).toEqual([[], [["parts", { reports: [heldAt(1)], want: [2] }]]]);
      const none = start({ parts: 2, unreported: [heldAt(1), heldAt(2)], onComplete: answer });
      await settle();
      expect(none.outcome()).toEqual(stopped(reason, { httpStatus, unreported: [heldAt(1), heldAt(2)] }));
      expect([none.transport.puts, none.router.calls.map((call) => [call.route, call.body])]).toEqual([[], [["complete", { reports: [heldAt(1), heldAt(2)] }]]]);
    }
  });
});
