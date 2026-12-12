// uploadParts (plan task 3.1): the one uploader the Upload tab (3.2a) and the recorder (3.3) will
// share. It sends an upload's parts to S3 three at a time, retries each on its own, asks the parts
// route for URLs and reports what S3 stored, completes the upload, and holds a Web Lock per asset
// while it runs. These tests run it on Jest's fake timers, as playback-session.test.ts:438-444
// does, against the stand-ins in fixtures/part-uploader.ts: the tab's locks, S3's PUTs, the app's
// two routes and a blob that holds no bytes. Each run starts at time 0, and random() is 0 unless a
// test gives its own, so every pause is the shortest one: 500, 1000, 2000, 4000, 8000, then 15 000 ms.
import {
  CALL_LIMIT_MS, MAX_ATTEMPTS, MAX_RATE_WAIT_MS, PARTS_IN_FLIGHT, REPORTS_PER_CALL, STALL_MS, URL_FRESH_MS,
  URLS_PER_CALL, retryDelayMs, uploadParts, type FetchFn, type PartUpload, type UploadLocks, type UploadProgress,
  type UploadRoutes, type UploadRun, type UploadTimers,
} from "@/lib/media/part-uploader";
import { partPlan, type PartRecord } from "@/lib/media/parts";
import { UUID_RULE } from "@/lib/media/rules";
import { isRefusalOf, thrownBy } from "./fixtures/errors";
import {
  COMPLETE_URL, FAILED, PARTS_URL, afterTicks, answered, brokenBody, fakeBlob, fakeLocks, json, randomInTurn, refused,
  stalledBody, stored, type RouteCall, type RouteHandler, type Transport,
} from "./fixtures/part-uploader";
import { ASSET, MIB } from "./fixtures/uploads";
import {
  PART, COMPLETED, settle, advance, doneAt, reportOf, storedOn, storedBy, heldAt, stopped, listsOf, tooMany, inTurn,
  answerOpen, resultOf, type Options, inputs, start, rejectionOf, isIllegal, numbersOf, range,
} from "./fixtures/part-uploader-run";

/** R2's trim of the mock's take (recorder-trim.html:396), as the recorder sends it beside complete's reports (the TK design's T11). */
const TRIM = Object.freeze({ startMs: 4000, endMs: 751_000 });
/** Why completeFields the uploader can't send are refused. */
const FIELDS_RULE = "completeFields must be a plain object without reports";

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("uploadParts", () => {
  it("bad arguments are refused before any lock or request", async () => {
    const two = 2 * PART;
    const planned = (sizeBytes: number, partSize: number, maxParts: number): string =>
      (thrownBy(() => partPlan(sizeBytes, { partSize, maxParts, maxBytes: sizeBytes })) as Error).message;
    // Each row: what changes in a good two-part upload or its routes, and the field the error names.
    const rows: ReadonlyArray<readonly [Partial<PartUpload>, Partial<UploadRoutes>, string, "exactly" | "names"]> = [
      [{ assetId: "x" }, {}, `upload.assetId ${UUID_RULE}`, "exactly"],
      [{ assetId: ASSET.toUpperCase() }, {}, `upload.assetId ${UUID_RULE}`, "exactly"],
      [{ blob: fakeBlob(two - 1) }, {}, "upload.blob", "names"],
      [{ blob: { size: two } as unknown as Blob }, {}, "upload.blob", "names"],
      [{ blob: null as unknown as Blob }, {}, "upload.blob", "names"],
      [{ partSize: 4 * MIB }, {}, planned(two, 4 * MIB, 10_000), "exactly"],
      [{ maxParts: 1 }, {}, planned(two, PART, 1), "exactly"],
      [{ sizeBytes: 0, blob: fakeBlob(0) }, {}, planned(0, PART, 10_000), "exactly"],
      [{ done: {} as unknown as PartRecord[] }, {}, "upload.done must be an array of the parts the server has recorded", "exactly"],
      [{ done: [doneAt(3)] }, {}, "upload.done[0]", "names"],
      [{ done: [{ ...doneAt(1), partNumber: 1.5 }] }, {}, "upload.done[0]", "names"],
      [{ done: [{ ...doneAt(1), partNumber: "1" as unknown as number }] }, {}, "upload.done[0]", "names"],
      [{ done: [doneAt(1, PART - 1)] }, {}, "upload.done[0]", "names"],
      [{ done: [null as unknown as PartRecord] }, {}, "upload.done[0]", "names"],
      [{ done: [doneAt(2), doneAt(2)] }, {}, "upload.done[1]", "names"],
      [{ done: [{ ...doneAt(1), etag: '"done-1"' }] }, {}, "upload.done[0].etag", "names"],
      [{ done: [{ ...doneAt(1), etag: "done 1" }] }, {}, "upload.done[0].etag", "names"],
      [{ done: [{ ...doneAt(1), etag: null as unknown as string }] }, {}, "upload.done[0].etag", "names"],
      [{}, { partsUrl: () => 7 as unknown as string }, "routes.partsUrl", "names"],
      [{}, { completeUrl: undefined as unknown as UploadRoutes["completeUrl"] }, "routes.completeUrl", "names"],
    ];
    for (const [change, routeChange, message, how] of rows) {
      const pieces = inputs({ parts: 2 });
      const run = { upload: { ...pieces.upload, ...change }, routes: { ...pieces.routes, ...routeChange }, env: pieces.env, signal: pieces.caller.signal };
      const error = await rejectionOf(uploadParts(run));
      const fits = how === "exactly" ? error instanceof TypeError && error.message === message : isRefusalOf(error, message);
      expect([message, fits]).toEqual([message, true]);
      expect([pieces.locks?.requests, pieces.router.calls, pieces.transport.puts, pieces.blob.slices]).toEqual([[], [], [], []]);
    }
  });

  it("completeFields that aren't a plain object without reports are refused before any lock or request (the TK design's T11)", async () => {
    class Fields {
      readonly trim = TRIM;
    }
    const rows: ReadonlyArray<readonly [label: string, completeFields: unknown]> = [
      ["null", null], ["an array", [TRIM]], ["a string", "trim"], ["a number", 7], ["a function", () => TRIM],
      ["a class's object", new Fields()], ["a map", new Map([["trim", TRIM]])], ["a date", new Date(0)],
      // The uploader sends the reports itself, last, so a field of that name could only be a caller's mistake.
      ["reports beside the fields", { trim: TRIM, reports: [] }], ["reports alone", { reports: [] }],
      ["reports with no value", { reports: undefined }],
    ];
    for (const [label, completeFields] of rows) {
      const pieces = inputs({ parts: 2 });
      const run = { upload: pieces.upload, routes: pieces.routes, env: pieces.env, signal: pieces.caller.signal, completeFields };
      const error = await rejectionOf(uploadParts(run as UploadRun<unknown>));
      expect([label, error instanceof TypeError && error.message === FIELDS_RULE]).toEqual([label, true]);
      expect([label, pieces.locks?.requests, pieces.router.calls, pieces.transport.puts, pieces.blob.slices]).toEqual([label, [], [], [], []]);
    }
    // An object with no prototype is a plain object too, and left out or undefined is none: each runs.
    const bare: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    bare.trim = TRIM;
    for (const completeFields of [bare, undefined]) {
      const pieces = inputs({ parts: 1 });
      const outcome = resultOf(uploadParts({ upload: pieces.upload, routes: pieces.routes, env: pieces.env, signal: pieces.caller.signal, completeFields }));
      await settle();
      expect(outcome()).toEqual(COMPLETED);
    }
  });

  it("the blob is cut per the plan, with slice called on the blob", async () => {
    const run = start({ parts: 3, lastPart: 2 * MIB });
    await settle();
    expect(run.outcome()).toEqual(COMPLETED);
    // Two arguments each, start and end, and no type, so the PUT carries no Content-Type.
    expect(run.blob.slices.map(({ args }) => args)).toEqual([[0, PART], [PART, 2 * PART], [2 * PART, 2 * PART + 2 * MIB]]);
    // Each PUT sends the very piece its slice returned, to its own part's URL.
    expect(run.transport.puts.map((put) => [put.partNumber, put.body === run.blob.slices[put.partNumber - 1].piece]))
      .toEqual([[1, true], [2, true], [3, true]]);
  });

  it("3 in flight, lowest first", async () => {
    const run = start({ parts: 10, respond: () => "hold" });
    const started = (): readonly number[] => run.transport.puts.map((put) => put.partNumber);
    await settle();
    expect([PARTS_IN_FLIGHT, started()]).toEqual([3, [1, 2, 3]]);
    const [one, two, three] = run.transport.puts;
    two.settle(stored(two));
    await settle();
    expect(started()).toEqual([1, 2, 3, 4]);
    expect(run.transport.open().map((put) => put.partNumber)).toEqual([1, 3, 4]);
    three.settle(stored(three));
    one.settle(stored(one));
    await settle();
    expect(started()).toEqual([1, 2, 3, 4, 5, 6]);
    await answerOpen(run.transport);
    expect(run.outcome()).toEqual(COMPLETED);
    expect([started(), run.transport.maxInFlight()]).toEqual([range(1, 10), 3]);
  });

  it("done parts are skipped, and all done goes straight to complete", async () => {
    const run = start({ parts: 4, done: [doneAt(3), doneAt(1)] });
    await settle();
    expect(run.outcome()).toEqual(COMPLETED);
    expect(run.transport.puts.map((put) => put.partNumber)).toEqual([2, 4]);
    expect(run.router.of("parts").map((call) => call.body)).toEqual([{ reports: [], want: [2, 4] }]);
    // The server has the done parts already, so complete reports only the two sent now.
    expect(run.router.of("complete").map((call) => call.body)).toEqual([{ reports: run.transport.puts.map(reportOf) }]);
    const finished = start({ parts: 2, done: [doneAt(1), doneAt(2)] });
    await settle();
    expect(finished.outcome()).toEqual(COMPLETED);
    expect([finished.transport.puts, finished.blob.slices]).toEqual([[], []]);
    expect(finished.router.calls.map((call) => [call.route, call.body])).toEqual([["complete", { reports: [] }]]);
  });

  it("the route's shape: want as part numbers, at most 8", async () => {
    const run = start({ parts: 20 });
    await settle();
    expect(run.outcome()).toEqual(COMPLETED);
    const calls = run.router.of("parts");
    expect(calls[0].init.body).toBe(JSON.stringify({ reports: [], want: range(1, 8) }));
    expect(URLS_PER_CALL).toBe(8);
    expect(calls.every((call) => numbersOf(call, "want").length <= 8)).toBe(true);
    expect(calls.flatMap((call) => (call.body as { readonly want: readonly unknown[] }).want).every((n) => Number.isSafeInteger(n))).toBe(true);
    // Each part is asked for once, in order: no URL goes to waste.
    expect(calls.flatMap((call) => numbersOf(call, "want"))).toEqual(range(1, 20));
  });

  it("never more than 16 reports, and the drain before complete", async () => {
    // Parts 1 to 3 each get three 403s, so each of their three new-URL calls adds 5 more URLs to the
    // stock. With every URL on hand, the 23 parts are then stored with no call between them.
    const run = start({ parts: 23, respond: (put) => (put.partNumber <= 3 && put.attempt <= 3 ? answered(403, null) : stored(put)) });
    await advance(3500);
    expect(run.outcome()).toEqual(COMPLETED);
    expect(REPORTS_PER_CALL).toBe(16);
    expect(run.router.of("parts").map((call) => [call.at, numbersOf(call, "reports"), numbersOf(call, "want")])).toEqual([
      [0, [], range(1, 8)],
      [500, [], [1, 2, 3, ...range(9, 13)]],
      [1500, [], [1, 2, 3, ...range(14, 18)]],
      [3500, [], [1, 2, 3, ...range(19, 23)]],
      // The drain: 16 reports, lowest first, with no part asked for.
      [3500, range(1, 16), []],
    ]);
    expect(run.router.of("complete").map((call) => numbersOf(call, "reports"))).toEqual([range(17, 23)]);
    // A refused drain stops the run there: complete never goes, and its 16 reports never join done.
    const refusedDrain = start({
      parts: 23,
      respond: (put) => (put.partNumber <= 3 && put.attempt <= 3 ? answered(403, null) : stored(put)),
      onParts: inTurn("route", "route", "route", "route", refused(401)),
    });
    await advance(3500);
    // S3 holds all 23, and no call recorded a report, so every part is unreported: none would be sent again.
    const held = storedBy(refusedDrain.transport);
    expect([held.map((part) => part.partNumber), refusedDrain.outcome()]).toEqual([range(1, 23), stopped("signed_out", { httpStatus: 401, unreported: held })]);
    const drainCalls = refusedDrain.router.of("parts");
    expect([drainCalls.length, numbersOf(drainCalls[4], "reports"), refusedDrain.router.of("complete")]).toEqual([5, range(1, 16), []]);
    // A Retry from there sends nothing, and the 23 take two calls: 16 in the drain, then the other 7 in complete.
    const retry = start({ parts: 23, ...listsOf(refusedDrain.outcome()) });
    await settle();
    expect([retry.outcome(), retry.transport.puts, retry.router.calls.map((call) => [call.route, numbersOf(call, "reports")])])
      .toEqual([COMPLETED, [], [["parts", range(1, 16)], ["complete", range(17, 23)]]]);
  });

  it("complete only after every part, with the pending reports", async () => {
    // Part 1 is held, so S3 stores parts 2, 3 and 4 first. Complete lists its reports lowest first all the same.
    const run = start({ parts: 4, respond: (put) => (put.partNumber === 1 ? "hold" : stored(put)) });
    await settle();
    expect(run.router.of("complete")).toEqual([]);
    const [one] = run.transport.open();
    expect([one.partNumber, run.transport.puts.length]).toEqual([1, 4]);
    one.settle(stored(one));
    await settle();
    expect(run.outcome()).toEqual(COMPLETED);
    expect(run.router.of("parts").map((call) => call.body)).toEqual([{ reports: [], want: [1, 2, 3, 4] }]);
    expect(run.router.of("complete").map((call) => call.init.body)).toEqual([JSON.stringify({ reports: run.transport.puts.map(reportOf) })]);
  });

  it("a fresh URL after a 403, and after a 400", async () => {
    for (const status of [403, 400]) {
      const run = start({ respond: (put) => (put.attempt === 1 ? answered(status, null) : stored(put)) });
      await settle();
      // The URL S3 refused is never tried again: the part waits out its pause, then asks the route.
      await advance(499);
      expect([run.transport.puts.length, run.router.of("parts").length]).toEqual([1, 1]);
      await advance(1);
      expect(run.outcome()).toEqual(COMPLETED);
      expect(run.router.of("parts").map((call) => [call.at, call.body])).toEqual([[0, { reports: [], want: [1] }], [500, { reports: [], want: [1] }]]);
      expect(run.transport.puts.map((put) => [put.startedAt, put.sig])).toEqual([[0, 1], [500, 2]]);
    }
  });

  it("a 404 asks the route, and 409 replaced stops", async () => {
    const run = start({ respond: () => answered(404, null), onParts: inTurn("route", refused(409, "replaced")) });
    await advance(500);
    expect(run.outcome()).toEqual(stopped("replaced", { httpStatus: 409 }));
    expect(run.router.calls.map((call) => [call.route, call.at])).toEqual([["parts", 0], ["parts", 500]]);
    expect(run.transport.puts.length).toBe(1);
  });

  it("backoff, then offline after 7", async () => {
    const run = start({ respond: () => FAILED });
    await advance(30_499);
    expect(run.transport.puts.length).toBe(6);
    await advance(1);
    expect(run.outcome()).toEqual(stopped("offline"));
    expect(MAX_ATTEMPTS).toBe(7);
    expect(run.transport.puts.map((put) => put.startedAt)).toEqual([0, 500, 1500, 3500, 7500, 15_500, 30_500]);
    // While its URL is fresh, a part that failed on the network goes again on the same URL.
    expect([run.transport.puts.every((put) => put.sig === 1), run.router.of("parts").length]).toEqual([true, 1]);
    expect(jest.getTimerCount()).toBe(0);
    // Each pause draws its own random(): with 1, 0, 1 and so on, the waits are 1000, 1000, 4000,
    // 4000, 16 000 and 15 000 ms.
    const drawn = start({ respond: () => FAILED, random: randomInTurn(1, 0) });
    await advance(41_000);
    expect([drawn.outcome(), drawn.transport.puts.map((put) => put.startedAt)]).toEqual([stopped("offline"), [0, 1000, 2000, 6000, 10_000, 26_000, 41_000]]);
  });

  it("the retryDelayMs table", () => {
    // Equal jitter: d = min(30 000, 1000 x 2^(n-1)), and the wait is ceil(d/2 + random x d/2).
    expect([1, 2, 3, 4, 5, 6, 7, 30].map((n) => retryDelayMs(n, 0))).toEqual([500, 1000, 2000, 4000, 8000, 15_000, 15_000, 15_000]);
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => retryDelayMs(n, 1))).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
    expect([retryDelayMs(1, 0.5), retryDelayMs(3, 0.999), retryDelayMs(6, 0.25), retryDelayMs(1, 0.0001), retryDelayMs(1100, 0.5)])
      .toEqual([750, 3998, 18_750, 501, 22_500]);
    const bad: readonly (readonly [number, number])[] = [[0, 0], [-1, 0], [1.5, 0], [Number.NaN, 0], [1, -0.1], [1, 1.1], [1, Number.NaN]];
    expect(bad.map(([n, random]) => thrownBy(() => retryDelayMs(n, random)) instanceof TypeError)).toEqual(bad.map(() => true));
  });

  it("storage_refused, both after retries and at once", async () => {
    // Every status putAnswerOf calls retry, the last a 503: the same URL each time, then the end.
    const statuses = [500, 502, 503, 504, 408, 429, 503];
    const run = start({ respond: (put) => answered(statuses[put.attempt - 1], null) });
    await advance(30_500);
    expect(run.outcome()).toEqual(stopped("storage_refused", { httpStatus: 503 }));
    expect([run.transport.puts.length, run.transport.puts.every((put) => put.sig === 1)]).toEqual([7, true]);
    for (const status of [401, 405, 409, 411, 412, 501]) {
      const refusedRun = start({ respond: () => answered(status, null) });
      await settle();
      expect(refusedRun.outcome()).toEqual(stopped("storage_refused", { httpStatus: status }));
      expect(refusedRun.transport.puts.length).toBe(1);
    }
    // Once a refusal has stopped the run, no PUT starts, however the answers fall: part 1's 200 and part 2's 401
    // come 0 to 6 microtasks apart while part 1's lane takes part 4. A PUT started after the stop would stay open.
    const races: unknown[] = [];
    for (let ticks = 0; ticks <= 6; ticks += 1) {
      const race = start({ parts: 4, respond: () => "hold" });
      await settle();
      const [one, two] = race.transport.puts;
      one.settle(stored(one));
      afterTicks(ticks, () => two.settle(answered(401, null)));
      await settle();
      races.push([ticks, race.outcome(), race.transport.open().map((put) => put.partNumber), jest.getTimerCount()]);
    }
    // Part 1's 200 lands first each time, so S3 holds it, and no call has reported it.
    const refusal = stopped("storage_refused", { httpStatus: 401, unreported: [storedOn(1, 1)] });
    expect(races).toEqual(range(0, 6).map((ticks) => [ticks, refusal, [], 0]));
  });

  it("etag_missing", async () => {
    for (const etag of [null, "", 'W/"etag-1"', '"etag 1"']) {
      const run = start({ respond: () => answered(200, etag) });
      await settle();
      expect(run.outcome()).toEqual(stopped("etag_missing", { httpStatus: 200 }));
      expect([run.transport.puts.length, run.router.of("complete").length]).toEqual([1, 0]);
    }
    // A transport that fails in a way it promised not to stops the run too, with nothing retried.
    const broken = start({ respond: () => { throw new Error("The transport broke."); } });
    await settle();
    expect(broken.outcome()).toEqual(stopped("unexpected"));
    expect(broken.transport.puts.length).toBe(1);
  });

  it("the stall at 30 s, reset by progress, with no overlap", async () => {
    const run = start({ respond: (put) => (put.attempt === 1 ? "hold" : stored(put)), holdAborts: true });
    await settle();
    const [first] = run.transport.puts;
    await advance(STALL_MS - 1);
    expect(first.signal.aborted).toBe(false);
    first.progress(1_000_000);
    await advance(STALL_MS - 1);
    expect(first.signal.aborted).toBe(false);
    await advance(1);
    expect([STALL_MS, first.signal.aborted]).toEqual([30_000, true]);
    // The aborted PUT hasn't settled, so no second PUT of the part starts, however long it takes.
    await advance(60_000);
    expect(run.transport.puts.length).toBe(1);
    run.transport.releaseAborts();
    await settle();
    // A stall counts as a network failure: its pause, then the same URL while that is fresh.
    await advance(499);
    expect(run.transport.puts.length).toBe(1);
    await advance(1);
    expect(run.outcome()).toEqual(COMPLETED);
    expect(run.transport.puts.map((put) => [put.startedAt, put.sig])).toEqual([[0, 1], [120_499, 1]]);
    expect(run.transport.maxInFlightOfOnePart()).toBe(1);
    // A PUT that never sends a byte is cut off STALL_MS after it starts.
    const silent = start({ respond: (put) => (put.attempt === 1 ? "hold" : stored(put)) });
    await settle();
    await advance(STALL_MS - 1);
    expect(silent.transport.puts[0].signal.aborted).toBe(false);
    await advance(1);
    expect(silent.transport.puts[0].signal.aborted).toBe(true);
    await advance(500);
    expect([silent.outcome(), silent.transport.puts.map((put) => [put.startedAt, put.sig])]).toEqual([COMPLETED, [[0, 1], [30_500, 1]]]);
  });

  it("re-signing after 10 minutes", async () => {
    // Parts 1 to 3 are held until the test answers them, sending bytes every 20 s so no stall cuts them.
    const keepSending = async (transport: Transport, ms: number): Promise<void> => {
      for (let left = ms; left > 0; left -= 20_000) {
        transport.open().forEach((put) => put.progress(1));
        await advance(Math.min(20_000, left));
      }
    };
    expect(URL_FRESH_MS).toBe(600_000);
    // A URL's age goes by env.now alone. The last two rows pass a clock of the caller's own, a second
    // ahead of the global one and running twice as fast, so there a URL is too old after 5 minutes.
    const fast = (): number => 1000 + 2 * Date.now();
    const rows = [[undefined, URL_FRESH_MS - 1, false], [undefined, URL_FRESH_MS, true], [fast, URL_FRESH_MS / 2 - 1, false], [fast, URL_FRESH_MS / 2, true]] as const;
    for (const [now, heldMs, signedAgain] of rows) {
      const run = start({ parts: 4, now, respond: (put) => (put.partNumber <= 3 ? "hold" : stored(put)) });
      await settle();
      await keepSending(run.transport, heldMs);
      run.transport.open().forEach((put) => put.settle(stored(put)));
      await settle();
      expect([heldMs, run.outcome()]).toEqual([heldMs, COMPLETED]);
      const four = run.transport.puts[3];
      const calls = run.router.of("parts");
      // Part 4's URL came with the first call. It is used up to the last millisecond before it turns
      // 10 minutes old, and from then on the part asks for a new one.
      expect([four.partNumber, four.startedAt, four.sig, calls.length]).toEqual(signedAgain ? [4, heldMs, 5, 2] : [4, heldMs, 4, 1]);
      if (signedAgain) expect([calls[1].at, numbersOf(calls[1], "want")]).toEqual([heldMs, [4]]);
    }
    // A part whose PUT is still out isn't asked for, even once its URL is too old to start a PUT
    // with. Part 1 is held for over 10 minutes; part 2's 403 at 10 minutes sends the next call.
    const slow = start({ parts: 3, respond: (put) => (put.partNumber === 3 || put.attempt === 2 ? stored(put) : "hold") });
    await settle();
    await keepSending(slow.transport, URL_FRESH_MS);
    const [one, two] = slow.transport.open();
    two.settle(answered(403, null));
    await settle();
    await advance(500);
    expect(slow.router.of("parts").map((call) => [call.at, numbersOf(call, "want")])).toEqual([[0, [1, 2, 3]], [URL_FRESH_MS + 500, [2]]]);
    one.settle(stored(one));
    await settle();
    expect(slow.outcome()).toEqual(COMPLETED);
  });

  it("request details, the four bare calls, and locks.request and blob.slice called as methods", async () => {
    // The stand-ins refuse the receivers the browser's own functions refuse.
    const pieces = inputs();
    const { request } = pieces.locks?.locks ?? fakeLocks().locks;
    const { slice } = pieces.blob;
    expect([
      isIllegal(() => pieces.router.fetchFn.call(pieces.env, PARTS_URL, {})),
      isIllegal(() => pieces.transport.putPart.call(pieces.env, "https://bucket.test/x/part-1?sig=1", new Blob([]), () => undefined, pieces.caller.signal)),
      isIllegal(() => pieces.env.timers.setTimer(() => undefined, 1)),
      isIllegal(() => pieces.env.timers.clearTimer(undefined)),
      isIllegal(() => request("x", { ifAvailable: true }, () => undefined)),
      isIllegal(() => slice(0, 1)),
    ]).toEqual([true, true, true, true, true, true]);
    const run = start({ parts: 2 });
    await settle();
    expect(run.outcome()).toEqual(COMPLETED);
    // Each route's URL is built once.
    expect(run.routes.built).toEqual([`parts ${ASSET}`, `complete ${ASSET}`]);
    expect(run.router.calls.map((call) => call.url)).toEqual([PARTS_URL, COMPLETE_URL]);
    for (const { init, body } of run.router.calls) {
      const { signal, body: sent, ...settings } = init;
      expect(settings).toStrictEqual({
        method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", cache: "no-store", redirect: "error",
      });
      expect(sent).toBe(JSON.stringify(body));
      // A signal of the call's own, which its time limit can abort without aborting the caller's.
      expect([signal instanceof AbortSignal, signal === run.caller.signal]).toEqual([true, false]);
    }
    expect(run.locks?.requests).toEqual([{ name: `media-upload:${ASSET}`, options: { ifAvailable: true } }]);
    // The browser's own objects fit the uploader's types. Types only: Jest doesn't type-check here,
    // so only npx tsc --noEmit -p . checks these lines, failing if one stops fitting.
    type WindowTimers = { readonly setTimer: Window["setTimeout"]; readonly clearTimer: Window["clearTimeout"] };
    const locksFit: LockManager extends UploadLocks ? true : never = true;
    const fetchFits: typeof fetch extends FetchFn ? true : never = true;
    const timersFit: WindowTimers extends UploadTimers<number> ? true : never = true;
    expect([locksFit, fetchFits, timersFit]).toEqual([true, true, true]);
  });

  it("app-call 5xx and network retries", async () => {
    // Part 9 needs the second call, which carries reports; a retry sends that very body again.
    // Parts 7 and 8 are stored while it is retried, and their reports wait for complete: the fake
    // route answers rejected missing_part to a complete that leaves a part unreported.
    const run = start({ parts: 9, onParts: inTurn("route", refused(503), "network", brokenBody(), "route") });
    await advance(3500);
    expect(run.outcome()).toEqual(COMPLETED);
    const [, ...retried] = run.router.of("parts");
    expect(retried.map((call) => call.at)).toEqual([0, 500, 1500, 3500]);
    expect(numbersOf(retried[0], "reports").length).toBeGreaterThan(0);
    expect(new Set(retried.map((call) => call.init.body)).size).toBe(1);
    expect([...numbersOf(retried[0], "reports"), ...numbersOf(run.router.of("complete")[0], "reports")]).toEqual(range(1, 9));
    // Out of attempts, the last failure names the reason.
    const ends: ReadonlyArray<readonly [RouteHandler, unknown]> = [
      [() => refused(500), stopped("server_error", { httpStatus: 500 })],
      [() => "network", stopped("offline")],
      [inTurn(refused(502), "network", "network", "network", "network", "network", brokenBody()), stopped("offline")],
      [inTurn("network", "network", "network", "network", "network", "network", refused(504)), stopped("server_error", { httpStatus: 504 })],
    ];
    for (const [onParts, outcome] of ends) {
      const failing = start({ onParts });
      await advance(30_500);
      expect(failing.outcome()).toEqual(outcome);
      expect(failing.router.of("parts").map((call) => call.at)).toEqual([0, 500, 1500, 3500, 7500, 15_500, 30_500]);
    }
    // Each pause draws its own random(), as a part's do.
    const drawn = start({ onParts: () => refused(503), random: randomInTurn(1, 0) });
    await advance(41_000);
    expect([drawn.outcome(), drawn.router.of("parts").map((call) => call.at)])
      .toEqual([stopped("server_error", { httpStatus: 503 }), [0, 1000, 2000, 6000, 10_000, 26_000, 41_000]]);
  });

  it("the 120 s call limit, for a fetch that never answers and for a body that never ends", async () => {
    expect(CALL_LIMIT_MS).toBe(120_000);
    for (const first of ["hold", stalledBody] as const) {
      const run = start({ onParts: inTurn(first, "route") });
      await settle();
      const [call] = run.router.of("parts");
      await advance(CALL_LIMIT_MS - 1);
      expect(call.init.signal?.aborted).toBe(false);
      await advance(1);
      // The limit aborts the call's own signal, never the caller's.
      expect([call.init.signal?.aborted, run.caller.signal.aborted]).toEqual([true, false]);
      await advance(500);
      expect(run.outcome()).toEqual(COMPLETED);
      expect(run.router.of("parts").map(({ at }) => at)).toEqual([0, 120_500]);
      expect(jest.getTimerCount()).toBe(0);
    }
    const silent = start({ onParts: () => "hold" });
    await advance(7 * CALL_LIMIT_MS + 30_500);
    expect(silent.outcome()).toEqual(stopped("offline"));
    expect(silent.router.of("parts").length).toBe(7);
  });

  it("the 429 waits", async () => {
    const waited = start({ onParts: inTurn(tooMany("7"), "route") });
    await advance(6999);
    expect(waited.router.of("parts").length).toBe(1);
    await advance(1);
    expect(waited.outcome()).toEqual(COMPLETED);
    expect(waited.router.of("parts").map(({ at }) => at)).toEqual([0, 7000]);
    // No Retry-After, or one that isn't whole seconds: the backoff instead.
    for (const header of [undefined, "1.5", "Wed, 21 Oct 2026 07:28:00 GMT"]) {
      const run = start({ onParts: inTurn(tooMany(header), "route") });
      await advance(500);
      expect([header, run.outcome(), run.router.of("parts").map(({ at }) => at)]).toEqual([header, COMPLETED, [0, 500]]);
    }
    // 60 s is waited out.
    const minute = start({ onParts: inTurn(tooMany("60"), "route") });
    await advance(MAX_RATE_WAIT_MS);
    expect([MAX_RATE_WAIT_MS, minute.outcome(), minute.router.of("parts").map(({ at }) => at)]).toEqual([60_000, COMPLETED, [0, 60_000]]);
    // Out of attempts on 429s: rate_limited, with the last wait asked for.
    const busy = start({ onParts: () => tooMany("2") });
    await advance(12_000);
    expect(busy.outcome()).toEqual(stopped("rate_limited", { httpStatus: 429, retryAfterMs: 2000 }));
    expect(busy.router.of("parts").map(({ at }) => at)).toEqual([0, 2000, 4000, 6000, 8000, 10_000, 12_000]);
  });

  it("Retry-After over 60 s stops", async () => {
    for (const route of ["parts", "complete"] as const) {
      const run = start(route === "parts" ? { onParts: () => tooMany("61") } : { onComplete: () => tooMany("3600") });
      await settle();
      // Stopped at complete, S3 holds the one part, which only complete reported.
      const left = route === "parts" ? { retryAfterMs: 61_000, unreported: [] } : { retryAfterMs: 3_600_000, unreported: [storedOn(1, 1)] };
      expect(run.outcome()).toEqual(stopped("rate_limited", { httpStatus: 429, ...left }));
      expect(run.router.of(route).length).toBe(1);
      expect(jest.getTimerCount()).toBe(0);
    }
  });

  it("refusals stop at once (a 405 gives unexpected), and done holds only what the server recorded", async () => {
    const table: ReadonlyArray<readonly [Response, string, number, string | null]> = [
      [refused(401), "signed_out", 401, null], [refused(403), "forbidden", 403, null], [refused(404), "not_found", 404, null],
      [refused(409, "replaced"), "replaced", 409, null], [refused(409, "expired"), "expired", 409, null],
      [refused(409, "wrong_state"), "wrong_state", 409, null], [refused(409, "upload_gone"), "upload_gone", 409, null],
      [refused(409, "rejected", { reason: "part_too_large" }), "rejected", 409, "part_too_large"],
      [refused(409, "live"), "unexpected", 409, null], [refused(400), "unexpected", 400, null], [refused(413), "unexpected", 413, null],
      [refused(405), "unexpected", 405, null], [refused(422), "unexpected", 422, null], [new Response(null, { status: 204 }), "unexpected", 204, null],
      // A 200 whose body arrives but isn't JSON, or isn't the signed parts.
      [new Response("<html></html>", { status: 200 }), "unexpected", 200, null], [json(200, { parts: [] }), "unexpected", 200, null],
    ];
    for (const [answer, reason, httpStatus, rejectReason] of table) {
      const run = start({ onParts: () => answer });
      await settle();
      expect([httpStatus, run.outcome()]).toEqual([httpStatus, stopped(reason, { httpStatus, rejectReason })]);
      expect([run.router.calls.length, run.transport.puts.length]).toEqual([1, 0]);
    }
    // The second call carries reports. Refused, they never join done: they stay unreported instead
    // (3.2e-F1), so no part S3 holds is lost. "(c) A failed parts call" below pins the whole list.
    const reportsOf = (call: RouteCall): readonly PartRecord[] => (call.body as { readonly reports: readonly PartRecord[] }).reports;
    const refusedLater = start({ parts: 12, done: [doneAt(12)], onParts: inTurn("route", refused(401)) });
    await settle();
    const refusedReports = reportsOf(refusedLater.router.of("parts")[1]);
    const refusedLists = listsOf(refusedLater.outcome());
    expect(refusedReports.length).toBeGreaterThan(0);
    expect(refusedLater.outcome()).toEqual(stopped("signed_out", { httpStatus: 401, done: [doneAt(12)], unreported: refusedLists.unreported }));
    expect(refusedLists.unreported).toEqual(expect.arrayContaining([...refusedReports]));
    // Nor when its 200 isn't the signed parts: such an answer may come from something between the
    // tab and the route, such as a captive portal, so nothing shows that the route recorded them.
    const malformedLater = start({ parts: 12, done: [doneAt(12)], onParts: inTurn("route", json(200, { parts: [] })) });
    await settle();
    const malformedReports = reportsOf(malformedLater.router.of("parts")[1]);
    const malformedLists = listsOf(malformedLater.outcome());
    expect(malformedReports.length).toBeGreaterThan(0);
    expect(malformedLater.outcome()).toEqual(stopped("unexpected", { httpStatus: 200, done: [doneAt(12)], unreported: malformedLists.unreported }));
    expect(malformedLists.unreported).toEqual(expect.arrayContaining([...malformedReports]));
    // Answered, they do. Complete's never do: an upload already past S3 records none (complete/route.ts:222).
    // They stay unreported.
    const answeredLater = start({ parts: 12, done: [doneAt(12)], onComplete: () => refused(409, "replaced") });
    await settle();
    const carried = reportsOf(answeredLater.router.of("parts")[1]);
    expect(carried.length).toBeGreaterThan(0);
    expect(answeredLater.outcome()).toEqual(stopped("replaced", {
      httpStatus: 409, done: [...carried, doneAt(12)], unreported: reportsOf(answeredLater.router.of("complete")[0]),
    }));
  });

  it("complete's answers", async () => {
    // S3 holds the one part, and only complete reported it, so a stop leaves it unreported.
    const unreported = [storedOn(1, 1)];
    const table: ReadonlyArray<readonly [Response, unknown]> = [
      ...["uploaded", "processing", "ready", "failed", "quarantined"].map((status) => [json(200, { status }), { kind: "completed", status }] as const),
      [json(200, { status: "rejected", reason: "wrong_file_type" }), stopped("rejected", { httpStatus: 200, rejectReason: "wrong_file_type", unreported })],
      [json(200, { status: "rejected" }), stopped("rejected", { httpStatus: 200, unreported })],
      [json(200, { status: "deleting" }), stopped("upload_gone", { httpStatus: 200, unreported })],
      [json(200, { status: "deleted" }), stopped("upload_gone", { httpStatus: 200, unreported })],
      [json(200, { status: "uploading" }), stopped("unexpected", { httpStatus: 200, unreported })],
      [new Response("done", { status: 200 }), stopped("unexpected", { httpStatus: 200, unreported })],
      [refused(409, "replaced"), stopped("replaced", { httpStatus: 409, unreported })],
      [refused(409, "upload_gone"), stopped("upload_gone", { httpStatus: 409, unreported })],
    ];
    for (const [answer, outcome] of table) {
      const run = start({ onComplete: () => answer });
      await settle();
      expect(run.outcome()).toEqual(outcome);
      expect(run.router.of("complete").length).toBe(1);
    }
    // Complete answers 502 when its file check fails and leaves the upload open, so it goes again,
    // with the same body.
    const retried = start({ onComplete: inTurn(refused(502), "route") });
    await advance(500);
    expect(retried.outcome()).toEqual(COMPLETED);
    const completes = retried.router.of("complete");
    expect(completes.map(({ at }) => at)).toEqual([0, 500]);
    expect(completes[1].init.body).toBe(completes[0].init.body);
    expect(numbersOf(completes[1], "reports")).toEqual([1]);
  });

  it("complete's body: exactly { reports } without completeFields, and the fields, then the reports, with them (the TK design's T11)", async () => {
    // Without them, today's body: a file's upload and a take sent whole send exactly this (D4).
    const plain = start({ parts: 2 });
    await settle();
    expect([plain.outcome(), plain.router.of("complete").map((call) => call.init.body)])
      .toEqual([COMPLETED, [JSON.stringify({ reports: plain.transport.puts.map(reportOf) })]]);
    // With them, the fields first and the reports last, so no field can stand in for the reports; the parts calls carry none.
    const fields = { trim: TRIM };
    const trimmed = start({ parts: 2, completeFields: fields });
    await settle();
    const [sent] = trimmed.router.of("complete");
    expect([trimmed.outcome(), sent.init.body]).toEqual([COMPLETED, JSON.stringify({ trim: TRIM, reports: trimmed.transport.puts.map(reportOf) })]);
    expect(Object.keys(sent.body as object)).toEqual(["trim", "reports"]);
    expect(trimmed.router.of("parts").map((call) => Object.keys(call.body as object))).toEqual([["reports", "want"]]);
    // Complete going again after a 502 sends the same body, fields and all.
    const again = start({ completeFields: fields, onComplete: inTurn(refused(502), "route") });
    await advance(500);
    const completes = again.router.of("complete");
    expect([again.outcome(), completes.length, completes[1].init.body === completes[0].init.body]).toEqual([COMPLETED, 2, true]);
    expect(Object.keys(completes[1].body as object)).toEqual(["trim", "reports"]);
    // A Retry is a run of its own from the stop's lists, which run-upload.ts starts from the kept job's fields: complete
    // carries them again, with the reports the stop left unreported.
    const stopped = start({ parts: 2, completeFields: fields, onComplete: () => refused(401) });
    await settle();
    const retry = start({ parts: 2, completeFields: fields, ...listsOf(stopped.outcome()) });
    await settle();
    const [first, second] = [stopped.router.of("complete")[0], retry.router.of("complete")[0]];
    expect([retry.outcome(), retry.transport.puts, second.init.body === first.init.body]).toEqual([COMPLETED, [], true]);
    expect(Object.keys(second.body as object)).toEqual(["trim", "reports"]);
  });

  it("completeFields are read as the run starts: a change to the caller's object afterwards sends nothing new", async () => {
    const fields: Record<string, unknown> = { trim: TRIM };
    const run = start({ parts: 1, completeFields: fields, respond: () => "hold" });
    await settle();
    fields.trim = { startMs: 0, endMs: 1000 };
    fields.note = "added later";
    await answerOpen(run.transport);
    const [sent] = run.router.of("complete");
    expect([run.outcome(), sent.body]).toEqual([COMPLETED, { trim: TRIM, reports: run.transport.puts.map(reportOf) }]);
  });

  it("lock busy, held until complete", async () => {
    const busy = start({ parts: 2, locks: fakeLocks("taken") });
    await settle();
    expect(busy.outcome()).toEqual({ kind: "busy" });
    expect([busy.router.calls, busy.transport.puts, busy.blob.slices, busy.events]).toEqual([[], [], [], []]);
    expect(busy.locks?.requests).toEqual([{ name: `media-upload:${ASSET}`, options: { ifAvailable: true } }]);
    // Held from before the first call until complete has answered and the run has ended.
    const locks = fakeLocks();
    const heldAt: boolean[] = [];
    const watch = (handler: RouteHandler): RouteHandler => (call, own) => {
      heldAt.push(locks.held());
      return handler(call, own);
    };
    const run = start({ parts: 2, locks, onParts: watch((_call, own) => own()), onComplete: watch(() => "hold") });
    await settle();
    expect([heldAt, run.outcome(), locks.held()]).toEqual([[true, true], undefined, true]);
    run.router.of("complete")[0].answer(json(200, { status: "ready" }));
    await settle();
    expect([run.outcome(), locks.held()]).toEqual([{ kind: "completed", status: "ready" }, false]);
    // A lock request that fails sends nothing.
    const failing = start({ locks: fakeLocks("failing"), done: [doneAt(1)] });
    await settle();
    expect(failing.outcome()).toEqual(stopped("unexpected", { done: [doneAt(1)] }));
    expect([failing.router.calls, failing.transport.puts]).toEqual([[], []]);
  });

  it("null locks run", async () => {
    // Safari 15.0 to 15.3 have no Web Locks: the upload goes ahead without one.
    const run = start({ parts: 2, locks: null });
    await settle();
    expect(run.outcome()).toEqual(COMPLETED);
    expect(run.transport.puts.map((put) => put.partNumber)).toEqual([1, 2]);
    // There navigator.locks is undefined, while the DOM types say it is always there, so a caller
    // that forgets its ?? null passes undefined. That runs without a lock too.
    const pieces = inputs({ parts: 2, locks: null });
    const env = { ...pieces.env, locks: undefined as unknown as UploadLocks | null };
    const forgot = resultOf(uploadParts({ upload: pieces.upload, routes: pieces.routes, env, signal: pieces.caller.signal }));
    await settle();
    expect([forgot(), pieces.transport.puts.map((put) => put.partNumber)]).toEqual([COMPLETED, [1, 2]]);
    // With a lock or without, a run whose random() throws once complete has answered 503 ends the
    // same way: stopped unexpected, with done keeping the reports the server recorded.
    for (const locks of [null, fakeLocks()]) {
      const broken = start({ parts: 9, locks, random: () => { throw new Error("random() broke."); }, onComplete: () => refused(503) });
      await settle();
      const [carried, completing] = [broken.router.of("parts")[1], broken.router.of("complete")[0]]
        .map((call) => (call.body as { readonly reports: readonly PartRecord[] }).reports);
      // Complete's own reports, which no 200 recorded, stay unreported.
      const outcome = stopped("unexpected", { done: carried, unreported: completing });
      expect([locks === null, carried.length > 0, broken.outcome()]).toEqual([locks === null, true, outcome]);
      expect([broken.router.of("complete").length, broken.locks?.held() ?? false]).toEqual([1, false]);
    }
  });

  it("abort", async () => {
    // Already aborted: answered before the lock, with the done parts sorted.
    const early = start({ parts: 3, done: [doneAt(3), doneAt(1)], abortFirst: true });
    await settle();
    expect(early.outcome()).toEqual({ kind: "aborted", done: [doneAt(1), doneAt(3)], unreported: [] });
    expect([early.locks?.requests, early.router.calls, early.events]).toEqual([[], [], []]);
    // Aborted while the lock is being granted: the run ends inside the lock before it sends anything.
    const granting = start({ parts: 3, done: [doneAt(2)] });
    granting.caller.abort();
    await settle();
    expect(granting.outcome()).toEqual({ kind: "aborted", done: [doneAt(2)], unreported: [] });
    expect([granting.locks?.requests.length, granting.router.calls, granting.transport.puts, granting.events]).toEqual([1, [], [], []]);
    // While PUTs run: each is aborted, and the outcome waits until every one has settled.
    const run = start({ parts: 6, respond: () => "hold", holdAborts: true });
    const added = jest.spyOn(run.caller.signal, "addEventListener");
    const removed = jest.spyOn(run.caller.signal, "removeEventListener");
    await settle();
    run.transport.puts[0].progress(1000);
    const heard = run.events.length;
    run.caller.abort();
    await settle();
    expect([run.transport.puts.map((put) => put.signal.aborted), run.outcome()]).toEqual([[true, true, true], undefined]);
    run.transport.releaseAborts();
    await settle();
    expect(run.outcome()).toEqual({ kind: "aborted", done: [], unreported: [] });
    expect(run.transport.open()).toEqual([]);
    // No complete, never a DELETE, and no progress after the abort.
    expect(run.router.calls.map((call) => [call.route, call.init.method])).toEqual([["parts", "POST"]]);
    expect(run.events.length).toBe(heard);
    expect(added.mock.calls).toStrictEqual([["abort", expect.any(Function)]]);
    expect(removed.mock.calls).toStrictEqual([["abort", added.mock.calls[0][1]]]);
    expect(jest.getTimerCount()).toBe(0);
    // During a parts call, during complete and during a pause, it ends at once: the call out is
    // aborted, and no timer is left. During complete, S3 holds the part that only complete reported.
    const moments: ReadonlyArray<readonly [Options, readonly (readonly [string | null, boolean])[], readonly PartRecord[]]> = [
      [{ onParts: () => "hold" }, [["parts", true]], []],
      [{ onComplete: () => "hold" }, [["parts", false], ["complete", true]], [storedOn(1, 1)]],
      [{ respond: () => FAILED }, [["parts", false]], []],
    ];
    for (const [options, calls, unreported] of moments) {
      const paused = start(options);
      await settle();
      paused.caller.abort();
      await settle();
      expect(paused.outcome()).toEqual({ kind: "aborted", done: [], unreported });
      expect(paused.router.calls.map((call) => [call.route, call.init.signal?.aborted])).toEqual(calls);
      expect(jest.getTimerCount()).toBe(0);
    }
  });

  it("progress", async () => {
    const run = start({ parts: 3, done: [doneAt(1)], respond: () => "hold" });
    await settle();
    const size = run.sizeBytes;
    const at = (uploadedBytes: number, confirmedBytes: number): UploadProgress => ({ uploadedBytes, confirmedBytes, sizeBytes: size });
    // Right after the lock, the done bytes.
    expect(run.events).toEqual([at(PART, PART)]);
    const [two, three] = run.transport.puts;
    // The bytes a PUT reports are its bytes sent so far, as XMLHttpRequest's event.loaded is.
    two.progress(1000);
    two.progress(1500);
    three.progress(2000);
    two.settle(stored(two));
    await settle();
    // A report from a PUT that has settled changes nothing.
    two.progress(4096);
    three.settle(FAILED);
    await settle();
    expect(run.events.slice(1)).toEqual([
      at(PART + 1000, PART),
      at(PART + 1500, PART),
      at(PART + 3500, PART),
      at(2 * PART + 2000, 2 * PART),
      // A failed attempt drops its bytes, so uploadedBytes dips.
      at(2 * PART, 2 * PART),
    ]);
    await advance(500);
    const again = run.transport.puts[2];
    again.settle(stored(again));
    await settle();
    expect(run.outcome()).toEqual(COMPLETED);
    expect([run.events.at(-1), jest.getTimerCount()]).toEqual([at(size, size), 0]);
    // A listener that throws changes nothing.
    const throwing = start({ parts: 2, onProgress: () => { throw new Error("The listener broke."); } });
    await settle();
    expect(throwing.outcome()).toEqual(COMPLETED);
    // After a stop, nothing more is heard, even from a PUT still settling.
    const ended = start({ parts: 2, respond: (put) => (put.partNumber === 2 ? answered(401, null) : "hold"), holdAborts: true });
    await settle();
    expect(ended.outcome()).toBeUndefined();
    const heard = ended.events.length;
    ended.transport.puts[0].progress(4096);
    ended.transport.releaseAborts();
    await settle();
    expect(ended.outcome()).toEqual(stopped("storage_refused", { httpStatus: 401 }));
    expect(ended.events.length).toBe(heard);
  });
});
